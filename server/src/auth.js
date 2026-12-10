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
  // A paused seeker's live session stops working the moment the pause
  // lands (the pause also deletes their sessions — this is the belt
  // and braces for any session that survives).
  if (seeker.paused) return res.status(403).json({ error: 'Your account is paused — contact MatchWork.' });
  req.seeker = seeker;
  next();
}

/**
 * Middleware: requires an admin session. Attaches req.admin as
 * { role: 'owner' } for the Overall Admin, or { role, staff,
 * mustChangePassword } for an employee, where role is the staff
 * record's cumulative role ('staff' | 'admin' | 'manager'; legacy
 * records without a role are 'staff'). Route gates use requireLevel /
 * requireOwner below.
 *
 * Forced first-login password change (Thomas's rule, 2026-12-10): an
 * employee whose record carries mustChangePassword — set when the
 * owner/manager creates the account and again on every owner/manager
 * password reset — may use ONLY the password-set endpoint, sign out,
 * and /me (which reports the flag so the panel can show the forced
 * screen). Every other admin route refuses with 403 until the employee
 * has set their own password. The Overall Admin is never flagged.
 */
function requireAdmin(req, res, next) {
  const s = sessionFor(req);
  if (!s || s.kind !== 'admin') return res.status(401).json({ error: 'Admin login required.' });
  const db = store.get();
  if (s.userId === 'owner') { req.admin = { role: 'owner' }; return next(); }
  const staff = db.staff.find(x => x.id === s.userId);
  if (!staff || !staff.active) return res.status(401).json({ error: 'Staff account is not active.' });
  req.admin = { role: store.staffRoleOf(staff), staff, mustChangePassword: !!staff.mustChangePassword };
  if (req.admin.mustChangePassword) {
    const p = req.path || '';
    const allowed =
      (req.method === 'POST' && (p === '/staff/password' || p === '/logout')) ||
      (req.method === 'GET' && p === '/me');
    if (!allowed) {
      return res.status(403).json({ error: 'Set your own password before using the panel.', mustChangePassword: true });
    }
  }
  next();
}

/* Cumulative levels: staff 1 < admin 2 < manager 3 < owner 4. A gate
 * admits its own level and every level above it. */
const ROLE_LEVEL = { staff: 1, admin: 2, manager: 3, owner: 4 };

function requireLevel(minRole) {
  return function (req, res, next) {
    if (!req.admin || (ROLE_LEVEL[req.admin.role] || 0) < ROLE_LEVEL[minRole]) {
      return res.status(403).json({ error: 'This needs a ' + minRole + ' account or above.' });
    }
    next();
  };
}

const requireAdminPlus = requireLevel('admin');     // admin, manager, owner
const requireManagerPlus = requireLevel('manager'); // manager, owner

function requireOwner(req, res, next) {
  if (!req.admin || req.admin.role !== 'owner') {
    return res.status(403).json({ error: 'Overall Admin only.' });
  }
  next();
}

/** The public shape of the signed-in admin (never carries password hashes). */
function adminSummary(admin) {
  if (!admin) return null;
  if (admin.role === 'owner') return { role: 'owner' };
  const s = admin.staff;
  return { role: admin.role, mustChangePassword: !!s.mustChangePassword, staff: { id: s.id, name: s.name, email: s.email, role: admin.role } };
}

module.exports = { createSession, destroySession, tokenFromReq, sessionFor, setSessionCookie, clearSessionCookie, requireSeeker, requireAdmin, requireOwner, requireLevel, requireAdminPlus, requireManagerPlus, ROLE_LEVEL, adminSummary };
