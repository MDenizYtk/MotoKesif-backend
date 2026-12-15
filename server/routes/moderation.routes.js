const express = require('express');
const db = require('../db');
const { authMiddleware } = require('../auth');

const router = express.Router();
router.use(authMiddleware);

router.get('/blocks', (req, res) => {
  const rows = db.prepare('SELECT blocked_id AS id FROM user_blocks WHERE user_id = ?').all(req.userId);
  res.json({ ids: rows.map(({ id }) => id) });
});

router.post('/blocks/:id', (req, res) => {
  const id = req.params.id;
  if (id === req.userId || !db.prepare('SELECT 1 FROM users WHERE id = ?').get(id)) {
    return res.status(400).json({ error: 'Kullanıcı engellenemedi' });
  }
  db.prepare('INSERT OR IGNORE INTO user_blocks (user_id, blocked_id) VALUES (?, ?)').run(req.userId, id);
  res.status(204).end();
});

router.delete('/blocks/:id', (req, res) => {
  db.prepare('DELETE FROM user_blocks WHERE user_id = ? AND blocked_id = ?').run(req.userId, req.params.id);
  res.status(204).end();
});

router.post('/reports', (req, res) => {
  const { kind, id, reason } = req.body || {};
  if (typeof id !== 'string' || typeof reason !== 'string' || !reason.trim() || reason.length > 500) {
    return res.status(400).json({ error: 'Bildirim nedeni gerekli (en fazla 500 karakter)' });
  }
  let item;
  if (kind === 'post') {
    item = db.prepare('SELECT user_id FROM posts WHERE id = ?').get(id);
  } else if (kind === 'comment') {
    item = db.prepare('SELECT user_id FROM post_comments WHERE id = ?').get(id);
  } else if (kind === 'group') {
    item = db.prepare('SELECT creator_id AS user_id FROM groups WHERE id = ?').get(id);
  } else if (kind === 'message') {
    item = db.prepare(
      'SELECT m.user_id FROM group_messages m JOIN group_members g ON g.group_id = m.group_id WHERE m.id = ? AND g.user_id = ?'
    ).get(id, req.userId);
  }
  if (!item || item.user_id === req.userId) return res.status(404).json({ error: 'İçerik bulunamadı' });
  db.prepare('INSERT OR IGNORE INTO content_reports (reporter_id, kind, item_id, author_id, reason) VALUES (?, ?, ?, ?, ?)')
    .run(req.userId, kind, id, item.user_id, reason.trim());
  res.status(204).end();
});

module.exports = router;
