const express = require('express');
const crypto = require('crypto');
const db = require('../db');
const { authMiddleware } = require('../auth');
const { deletePost } = require('../cleanup');

const router = express.Router();
router.use(authMiddleware);

// Akış — en yeni 100 gönderi
router.get('/', (req, res) => {
  const rows = db
    .prepare(
      `SELECT p.id, p.text, p.photo, p.lat, p.lng, p.place_name AS placeName, p.route, p.sport,
              p.created_at AS createdAt, p.user_id AS userId, u.display_name AS displayName,
              (SELECT COUNT(*) FROM post_likes l WHERE l.post_id = p.id) AS likeCount,
              (SELECT COUNT(*) FROM post_comments c WHERE c.post_id = p.id AND NOT EXISTS (
                 SELECT 1 FROM user_blocks cb WHERE cb.user_id = ? AND cb.blocked_id = c.user_id)) AS commentCount,
              EXISTS(SELECT 1 FROM post_likes l WHERE l.post_id = p.id AND l.user_id = ?) AS liked
       FROM posts p JOIN users u ON u.id = p.user_id
       WHERE NOT EXISTS (SELECT 1 FROM user_blocks b WHERE b.user_id = ? AND b.blocked_id = p.user_id)
       ORDER BY p.created_at DESC LIMIT 100`,
    )
    .all(req.userId, req.userId, req.userId);
  res.json({
    posts: rows.map((r) => ({ ...r, liked: !!r.liked, route: r.route ? JSON.parse(r.route) : null })),
  });
});

// Yeni gönderi
router.post('/', (req, res) => {
  const { text, photo, lat, lng, placeName, route, sport } = req.body || {};
  const hasText = text && String(text).trim();
  if (!hasText && !photo && !route) {
    return res.status(400).json({ error: 'Metin, fotoğraf veya rota gerekli' });
  }
  if (photo && (typeof photo !== 'string' || !/^data:image\/(?:jpeg|png|webp);base64,[A-Za-z0-9+/=]+$/.test(photo))) {
    return res.status(400).json({ error: 'Fotoğraf biçimi geçersiz' });
  }
  if (route && (typeof route.name !== 'string' || !Number.isFinite(route.distanceKm) || !
    (Array.isArray(route.points) && route.points.every(p => Number.isFinite(p?.latitude) && Number.isFinite(p?.longitude))))) {
    return res.status(400).json({ error: 'Paylaşılan rota geçersiz' });
  }
  if (photo && photo.length > 3_500_000) {
    return res.status(413).json({ error: 'Fotoğraf çok büyük' });
  }
  const id = crypto.randomUUID();
  db.prepare(
    `INSERT INTO posts (id, user_id, text, photo, lat, lng, place_name, route, sport)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    id, req.userId, hasText ? String(text).trim() : null, photo || null,
    Number.isFinite(lat) ? lat : null, Number.isFinite(lng) ? lng : null,
    placeName ? String(placeName).slice(0, 120) : null, route ? JSON.stringify(route) : null,
    typeof sport === 'string' && /^[a-z-]{1,30}$/.test(sport) ? sport : null,
  );
  res.status(201).json({ id });
});

// Beğen / beğenmekten vazgeç
router.post('/:id/like', (req, res) => {
  const post = db.prepare('SELECT id FROM posts WHERE id = ?').get(req.params.id);
  if (!post) return res.status(404).json({ error: 'Gönderi bulunamadı' });
  const existing = db
    .prepare('SELECT 1 FROM post_likes WHERE post_id = ? AND user_id = ?')
    .get(post.id, req.userId);
  if (existing) db.prepare('DELETE FROM post_likes WHERE post_id = ? AND user_id = ?').run(post.id, req.userId);
  else db.prepare('INSERT INTO post_likes (post_id, user_id) VALUES (?, ?)').run(post.id, req.userId);
  const likeCount = db.prepare('SELECT COUNT(*) AS n FROM post_likes WHERE post_id = ?').get(post.id).n;
  res.json({ liked: !existing, likeCount });
});

// ---- Yorumlar ----
function requirePost(req, res, next) {
  req.post = db.prepare('SELECT id, user_id FROM posts WHERE id = ?').get(req.params.id);
  if (!req.post) return res.status(404).json({ error: 'Gönderi bulunamadı' });
  next();
}

const COMMENT_COLUMNS = `c.id, c.text, c.created_at AS createdAt, c.user_id AS userId, u.display_name AS displayName
  FROM post_comments c JOIN users u ON u.id = c.user_id`;

router.get('/:id/comments', requirePost, (req, res) => {
  const comments = db
    .prepare(
      `SELECT ${COMMENT_COLUMNS}
       WHERE c.post_id = ? AND NOT EXISTS (
         SELECT 1 FROM user_blocks b WHERE b.user_id = ? AND b.blocked_id = c.user_id)
       ORDER BY c.rowid DESC LIMIT 200`,
    )
    .all(req.post.id, req.userId);
  res.json({ comments: comments.reverse() });
});

router.post('/:id/comments', requirePost, (req, res) => {
  const text = typeof req.body?.text === 'string' ? req.body.text.trim() : '';
  if (!text || text.length > 500) return res.status(400).json({ error: 'Yorum 1 ile 500 karakter arasında olmalı' });
  const id = crypto.randomUUID();
  db.prepare('INSERT INTO post_comments (id, post_id, user_id, text) VALUES (?, ?, ?, ?)').run(id, req.post.id, req.userId, text);
  res.status(201).json({ comment: db.prepare(`SELECT ${COMMENT_COLUMNS} WHERE c.id = ?`).get(id) });
});

// Yorumu yazan ya da gönderinin sahibi silebilir
router.delete('/:id/comments/:commentId', requirePost, (req, res) => {
  const comment = db.prepare('SELECT * FROM post_comments WHERE id = ? AND post_id = ?').get(req.params.commentId, req.post.id);
  if (!comment) return res.status(404).json({ error: 'Yorum bulunamadı' });
  if (comment.user_id !== req.userId && req.post.user_id !== req.userId) {
    return res.status(403).json({ error: 'Bu yorumu silemezsin' });
  }
  db.prepare("DELETE FROM content_reports WHERE kind = 'comment' AND item_id = ?").run(comment.id);
  db.prepare('DELETE FROM post_comments WHERE id = ?').run(comment.id);
  res.json({ ok: true });
});

// Kendi gönderini sil
router.delete('/:id', (req, res) => {
  const post = db.prepare('SELECT * FROM posts WHERE id = ?').get(req.params.id);
  if (!post) return res.status(404).json({ error: 'Gönderi bulunamadı' });
  if (post.user_id !== req.userId) return res.status(403).json({ error: 'Sadece kendi gönderini silebilirsin' });
  deletePost(post.id);
  res.json({ ok: true });
});

module.exports = router;
