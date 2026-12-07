'use strict';
/**
 * External integration stubs.
 *
 * These providers require real credentials / spend that are NOT configured
 * in this codebase yet (see FOLLOW_UP.md in the repo root). Every function
 * here is env-gated and FAILS SAFE: when its provider is not configured it
 * returns { ok: false, configured: false, error: 'not configured' } and
 * NEVER fakes a success (no fake face match, no fake payment, no fake
 * email). Wire the real provider inside the `configured` branch only.
 */

function notConfigured(name) {
  return { ok: false, configured: false, provider: name, error: `${name} is not configured. See FOLLOW_UP.md.` };
}

const faceMatch = {
  get configured() { return !!(process.env.FACE_MATCH_API_KEY && process.env.FACE_MATCH_API_URL); },
  /** Compare a selfie capture against the ID photo. Never auto-verifies
   *  while unconfigured — callers must route to admin pending review. */
  async compare(/* { selfieRef, idFrontRef } */) {
    if (!this.configured) return notConfigured('face-match');
    // TODO(credentials): call the chosen face-match provider here and map
    // its result to { ok: true, configured: true, verdict: 'match'|'mismatch'|'unclear', confidence }.
    return notConfigured('face-match');
  }
};

const payments = {
  get configured() { return !!(process.env.MPESA_CONSUMER_KEY && process.env.MPESA_CONSUMER_SECRET && process.env.MPESA_SHORTCODE && process.env.MPESA_PASSKEY); },
  /** M-Pesa Daraja STK push for the interview fee. */
  async stkPush(/* { phone, amountKes, accountRef } */) {
    if (!this.configured) return notConfigured('mpesa-daraja');
    // TODO(credentials): implement Daraja OAuth + STK push + callback
    // verification; only mark a fee paid from a verified callback.
    return notConfigured('mpesa-daraja');
  }
};

const email = {
  get configured() { return !!(process.env.EMAIL_API_KEY && process.env.EMAIL_FROM); },
  /** Transactional email (verification, match and outcome notices). */
  async send(/* { to, subject, text } */) {
    if (!this.configured) return notConfigured('email');
    // TODO(credentials): call the chosen email provider here.
    return notConfigured('email');
  }
};

const mediaStorage = {
  get configured() { return !!(process.env.MEDIA_STORAGE_BUCKET && process.env.MEDIA_STORAGE_ACCESS_KEY); },
  /** Object storage for verification captures and interview recordings. */
  async put(/* { key, contentType } */) {
    if (!this.configured) return notConfigured('media-storage');
    // TODO(credentials): return a signed upload URL from the provider.
    return notConfigured('media-storage');
  }
};

module.exports = { faceMatch, payments, email, mediaStorage };
