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

const OUTCOMES = ['In Review', 'AI Interview Completed / In Review', 'Shortlisted', 'Selected / Passed', 'Waitlisted', 'Not Selected', 'Closed'];
const DOC_TYPES = ['national-id', 'drivers-licence', 'passport'];
const DOC_BACK_REQUIRED = ['national-id', 'drivers-licence']; // passport back is optional

module.exports = { MONEY_PLAN, interviewFeeFor, OUTCOMES, DOC_TYPES, DOC_BACK_REQUIRED };
