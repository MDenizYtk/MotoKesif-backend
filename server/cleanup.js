const db = require('./db');

// İçeriği bağlı kayıtlarıyla birlikte siler (kullanıcı, yönetici ve hesap silme akışları ortak kullanır)
const deletePost = db.transaction((id) => {
  db.prepare("DELETE FROM content_reports WHERE kind = 'comment' AND item_id IN (SELECT id FROM post_comments WHERE post_id = ?)").run(id);
  db.prepare("DELETE FROM content_reports WHERE kind = 'post' AND item_id = ?").run(id);
  db.prepare('DELETE FROM post_comments WHERE post_id = ?').run(id);
  db.prepare('DELETE FROM post_likes WHERE post_id = ?').run(id);
  return db.prepare('DELETE FROM posts WHERE id = ?').run(id).changes > 0;
});

const deleteGroup = db.transaction((id) => {
  db.prepare("DELETE FROM content_reports WHERE kind = 'group' AND item_id = ?").run(id);
  db.prepare('DELETE FROM event_rsvps WHERE event_id IN (SELECT id FROM events WHERE group_id = ?)').run(id);
  for (const table of ['group_members', 'group_messages', 'group_shared_routes', 'events', 'ride_scores']) {
    db.prepare(`DELETE FROM ${table} WHERE group_id = ?`).run(id);
  }
  return db.prepare('DELETE FROM groups WHERE id = ?').run(id).changes > 0;
});

module.exports = { deletePost, deleteGroup };
