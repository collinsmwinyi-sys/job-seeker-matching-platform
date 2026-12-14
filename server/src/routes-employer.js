'use strict';
/**
 * Employer invite-link API. The employer has NO account: the raw token in
 * the URL is the only credential, and only its hash is stored. Every route
 * resolves the token to exactly one invite — an employer can never see any
 * other employer's or seeker's data beyond their own released candidates,
 * and contact details are revealed only after a "taking" decision AND the
 * admin's handover confirmation.
 */
const express = require('express');
const store = require('./store');
const { hashToken, newId } = require('./security');
const { matchesForSeeker, scoreJob } = require('./matching');
const { scanMessage } = require('./filter');
const { interviewFeeFor, effectiveInterviewFee, isFoundingActive } = require('./money');
const integrations = require('./integrations');
const { notifyOutcome, notifyAdminJobSubmitted } = require('./notify');

const router = express.Router();
const DOC_KEYS = ['education', 'licence', 'certificate', 'transcript'];
const cleanDocs = v => Array.isArray(v) ? v.map(String).filter(k => DOC_KEYS.includes(k)) : [];

/**
 * Job type fields from a request body. Permanent is the default and
 * carries no contract fields. A contract role REQUIRES a length in
 * months — returns { error } instead of { fields } when it is missing
 * or invalid. When `base` (the current job) is given, omitted fields
 * fall back to it (the edit flow).
 */
function jobTypeFields(b, base) {
  const type = b.jobType !== undefined ? b.jobType : (base && base.jobType);
  if (type !== 'contract') return { fields: { jobType: 'permanent', contractMonths: null, contractRenewable: false } };
  const monthsRaw = b.contractMonths !== undefined ? b.contractMonths : (base && base.contractMonths);
  const months = Number(monthsRaw);
  if (!Number.isFinite(months) || months < 1) return { error: 'Contract length (in months) is required for a contract role.' };
  const renewable = b.contractRenewable !== undefined ? b.contractRenewable : (base && base.contractRenewable);
  return { fields: { jobType: 'contract', contractMonths: Math.round(months), contractRenewable: !!renewable } };
}

function byToken(req, res, next) {
  const db = store.get();
  const inv = db.invites.find(i => i.tokenHash === hashToken(req.params.token));
  if (!inv || inv.status === 'revoked' || inv.status === 'frozen') {
    return res.status(404).json({ error: 'This link is not active — contact the platform admin.' });
  }
  // A paused employer's link is closed for everything — page, intake,
  // edits, chat, decisions, fee payment — until an admin resumes it.
  if (inv.paused) {
    return res.status(403).json({ error: 'Your MatchWork employer account is paused — contact MatchWork.' });
  }
  req.invite = inv;
  next();
}

function matchedSeekers(db, inv) {
  const job = db.jobs.find(j => j.id === inv.jobId);
  if (!job || inv.status !== 'approved') return [];
  if (job.status === 'filled') {
    // Position filled (employer-marked): matching is closed, so no new
    // candidates — but candidates already RELEASED to this employer
    // stay visible (they may still be interviewing or handing over).
    // Score them against the job as if open so their cards keep the
    // scores the employer saw when they were released.
    const openJob = { ...job, status: 'open' };
    return db.seekers
      .filter(s => !s.paused && (inv.releases || []).some(r => r.seekerId === s.id && r.released))
      .map(s => ({ seeker: s, ...scoreJob(s, openJob) }))
      .sort((a, b) => b.score - a.score);
  }
  return db.seekers
    .map(s => ({ seeker: s, ...scoreJob(s, job) }))
    .filter(m => m.score >= 50 && matchesForSeeker(db, m.seeker).some(x => x.job.id === job.id))
    .sort((a, b) => b.score - a.score);
}

function candidateCard(db, inv, m) {
  const s = m.seeker;
  const rel = inv.releases.find(r => r.seekerId === s.id);
  const job = db.jobs.find(j => j.id === inv.jobId);
  // Founding Employers: while the employer's founding window is
  // active the interview fee is waived — feeAmount carries the
  // EFFECTIVE amount (0) and feeListAmount the real Money Plan price,
  // so the page can show the price as waived, never hidden.
  const listFee = interviewFeeFor(job);
  const card = {
    seekerId: s.id, score: m.score, matchedSkills: m.matchedSkills,
    released: !!(rel && rel.released),
    feeRequired: effectiveInterviewFee(job, inv) > 0,
    feePaid: !!(rel && (rel.feeStatus === 'paid' || rel.feeStatus === 'waived')),
    feeWaived: isFoundingActive(inv) && listFee > 0,
    feeAmount: effectiveInterviewFee(job, inv),
    feeListAmount: listFee
  };
  if (!rel || !rel.released) return card; // counts only before release
  // Released: profile summary — NEVER contact email/phone.
  card.profile = {
    name: s.name, location: s.profile.location, field: s.profile.field,
    category: s.profile.category, pathways: s.profile.pathways, skills: s.profile.skills,
    experience: s.profile.experience, desiredRoles: s.profile.desiredRoles,
    verified: s.verification.status === 'verified', cvPresent: !!s.profile.cvFileName,
    cvStorageId: s.profile.cvStorageId || null
  };
  card.introduction = { part1Summary: s.interview.part1.summary, part1Score: s.interview.part1.score };
  const app = db.applications.find(a => a.seekerId === s.id && a.jobId === inv.jobId);
  card.documentsProvided = app ? (app.documentsProvided || []) : [];
  card.videoAnswers = s.interview.part2.answers.map(a => ({ question: a.question, mode: a.mode, durationSec: a.durationSec, text: a.mode === 'typed' ? a.text : undefined, mediaRef: a.mediaRef }));
  card.decision = inv.decision[s.id] || null;
  if (inv.decision[s.id] === 'taking' && inv.handover[s.id]) {
    card.contact = { email: s.email }; // the ONLY moment contact details are exchanged
  }
  return card;
}

router.get('/:token', byToken, (req, res) => {
  const db = store.get();
  const inv = req.invite;
  const out = {
    employerName: inv.employerName, status: inv.status,
    // Founding Employers offer state for this employer: founding is
    // true only while the window is still running (the page then
    // shows fees as waived until foundingUntil); an expired founding
    // membership reads as a normal employer again.
    founding: isFoundingActive(inv),
    foundingUntil: inv.founding ? (inv.foundingUntil || null) : null,
    // How this employer arrived ('self' = the public Employers page,
    // 'staff' = a link the team created) — the page words its welcome
    // accordingly.
    source: inv.source || 'staff',
    // Lets the employer's page offer "Pay with M-Pesa" only when Daraja
    // is actually configured server-side (see integrations.js).
    mpesaEnabled: integrations.mpesaConfigured(),
    message: inv.status === 'created' ? 'Please submit your company and job details.'
      : inv.status === 'submitted' ? 'Details received — awaiting admin confirmation.'
      : 'Your matches appear here as matching runs. Bookmark this link — there is no separate matches page and no login.'
  };
  if (inv.jobId) {
    const job = db.jobs.find(j => j.id === inv.jobId);
    if (job) out.job = { title: job.title, employer: job.employer, location: job.location, field: job.field, category: job.category, pathway: job.pathway, workMode: job.workMode, pay: job.pay, status: job.status || 'open', filledAt: job.filledAt || null, jobType: job.jobType === 'contract' ? 'contract' : 'permanent', contractMonths: job.jobType === 'contract' ? (job.contractMonths || null) : null, contractRenewable: job.jobType === 'contract' ? !!job.contractRenewable : false, requiredDocs: job.requiredDocs || [], requiredDocsNote: job.requiredDocsNote || '', interviewRequired: job.interviewRequired !== false, description: job.description || '', duties: job.duties || '' };
  }
  if (inv.status === 'approved') {
    const matches = matchedSeekers(db, inv);
    out.matchCount = matches.length;
    out.candidates = matches.map(m => candidateCard(db, inv, m));
  }
  if (inv.pendingRevision) out.note = 'Your edited details are with the admin for approval — your current approved details stay in use until the edit is approved.';
  else if (inv.lastEditRejected) out.note = 'Your last edit was not approved — your previous details remain in use.';
  /* Raw pending revision so the employer's page can render its
     "edit waiting for approval" panel with the edited values. */
  out.pendingRevision = inv.pendingRevision || null;
  res.json(out);
});

/** Intake: the employer's one job submission through the link. */
router.post('/:token/intake', byToken, (req, res) => {
  const db = store.get();
  const inv = req.invite;
  if (inv.status !== 'created') return res.status(409).json({ error: 'Details have already been submitted for this link.' });
  const b = req.body || {};
  if (!b.title) return res.status(400).json({ error: 'Job title is required.' });
  const jt = jobTypeFields(b);
  if (jt.error) return res.status(400).json({ error: jt.error });
  const job = {
    id: newId('job'), title: String(b.title), employer: String(b.company || inv.employerName),
    location: b.location || '', field: b.field || '', category: b.category || '', pathway: b.pathway || null,
    skills: Array.isArray(b.skills) ? b.skills.map(String) : [], roles: Array.isArray(b.roles) ? b.roles.map(String) : [],
    keywords: Array.isArray(b.keywords) ? b.keywords.map(String) : [], workMode: b.workMode || 'onsite',
    description: b.description ? String(b.description).trim().slice(0, 4000) : '',
    duties: b.duties ? String(b.duties).trim().slice(0, 4000) : '',
    ...jt.fields,
    requiredDocs: cleanDocs(b.requiredDocs), requiredDocsNote: b.requiredDocsNote ? String(b.requiredDocsNote) : '',
    interviewRequired: b.interviewRequired !== false,
    pay: b.pay || null, status: 'open', source: 'invite', inviteId: inv.id,
    enteredBy: `Employer invite (${inv.employerName})`, createdAt: new Date().toISOString()
  };
  db.jobs.push(job);
  inv.jobId = job.id;
  inv.status = 'submitted';
  if (b.contactPerson) inv.contactPerson = String(b.contactPerson);
  if (b.contactEmail) inv.contactEmail = String(b.contactEmail);
  if (b.contactPhone) inv.contactPhone = String(b.contactPhone);
  store.save();
  // Tell the platform admin a job now waits on staff approval
  // (Thomas, 2026-12-14; fire-and-forget).
  notifyAdminJobSubmitted(db, inv, job);
  res.status(201).json({ ok: true, message: 'Details received — awaiting admin confirmation.' });
});

/** Edit job details: pre-approval edits update the pending submission;
 *  post-approval edits become a pending revision (approved details stay live). */
router.post('/:token/edit', byToken, (req, res) => {
  const db = store.get();
  const inv = req.invite;
  const job = db.jobs.find(j => j.id === inv.jobId);
  if (!job) return res.status(409).json({ error: 'Submit your details before editing them.' });
  const b = req.body || {};
  const fields = {};
  for (const k of ['title', 'employer', 'location', 'field', 'category', 'pathway', 'workMode']) if (b[k] !== undefined) fields[k] = b[k];
  for (const k of ['skills', 'roles', 'keywords']) if (Array.isArray(b[k])) fields[k] = b[k].map(String);
  for (const k of ['description', 'duties']) if (b[k] !== undefined) fields[k] = String(b[k]).trim().slice(0, 4000);
  if (b.pay !== undefined) fields.pay = b.pay;
  if (b.jobType !== undefined || b.contractMonths !== undefined || b.contractRenewable !== undefined) {
    const jt = jobTypeFields(b, job);
    if (jt.error) return res.status(400).json({ error: jt.error });
    Object.assign(fields, jt.fields);
  }
  if (Array.isArray(b.requiredDocs)) fields.requiredDocs = cleanDocs(b.requiredDocs);
  if (b.requiredDocsNote !== undefined) fields.requiredDocsNote = String(b.requiredDocsNote);
  if (b.interviewRequired !== undefined) fields.interviewRequired = b.interviewRequired !== false;
  if (inv.status === 'submitted') {
    Object.assign(job, fields);
    store.save();
    return res.json({ ok: true, message: 'Details updated — still awaiting admin confirmation.' });
  }
  if (inv.status === 'approved') {
    inv.pendingRevision = fields; // a new edit replaces any pending revision; revisions never stack
    inv.lastEditRejected = false;
    store.save();
    return res.json({ ok: true, message: 'Your edited details are with the admin for approval — your current approved details stay in use until the edit is approved.' });
  }
  res.status(409).json({ error: 'This link is not active for editing.' });
});

/** Mark the position filled / reopen it (Thomas, 2026-12-11): the
 * employer closes their own job once they have hired. A filled job
 * leaves matching immediately (matching.js scores it 0 and the seeker
 * match list filters it out) and stops new-match emails; candidates
 * already released stay visible on this page. Reopening restores
 * matching on the already-approved details — no fresh approval. */
router.post('/:token/mark-filled', byToken, (req, res) => {
  const db = store.get();
  const inv = req.invite;
  const job = inv.jobId ? db.jobs.find(j => j.id === inv.jobId) : null;
  if (!job) return res.status(409).json({ error: 'Submit your details before marking the position filled.' });
  if (inv.status !== 'approved') return res.status(409).json({ error: 'This job is not live yet — matching has not started.' });
  if (job.status === 'filled') return res.json({ ok: true, jobStatus: 'filled', alreadyFilled: true });
  job.status = 'filled';
  job.filledAt = new Date().toISOString();
  job.filledBy = 'employer';
  store.save();
  res.json({ ok: true, jobStatus: 'filled', message: 'Position marked as filled — matching is closed.' });
});

router.post('/:token/reopen', byToken, (req, res) => {
  const db = store.get();
  const inv = req.invite;
  const job = inv.jobId ? db.jobs.find(j => j.id === inv.jobId) : null;
  if (!job) return res.status(409).json({ error: 'Submit your details before reopening the position.' });
  if (job.status !== 'filled') return res.status(409).json({ error: 'This position is not marked as filled.' });
  job.status = 'open';
  job.filledAt = null;
  job.filledBy = null;
  store.save();
  res.json({ ok: true, jobStatus: 'open', message: 'Position reopened — matching is running again.' });
});

/** Pay the interview fee for one matched candidate via M-Pesa STK push.
 *  Only starts a payment — the fee is marked paid exclusively by the
 *  Daraja callback (routes-payments.js) running the shared confirmation
 *  path in fees.js. When Daraja is not configured the employer gets a
 *  501 and the manual admin-confirmation flow remains in charge. */
router.post('/:token/pay-fee', byToken, async (req, res) => {
  const db = store.get();
  const inv = req.invite;
  const { seekerId, phone } = req.body || {};
  if (inv.status !== 'approved') return res.status(409).json({ error: 'This link is not approved yet — matching has not started.' });
  const match = matchedSeekers(db, inv).find(m => m.seeker.id === seekerId);
  if (!match) return res.status(404).json({ error: 'That candidate is not matched to your role.' });
  const job = db.jobs.find(j => j.id === inv.jobId);
  // Founding Employers: no interview fee is due while the founding
  // window is active — nothing to pay and no payment is created; the
  // admin's release step treats the fee as waived (see fees.js).
  if (isFoundingActive(inv)) {
    return res.json({ ok: true, waived: true, message: 'No interview fee is due for this candidate — it is waived under the Founding Employers offer.' });
  }
  const amount = effectiveInterviewFee(job, inv);
  if (!amount) return res.status(400).json({ error: 'No interview fee is due for this role.' });
  let rel = inv.releases.find(r => r.seekerId === seekerId);
  if (rel && rel.feeStatus === 'paid') return res.status(409).json({ error: 'The interview fee for this candidate is already paid.' });
  if (!phone || !String(phone).trim()) return res.status(400).json({ error: 'Enter the M-Pesa phone number to receive the payment prompt.' });
  if (!integrations.mpesaConfigured()) {
    return res.status(501).json({ error: 'M-Pesa is not set up yet — the admin will confirm your payment manually.' });
  }
  const releaseId = `${inv.id}:${seekerId}`;
  const existing = db.payments.find(p => p.releaseId === releaseId && p.status === 'Pending' && p.checkoutRequestId);
  if (existing) {
    return res.json({ ok: true, alreadyPending: true, checkoutRequestId: existing.checkoutRequestId, message: 'A payment prompt is already on its way — check your phone and enter your M-Pesa PIN.' });
  }
  const stk = await integrations.stkPush({
    phone, amount,
    accountRef: inv.employerName,
    desc: `Interview fee — ${job ? job.title : 'MatchWork role'}`
  });
  if (!stk.ok) return res.status(502).json({ error: stk.error || 'The M-Pesa payment prompt could not be sent. Please try again.' });
  if (!rel) {
    rel = { seekerId, feeStatus: 'unpaid', feeAmount: null, feeConfirmedAt: null, paymentId: null, released: false, releasedAt: null };
    inv.releases.push(rel);
  }
  const payment = {
    id: newId('pay'), date: new Date().toISOString(), employer: inv.employerName,
    type: 'Interview fee', jobId: inv.jobId, seekerId, inviteId: inv.id, amountKes: amount,
    method: 'M-Pesa STK', status: 'Pending', reference: '',
    notes: 'M-Pesa STK push sent — fee is confirmed only by the Daraja callback.',
    releaseId, checkoutRequestId: stk.checkoutRequestId, merchantRequestId: stk.merchantRequestId || null
  };
  db.payments.push(payment);
  rel.paymentId = payment.id;
  store.save();
  res.status(201).json({ ok: true, checkoutRequestId: stk.checkoutRequestId, message: 'Check your phone and enter your M-Pesa PIN to complete the payment.' });
});

/** Interview chat (employer side). Filtered by the anti-bypass rules. */
router.post('/:token/chat', byToken, (req, res) => {
  const db = store.get();
  const inv = req.invite;
  const { seekerId, text } = req.body || {};
  const rel = inv.releases.find(r => r.seekerId === seekerId && r.released);
  if (!rel) return res.status(403).json({ error: 'You can only message candidates released to you.' });
  if (inv.chat.paused) return res.status(423).json({ error: 'This chat is paused. The platform team has been notified.' });
  const body = String(text || '').trim();
  if (!body) return res.status(400).json({ error: 'Message text is required.' });
  const { blocked, redacted } = scanMessage(body);
  if (blocked) {
    inv.chat.strikesEmployer += 1;
    db.blockedLog.push({ id: newId('blk'), inviteId: inv.id, seekerId, side: 'employer', redacted, at: new Date().toISOString() });
    if (inv.chat.strikesEmployer >= 3) inv.chat.paused = true;
    store.save();
    return res.status(422).json({ error: 'Contact details can\u2019t be shared here — all communication stays on the platform.', strikes: inv.chat.strikesEmployer, paused: inv.chat.paused });
  }
  const msg = { id: newId('msg'), seekerId, side: 'employer', text: body, at: new Date().toISOString() };
  inv.chat.messages.push(msg);
  store.save();
  res.status(201).json({ ok: true, message: msg });
});

router.get('/:token/chat/:seekerId', byToken, (req, res) => {
  const inv = req.invite;
  const rel = inv.releases.find(r => r.seekerId === req.params.seekerId && r.released);
  if (!rel) return res.status(403).json({ error: 'Candidate not released to you.' });
  res.json({ paused: inv.chat.paused, messages: inv.chat.messages.filter(m => m.seekerId === req.params.seekerId) });
});

/** Decision: drives the seeker's outcome (Selected / Passed or Not Selected)
 *  by updating the application outcome directly? NO — employer decisions set
 *  the outcome on the seeker's application record as an approved outcome,
 *  because the decision itself is the employer's confirmed act (per spec,
 *  the outcome the seeker sees follows the employer's decision; the admin's
 *  two-step approval applies to admin-set outcomes). */
router.post('/:token/decision', byToken, (req, res) => {
  const db = store.get();
  const inv = req.invite;
  const { seekerId, decision } = req.body || {};
  if (!['taking', 'not-taking'].includes(decision)) return res.status(400).json({ error: 'decision must be "taking" or "not-taking".' });
  const rel = inv.releases.find(r => r.seekerId === seekerId && r.released);
  if (!rel) return res.status(403).json({ error: 'Candidate not released to you.' });
  inv.decision[seekerId] = decision;
  const app = db.applications.find(a => a.seekerId === seekerId && a.jobId === inv.jobId);
  if (app) {
    app.outcome = decision === 'taking' ? 'Selected / Passed' : 'Not Selected';
    app.stagedOutcome = null;
    // The decision sets the seeker-visible outcome directly — email it
    // to the seeker (de-duplicated; see notify.js).
    notifyOutcome(db, app);
  }
  store.save();
  res.json({ ok: true, decision, note: 'Contact details are released only after the admin confirms the handover.' });
});

module.exports = router;
/* routes-seeker.js reuses the employer's own matched-candidates
 * computation to drive employer match-notification emails (notify.js)
 * from the same matching run that notifies seekers. routes-employer
 * requires nothing from routes-seeker, so this cannot cycle. */
module.exports.matchedSeekers = matchedSeekers;
