'use strict';
/**
 * Seeker email notifications, all built on integrations.sendMail() and
 * all FIRE-AND-FORGET: a mail problem is logged server-side and never
 * fails or delays the request that triggered it (sendMail itself never
 * throws; the .catch here is belt-and-braces).
 *
 *   issueEmailVerification(seeker)
 *     Called once from seeker registration (routes-seeker.js). Generates
 *     a verification token — only its SHA-256 hash is stored on the
 *     seeker (emailVerifyTokenHash + emailVerifyExpiresAt, 24 hours),
 *     exactly like the password-reset token in routes-auth.js — and
 *     emails the https://matchwork.co.ke/#verify=<token> link. The link
 *     is consumed by POST /api/auth/verify-email. Verification is
 *     ADDITIVE: nothing about login, matching or applying depends on it.
 *
 *   notifySeekerWelcome(db, seeker)
 *     Called once from seeker registration: the welcome email with the
 *     three steps to getting matched (verify, profile, interview).
 *
 *   runFollowUpSweep()
 *     Called from server.js after boot and every 6 hours: seekers who
 *     registered 7+ days ago and are still not identity-verified get
 *     ONE follow-up email (dedupe: seeker.followUpSentAt).
 *
 *   notifyNewMatches(db, seeker, matches)
 *     Called from the seeker's own matching run (GET /api/seeker/matches)
 *     with the freshly computed match list. De-duplication lives on the
 *     seeker record as notifiedMatchJobIds — the set of job ids the
 *     seeker has already been told about. The FIRST run for a seeker
 *     (field absent — every pre-existing account, and a new seeker's
 *     first look at their matches) only establishes that baseline
 *     silently: those matches are discovered in-app, not emailed. Later
 *     runs email ONCE per newly appearing job id, however often matching
 *     re-runs. Disclosure: the email carries a COUNT only — no job
 *     titles and no employer names. Match cards behind the login do show
 *     title + employer display name, but email sits outside the
 *     authenticated workspace (lock screens, shared inboxes), so the
 *     email just says matches are waiting and links to the login.
 *
 *   notifyOutcome(db, app)
 *     Called wherever an application's seeker-visible outcome is set:
 *     the admin's approve-outcome step (routes-admin.js) and the
 *     employer's decision endpoint (routes-employer.js). Only DECIDED
 *     outcomes notify (NOTIFY_OUTCOMES) — the process states 'In Review'
 *     and 'AI Interview Completed / In Review' never do (the latter is
 *     the seeker's own action anyway). De-duplication: the last notified
 *     outcome is stored on the application (lastOutcomeNotified +
 *     outcomeNotifiedAt); the same outcome is never emailed twice for
 *     one application, but a later change to a different decided outcome
 *     emails again. The email names the role title and the outcome —
 *     both are exactly what the seeker's own application card shows —
 *     and never the employer's name.
 *
 *   notifyRelease(db, inv, rel)
 *     Called from the admin's release action (routes-admin.js) when a
 *     candidate is released to an employer. De-duplicated by
 *     rel.releaseNotifiedAt, so a repeated release call never re-emails.
 *     The email names the role title only (the seeker's chat screen
 *     shows the employer name after release; the email does not).
 *
 *   Employer emails (2026-12-11). Employers have no account — the raw
 *   invite token is never stored, only its hash. An email that must
 *   carry the employer's working link therefore MINTS a fresh token
 *   at send time (mintEmployerLink): the emailed link becomes the
 *   employer's current link and any older link stops working, exactly
 *   like a resend from the Employers section.
 *
 *   sendEmployerAccessLink(inv, token)
 *     Called from POST /api/employer-access/request with the freshly
 *     generated token (a new signup, or a resend that regenerated the
 *     token — the old link dies).
 *
 *   notifyEmployerMatches(db, inv, matches)
 *     The employer mirror of notifyNewMatches, on the same
 *     baseline-then-diff pattern (inv.notifiedMatchSeekerIds): the
 *     first computation only baselines silently; later computations
 *     email inv.contactEmail once per genuinely new matched seeker.
 *     Disclosure: a COUNT only — no seeker names (candidates are
 *     anonymous to the employer until release anyway). The email
 *     carries a freshly minted working link (Thomas, 2026-12-11).
 *
 *   notifyEmployerApproved(db, inv)
 *     Called from the admin's invite approval when the invite has a
 *     contactEmail. Tells the employer their job is live and matching
 *     has started; de-duplicated by inv.approvedNotifiedAt. The email
 *     carries a freshly minted working link (Thomas, 2026-12-11).
 *
 *   Admin signup notifications (Thomas, 2026-12-14: "Add signup
 *   notifications to my email"). Three fire-and-forget emails to the
 *   platform's admin address — db.settings.adminNotifyEmail when set,
 *   otherwise admin@matchwork.co.ke:
 *
 *   notifyAdminSeekerSignup(db, seeker)
 *     Called from seeker registration (routes-seeker.js) after the
 *     account is created. Names the seeker and their email.
 *
 *   notifyAdminEmployerSignup(db, inv)
 *     Called from POST /api/employer-access/request ONLY when a
 *     brand-new self-serve invite is created — a resend of an
 *     existing employer's link never notifies. Names the company and
 *     contact email.
 *
 *   notifyAdminJobSubmitted(db, inv, job)
 *     Called from the employer intake (routes-employer.js) when a job
 *     is submitted and the invite moves to 'submitted' — the moment a
 *     job starts waiting on staff approval. Names the company, the
 *     job title and the contact email.
 *
 * Every helper mutates the records it is given and returns true when it
 * changed something, so the caller knows to store.save() (most callers
 * save anyway).
 */
const { newToken, hashToken } = require('./security');
const { sendMail } = require('./integrations');
const { isFoundingActive, FOUNDING_CAP } = require('./money');
const store = require('./store');

const BASE_URL = String(process.env.PUBLIC_BASE_URL || 'https://matchwork.co.ke').replace(/\/+$/, '');
const VERIFY_TTL_MS = 24 * 60 * 60 * 1000; // 24 hours

const NOTIFY_OUTCOMES = ['Shortlisted', 'Selected / Passed', 'Waitlisted', 'Not Selected', 'Closed'];

const MONTHS_SHORT = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
function fmtDateShort(iso) {
  const d = new Date(iso);
  if (!Number.isFinite(d.getTime())) return '';
  return `${d.getUTCDate()} ${MONTHS_SHORT[d.getUTCMonth()]} ${d.getUTCFullYear()}`;
}

/** The Founding Employers line for employer emails (Thomas,
 * 2026-12-11): stated only while the employer's founding window is
 * actually running — never promised to anyone outside the offer. */
function foundingLine(inv) {
  if (!isFoundingActive(inv)) return null;
  return `You are a Founding Employer: no subscription and no interview fees until ${fmtDateShort(inv.foundingUntil)}, and pay-per-hire is half price when you hire — our thank-you to the first ${FOUNDING_CAP} employers on MatchWork.`;
}

/** Fire-and-forget mail: never throws, never rejects into a caller. */
function fireMail(to, subject, text, tag) {
  sendMail({ to, subject, text })
    .then(result => {
      if (!result.sent) {
        console.error(`[notify] ${tag} email to ${to} was not sent (mode=${result.mode}${result.error ? `: ${result.error}` : ''}).`);
      }
    })
    .catch(() => { /* sendMail never throws; a mail fault must not surface */ });
}

function issueEmailVerification(seeker) {
  const token = newToken(); // 32 random bytes, hex — only the hash is stored
  seeker.emailVerifyTokenHash = hashToken(token);
  seeker.emailVerifyExpiresAt = Date.now() + VERIFY_TTL_MS;
  const link = `${BASE_URL}/#verify=${token}`;
  fireMail(seeker.email, 'Finish registering — confirm your MatchWork email address', [
    `Hi ${seeker.name || 'there'},`,
    '',
    'Welcome to MatchWork. Click the link below to confirm this email address and finish registering:',
    '',
    `Confirm your email: ${link}`,
    '',
    'This link works for 24 hours. Your account becomes active as soon as you click it — then you can log in and continue. If the link expires, try logging in and we will offer to send you a new one.',
    'If you didn\'t register with MatchWork, ignore this email.',
    '',
    '— The MatchWork team'
  ].join('\n'), 'verification');
  return true;
}

/** Welcome email (Thomas, 2026-12-14): sent once at registration,
 * alongside the (separate, optional) email-verification link. Spells
 * out the three steps to getting matched so a new seeker knows exactly
 * what to do next. Fire-and-forget like every helper here. */
function notifySeekerWelcome(db, seeker) {
  if (!seeker || !seeker.email) return false;
  fireMail(seeker.email, 'Welcome to MatchWork — your next steps to getting matched', [
    `Hi ${seeker.name || 'there'},`,
    '',
    'Welcome to MatchWork — the private way to get matched to jobs in Kenya. There is no public job board and no applying into the void: once your profile is ready, matching runs automatically and you only see the jobs matched to you.',
    '',
    'Here is how to get matched — three steps:',
    '',
    '1. Verify your identity — a selfie and a photo of your ID (National ID, driver\'s licence or passport). It is free, and it is what lets employers trust your profile.',
    '2. Complete your profile and add your CV — your skills, experience and the roles you want.',
    '3. Do the short introduction interview — a few questions in your own words, so employers hear from you, not just your CV.',
    '',
    'Then you are done: we match you privately, and you only hear about roles that fit. Job seekers never pay anything on MatchWork.',
    '',
    `Log in and continue: ${BASE_URL}/`,
    '',
    'If you didn\'t register with MatchWork, ignore this email.',
    '',
    '— The MatchWork team'
  ].join('\n'), 'seeker-welcome');
  return true;
}

const FOLLOWUP_AFTER_MS = 7 * 24 * 60 * 60 * 1000; // one week

/** One-week follow-up sweep (Thomas, 2026-12-14): a seeker who
 * registered 7+ days ago and STILL has not verified their identity
 * gets ONE nudge email listing the steps they have left. De-duplicated
 * by seeker.followUpSentAt (marked when the email is queued, like the
 * other notify dedupe fields), so restarts and repeated sweeps can
 * never send it twice. Called from server.js shortly after boot and
 * every 6 hours. Sample and paused accounts are skipped. */
function runFollowUpSweep() {
  const db = store.get();
  const now = Date.now();
  let changed = false;
  for (const s of db.seekers || []) {
    if (!s || !s.email || s.sample || s.paused) continue;
    if (s.followUpSentAt) continue;
    const created = Date.parse(s.createdAt || '');
    if (!Number.isFinite(created) || now - created < FOLLOWUP_AFTER_MS) continue;
    if (s.verification && s.verification.status === 'verified') continue;
    const p = s.profile || {};
    const steps = ['Verify your identity — a selfie and a photo of your ID. It is free, takes a few minutes, and employers only see verified seekers.'];
    if (!(p.location && p.field && (p.skills || []).length)) steps.push('Complete your profile and add your CV, so we can match you well.');
    const iv = s.interview || {};
    if (!((iv.part1 && iv.part1.done) && (iv.part2 && iv.part2.done))) steps.push('Do the short introduction interview — a few questions in your own words.');
    fireMail(s.email, 'One step left — finish your MatchWork verification', [
      `Hi ${s.name || 'there'},`,
      '',
      'You registered on MatchWork a week ago, but your account is not verified yet — and employers only see verified seekers, so matching cannot start for you until it is done.',
      '',
      'What is left:',
      '',
      ...steps.map((t, i) => `${i + 1}. ${t}`),
      '',
      'Once you finish, matching runs automatically and privately — you only see jobs matched to you, and job seekers never pay anything on MatchWork.',
      '',
      `Log in and finish: ${BASE_URL}/`,
      '',
      '— The MatchWork team'
    ].join('\n'), 'seeker-followup');
    s.followUpSentAt = new Date(now).toISOString();
    changed = true;
  }
  if (changed) store.save();
  return changed;
}

function notifyNewMatches(db, seeker, matches) {
  const currentIds = (matches || []).map(m => m.job.id);
  if (!Array.isArray(seeker.notifiedMatchJobIds)) {
    // First matching run ever for this seeker: baseline only, no email.
    seeker.notifiedMatchJobIds = currentIds;
    return true;
  }
  const fresh = currentIds.filter(id => !seeker.notifiedMatchJobIds.includes(id));
  if (!fresh.length) return false;
  seeker.notifiedMatchJobIds = seeker.notifiedMatchJobIds.concat(fresh);
  const n = fresh.length;
  fireMail(seeker.email, 'New matches are waiting for you on MatchWork', [
    `Hi ${seeker.name || 'there'},`,
    '',
    n === 1
      ? 'You have 1 new match waiting for you on MatchWork.'
      : `You have ${n} new matches waiting for you on MatchWork.`,
    '',
    'Your matches are private — log in to see them and apply:',
    `${BASE_URL}/`,
    '',
    '— The MatchWork team'
  ].join('\n'), 'new-match');
  return true;
}

function notifyOutcome(db, app) {
  if (!NOTIFY_OUTCOMES.includes(app.outcome)) return false;
  if (app.lastOutcomeNotified === app.outcome) return false; // already emailed for this outcome
  const seeker = db.seekers.find(s => s.id === app.seekerId);
  if (!seeker) return false;
  const job = db.jobs.find(j => j.id === app.jobId);
  const title = job ? job.title : 'a role you applied to';
  app.lastOutcomeNotified = app.outcome;
  app.outcomeNotifiedAt = new Date().toISOString();
  const lines = [
    `Hi ${seeker.name || 'there'},`,
    '',
    `The outcome of your application for ${title} is now: ${app.outcome}.`,
    ''
  ];
  if (app.outcome === 'Not Selected') {
    lines.push('This role isn\'t going ahead for you — but matching keeps running, and other matches may still be waiting.');
  } else if (app.outcome === 'Selected / Passed') {
    lines.push('Well done. The next steps happen on MatchWork — keep an eye on your applications and messages there.');
  } else {
    lines.push('Log in to see the details on your applications page:');
  }
  lines.push(`${BASE_URL}/`, '', '— The MatchWork team');
  fireMail(seeker.email, `Your MatchWork application outcome: ${app.outcome}`, lines.join('\n'), 'outcome');
  return true;
}

function notifyRelease(db, inv, rel) {
  if (rel.releaseNotifiedAt) return false; // already emailed for this release
  const seeker = db.seekers.find(s => s.id === rel.seekerId);
  if (!seeker) return false;
  const job = db.jobs.find(j => j.id === inv.jobId);
  const title = job ? job.title : 'a role you matched with';
  rel.releaseNotifiedAt = new Date().toISOString();
  fireMail(seeker.email, 'An employer can now see your profile on MatchWork', [
    `Hi ${seeker.name || 'there'},`,
    '',
    `Good news — your profile has been released to the employer for ${title}. They can now view your profile and interview summary, and may message you through MatchWork.`,
    '',
    'Keep all communication on the platform — your contact details stay private until a decision and an admin-confirmed handover.',
    '',
    `Log in to check your applications: ${BASE_URL}/`,
    '',
    '— The MatchWork team'
  ].join('\n'), 'release');
  return true;
}

function mintEmployerLink(inv) {
  // Mint a fresh employer link for an outgoing email (Thomas,
  // 2026-12-11): only the token's hash is stored, so the emailed link
  // becomes the employer's current link and any older link dies —
  // the same rule as a resend from the Employers section. Callers
  // save the db (both notification call sites do).
  const token = newToken();
  inv.tokenHash = hashToken(token);
  return `${BASE_URL}/#employer=${token}`;
}

function sendEmployerAccessLink(inv, token) {
  if (!inv.contactEmail || !token) return false;
  const link = `${BASE_URL}/#employer=${token}`;
  const fl = foundingLine(inv);
  fireMail(inv.contactEmail, 'Your MatchWork employer link', [
    `Hi ${inv.contactPerson || inv.employerName || 'there'},`,
    '',
    'Here is your private MatchWork employer link — it is your key to everything on MatchWork, and there is no password:',
    '',
    link,
    '',
    ...(fl ? [fl, ''] : []),
    'What to do next:',
    '1. Open the link and submit your company and job details.',
    '2. Our team reviews and approves your job — matching only starts after approval, so no candidate ever sees an unapproved role.',
    '3. Your matched candidates appear on that same link as matching runs.',
    '',
    'Keep this link private and safe: anyone who has it can act as your company on MatchWork. If it ever stops working, go to the Employers section at ' + BASE_URL + '/#employers and enter this same email address — we will send you a fresh link and the old one will stop working.',
    '',
    '— The MatchWork team'
  ].join('\n'), 'employer-access');
  return true;
}

function notifyEmployerMatches(db, inv, matches) {
  if (!inv.contactEmail) return false;
  const currentIds = (matches || []).map(m => m.seeker.id);
  if (!Array.isArray(inv.notifiedMatchSeekerIds)) {
    // First computation ever for this employer: baseline only, no email.
    inv.notifiedMatchSeekerIds = currentIds;
    return true;
  }
  const fresh = currentIds.filter(id => !inv.notifiedMatchSeekerIds.includes(id));
  if (!fresh.length) return false;
  inv.notifiedMatchSeekerIds = inv.notifiedMatchSeekerIds.concat(fresh);
  const n = fresh.length;
  const link = mintEmployerLink(inv);
  fireMail(inv.contactEmail, 'You have new matches on MatchWork', [
    `Hi ${inv.contactPerson || inv.employerName || 'there'},`,
    '',
    n === 1
      ? 'You have 1 new candidate matched to your role on MatchWork.'
      : `You have ${n} new candidates matched to your role on MatchWork.`,
    '',
    'Click your private link to see your matches:',
    link,
    '',
    'Keep this link private — it is yours alone, and anyone who has it can act as your company on MatchWork. A newer link replaces older ones, so if we email you a fresh link, use that one. If this link ever stops working, get a fresh one from the Employers section on matchwork.co.ke.',
    '',
    '— The MatchWork team'
  ].join('\n'), 'employer-matches');
  return true;
}

function notifyEmployerApproved(db, inv) {
  if (!inv.contactEmail) return false;
  if (inv.approvedNotifiedAt) return false; // already emailed for this approval
  inv.approvedNotifiedAt = new Date().toISOString();
  const job = inv.jobId ? db.jobs.find(j => j.id === inv.jobId) : null;
  const title = job ? job.title : 'your role';
  const link = mintEmployerLink(inv);
  const fl = foundingLine(inv);
  fireMail(inv.contactEmail, 'Your job is live on MatchWork', [
    `Hi ${inv.contactPerson || inv.employerName || 'there'},`,
    '',
    `Good news — your job (${title}) has been approved and is now live on MatchWork. Matching has started, and matched candidates will appear on your private employer link as they are found.`,
    '',
    ...(fl ? [fl, ''] : []),
    'Click your private link to see your matches:',
    link,
    '',
    'Keep this link private — it is yours alone, and anyone who has it can act as your company on MatchWork. A newer link replaces older ones, so if we email you a fresh link, use that one. If this link ever stops working, get a fresh one from the Employers section on matchwork.co.ke.',
    '',
    '— The MatchWork team'
  ].join('\n'), 'employer-approved');
  return true;
}

/** The platform admin's notification address: a stored setting wins,
 * otherwise the MatchWork admin mailbox. */
function adminNotifyAddress(db) {
  const stored = db && db.settings && typeof db.settings.adminNotifyEmail === 'string'
    ? db.settings.adminNotifyEmail.trim() : '';
  return stored || 'admin@matchwork.co.ke';
}

function notifyAdminSeekerSignup(db, seeker) {
  if (!seeker || !seeker.email) return false;
  fireMail(adminNotifyAddress(db), 'New seeker signed up on MatchWork', [
    'A new job seeker has registered on MatchWork.',
    '',
    `Name: ${seeker.name || '—'}`,
    `Email: ${seeker.email}`,
    `Phone: ${seeker.phone || '—'}`,
    '',
    'They appear in the admin panel under Seekers.',
    `${BASE_URL}/`,
    '',
    '— MatchWork (automated notification)'
  ].join('\n'), 'admin-seeker-signup');
  return true;
}

function notifyAdminEmployerSignup(db, inv) {
  if (!inv) return false;
  fireMail(adminNotifyAddress(db), 'New employer signed up on MatchWork', [
    'A new employer has signed up through the Employers section on MatchWork.',
    '',
    `Company: ${inv.employerName || '—'}`,
    `Contact: ${inv.contactPerson || '—'}`,
    `Email: ${inv.contactEmail || '—'}`,
    '',
    'They appear in the admin panel under Employer Links. Matching only starts after they submit their job and staff approve it.',
    `${BASE_URL}/`,
    '',
    '— MatchWork (automated notification)'
  ].join('\n'), 'admin-employer-signup');
  return true;
}

function notifyAdminJobSubmitted(db, inv, job) {
  if (!inv || !job) return false;
  fireMail(adminNotifyAddress(db), 'A job was submitted for approval on MatchWork', [
    'An employer has submitted a job on MatchWork. It is waiting for staff approval — matching does not start until it is approved.',
    '',
    `Company: ${inv.employerName || job.employer || '—'}`,
    `Job: ${job.title || '—'}`,
    `Contact: ${inv.contactPerson || '—'}`,
    `Email: ${inv.contactEmail || '—'}`,
    '',
    'Review it in the admin panel under Employer Links.',
    `${BASE_URL}/`,
    '',
    '— MatchWork (automated notification)'
  ].join('\n'), 'admin-job-submitted');
  return true;
}

module.exports = { issueEmailVerification, notifySeekerWelcome, runFollowUpSweep, notifyNewMatches, notifyOutcome, notifyRelease, sendEmployerAccessLink, notifyEmployerMatches, notifyEmployerApproved, notifyAdminSeekerSignup, notifyAdminEmployerSignup, notifyAdminJobSubmitted, NOTIFY_OUTCOMES, VERIFY_TTL_MS, BASE_URL };
