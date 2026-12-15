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
 *   the owning seeker, any admin/staff session, or an employer invite
 *   token (query ?token= or x-employer-token header) whose invite has
 *   that seeker RELEASED and the file is the seeker's CV or a document
 *   recorded on the application's documentsProvided. No credentials at
 *   all → 401; credentials that don't qualify → 403.
 *
 * This router is mounted in server.js BEFORE the global JSON parser
 * because the upload route needs a larger body limit (a 5 MB file is
 * ~6.7 MB in base64) than the global 2 MB cap.
 */
const express = require('express');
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
  return String(name || 'file').replace(/[\\/"]/g, '_').slice(0, 120) || 'file';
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

function employerMayView(db, req, rec) {
  const tok = req.query.token || req.headers['x-employer-token'];
  if (!tok) return false;
  const inv = db.invites.find(i => i.tokenHash === hashToken(String(tok)));
  if (!inv || inv.status === 'revoked' || inv.status === 'frozen' || inv.paused) return false;
  const rel = (inv.releases || []).find(r => r.seekerId === rec.seekerId && r.released);
  if (!rel) return false;
  const seeker = db.seekers.find(x => x.id === rec.seekerId);
  if (seeker && seeker.profile && seeker.profile.cvStorageId === rec.id) return true;
  const app = db.applications.find(a => a.seekerId === rec.seekerId && a.jobId === inv.jobId);
  return !!(app && (app.documentsProvided || []).some(d => d && d.storageId === rec.id));
}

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
  if (!allowed) {
    const hasCreds = !!s || !!(req.query.token || req.headers['x-employer-token']);
    return res.status(hasCreds ? 403 : 401).json({ error: hasCreds ? 'You do not have access to this file.' : 'Login required.' });
  }
  const filePath = path.join(UPLOAD_DIR, rec.storedName);
  if (!fs.existsSync(filePath)) return res.status(404).json({ error: 'File not found.' });
  res.setHeader('Content-Type', MIME[extOf(rec.storedName)] || 'application/octet-stream');
  res.setHeader('Content-Disposition', `inline; filename="${safeDisplayName(rec.fileName)}"`);
  res.sendFile(filePath);
});

module.exports = router;
