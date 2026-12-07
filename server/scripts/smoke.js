'use strict';
/**
 * Smoke test: boots the server on a test port with a throwaway data file and
 * walks the whole core journey over HTTP, printing PASS/FAIL per step:
 *
 *   register → login → admin login → create job → complete a seeker
 *   (profile + verification + interview parts 1 & 2) → match >= 50 → apply
 *   → admin stages outcome → seeker does NOT see the staged outcome
 *   → admin approves → seeker sees it → invite create → employer intake
 *   → admin approve → fee confirm → release → payment auto-recorded once
 *   (confirming the fee a second time records nothing new).
 */
const { spawn } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

const PORT = 4177;
const BASE = `http://127.0.0.1:${PORT}`;
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mw-smoke-'));
const DATA_FILE = path.join(tmpDir, 'db.json');
const ADMIN_PASSWORD = 'smoke-admin-pass';

let passed = 0, failed = 0;
function check(name, cond, extra) {
  if (cond) { passed++; console.log(`PASS  ${name}`); }
  else { failed++; console.log(`FAIL  ${name}${extra ? ' — ' + extra : ''}`); }
}

async function call(method, url, body, token, base) {
  // Cookie-only auth: `token` here is the mw_session cookie value captured
  // from a login response's Set-Cookie header (never from a response body).
  const res = await fetch((base || BASE) + url, {
    method,
    headers: { 'Content-Type': 'application/json', ...(token ? { Cookie: `mw_session=${token}` } : {}) },
    body: body ? JSON.stringify(body) : undefined
  });
  let json = null;
  try { json = await res.json(); } catch (e) { /* no body */ }
  let cookie = null;
  try {
    for (const sc of (res.headers.getSetCookie ? res.headers.getSetCookie() : [])) {
      const m = /mw_session=([^;]*)/.exec(sc);
      if (m) cookie = decodeURIComponent(m[1]);
    }
  } catch (e) { /* ignore */ }
  return { status: res.status, json, cookie, headers: res.headers };
}

async function waitForHealth(tries = 50, base) {
  for (let i = 0; i < tries; i++) {
    try { const r = await fetch((base || BASE) + '/api/health'); if (r.ok) return true; } catch (e) { /* not up yet */ }
    await new Promise(r => setTimeout(r, 200));
  }
  return false;
}

async function main() {
  const child = spawn(process.execPath, [path.join(__dirname, '..', 'server.js')], {
    // Integrations forced OFF for the main phase regardless of the outer
    // environment: no M-Pesa credentials, no face provider.
    env: { ...process.env, PORT: String(PORT), DATA_FILE, ADMIN_PASSWORD, MPESA_CONSUMER_KEY: '', MPESA_CONSUMER_SECRET: '', MPESA_PASSKEY: '', FACE_VERIFY_PROVIDER: '', MAIL_CAPTURE_FILE: '', SMTP_HOST: '', SMTP_USER: '', SMTP_PASS: '' },
    stdio: ['ignore', 'pipe', 'pipe']
  });
  let serverLog = '';
  child.stdout.on('data', d => { serverLog += d; });
  child.stderr.on('data', d => { serverLog += d; });

  try {
    check('server boots and answers /api/health', await waitForHealth(), serverLog.trim().split('\n').pop());
    const health = await call('GET', '/api/health');
    check('security headers are set (nosniff)', health.headers.get('x-content-type-options') === 'nosniff');

    /* --- Seeker register (must NOT log in) --- */
    const seekerCreds = { name: 'Smoke Seeker', email: 'smoke.seeker@example.com', password: 'smoke-pass-123' };
    let r = await call('POST', '/api/seeker/register', seekerCreds);
    check('register returns 201 and no session token', r.status === 201 && !r.json.token, JSON.stringify(r.json));
    check('registered seeker is flagged needs_verification', r.json.seeker && r.json.seeker.needs_verification === true);

    /* --- Seeker login (allowed before verification) --- */
    r = await call('POST', '/api/seeker/login', { email: seekerCreds.email, password: seekerCreds.password });
    check('login before verification succeeds with needs_verification flag', r.status === 200 && r.json.seeker.needs_verification === true);
    check('login sets an HttpOnly cookie and returns NO token in the body', !!r.cookie && !r.json.token, JSON.stringify(r.json));
    const seekerToken = r.cookie;
    const seekerId = r.json.seeker.id;

    /* --- Admin login (env password) --- */
    r = await call('POST', '/api/admin/login', { password: ADMIN_PASSWORD });
    check('admin login with ADMIN_PASSWORD works', r.status === 200 && r.json.role === 'owner' && !r.json.token);
    const adminToken = r.cookie;

    /* --- Admin creates a job --- */
    r = await call('POST', '/api/admin/jobs', {
      title: 'Retail Store Manager', employer: 'Smoke Retail Group', location: 'Nairobi',
      field: 'Retail', category: 'Retail', workMode: 'onsite',
      skills: ['retail management', 'customer service', 'stock control'],
      roles: ['store manager', 'retail manager'], keywords: ['retail', 'store']
    }, adminToken);
    check('admin creates job', r.status === 201 && !!r.json.job.id, JSON.stringify(r.json));
    const jobId = r.json.job.id;

    /* --- Complete the seeker: profile --- */
    r = await call('PUT', '/api/seeker/profile', {
      location: 'Nairobi', field: 'Retail', category: 'Retail',
      skills: ['retail management', 'customer service', 'stock control', 'team leadership'],
      experience: '8 years in retail management', desiredRoles: ['store manager', 'retail manager'],
      workModes: ['onsite', 'hybrid'], internPayPref: 'any', cvFileName: 'smoke-cv.pdf'
    }, seekerToken);
    check('profile saved, profileDone true', r.status === 200 && r.json.seeker.steps.profileDone === true, JSON.stringify(r.json && r.json.seeker && r.json.seeker.steps));

    /* --- Verification: back-required rule, then a valid submission --- */
    r = await call('POST', '/api/seeker/verification', { docType: 'national-id', selfieRef: 'cap_selfie_1', idFrontRef: 'cap_front_1' }, seekerToken);
    check('national ID without back capture is rejected (400)', r.status === 400, `status ${r.status}`);
    r = await call('POST', '/api/seeker/verification', { docType: 'national-id', selfieRef: 'cap_selfie_1', idFrontRef: 'cap_front_1', idBackRef: 'cap_back_1' }, seekerToken);
    check('verification submission marks seeker verified', r.status === 200 && r.json.verification.status === 'verified', JSON.stringify(r.json));

    /* --- Interview parts 1 + 2 --- */
    r = await call('POST', '/api/seeker/interview/part1', {
      thread: [{ from: 'interviewer', text: 'Tell me about your experience.' }, { from: 'seeker', text: 'Eight years running retail stores.' }],
      score: 82, summary: 'Experienced retail manager.', keywords: ['retail', 'store']
    }, seekerToken);
    check('interview Part 1 stored (done)', r.status === 200 && r.json.seeker.interview.part1.done === true);
    r = await call('POST', '/api/seeker/interview/part2', {
      answers: [{ question: 'Tell me about yourself.', mode: 'video', durationSec: 62, transcript: 'I manage retail teams.' }]
    }, seekerToken);
    check('interview Part 2 stored (done)', r.status === 200 && r.json.seeker.interview.part2.done === true);

    /* --- Matching --- */
    r = await call('GET', '/api/seeker/matches', null, seekerToken);
    const match = (r.json.matches || []).find(m => m.id === jobId);
    check('completed seeker is matched to the job with score >= 50', !!match && match.score >= 50, JSON.stringify(r.json.matches));

    /* --- Apply --- */
    r = await call('POST', '/api/seeker/applications', { jobId }, seekerToken);
    check('seeker applies to matched job', r.status === 201 && !!r.json.application.id, JSON.stringify(r.json));
    const appId = r.json.application.id;

    /* --- Outcome two-step: stage → seeker must NOT see it → approve → sees it --- */
    r = await call('POST', `/api/admin/applications/${appId}/stage-outcome`, { outcome: 'Selected / Passed' }, adminToken);
    check('admin stages outcome', r.status === 200 && r.json.stagedOutcome && r.json.stagedOutcome.outcome === 'Selected / Passed', JSON.stringify(r.json));
    r = await call('GET', '/api/seeker/applications', null, seekerToken);
    const seekerView = (r.json.applications || []).find(a => a.id === appId);
    check('seeker does NOT see the staged outcome', !!seekerView && seekerView.outcome !== 'Selected / Passed' && !('stagedOutcome' in seekerView), JSON.stringify(seekerView));
    r = await call('POST', `/api/admin/applications/${appId}/approve-outcome`, {}, adminToken);
    check('admin approves outcome', r.status === 200 && r.json.outcome === 'Selected / Passed', JSON.stringify(r.json));
    r = await call('GET', '/api/seeker/applications', null, seekerToken);
    const seekerView2 = (r.json.applications || []).find(a => a.id === appId);
    check('seeker now sees the approved outcome', !!seekerView2 && seekerView2.outcome === 'Selected / Passed', JSON.stringify(seekerView2));

    /* --- File uploads: store → owner fetch 200, other seeker 403, no-auth 401 --- */
    r = await call('POST', '/api/seeker/register', { name: 'Other Seeker', email: 'other.seeker@example.com', password: 'otherpass123' });
    check('second seeker registers', r.status === 201, JSON.stringify(r.json));
    r = await call('POST', '/api/seeker/login', { email: 'other.seeker@example.com', password: 'otherpass123' });
    const otherToken = r.cookie;
    check('second seeker logs in', r.status === 200 && !!otherToken, JSON.stringify(r.json));
    const pdfB64 = Buffer.from('%PDF-1.4 smoke test certificate').toString('base64');
    r = await call('POST', '/api/seeker/uploads', { kind: 'document', fileName: 'smoke-cert.pdf', contentBase64: pdfB64 }, otherToken);
    check('seeker uploads a document (201 + id)', r.status === 201 && !!r.json.id, JSON.stringify(r.json));
    const uploadId = r.json.id;
    r = await call('POST', '/api/seeker/uploads', { kind: 'document', fileName: 'evil.exe', contentBase64: pdfB64 }, otherToken);
    check('upload with a disallowed extension is rejected', r.status === 400, JSON.stringify(r.json));
    r = await call('POST', '/api/seeker/uploads', { kind: 'document', fileName: 'smoke-cert.pdf', contentBase64: pdfB64 });
    check('upload without a session is 401', r.status === 401, JSON.stringify(r.json));
    async function rawGet(url, token) {
      const res = await fetch(BASE + url, { headers: token ? { Cookie: `mw_session=${token}` } : {} });
      return { status: res.status, text: await res.text() };
    }
    let fr = await rawGet(`/api/files/${uploadId}`, otherToken);
    check('owner can fetch their uploaded file (200)', fr.status === 200 && fr.text.includes('smoke test certificate'), `status=${fr.status}`);
    fr = await rawGet(`/api/files/${uploadId}`, seekerToken);
    check('another seeker fetching the file is 403', fr.status === 403, `status=${fr.status}`);
    fr = await rawGet(`/api/files/${uploadId}`);
    check('fetching the file with no session is 401', fr.status === 401, `status=${fr.status}`);
    fr = await rawGet(`/api/files/${uploadId}`, adminToken);
    check('admin can fetch the uploaded file (200)', fr.status === 200, `status=${fr.status}`);

    /* --- Admin-assisted password reset: old login fails, new login works, old session dies --- */
    const otherId = (await call('GET', '/api/admin/seekers', null, adminToken)).json.seekers.find(s => s.email === 'other.seeker@example.com').id;
    r = await call('POST', `/api/admin/seekers/${otherId}/reset-password`, { password: 'short' }, adminToken);
    check('reset-password rejects a short password', r.status === 400, JSON.stringify(r.json));
    r = await call('POST', `/api/admin/seekers/${otherId}/reset-password`, { password: 'brand-new-pass-1' }, adminToken);
    check('admin resets the seeker password', r.status === 200 && r.json.ok === true, JSON.stringify(r.json));
    r = await call('GET', '/api/seeker/me', null, otherToken);
    check("reset invalidates the seeker's old session", r.status === 401, JSON.stringify(r.json));
    r = await call('POST', '/api/seeker/login', { email: 'other.seeker@example.com', password: 'otherpass123' });
    check('old password no longer logs in', r.status === 401, JSON.stringify(r.json));
    r = await call('POST', '/api/seeker/login', { email: 'other.seeker@example.com', password: 'brand-new-pass-1' });
    check('new password logs in', r.status === 200 && !!r.cookie, JSON.stringify(r.json));

    /* --- Employer invite: create → intake → approve --- */
    r = await call('POST', '/api/admin/invites', { employerName: 'Smoke Hotels', contactEmail: 'hr@smoke-hotels.example' }, adminToken);
    check('admin creates invite (token returned once)', r.status === 201 && !!r.json.token, JSON.stringify(r.json && { status: r.status }));
    const inviteId = r.json.invite.id;
    const inviteToken = r.json.token;
    r = await call('POST', `/api/employer/${inviteToken}/intake`, {
      company: 'Smoke Hotels', contactPerson: 'Smoke HR', contactEmail: 'hr@smoke-hotels.example',
      title: 'Retail Store Manager', location: 'Nairobi', field: 'Retail', category: 'Retail',
      workMode: 'onsite', skills: ['retail management', 'customer service', 'stock control'],
      roles: ['store manager'], keywords: ['retail']
    });
    check('employer submits intake through the link', r.status === 201, JSON.stringify(r.json));
    r = await call('POST', `/api/admin/invites/${inviteId}/approve`, {}, adminToken);
    check('admin approves the invite', r.status === 200 && r.json.invite.status === 'approved', JSON.stringify(r.json));
    r = await call('GET', `/api/employer/${inviteToken}`);
    const cand = (r.json.candidates || []).find(c => c.seekerId === seekerId);
    check('employer sees match count with the seeker as an unreleased candidate', r.status === 200 && r.json.matchCount >= 1 && !!cand && cand.released === false && !cand.profile, JSON.stringify(r.json));
    check('employer payload reports mpesaEnabled false while Daraja is unconfigured', r.json.mpesaEnabled === false, JSON.stringify(r.json.mpesaEnabled));

    /* --- M-Pesa pay-fee fails safe while unconfigured; callback hygiene --- */
    r = await call('POST', `/api/employer/${inviteToken}/pay-fee`, { seekerId, phone: '0712345678' });
    check('pay-fee returns 501 when M-Pesa is not configured (manual confirmation stays in charge)', r.status === 501 && /confirm your payment manually/.test((r.json && r.json.error) || ''), `status ${r.status} ${JSON.stringify(r.json)}`);
    r = await call('POST', '/api/payments/mpesa/callback', {});
    check('M-Pesa callback rejects a malformed payload (400)', r.status === 400, `status ${r.status}`);
    r = await call('POST', '/api/payments/mpesa/callback', { Body: { stkCallback: { MerchantRequestID: 'm-1', CheckoutRequestID: 'ws_CO_unknown_smoke', ResultCode: 0, ResultDesc: 'Success' } } });
    check('M-Pesa callback acknowledges an unknown checkout with 200 (idempotent)', r.status === 200 && r.json.ResultCode === 0, `status ${r.status} ${JSON.stringify(r.json)}`);

    /* --- Release is refused before the fee; fee confirm → release --- */
    r = await call('POST', `/api/admin/invites/${inviteId}/release`, { seekerId }, adminToken);
    check('release before fee confirmation is refused (409)', r.status === 409, `status ${r.status}`);
    r = await call('POST', `/api/admin/invites/${inviteId}/confirm-fee`, { seekerId }, adminToken);
    check('fee confirmation succeeds and records a KES 2,500 payment', r.status === 200 && r.json.payment && r.json.payment.amountKes === 2500 && r.json.payment.status === 'Confirmed', JSON.stringify(r.json));
    r = await call('POST', `/api/admin/invites/${inviteId}/release`, { seekerId }, adminToken);
    check('release succeeds after fee confirmation', r.status === 200 && r.json.release.released === true, JSON.stringify(r.json));
    r = await call('GET', `/api/employer/${inviteToken}`);
    const cand2 = (r.json.candidates || []).find(c => c.seekerId === seekerId);
    check('released candidate shows profile summary but NO contact email', !!cand2 && cand2.released === true && !!cand2.profile && !cand2.contact && cand2.profile.name === 'Smoke Seeker', JSON.stringify(cand2));

    /* --- Released employer can view the seeker's uploaded CV via the invite token --- */
    r = await call('POST', '/api/seeker/uploads', { kind: 'cv', fileName: 'smoke-cv.pdf', contentBase64: pdfB64 }, seekerToken);
    check('main seeker uploads their CV file', r.status === 201 && !!r.json.id, JSON.stringify(r.json));
    const cvUploadId = r.json.id;
    r = await call('PUT', '/api/seeker/profile', { cvFileName: 'smoke-cv.pdf', cvStorageId: cvUploadId }, seekerToken);
    check('CV storage id links onto the profile', r.status === 200 && r.json.seeker.profile.cvStorageId === cvUploadId, JSON.stringify(r.json && r.json.seeker && r.json.seeker.profile));
    async function rawGetQ(url) {
      const res = await fetch(BASE + url);
      return { status: res.status, text: await res.text() };
    }
    let ef = await rawGetQ(`/api/files/${cvUploadId}?token=${inviteToken}`);
    check('released employer fetches the CV with the invite token (200)', ef.status === 200 && ef.text.includes('smoke test certificate'), `status=${ef.status}`);
    ef = await rawGetQ(`/api/files/${cvUploadId}?token=bogus-token`);
    check('a bogus invite token cannot fetch the file (403)', ef.status === 403, `status=${ef.status}`);
    r = await call('GET', `/api/employer/${inviteToken}`);
    const cand3 = (r.json.candidates || []).find(c => c.seekerId === seekerId);
    check('released candidate payload exposes the CV storage id', !!cand3 && !!cand3.profile && cand3.profile.cvStorageId === cvUploadId, JSON.stringify(cand3 && cand3.profile));

    /* --- Payment auto-recorded exactly once --- */
    r = await call('POST', `/api/admin/invites/${inviteId}/confirm-fee`, { seekerId }, adminToken);
    check('second fee confirmation is a no-op (alreadyRecorded)', r.status === 200 && r.json.alreadyRecorded === true, JSON.stringify(r.json));
    r = await call('GET', '/api/admin/payments', null, adminToken);
    const feeRows = (r.json.payments || []).filter(p => p.type === 'Interview fee' && p.seekerId === seekerId);
    check('payments ledger holds exactly one interview-fee row for this release', feeRows.length === 1, `found ${feeRows.length}`);

    /* --- Anti-bypass: contact details in chat are blocked --- */
    r = await call('POST', `/api/employer/${inviteToken}/chat`, { seekerId, text: 'Reach me on WhatsApp at 0722 123 456 please' });
    check('chat message with contact details is blocked with a strike', r.status === 422 && r.json.strikes === 1, JSON.stringify(r.json));

    /* --- Fallback verification is NOT auto-verified (pending review) --- */
    const fbCreds = { name: 'Fallback Seeker', email: 'fallback.seeker@example.com', password: 'fallback-pass-1' };
    await call('POST', '/api/seeker/register', fbCreds);
    r = await call('POST', '/api/seeker/login', { email: fbCreds.email, password: fbCreds.password });
    const fbToken = r.cookie;
    r = await call('POST', '/api/seeker/verification', { docType: 'passport', selfieRef: 'fallback', idFrontRef: 'cap_front_9' }, fbToken);
    check('fallback selfie submission is pending_review, NOT verified', r.status === 200 && r.json.verification.status === 'pending_review', JSON.stringify(r.json));
    r = await call('GET', '/api/seeker/me', null, fbToken);
    check('fallback seeker steps.verified stays false', r.json.seeker.steps.verified === false && r.json.seeker.needs_verification === true);

    /* --- Interview Part 1: client-posted score/keywords are ignored --- */
    r = await call('POST', '/api/seeker/interview/part1', {
      thread: [{ from: 'interviewer', text: 'Tell me about your experience.' }, { from: 'seeker', text: 'I worked in a shop.' }],
      score: 98, summary: 'gamed', keywords: ['retail', 'store', 'management']
    }, fbToken);
    const p1 = r.json.seeker.interview.part1;
    check('server recomputes Part 1 score (posted 98 is ignored)', r.status === 200 && p1.done === true && p1.score !== 98 && typeof p1.score === 'number', JSON.stringify(p1));
    check('server summary replaces the posted summary', p1.summary !== 'gamed' && /Server-scored/.test(p1.summary), p1.summary);

    /* --- Face verification: mock provider drives verified vs pending_review ---
     * A second server instance with FACE_VERIFY_PROVIDER=mock and its own
     * throwaway data file. mock-pass → verified; mock-fail → pending_review
     * with the provider reason stored; fallback stays pending_review even
     * under a provider (the fallback rule wins). */
    const MOCK_PORT = PORT + 1;
    const MOCK_BASE = `http://127.0.0.1:${MOCK_PORT}`;
    const mockDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mw-smoke-mock-'));
    const mockChild = spawn(process.execPath, [path.join(__dirname, '..', 'server.js')], {
      env: { ...process.env, PORT: String(MOCK_PORT), DATA_FILE: path.join(mockDir, 'db.json'), ADMIN_PASSWORD, FACE_VERIFY_PROVIDER: 'mock' },
      stdio: ['ignore', 'pipe', 'pipe']
    });
    try {
      check('mock-provider server boots', await waitForHealth(50, MOCK_BASE));
      async function mockSeeker(email, selfieRef) {
        await call('POST', '/api/seeker/register', { name: 'Mock Seeker', email, password: 'mock-pass-123' }, null, MOCK_BASE);
        const login = await call('POST', '/api/seeker/login', { email, password: 'mock-pass-123' }, null, MOCK_BASE);
        return call('POST', '/api/seeker/verification', { docType: 'passport', selfieRef, idFrontRef: 'cap_front_mock' }, login.cookie, MOCK_BASE);
      }
      r = await mockSeeker('mock.pass@example.com', 'mock-pass-selfie');
      check('mock provider PASS verifies the seeker (provider recorded)', r.status === 200 && r.json.verification.status === 'verified' && r.json.verification.provider === 'mock', JSON.stringify(r.json));
      r = await mockSeeker('mock.fail@example.com', 'mock-fail-selfie');
      check('mock provider FAIL routes to pending_review with its reason stored', r.status === 200 && r.json.verification.status === 'pending_review' && r.json.verification.provider === 'mock' && r.json.verification.providerReason === 'Mock provider: face did not match', JSON.stringify(r.json));
      r = await mockSeeker('mock.fallback@example.com', 'fallback');
      check('fallback capture stays pending_review under a provider (provider ignored)', r.status === 200 && r.json.verification.status === 'pending_review' && !r.json.verification.provider, JSON.stringify(r.json));
    } finally {
      mockChild.kill('SIGTERM');
      fs.rmSync(mockDir, { recursive: true, force: true });
    }

    /* --- Self-service password reset (email in MAIL_CAPTURE_FILE mode) ---
     * A third server instance with MAIL_CAPTURE_FILE set, so sendMail
     * appends the reset email to a file the test can read. Unknown email
     * and known email must get the IDENTICAL generic 200 (no account
     * enumeration); the captured link's token resets the password exactly
     * once: short password → 400, valid → 200, old login fails, new login
     * works, token reuse → 400. */
    const MAIL_PORT = PORT + 2;
    const MAIL_BASE = `http://127.0.0.1:${MAIL_PORT}`;
    const mailDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mw-smoke-mail-'));
    const captureFile = path.join(mailDir, 'mail.log');
    const mailChild = spawn(process.execPath, [path.join(__dirname, '..', 'server.js')], {
      env: { ...process.env, PORT: String(MAIL_PORT), DATA_FILE: path.join(mailDir, 'db.json'), ADMIN_PASSWORD, MAIL_CAPTURE_FILE: captureFile, MPESA_CONSUMER_KEY: '', MPESA_CONSUMER_SECRET: '', MPESA_PASSKEY: '', FACE_VERIFY_PROVIDER: '' },
      stdio: ['ignore', 'pipe', 'pipe']
    });
    try {
      check('mail-capture server boots', await waitForHealth(50, MAIL_BASE));
      const GENERIC = 'If an account exists for that email, a reset link is on its way. The link works for 1 hour.';
      const resetCreds = { name: 'Reset Seeker', email: 'reset.seeker@example.com', password: 'reset-old-pass-1' };
      r = await call('POST', '/api/seeker/register', resetCreds, null, MAIL_BASE);
      check('reset-flow seeker registers on the mail server', r.status === 201, JSON.stringify(r.json));
      r = await call('POST', '/api/auth/forgot-password', { email: 'nobody.here@example.com' }, null, MAIL_BASE);
      check('forgot-password for an UNKNOWN email returns the generic 200 (no enumeration)', r.status === 200 && r.json.message === GENERIC, JSON.stringify(r.json));
      r = await call('POST', '/api/auth/forgot-password', { email: resetCreds.email }, null, MAIL_BASE);
      check('forgot-password for a REGISTERED seeker returns the same generic 200', r.status === 200 && r.json.message === GENERIC, JSON.stringify(r.json));
      let captured = '';
      try { captured = fs.readFileSync(captureFile, 'utf8'); } catch (e) { /* no mail captured */ }
      const capMail = captured.split('\n').filter(Boolean)
        .map(l => { try { return JSON.parse(l); } catch (e) { return null; } })
        .find(m => m && m.to === resetCreds.email);
      check('the reset email was captured for the seeker (capture mode)', !!capMail, captured.slice(0, 200));
      check('no email was captured for the unknown address', !captured.includes('nobody.here@example.com'), captured.slice(0, 200));
      const tokenMatch = capMail && capMail.text.match(/#reset=([0-9a-f]{64})/);
      check('the captured email carries a https://matchwork.co.ke/#reset= link', !!tokenMatch && capMail.text.includes('https://matchwork.co.ke/#reset='), capMail ? capMail.text.slice(0, 200) : 'no mail');
      const resetToken = tokenMatch ? tokenMatch[1] : 'missing-token';
      r = await call('POST', '/api/auth/reset-password', { token: resetToken, password: 'short' }, null, MAIL_BASE);
      check('reset-password rejects a short password (400)', r.status === 400, JSON.stringify(r.json));
      r = await call('POST', '/api/auth/reset-password', { token: resetToken, password: 'reset-new-pass-1' }, null, MAIL_BASE);
      check('reset-password with the emailed token succeeds', r.status === 200 && r.json.ok === true, JSON.stringify(r.json));
      r = await call('POST', '/api/seeker/login', { email: resetCreds.email, password: resetCreds.password }, null, MAIL_BASE);
      check('old password fails after the self-service reset', r.status === 401, JSON.stringify(r.json));
      r = await call('POST', '/api/seeker/login', { email: resetCreds.email, password: 'reset-new-pass-1' }, null, MAIL_BASE);
      check('new password logs in after the self-service reset', r.status === 200 && !!r.cookie, JSON.stringify(r.json));
      r = await call('POST', '/api/auth/reset-password', { token: resetToken, password: 'reset-third-pass-1' }, null, MAIL_BASE);
      check('reusing the spent reset token is rejected (400)', r.status === 400, JSON.stringify(r.json));
    } finally {
      mailChild.kill('SIGTERM');
      fs.rmSync(mailDir, { recursive: true, force: true });
    }

    /* --- Self-service password reset over REAL SMTP (local TLS stub) ---
     * A fourth server instance pointed at a throwaway implicit-TLS SMTP
     * stub running in THIS process (self-signed cert minted with the
     * openssl CLI; the app server is spawned with
     * NODE_TLS_REJECT_UNAUTHORIZED=0 because that cert is self-signed).
     * Proves the hand-rolled SMTP client end to end — greeting, EHLO,
     * AUTH LOGIN, MAIL/RCPT, DATA — the stub must receive the reset
     * email with its #reset= link, and the emailed token must complete
     * a reset. Skipped (not failed) if openssl is unavailable. */
    let smtpStub = null;
    const smtpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mw-smoke-smtp-'));
    try {
      const { execFileSync } = require('child_process');
      const tlsLib = require('tls');
      const keyFile = path.join(smtpDir, 'key.pem');
      const certFile = path.join(smtpDir, 'cert.pem');
      let certOk = true;
      try {
        execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-keyout', keyFile, '-out', certFile,
          '-days', '1', '-nodes', '-subj', '/CN=127.0.0.1', '-addext', 'subjectAltName=IP:127.0.0.1'], { stdio: 'ignore' });
      } catch (e) { certOk = false; }
      if (!certOk) {
        console.log('SKIP  SMTP stub tests (openssl CLI unavailable)');
      } else {
        const received = [];
        smtpStub = tlsLib.createServer({ key: fs.readFileSync(keyFile), cert: fs.readFileSync(certFile) }, (sock) => {
          sock.setEncoding('utf8');
          sock.write('220 stub.example ESMTP ready\r\n');
          let buf = '';
          let state = 'cmd'; // cmd | authUser | authPass | data
          let dataBuf = '';
          sock.on('data', (chunk) => {
            buf += chunk;
            let idx;
            while ((idx = buf.indexOf('\r\n')) >= 0) {
              const line = buf.slice(0, idx);
              buf = buf.slice(idx + 2);
              if (state === 'data') {
                if (line === '.') { received.push(dataBuf); dataBuf = ''; state = 'cmd'; sock.write('250 2.0.0 OK queued\r\n'); }
                else dataBuf += line + '\n';
                continue;
              }
              const up = line.toUpperCase();
              if (up.startsWith('EHLO') || up.startsWith('HELO')) sock.write('250 stub.example greets you\r\n');
              else if (up === 'AUTH LOGIN') { state = 'authUser'; sock.write('334 VXNlcm5hbWU6\r\n'); }
              else if (state === 'authUser') { state = 'authPass'; sock.write('334 UGFzc3dvcmQ6\r\n'); }
              else if (state === 'authPass') { state = 'cmd'; sock.write('235 2.7.0 Authentication successful\r\n'); }
              else if (up.startsWith('MAIL FROM')) sock.write('250 2.1.0 OK\r\n');
              else if (up.startsWith('RCPT TO')) sock.write('250 2.1.5 OK\r\n');
              else if (up === 'DATA') { state = 'data'; sock.write('354 End data with <CR><LF>.<CR><LF>\r\n'); }
              else if (up === 'QUIT') { sock.write('221 2.0.0 Bye\r\n'); sock.end(); }
              else sock.write('502 5.5.2 Command not recognised\r\n');
            }
          });
          sock.on('error', () => { /* client went away mid-test */ });
        });
        await new Promise(res => smtpStub.listen(0, '127.0.0.1', res));
        const stubPort = smtpStub.address().port;
        const SMTP_APP_PORT = PORT + 3;
        const SMTP_BASE = `http://127.0.0.1:${SMTP_APP_PORT}`;
        const smtpChild = spawn(process.execPath, [path.join(__dirname, '..', 'server.js')], {
          env: { ...process.env, PORT: String(SMTP_APP_PORT), DATA_FILE: path.join(smtpDir, 'db.json'), ADMIN_PASSWORD, MAIL_CAPTURE_FILE: '', SMTP_HOST: '127.0.0.1', SMTP_PORT: String(stubPort), SMTP_USER: 'admin@matchwork.co.ke', SMTP_PASS: 'stub-app-password', MAIL_FROM: 'no-reply@matchwork.co.ke', NODE_TLS_REJECT_UNAUTHORIZED: '0', MPESA_CONSUMER_KEY: '', MPESA_CONSUMER_SECRET: '', MPESA_PASSKEY: '', FACE_VERIFY_PROVIDER: '' },
          stdio: ['ignore', 'pipe', 'pipe']
        });
        let smtpLog = '';
        smtpChild.stdout.on('data', d => { smtpLog += d; });
        smtpChild.stderr.on('data', d => { smtpLog += d; });
        try {
          check('smtp-mode server boots', await waitForHealth(50, SMTP_BASE));
          const smtpCreds = { name: 'SMTP Seeker', email: 'smtp.seeker@example.com', password: 'smtp-old-pass-1' };
          r = await call('POST', '/api/seeker/register', smtpCreds, null, SMTP_BASE);
          check('smtp-flow seeker registers on the smtp server', r.status === 201, JSON.stringify(r.json));
          r = await call('POST', '/api/auth/forgot-password', { email: smtpCreds.email }, null, SMTP_BASE);
          check('forgot-password over SMTP returns the generic 200', r.status === 200 && r.json.message === 'If an account exists for that email, a reset link is on its way. The link works for 1 hour.', JSON.stringify(r.json));
          let mail = '';
          for (let i = 0; i < 25 && !mail; i++) {
            mail = received.find(m => m.includes('To: ' + smtpCreds.email)) || '';
            if (!mail) await new Promise(res2 => setTimeout(res2, 200));
          }
          check('the SMTP stub received the reset email (client completed the SMTP conversation)', !!mail, smtpLog.trim().split('\n').slice(-3).join(' | '));
          check('the emailed reset link is inside the SMTP message', !!mail && mail.includes('https://matchwork.co.ke/#reset='), mail.slice(0, 200));
          check('no SMTP failure was logged by the smtp server', !smtpLog.includes('[mail] SMTP failed'), smtpLog.trim().split('\n').slice(-3).join(' | '));
          const smtpTokenMatch = mail.match(/#reset=([0-9a-f]{64})/);
          const smtpToken = smtpTokenMatch ? smtpTokenMatch[1] : 'missing-token';
          r = await call('POST', '/api/auth/reset-password', { token: smtpToken, password: 'smtp-new-pass-1' }, null, SMTP_BASE);
          check('the SMTP-emailed token completes the reset', r.status === 200 && r.json.ok === true, JSON.stringify(r.json));
          r = await call('POST', '/api/seeker/login', { email: smtpCreds.email, password: 'smtp-new-pass-1' }, null, SMTP_BASE);
          check('new password logs in after the SMTP reset', r.status === 200 && !!r.cookie, JSON.stringify(r.json));
        } finally {
          smtpChild.kill('SIGTERM');
        }
      }
    } finally {
      if (smtpStub) smtpStub.close();
      fs.rmSync(smtpDir, { recursive: true, force: true });
    }
  } finally {
    child.kill('SIGTERM');
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }

  console.log(`\nSMOKE SUMMARY: ${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
}

main().catch(e => { console.error('SMOKE ERROR', e); process.exit(1); });
