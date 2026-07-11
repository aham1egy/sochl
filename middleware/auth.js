const jwt = require('jsonwebtoken');
const db = require('../config/database');

const JWT_SECRET = process.env.JWT_SECRET || 'nexus_social_secret_key_2024_secure';

const authMiddleware = (req, res, next) => {
  const token = req.cookies?.token || req.headers.authorization?.replace('Bearer ', '');
  if (!token) return res.redirect('/auth/login');
  try {
    const decoded = jwt.verify(token, JWT_SECRET);
    const user = db.prepare(`
      SELECT u.id, u.username, u.email, u.display_name, u.avatar, u.is_verified, u.is_private,
             u.online_status, u.theme, u.allow_mentions, u.allow_messages_from, u.show_online_status,
             (SELECT COUNT(*) FROM follows WHERE following_id = u.id AND status = 'accepted') as followers_count,
             (SELECT COUNT(*) FROM follows WHERE follower_id = u.id AND status = 'accepted') as following_count
      FROM users u WHERE u.id = ?
    `).get(decoded.id);
    if (!user) { res.clearCookie('token'); return res.redirect('/auth/login'); }
    req.user = user;
    res.locals.user = user;
    next();
  } catch { res.clearCookie('token'); return res.redirect('/auth/login'); }
};

const optionalAuth = (req, res, next) => {
  const token = req.cookies?.token || req.headers.authorization?.replace('Bearer ', '');
  if (!token) { req.user = null; res.locals.user = null; return next(); }
  try {
    const decoded = jwt.verify(token, JWT_SECRET);
    const user = db.prepare(`
      SELECT u.id, u.username, u.email, u.display_name, u.avatar, u.is_verified, u.is_private,
             u.online_status, u.theme, u.allow_mentions, u.allow_messages_from, u.show_online_status,
             (SELECT COUNT(*) FROM follows WHERE following_id = u.id AND status = 'accepted') as followers_count,
             (SELECT COUNT(*) FROM follows WHERE follower_id = u.id AND status = 'accepted') as following_count
      FROM users u WHERE u.id = ?
    `).get(decoded.id);
    req.user = user || null;
    res.locals.user = user || null;
  } catch { req.user = null; res.locals.user = null; }
  next();
};

const generateToken = (userId) => jwt.sign({ id: userId }, JWT_SECRET, { expiresIn: '30d' });

module.exports = { authMiddleware, optionalAuth, generateToken, JWT_SECRET };