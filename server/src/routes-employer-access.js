'use strict';
/**
 * Public employer self-serve access (2026-12-11).
 *
 * Employers have no accounts on MatchWork: the private invite link IS
 * the credential, and only its hash is stored. Until now an employee
 * created every link by hand in the admin panel. This router is the
 * public front door next to that:
 *
 *   POST /api/employer-access/request  { company, email, contactPerson? }
 *     - an invite already exists for that email (and is not revoked,
 *       frozen or paused): its token is REGENERATED — the old link
 *       dies — and the fresh link is emailed;
 *     - otherwise (company required): a new invite is created with
 *       source 'self' and the standard journey applies unchanged —
 *       the employer submits their job through the link and an
 *       employee still approves it before matching starts;
 *     - either way the response is the SAME uniform message, so the
 *       endpoint never reveals whether an email was known, and a mail
 *       failure never changes the response (sendMail never throws,
 *       and the send itself is fire-and-forget via notify.js).
 *
 *   GET /api/employer-access/status
 *     Public Founding Employers availability for the homepage offer
 *     copy: { foundingOpen, spotsLeft }.
 *
 * The endpoint is email-sending, so it carries its own strict rate
 * limit on top of the global /api one.
 */
const express = require('express');
const store = require('./store');
const { newToken, hashToken, newId } = require('./security');
const { rateLimit } = require('./ratelimit');
const { assignFounding, foundingSpotsLeft } = require('./money');
const { sendEmployerAccessLink, notifyAdminEmployerSignup } = require('./notify');

const router = express.Router();

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const UNIFORM = { ok: true, message: 'Check your email for your MatchWork employer link.' };

const requestLimit = rateLimit({
  windowMs: 15 * 60 * 1000, max: 10,
  message: 'Too many requests — please wait a few minutes and try again.'
});

router.post('/request', requestLimit, (req, res) => {
  const db = store.get();
  const b = req.body || {};
  const email = String(b.email || '').trim().toLowerCase();
  // An unusable email shape can neither create an invite nor receive
  // a link — the response stays uniform either way.
  if (!EMAIL_RE.test(email)) return res.json(UNIFORM);

  // The employer's existing invite for this email, if any. Paused,
  // revoked and frozen links are NOT revived by a resend — those are
  // deliberate platform states the team controls.
  const existing = db.invites
    .filter(i => i.contactEmail && String(i.contactEmail).trim().toLowerCase() === email
      && i.status !== 'revoked' && i.status !== 'frozen' && !i.paused)
    .sort((a, b) => String(b.createdAt || '').localeCompare(String(a.createdAt || '')))[0];

  if (existing) {
    // Fresh link: regenerate the token (only its hash is stored), so
    // the link the employer had before stops working immediately.
    const token = newToken();
    existing.tokenHash = hashToken(token);
    if (b.contactPerson && !existing.contactPerson) existing.contactPerson = String(b.contactPerson).trim();
    if (b.phone && !existing.contactPhone) existing.contactPhone = String(b.phone).trim();
    store.save();
    sendEmployerAccessLink(existing, token);
    return res.json(UNIFORM);
  }

  // A brand-new employer needs a company name for the invite record.
  // Without one there is nothing sensible to create — still uniform.
  const company = String(b.company || '').trim();
  if (!company) return res.json(UNIFORM);

  const token = newToken();
  const inv = {
    id: newId('inv'), tokenHash: hashToken(token), employerName: company, contactEmail: email,
    contactPerson: b.contactPerson ? String(b.contactPerson).trim() : '',
    contactPhone: b.phone ? String(b.phone).trim() : '',
    status: 'created', createdAt: new Date().toISOString(), jobId: null, pendingRevision: null,
    releases: [], decision: {}, handover: {},
    chat: { messages: [], strikesEmployer: 0, strikesSeeker: 0, paused: false },
    source: 'self', paused: false
  };
  // Founding Employers: self-serve employers take a founding slot on
  // exactly the same terms as staff-created ones (money.js).
  assignFounding(db, inv);
  db.invites.push(inv);
  store.save();
  sendEmployerAccessLink(inv, token);
  // Tell the platform admin a new employer signed up (Thomas,
  // 2026-12-14). Only this new-invite branch notifies — the resend
  // branch above never does.
  notifyAdminEmployerSignup(db, inv);
  return res.json(UNIFORM);
});

router.get('/status', (req, res) => {
  const spotsLeft = foundingSpotsLeft(store.get());
  res.json({ foundingOpen: spotsLeft > 0, spotsLeft });
});

module.exports = router;
