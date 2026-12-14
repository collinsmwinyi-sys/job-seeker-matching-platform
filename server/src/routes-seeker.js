'use strict';
/** Seeker-facing API: auth, profile, verification, interview, matches, applications, chat replies. */
const express = require('express');
const store = require('./store');
const { hashPassword, verifyPassword, newId, newToken, hashToken } = require('./security');
const auth = require('./auth');
const { seekerComplete, matchesForSeeker } = require('./matching');
const { DOC_TYPES, DOC_BACK_REQUIRED } = require('./money');
const { scanMessage } = require('./filter');
const { scorePart1 } = require('./interview');
const { verifyIdentity } = require('./integrations');
const { issueEmailVerification, notifyNewMatches, notifyEmployerMatches, notifyAdminSeekerSignup, notifySeekerWelcome } = require('./notify');
const { matchedSeekers } = require('./routes-employer');

const router = express.Router();

function publicSeeker(s) {
  const steps = seekerComplete(s);
  return {
    id: s.id, name: s.name, email: s.email, phone: s.phone || '', createdAt: s.createdAt,
    emailVerified: !!s.emailVerified,
    needs_verification: steps.verified ? false : true,
    verification: { status: s.verification.status, docType: s.verification.docType || null },
    profile: s.profile,
    steps,
    interview: {
      part1: { done: s.interview.part1.done, score: s.interview.part1.score, summary: s.interview.part1.summary },
      // Part 2 answer METADATA (question, mode, duration, typed text /
      // transcript) — the seeker's own record, shown on their video
      // summary screen after a fresh login. No media is stored server-side.
      part2: { done: s.interview.part2.done, answers: s.interview.part2.answers }
    }
  };
}

/* Phone numbers (Thomas, 2026-12-14: "MatchWork should have phone
 * number — registering and all"): collected at registration, editable
 * from the profile. Stored as typed (trimmed); validity = 9–15 digits
 * once spaces/dashes/brackets are removed, an optional leading + kept. */
function cleanPhone(v) {
  const raw = String(v || '').trim();
  const digits = raw.replace(/\D/g, '');
  if (digits.length < 9 || digits.length > 15) return null;
  return raw.startsWith('+') ? '+' + digits : digits;
}

function emptySeeker(name, email, passwordHash, phone) {
  return {
    id: newId('seeker'), name, email, phone: phone || '', passwordHash, createdAt: new Date().toISOString(),
    // Email verification: emailVerified flips via POST
    // /api/auth/verify-email; only the token's hash is stored (see
    // notify.js / routes-auth.js). emailGate (set at registration,
    // Thomas 2026-12-15) means the account cannot log in until the
    // emailed link is clicked; accounts created before the gate have
    // no flag and keep logging in as before.
    emailVerified: false, emailVerifiedAt: null, emailVerifyTokenHash: null, emailVerifyExpiresAt: null, emailGate: false,
    followUpSentAt: null, // one-week unverified follow-up email (notify.runFollowUpSweep)
    verification: { status: 'unverified', docType: null, selfieRef: null, idFrontRef: null, idBackRef: null, submittedAt: null },
    profile: { location: '', field: '', category: '', pathways: [], skills: [], experience: '', desiredRoles: [], workModes: ['remote', 'hybrid', 'onsite'], internPayPref: 'any', jobTypePref: 'any', cvFileName: '', cvText: '', cvStorageId: '', documents: [] },
    interview: { keywords: [], part1: { done: false, thread: [], score: null, summary: '', completedAt: null }, part2: { done: false, answers: [], completedAt: null } }
  };
}

/* ---------- Auth ---------- */

// Register saves the account but does NOT log the seeker in.
router.post('/register', (req, res) => {
  const { name, email, password, phone } = req.body || {};
  if (!name || !email || !password || !phone) return res.status(400).json({ error: 'Name, email, phone number and password are required.' });
  if (String(password).length < 8) return res.status(400).json({ error: 'Password must be at least 8 characters.' });
  const clean = cleanPhone(phone);
  if (!clean) return res.status(400).json({ error: 'Enter a valid phone number.' });
  const db = store.get();
  const normEmail = String(email).trim().toLowerCase();
  if (db.seekers.some(s => s.email === normEmail)) return res.status(409).json({ error: 'An account with this email already exists.' });
  const seeker = emptySeeker(String(name).trim(), normEmail, hashPassword(password), clean);
  // Registration finishes by email (Thomas, 2026-12-15): the account
  // cannot log in until the verification link is clicked. The
  // MW_EMAIL_GATE=off switch exists only for the local test harnesses.
  if (process.env.MW_EMAIL_GATE !== 'off') seeker.emailGate = true;
  // Issue the email-verification token and email the #verify= link
  // (fire-and-forget — a mail failure never affects registration).
  issueEmailVerification(seeker);
  // Tell the platform admin a new seeker signed up (Thomas, 2026-12-14;
  // fire-and-forget like every notify helper).
  notifyAdminSeekerSignup(db, seeker);
  // Welcome the seeker with the next steps (Thomas, 2026-12-14).
  notifySeekerWelcome(db, seeker);
  db.seekers.push(seeker);
  store.save();
  res.status(201).json({ ok: true, message: 'Account saved — click the link in your email to finish registering, then log in.', seeker: publicSeeker(seeker) });
});

// Login: accounts registered since the email gate (emailGate) must
// have clicked their emailed link first; older accounts are unaffected.
router.post('/login', (req, res) => {
  const { email, password } = req.body || {};
  const db = store.get();
  const seeker = db.seekers.find(s => s.email === String(email || '').trim().toLowerCase());
  if (!seeker || !verifyPassword(password || '', seeker.passwordHash)) {
    return res.status(401).json({ error: 'Email or password is incorrect.' });
  }
  // Checked only after the password proves this is the account holder,
  // so the paused state never leaks to anyone guessing emails.
  if (seeker.paused) {
    return res.status(403).json({ error: 'Your account is paused — contact MatchWork.' });
  }
  if (seeker.emailGate && !seeker.emailVerified) {
    return res.status(403).json({ error: 'Please finish registering first — click the link in the email we sent to confirm your address, then log in.', code: 'email_unverified' });
  }
  const token = auth.createSession('seeker', seeker.id);
  auth.setSessionCookie(req, res, token);
  // Cookie-only auth: the session token is never returned in the body.
  res.json({ ok: true, seeker: publicSeeker(seeker) });
});

router.post('/logout', auth.requireSeeker, (req, res) => {
  auth.destroySession(auth.tokenFromReq(req));
  auth.clearSessionCookie(res);
  res.json({ ok: true });
});

router.get('/me', auth.requireSeeker, (req, res) => res.json({ seeker: publicSeeker(req.seeker) }));

/* Rename the account (the Settings screen offers it). */
router.patch('/me', auth.requireSeeker, (req, res) => {
  const { name } = req.body || {};
  if (name && String(name).trim()) req.seeker.name = String(name).trim();
  store.save();
  res.json({ ok: true, seeker: publicSeeker(req.seeker) });
});

/* ---------- Profile ---------- */

router.put('/profile', auth.requireSeeker, (req, res) => {
  const b = req.body || {};
  const p = req.seeker.profile;
  for (const k of ['location', 'field', 'category', 'experience', 'internPayPref', 'cvFileName', 'cvText', 'cvStorageId']) {
    if (b[k] !== undefined) p[k] = String(b[k]);
  }
  for (const k of ['pathways', 'skills', 'desiredRoles', 'workModes']) {
    if (Array.isArray(b[k])) p[k] = b[k].map(x => String(x));
  }
  // Job-type preference: 'any' (default) shows both kinds; an exclusive
  // preference filters the other kind out of matching entirely.
  if (['any', 'permanent-only', 'contract-only'].includes(b.jobTypePref)) p.jobTypePref = b.jobTypePref;
  // Phone lives on the account (set at registration); the profile form
  // can correct it. An invalid value is refused, never silently stored.
  if (b.phone !== undefined) {
    const clean = cleanPhone(b.phone);
    if (!clean) return res.status(400).json({ error: 'Enter a valid phone number.' });
    req.seeker.phone = clean;
  }
  if (Array.isArray(b.documents)) {
    const DOC_KEYS = ['education', 'licence', 'certificate', 'transcript'];
    p.documents = b.documents
      .filter(d => d && DOC_KEYS.includes(d.type))
      .slice(0, 20)
      .map(d => ({ type: String(d.type), title: String(d.title || ''), fileName: String(d.fileName || ''), storageId: String(d.storageId || '') }));
  }
  store.save();
  res.json({ ok: true, seeker: publicSeeker(req.seeker) });
});

/* ---------- Verification ---------- */

/**
 * Verification submission. The client sends capture REFERENCES/metadata
 * (e.g. storage keys or capture ids for the selfie and ID images) — the
 * image bytes themselves are handled by the capture flow, not this API.
 *
 * Rules: docType must be National ID, Driver's Licence or Passport; the ID
 * back capture is required for National ID and Driver's Licence, optional
 * for Passport.
 *
 * HONESTY RULES: the decision runs through integrations.verifyIdentity().
 * With no provider configured (FACE_VERIFY_PROVIDER unset/"none") NO face
 * comparison is performed and NOBODY is verified automatically — every
 * submission is stored as 'pending_review' and a member of the team gives
 * the okay in the Verifications tab (Thomas, 2026-12-15). A submission
 * that relied on the "camera won't work" fallback (any capture ref equal
 * to 'fallback') is likewise NEVER auto-verified, whatever the provider
 * says. When a provider IS configured, only its "pass" verifies; a
 * "pending" verdict lands in pending_review with the reason stored.
 */
router.post('/verification', auth.requireSeeker, async (req, res) => {
  const { docType, selfieRef, idFrontRef, idBackRef } = req.body || {};
  if (!DOC_TYPES.includes(docType)) {
    return res.status(400).json({ error: `Document type must be one of: ${DOC_TYPES.join(', ')}.` });
  }
  if (!selfieRef || !idFrontRef) return res.status(400).json({ error: 'A live selfie and the ID front capture are required.' });
  if (DOC_BACK_REQUIRED.includes(docType) && !idBackRef) {
    return res.status(400).json({ error: 'The back of this document is required for National ID and Driver\u2019s Licence.' });
  }
  const usedFallback = [selfieRef, idFrontRef, idBackRef].some(r => r === 'fallback');
  let status = 'pending_review'; // fallback default — provider result is ignored for fallback captures
  let providerFields = {};
  if (!usedFallback) {
    const verdict = await verifyIdentity({ docType, selfieRef: String(selfieRef), idFrontRef: String(idFrontRef), idBackRef: idBackRef ? String(idBackRef) : null });
    status = verdict.outcome === 'pass' ? 'verified' : 'pending_review';
    providerFields = { providerReason: verdict.reason || null };
    if (verdict.provider && verdict.provider !== 'none') {
      providerFields.provider = verdict.provider;
    }
  }
  req.seeker.verification = {
    status,
    docType, selfieRef: String(selfieRef), idFrontRef: String(idFrontRef),
    idBackRef: idBackRef ? String(idBackRef) : null, submittedAt: new Date().toISOString(),
    ...providerFields
  };
  store.save();
  res.json({ ok: true, verification: req.seeker.verification,
    message: usedFallback
      ? 'Verification submitted — pending review. A fallback capture cannot be verified automatically.'
      : status === 'pending_review'
        ? 'Verification submitted — pending review.'
        : 'Verification submitted.' });
});

/* ---------- Phone verification link (Phase 2) ----------
 * Creates a single-use, ~30-minute link the seeker opens on their phone
 * (the desktop screen shows it as a QR code). Only the token hash is
 * stored; creating a new link replaces the seeker's unused ones. The
 * public half lives in routes-verify.js. */
router.post('/verification-link', auth.requireSeeker, (req, res) => {
  const db = store.get();
  db.verifyLinks = (db.verifyLinks || []).filter(l => l.seekerId !== req.seeker.id || l.used);
  const token = newToken();
  const expiresAt = Date.now() + 30 * 60 * 1000;
  db.verifyLinks.push({ tokenHash: hashToken(token), seekerId: req.seeker.id, email: req.seeker.email, expiresAt, used: false, createdAt: new Date().toISOString() });
  store.save();
  res.status(201).json({ ok: true, token, expiresAt: new Date(expiresAt).toISOString() });
});

/* ---------- Change password (Phase 2; the Settings screen offers it) ---------- */

router.post('/change-password', auth.requireSeeker, (req, res) => {
  const { currentPassword, newPassword } = req.body || {};
  if (!verifyPassword(currentPassword || '', req.seeker.passwordHash)) {
    return res.status(401).json({ error: 'Your current password isn\'t right.' });
  }
  if (!newPassword || String(newPassword).length < 8) return res.status(400).json({ error: 'The new password must be at least 8 characters.' });
  req.seeker.passwordHash = hashPassword(newPassword);
  store.save();
  res.json({ ok: true });
});

/* ---------- Introduction interview ---------- */

// Part 1 (chat thread). A Part 1 retake re-locks Part 2, as on the platform.
// Score, summary and keywords are computed SERVER-SIDE from the thread
// (see src/interview.js). Any client-posted score/summary/keywords are
// ignored — posting score:98 with hand-picked keywords no longer games
// matching.
router.post('/interview/part1', auth.requireSeeker, (req, res) => {
  const { thread } = req.body || {};
  if (!Array.isArray(thread)) return res.status(400).json({ error: 'thread (array) is required.' });
  const scored = scorePart1(thread);
  req.seeker.interview.part1 = { done: true, thread, score: scored.score, summary: scored.summary, completedAt: new Date().toISOString() };
  req.seeker.interview.keywords = scored.keywords;
  req.seeker.interview.part2 = { done: false, answers: [], completedAt: null };
  store.save();
  res.json({ ok: true, seeker: publicSeeker(req.seeker) });
});

// Part 2 (video answers metadata: question, mode, duration, text/transcript).
router.post('/interview/part2', auth.requireSeeker, (req, res) => {
  const { answers } = req.body || {};
  if (!Array.isArray(answers) || !answers.length) return res.status(400).json({ error: 'answers (non-empty array) is required.' });
  for (const a of answers) {
    if (!a || !a.question || !['video', 'audio', 'typed'].includes(a.mode)) {
      return res.status(400).json({ error: 'Each answer needs a question and a mode of video, audio or typed.' });
    }
  }
  req.seeker.interview.part2 = {
    done: true,
    answers: answers.map(a => ({ question: String(a.question), mode: a.mode, durationSec: Number(a.durationSec) || 0, text: a.text || '', transcript: a.transcript || '', mediaRef: a.mediaRef || null })),
    completedAt: new Date().toISOString()
  };
  store.save();
  res.json({ ok: true, seeker: publicSeeker(req.seeker) });
});

/* ---------- Matching ---------- */

function publicJob(job, extra) {
  return {
    id: job.id, title: job.title, employer: job.employer, location: job.location,
    field: job.field, category: job.category || '', pathway: job.pathway || null,
    status: job.status || 'open',
    workMode: job.workMode, pay: job.pay || null, skills: job.skills || [],
    jobType: job.jobType === 'contract' ? 'contract' : 'permanent',
    contractMonths: job.jobType === 'contract' ? (job.contractMonths || null) : null,
    contractRenewable: job.jobType === 'contract' ? !!job.contractRenewable : false,
    requiredDocs: job.requiredDocs || [], requiredDocsNote: job.requiredDocsNote || '',
    interviewRequired: job.interviewRequired !== false,
    description: job.description || '', duties: job.duties || '',
    ...(extra || {})
  };
}

// A seeker only ever sees their OWN matches (score >= 50). There is no
// endpoint anywhere that lists all jobs to a seeker.
router.get('/matches', auth.requireSeeker, (req, res) => {
  const db = store.get();
  const steps = seekerComplete(req.seeker);
  const rawMatches = matchesForSeeker(db, req.seeker);
  // New-match email notification (fire-and-forget, de-duplicated on the
  // seeker record — see notify.js). The first run only sets the baseline.
  if (notifyNewMatches(db, req.seeker, rawMatches)) store.save();
  // Employer mirror of the same run: every approved employer's matched
  // candidates are recomputed and genuinely new ones are emailed to the
  // employer (baseline-then-diff on the invite record — see notify.js).
  // This runs on a seeker's matching run because that is when new
  // matches actually appear.
  let employerChanged = false;
  for (const inv of db.invites) {
    if (inv.status !== 'approved' || !inv.jobId || inv.paused) continue;
    if (notifyEmployerMatches(db, inv, matchedSeekers(db, inv))) employerChanged = true;
  }
  if (employerChanged) store.save();
  const matches = rawMatches
    .map(m => ({ ...publicJob(m.job), score: m.score, matchedSkills: m.matchedSkills, missingSkills: m.missingSkills, reasons: m.reasons }));
  res.json({ steps, complete: steps.complete, matches, notMatchedYet: steps.complete && matches.length === 0 });
});

/* ---------- Applications ---------- */

router.post('/applications', auth.requireSeeker, (req, res) => {
  const { jobId } = req.body || {};
  const db = store.get();
  const match = matchesForSeeker(db, req.seeker).find(m => m.job.id === jobId);
  if (!match) return res.status(403).json({ error: 'You can only apply to a job you are matched with (score 50 or above).' });
  if (db.applications.some(a => a.seekerId === req.seeker.id && a.jobId === jobId)) {
    return res.status(409).json({ error: 'You have already applied to this job.' });
  }
  const required = match.job.requiredDocs || [];
  const documentsProvided = (req.seeker.profile.documents || [])
    .filter(d => d && required.includes(d.type))
    .map(d => ({ type: d.type, title: d.title || '', fileName: d.fileName || '', storageId: d.storageId || '' }));
  const app = {
    id: newId('app'), seekerId: req.seeker.id, jobId, appliedAt: new Date().toISOString(),
    matchScore: match.score, jobInterview: { done: false, thread: [], completedAt: null },
    outcome: 'In Review', stagedOutcome: null, documentsProvided
  };
  db.applications.push(app);
  store.save();
  res.status(201).json({ ok: true, application: publicApplication(db, app) });
});

router.post('/applications/:id/job-interview', auth.requireSeeker, (req, res) => {
  const db = store.get();
  const app = db.applications.find(a => a.id === req.params.id && a.seekerId === req.seeker.id);
  if (!app) return res.status(404).json({ error: 'Application not found.' });
  const { thread } = req.body || {};
  if (!Array.isArray(thread)) return res.status(400).json({ error: 'thread (array) is required.' });
  app.jobInterview = { done: true, thread, completedAt: new Date().toISOString() };
  if (app.outcome === 'In Review') app.outcome = 'AI Interview Completed / In Review';
  store.save();
  res.json({ ok: true, application: publicApplication(db, app) });
});

function publicApplication(db, app) {
  const job = db.jobs.find(j => j.id === app.jobId);
  // The seeker reads ONLY the approved outcome. A staged outcome is an
  // admin-side value and is never exposed here.
  return {
    id: app.id, jobId: app.jobId, appliedAt: app.appliedAt, matchScore: app.matchScore,
    job: job ? publicJob(job) : null, jobInterviewDone: app.jobInterview.done, outcome: app.outcome,
    documentsProvided: app.documentsProvided || []
  };
}

router.get('/applications', auth.requireSeeker, (req, res) => {
  const db = store.get();
  res.json({ applications: db.applications.filter(a => a.seekerId === req.seeker.id).map(a => publicApplication(db, a)) });
});

/* ---------- Employer interview chat (candidate side) ---------- */

router.get('/chats', auth.requireSeeker, (req, res) => {
  const db = store.get();
  const chats = db.invites
    .filter(inv => inv.releases.some(r => r.seekerId === req.seeker.id && r.released))
    .map(inv => ({ inviteId: inv.id, employer: inv.employerName, jobId: inv.jobId, paused: inv.chat.paused, strikes: inv.chat.strikesSeeker, messages: inv.chat.messages.filter(m => m.seekerId === req.seeker.id) }));
  res.json({ chats });
});

router.post('/chats/:inviteId/messages', auth.requireSeeker, (req, res) => {
  const db = store.get();
  const inv = db.invites.find(i => i.id === req.params.inviteId);
  if (!inv || !inv.releases.some(r => r.seekerId === req.seeker.id && r.released)) {
    return res.status(404).json({ error: 'Chat not found.' });
  }
  if (inv.chat.paused) return res.status(423).json({ error: 'This chat is paused. The platform team has been notified.' });
  const text = String((req.body || {}).text || '').trim();
  if (!text) return res.status(400).json({ error: 'Message text is required.' });
  const { blocked, redacted } = scanMessage(text);
  if (blocked) {
    inv.chat.strikesSeeker += 1;
    db.blockedLog.push({ id: newId('blk'), inviteId: inv.id, seekerId: req.seeker.id, side: 'seeker', redacted, at: new Date().toISOString() });
    if (inv.chat.strikesSeeker >= 3) inv.chat.paused = true;
    store.save();
    return res.status(422).json({ error: 'Contact details can\u2019t be shared here — all communication stays on the platform.', strikes: inv.chat.strikesSeeker, paused: inv.chat.paused });
  }
  const msg = { id: newId('msg'), seekerId: req.seeker.id, side: 'seeker', text, at: new Date().toISOString() };
  inv.chat.messages.push(msg);
  store.save();
  res.status(201).json({ ok: true, message: msg });
});

module.exports = router;
