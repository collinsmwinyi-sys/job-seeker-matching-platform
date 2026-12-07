'use strict';
/**
 * Interview-fee confirmation — the ONE code path that marks a candidate's
 * interview fee paid. Used by both:
 *   - the admin endpoint POST /api/admin/invites/:id/confirm-fee, and
 *   - the M-Pesa Daraja callback (routes-payments.js),
 * so a fee confirmed by phone money has exactly the same downstream
 * effect (release record + one deduplicated Confirmed ledger row) as a
 * fee the admin confirms by hand. Callers own auth/validation and
 * store.save().
 */
const { newId } = require('./security');
const { interviewFeeFor } = require('./money');

function confirmInterviewFee(db, inv, seeker, opts = {}) {
  const job = db.jobs.find(j => j.id === inv.jobId);
  let rel = inv.releases.find(r => r.seekerId === seeker.id);
  if (!rel) {
    rel = { seekerId: seeker.id, feeStatus: 'unpaid', feeAmount: null, feeConfirmedAt: null, paymentId: null, released: false, releasedAt: null };
    inv.releases.push(rel);
  }
  if (rel.feeStatus === 'paid') {
    const existing = db.payments.find(p => p.id === rel.paymentId);
    return { alreadyRecorded: true, payment: existing || null, release: rel };
  }
  const amount = interviewFeeFor(job);
  const releaseId = `${inv.id}:${seeker.id}`;
  let payment = db.payments.find(p => p.releaseId === releaseId);
  if (!payment) {
    payment = {
      id: newId('pay'), date: new Date().toISOString(), employer: inv.employerName,
      type: 'Interview fee', jobId: inv.jobId, seekerId: seeker.id, amountKes: amount,
      method: opts.method || 'M-Pesa', status: 'Confirmed', reference: opts.reference || '',
      notes: opts.notes || 'Auto-recorded on interview-fee confirmation.', releaseId
    };
    db.payments.push(payment);
  } else {
    // A row for this release already exists (e.g. the Pending row created
    // when an M-Pesa STK push was sent): confirmation completes THAT row
    // instead of recording a second one.
    payment.status = 'Confirmed';
    if (opts.reference) payment.reference = opts.reference;
    if (opts.method) payment.method = opts.method;
    if (opts.notes) payment.notes = opts.notes;
  }
  rel.feeStatus = 'paid';
  rel.feeAmount = amount;
  rel.feeConfirmedAt = new Date().toISOString();
  rel.paymentId = payment.id;
  return { alreadyRecorded: false, payment, release: rel };
}

module.exports = { confirmInterviewFee };
