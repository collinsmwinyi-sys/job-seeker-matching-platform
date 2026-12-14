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
const net = require('net');
const tls = require('tls');

/* ============================ M-Pesa Daraja ============================ */

const mpesaBaseUrl = () => String(process.env.MPESA_BASE_URL || (storedMpesa && storedMpesa.baseUrl) || 'https://sandbox.safaricom.co.ke').replace(/\/+$/, '');
const mpesaShortcode = () => String(process.env.MPESA_SHORTCODE || (storedMpesa && storedMpesa.shortcode) || '174379'); // 174379 = Daraja sandbox shortcode
const mpesaConsumerKey = () => process.env.MPESA_CONSUMER_KEY || (storedMpesa && storedMpesa.consumerKey) || null;
const mpesaConsumerSecret = () => process.env.MPESA_CONSUMER_SECRET || (storedMpesa && storedMpesa.consumerSecret) || null;
const mpesaPasskey = () => process.env.MPESA_PASSKEY || (storedMpesa && storedMpesa.passkey) || null;
const mpesaCallbackUrl = () => process.env.MPESA_CALLBACK_URL || (storedMpesa && storedMpesa.callbackUrl) || '';

/* Daraja credentials can also live in the owner-only panel settings
 * (saved from the admin panel on hosts with no env dashboard, e.g.
 * the VPS) — the Zoho pattern. Env wins when both exist. Values are
 * never logged or returned; mpesaSettingsSummary() exposes only
 * booleans and non-secret facts. */
let storedMpesa = null;

function mpesaConfigured() {
  if (!(mpesaConsumerKey() && mpesaConsumerSecret() && mpesaPasskey())) return false;
  // Env configuration is the operator's explicit live intent, as
  // before. Panel-saved configuration must ALSO be switched on, so
  // pasting (sandbox) keys never lights up employer payments by itself.
  if (process.env.MPESA_CONSUMER_KEY && process.env.MPESA_CONSUMER_SECRET && process.env.MPESA_PASSKEY) return true;
  return !!(storedMpesa && storedMpesa.enabled);
}

function mpesaSettingsSummary() {
  const fromEnv = !!(process.env.MPESA_CONSUMER_KEY && process.env.MPESA_CONSUMER_SECRET && process.env.MPESA_PASSKEY);
  return {
    configured: mpesaConfigured(),
    source: fromEnv ? 'env' : (storedMpesa ? 'panel' : 'none'),
    enabled: fromEnv ? true : !!(storedMpesa && storedMpesa.enabled),
    environment: mpesaBaseUrl().includes('sandbox') ? 'sandbox' : 'production',
    shortcode: mpesaShortcode(),
    hasConsumerKey: !!mpesaConsumerKey(), hasConsumerSecret: !!mpesaConsumerSecret(), hasPasskey: !!mpesaPasskey(),
    callbackUrl: mpesaCallbackUrl()
  };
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

function setStoredMpesa(cfg) {
  storedMpesa = cfg && (cfg.consumerKey || cfg.consumerSecret || cfg.passkey) ? {
    consumerKey: cfg.consumerKey ? String(cfg.consumerKey) : null,
    consumerSecret: cfg.consumerSecret ? String(cfg.consumerSecret) : null,
    passkey: cfg.passkey ? String(cfg.passkey) : null,
    shortcode: cfg.shortcode ? String(cfg.shortcode) : null,
    baseUrl: cfg.baseUrl ? String(cfg.baseUrl) : null,
    callbackUrl: cfg.callbackUrl ? String(cfg.callbackUrl) : null,
    enabled: cfg.enabled === true
  } : null;
  tokenCache = { value: null, expiresAt: 0 };
}

async function getAccessToken() {
  if (tokenCache.value && Date.now() < tokenCache.expiresAt) return tokenCache.value;
  const auth = Buffer.from(`${mpesaConsumerKey()}:${mpesaConsumerSecret()}`).toString('base64');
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
  const password = Buffer.from(shortcode + mpesaPasskey() + timestamp).toString('base64');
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
        CallBackURL: mpesaCallbackUrl(),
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
  // face comparison happens at all — the submission waits in
  // pending_review for a human decision in the Verifications tab
  // (Thomas, 2026-12-15: a seeker was showing as verified although
  // nobody had given the okay). Only a real provider pass may verify.
  return { outcome: 'pending', provider: 'none', reason: 'No face-check provider is configured — this submission needs a human check by the MatchWork team.' };
}

/* ============================== Email ==============================
 * sendMail({ to, subject, text }) — used for password-reset, email
 * verification and notification mail (routes-auth.js, notify.js). Four
 * modes, in order:
 *   1. MAIL_CAPTURE_FILE set → append a JSON line {to, subject, text, at}
 *      to that file (TEST MODE — used by the smoke tests; never set it in
 *      production). Returns { sent: true, mode: 'capture' }.
 *   2. Zoho Mail API configured (ZOHO_CLIENT_ID / ZOHO_CLIENT_SECRET,
 *      plus a refresh token — from the ZOHO_REFRESH_TOKEN env var, or
 *      one stored server-side by the one-time OAuth code exchange,
 *      see setStoredZohoRefreshToken / exchangeZohoCode) → send over
 *      HTTPS through Zoho's REST API
 *      (zohoApiSend below). This is the mode that works where outbound
 *      SMTP ports are blocked — Render's free tier blocks 25/465/587,
 *      while the OAuth token exchange and the message send both run on
 *      port 443. Returns { sent: true, mode: 'zoho-api' } or
 *      { sent: false, mode: 'zoho-api', error: '<stage>: <message>' }
 *      with stages token / account / send, diagnosed exactly like SMTP.
 *   3. SMTP configured (SMTP_HOST / SMTP_PORT / SMTP_USER / SMTP_PASS,
 *      MAIL_FROM) → send with the minimal hand-rolled SMTP client below
 *      — no dependencies. It tries the configured port first (465 =
 *      implicit TLS, IPv4 forced); if the connection or greeting stage
 *      fails there it retries once on port 587 with STARTTLS. Every
 *      stage has its own timeout and failures are logged/returned with
 *      the stage named (see smtpSend). Returns { sent: true, mode:
 *      'smtp', detail } or { sent: false, mode: 'smtp', error }.
 *   4. Otherwise { sent: false, mode: 'none' }.
 * sendMail NEVER throws: a mail problem must not break the request path.
 * Go-live (Zoho) checklists: FOLLOW_UP.md item 4. */

const mailFrom = () => String(process.env.MAIL_FROM || 'no-reply@matchwork.co.ke');

function smtpConfigured() {
  return !!(process.env.SMTP_HOST && process.env.SMTP_USER && process.env.SMTP_PASS);
}

/* The Zoho refresh token can come from the environment
 * (ZOHO_REFRESH_TOKEN) or from the one-time OAuth code exchange
 * (POST /api/admin/zoho/exchange in routes-admin.js): Zoho's console
 * generates a short-lived authorization code but offers no UI to
 * exchange it, so the server — which already holds the client
 * id/secret in env — performs the exchange itself and persists the
 * resulting refresh token in the data store. server.js hands the
 * persisted token to setStoredZohoRefreshToken() at boot so API mode
 * survives restarts. The token value is never logged or returned. */
let storedZohoRefreshToken = null;

function zohoRefreshToken() {
  return process.env.ZOHO_REFRESH_TOKEN || storedZohoRefreshToken;
}

/* The client id/secret can also live in the owner-only settings
 * (saved from the admin panel on hosts with no env dashboard, e.g.
 * the VPS): env wins when both exist. Values are never logged. */
let storedZohoClient = null;

function zohoClientId() {
  return process.env.ZOHO_CLIENT_ID || (storedZohoClient && storedZohoClient.id) || null;
}

function zohoClientSecret() {
  return process.env.ZOHO_CLIENT_SECRET || (storedZohoClient && storedZohoClient.secret) || null;
}

function setStoredZohoClient(id, secret) {
  storedZohoClient = (id && secret) ? { id: String(id), secret: String(secret) } : null;
  zohoTokenCache = { value: null, expiresAt: 0 };
}

function setStoredZohoRefreshToken(token) {
  storedZohoRefreshToken = token ? String(token) : null;
  // An access token minted from a previous refresh token must not be
  // reused — force the next send to exchange afresh.
  zohoTokenCache = { value: null, expiresAt: 0 };
}

function zohoApiConfigured() {
  return !!(zohoClientId() && zohoClientSecret() && zohoRefreshToken());
}

function mailerConfigured() {
  return !!process.env.MAIL_CAPTURE_FILE || zohoApiConfigured() || smtpConfigured();
}

/* ==================== Zoho Mail API transport (HTTPS) ====================
 * The HTTPS route around blocked SMTP ports: some hosts (Render's free
 * tier) refuse outbound connections on ports 25/465/587, so the SMTP
 * client below can never even connect there — but port 443 is open, and
 * Zoho's Mail REST API runs entirely over it.
 *
 * Three stages, mirroring the SMTP diagnostics:
 *   token   — exchange the long-lived OAuth refresh token for a
 *             short-lived access token at
 *             {ZOHO_ACCOUNTS_URL}/oauth/v2/token (form-encoded POST).
 *             The access token is cached in memory and reused until it
 *             is within 60s of its expires_in.
 *   account — resolve which Zoho mail account sends as MAIL_FROM:
 *             ZOHO_MAIL_ACCOUNT_ID when set, else GET
 *             {ZOHO_MAIL_API_BASE}/api/accounts and pick the account
 *             whose email accounts include MAIL_FROM (falling back to
 *             the first account). The resolved id is cached.
 *   send    — POST {base}/api/accounts/{accountId}/messages with the
 *             "Zoho-oauthtoken" auth header and a plaintext JSON body.
 *             HTTP 200 with Zoho's success status counts as sent.
 * Every call gets a ~15s AbortController timeout. A failure logs ONE
 * line — [mail] Zoho API failed at stage=<stage>: <message> — and
 * zohoApiSend returns error "<stage>: <message>". The client secret,
 * refresh token and access token are NEVER written to the log or the
 * error (Zoho's own error descriptions are safe: they name the problem,
 * not the credential). */

const ZOHO_API_TIMEOUT_MS = 15000;

class ZohoStageError extends Error {
  constructor(stage, message) {
    super(message);
    this.stage = stage;
  }
}

const zohoAccountsBase = () => String(process.env.ZOHO_ACCOUNTS_URL || 'https://accounts.zoho.com').replace(/\/+$/, '');
const zohoMailBase = () => String(process.env.ZOHO_MAIL_API_BASE || 'https://mail.zoho.com').replace(/\/+$/, '');

let zohoTokenCache = { value: null, expiresAt: 0 };
let zohoAccountIdCache = null;
// In-flight fetch sharing: concurrent senders (e.g. a registration
// firing a verification email and an admin notification at the same
// moment) must share ONE token exchange and ONE accounts lookup —
// the caches above only fill after the first fetch resolves, so
// without this two parallel sends each pay a full exchange.
let zohoTokenInflight = null;
let zohoAccountIdInflight = null;

/** fetch() with a hard timeout, rethrown as a staged error. */
async function zohoFetch(url, options, stage) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), ZOHO_API_TIMEOUT_MS);
  try {
    return await fetch(url, { ...options, signal: controller.signal });
  } catch (e) {
    throw new ZohoStageError(stage, e.name === 'AbortError'
      ? `timed out after ${ZOHO_API_TIMEOUT_MS / 1000}s`
      : e.message);
  } finally {
    clearTimeout(timer);
  }
}

async function zohoAccessToken() {
  if (zohoTokenCache.value && Date.now() < zohoTokenCache.expiresAt - 60000) return zohoTokenCache.value;
  if (zohoTokenInflight) return zohoTokenInflight;
  zohoTokenInflight = (async () => {
    const res = await zohoFetch(`${zohoAccountsBase()}/oauth/v2/token`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        grant_type: 'refresh_token',
        client_id: String(zohoClientId()),
        client_secret: String(zohoClientSecret()),
        refresh_token: String(zohoRefreshToken())
      }).toString()
    }, 'token');
    const data = await res.json().catch(() => ({}));
    if (!res.ok || !data.access_token) {
      throw new ZohoStageError('token', data.error_description || data.error || `token endpoint replied HTTP ${res.status} without an access token`);
    }
    const ttlSec = Number(data.expires_in) || 3600;
    zohoTokenCache = { value: String(data.access_token), expiresAt: Date.now() + ttlSec * 1000 };
    return zohoTokenCache.value;
  })();
  try { return await zohoTokenInflight; } finally { zohoTokenInflight = null; }
}

/**
 * Exchange a one-time OAuth authorization code (generated in the Zoho
 * API Console for a Self Client) for the long-lived refresh token.
 * Used once, by POST /api/admin/zoho/exchange (routes-admin.js), so the
 * code never has to be exchanged by hand. Returns
 * { ok: true, refreshToken } or { ok: false, error } where error is
 * only Zoho's own error word (e.g. "invalid_code") — the refresh token
 * is handed to the caller for persistence and is NEVER logged here.
 */
async function exchangeZohoCode(code) {
  try {
    const res = await zohoFetch(`${zohoAccountsBase()}/oauth/v2/token`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        grant_type: 'authorization_code',
        code: String(code),
        client_id: String(zohoClientId()),
        client_secret: String(zohoClientSecret())
      }).toString()
    }, 'token');
    const data = await res.json().catch(() => ({}));
    if (res.ok && data.refresh_token) return { ok: true, refreshToken: String(data.refresh_token) };
    return { ok: false, error: String(data.error || 'exchange_failed') };
  } catch (e) {
    return { ok: false, error: 'exchange_failed' };
  }
}

async function zohoAccountId(token) {
  if (process.env.ZOHO_MAIL_ACCOUNT_ID) return String(process.env.ZOHO_MAIL_ACCOUNT_ID);
  if (zohoAccountIdCache) return zohoAccountIdCache;
  if (zohoAccountIdInflight) return zohoAccountIdInflight;
  zohoAccountIdInflight = (async () => {
    const res = await zohoFetch(`${zohoMailBase()}/api/accounts`, {
      headers: { Authorization: `Zoho-oauthtoken ${token}` }
    }, 'account');
    const data = await res.json().catch(() => ({}));
    const accounts = data && Array.isArray(data.data) ? data.data : null;
    if (!res.ok || !accounts || !accounts.length) {
      throw new ZohoStageError('account', (data && data.status && data.status.description) || `accounts endpoint replied HTTP ${res.status} without accounts`);
    }
    const from = mailFrom().toLowerCase();
    const ownsFrom = (acct) => (Array.isArray(acct.emailAccounts) ? acct.emailAccounts : [])
      .some(ea => String((ea && ea.mailId) || '').toLowerCase() === from);
    const chosen = accounts.find(ownsFrom) || accounts[0];
    const id = chosen && (chosen.accountId || chosen.account_id);
    if (!id) throw new ZohoStageError('account', 'the accounts response carried no account id');
    zohoAccountIdCache = String(id);
    return zohoAccountIdCache;
  })();
  try { return await zohoAccountIdInflight; } finally { zohoAccountIdInflight = null; }
}

/** One send through the Zoho Mail API. Never throws. */
async function zohoApiSend({ to, subject, text }) {
  let stage = 'token';
  try {
    const token = await zohoAccessToken();
    stage = 'account';
    const accountId = await zohoAccountId(token);
    stage = 'send';
    const res = await zohoFetch(`${zohoMailBase()}/api/accounts/${encodeURIComponent(accountId)}/messages`, {
      method: 'POST',
      headers: { Authorization: `Zoho-oauthtoken ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        fromAddress: mailFrom(),
        toAddress: to,
        subject,
        content: text,
        mailFormat: 'plaintext'
      })
    }, 'send');
    const data = await res.json().catch(() => ({}));
    const status = (data && data.status) || {};
    if (res.ok && Number(status.code) === 200) {
      return { sent: true, mode: 'zoho-api' };
    }
    throw new ZohoStageError('send', status.description || `send endpoint replied HTTP ${res.status}`);
  } catch (e) {
    const err = e instanceof ZohoStageError ? e : new ZohoStageError(stage, e.message);
    console.warn(`[mail] Zoho API failed at stage=${err.stage}: ${err.message}`);
    return { sent: false, mode: 'zoho-api', stage: err.stage, message: err.message, error: `${err.stage}: ${err.message}` };
  }
}

/* ===================== SMTP transport (hand-rolled) =====================
 * smtpSend tries the configured port first (465 = implicit TLS). If the
 * connection or greeting stage fails/times out there, it retries ONCE on
 * port 587 with STARTTLS — cloud hosts can break one path but not the
 * other (IPv6-first DNS resolution hanging the connect is the classic:
 * every connect below forces IPv4 via family: 4). Later-stage failures
 * (auth, recipient, content) are NOT retried: they would fail identically
 * on the other port, and repeated AUTH attempts can lock the account.
 *
 * Diagnostics: each stage (connect, greeting, ehlo, starttls, auth,
 * mail, rcpt, data, body) gets its own ~15s timeout instead of one blunt
 * whole-send timer. A failure logs ONE line —
 *   [mail] SMTP failed at stage=<stage>: <server message>
 * — and sendMail returns error "<stage>: <message>", so the server logs
 * say exactly where the conversation broke down. Credentials (and their
 * base64 forms) are never written to the log or the error. */

const SMTP_STAGE_TIMEOUT_MS = 15000;

class SmtpStageError extends Error {
  constructor(stage, message) {
    super(message);
    this.stage = stage;
  }
}

/** EHLO needs a plain hostname — ours is the domain of MAIL_FROM. */
function smtpEhloName() {
  return mailFrom().split('@')[1] || 'matchwork.co.ke';
}

/** One SMTP conversation attempt on one port. Never throws. */
async function smtpAttempt({ host, port, starttls, user, pass, from, to, subject, text }) {
  let stage = 'connect';
  let socket = null;
  let buf = '';
  let current = '';
  let failure = null;
  const replies = [];
  const waiters = [];

  /* Reply pump: SMTP replies may be multi-line ("250-…" lines until a
   * final "250 …" line); each completed reply wakes the oldest waiter. */
  const deliver = (reply) => {
    const w = waiters.shift();
    if (w) { clearTimeout(w.timer); w.resolve(reply); } else replies.push(reply);
  };
  const setFailure = (err) => {
    if (!failure) failure = err;
    const w = waiters.shift();
    if (w) { clearTimeout(w.timer); w.reject(failure); }
  };
  const onData = (chunk) => {
    buf += chunk.toString('utf8');
    let idx;
    while ((idx = buf.indexOf('\r\n')) >= 0) {
      const line = buf.slice(0, idx);
      buf = buf.slice(idx + 2);
      current += (current ? '\n' : '') + line;
      if (/^\d{3}( |$)/.test(line)) {
        const reply = current;
        current = '';
        deliver(reply);
      }
    }
  };
  const onError = (e) => setFailure(new SmtpStageError(stage, e.message));
  const onClose = () => setFailure(new SmtpStageError(stage, 'connection closed by the server'));
  const bind = (s) => { s.on('data', onData); s.on('error', onError); s.on('close', onClose); };
  const unbind = (s) => { s.removeListener('data', onData); s.removeListener('error', onError); s.removeListener('close', onClose); };

  const nextReply = () => {
    if (failure) return Promise.reject(failure);
    if (replies.length) return Promise.resolve(replies.shift());
    return new Promise((resolve, reject) => {
      const w = { resolve, reject, timer: null };
      w.timer = setTimeout(() => {
        const i = waiters.indexOf(w);
        if (i >= 0) waiters.splice(i, 1);
        reject(new SmtpStageError(stage, `timed out after ${SMTP_STAGE_TIMEOUT_MS / 1000}s waiting for the server reply`));
      }, SMTP_STAGE_TIMEOUT_MS);
      waiters.push(w);
    });
  };

  async function cmd(line, okCodes, stageName) {
    stage = stageName;
    if (line !== null) socket.write(line + '\r\n');
    const reply = await nextReply();
    const code = reply.slice(0, 3);
    if (!okCodes.includes(code)) {
      throw new SmtpStageError(stageName, `server replied "${reply.split('\n').pop()}" (expected ${okCodes.join(' or ')})`);
    }
    return reply;
  }

  try {
    /* --- connect (IPv4 forced) --- */
    stage = 'connect';
    socket = await new Promise((resolve, reject) => {
      const timer = setTimeout(
        () => reject(new SmtpStageError('connect', `timed out after ${SMTP_STAGE_TIMEOUT_MS / 1000}s connecting to ${host}:${port}`)),
        SMTP_STAGE_TIMEOUT_MS);
      const onConnect = () => { clearTimeout(timer); resolve(s); };
      const s = starttls
        ? net.connect({ host, port, family: 4 }, onConnect)
        : tls.connect({ host, port, servername: host, family: 4 }, onConnect);
      socket = s;
      s.once('error', (e) => { clearTimeout(timer); reject(new SmtpStageError('connect', e.message)); });
    });
    bind(socket);

    await cmd(null, ['220'], 'greeting');
    await cmd(`EHLO ${smtpEhloName()}`, ['250'], 'ehlo');

    if (starttls) {
      await cmd('STARTTLS', ['220'], 'starttls');
      stage = 'starttls';
      const plain = socket;
      unbind(plain);
      plain.removeAllListeners('error'); // also drops the stale connect-stage handler
      socket = await new Promise((resolve, reject) => {
        const timer = setTimeout(
          () => reject(new SmtpStageError('starttls', `timed out after ${SMTP_STAGE_TIMEOUT_MS / 1000}s during the TLS upgrade`)),
          SMTP_STAGE_TIMEOUT_MS);
        const secure = tls.connect({ socket: plain, servername: host }, () => { clearTimeout(timer); resolve(secure); });
        secure.once('error', (e) => { clearTimeout(timer); reject(new SmtpStageError('starttls', e.message)); });
      });
      buf = '';
      current = '';
      bind(socket);
      await cmd(`EHLO ${smtpEhloName()}`, ['250'], 'ehlo');
    }

    await cmd('AUTH LOGIN', ['334'], 'auth');
    await cmd(Buffer.from(user, 'utf8').toString('base64'), ['334'], 'auth');
    await cmd(Buffer.from(pass, 'utf8').toString('base64'), ['235'], 'auth');
    await cmd(`MAIL FROM:<${from}>`, ['250'], 'mail');
    await cmd(`RCPT TO:<${to}>`, ['250', '251'], 'rcpt');
    await cmd('DATA', ['354'], 'data');
    const body = String(text || '').replace(/\r\n/g, '\n').split('\n')
      .map(l => (l.startsWith('.') ? '.' + l : l)).join('\r\n'); // dot-stuffing
    const message = [
      `From: MatchWork <${from}>`,
      `To: ${to}`,
      `Subject: ${String(subject).replace(/[\r\n]+/g, ' ')}`,
      `Date: ${new Date().toUTCString()}`,
      `Message-ID: <${crypto.randomBytes(12).toString('hex')}@${smtpEhloName()}>`,
      'MIME-Version: 1.0',
      'Content-Type: text/plain; charset=utf-8',
      '',
      body
    ].join('\r\n');
    await cmd(message + '\r\n.', ['250'], 'body');
    /* The mail is accepted (250 to the DATA body). QUIT is a courtesy —
     * succeed even if the server hangs up without answering it. */
    try { socket.write('QUIT\r\n'); } catch (e) { /* already gone */ }
    return { sent: true, mode: 'smtp', detail: starttls ? `port ${port} starttls` : `port ${port} implicit-tls` };
  } catch (e) {
    const err = e instanceof SmtpStageError ? e : new SmtpStageError(stage, e.message);
    return { sent: false, mode: 'smtp', stage: err.stage, message: err.message, error: `${err.stage}: ${err.message}` };
  } finally {
    try { if (socket) socket.destroy(); } catch (e) { /* already closed */ }
  }
}

/** Orchestrates the attempts: configured port, then the 587 STARTTLS retry. */
async function smtpSend({ to, subject, text }) {
  const host = String(process.env.SMTP_HOST);
  const configuredPort = Number(process.env.SMTP_PORT) || 465;
  const base = {
    host,
    user: String(process.env.SMTP_USER),
    pass: String(process.env.SMTP_PASS),
    from: mailFrom(),
    to, subject, text
  };
  const attempts = configuredPort === 587
    ? [{ port: 587, starttls: true }]
    : [{ port: configuredPort, starttls: false }, { port: 587, starttls: true }];
  let last = null;
  for (const a of attempts) {
    const r = await smtpAttempt({ ...base, ...a });
    if (r.sent) return r;
    last = r;
    console.warn(`[mail] SMTP failed at stage=${r.stage} (port ${a.port}${a.starttls ? ' starttls' : ''}): ${r.message}`);
    if (r.stage !== 'connect' && r.stage !== 'greeting') break;
  }
  return last;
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
    if (zohoApiConfigured()) return await zohoApiSend({ to: String(to), subject: String(subject), text: String(text || '') });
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
  mpesa, mpesaConfigured, mpesaSettingsSummary, setStoredMpesa, normalizePhone, getAccessToken, stkPush,
  verifyIdentity, faceProviderName,
  sendMail, mailerConfigured, smtpConfigured, zohoApiConfigured, mailFrom,
  setStoredZohoRefreshToken, setStoredZohoClient, zohoClientId, zohoClientSecret, exchangeZohoCode,
  payments, faceMatch, email, mediaStorage
};
