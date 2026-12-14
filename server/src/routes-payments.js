'use strict';
/**
 * Payment provider callbacks (public — Daraja calls this server-to-server,
 * so there is no session/token auth; the CheckoutRequestID issued by our
 * own STK push is the correlation key).
 *
 * POST /api/payments/mpesa/callback
 *   Success (ResultCode 0) marks the Pending payment Confirmed with the
 *   M-Pesa receipt number and runs the SHARED fee-confirmation path
 *   (fees.js) — exactly the downstream effect of an admin confirming the
 *   fee by hand. Failure marks the payment Failed. Daraja always gets
 *   200 { ResultCode: 0, ResultDesc: 'Accepted' } for a well-formed
 *   callback (including duplicates — processing is idempotent); only a
 *   malformed payload gets a 400.
 *
 *   Hardening (audit, 2026-12-15): the endpoint is public, so the
 *   CheckoutRequestID is the only correlation secret. Two extra checks
 *   keep a forged or replayed callback from moving money state: the
 *   callback's Amount must equal the payment row's amountKes, and both
 *   Confirmed and Failed are terminal — a later callback can never
 *   flip a Failed payment to Confirmed.
 */
const express = require('express');
const store = require('./store');
const { confirmInterviewFee } = require('./fees');

const router = express.Router();

router.post('/mpesa/callback', (req, res) => {
  const cb = req.body && req.body.Body && req.body.Body.stkCallback;
  if (!cb || typeof cb !== 'object' || !cb.CheckoutRequestID) {
    return res.status(400).json({ error: 'Malformed Daraja callback: Body.stkCallback.CheckoutRequestID is required.' });
  }
  const accept = () => res.json({ ResultCode: 0, ResultDesc: 'Accepted' });
  const db = store.get();
  const payment = db.payments.find(p => p.checkoutRequestId && p.checkoutRequestId === cb.CheckoutRequestID);
  if (!payment) {
    // Unknown checkout (not one of ours, or the row was removed): nothing
    // to apply, but Daraja still expects its 200 acknowledgement.
    console.warn(`[payments] M-Pesa callback for unknown CheckoutRequestID ${cb.CheckoutRequestID} — ignored.`);
    return accept();
  }
  if (payment.status === 'Confirmed' || payment.status === 'Failed') return accept(); // terminal — idempotent no-op

  if (Number(cb.ResultCode) === 0) {
    const meta = {};
    const items = (cb.CallbackMetadata && cb.CallbackMetadata.Item) || [];
    for (const item of items) if (item && item.Name) meta[item.Name] = item.Value;
    if (meta.Amount !== undefined && Number(meta.Amount) !== Number(payment.amountKes)) {
      // The money that arrived is not the money this row expects: do
      // not confirm anything. Record the discrepancy for a human.
      console.warn(`[payments] M-Pesa callback amount ${meta.Amount} does not match payment ${payment.id} amount ${payment.amountKes} — NOT confirmed.`);
      payment.notes = `Callback amount ${meta.Amount} did not match the expected ${payment.amountKes} — not confirmed; needs a manual check.`;
      payment.callbackAt = new Date().toISOString();
      store.save();
      return accept();
    }
    const seeker = db.seekers.find(s => s.id === payment.seekerId);
    const inv = (payment.inviteId && db.invites.find(i => i.id === payment.inviteId))
      || db.invites.find(i => i.jobId === payment.jobId && i.releases.some(r => r.seekerId === payment.seekerId));
    if (seeker && inv) {
      confirmInterviewFee(db, inv, seeker, {
        method: 'M-Pesa STK',
        reference: meta.MpesaReceiptNumber ? String(meta.MpesaReceiptNumber) : '',
        notes: 'Confirmed by M-Pesa Daraja callback.'
      });
    } else {
      // Payment row exists but its invite/seeker is gone: still record the
      // money truthfully rather than dropping the callback on the floor.
      payment.status = 'Confirmed';
      if (meta.MpesaReceiptNumber) payment.reference = String(meta.MpesaReceiptNumber);
    }
    const confirmed = db.payments.find(p => p.id === payment.id);
    if (confirmed) {
      if (meta.MpesaReceiptNumber) confirmed.mpesaReceipt = String(meta.MpesaReceiptNumber);
      confirmed.callbackAt = new Date().toISOString();
    }
    store.save();
    return accept();
  }

  // Non-zero ResultCode: the payer cancelled, timed out, or the push
  // failed. The fee stays unpaid; the row records the failure.
  payment.status = 'Failed';
  payment.notes = `M-Pesa payment not completed (ResultCode ${cb.ResultCode}${cb.ResultDesc ? `: ${cb.ResultDesc}` : ''}).`;
  payment.callbackAt = new Date().toISOString();
  store.save();
  return accept();
});

module.exports = router;
