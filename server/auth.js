const jwt = require('jsonwebtoken');
const db = require('./db');

const JWT_SECRET = process.env.JWT_SECRET || 'motokesif-dev-secret-degistir';
if (!process.env.JWT_SECRET && process.env.NODE_ENV === 'production') {
  console.warn('⚠️  JWT_SECRET ortam değişkeni ayarlanmamış! Üretimde mutlaka güçlü bir JWT_SECRET tanımlayın.');
}

function signToken(user) {
  return jwt.sign({ sub: user.id }, JWT_SECRET, { expiresIn: '30d' });
}

function verifyUser(token) {
  const { sub } = jwt.verify(token, JWT_SECRET);
  if (typeof sub !== 'string' || !db.prepare('SELECT 1 FROM users WHERE id = ?').get(sub)) {
    throw new Error('Kullanıcı bulunamadı');
  }
  return sub;
}

function authMiddleware(req, res, next) {
  const header = req.headers.authorization || '';
  const token = header.startsWith('Bearer ') ? header.slice(7) : null;
  if (!token) return res.status(401).json({ error: 'Yetkisiz' });
  try {
    req.userId = verifyUser(token);
    next();
  } catch (_) {
    return res.status(401).json({ error: 'Geçersiz oturum' });
  }
}

module.exports = { signToken, authMiddleware, verifyUser, JWT_SECRET };
