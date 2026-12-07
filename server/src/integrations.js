'use strict';
/**
 * External integrations: M-Pesa Daraja payments, face verification, and
 * email sending (password-reset mail).
 *
 * Everything here is env-gated and FAILS SAFE:
 *  - M-Pesa: unless MPESA_CONSUMER_KEY / MPESA_CONSUMER_SECRET /
 *    MPESA_PASSKEY are all set, mpesaConfigured() is false, no STK push is
 *    attempted, and the manual admin fee-confirmation flow stays in charge.
 *    A fee is only ever marked paid from a verified Daraja callback (see
 *    routes-payments.js), never from a client post.
 *  - Face verification: FACE_VERIFY_PROVIDER selects the provider.
 *    Unset/"none" preserves the platform's original behaviour for real
 *    captures (pass) and NEVER claims a face comparison happened. "mock"
 *    is a deterministic test harness. "smile" calls Smile Identity when
 *    its credentials exist; any provider problem routes the seeker to
 *    pending review instead of hard-failing them.
 *
 * No real credentials live in this codebase — see FOLLOW_UP.md for the
 * go-live checklists.
 */
const crypto = require('crypto');
const fs = require('fs');
const tls = require('tls');

/* ============================ M-Pesa Daraja ============================ */

const mpesaBaseUrl = () => String(process.env.MPESA_BASE_URL || 'https://sandbox.safaricom.co.ke').replace(/\/+$/, '');
const mpesaShortcode = () => String(process.env.MPESA_SHORTCODE || '174379'); // 174379 = Daraja sandbox shortcode

function mpesaConfigured() {
  return !!(process.env.MPESA_CONSUMER_KEY && process.env.MPESA_CONSUMER_SECRET && process.env.MPESA_PASSKEY);
}

/** Normalise a Kenyan phone number to the 254… form Daraja expects. */
function normalizePhone(phone) {
  let d = String(phone || '').replace(/\D/g, '');
  if (d.startsWith('254')) return d;
  if (d.startsWith('0')) return '254' + d.slice(1);
  if (/^[17]\d{8}$/.test(d)) return '254' + d; // 7… / 1… without the trunk 0
  return d;
}

/** Daraja timestamp: YYYYMMDDHHmmss in Africa/Nairobi time. */
function darajaTimestamp(date = new Date()) {
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Africa/Nairobi', year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false
  }).formatToParts(date).reduce((acc, p) => { acc[p.type] = p.value; return acc; }, {});
  return `${parts.year}${parts.month}${parts.day}${parts.hour}${parts.minute}${parts.second}`;
}

let tokenCache = { value: null, expiresAt: 0 };

async function getAccessToken() {
  if (tokenCache.value && Date.now() < tokenCache.expiresAt) return tokenCache.value;
  const auth = Buffer.from(`${process.env.MPESA_CONSUMER_KEY}:${process.env.MPESA_CONSUMER_SECRET}`).toString('base64');
  const res = await fetch(`${mpesaBaseUrl()}/oauth/v1/generate?grant_type=client_credentials`, {
    headers: { Authorization: `Basic ${auth}` }
  });
  if (!res.ok) throw new Error(`Daraja OAuth failed (HTTP ${res.status}).`);
  const data = await res.json();
  if (!data.access_token) throw new Error('Daraja OAuth returned no access token.');
  const ttlSec = Number(data.expires_in) || 3600;
  tokenCache = { value: data.access_token, expiresAt: Date.now() + Math.max(60, ttlSec - 120) * 1000 };
  return tokenCache.value;
}

/**
 * Lipa Na M-Pesa Online (STK push). Returns
 * { ok: true, checkoutRequestId, merchantRequestId } or { ok: false, error }.
 * A successful STK push only means the prompt was SENT — the fee is marked
 * paid exclusively by the Daraja callback (routes-payments.js).
 */
async function stkPush({ phone, amount, accountRef, desc }) {
  if (!mpesaConfigured()) return { ok: false, configured: false, error: 'M-Pesa is not configured. See FOLLOW_UP.md.' };
  const shortcode = mpesaShortcode();
  const timestamp = darajaTimestamp();
  const password = Buffer.from(shortcode + process.env.MPESA_PASSKEY + timestamp).toString('base64');
  const msisdn = normalizePhone(phone);
  try {
    const token = await getAccessToken();
    const res = await fetch(`${mpesaBaseUrl()}/mpesa/stkpush/v1/processrequest`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        BusinessShortCode: shortcode,
        Password: password,
        Timestamp: timestamp,
        TransactionType: 'CustomerPayBillOnline',
        Amount: Math.round(Number(amount)),
        PartyA: msisdn,
        PartyB: shortcode,
        PhoneNumber: msisdn,
        CallBackURL: process.env.MPESA_CALLBACK_URL || '',
        AccountReference: String(accountRef || 'MatchWork').slice(0, 12),
        TransactionDesc: String(desc || 'MatchWork interview fee').slice(0, 100)
      })
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok || String(data.ResponseCode) !== '0') {
      return { ok: false, configured: true, error: data.errorMessage || data.ResponseDescription || `Daraja STK push failed (HTTP ${res.status}).`, raw: data };
    }
    return { ok: true, configured: true, checkoutRequestId: data.CheckoutRequestID, merchantRequestId: data.MerchantRequestID, raw: data };
  } catch (e) {
    return { ok: false, configured: true, error: `Daraja STK push failed: ${e.message}` };
  }
}

const mpesa = { configured: mpesaConfigured, getAccessToken, stkPush, normalizePhone };

/* ========================= Face verification ========================= */

const faceProviderName = () => String(process.env.FACE_VERIFY_PROVIDER || 'none').toLowerCase();

/**
 * Smile Identity — ISOLATED and NOT live-tested (no credentials exist in
 * this environment). Implements the partner REST API shape as documented
 * by Smile (POST {partner_id, timestamp, signature} signed with
 * HMAC-SHA256 over "<timestamp>;<partner_id>;sid_request" keyed by the API
 * key) against their ID-verification endpoint. Only capture REFERENCES
 * are stored in MatchWork today, so a production wiring must also pass the
 * image payloads per Smile's current docs — confirm the exact request
 * shape against https://docs.smileidentity.com before going live. Any
 * error or unexpected response resolves to "pending" (manual review),
 * never a hard failure for the seeker.
 */
async function smileVerify({ docType, selfieRef, idFrontRef, idBackRef }) {
  const partnerId = process.env.FACE_VERIFY_PARTNER_ID;
  const apiKey = process.env.FACE_VERIFY_API_KEY;
  if (!partnerId || !apiKey) {
    console.warn('[integrations] FACE_VERIFY_PROVIDER=smile but FACE_VERIFY_PARTNER_ID / FACE_VERIFY_API_KEY are not set — routing verification to pending review.');
    return { outcome: 'pending', provider: 'smile', reason: 'Face verification provider is not configured' };
  }
  const baseUrl = String(process.env.FACE_VERIFY_BASE_URL || 'https://testapi.smileidentity.com').replace(/\/+$/, '');
  const timestamp = new Date().toISOString();
  const signature = crypto.createHmac('sha256', apiKey)
    .update(`${timestamp};${partnerId};sid_request`)
    .digest('base64');
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 10000);
  try {
    const res = await fetch(`${baseUrl}/v1/id_verification`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      signal: controller.signal,
      body: JSON.stringify({
        partner_id: partnerId,
        timestamp,
        signature,
        source_sdk: 'rest_api',
        partner_params: { job_type: 5, job_id: `matchwork-${Date.now()}` },
        country: 'KE',
        id_type: docType,
        id_number: undefined, // MatchWork stores capture refs, not ID numbers
        images: [
          { image_type_id: 0, image: selfieRef },   // selfie (ref — see header note)
          { image_type_id: 1, image: idFrontRef },  // ID front
          ...(idBackRef ? [{ image_type_id: 2, image: idBackRef }] : [])
        ]
      })
    });
    const data = await res.json().catch(() => ({}));
    const resultText = String((data && (data.ResultText || data.result_text || '')) || '');
    if (res.ok && /^(exact match|partial match|verified)/i.test(resultText)) {
      return { outcome: 'pass', provider: 'smile' };
    }
    if (res.ok && resultText) {
      return { outcome: 'pending', provider: 'smile', reason: `Smile Identity: ${resultText} — routed to manual review` };
    }
    return { outcome: 'pending', provider: 'smile', reason: 'Face verification provider returned an unclear result — routed to manual review' };
  } catch (e) {
    return { outcome: 'pending', provider: 'smile', reason: 'Face verification provider unavailable — routed to manual review' };
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Decide a verification outcome for a submission with REAL captures.
 * (Fallback captures never reach this function — callers route them to
 * pending_review unconditionally.)
 * Returns { outcome: 'pass'|'pending', provider, reason? }.
 */
async function verifyIdentity(captures) {
  const provider = faceProviderName();
  if (provider === 'mock') {
    const ref = String((captures && captures.selfieRef) || '');
    if (ref.includes('mock-fail')) return { outcome: 'pending', provider: 'mock', reason: 'Mock provider: face did not match' };
    if (ref.includes('mock-pass')) return { outcome: 'pass', provider: 'mock' };
    return { outcome: 'pending', provider: 'mock', reason: 'Mock provider: unclear result' };
  }
  if (provider === 'smile') return smileVerify(captures || {});
  // 'none' (default) and any unrecognised value: no provider runs, so no
  // face comparison is claimed — real captures pass as they always have.
  return { outcome: 'pass', provider: 'none' };
}

/* ============================ Email (SMTP) ============================
 * sendMail({ to, subject, text }) — used today for password-reset email
 * (routes-auth.js). Three modes, in order:
 *   1. MAIL_CAPTURE_FILE set → append a JSON line {to, subject, text, at}
 *      to that file (TEST MODE — used by the smoke tests; never set it in
 *      production). Returns { sent: true, mode: 'capture' }.
 *   2. SMTP configured (SMTP_HOST / SMTP_PORT / SMTP_USER / SMTP_PASS,
 *      MAIL_FROM) → send over implicit TLS (port 465 style) with the
 *      minimal hand-rolled SMTP client below — no dependencies.
 *      Returns { sent: true, mode: 'smtp' } or { sent: false, error }.
 *   3. Otherwise { sent: false, mode: 'none' }.
 * sendMail NEVER throws: a mail problem must not break the request path.
 * Go-live (Zoho) checklist: FOLLOW_UP.md item 4. */

const mailFrom = () => String(process.env.MAIL_FROM || 'no-reply@matchwork.co.ke');

function smtpConfigured() {
  return !!(process.env.SMTP_HOST && process.env.SMTP_USER && process.env.SMTP_PASS);
}

function mailerConfigured() {
  return !!process.env.MAIL_CAPTURE_FILE || smtpConfigured();
}

/** Minimal SMTP client over implicit TLS (EHLO → AUTH LOGIN → MAIL/RCPT → DATA → QUIT). */
function smtpSend({ to, subject, text }) {
  return new Promise((resolve) => {
    const host = String(process.env.SMTP_HOST);
    const port = Number(process.env.SMTP_PORT) || 465;
    const user = String(process.env.SMTP_USER);
    const pass = String(process.env.SMTP_PASS);
    const from = mailFrom();
    let socket;
    try {
      socket = tls.connect({ host, port, servername: host });
    } catch (e) {
      return resolve({ sent: false, mode: 'smtp', error: `SMTP connect failed: ${e.message}` });
    }
    let done = false;
    const finish = (result) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      try { socket.end(); } catch (e) { /* already closed */ }
      resolve(result);
    };
    const timer = setTimeout(() => finish({ sent: false, mode: 'smtp', error: 'SMTP timed out.' }), 20000);
    /* Reply pump: SMTP replies may be multi-line ("250-…" lines until a
     * final "250 …" line); each completed reply wakes the oldest waiter. */
    let buf = '';
    let current = '';
    const waiters = [];
    socket.on('data', (chunk) => {
      buf += chunk.toString('utf8');
      let idx;
      while ((idx = buf.indexOf('\r\n')) >= 0) {
        const line = buf.slice(0, idx);
        buf = buf.slice(idx + 2);
        current += (current ? '\n' : '') + line;
        if (/^\d{3} /.test(line)) {
          const reply = current;
          current = '';
          const w = waiters.shift();
          if (w) w(reply);
        }
      }
    });
    socket.on('error', (e) => finish({ sent: false, mode: 'smtp', error: `SMTP error: ${e.message}` }));
    const nextReply = () => new Promise(r => waiters.push(r));
    async function cmd(line, okCodes) {
      if (line !== null) socket.write(line + '\r\n');
      const reply = await nextReply();
      const code = reply.slice(0, 3);
      if (!okCodes.includes(code)) {
        throw new Error(`SMTP expected ${okCodes.join('/')} but got "${reply.split('\n').pop()}"`);
      }
      return reply;
    }
    (async () => {
      try {
        await cmd(null, ['220']); // server greeting
        await cmd(`EHLO ${host}`, ['250']);
        await cmd('AUTH LOGIN', ['334']);
        await cmd(Buffer.from(user, 'utf8').toString('base64'), ['334']);
        await cmd(Buffer.from(pass, 'utf8').toString('base64'), ['235']);
        await cmd(`MAIL FROM:<${from}>`, ['250']);
        await cmd(`RCPT TO:<${to}>`, ['250', '251']);
        await cmd('DATA', ['354']);
        const body = String(text || '').replace(/\r\n/g, '\n').split('\n')
          .map(l => (l.startsWith('.') ? '.' + l : l)).join('\r\n'); // dot-stuffing
        const message = [
          `From: MatchWork <${from}>`,
          `To: ${to}`,
          `Subject: ${String(subject).replace(/[\r\n]+/g, ' ')}`,
          `Date: ${new Date().toUTCString()}`,
          'MIME-Version: 1.0',
          'Content-Type: text/plain; charset=utf-8',
          '',
          body
        ].join('\r\n');
        await cmd(message + '\r\n.', ['250']);
        try { await cmd('QUIT', ['221', '250']); } catch (e) { /* mail already accepted */ }
        finish({ sent: true, mode: 'smtp' });
      } catch (e) {
        finish({ sent: false, mode: 'smtp', error: e.message });
      }
    })();
  });
}

async function sendMail({ to, subject, text } = {}) {
  try {
    if (!to || !subject) return { sent: false, mode: 'none', error: 'sendMail needs a recipient and a subject.' };
    if (process.env.MAIL_CAPTURE_FILE) {
      try {
        fs.appendFileSync(process.env.MAIL_CAPTURE_FILE,
          JSON.stringify({ to: String(to), subject: String(subject), text: String(text || ''), at: new Date().toISOString() }) + '\n');
        return { sent: true, mode: 'capture' };
      } catch (e) {
        return { sent: false, mode: 'capture', error: `Mail capture failed: ${e.message}` };
      }
    }
    if (smtpConfigured()) return await smtpSend({ to: String(to), subject: String(subject), text: String(text || '') });
    return { sent: false, mode: 'none' };
  } catch (e) {
    return { sent: false, mode: 'none', error: e.message };
  }
}

/* ===================== Remaining provider stubs ======================
 * Media storage is still a credential-gated placeholder (see
 * FOLLOW_UP.md) and NEVER fakes success. (Email used to live here as a
 * stub; it is implemented above — sendMail / mailerConfigured.) */

function notConfigured(name) {
  return { ok: false, configured: false, provider: name, error: `${name} is not configured. See FOLLOW_UP.md.` };
}

const email = {
  get configured() { return mailerConfigured(); },
  async send({ to, subject, text } = {}) {
    const r = await sendMail({ to, subject, text });
    return { ok: r.sent, configured: r.mode !== 'none', provider: 'mail', mode: r.mode, error: r.error };
  }
};

const mediaStorage = {
  get configured() { return !!(process.env.MEDIA_STORAGE_BUCKET && process.env.MEDIA_STORAGE_ACCESS_KEY); },
  async put(/* { key, contentType } */) {
    if (!this.configured) return notConfigured('media-storage');
    return notConfigured('media-storage');
  }
};

/* Backwards-compatible facades for the old stub names. */
const payments = {
  get configured() { return mpesaConfigured(); },
  stkPush: ({ phone, amountKes, amount, accountRef, desc }) =>
    stkPush({ phone, amount: amount !== undefined ? amount : amountKes, accountRef, desc })
};
const faceMatch = {
  get configured() { return faceProviderName() !== 'none'; },
  async compare({ selfieRef, idFrontRef, idBackRef, docType } = {}) {
    const r = await verifyIdentity({ docType, selfieRef, idFrontRef, idBackRef });
    return { ok: r.outcome === 'pass', configured: r.provider !== 'none', provider: r.provider, verdict: r.outcome === 'pass' ? 'match' : 'unclear', reason: r.reason };
  }
};

module.exports = {
  mpesa, mpesaConfigured, normalizePhone, getAccessToken, stkPush,
  verifyIdentity, faceProviderName,
  sendMail, mailerConfigured, smtpConfigured, mailFrom,
  payments, faceMatch, email, mediaStorage
};
