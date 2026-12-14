'use strict';
/** Admin API: owner + employee (staff/admin/manager) auth, jobs,
 *  seekers, applications/outcomes (two-step: stage then approve),
 *  employer invites, team, payments. Roles are cumulative — see the
 *  role-gates comment above the Zoho section. */
const express = require('express');
const store = require('./store');
const { hashPassword, verifyPassword, newId, newToken, hashToken } = require('./security');
const auth = require('./auth');
const { OUTCOMES, MONEY_PLAN, assignFounding, isFoundingActive } = require('./money');
const { confirmInterviewFee } = require('./fees');
const { scoreJob, matchesForSeeker } = require('./matching');
const { notifyOutcome, notifyRelease, notifyEmployerApproved, BASE_URL } = require('./notify');
const { exchangeZohoCode, setStoredZohoRefreshToken, setStoredZohoClient, zohoClientId, zohoClientSecret, setStoredMpesa, mpesaSettingsSummary } = require('./integrations');
const { rateLimit } = require('./ratelimit');
const seed = require('./seed');

const router = express.Router();

/* The Zoho OAuth exchange trades a single-use code for the mail
 * integration's long-lived credential — throttle it like the other
 * credential endpoints (cf. routes-auth.js). */
const zohoExchangeLimit = rateLimit({
  windowMs: 15 * 60 * 1000, max: 10,
  message: 'Too many Zoho exchange attempts — please wait a few minutes and try again.'
});

/* ---------- Admin auth ---------- */

// First-run setup: only works while no owner password exists. If
// ADMIN_PASSWORD is set in the environment it takes precedence and this
// endpoint stays closed.
router.post('/setup', (req, res) => {
  const db = store.get();
  if (process.env.ADMIN_PASSWORD) return res.status(403).json({ error: 'Admin password is set via ADMIN_PASSWORD in the environment.' });
  if (db.owner) return res.status(403).json({ error: 'Admin access is already set up.' });
  const { password } = req.body || {};
  if (!password || String(password).length < 8) return res.status(400).json({ error: 'Choose an admin password of at least 8 characters.' });
  db.owner = { passwordHash: hashPassword(password) };
  store.save();
  res.status(201).json({ ok: true, message: 'Admin access created — now log in.' });
});

// Owner logs in with the password alone; staff with email + password.
/* Constant-time comparison for the env-configured owner password
   (audit, 2026-12-15): digests are compared so the check does not
   leak the password through timing. */
function pwEnvEqual(given, expected) {
  const crypto = require('crypto');
  const a = crypto.createHash('sha256').update(String(given || '')).digest();
  const b = crypto.createHash('sha256').update(String(expected || '')).digest();
  return crypto.timingSafeEqual(a, b);
}

router.post('/login', (req, res) => {
  const { email, password } = req.body || {};
  const db = store.get();
  if (!email) {
    const ok = process.env.ADMIN_PASSWORD
      ? pwEnvEqual(password, process.env.ADMIN_PASSWORD)
      : (db.owner && verifyPassword(password || '', db.owner.passwordHash));
    if (!ok) return res.status(401).json({ error: 'Admin password is incorrect.' });
    const token = auth.createSession('admin', 'owner');
    auth.setSessionCookie(req, res, token);
    // Cookie-only auth: the session token is never returned in the body.
    return res.json({ ok: true, role: 'owner' });
  }
  const staff = db.staff.find(s => s.email === String(email).trim().toLowerCase());
  if (!staff || !staff.active || !verifyPassword(password || '', staff.passwordHash)) {
    return res.status(401).json({ error: 'Staff email or password is incorrect, or the account is inactive.' });
  }
  const token = auth.createSession('admin', staff.id);
  auth.setSessionCookie(req, res, token);
  const role = store.staffRoleOf(staff);
  // A flagged employee (new account, or a password reset) lands on the
  // forced set-password screen — the panel reads the flag from here
  // (and from /me on a session restore).
  res.json({ ok: true, role, mustChangePassword: !!staff.mustChangePassword, staff: { id: staff.id, name: staff.name, email: staff.email, role } });
});

router.post('/logout', auth.requireAdmin, (req, res) => {
  auth.destroySession(auth.tokenFromReq(req));
  auth.clearSessionCookie(res);
  res.json({ ok: true });
});

router.get('/me', auth.requireAdmin, (req, res) => res.json({ admin: auth.adminSummary(req.admin) }));

/* The forced first-login password change (Thomas's rule, 2026-12-10,
 * mirroring StudyHuman's team flow): an employee account is created —
 * and reset — with a temporary password and mustChangePassword set.
 * This endpoint is the ONLY thing a flagged session may call (besides
 * sign-out and /me; requireAdmin enforces that): it sets the
 * employee's own password and clears the flag, and the workspace
 * opens. Once the flag has cleared, employees cannot change their
 * password here again — the owner/manager reset (PATCH /staff/:id)
 * is the route, and it re-flags the account. The Overall Admin is a
 * password-only account and never uses this endpoint. */
router.post('/staff/password', auth.requireAdmin, (req, res) => {
  if (req.admin.role === 'owner') return res.status(403).json({ error: 'Employee accounts only.' });
  if (!req.admin.mustChangePassword) {
    return res.status(403).json({ error: 'Your password is set. If you ever need a new one, the Overall Admin or a manager can reset it for you.' });
  }
  const { password } = req.body || {};
  if (!password || String(password).length < 8) return res.status(400).json({ error: 'The new password must be at least 8 characters.' });
  req.admin.staff.passwordHash = hashPassword(password);
  req.admin.staff.mustChangePassword = false;
  req.admin.mustChangePassword = false;
  store.save();
  res.json({ ok: true, admin: auth.adminSummary(req.admin) });
});

/* ---------- Jobs (all employee roles + owner) ---------- */

function jobFromBody(b, existing) {
  const job = existing || { id: newId('job'), status: 'open', createdAt: new Date().toISOString() };
  for (const k of ['title', 'employer', 'location', 'field', 'category', 'pathway', 'workMode', 'source']) {
    if (b[k] !== undefined) job[k] = b[k];
  }
  for (const k of ['skills', 'roles', 'keywords']) {
    if (Array.isArray(b[k])) job[k] = b[k].map(String);
  }
  // Written job description + roles & responsibilities (free text the
  // seeker reads on their match card). Trimmed and capped; legacy jobs
  // without them simply have no text to show.
  for (const k of ['description', 'duties']) {
    if (b[k] !== undefined) job[k] = String(b[k]).trim().slice(0, 4000);
  }
  // Employer-choice fields, same contract as the employer invite routes:
  // documents the employer asks candidates for, and whether the role
  // requires a candidate job interview.
  const DOC_KEYS = ['education', 'licence', 'certificate', 'transcript'];
  if (Array.isArray(b.requiredDocs)) job.requiredDocs = b.requiredDocs.map(String).filter(k => DOC_KEYS.includes(k));
  if (b.requiredDocsNote !== undefined) job.requiredDocsNote = String(b.requiredDocsNote);
  if (b.interviewRequired !== undefined) job.interviewRequired = b.interviewRequired !== false;
  if (b.pay !== undefined) job.pay = b.pay; // { kind: 'paid'|'unpaid', label, detail } or null
  // Job type: permanent is the default; contract fields only ever
  // exist on a contract role (same contract as the employer routes).
  if (b.jobType !== undefined) job.jobType = b.jobType === 'contract' ? 'contract' : 'permanent';
  if (b.contractMonths !== undefined) { const m = Number(b.contractMonths); job.contractMonths = Number.isFinite(m) && m >= 1 ? Math.round(m) : null; }
  if (b.contractRenewable !== undefined) job.contractRenewable = !!b.contractRenewable;
  job.jobType = job.jobType === 'contract' ? 'contract' : 'permanent';
  if (job.jobType !== 'contract') { job.contractMonths = null; job.contractRenewable = false; }
  else if (job.contractMonths != null) job.contractMonths = Math.round(Number(job.contractMonths)) || null;
  if (b.status && ['open', 'closed', 'filled'].includes(b.status)) {
    job.status = b.status;
    if (b.status === 'filled') { job.filledAt = job.filledAt || new Date().toISOString(); }
    else if (b.status === 'open') { job.filledAt = null; job.filledBy = null; }
  }
  return job;
}

router.post('/jobs', auth.requireAdmin, (req, res) => {
  const b = req.body || {};
  if (!b.title || !b.employer) return res.status(400).json({ error: 'Job title and employer are required.' });
  const db = store.get();
  const job = jobFromBody(b);
  job.source = job.source || 'admin';
  job.enteredBy = req.admin.staff ? req.admin.staff.name : 'Overall Admin';
  db.jobs.push(job);
  if (req.admin.staff) req.admin.staff.jobsEntered = (req.admin.staff.jobsEntered || 0) + 1;
  store.save();
  res.status(201).json({ ok: true, job });
});

router.get('/jobs', auth.requireAdmin, (req, res) => res.json({ jobs: store.get().jobs }));

router.patch('/jobs/:id', auth.requireAdmin, (req, res) => {
  const db = store.get();
  const job = db.jobs.find(j => j.id === req.params.id);
  if (!job) return res.status(404).json({ error: 'Job not found.' });
  jobFromBody(req.body || {}, job);
  store.save();
  res.json({ ok: true, job });
});

router.delete('/jobs/:id', auth.requireAdmin, auth.requireOwner, (req, res) => {
  const db = store.get();
  db.jobs = db.jobs.filter(j => j.id !== req.params.id);
  store.save();
  res.json({ ok: true });
});

/* ---------- Role gates (cumulative: staff < admin < manager < owner) ----------
 * Every route below names the lowest role allowed on it; higher roles
 * inherit. Staff: seekers, documents, verification records (view),
 * employer links (create/approve), jobs, support (seeker password
 * reset, chat unblock). Admin adds: verification decisions, pauses
 * (seekers and employers), application outcomes, employer-link
 * revoke/edit decisions. Manager adds: the
 * payments ledger, fee/release/handover, and team management (except
 * Manager accounts themselves). Owner only: Zoho connection, sample
 * data, the blocked log, job delete, role changes. */

const staffPlus = [auth.requireAdmin];
const adminPlus = [auth.requireAdmin, auth.requireAdminPlus];
const managerPlus = [auth.requireAdmin, auth.requireManagerPlus];
const ownerOnly = [auth.requireAdmin, auth.requireOwner];

/* ---------- Zoho Mail API: one-time OAuth code exchange ----------
 * Zoho's API Console generates a short-lived, single-use authorization
 * code for the MatchWork Self Client but offers no UI to exchange it —
 * and the client id/secret already live in this server's environment
 * (ZOHO_CLIENT_ID / ZOHO_CLIENT_SECRET on Render). So the owner
 * generates a code in the console and posts it here; the server
 * exchanges it, persists the refresh token in the store's settings,
 * and hands it to the mailer (integrations.setStoredZohoRefreshToken;
 * server.js re-loads it at boot). The token itself is NEVER returned
 * in the response — { ok: true } is all a success ever says. */
/* M-Pesa Daraja settings (owner only; Thomas, 2026-12-11): the owner
 * pastes the Daraja app's Consumer Key / Secret / Passkey into the
 * Settings tab — they persist in the owner-only server settings, are
 * handed to integrations.setStoredMpesa (server.js reloads them at
 * boot), and are NEVER returned: the summary carries only booleans
 * and non-secret facts. Blank secret fields keep the saved values, so
 * the owner can flip the switch or change environment without
 * re-pasting. Panel config only takes effect when switched on. */
router.get('/mpesa', ownerOnly, (req, res) => {
  res.json({ ok: true, mpesa: mpesaSettingsSummary() });
});

router.post('/mpesa', ownerOnly, (req, res) => {
  const db = store.get();
  if (!db.settings) db.settings = {};
  const b = req.body || {};
  const next = { ...(db.settings.mpesa || {}) };
  for (const k of ['consumerKey', 'consumerSecret', 'passkey']) {
    if (typeof b[k] === 'string' && b[k].trim()) next[k] = b[k].trim();
  }
  if (typeof b.shortcode === 'string' && b.shortcode.trim()) next.shortcode = b.shortcode.trim();
  if (b.environment === 'production') next.baseUrl = 'https://api.safaricom.co.ke';
  else if (b.environment === 'sandbox') next.baseUrl = 'https://sandbox.safaricom.co.ke';
  if (typeof b.enabled === 'boolean') next.enabled = b.enabled;
  next.callbackUrl = `${BASE_URL}/api/payments/mpesa/callback`;
  db.settings.mpesa = next;
  setStoredMpesa(next);
  store.save();
  res.json({ ok: true, mpesa: mpesaSettingsSummary() });
});

router.post('/zoho/exchange', ownerOnly, zohoExchangeLimit, async (req, res) => {
  const db = store.get();
  if (!db.settings) db.settings = {};
  /* The owner may paste the client id/secret here (hosts with no env
   * dashboard, e.g. the VPS): they are saved into the owner-only
   * settings on this server and used for this and future exchanges.
   * They are never returned in any response. */
  const body = req.body || {};
  const clientId = String(body.clientId || '').trim();
  const clientSecret = String(body.clientSecret || '').trim();
  if (clientId && clientSecret) {
    db.settings.zohoClientId = clientId;
    db.settings.zohoClientSecret = clientSecret;
    setStoredZohoClient(clientId, clientSecret);
    store.save();
  } else if (db.settings.zohoClientId && db.settings.zohoClientSecret) {
    setStoredZohoClient(db.settings.zohoClientId, db.settings.zohoClientSecret);
  }
  if (!zohoClientId() || !zohoClientSecret()) {
    return res.status(501).json({ ok: false, error: 'zoho client not configured' });
  }
  const code = String(body.code || '').trim();
  if (!code) return res.status(400).json({ ok: false, error: 'code required' });
  const result = await exchangeZohoCode(code);
  if (!result.ok) return res.status(400).json({ ok: false, error: result.error });
  db.settings.zohoRefreshToken = result.refreshToken;
  setStoredZohoRefreshToken(result.refreshToken);
  store.save();
  res.json({ ok: true });
});

/* ---------- Seekers ---------- */

router.get('/seekers', staffPlus, (req, res) => {
  const db = store.get();
  res.json({
    seekers: db.seekers.map(s => ({
      id: s.id, name: s.name, email: s.email, phone: s.phone || '', createdAt: s.createdAt, sample: !!s.sample, paused: !!s.paused,
      verification: s.verification, profile: s.profile,
      interview: {
        part1Done: s.interview.part1.done, part2Done: s.interview.part2.done,
        part1Score: s.interview.part1.score, part1Summary: s.interview.part1.summary,
        part2Answers: s.interview.part2.answers.length
      },
      // The admin Seekers tab lists each seeker's matched jobs; matching is
      // computed here with the same rules seekers themselves get.
      matches: matchesForSeeker(db, s).map(m => ({ id: m.job.id, title: m.job.title, employer: m.job.employer, score: m.score }))
    }))
  });
});

/* ---------- Applications & outcomes — TWO-STEP, server-enforced ----------
 * There is deliberately NO endpoint that sets an outcome directly.
 * 1. stage-outcome records the admin's pick in app.stagedOutcome only.
 * 2. approve-outcome copies the staged value into app.outcome (the only
 *    value a seeker can ever read) and clears the stage.
 * 3. cancel-staged discards the staged pick. */

router.get('/applications', adminPlus, (req, res) => {
  const db = store.get();
  res.json({
    applications: db.applications.map(a => {
      const seeker = db.seekers.find(s => s.id === a.seekerId);
      const job = db.jobs.find(j => j.id === a.jobId);
      return {
        id: a.id, appliedAt: a.appliedAt, matchScore: a.matchScore,
        applicant: seeker ? { id: seeker.id, name: seeker.name, email: seeker.email } : null,
        job: job ? { id: job.id, title: job.title, employer: job.employer } : null,
        jobInterviewDone: a.jobInterview.done, outcome: a.outcome, stagedOutcome: a.stagedOutcome,
        documentsProvided: a.documentsProvided || []
      };
    })
  });
});

router.post('/applications/:id/stage-outcome', adminPlus, (req, res) => {
  const { outcome } = req.body || {};
  if (!OUTCOMES.includes(outcome)) return res.status(400).json({ error: `Outcome must be one of: ${OUTCOMES.join(', ')}.` });
  const db = store.get();
  const app = db.applications.find(a => a.id === req.params.id);
  if (!app) return res.status(404).json({ error: 'Application not found.' });
  app.stagedOutcome = { outcome, stagedAt: new Date().toISOString() };
  store.save();
  res.json({ ok: true, stagedOutcome: app.stagedOutcome, message: 'Outcome ready to approve — the seeker does not see this yet.' });
});

router.post('/applications/:id/approve-outcome', adminPlus, (req, res) => {
  const db = store.get();
  const app = db.applications.find(a => a.id === req.params.id);
  if (!app) return res.status(404).json({ error: 'Application not found.' });
  if (!app.stagedOutcome) return res.status(409).json({ error: 'Nothing is staged for this application. Stage an outcome first.' });
  app.outcome = app.stagedOutcome.outcome;
  app.stagedOutcome = null;
  // The approved outcome is now seeker-visible — email it to the seeker
  // (decided outcomes only, de-duplicated; see notify.js).
  notifyOutcome(db, app);
  store.save();
  res.json({ ok: true, outcome: app.outcome });
});

router.post('/applications/:id/cancel-staged', adminPlus, (req, res) => {
  const db = store.get();
  const app = db.applications.find(a => a.id === req.params.id);
  if (!app) return res.status(404).json({ error: 'Application not found.' });
  app.stagedOutcome = null;
  store.save();
  res.json({ ok: true });
});

/* ---------- Employer invites ---------- */

function inviteSummary(db, inv) {
  const job = inv.jobId ? db.jobs.find(j => j.id === inv.jobId) : null;
  const out = {
    id: inv.id, employerName: inv.employerName, contactEmail: inv.contactEmail,
    contactPerson: inv.contactPerson || '', contactPhone: inv.contactPhone || '', status: inv.status, createdAt: inv.createdAt, jobId: inv.jobId, sample: !!inv.sample, paused: !!inv.paused,
    // How this employer arrived ('staff' = a link an employee created
    // here; 'self' = the public Employers section) and their Founding
    // Employers state, so the Employer Links tab can badge both.
    source: inv.source === 'self' ? 'self' : 'staff',
    founding: !!inv.founding, foundingActive: isFoundingActive(inv),
    foundingJoinedAt: inv.foundingJoinedAt || null, foundingUntil: inv.foundingUntil || null,
    job: job ? { id: job.id, title: job.title, employer: job.employer, status: job.status } : null,
    pendingRevision: inv.pendingRevision || null, lastEditRejected: !!inv.lastEditRejected,
    releases: inv.releases, decision: inv.decision, handover: inv.handover,
    chat: { paused: inv.chat.paused, strikesEmployer: inv.chat.strikesEmployer, strikesSeeker: inv.chat.strikesSeeker, messages: inv.chat.messages }
  };
  // The admin Employer Links tab lists the candidates matched to an approved
  // invite (name/score are resolved client-side from GET /seekers). Same
  // rule as the employer's own page: score >= 50 against the invite's job.
  if (inv.status === 'approved' && job) {
    out.candidates = db.seekers
      .map(s => ({ seekerId: s.id, score: scoreJob(s, job).score }))
      .filter(c => c.score >= 50 && matchesForSeeker(db, db.seekers.find(s => s.id === c.seekerId)).some(x => x.job.id === job.id))
      .sort((a, b) => b.score - a.score);
  }
  return out;
}

router.post('/invites', staffPlus, (req, res) => {
  const { employerName, contactEmail, contactPhone } = req.body || {};
  if (!employerName || !contactEmail) return res.status(400).json({ error: 'Employer name and contact email are required.' });
  const db = store.get();
  const token = newToken();
  const inv = {
    id: newId('inv'), tokenHash: hashToken(token), employerName: String(employerName), contactEmail: String(contactEmail),
    contactPhone: contactPhone ? String(contactPhone).trim() : '',
    status: 'created', createdAt: new Date().toISOString(), jobId: null, pendingRevision: null,
    releases: [], decision: {}, handover: {},
    chat: { messages: [], strikesEmployer: 0, strikesSeeker: 0, paused: false },
    source: 'staff'
  };
  // Founding Employers: a staff-created employer takes a founding
  // slot on exactly the same terms as a self-serve one (money.js).
  assignFounding(db, inv);
  db.invites.push(inv);
  store.save();
  // The raw token is returned ONCE, here, so the admin can copy the link.
  // Only its hash is stored. Link format: /employer/<token> (API) — the
  // front-end uses the same token in its employer view in Phase 2.
  res.status(201).json({ ok: true, invite: inviteSummary(db, inv), token, link: `/api/employer/${token}` });
});

router.get('/invites', staffPlus, (req, res) => {
  const db = store.get();
  res.json({ invites: db.invites.map(inv => inviteSummary(db, inv)) });
});

function findInvite(db, id) { return db.invites.find(i => i.id === id); }

router.post('/invites/:id/approve', staffPlus, (req, res) => {
  const db = store.get();
  const inv = findInvite(db, req.params.id);
  if (!inv) return res.status(404).json({ error: 'Invite not found.' });
  if (inv.status !== 'submitted') return res.status(409).json({ error: 'Only a submitted invite can be approved.' });
  inv.status = 'approved';
  // Tell the employer their job is live (fire-and-forget, once only —
  // de-duplicated by inv.approvedNotifiedAt; see notify.js). The email
  // carries a freshly minted working link — minting replaces the
  // employer's old link, and store.save() below persists the new
  // token hash. A mail problem never fails the approval.
  notifyEmployerApproved(db, inv);
  store.save();
  res.json({ ok: true, invite: inviteSummary(db, inv) });
});

/* Mark an employer's job filled / reopen it from the panel (Thomas,
 * 2026-12-11) — the staff twin of the employer's own buttons. A
 * filled job leaves matching at once; reopening restores it. */
router.post('/invites/:id/mark-filled', staffPlus, (req, res) => {
  const db = store.get();
  const inv = findInvite(db, req.params.id);
  if (!inv) return res.status(404).json({ error: 'Invite not found.' });
  const job = inv.jobId ? db.jobs.find(j => j.id === inv.jobId) : null;
  if (!job) return res.status(409).json({ error: 'This employer has no job yet.' });
  job.status = 'filled';
  job.filledAt = job.filledAt || new Date().toISOString();
  job.filledBy = 'admin';
  store.save();
  res.json({ ok: true, invite: inviteSummary(db, inv) });
});

router.post('/invites/:id/reopen', staffPlus, (req, res) => {
  const db = store.get();
  const inv = findInvite(db, req.params.id);
  if (!inv) return res.status(404).json({ error: 'Invite not found.' });
  const job = inv.jobId ? db.jobs.find(j => j.id === inv.jobId) : null;
  if (!job) return res.status(409).json({ error: 'This employer has no job yet.' });
  if (job.status !== 'filled') return res.status(409).json({ error: 'This job is not marked as filled.' });
  job.status = 'open';
  job.filledAt = null;
  job.filledBy = null;
  store.save();
  res.json({ ok: true, invite: inviteSummary(db, inv) });
});

/* Pause / resume an employer (Thomas, 2026-12-10): pausing closes
 * the employer's private link (routes-employer.js refuses every call)
 * and takes their job out of matching (matching.js), without touching
 * the invite, the job, releases or chat history. Resuming restores
 * both. Admin+ — the same level as the revoke below. */
router.post('/invites/:id/pause', adminPlus, (req, res) => {
  const db = store.get();
  const inv = findInvite(db, req.params.id);
  if (!inv) return res.status(404).json({ error: 'Invite not found.' });
  inv.paused = !!(req.body && req.body.paused);
  store.save();
  res.json({ ok: true, invite: inviteSummary(db, inv) });
});

router.post('/invites/:id/revoke', adminPlus, (req, res) => {
  const db = store.get();
  const inv = findInvite(db, req.params.id);
  if (!inv) return res.status(404).json({ error: 'Invite not found.' });
  if (req.body && req.body.restore) {
    // Restoring returns the link to the stage it was at before revocation
    // (an approved employer's link comes back approved, not back to intake).
    inv.status = inv.statusBeforeRevoke || 'submitted';
    delete inv.statusBeforeRevoke;
  } else {
    if (inv.status !== 'revoked') inv.statusBeforeRevoke = inv.status;
    inv.status = 'revoked';
  }
  store.save();
  res.json({ ok: true, status: inv.status });
});

router.post('/invites/:id/unblock-chat', staffPlus, (req, res) => {
  const db = store.get();
  const inv = findInvite(db, req.params.id);
  if (!inv) return res.status(404).json({ error: 'Invite not found.' });
  inv.chat.paused = false;
  inv.chat.strikesEmployer = 0;
  inv.chat.strikesSeeker = 0;
  store.save();
  res.json({ ok: true });
});

/* Confirming an interview fee auto-records ONE Confirmed payment in the
 * ledger, deduplicated by release id (invite + seeker). Volunteering = KES 0. */
router.post('/invites/:id/confirm-fee', managerPlus, (req, res) => {
  const { seekerId, method, reference } = req.body || {};
  const db = store.get();
  const inv = findInvite(db, req.params.id);
  if (!inv) return res.status(404).json({ error: 'Invite not found.' });
  if (inv.status !== 'approved') return res.status(409).json({ error: 'Approve the employer before confirming fees.' });
  const seeker = db.seekers.find(s => s.id === seekerId);
  if (!seeker) return res.status(404).json({ error: 'Seeker not found.' });
  // The confirmation itself lives in fees.js — the M-Pesa Daraja callback
  // runs the exact same path so both can never diverge. For a Founding
  // Employer inside their window the same call marks the fee 'waived'
  // and records no payment.
  const result = confirmInterviewFee(db, inv, seeker, { method, reference });
  store.save();
  if (result.waived) return res.json({ ok: true, waived: true, alreadyRecorded: !!result.alreadyRecorded, release: result.release });
  if (result.alreadyRecorded) return res.json({ ok: true, alreadyRecorded: true, payment: result.payment });
  res.json({ ok: true, payment: result.payment });
});

/* Release is refused until the fee is settled for that candidate —
 * confirmed paid, or waived under the Founding Employers offer. */
router.post('/invites/:id/release', managerPlus, (req, res) => {
  const { seekerId } = req.body || {};
  const db = store.get();
  const inv = findInvite(db, req.params.id);
  if (!inv) return res.status(404).json({ error: 'Invite not found.' });
  const rel = inv.releases.find(r => r.seekerId === seekerId);
  if (!rel || (rel.feeStatus !== 'paid' && rel.feeStatus !== 'waived')) return res.status(409).json({ error: 'Confirm the interview fee for this candidate before releasing them.' });
  rel.released = true;
  rel.releasedAt = new Date().toISOString();
  // Tell the seeker they've been released to the employer (once only —
  // de-duplicated by rel.releaseNotifiedAt; see notify.js).
  notifyRelease(db, inv, rel);
  store.save();
  res.json({ ok: true, release: rel });
});

/* Handover: only after the employer decided "taking" for this candidate. */
router.post('/invites/:id/confirm-handover', managerPlus, (req, res) => {
  const { seekerId } = req.body || {};
  const db = store.get();
  const inv = findInvite(db, req.params.id);
  if (!inv) return res.status(404).json({ error: 'Invite not found.' });
  if (inv.decision[seekerId] !== 'taking') return res.status(409).json({ error: 'The employer has not decided to take this candidate yet.' });
  inv.handover[seekerId] = { confirmedAt: new Date().toISOString() };
  store.save();
  res.json({ ok: true });
});

/* Employer job-detail edits (post-approval) land as pending revisions. */
router.post('/invites/:id/approve-edit', adminPlus, (req, res) => {
  const db = store.get();
  const inv = findInvite(db, req.params.id);
  if (!inv || !inv.pendingRevision) return res.status(404).json({ error: 'No pending revision for this invite.' });
  const job = db.jobs.find(j => j.id === inv.jobId);
  if (job) {
    const rev = inv.pendingRevision;
    for (const k of ['title', 'employer', 'location', 'field', 'category', 'pathway', 'workMode']) if (rev[k] !== undefined) job[k] = rev[k];
    for (const k of ['skills', 'roles', 'keywords']) if (Array.isArray(rev[k])) job[k] = rev[k];
    for (const k of ['description', 'duties']) if (rev[k] !== undefined) job[k] = String(rev[k]).trim().slice(0, 4000);
    for (const k of ['jobType', 'contractMonths', 'contractRenewable']) if (rev[k] !== undefined) job[k] = rev[k];
    if (rev.pay !== undefined) job.pay = rev.pay;
  }
  inv.pendingRevision = null;
  store.save();
  res.json({ ok: true });
});

router.post('/invites/:id/reject-edit', adminPlus, (req, res) => {
  const db = store.get();
  const inv = findInvite(db, req.params.id);
  if (!inv) return res.status(404).json({ error: 'Invite not found.' });
  inv.pendingRevision = null;
  inv.lastEditRejected = true;
  store.save();
  res.json({ ok: true });
});

/* ---------- Team (employee accounts) ----------
 * Manager+ manage the team, with two hard limits for managers: they
 * cannot create or touch a Manager account, and they cannot change
 * anyone's role. Appointing/removing a Manager and all role changes
 * are owner-only. The owner sees and manages everyone. */

function staffPublic(s) {
  return { id: s.id, name: s.name, email: s.email, role: store.staffRoleOf(s), mustChangePassword: !!s.mustChangePassword, active: s.active, jobsEntered: s.jobsEntered || 0, createdAt: s.createdAt, sample: !!s.sample };
}

router.post('/staff', managerPlus, (req, res) => {
  const { name, email, password, role } = req.body || {};
  if (!name || !email || !password) return res.status(400).json({ error: 'Name, email and a temporary password are required.' });
  const wantRole = role === undefined ? 'staff' : role;
  if (!store.STAFF_ROLES.includes(wantRole)) return res.status(400).json({ error: 'Role must be one of: staff, admin, manager.' });
  if (wantRole === 'manager' && req.admin.role !== 'owner') {
    return res.status(403).json({ error: 'Only the Overall Admin can appoint a Manager.' });
  }
  const db = store.get();
  const normEmail = String(email).trim().toLowerCase();
  if (db.staff.some(s => s.email === normEmail)) return res.status(409).json({ error: 'A staff account with this email already exists.' });
  // The password given here is temporary: the flag forces the employee
  // to set their own password at first sign-in (see /staff/password).
  const staff = { id: newId('staff'), name: String(name), email: normEmail, passwordHash: hashPassword(password), role: wantRole, mustChangePassword: true, active: true, jobsEntered: 0, createdAt: new Date().toISOString() };
  db.staff.push(staff);
  store.save();
  res.status(201).json({ ok: true, staff: staffPublic(staff) });
});

router.get('/staff', managerPlus, (req, res) => {
  let rows = store.get().staff;
  // A manager manages Staff and Admins only — Manager accounts are
  // not listed to them at all.
  if (req.admin.role === 'manager') rows = rows.filter(s => store.staffRoleOf(s) !== 'manager');
  res.json({ staff: rows.map(staffPublic) });
});

/* Admin-assisted password reset (the Seekers tab's "Reset password"
 * button). Seekers normally reset their own password by email
 * (routes-auth.js); this stays as the fallback for extreme cases — the
 * seeker contacts support and the admin sets a new password here. The
 * seeker's existing sessions are invalidated, so the old login stops
 * working everywhere. */
router.post('/seekers/:id/reset-password', staffPlus, (req, res) => {
  const { password } = req.body || {};
  if (!password || String(password).length < 8) return res.status(400).json({ error: 'The new password must be at least 8 characters.' });
  const db = store.get();
  const seeker = db.seekers.find(s => s.id === req.params.id);
  if (!seeker) return res.status(404).json({ error: 'Seeker not found.' });
  seeker.passwordHash = hashPassword(password);
  db.sessions = db.sessions.filter(s => !(s.kind === 'seeker' && s.userId === seeker.id));
  store.save();
  res.json({ ok: true });
});

/* Revoke a seeker's verification (the Verifications tab's only action):
 * the record stays as a revoked record; the seeker can verify again. */
router.post('/seekers/:id/revoke-verification', adminPlus, (req, res) => {
  const db = store.get();
  const seeker = db.seekers.find(s => s.id === req.params.id);
  if (!seeker) return res.status(404).json({ error: 'Seeker not found.' });
  seeker.verification.status = 'revoked';
  seeker.verification.revokedAt = new Date().toISOString();
  store.save();
  res.json({ ok: true, verification: seeker.verification });
});

/* Decide a pending verification (Thomas, 2026-12-15): submissions wait
 * in pending_review until a human gives the okay — Approve verifies the
 * seeker; Reject marks the submission not approved and the seeker may
 * submit again. Admin and above (verification decisions are not a Staff
 * power). */
router.post('/seekers/:id/decide-verification', adminPlus, (req, res) => {
  const { decision } = req.body || {};
  if (decision !== 'approve' && decision !== 'reject') {
    return res.status(400).json({ error: 'Decision must be "approve" or "reject".' });
  }
  const db = store.get();
  const seeker = db.seekers.find(s => s.id === req.params.id);
  if (!seeker) return res.status(404).json({ error: 'Seeker not found.' });
  if (!seeker.verification || seeker.verification.status !== 'pending_review') {
    return res.status(409).json({ error: 'This verification is not waiting for a decision.' });
  }
  const now = new Date().toISOString();
  if (decision === 'approve') {
    seeker.verification.status = 'verified';
    seeker.verification.verifiedAt = now;
  } else {
    seeker.verification.status = 'rejected';
  }
  seeker.verification.decidedAt = now;
  seeker.verification.decidedBy = (req.admin && ((req.admin.staff && req.admin.staff.name) || req.admin.role)) || null;
  store.save();
  res.json({ ok: true, verification: seeker.verification });
});

/* Pause / resume a seeker (Thomas, 2026-12-10): pausing suspends the
 * account without deleting anything — sign-in is refused, their live
 * sessions end, and matching skips them (see matching.js), so they
 * also vanish from employer-facing candidate lists. Their profile,
 * CV, verification and applications stay untouched; resuming restores
 * everything. Admin+ — the same level that decides verifications. */
router.post('/seekers/:id/pause', adminPlus, (req, res) => {
  const db = store.get();
  const seeker = db.seekers.find(s => s.id === req.params.id);
  if (!seeker) return res.status(404).json({ error: 'Seeker not found.' });
  const paused = !!(req.body && req.body.paused);
  seeker.paused = paused;
  if (paused) db.sessions = db.sessions.filter(s => !(s.kind === 'seeker' && s.userId === seeker.id));
  store.save();
  res.json({ ok: true, paused });
});

router.patch('/staff/:id', managerPlus, (req, res) => {
  const db = store.get();
  const staff = db.staff.find(s => s.id === req.params.id);
  if (!staff) return res.status(404).json({ error: 'Staff account not found.' });
  // Managers manage Staff and Admins only — a Manager account is
  // untouchable to them (no deactivation, no reset, nothing).
  if (req.admin.role === 'manager' && store.staffRoleOf(staff) === 'manager') {
    return res.status(403).json({ error: 'Only the Overall Admin can manage a Manager account.' });
  }
  const b = req.body || {};
  if (b.role !== undefined) {
    // Role changes (appointing/removing a Manager included) are owner-only.
    if (req.admin.role !== 'owner') return res.status(403).json({ error: 'Only the Overall Admin can change roles.' });
    if (!store.STAFF_ROLES.includes(b.role)) return res.status(400).json({ error: 'Role must be one of: staff, admin, manager.' });
    staff.role = b.role;
  }
  if (b.active !== undefined) {
    staff.active = !!b.active;
    if (!staff.active) db.sessions = db.sessions.filter(s => s.userId !== staff.id); // deactivation ends sessions
  }
  if (b.password) {
    // Manager/owner password reset: the new password is temporary — the
    // account is re-flagged so the employee sets their own at next
    // sign-in, and their live sessions end here (same rule as the
    // seeker reset) so the temporary password is the only way in.
    staff.passwordHash = hashPassword(b.password);
    staff.mustChangePassword = true;
    db.sessions = db.sessions.filter(s => s.userId !== staff.id);
  }
  store.save();
  res.json({ ok: true, staff: staffPublic(staff) });
});

/* ---------- Payments ledger ---------- */

router.get('/payments', managerPlus, (req, res) => {
  const db = store.get();
  let rows = db.payments;
  const { employer, type, status } = req.query;
  if (employer) rows = rows.filter(p => p.employer === employer);
  if (type) rows = rows.filter(p => p.type === type);
  if (status) rows = rows.filter(p => p.status === status);
  res.json({ payments: rows });
});

router.get('/payments/totals', managerPlus, (req, res) => {
  const db = store.get();
  const sum = st => db.payments.filter(p => p.status === st).reduce((a, p) => a + (Number(p.amountKes) || 0), 0);
  res.json({
    currency: 'KES', confirmed: sum('Confirmed'), pending: sum('Pending'), refunded: sum('Refunded'),
    count: db.payments.length, moneyPlan: MONEY_PLAN
  });
});

router.post('/payments', managerPlus, (req, res) => {
  const b = req.body || {};
  if (b.amountKes === undefined || !b.type) return res.status(400).json({ error: 'type and amountKes are required.' });
  const db = store.get();
  const row = {
    id: newId('pay'), date: b.date || new Date().toISOString(), employer: b.employer || '',
    type: b.type, jobId: b.jobId || null, seekerId: b.seekerId || null,
    // The ledger form's Job / Candidate fields are free text; the labels
    // keep exactly what the admin typed, alongside any record links.
    jobLabel: b.jobLabel || '', candidateLabel: b.candidateLabel || '',
    amountKes: Number(b.amountKes) || 0, method: b.method || 'M-Pesa',
    status: ['Confirmed', 'Pending', 'Refunded'].includes(b.status) ? b.status : 'Pending',
    reference: b.reference || '', notes: b.notes || '', releaseId: b.releaseId || null
  };
  db.payments.push(row);
  store.save();
  res.status(201).json({ ok: true, payment: row });
});

router.patch('/payments/:id', managerPlus, (req, res) => {
  const db = store.get();
  const row = db.payments.find(p => p.id === req.params.id);
  if (!row) return res.status(404).json({ error: 'Payment not found.' });
  const b = req.body || {};
  for (const k of ['employer', 'type', 'method', 'status', 'reference', 'notes', 'date', 'jobLabel', 'candidateLabel']) if (b[k] !== undefined) row[k] = b[k];
  if (b.amountKes !== undefined) row.amountKes = Number(b.amountKes) || 0;
  store.save();
  res.json({ ok: true, payment: row });
});

router.delete('/payments/:id', managerPlus, (req, res) => {
  const db = store.get();
  db.payments = db.payments.filter(p => p.id !== req.params.id);
  store.save();
  res.json({ ok: true });
});

/* Redacted copies of blocked chat messages (admin-only by design). */
router.get('/blocked-log', ownerOnly, (req, res) => res.json({ blocked: store.get().blockedLog }));

/* ---------- Sample data (Phase 2) ----------
 * The same sample world the standalone demo ships, in server records.
 * Loading is idempotent; removing deletes exactly the sample records. */
router.get('/seed-status', ownerOnly, (req, res) => res.json({ present: seed.samplePresent(store.get()) }));

router.post('/seed', ownerOnly, (req, res) => {
  const db = store.get();
  const built = seed.buildSampleWorld(db);
  if (built) store.save();
  res.json({ ok: true, seeded: built, alreadyPresent: !built });
});

router.post('/unseed', ownerOnly, (req, res) => {
  const db = store.get();
  seed.removeSampleWorld(db);
  store.save();
  res.json({ ok: true });
});

module.exports = router;
