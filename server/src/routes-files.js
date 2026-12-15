'use strict';
/**
 * Real file uploads: a seeker's CV and certificate/licence documents are
 * stored as actual files on disk (not just file names).
 *
 *   POST /api/seeker/uploads  (seeker session) — JSON { kind, fileName,
 *   contentBase64 }. Bytes are written under UPLOAD_DIR (env; default the
 *   "uploads" folder beside the data file) with a generated id; only the
 *   metadata lands in the db (db.uploads). The returned id is what the
 *   client then stores on the CV / document record (storageId) through
 *   the normal profile sync.
 *
 *   GET /api/files/:id — the file itself. Access is deliberately narrow:
 *   the owning seeker, any admin/staff session, an employer invite
 *   token (x-employer-token header ONLY — never a URL query, so the
 *   employer's master token stays out of addresses, logs and browser
 *   history), or a short-lived file pass (?ft=, minted by the grant
 *   endpoint below, single-file, 2 minutes). The invite must have that
 *   seeker RELEASED and the file must be the seeker's CV or a document
 *   recorded on the application's documentsProvided. No credentials at
 *   all → 401; credentials that don't qualify → 403.
 *
 *   POST /api/files/:id/grant — the employer (header token) exchanges
 *   their master token for a short-lived view pass for ONE file, so
 *   the page can open the file in a new tab without the master token
 *   ever appearing in a URL (audit fix, Thomas 2026-12-15).
 *
 * This router is mounted in server.js BEFORE the global JSON parser
 * because the upload route needs a larger body limit (a 5 MB file is
 * ~6.7 MB in base64) than the global 2 MB cap.
 */
const express = require('express');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const store = require('./store');
const auth = require('./auth');
const { newId, hashToken } = require('./security');

const router = express.Router();

const UPLOAD_DIR = process.env.UPLOAD_DIR || path.join(path.dirname(store.DATA_FILE), 'uploads');
const MAX_BYTES = 5 * 1024 * 1024;
const ALLOWED_EXT = ['pdf', 'doc', 'docx', 'txt', 'md', 'jpg', 'jpeg', 'png'];
const MIME = {
  pdf: 'application/pdf',
  doc: 'application/msword',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  txt: 'text/plain; charset=utf-8',
  md: 'text/markdown; charset=utf-8',
  jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png'
};

function extOf(name) {
  const m = /\.([a-z0-9]+)$/i.exec(String(name || ''));
  return m ? m[1].toLowerCase() : '';
}

function safeDisplayName(name) {
  // The original name is only ever used as a display label / download
  // filename — strip path separators and quotes so it can never escape
  // the upload dir or break the Content-Disposition header.
  return String(name || 'file').replace(/[\\/\"]/g, '_').slice(0, 120) || 'file';
}

/* ---------- Upload (seeker only) ---------- */

router.post('/seeker/uploads', express.json({ limit: '8mb' }), auth.requireSeeker, (req, res) => {
  const b = req.body || {};
  const { kind, fileName, contentBase64 } = b;
  if (!['cv', 'document'].includes(kind)) return res.status(400).json({ error: 'kind must be "cv" or "document".' });
  if (!fileName || !String(fileName).trim()) return res.status(400).json({ error: 'fileName is required.' });
  const ext = extOf(fileName);
  if (!ALLOWED_EXT.includes(ext)) {
    return res.status(400).json({ error: `File type .${ext || '?'} is not allowed. Use one of: ${ALLOWED_EXT.join(', ')}.` });
  }
  if (!contentBase64 || typeof contentBase64 !== 'string') return res.status(400).json({ error: 'contentBase64 is required.' });
  // Tolerate a data: URL prefix; otherwise the payload must be base64.
  const raw = contentBase64.includes(',') && contentBase64.slice(0, contentBase64.indexOf(',')).startsWith('data:')
    ? contentBase64.slice(contentBase64.indexOf(',') + 1)
    : contentBase64;
  if (!/^[A-Za-z0-9+/=\s]+$/.test(raw)) return res.status(400).json({ error: 'contentBase64 is not valid base64.' });
  const bytes = Buffer.from(raw, 'base64');
  if (!bytes.length) return res.status(400).json({ error: 'The file is empty.' });
  if (bytes.length > MAX_BYTES) return res.status(413).json({ error: 'File is too large — the limit is 5 MB.' });
  // Per-seeker volume cap (audit, 2026-12-15): the per-file cap alone
  // would let one account fill the disk with endless 5 MB uploads.
  const existing = (store.get().uploads || []).filter(u => u.seekerId === req.seeker.id);
  if (existing.length >= 100) return res.status(400).json({ error: 'You have reached the maximum number of uploaded files (100). Remove older files or contact MatchWork.' });

  const id = newId('file');
  const storedName = `${id}.${ext}`;
  fs.mkdirSync(UPLOAD_DIR, { recursive: true });
  fs.writeFileSync(path.join(UPLOAD_DIR, storedName), bytes);
  const rec = {
    id, seekerId: req.seeker.id, kind, fileName: safeDisplayName(fileName),
    size: bytes.length, storedName, uploadedAt: new Date().toISOString()
  };
  const db = store.get();
  db.uploads = db.uploads || [];
  db.uploads.push(rec);
  store.save();
  res.status(201).json({ ok: true, id: rec.id, fileName: rec.fileName, size: rec.size });
});

/* ---------- Download / view (owner seeker, admin/staff, released employer) ---------- */

function inviteMayView(db, inv, rec) {
  if (!inv || inv.status === 'revoked' || inv.status === 'frozen' || inv.paused) return false;
  const rel = (inv.releases || []).find(r => r.seekerId === rec.seekerId && r.released);
  if (!rel) return false;
  const seeker = db.seekers.find(x => x.id === rec.seekerId);
  if (seeker && seeker.profile && seeker.profile.cvStorageId === rec.id) return true;
  const app = db.applications.find(a => a.seekerId === rec.seekerId && a.jobId === inv.jobId);
  return !!(app && (app.documentsProvided || []).some(d => d && d.storageId === rec.id));
}

/* Returns the qualifying invite, or false. The master token is read
 * from the header ONLY — a ?token= in the URL is not accepted. */
function employerMayView(db, req, rec) {
  const tok = req.headers['x-employer-token'];
  if (!tok) return false;
  const inv = db.invites.find(i => i.tokenHash === hashToken(String(tok)));
  return inviteMayView(db, inv, rec) ? inv : false;
}

/* ---------- Short-lived file pass (grant) ---------- */

const GRANT_TTL_MS = 2 * 60 * 1000;

router.post('/files/:id/grant', (req, res) => {
  const db = store.get();
  const rec = (db.uploads || []).find(u => u.id === req.params.id);
  if (!rec) return res.status(404).json({ error: 'File not found.' });
  const inv = employerMayView(db, req, rec);
  if (!inv) return res.status(403).json({ error: 'You do not have access to this file.' });
  const raw = crypto.randomBytes(24).toString('base64url');
  db.fileGrants = (db.fileGrants || []).filter(g => Date.parse(g.expiresAt) > Date.now());
  db.fileGrants.push({
    id: newId('grant'), tokenHash: hashToken(raw), fileId: rec.id, inviteId: inv.id,
    expiresAt: new Date(Date.now() + GRANT_TTL_MS).toISOString()
  });
  store.save();
  res.json({ ok: true, viewUrl: '/api/files/' + encodeURIComponent(rec.id) + '?ft=' + raw, expiresInSec: Math.round(GRANT_TTL_MS / 1000) });
});

router.get('/files/:id', (req, res) => {
  const db = store.get();
  const rec = (db.uploads || []).find(u => u.id === req.params.id);
  if (!rec) return res.status(404).json({ error: 'File not found.' });
  const s = auth.sessionFor(req);
  let allowed = false;
  if (s && s.kind === 'admin') {
    /* Owner admin or staff session — except an employee who still owes
     * the forced first-login password change: their session may only
     * use the panel's password-set endpoint until they set their own
     * password (requireAdmin enforces the same gate on /api/admin). */
    const st = s.userId === 'owner' ? null : db.staff.find(x => x.id === s.userId);
    allowed = !(st && (st.mustChangePassword || st.active === false));
  }
  else if (s && s.kind === 'seeker' && s.userId === rec.seekerId) {
    const owner = db.seekers.find(x => x.id === s.userId);
    allowed = !(owner && owner.paused);
  } // the owning seeker (not paused)
  else if (employerMayView(db, req, rec)) allowed = true;            // released employer, CV / provided docs only
  if (!allowed && req.query.ft) {
    // A short-lived file pass: right file, not expired, and the invite
    // must STILL qualify at serve time (a pause/revoke since the pass
    // was minted kills it immediately).
    const g = (db.fileGrants || []).find(x => x.tokenHash === hashToken(String(req.query.ft)));
    if (g && g.fileId === rec.id && Date.parse(g.expiresAt) > Date.now()) {
      const inv = db.invites.find(i => i.id === g.inviteId);
      if (inviteMayView(db, inv, rec)) allowed = true;
    }
  }
  if (!allowed) {
    const hasCreds = !!s || !!(req.query.ft || req.headers['x-employer-token']);
    return res.status(hasCreds ? 403 : 401).json({ error: hasCreds ? 'You do not have access to this file.' : 'Login required.' });
  }
  const filePath = path.join(UPLOAD_DIR, rec.storedName);
  if (!fs.existsSync(filePath)) return res.status(404).json({ error: 'File not found.' });
  res.setHeader('Content-Type', MIME[extOf(rec.storedName)] || 'application/octet-stream');
  res.setHeader('Content-Disposition', `inline; filename="${safeDisplayName(rec.fileName)}"`);
  res.sendFile(filePath);
});

module.exports = router;
