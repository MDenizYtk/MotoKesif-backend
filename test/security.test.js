// Güvenlik düzeltmeleri: enjeksiyon, giriş sınırı, paylaşım süresi
const { test, after } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rotam-guvenlik-'));
const port = 5100 + (process.pid % 800);
Object.assign(process.env, { DATABASE_PATH: path.join(dir, 'db.sqlite'), PORT: String(port), ADMIN_KEY: 'test-admin' });
require('../server/index.js');
const db = require('../server/db');
const { sharePageHtml } = require('../server/sharepage');
after(() => { fs.rmSync(dir, { recursive: true, force: true }); setImmediate(() => process.exit()); });

const base = `http://127.0.0.1:${port}`;
const call = (method, url, { body, headers } = {}) => fetch(base + url, {
  method, headers: { 'Content-Type': 'application/json', ...headers }, body: body && JSON.stringify(body),
});

test('takip sayfasına betik sokulamaz', async () => {
  const evil = '</script><b>isaret';
  assert.equal((await call('GET', '/t/' + encodeURIComponent(evil))).status, 404);
  assert.ok(!sharePageHtml(evil).includes(evil));
  const ok = await call('GET', '/t/abcdef012345');
  assert.equal(ok.status, 200);
  assert.match(ok.headers.get('content-security-policy'), /default-src 'self'/);
});

test('giriş denemesi sınırlı, hatalı tip 400', async () => {
  const headers = { 'X-Forwarded-For': '10.1.1.1' };
  const body = { email: 'a@test.local', password: 'secret12' };
  assert.equal((await call('POST', '/api/auth/register', { headers, body: { ...body, displayName: 'A' } })).status, 201);
  assert.equal((await call('POST', '/api/auth/login', { headers, body })).status, 200);
  assert.equal((await call('POST', '/api/auth/login', { headers: { 'X-Forwarded-For': '10.1.1.2' }, body: { email: 'x', password: {} } })).status, 400);
  const codes = [];
  for (let i = 0; i < 9; i++) codes.push((await call('POST', '/api/auth/login', { headers, body: { ...body, password: 'yanlis1' } })).status);
  assert.equal(codes[0], 401);
  assert.equal(codes.at(-1), 429);
});

test('eski paylaşım kapanır, yeni paylaşım çalışır', async () => {
  const reg = await (await call('POST', '/api/auth/register', { headers: { 'X-Forwarded-For': '10.1.1.3' }, body: { email: 'b@test.local', password: 'secret12', displayName: 'B' } })).json();
  const headers = { Authorization: `Bearer ${reg.token}` };
  const { token } = await (await call('POST', '/api/share/start', { headers, body: {} })).json();
  assert.equal((await call('POST', '/api/share/loc', { headers, body: { token, lat: 40, lng: 29 } })).status, 200);
  assert.equal((await (await call('GET', `/api/public/share/${token}`)).json()).lat, 40);
  db.prepare("UPDATE live_shares SET updated_at = datetime('now', '-25 hours') WHERE token = ?").run(token);
  assert.equal((await call('GET', `/api/public/share/${token}`)).status, 404);
  assert.equal((await call('POST', '/api/share/loc', { headers, body: { token, lat: 40, lng: 29 } })).status, 403);
});

test('yönetici anahtarı denemesi sınırlı', async () => {
  const h = (key) => ({ headers: { 'X-Admin-Key': key, 'X-Forwarded-For': '10.1.1.4' } });
  for (let i = 0; i < 10; i++) assert.equal((await call('GET', '/api/admin/overview', h('yanlis'))).status, 401);
  assert.equal((await call('GET', '/api/admin/overview', h('yanlis'))).status, 429);
  assert.equal((await call('GET', '/api/admin/overview', h('test-admin'))).status, 200);
});
