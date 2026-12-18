const express = require('express');
const bcrypt = require('bcryptjs');
const crypto = require('crypto');
const db = require('../db');
const { signToken, authMiddleware } = require('../auth');
const { deletePost, deleteGroup } = require('../cleanup');
const { rateLimit } = require('../ratelimit');

const router = express.Router();

const TEN_MIN = 10 * 60 * 1000;
const registerLimit = rateLimit(10, 60 * 60 * 1000);
const loginIpLimit = rateLimit(30, TEN_MIN); // aynı ağdaki kullanıcılar için geniş
const loginUserLimit = rateLimit(8, TEN_MIN, (req) => `${req.ip}|${String(req.body?.email).trim().toLowerCase().slice(0, 200)}`);
const deleteLimit = rateLimit(8, TEN_MIN, (req) => req.userId);
const isStr = (v, max) => typeof v === 'string' && v.trim().length > 0 && v.length <= max;

function publicUser(user) {
  return { id: user.id, email: user.email, displayName: user.display_name };
}

router.post('/register', registerLimit, async (req, res) => {
  const { email, password, displayName } = req.body || {};
  if (!isStr(email, 200) || !isStr(password, 200) || !isStr(displayName, 60)) {
    return res.status(400).json({ error: 'E-posta, şifre ve isim gerekli' });
  }
  if (password.length < 6) {
    return res.status(400).json({ error: 'Şifre en az 6 karakter olmalı' });
  }
  const normalizedEmail = String(email).trim().toLowerCase();

  const existing = db.prepare('SELECT id FROM users WHERE email = ?').get(normalizedEmail);
  if (existing) {
    return res.status(409).json({ error: 'Bu e-posta zaten kayıtlı' });
  }

  const id = crypto.randomUUID();
  const passwordHash = await bcrypt.hash(password, 10);
  const { changes } = db.prepare(
    'INSERT OR IGNORE INTO users (id, email, password_hash, display_name) VALUES (?, ?, ?, ?)',
  ).run(id, normalizedEmail, passwordHash, displayName.trim());
  if (!changes) return res.status(409).json({ error: 'Bu e-posta zaten kayıtlı' }); // aynı anda iki kayıt

  const user = db.prepare('SELECT * FROM users WHERE id = ?').get(id);
  const token = signToken(user);
  res.status(201).json({ token, user: publicUser(user) });
});

router.post('/login', loginIpLimit, loginUserLimit, async (req, res) => {
  const { email, password } = req.body || {};
  if (!isStr(email, 200) || !isStr(password, 200)) {
    return res.status(400).json({ error: 'E-posta ve şifre gerekli' });
  }
  const normalizedEmail = String(email).trim().toLowerCase();
  const user = db.prepare('SELECT * FROM users WHERE email = ?').get(normalizedEmail);
  if (!user || !(await bcrypt.compare(password, user.password_hash))) {
    return res.status(401).json({ error: 'E-posta veya şifre hatalı' });
  }
  const token = signToken(user);
  res.json({ token, user: publicUser(user) });
});

router.get('/me', authMiddleware, (req, res) => {
  const user = db.prepare('SELECT * FROM users WHERE id = ?').get(req.userId);
  if (!user) return res.status(404).json({ error: 'Kullanıcı bulunamadı' });
  res.json({ user: publicUser(user) });
});

router.patch('/me', authMiddleware, (req, res) => {
  const { displayName } = req.body || {};
  if (!isStr(displayName, 60)) {
    return res.status(400).json({ error: 'İsim gerekli' });
  }
  db.prepare('UPDATE users SET display_name = ? WHERE id = ?').run(
    displayName.trim(),
    req.userId,
  );
  const user = db.prepare('SELECT * FROM users WHERE id = ?').get(req.userId);
  res.json({ user: publicUser(user) });
});

const deleteAccount = db.transaction((userId) => {
  for (const { id } of db.prepare('SELECT id FROM groups WHERE creator_id = ?').all(userId)) {
    const successor = db.prepare(
      'SELECT user_id FROM group_members WHERE group_id = ? AND user_id != ? ORDER BY joined_at, user_id LIMIT 1'
    ).get(id, userId);
    if (successor) {
      db.prepare('UPDATE groups SET creator_id = ? WHERE id = ?').run(successor.user_id, id);
    } else {
      deleteGroup(id);
    }
  }

  for (const { id } of db.prepare('SELECT id FROM posts WHERE user_id = ?').all(userId)) deletePost(id);
  db.prepare('DELETE FROM event_rsvps WHERE event_id IN (SELECT id FROM events WHERE user_id = ?)').run(userId);
  for (const table of ['post_likes', 'post_comments', 'event_rsvps', 'events', 'group_messages',
    'group_members', 'group_shared_routes', 'ride_scores', 'hazards', 'live_shares']) {
    db.prepare(`DELETE FROM ${table} WHERE user_id = ?`).run(userId);
  }
  db.prepare('DELETE FROM user_blocks WHERE user_id = ? OR blocked_id = ?').run(userId, userId);
  db.prepare('DELETE FROM content_reports WHERE reporter_id = ? OR author_id = ?').run(userId, userId);
  db.prepare('DELETE FROM users WHERE id = ?').run(userId);
});

router.delete('/me', authMiddleware, deleteLimit, async (req, res) => {
  const user = db.prepare('SELECT password_hash FROM users WHERE id = ?').get(req.userId);
  const password = req.body?.password;
  if (typeof password !== 'string' || !(await bcrypt.compare(password, user.password_hash))) {
    return res.status(403).json({ error: 'Şifre yanlış' });
  }
  deleteAccount(req.userId);
  req.app.get('io')?.in(`user:${req.userId}`).disconnectSockets(true);
  res.status(204).end();
});

module.exports = router;
