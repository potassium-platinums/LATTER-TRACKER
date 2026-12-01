const crypto = require('crypto');
const { db } = require('../utils/dbhelper');
const COOKIE_NAME = 'lt_session';
const SESSION_DAYS = Number(process.env.SESSION_DAYS || 8);
const hash = value => crypto.createHash('sha256').update(value).digest('hex');
function cookieOptions() {
  return `Path=/; HttpOnly; SameSite=Strict; Max-Age=${SESSION_DAYS * 86400}${process.env.NODE_ENV === 'production' ? '; Secure' : ''}`;
}
function createSession(res, user) {
  const token = crypto.randomBytes(32).toString('base64url');
  const expires = new Date(Date.now() + SESSION_DAYS * 86400000).toISOString();
  db.prepare('INSERT INTO user_sessions(user_id,token_hash,expires_at) VALUES(?,?,?)').run(user.id,hash(token),expires);
  res.setHeader('Set-Cookie', `${COOKIE_NAME}=${token}; ${cookieOptions()}`);
}
function destroySession(req, res) {
  const token = req.cookies?.[COOKIE_NAME];
  if (token) db.prepare('DELETE FROM user_sessions WHERE token_hash=?').run(hash(token));
  res.setHeader('Set-Cookie', `${COOKIE_NAME}=; Path=/; HttpOnly; SameSite=Strict; Max-Age=0${process.env.NODE_ENV === 'production' ? '; Secure' : ''}`);
}
function parseCookies(req,res,next) {
  req.cookies = {};
  (req.headers.cookie || '').split(';').forEach(part => {
    const i=part.indexOf('='); if(i>0) req.cookies[part.slice(0,i).trim()] = decodeURIComponent(part.slice(i+1).trim());
  });
  next();
}
function attachUser(req,res,next) {
  const token = req.cookies?.[COOKIE_NAME];
  if (token) {
    const row = db.prepare(`SELECT u.id,u.username,u.email,u.display_name,u.role,u.active,s.id AS session_id,s.expires_at
      FROM user_sessions s JOIN staff_users u ON u.id=s.user_id WHERE s.token_hash=?`).get(hash(token));
    if (row && row.active && new Date(row.expires_at) > new Date()) {
      req.user = row;
      db.prepare("UPDATE user_sessions SET last_seen_at=datetime('now') WHERE id=?").run(row.session_id);
    } else if (row) db.prepare('DELETE FROM user_sessions WHERE id=?').run(row.session_id);
  }
  res.locals.user = req.user || null;
  next();
}
function requireAuth(req,res,next) {
  if (req.user) return next();
  if (req.path.startsWith('/api/') || req.path.startsWith('/auth/')) return res.status(401).json({error:'Authentication required'});
  return res.redirect('/login');
}
function requireRole(...roles) {
  return (req,res,next) => {
    if (!req.user) return requireAuth(req,res,next);
    if (!roles.includes(req.user.role)) return res.status(403).send('You do not have permission to access this resource.');
    next();
  };
}
module.exports = { parseCookies, attachUser, requireAuth, requireRole, createSession, destroySession };
