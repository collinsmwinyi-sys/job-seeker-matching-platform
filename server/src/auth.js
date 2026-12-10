'use strict';
/**
 * Session handling. A login creates one session row keyed by the SHA-256
 * hash of a random token. One active session per account: a new login
 * deletes that account's earlier sessions. Clients may send the token as an
 * httpOnly cookie (`mw_session`) or as an `Authorization: Bearer` header.
 */
const store = require('./store');
const { newToken, hashToken } = require('./security');

function createSession(kind, userId) {
  const db = store.get();
  db.sessions = db.sessions.filter(s => !(s.kind === kind && s.userId === userId));
  const token = newToken();
  db.sessions.push({ tokenHash: hashToken(token), kind, userId, createdAt: new Date().toISOString() });
  store.save();
  return token;
}

function destroySession(token) {
  if (!token) return;
  const db = store.get();
  db.sessions = db.sessions.filter(s => s.tokenHash !== hashToken(token));
  store.save();
}

function tokenFromReq(req) {
  const auth = req.headers.authorization || '';
  if (auth.startsWith('Bearer ')) return auth.slice(7);
  if (req.headers.cookie) {
    const m = req.headers.cookie.match(/(?:^|;\s*)mw_session=([^;]+)/);
    if (m) return decodeURIComponent(m[1]);
  }
  return null;
}

const SESSION_TTL_MS = 7 * 24 * 60 * 60 * 1000; // sessions expire 7 days after creation

function sessionFor(req) {
  const token = tokenFromReq(req);
  if (!token) return null;
  const db = store.get();
  const s = db.sessions.find(x => x.tokenHash === hashToken(token)) || null;
  if (!s) return null;
  const created = Date.parse(s.createdAt || '');
  if (!Number.isFinite(created) || Date.now() - created > SESSION_TTL_MS) {
    // Expired (or undated legacy) session: delete it and treat as logged out.
    db.sessions = db.sessions.filter(x => x.tokenHash !== s.tokenHash);
    store.save();
    return null;
  }
  return s;
}

function setSessionCookie(req, res, token) {
  /* Secure exactly when this request itself arrived over HTTPS
   * (directly, or via the proxy's X-Forwarded-Proto). Marking the
   * cookie Secure on a plain-HTTP origin (e.g. the VPS before its
   * DNS/HTTPS switch) makes the browser refuse to send it back, so
   * every authenticated call fails as "login required" even though
   * the login itself succeeded. */
  const proto = String((req && req.headers && req.headers['x-forwarded-proto']) || '').split(',')[0].trim();
  const secure = (req && (req.secure || proto === 'https')) ? '; Secure' : '';
  res.setHeader('Set-Cookie', `mw_session=${encodeURIComponent(token)}; HttpOnly; Path=/; SameSite=Lax; Max-Age=604800${secure}`);
}

function clearSessionCookie(res) {
  res.setHeader('Set-Cookie', 'mw_session=; HttpOnly; Path=/; SameSite=Lax; Max-Age=0');
}

/** Middleware: requires a seeker session. Attaches req.seeker. */
function requireSeeker(req, res, next) {
  const s = sessionFor(req);
  if (!s || s.kind !== 'seeker') return res.status(401).json({ error: 'Seeker login required.' });
  const seeker = store.get().seekers.find(x => x.id === s.userId);
  if (!seeker) return res.status(401).json({ error: 'Account not found.' });
  req.seeker = seeker;
  next();
}

/**
 * Middleware: requires an admin session. Attaches req.admin as
 * { role: 'owner' } or { role: 'staff', staff }. Owner-only routes add
 * requireOwner after this.
 */
function requireAdmin(req, res, next) {
  const s = sessionFor(req);
  if (!s || s.kind !== 'admin') return res.status(401).json({ error: 'Admin login required.' });
  const db = store.get();
  if (s.userId === 'owner') { req.admin = { role: 'owner' }; return next(); }
  const staff = db.staff.find(x => x.id === s.userId);
  if (!staff || !staff.active) return res.status(401).json({ error: 'Staff account is not active.' });
  req.admin = { role: 'staff', staff };
  next();
}

function requireOwner(req, res, next) {
  if (!req.admin || req.admin.role !== 'owner') {
    return res.status(403).json({ error: 'Overall Admin only.' });
  }
  next();
}

module.exports = { createSession, destroySession, tokenFromReq, sessionFor, setSessionCookie, clearSessionCookie, requireSeeker, requireAdmin, requireOwner };
