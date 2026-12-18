// Bellek içi istek sınırı: anahtar başına pencere içinde en çok `max` istek
function rateLimit(max, windowMs, keyFn = (req) => req.ip) {
  const hits = new Map();
  setInterval(() => {
    const now = Date.now();
    for (const [k, v] of hits) if (v.until <= now) hits.delete(k);
  }, windowMs).unref();
  return (req, res, next) => {
    const now = Date.now();
    const key = keyFn(req);
    let h = hits.get(key);
    if (!h || h.until <= now) hits.set(key, (h = { n: 0, until: now + windowMs }));
    if (++h.n > max) {
      res.set('Retry-After', String(Math.ceil((h.until - now) / 1000)));
      return res.status(429).json({ error: 'Çok fazla deneme. Birkaç dakika sonra tekrar dene.' });
    }
    next();
  };
}
module.exports = { rateLimit };
