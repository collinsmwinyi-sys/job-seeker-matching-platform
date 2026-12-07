'use strict';
/**
 * Phone verification links (Phase 2). The desktop verification screen asks
 * the API for a single-use link (POST /api/seeker/verification-link, in
 * routes-seeker.js); the phone opens /#verify=<token>, this router validates
 * the token and accepts the capture submission. Only the token's SHA-256
 * hash is stored, links expire after ~30 minutes, and a link is consumed by
 * a successful submission — the same rules the standalone demo applied in
 * the browser.
 *
 * HONESTY RULES — as with POST /api/seeker/verification: no face comparison
 * is performed and no copy may claim one happened. A submission that used
 * the "camera won't work" fallback (any capture ref equal to 'fallback')
 * is stored as 'pending_review' for an admin face check, NOT verified.
 * Only capture REFERENCES/metadata are stored, not the images.
 */
const express = require('express');
const store = require('./store');
const { hashToken } = require('./security');
const { DOC_TYPES, DOC_BACK_REQUIRED } = require('./money');

const router = express.Router();

function findLink(db, token) {
  if (!token) return null;
  return (db.verifyLinks || []).find(l => l.tokenHash === hashToken(token)) || null;
}

function linkState(link) {
  if (!link) return 'notfound';
  if (link.used) return 'used';
  if (Date.now() > link.expiresAt) return 'expired';
  return 'ok';
}

router.get('/:token', (req, res) => {
  const db = store.get();
  const link = findLink(db, req.params.token);
  const state = linkState(link);
  if (state !== 'ok') return res.status(state === 'notfound' ? 404 : 410).json({ error: 'This verification link is not active.', reason: state });
  res.json({ ok: true, email: link.email, expiresAt: new Date(link.expiresAt).toISOString() });
});

router.post('/:token', (req, res) => {
  const db = store.get();
  const link = findLink(db, req.params.token);
  const state = linkState(link);
  if (state !== 'ok') return res.status(state === 'notfound' ? 404 : 410).json({ error: 'This verification link is not active.', reason: state });
  const { docType, selfieRef, idFrontRef, idBackRef } = req.body || {};
  if (!DOC_TYPES.includes(docType)) {
    return res.status(400).json({ error: `Document type must be one of: ${DOC_TYPES.join(', ')}.` });
  }
  if (!selfieRef || !idFrontRef) return res.status(400).json({ error: 'A live selfie and the ID front capture are required.' });
  if (DOC_BACK_REQUIRED.includes(docType) && !idBackRef) {
    return res.status(400).json({ error: 'The back of this document is required for National ID and Driver\u2019s Licence.' });
  }
  const seeker = db.seekers.find(s => s.id === link.seekerId);
  if (!seeker) return res.status(404).json({ error: 'The account for this link was not found.' });
  const usedFallback = [selfieRef, idFrontRef, idBackRef].some(r => r === 'fallback');
  seeker.verification = {
    status: usedFallback ? 'pending_review' : 'verified', // see header — fallback is never auto-verified
    docType, selfieRef: String(selfieRef), idFrontRef: String(idFrontRef),
    idBackRef: idBackRef ? String(idBackRef) : null, submittedAt: new Date().toISOString()
  };
  link.used = true;
  store.save();
  res.json({ ok: true, status: seeker.verification.status,
    message: usedFallback
      ? 'Verification submitted — pending review. A fallback capture cannot be verified automatically.'
      : 'Verification submitted.' });
});

module.exports = router;
