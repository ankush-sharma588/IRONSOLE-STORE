const crypto = require('crypto');
const { getAdminEmails } = require('../utils/adminAllowlist');

function safeEqual(left, right) {
  const a = Buffer.from(String(left || ''));
  const b = Buffer.from(String(right || ''));
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

function createToken(payload) {
  const secret = process.env.JWT_SECRET;
  if (!secret || secret.length < 32) throw new Error('JWT_SECRET must contain at least 32 characters');
  const header = Buffer.from(JSON.stringify({ alg: 'HS256', typ: 'JWT' })).toString('base64url');
  const body = Buffer.from(JSON.stringify(payload)).toString('base64url');
  const data = `${header}.${body}`;
  const signature = crypto.createHmac('sha256', secret).update(data).digest('base64url');
  return `${data}.${signature}`;
}

function verifyToken(token) {
  const secret = process.env.JWT_SECRET;
  if (!secret || secret.length < 32 || typeof token !== 'string') return null;
  const parts = token.split('.');
  if (parts.length !== 3) return null;
  const data = `${parts[0]}.${parts[1]}`;
  const expected = crypto.createHmac('sha256', secret).update(data).digest();
  let actual;
  try { actual = Buffer.from(parts[2], 'base64url'); } catch { return null; }
  if (actual.length !== expected.length || !crypto.timingSafeEqual(actual, expected)) return null;
  try {
    const payload = JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf8'));
    if (!payload.exp || payload.exp <= Math.floor(Date.now() / 1000)) return null;
    if (!['admin', 'customer'].includes(payload.role) || typeof payload.sub !== 'string') return null;
    return payload;
  } catch { return null; }
}

function authenticate(req, res, next) {
  const authorization = req.headers.authorization || '';
  const token = authorization.startsWith('Bearer ') ? authorization.slice(7) : '';
  const user = verifyToken(token);
  if (!user) return res.status(401).json({ success: false, message: 'Please sign in again.' });

  // Admin access is tied to the current server-side allowlist on every request.
  // Removing an address from ADMIN_EMAILS revokes its existing admin token.
  if (user.role === 'admin') {
    const tokenEmail = String(user.sub || '').trim().toLowerCase();
    if (!tokenEmail || !getAdminEmails().has(tokenEmail)) {
      return res.status(401).json({ success: false, message: 'Admin access has changed. Please sign in again.' });
    }
  }

  req.user = user;
  if (user.role === 'admin') req.admin = user;
  if (user.role === 'customer') req.customer = user;
  return next();
}

function requireAdmin(req, res, next) {
  return authenticate(req, res, error => {
    if (error) return next(error);
    if (req.user.role !== 'admin') return res.status(403).json({ success: false, message: 'Admin access required.' });
    req.admin = req.user;
    return next();
  });
}

function requireCustomer(req, res, next) {
  return authenticate(req, res, error => {
    if (error) return next(error);
    if (req.user.role !== 'customer') return res.status(403).json({ success: false, message: 'Customer sign-in required.' });
    req.customer = req.user;
    return next();
  });
}

module.exports = { requireAdmin, requireCustomer, authenticate, createToken, verifyToken, safeEqual };
