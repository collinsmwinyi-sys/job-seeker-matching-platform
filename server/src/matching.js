'use strict';
/**
 * Matching: score a seeker against a job. Only scores >= 50 are matches.
 *
 * Hard exclusions (score forced to 0 / not a match):
 *  - closed jobs never match
 *  - a job whose work mode is not among the seeker's chosen modes
 *  - an unpaid internship for a seeker whose preference is "paid only"
 *  - a contract job for a "permanent only" seeker, or a permanent job
 *    for a "contract only" seeker (profile.jobTypePref; default 'any')
 *
 * Score (0-100):
 *  - skill overlap: up to 55  (matched job skills / total job skills)
 *  - field/category match: 20 (same field, or shared Community Impact & Care
 *    umbrella; impact skills cross-match across its three pathways)
 *  - desired-role / keyword overlap: up to 25
 */

const IMPACT_CATEGORY = 'Community Impact & Care';
const IMPACT_TERMS = ['social work', 'social worker', 'community', 'volunteer', 'volunteering',
  'mentor', 'mentoring', 'case support', 'case work', 'counsellor', 'counseling', 'outreach',
  'youth work', 'ngo', 'intern', 'internship', 'empathy', 'care'];

function norm(s) { return String(s || '').trim().toLowerCase(); }
function normList(list) { return (Array.isArray(list) ? list : []).map(norm).filter(Boolean); }

function isImpactish(profileOrJob) {
  const hay = [profileOrJob.field, profileOrJob.category,
    ...(profileOrJob.skills || []), ...(profileOrJob.desiredRoles || []), ...(profileOrJob.roles || [])
  ].map(norm).join(' | ');
  return norm(profileOrJob.category) === norm(IMPACT_CATEGORY) ||
    IMPACT_TERMS.some(t => hay.includes(t));
}

function scoreJob(seeker, job) {
  const profile = seeker.profile || {};
  if (!job || job.status === 'closed' || job.status === 'filled') return { score: 0, matchedSkills: [], missingSkills: normList(job && job.skills), reasons: [job && job.status === 'filled' ? 'This position has been filled.' : 'Job is closed.'] };

  const seekerModes = normList(profile.workModes && profile.workModes.length ? profile.workModes : ['remote', 'hybrid', 'onsite']);
  if (job.workMode && !seekerModes.includes(norm(job.workMode))) {
    return { score: 0, matchedSkills: [], missingSkills: normList(job.skills), reasons: ['Work mode not in your preferences.'] };
  }
  if (job.pay && job.pay.kind === 'unpaid' && profile.internPayPref === 'paid-only') {
    return { score: 0, matchedSkills: [], missingSkills: normList(job.skills), reasons: ['Unpaid internship hidden by your pay preference.'] };
  }
  const jobType = job.jobType === 'contract' ? 'contract' : 'permanent';
  if (profile.jobTypePref === 'permanent-only' && jobType === 'contract') {
    return { score: 0, matchedSkills: [], missingSkills: normList(job.skills), reasons: ['Contract roles are hidden by your job-type preference.'] };
  }
  if (profile.jobTypePref === 'contract-only' && jobType === 'permanent') {
    return { score: 0, matchedSkills: [], missingSkills: normList(job.skills), reasons: ['Permanent roles are hidden by your job-type preference.'] };
  }

  const seekerSkills = new Set(normList(profile.skills));
  const jobSkills = normList(job.skills);
  const matchedSkills = jobSkills.filter(s => seekerSkills.has(s));
  const missingSkills = jobSkills.filter(s => !seekerSkills.has(s));
  const skillScore = jobSkills.length ? (matchedSkills.length / jobSkills.length) * 55 : 27;

  let fieldScore = 0;
  const reasons = [];
  if (norm(profile.field) && norm(profile.field) === norm(job.field)) { fieldScore = 20; reasons.push('Field matches yours.'); }
  else if (norm(profile.category) && norm(profile.category) === norm(job.category) && norm(job.category)) { fieldScore = 20; reasons.push('Category matches yours.'); }
  else if (isImpactish(profile) && isImpactish(job)) { fieldScore = 14; reasons.push('Community Impact & Care skills cross-match across pathways.'); }

  const seekerTerms = new Set([...normList(profile.desiredRoles),
    ...normList((seeker.interview && seeker.interview.keywords) || [])]);
  const jobTerms = [...normList(job.roles), ...normList(job.keywords), norm(job.title)];
  const termHits = jobTerms.filter(t => t && [...seekerTerms].some(st => st.includes(t) || t.includes(st))).length;
  const termScore = jobTerms.length ? Math.min(25, (termHits / Math.max(3, jobTerms.length)) * 25 + (termHits ? 8 : 0)) : 0;
  if (termHits) reasons.push('Matches roles you are looking for.');
  if (job.workMode) reasons.push('Work mode fits your preference.');
  if (matchedSkills.length) reasons.push(`Skills in common: ${matchedSkills.join(', ')}.`);

  const score = Math.round(Math.min(100, skillScore + fieldScore + termScore));
  return { score, matchedSkills, missingSkills, reasons };
}

/** A seeker is matchable only when every step is complete. */
function seekerComplete(seeker) {
  const p = seeker.profile || {};
  const profileDone = !!(p.location && p.field && Array.isArray(p.skills) && p.skills.length && p.cvFileName);
  return {
    verified: !!(seeker.verification && seeker.verification.status === 'verified'),
    profileDone,
    part1Done: !!(seeker.interview && seeker.interview.part1 && seeker.interview.part1.done),
    part2Done: !!(seeker.interview && seeker.interview.part2 && seeker.interview.part2.done),
    get complete() { return this.verified && this.profileDone && this.part1Done && this.part2Done; }
  };
}

function matchesForSeeker(db, seeker) {
  // A paused seeker is out of matching entirely (Thomas, 2026-12-10):
  // no matches are computed for them, and because the employer and
  // admin candidate lists are built from this same function, they
  // vanish from employer-facing results too. Their record, CV and
  // applications stay untouched — resuming restores them fully.
  if (!seeker || seeker.paused) return [];
  if (!seekerComplete(seeker).complete) return [];
  // A paused employer's jobs are out of matching as well. A job links
  // back to its employer invite two ways: invite.jobId (the invite
  // points at its job) and job.inviteId (employer-submitted jobs point
  // back at the invite) — either link excludes the job.
  const pausedInvites = (db.invites || []).filter(i => i.paused);
  const pausedInviteIds = new Set(pausedInvites.map(i => i.id));
  const pausedJobIds = new Set(pausedInvites.map(i => i.jobId).filter(Boolean));
  return db.jobs
    .filter(j => j.status !== 'closed' && j.status !== 'filled')
    .filter(j => !pausedJobIds.has(j.id) && !(j.inviteId && pausedInviteIds.has(j.inviteId)))
    .map(job => ({ job, ...scoreJob(seeker, job) }))
    .filter(m => m.score >= 50)
    .sort((a, b) => b.score - a.score);
}

module.exports = { scoreJob, seekerComplete, matchesForSeeker, IMPACT_CATEGORY };
