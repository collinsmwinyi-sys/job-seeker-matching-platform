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
 * Every helper mutates the records it is given and returns true when it
 * changed something, so the caller knows to store.save() (most callers
 * save anyway).
 */
const { newToken, hashToken } = require('./security');
const { sendMail } = require('./integrations');

const BASE_URL = String(process.env.PUBLIC_BASE_URL || 'https://matchwork.co.ke').replace(/\/+$/, '');
const VERIFY_TTL_MS = 24 * 60 * 60 * 1000; // 24 hours

const NOTIFY_OUTCOMES = ['Shortlisted', 'Selected / Passed', 'Waitlisted', 'Not Selected', 'Closed'];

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
  fireMail(seeker.email, 'Verify your MatchWork email address', [
    `Hi ${seeker.name || 'there'},`,
    '',
    'Welcome to MatchWork. Please confirm that this email address belongs to you:',
    '',
    `Verify your email: ${link}`,
    '',
    'This link works for 24 hours. Verifying your email is optional — your account, matching and applications work exactly the same either way; it just confirms this address is yours.',
    'If you didn\'t register with MatchWork, ignore this email.',
    '',
    '— The MatchWork team'
  ].join('\n'), 'verification');
  return true;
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

module.exports = { issueEmailVerification, notifyNewMatches, notifyOutcome, notifyRelease, NOTIFY_OUTCOMES, VERIFY_TTL_MS };
