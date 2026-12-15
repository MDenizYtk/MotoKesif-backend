// Akış yorumları + grup keşfi. Çalıştır: npm test (geçici veritabanı kullanır)
const { test, after } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rotam-test-'));
const port = 4100 + (process.pid % 800);
Object.assign(process.env, { DATABASE_PATH: path.join(dir, 'db.sqlite'), PORT: String(port), ADMIN_KEY: 'test-admin' });

// Eski şemalı veritabanı: yeni kolonlar geçişle eklenmeli, kayıtlar korunmalı
const Database = require('better-sqlite3');
const old = new Database(process.env.DATABASE_PATH);
old.exec(`CREATE TABLE groups (id TEXT PRIMARY KEY, name TEXT NOT NULL, invite_code TEXT UNIQUE NOT NULL, creator_id TEXT NOT NULL, created_at TEXT NOT NULL DEFAULT (datetime('now')));
  INSERT INTO groups (id, name, invite_code, creator_id) VALUES ('eski', 'Eski Grup', 'AAAA1111', 'yok');`);
old.close();
require('../server/index.js');
after(() => { fs.rmSync(dir, { recursive: true, force: true }); setImmediate(() => process.exit()); });

async function call(method, url, token, body, headers = {}) {
  const res = await fetch(`http://127.0.0.1:${port}/api${url}`, {
    method,
    headers: { 'Content-Type': 'application/json', ...(token && { Authorization: `Bearer ${token}` }), ...headers },
    body: body && JSON.stringify(body),
  });
  return { status: res.status, body: await res.json().catch(() => null) };
}
async function user(name) {
  const { body } = await call('POST', '/auth/register', null, { email: `${name}@test.local`, password: 'secret12', displayName: name });
  return { token: body.token, id: body.user.id };
}

test('akış yorumları ve grup keşfi', async () => {
  const [ayse, can, ece] = [await user('ayse'), await user('can'), await user('ece')];

  // Yorum: ekle, say, engelle, bildir, sil
  const { body: { id: post } } = await call('POST', '/posts', ayse.token, { text: 'Moda sahili', sport: 'kosu' });
  assert.equal((await call('POST', `/posts/${post}/comments`, can.token, { text: '  ' })).status, 400);
  const { body: { comment } } = await call('POST', `/posts/${post}/comments`, can.token, { text: 'Harika rota' });
  assert.equal(comment.displayName, 'can');
  let feed = (await call('GET', '/posts', ece.token)).body.posts[0];
  assert.deepEqual([feed.sport, feed.commentCount], ['kosu', 1]);
  assert.equal((await call('POST', '/moderation/reports', ece.token, { kind: 'comment', id: comment.id, reason: 'spam' })).status, 204);
  const admin = { 'X-Admin-Key': 'test-admin' };
  assert.equal((await call('GET', '/admin/reports', null, null, admin)).body.reports[0].text, 'Harika rota');
  await call('POST', `/moderation/blocks/${can.id}`, ece.token);
  feed = (await call('GET', '/posts', ece.token)).body.posts[0];
  assert.equal(feed.commentCount, 0);
  assert.equal((await call('GET', `/posts/${post}/comments`, ece.token)).body.comments.length, 0);
  assert.equal((await call('DELETE', `/posts/${post}/comments/${comment.id}`, ece.token)).status, 403);
  assert.equal((await call('DELETE', `/posts/${post}/comments/${comment.id}`, ayse.token)).status, 200);
  assert.equal((await call('GET', '/admin/reports', null, null, admin)).body.reports.length, 0);

  // Grup: bilgilerle kur, herkes görsün, davet kodu yalnızca üyeye
  const { body: { group } } = await call('POST', '/groups', can.token, { name: 'Moda Koşu', sport: 'kosu', city: 'Kadıköy', meetup: 'Pazar 08:00' });
  await call('POST', `/groups/${group.id}/events`, can.token, { title: 'Geçmiş', when: '2020-01-01T08:00:00Z' });
  await call('POST', `/groups/${group.id}/events`, can.token, { title: 'Uzun koşu', placeName: 'İskele', when: '2099-01-01T08:00:00Z' });
  assert.equal((await call('POST', `/groups/${group.id}/events`, can.token, { title: 'x', when: 'bozuk' })).status, 400);
  const list = async (u) => (await call('GET', '/groups/all', u.token)).body.groups;
  let card = (await list(ayse)).find((g) => g.id === group.id);
  assert.deepEqual([card.city, card.joined, card.inviteCode, card.memberCount, card.nextEvent.title], ['Kadıköy', false, null, 1, 'Uzun koşu']);
  assert.ok((await list(ayse)).some((g) => g.id === 'eski'));
  assert.ok(!(await list(ece)).some((g) => g.id === group.id), 'engellenen kişinin grubu gizli');
  assert.equal((await call('POST', `/groups/${group.id}/join`, ayse.token)).status, 200);
  card = (await list(ayse)).find((g) => g.id === group.id);
  assert.deepEqual([card.joined, card.inviteCode, card.memberCount], [true, group.inviteCode, 2]);

  // Düzenleme yalnızca kurucuda; kurucu ayrılınca grup devredilir
  assert.equal((await call('PATCH', `/groups/${group.id}`, ayse.token, { name: 'x' })).status, 403);
  await call('POST', `/groups/${group.id}/leave`, can.token);
  assert.equal((await call('PATCH', `/groups/${group.id}`, ayse.token, { name: 'Moda Ekibi', sport: 'DROP' })).body.group.sport, null);

  // Grup bildirimi yöneticiye düşer ve grup kaldırılabilir
  await call('POST', '/moderation/reports', can.token, { kind: 'group', id: group.id, reason: 'uygunsuz' });
  const report = (await call('GET', '/admin/reports', null, null, admin)).body.reports[0];
  assert.match(report.text, /Moda Ekibi/);
  await call('DELETE', `/admin/reports/${report.id}?remove=1`, null, null, admin);
  assert.ok(!(await list(ayse)).some((g) => g.id === group.id));

  // Hesap silinince gönderi ve yorumları da gider
  await call('POST', `/posts/${post}/comments`, can.token, { text: 'tekrar' });
  assert.equal((await call('DELETE', '/auth/me', can.token, { password: 'secret12' })).status, 204);
  assert.equal((await call('GET', `/posts/${post}/comments`, ayse.token)).body.comments.length, 0);
  assert.equal((await call('DELETE', '/auth/me', ayse.token, { password: 'secret12' })).status, 204);
  assert.equal((await call('GET', '/posts', ece.token)).body.posts.length, 0);
});
