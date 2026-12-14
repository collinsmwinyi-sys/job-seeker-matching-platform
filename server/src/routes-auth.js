'use strict';
/**
 * Self-service password reset by email, and email verification
 * (public, no session required).
 *
 *   POST /api/auth/forgot-password { email }
 *     ALWAYS answers 200 with the same generic message, whether or not an
 *     account exists for the email — the endpoint must not leak which
 *     emails are registered (no enumeration). When a seeker DOES exist, a
 *     fresh reset token is generated: only its SHA-256 hash is stored on
 *     the seeker record (resetTokenHash + resetTokenExpiresAt, 60
 *     minutes), and the raw token goes out in the emailed link
 *     https://matchwork.co.ke/#reset=<token> via integrations.sendMail
 *     (SMTP once configured; MAIL_CAPTURE_FILE test mode until then). A
 *     mail failure never changes the response — it is logged server-side.
 *     Requesting a new link replaces (invalidates) the previous token.
 *
 *   POST /api/auth/reset-password { token, password }
 *     Password minimum 8. On a hash match that has not expired: the
 *     password is set with the shared hashPassword helper, the reset
 *     fields are cleared (the token is single-use), and the seeker's
 *     existing sessions are invalidated — exactly like the admin-assisted
 *     reset, which remains as the fallback for extreme cases
 *     (routes-admin.js POST /seekers/:id/reset-password).
 *
 * Both endpoints are rate-limited per IP (stricter than the global API
 * cap) using the shared ratelimit helper.
 *
 *   POST /api/auth/verify-email { token }
 *     Consumes the email-verification token issued at registration by
 *     notify.issueEmailVerification() (same storage pattern: only the
 *     SHA-256 hash lives on the seeker — emailVerifyTokenHash +
 *     emailVerifyExpiresAt, 24 hours — and the emailed link is
 *     https://matchwork.co.ke/#verify=<token>). On a hash match that has
 *     not expired: emailVerified is set (with emailVerifiedAt), the token
 *     fields are cleared (single-use), and an expired token is burned so
 *     it cannot be tried again. Invalid and expired links get one
 *     identical 400 message. Since 2026-12-15 (Thomas's decision) the
 *     click FINISHES registration: accounts created from then on carry
 *     emailGate and cannot log in until verified (see routes-seeker
 *     login). Accounts created earlier are grandfathered.
 *
 *   POST /api/auth/resend-verification { email }
 *     Re-issues the link for a gated, still-unverified account (a fresh
 *     token replaces the old one). The response is uniform so it never
 *     reveals whether an account exists.
 */
const express = require('express');
const store = require('./store');
const { hashPassword, newToken, hashToken } = require('./security');
const { rateLimit } = require('./ratelimit');
const { sendMail } = require('./integrations');
const { issueEmailVerification } = require('./notify');

const router = express.Router();

const GENERIC_MESSAGE = 'If an account exists for that email, a reset link is on its way. The link works for 1 hour.';
const INVALID_MESSAGE = 'This reset link is invalid or has expired. Please request a new one.';
const RESET_TTL_MS = 60 * 60 * 1000; // 1 hour
const RESET_BASE_URL = String(process.env.PUBLIC_BASE_URL || 'https://matchwork.co.ke').replace(/\/+$/, '');

const forgotLimit = rateLimit({
  windowMs: 15 * 60 * 1000, max: 10,
  message: 'Too many password reset requests — please wait a few minutes and try again.'
});
const resetLimit = rateLimit({
  windowMs: 15 * 60 * 1000, max: 20,
  message: 'Too many password reset attempts — please wait a few minutes and try again.'
});
const verifyLimit = rateLimit({
  windowMs: 15 * 60 * 1000, max: 20,
  message: 'Too many verification attempts — please wait a few minutes and try again.'
});

router.post('/forgot-password', forgotLimit, async (req, res) => {
  const email = String((req.body || {}).email || '').trim().toLowerCase();
  const db = store.get();
  const seeker = email ? db.seekers.find(s => s.email === email) : null;
  if (seeker) {
    const token = newToken(); // 32 random bytes, hex — only the hash is stored
    seeker.resetTokenHash = hashToken(token);
    seeker.resetTokenExpiresAt = Date.now() + RESET_TTL_MS;
    store.save();
    const link = `${RESET_BASE_URL}/#reset=${token}`;
    const result = await sendMail({
      to: seeker.email,
      subject: 'Reset your MatchWork password',
      text: [
        'We received a request to reset your MatchWork password.',
        '',
        `Set a new password here: ${link}`,
        '',
        'This link works for 1 hour. If you didn\'t ask for this, ignore this email — your password will not change.',
        '',
        '— The MatchWork team'
      ].join('\n')
    });
    if (!result.sent) {
      console.error(`[auth] Password reset email to ${seeker.email} was not sent (mode=${result.mode}${result.error ? `: ${result.error}` : ''}).`);
    }
  }
  // Identical response either way — no account enumeration.
  res.json({ ok: true, message: GENERIC_MESSAGE });
});

router.post('/reset-password', resetLimit, (req, res) => {
  const { token, password } = req.body || {};
  if (!password || String(password).length < 8) {
    return res.status(400).json({ error: 'The new password must be at least 8 characters.' });
  }
  if (!token) return res.status(400).json({ error: INVALID_MESSAGE });
  const db = store.get();
  const tokenHash = hashToken(String(token));
  const seeker = db.seekers.find(s => s.resetTokenHash && s.resetTokenHash === tokenHash);
  if (!seeker) return res.status(400).json({ error: INVALID_MESSAGE });
  if (!seeker.resetTokenExpiresAt || Date.now() > seeker.resetTokenExpiresAt) {
    // Expired: burn the token so it cannot be tried again.
    seeker.resetTokenHash = null;
    seeker.resetTokenExpiresAt = null;
    store.save();
    return res.status(400).json({ error: INVALID_MESSAGE });
  }
  seeker.passwordHash = hashPassword(password);
  seeker.resetTokenHash = null; // single-use
  seeker.resetTokenExpiresAt = null;
  db.sessions = db.sessions.filter(s => !(s.kind === 'seeker' && s.userId === seeker.id));
  store.save();
  res.json({ ok: true, message: 'Your password has been reset — you can now log in with your new password.' });
});

const INVALID_VERIFY_MESSAGE = 'This verification link is invalid or has expired.';

router.post('/verify-email', verifyLimit, (req, res) => {
  const { token } = req.body || {};
  if (!token) return res.status(400).json({ error: INVALID_VERIFY_MESSAGE });
  const db = store.get();
  const tokenHash = hashToken(String(token));
  const seeker = db.seekers.find(s => s.emailVerifyTokenHash && s.emailVerifyTokenHash === tokenHash);
  if (!seeker) return res.status(400).json({ error: INVALID_VERIFY_MESSAGE });
  if (!seeker.emailVerifyExpiresAt || Date.now() > seeker.emailVerifyExpiresAt) {
    // Expired: burn the token so it cannot be tried again.
    seeker.emailVerifyTokenHash = null;
    seeker.emailVerifyExpiresAt = null;
    store.save();
    return res.status(400).json({ error: INVALID_VERIFY_MESSAGE });
  }
  seeker.emailVerified = true;
  seeker.emailVerifiedAt = new Date().toISOString();
  seeker.emailVerifyTokenHash = null; // single-use
  seeker.emailVerifyExpiresAt = null;
  store.save();
  res.json({ ok: true, message: 'Your email address is verified — thank you.' });
});

router.post('/resend-verification', verifyLimit, (req, res) => {
  const email = String((req.body || {}).email || '').trim().toLowerCase();
  const db = store.get();
  const seeker = email ? db.seekers.find(s => s.email === email) : null;
  if (seeker && seeker.emailGate && !seeker.emailVerified) {
    issueEmailVerification(seeker); // fresh token — the old link dies
    store.save();
  }
  res.json({ ok: true, message: 'If that account is waiting for confirmation, we have sent the email again.' });
});

module.exports = router;
