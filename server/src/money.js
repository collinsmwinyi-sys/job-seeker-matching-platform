'use strict';
/**
 * MatchWork Money Plan — KES presets (authorised Nov 29, 2026, set from
 * Kenyan market research). Seekers are NEVER charged; all fees are
 * employer/organisation side.
 */
const MONEY_PLAN = {
  currency: 'KES',
  interviewFee: { regular: 2500, communityImpact: 1300, volunteering: 0 },
  payPerHire: { entry: 12000, professional: 30000, specialist: 65000 },
  subscriptions: { starter: 6500, growth: 19500, business: 52000 }, // per month
  socialWorkHire: 10000,
  internshipPlacement: { paid: 5000, unpaid: 2500 }, // paid by employer/organisation, never the intern
  universityPerTerm: 39000,
  volunteeringOrgPlan: 3800, // per month, optional
  extras: { verifiedCandidateReport: 2000, priorityBoost: 3800, detailedInterviewReport: 2500 }
};

/** Interview fee for a job, per the Money Plan. */
function interviewFeeFor(job) {
  if (!job) return MONEY_PLAN.interviewFee.regular;
  if (job.pathway === 'volunteering') return MONEY_PLAN.interviewFee.volunteering; // free
  if (job.category === 'Community Impact & Care' || job.pathway === 'social-work' || job.pathway === 'internships') {
    return MONEY_PLAN.interviewFee.communityImpact;
  }
  return MONEY_PLAN.interviewFee.regular;
}

/* ---------- Contract roles (owner-approved Dec 9, 2026) ----------
 * A contract (fixed-term) hire is charged as a share of the SAME
 * permanent pay-per-hire fee, by contract length:
 *   up to 6 months: 50% · 7–12 months: 75% · over 12 months: 100%.
 * The same bands apply to the special hire fees (social work,
 * internships). Volunteering stays free and the interview fee never
 * changes with job type. A missing/invalid contract length prices at
 * the full fee (no accidental discount). */

/** The contract share (0.5 / 0.75 / 1) of a fee for a contract length. */
function contractShare(months) {
  const m = Number(months);
  if (!Number.isFinite(m) || m < 1) return 1;
  if (m <= 6) return 0.5;
  if (m <= 12) return 0.75;
  return 1;
}

/** A base (permanent) fee adjusted for a contract of `months` months. */
function contractAmount(baseFee, months) {
  return Math.round(Number(baseFee) * contractShare(months));
}

/** Pay-per-hire for a contract role in a Money Plan tier. */
function contractFee(tier, months) {
  const base = MONEY_PLAN.payPerHire[tier];
  if (base == null) return null;
  return contractAmount(base, months);
}

/** Social-work hire fee for a contract role. */
function contractSocialWorkFee(months) {
  return contractAmount(MONEY_PLAN.socialWorkHire, months);
}

/** Internship placement fee for a contract role ('paid' | 'unpaid'). */
function contractInternshipFee(kind, months) {
  const base = MONEY_PLAN.internshipPlacement[kind === 'unpaid' ? 'unpaid' : 'paid'];
  return contractAmount(base, months);
}

/**
 * The pay-per-hire fee for a job, given its Money Plan tier (the tier
 * only matters for ordinary roles; pathway roles use their special
 * fees). Permanent roles return the unadjusted fee; contract roles
 * return the banded share. Volunteering is always 0.
 */
function hireFeeFor(job, tier) {
  if (!job) return null;
  const share = job.jobType === 'contract' ? contractShare(job.contractMonths) : 1;
  if (job.pathway === 'volunteering') return 0;
  if (job.pathway === 'social-work') return Math.round(MONEY_PLAN.socialWorkHire * share);
  if (job.pathway === 'internships') {
    const base = job.pay && job.pay.kind === 'unpaid'
      ? MONEY_PLAN.internshipPlacement.unpaid : MONEY_PLAN.internshipPlacement.paid;
    return Math.round(base * share);
  }
  const base = MONEY_PLAN.payPerHire[tier];
  if (base == null) return null;
  return Math.round(base * share);
}

/**
 * Converting a contract hire to permanent costs only the difference
 * between the permanent fee and the contract fee already paid —
 * never a second full fee, and never negative.
 */
function conversionFee(tier, months) {
  const base = MONEY_PLAN.payPerHire[tier];
  if (base == null) return null;
  return Math.max(0, base - contractFee(tier, months));
}

/** Conversion balance for any base (permanent) fee. */
function conversionBalance(baseFee, months) {
  return Math.max(0, Number(baseFee) - contractAmount(baseFee, months));
}

/** Conversion balance for a specific job (0 for permanent roles). */
function conversionFeeFor(job, tier) {
  if (!job || job.jobType !== 'contract') return 0;
  const permanent = hireFeeFor({ ...job, jobType: 'permanent', contractMonths: null }, tier);
  const contract = hireFeeFor(job, tier);
  if (permanent == null || contract == null) return null;
  return Math.max(0, permanent - contract);
}

/**
 * Extending a contract into a longer band costs the step-up
 * difference between the two bands — nothing if the band is the
 * same (or the new length is shorter).
 */
function extensionFee(tier, fromMonths, toMonths) {
  const base = MONEY_PLAN.payPerHire[tier];
  if (base == null) return null;
  return Math.max(0, contractFee(tier, toMonths) - contractFee(tier, fromMonths));
}

/** Extension step-up for any base (permanent) fee. */
function extensionAmount(baseFee, fromMonths, toMonths) {
  return Math.max(0, contractAmount(baseFee, toMonths) - contractAmount(baseFee, fromMonths));
}

/* ---------- Founding Employers cohort (Thomas, 2026-12-11) ----------
 * A launch offer for the FIRST 30 employers: for 3 months from each
 * employer's own join date there is no subscription and NO interview
 * fee, and the pay-per-hire fee is halved when they actually hire.
 * Real prices are always SHOWN as waived, never hidden — so every
 * helper below keeps the list price computable (interviewFeeFor /
 * hireFeeFor) and only the EFFECTIVE amount changes. Membership is
 * stamped on the invite record at creation (founding /
 * foundingJoinedAt / foundingUntil) by assignFounding(); it is never
 * granted retroactively and never removed — it simply stops being
 * active once foundingUntil passes. */

const FOUNDING_CAP = 30;
const FOUNDING_MONTHS = 3;

/** True while an invite's founding window is still running. */
function isFoundingActive(inv, now) {
  if (!inv || !inv.founding || !inv.foundingUntil) return false;
  const t = now ? new Date(now).getTime() : Date.now();
  const until = new Date(inv.foundingUntil).getTime();
  return Number.isFinite(until) && t < until;
}

/** How many employer invites already hold a founding slot. */
function foundingCount(db) {
  return (db.invites || []).filter(i => i.founding).length;
}

/** Founding slots still available (never negative). */
function foundingSpotsLeft(db) {
  return Math.max(0, FOUNDING_CAP - foundingCount(db));
}

/**
 * Stamp the founding fields onto a NEW invite when the cohort still
 * has room. Call BEFORE the invite is pushed into db.invites (the
 * count is of existing members). Returns true when assigned; a full
 * cohort leaves the invite a plain non-founding one.
 */
function assignFounding(db, inv, now) {
  const joined = now ? new Date(now) : new Date();
  if (foundingCount(db) >= FOUNDING_CAP) {
    inv.founding = false;
    inv.foundingJoinedAt = null;
    inv.foundingUntil = null;
    return false;
  }
  const until = new Date(joined);
  until.setMonth(until.getMonth() + FOUNDING_MONTHS);
  inv.founding = true;
  inv.foundingJoinedAt = joined.toISOString();
  inv.foundingUntil = until.toISOString();
  return true;
}

/** The interview fee an employer actually owes for a job: 0 while
 *  their founding window is active, the Money Plan fee otherwise. */
function effectiveInterviewFee(job, inv) {
  if (isFoundingActive(inv)) return 0;
  return interviewFeeFor(job);
}

/** The pay-per-hire fee an employer actually owes: the full
 *  hireFeeFor amount (contract bands and special pathways included),
 *  halved while their founding window is active. */
function effectiveHireFeeFor(job, tier, inv) {
  const fee = hireFeeFor(job, tier);
  if (fee == null) return null;
  if (!isFoundingActive(inv)) return fee;
  return Math.round(fee * 0.5);
}

const OUTCOMES = ['In Review', 'AI Interview Completed / In Review', 'Shortlisted', 'Selected / Passed', 'Waitlisted', 'Not Selected', 'Closed'];
const DOC_TYPES = ['national-id', 'drivers-licence', 'passport'];
const DOC_BACK_REQUIRED = ['national-id', 'drivers-licence']; // passport back is optional

module.exports = {
  MONEY_PLAN, interviewFeeFor, OUTCOMES, DOC_TYPES, DOC_BACK_REQUIRED,
  contractShare, contractAmount, contractFee, contractSocialWorkFee, contractInternshipFee,
  hireFeeFor, conversionFee, conversionBalance, conversionFeeFor, extensionFee, extensionAmount,
  FOUNDING_CAP, FOUNDING_MONTHS, isFoundingActive, foundingCount, foundingSpotsLeft,
  assignFounding, effectiveInterviewFee, effectiveHireFeeFor
};
