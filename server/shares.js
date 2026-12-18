const db = require('./db');

// Paylaşım son konumdan 24 saat sonra kapanır ve silinir: unutulan bağlantı konum göstermesin
const SHARE_ACTIVE = "updated_at > datetime('now', '-24 hours')";
const purge = () => db.prepare(`DELETE FROM live_shares WHERE updated_at IS NULL OR NOT (${SHARE_ACTIVE})`).run();
purge();
setInterval(purge, 60 * 60 * 1000).unref();

module.exports = { SHARE_ACTIVE };
