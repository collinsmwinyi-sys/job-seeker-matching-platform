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
const MAIN_MAIL = path.join(tmpDir, 'main-mail.log');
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

function mailedEmployerToken(email, subject) {
  // The newest captured email to `email` with `subject`, its
  // #employer= token extracted — how a real employer gets their
  // current link (approval and match emails mint a fresh one).
  try {
    const lines = fs.readFileSync(MAIN_MAIL, 'utf8').trim().split('\n').filter(Boolean).map(l => JSON.parse(l));
    const mail = lines.filter(m => m.to === email && m.subject === subject).pop();
    const m = mail && /#employer=([0-9a-f]{64})/.exec(mail.text || '');
    return m ? m[1] : null;
  } catch (e) { return null; }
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
    // Mail is CAPTURED (not sent) in the main phase: employer approval
    // and match emails mint the employer's current link (Thomas,
    // 2026-12-11), and the employer flows below read their live token
    // from the captured email, exactly as a real employer would.
    env: { ...process.env, PORT: String(PORT), DATA_FILE, ADMIN_PASSWORD, MW_EMAIL_GATE: 'off', MPESA_CONSUMER_KEY: '', MPESA_CONSUMER_SECRET: '', MPESA_PASSKEY: '', FACE_VERIFY_PROVIDER: '', MAIL_CAPTURE_FILE: MAIN_MAIL, SMTP_HOST: '', SMTP_USER: '', SMTP_PASS: '', ZOHO_CLIENT_ID: '', ZOHO_CLIENT_SECRET: '', ZOHO_REFRESH_TOKEN: '', ZOHO_MAIL_ACCOUNT_ID: '', ZOHO_ACCOUNTS_URL: '', ZOHO_MAIL_API_BASE: '' },
    stdio: ['ignore', 'pipe', 'pipe']
  });
  let serverLog = '';
  child.stdout.on('data', d => { serverLog += d; });
  child.stderr.on('data', d => { serverLog += d; });

  try {
    check('server boots and answers /api/health', await waitForHealth(), serverLog.trim().split('\n').pop()); console.log('DEBUG SERVER LOG:\n' + serverLog);
    const health = await call('GET', '/api/health');
    check('security headers are set (nosniff)', health.headers.get('x-content-type-options') === 'nosniff');

    /* --- Seeker register (must NOT log in) --- */
    const seekerCreds = { name: 'Smoke Seeker', email: 'smoke.seeker@example.com', phone: '0712345678', password: 'smoke-pass-123' };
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
    check('verification submission (no provider) waits in pending_review — nobody is auto-verified', r.status === 200 && r.json.verification.status === 'pending_review', JSON.stringify(r.json));

    /* --- Admin gives the okay (Thomas, 2026-12-15) --- */
    r = await call('POST', `/api/admin/seekers/${seekerId}/decide-verification`, { decision: 'approve' }, adminToken);
    check('admin approve verifies the seeker (decidedBy recorded)', r.status === 200 && r.json.verification.status === 'verified' && !!r.json.verification.decidedAt, JSON.stringify(r.json));
    r = await call('POST', `/api/admin/seekers/${seekerId}/decide-verification`, { decision: 'approve' }, adminToken);
    check('deciding an already-decided verification conflicts (409)', r.status === 409, `status ${r.status}`);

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

    /* --- Contract jobs: fee bands (unit), persistence, preference filtering --- */
    {
      const money = require('../src/money');
      check('contractFee entry bands: 6,000 / 9,000 / 12,000',
        money.contractFee('entry', 3) === 6000 && money.contractFee('entry', 6) === 6000 &&
        money.contractFee('entry', 7) === 9000 && money.contractFee('entry', 12) === 9000 &&
        money.contractFee('entry', 18) === 12000);
      check('contractFee professional bands: 15,000 / 22,500 / 30,000',
        money.contractFee('professional', 6) === 15000 && money.contractFee('professional', 12) === 22500 &&
        money.contractFee('professional', 13) === 30000);
      check('contractFee specialist bands: 32,500 / 48,750 / 65,000',
        money.contractFee('specialist', 1) === 32500 && money.contractFee('specialist', 9) === 48750 &&
        money.contractFee('specialist', 24) === 65000);
      check('contract bands apply to special fees (social work 5,000 at 6mo; paid internship 2,500 at 6mo; volunteering 0)',
        money.contractSocialWorkFee(6) === 5000 && money.contractInternshipFee('paid', 6) === 2500 &&
        money.contractInternshipFee('unpaid', 12) === 1875 &&
        money.hireFeeFor({ pathway: 'volunteering', jobType: 'contract', contractMonths: 6 }) === 0);
      check('conversion is the permanent-minus-contract difference, floored at 0',
        money.conversionFee('professional', 6) === 15000 && money.conversionFee('entry', 12) === 3000 &&
        money.conversionFee('entry', 18) === 0 &&
        money.conversionFeeFor({ jobType: 'contract', contractMonths: 6 }, 'professional') === 15000 &&
        money.conversionFeeFor({ jobType: 'permanent' }, 'professional') === 0);
      check('extension step-up is the band difference only',
        money.extensionFee('entry', 6, 12) === 3000 && money.extensionFee('entry', 6, 5) === 0 &&
        money.extensionFee('entry', 4, 6) === 0 && money.extensionAmount(10000, 6, 18) === 5000);
      check('permanent hireFeeFor is unadjusted; contract hireFeeFor is banded',
        money.hireFeeFor({ jobType: 'permanent' }, 'entry') === 12000 &&
        money.hireFeeFor({ jobType: 'contract', contractMonths: 9 }, 'entry') === 9000 &&
        money.hireFeeFor({}, 'entry') === 12000);
    }
    r = await call('POST', '/api/admin/jobs', {
      title: 'Retail Store Manager (Contract)', employer: 'Smoke Retail Group', location: 'Nairobi',
      field: 'Retail', category: 'Retail', workMode: 'onsite',
      skills: ['retail management', 'customer service', 'stock control'],
      roles: ['store manager', 'retail manager'], keywords: ['retail', 'store'],
      jobType: 'contract', contractMonths: 6, contractRenewable: true
    }, adminToken);
    check('admin creates a contract job with its contract fields', r.status === 201 && r.json.job.jobType === 'contract' && r.json.job.contractMonths === 6 && r.json.job.contractRenewable === true, JSON.stringify(r.json));
    const contractJobId = r.json.job.id;
    r = await call('GET', '/api/admin/jobs', null, adminToken);
    const storedContract = (r.json.jobs || []).find(j => j.id === contractJobId);
    check('contract fields persist on the stored job', !!storedContract && storedContract.jobType === 'contract' && storedContract.contractMonths === 6 && storedContract.contractRenewable === true, JSON.stringify(storedContract));
    const storedPermanent = (r.json.jobs || []).find(j => j.id === jobId);
    check('the earlier job defaults to permanent with no contract fields', !!storedPermanent && storedPermanent.jobType === 'permanent' && storedPermanent.contractMonths === null && storedPermanent.contractRenewable === false, JSON.stringify(storedPermanent));
    r = await call('GET', '/api/seeker/matches', null, seekerToken);
    const cMatch = (r.json.matches || []).find(m => m.id === contractJobId);
    check('default preference (either) matches BOTH permanent and contract jobs', !!match && !!cMatch, JSON.stringify((r.json.matches || []).map(m => m.id)));
    check('contract match payload carries jobType / contractMonths / contractRenewable',
      !!cMatch && cMatch.jobType === 'contract' && cMatch.contractMonths === 6 && cMatch.contractRenewable === true, JSON.stringify(cMatch));
    r = await call('PUT', '/api/seeker/profile', { jobTypePref: 'permanent-only' }, seekerToken);
    check('seeker sets permanent-only preference', r.status === 200 && r.json.seeker.profile.jobTypePref === 'permanent-only', JSON.stringify(r.json && r.json.seeker && r.json.seeker.profile));
    r = await call('GET', '/api/seeker/matches', null, seekerToken);
    check('permanent-only seeker gets NO contract matches (permanent still matches)',
      (r.json.matches || []).some(m => m.id === jobId) && !(r.json.matches || []).some(m => m.id === contractJobId), JSON.stringify((r.json.matches || []).map(m => m.id)));
    r = await call('PUT', '/api/seeker/profile', { jobTypePref: 'contract-only' }, seekerToken);
    check('seeker sets contract-only preference', r.status === 200 && r.json.seeker.profile.jobTypePref === 'contract-only');
    r = await call('GET', '/api/seeker/matches', null, seekerToken);
    check('contract-only seeker gets NO permanent matches (contract still matches)',
      (r.json.matches || []).some(m => m.id === contractJobId) && !(r.json.matches || []).some(m => m.id === jobId), JSON.stringify((r.json.matches || []).map(m => m.id)));
    r = await call('PUT', '/api/seeker/profile', { jobTypePref: 'any' }, seekerToken);
    check('preference restored to either', r.status === 200 && r.json.seeker.profile.jobTypePref === 'any');
    /* Employer intake carries the contract fields; a contract without a length is refused. */
    r = await call('POST', '/api/admin/invites', { employerName: 'Smoke Contracts Ltd', contactEmail: 'hr@smoke-contracts.example' }, adminToken);
    const contractInviteToken = r.json.token;
    r = await call('POST', `/api/employer/${contractInviteToken}/intake`, {
      company: 'Smoke Contracts Ltd', contactPerson: 'Smoke HR', contactEmail: 'hr@smoke-contracts.example',
      title: 'Seasonal Store Assistant', location: 'Nairobi', field: 'Retail', category: 'Retail',
      workMode: 'onsite', skills: ['customer service'], roles: ['store assistant'], keywords: ['retail'],
      jobType: 'contract', contractMonths: 9, contractRenewable: false
    });
    check('employer intake accepts a contract role', r.status === 201, JSON.stringify(r.json));
    r = await call('GET', `/api/employer/${contractInviteToken}`);
    check('employer job payload shows the contract fields from intake',
      !!r.json.job && r.json.job.jobType === 'contract' && r.json.job.contractMonths === 9 && r.json.job.contractRenewable === false, JSON.stringify(r.json.job));
    r = await call('POST', '/api/admin/invites', { employerName: 'Smoke NoLength Ltd', contactEmail: 'hr@smoke-nolength.example' }, adminToken);
    const noLengthToken = r.json.token;
    r = await call('POST', `/api/employer/${noLengthToken}/intake`, {
      company: 'Smoke NoLength Ltd', title: 'Contract Role Without Length', jobType: 'contract'
    });
    check('contract intake without a length is rejected (400)', r.status === 400, `status ${r.status}`);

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
    r = await call('POST', '/api/seeker/register', { name: 'Other Seeker', email: 'other.seeker@example.com', phone: '0712345678', password: 'otherpass123' });
    check('second seeker registers', r.status === 201, JSON.stringify(r.json));
    r = await call('POST', '/api/seeker/login', { email: 'other.seeker@example.com', phone: '0712345678', password: 'otherpass123' });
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
    r = await call('POST', '/api/seeker/login', { email: 'other.seeker@example.com', phone: '0712345678', password: 'otherpass123' });
    check('old password no longer logs in', r.status === 401, JSON.stringify(r.json));
    r = await call('POST', '/api/seeker/login', { email: 'other.seeker@example.com', phone: '0712345678', password: 'brand-new-pass-1' });
    check('new password logs in', r.status === 200 && !!r.cookie, JSON.stringify(r.json));

    /* --- Employer invite: create → intake → approve --- */
    /* Founding Employers (2026-12-11): the first 30 invites on a fresh db
       are founding (interview fees waived), so this fee-flow section first
       fills the cohort — the employer below is then NON-founding and the
       full-fee behaviour under test here applies unchanged. */
    for (let i = 0; i < 28; i++) {
      await call('POST', '/api/admin/invites', { employerName: 'Smoke Filler ' + i, contactEmail: 'filler' + i + '@smoke-filler.example' }, adminToken);
    }
    r = await call('POST', '/api/admin/invites', { employerName: 'Smoke Hotels', contactEmail: 'hr@smoke-hotels.example' }, adminToken);
    check('admin creates invite (token returned once)', r.status === 201 && !!r.json.token, JSON.stringify(r.json && { status: r.status }));
    check('founding cohort is capped: the 31st invite is NOT founding', !!r.json.invite && r.json.invite.founding === false, JSON.stringify(r.json.invite && { founding: r.json.invite.founding }));
    const inviteId = r.json.invite.id;
    let inviteToken = r.json.token;
    r = await call('POST', `/api/employer/${inviteToken}/intake`, {
      company: 'Smoke Hotels', contactPerson: 'Smoke HR', contactEmail: 'hr@smoke-hotels.example',
      title: 'Retail Store Manager', location: 'Nairobi', field: 'Retail', category: 'Retail',
      workMode: 'onsite', skills: ['retail management', 'customer service', 'stock control'],
      roles: ['store manager'], keywords: ['retail']
    });
    check('employer submits intake through the link', r.status === 201, JSON.stringify(r.json));
    r = await call('POST', `/api/admin/invites/${inviteId}/approve`, {}, adminToken);
    check('admin approves the invite', r.status === 200 && r.json.invite.status === 'approved', JSON.stringify(r.json));
    // The approval email mints the employer's current link (Thomas,
    // 2026-12-11): the pre-approval link dies and the emailed one works.
    await new Promise(res => setTimeout(res, 300));
    const emailedToken = mailedEmployerToken('hr@smoke-hotels.example', 'Your job is live on MatchWork');
    check('approval email carries the employer a fresh working link', !!emailedToken && emailedToken !== inviteToken);
    r = await call('GET', `/api/employer/${inviteToken}`);
    check('the pre-approval link stops working once the approval email is sent', r.status === 404, `status ${r.status}`);
    if (emailedToken) inviteToken = emailedToken;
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
    async function rawGetQ(url, headers) {
      const res = await fetch(BASE + url, headers ? { headers } : undefined);
      return { status: res.status, text: await res.text() };
    }
    /* The employer's master token no longer travels in URLs (audit fix,
       Thomas 2026-12-15): ?token= is refused; the header works; and the
       page's real path — a 2-minute single-file pass — works. */
    let ef = await rawGetQ(`/api/files/${cvUploadId}?token=${inviteToken}`);
    check('master token in a URL query is NO longer accepted (401/403)', ef.status === 401 || ef.status === 403, `status=${ef.status}`);
    ef = await rawGetQ(`/api/files/${cvUploadId}`, { 'x-employer-token': inviteToken });
    check('released employer fetches the CV with the invite token in a header (200)', ef.status === 200 && ef.text.includes('smoke test certificate'), `status=${ef.status}`);
    ef = await rawGetQ(`/api/files/${cvUploadId}`, { 'x-employer-token': 'bogus-token' });
    check('a bogus invite token cannot fetch the file (403)', ef.status === 403, `status=${ef.status}`);
    const grantRes = await fetch(BASE + `/api/files/${cvUploadId}/grant`, { method: 'POST', headers: { 'x-employer-token': inviteToken } });
    const grantJson = await grantRes.json().catch(() => null);
    check('employer can mint a short-lived file pass', grantRes.status === 200 && !!grantJson && !!grantJson.viewUrl, `status=${grantRes.status}`);
    ef = grantJson && grantJson.viewUrl ? await rawGetQ(grantJson.viewUrl) : { status: 0, text: '' };
    check('the file pass opens the CV (200)', ef.status === 200 && ef.text.includes('smoke test certificate'), `status=${ef.status}`);
    ef = await rawGetQ(`/api/files/${cvUploadId}?ft=forged-pass`);
    check('a forged file pass cannot fetch the file (403)', ef.status === 403, `status=${ef.status}`);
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
    const fbCreds = { name: 'Fallback Seeker', email: 'fallback.seeker@example.com', phone: '0712345678', password: 'fallback-pass-1' };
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
      env: { ...process.env, PORT: String(MOCK_PORT), DATA_FILE: path.join(mockDir, 'db.json'), ADMIN_PASSWORD, MW_EMAIL_GATE: 'off', FACE_VERIFY_PROVIDER: 'mock', MAIL_CAPTURE_FILE: '', SMTP_HOST: '', SMTP_USER: '', SMTP_PASS: '', ZOHO_CLIENT_ID: '', ZOHO_CLIENT_SECRET: '', ZOHO_REFRESH_TOKEN: '', ZOHO_MAIL_ACCOUNT_ID: '', ZOHO_ACCOUNTS_URL: '', ZOHO_MAIL_API_BASE: '' },
      stdio: ['ignore', 'pipe', 'pipe']
    });
    try {
      check('mock-provider server boots', await waitForHealth(50, MOCK_BASE));
      async function mockSeeker(email, selfieRef) {
        await call('POST', '/api/seeker/register', { name: 'Mock Seeker', email, phone: '0712345678', password: 'mock-pass-123' }, null, MOCK_BASE);
        const login = await call('POST', '/api/seeker/login', { email, phone: '0712345678', password: 'mock-pass-123' }, null, MOCK_BASE);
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
      env: { ...process.env, PORT: String(MAIL_PORT), DATA_FILE: path.join(mailDir, 'db.json'), ADMIN_PASSWORD, MW_EMAIL_GATE: 'off', MAIL_CAPTURE_FILE: captureFile, MPESA_CONSUMER_KEY: '', MPESA_CONSUMER_SECRET: '', MPESA_PASSKEY: '', FACE_VERIFY_PROVIDER: '', ZOHO_CLIENT_ID: '', ZOHO_CLIENT_SECRET: '', ZOHO_REFRESH_TOKEN: '', ZOHO_MAIL_ACCOUNT_ID: '', ZOHO_ACCOUNTS_URL: '', ZOHO_MAIL_API_BASE: '' },
      stdio: ['ignore', 'pipe', 'pipe']
    });
    try {
      check('mail-capture server boots', await waitForHealth(50, MAIL_BASE));
      const GENERIC = 'If an account exists for that email, a reset link is on its way. The link works for 1 hour.';
      const resetCreds = { name: 'Reset Seeker', email: 'reset.seeker@example.com', phone: '0712345678', password: 'reset-old-pass-1' };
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
        // The seeker also gets a registration verification email — pick
        // the RESET one (the only mail carrying a #reset= link).
        .find(m => m && m.to === resetCreds.email && m.text.includes('#reset='));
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

    /* --- Email verification + match/outcome/release notifications ---
     * A fifth server instance with MAIL_CAPTURE_FILE set, covering the
     * notify.js feature set end to end:
     *   register → verification email captured with a #verify= link →
     *   bogus token 400 → real token verifies (login + matching never
     *   blocked) → token reuse 400 → expired token 400 (via a reboot
     *   with the expiry edited into the past on disk);
     *   matching: first run sets the baseline silently, a NEW job sends
     *   exactly one count-only match email (no employer name, no job
     *   title), a re-run sends nothing more;
     *   outcomes: staging alone emails nothing; approving a decided
     *   outcome emails once; re-approving the SAME outcome emails
     *   nothing; a different decided outcome emails again;
     *   release: admin release emails once, a repeat release nothing;
     *   employer decision: 'taking' emails the Selected outcome once, a
     *   repeated decision nothing. */
    const NT_PORT = PORT + 4;
    const NT_BASE = `http://127.0.0.1:${NT_PORT}`;
    const ntDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mw-smoke-notify-'));
    const ntData = path.join(ntDir, 'db.json');
    const ntCapture = path.join(ntDir, 'mail.log');
    const bootNotify = () => spawn(process.execPath, [path.join(__dirname, '..', 'server.js')], {
      env: { ...process.env, PORT: String(NT_PORT), DATA_FILE: ntData, ADMIN_PASSWORD, MW_EMAIL_GATE: 'off', MAIL_CAPTURE_FILE: ntCapture, MPESA_CONSUMER_KEY: '', MPESA_CONSUMER_SECRET: '', MPESA_PASSKEY: '', FACE_VERIFY_PROVIDER: '', ZOHO_CLIENT_ID: '', ZOHO_CLIENT_SECRET: '', ZOHO_REFRESH_TOKEN: '', ZOHO_MAIL_ACCOUNT_ID: '', ZOHO_ACCOUNTS_URL: '', ZOHO_MAIL_API_BASE: '' },
      stdio: ['ignore', 'pipe', 'pipe']
    });
    let ntChild = bootNotify();
    try {
      check('notify server boots', await waitForHealth(50, NT_BASE));
      const ntMail = () => {
        try {
          return fs.readFileSync(ntCapture, 'utf8').split('\n').filter(Boolean)
            .map(l => { try { return JSON.parse(l); } catch (e) { return null; } }).filter(Boolean);
        } catch (e) { return []; }
      };
      const ntTo = (email, subjectPart) => ntMail().filter(m => m.to === email && m.subject.includes(subjectPart));

      /* Email verification on register */
      const vCreds = { name: 'Notify Seeker', email: 'notify.seeker@example.com', phone: '0712345678', password: 'notify-pass-1' };
      r = await call('POST', '/api/seeker/register', vCreds, null, NT_BASE);
      check('notify-flow seeker registers with emailVerified false', r.status === 201 && r.json.seeker.emailVerified === false, JSON.stringify(r.json && r.json.seeker));
      const vMails = ntTo(vCreds.email, 'confirm your MatchWork email');
      check('registration sends exactly one verification email', vMails.length === 1, `found ${vMails.length}`);
      const vTokMatch = vMails.length && vMails[0].text.match(/#verify=([0-9a-f]{64})/);
      check('the verification email carries a https://matchwork.co.ke/#verify= link', !!vTokMatch && vMails[0].text.includes('https://matchwork.co.ke/#verify='), vMails.length ? vMails[0].text.slice(0, 200) : 'no mail');
      const vToken = vTokMatch ? vTokMatch[1] : 'missing-token';
      r = await call('GET', `/api/verify/${vToken}`, null, null, NT_BASE);
      check('the email token is NOT a phone verification link (404 there)', r.status === 404, `status ${r.status}`);
      r = await call('POST', '/api/auth/verify-email', { token: 'f'.repeat(64) }, null, NT_BASE);
      check('verify-email rejects a bogus token (400)', r.status === 400, JSON.stringify(r.json));
      r = await call('POST', '/api/seeker/login', { email: vCreds.email, password: vCreds.password }, null, NT_BASE);
      check('login works BEFORE email verification (never blocked)', r.status === 200 && !!r.cookie, JSON.stringify(r.json));
      const vToken1 = r.cookie;
      const vId = r.json.seeker.id;
      r = await call('POST', '/api/auth/verify-email', { token: vToken }, null, NT_BASE);
      check('verify-email with the emailed token succeeds', r.status === 200 && r.json.ok === true, JSON.stringify(r.json));
      r = await call('GET', '/api/seeker/me', null, vToken1, NT_BASE);
      check('seeker record now reports emailVerified true', r.status === 200 && r.json.seeker.emailVerified === true, JSON.stringify(r.json && r.json.seeker));
      r = await call('POST', '/api/auth/verify-email', { token: vToken }, null, NT_BASE);
      check('reusing the spent verification token is rejected (400)', r.status === 400, JSON.stringify(r.json));

      /* Complete the seeker on this instance (retail profile like the main flow) */
      r = await call('POST', '/api/admin/login', { password: ADMIN_PASSWORD }, null, NT_BASE);
      const ntAdmin = r.cookie;
      check('notify-instance admin login works', r.status === 200 && !!ntAdmin, JSON.stringify(r.json));
      await call('PUT', '/api/seeker/profile', {
        location: 'Nairobi', field: 'Retail', category: 'Retail',
        skills: ['retail management', 'customer service', 'stock control'],
        experience: '6 years in retail', desiredRoles: ['store manager'],
        workModes: ['onsite'], internPayPref: 'any', cvFileName: 'notify-cv.pdf'
      }, vToken1, NT_BASE);
      await call('POST', '/api/seeker/verification', { docType: 'passport', selfieRef: 'cap_nt_1', idFrontRef: 'cap_nt_2' }, vToken1, NT_BASE);
      r = await call('POST', `/api/admin/seekers/${vId}/decide-verification`, { decision: 'approve' }, ntAdmin, NT_BASE);
      check('notify-flow: admin approval verifies the seeker', r.status === 200 && r.json.verification.status === 'verified', JSON.stringify(r.json));
      await call('POST', '/api/seeker/interview/part1', {
        thread: [{ from: 'interviewer', text: 'Tell me about your experience.' }, { from: 'seeker', text: 'Six years running retail stores in Nairobi.' }]
      }, vToken1, NT_BASE);
      await call('POST', '/api/seeker/interview/part2', {
        answers: [{ question: 'Tell me about yourself.', mode: 'video', durationSec: 45, transcript: 'Retail manager.' }]
      }, vToken1, NT_BASE);
      const mkJob = async (title, employer) => (await call('POST', '/api/admin/jobs', {
        title, employer, location: 'Nairobi', field: 'Retail', category: 'Retail', workMode: 'onsite',
        skills: ['retail management', 'customer service', 'stock control'],
        roles: ['store manager'], keywords: ['retail']
      }, ntAdmin, NT_BASE)).json.job.id;
      const jobA = await mkJob('Retail Store Manager', 'Baseline Retail Ltd');
      r = await call('GET', '/api/seeker/matches', null, vToken1, NT_BASE);
      check('completed seeker matches the first job', (r.json.matches || []).some(m => m.id === jobA), JSON.stringify(r.json.matches));
      check('the FIRST matching run sends no match email (baseline set silently)', ntTo(vCreds.email, 'New matches').length === 0, JSON.stringify(ntTo(vCreds.email, 'New matches')));
      const jobB = await mkJob('Shop Supervisor', 'Secret Shops Kenya Ltd');
      r = await call('GET', '/api/seeker/matches', null, vToken1, NT_BASE);
      check('the new job appears in matches', (r.json.matches || []).some(m => m.id === jobB), JSON.stringify(r.json.matches));
      const matchMails = ntTo(vCreds.email, 'New matches');
      check('a NEW match sends exactly one notification email', matchMails.length === 1, `found ${matchMails.length}`);
      check('the match email is count-only (no employer name, no job title leaks)', matchMails.length === 1 && !matchMails[0].text.includes('Secret Shops') && !matchMails[0].text.includes('Shop Supervisor') && /1 new match/.test(matchMails[0].text), matchMails.length ? matchMails[0].text.slice(0, 300) : 'no mail');
      r = await call('GET', '/api/seeker/matches', null, vToken1, NT_BASE);
      check('re-running matching sends no further match email', ntTo(vCreds.email, 'New matches').length === 1, `found ${ntTo(vCreds.email, 'New matches').length}`);

      /* Outcome notifications via the admin two-step */
      r = await call('POST', '/api/seeker/applications', { jobId: jobB }, vToken1, NT_BASE);
      check('seeker applies to the new job', r.status === 201 && !!r.json.application.id, JSON.stringify(r.json));
      const ntAppId = r.json.application.id;
      const outcomeMails = () => ntTo(vCreds.email, 'application outcome');
      r = await call('POST', `/api/admin/applications/${ntAppId}/stage-outcome`, { outcome: 'Shortlisted' }, ntAdmin, NT_BASE);
      check('staging an outcome sends no email (seeker sees nothing yet)', r.status === 200 && outcomeMails().length === 0, `found ${outcomeMails().length}`);
      r = await call('POST', `/api/admin/applications/${ntAppId}/approve-outcome`, {}, ntAdmin, NT_BASE);
      check('approving a decided outcome emails the seeker once', r.status === 200 && outcomeMails().length === 1 && outcomeMails()[0].subject.includes('Shortlisted'), JSON.stringify(outcomeMails().map(m => m.subject)));
      r = await call('POST', `/api/admin/applications/${ntAppId}/stage-outcome`, { outcome: 'Shortlisted' }, ntAdmin, NT_BASE);
      r = await call('POST', `/api/admin/applications/${ntAppId}/approve-outcome`, {}, ntAdmin, NT_BASE);
      check('re-approving the SAME outcome sends no second email', r.status === 200 && outcomeMails().length === 1, `found ${outcomeMails().length}`);
      r = await call('POST', `/api/admin/applications/${ntAppId}/stage-outcome`, { outcome: 'Selected / Passed' }, ntAdmin, NT_BASE);
      r = await call('POST', `/api/admin/applications/${ntAppId}/approve-outcome`, {}, ntAdmin, NT_BASE);
      check('a DIFFERENT decided outcome emails again', r.status === 200 && outcomeMails().length === 2 && outcomeMails()[1].subject.includes('Selected / Passed'), JSON.stringify(outcomeMails().map(m => m.subject)));

      /* Release + employer-decision notifications through an invite */
      r = await call('POST', '/api/admin/invites', { employerName: 'Notify Hotels', contactEmail: 'hr@notify-hotels.example' }, ntAdmin, NT_BASE);
      const ntInviteId = r.json.invite.id;
      let ntInviteToken = r.json.token;
      r = await call('POST', `/api/employer/${ntInviteToken}/intake`, {
        company: 'Notify Hotels', contactPerson: 'Notify HR', contactEmail: 'hr@notify-hotels.example',
        title: 'Retail Store Manager', location: 'Nairobi', field: 'Retail', category: 'Retail',
        workMode: 'onsite', skills: ['retail management', 'customer service', 'stock control'],
        roles: ['store manager'], keywords: ['retail']
      }, null, NT_BASE);
      check('notify invite intake succeeds', r.status === 201, JSON.stringify(r.json));
      await call('POST', `/api/admin/invites/${ntInviteId}/approve`, {}, ntAdmin, NT_BASE);
      // The approval email mints the employer's current link (Thomas,
      // 2026-12-11) — continue with the emailed token, as an employer
      // would; the intake token no longer works.
      await new Promise(res => setTimeout(res, 300));
      const ntApprMails = ntTo('hr@notify-hotels.example', 'Your job is live on MatchWork');
      const ntTokMatch = ntApprMails.length && ntApprMails[ntApprMails.length - 1].text.match(/#employer=([0-9a-f]{64})/);
      check('approval email carries the employer a fresh working link', !!ntTokMatch);
      if (ntTokMatch) ntInviteToken = ntTokMatch[1];
      r = await call('GET', '/api/seeker/matches', null, vToken1, NT_BASE);
      const inviteJobId = (r.json.matches || []).map(m => m.id).find(id => id !== jobA && id !== jobB);
      check('the invite job matches the seeker too', !!inviteJobId, JSON.stringify(r.json.matches));
      r = await call('POST', '/api/seeker/applications', { jobId: inviteJobId }, vToken1, NT_BASE);
      check('seeker applies to the invite job', r.status === 201 && !!r.json.application.id, JSON.stringify(r.json));
      const releaseMails = () => ntTo(vCreds.email, 'employer can now see your profile');
      await call('POST', `/api/admin/invites/${ntInviteId}/confirm-fee`, { seekerId: vId }, ntAdmin, NT_BASE);
      r = await call('POST', `/api/admin/invites/${ntInviteId}/release`, { seekerId: vId }, ntAdmin, NT_BASE);
      check('release emails the seeker once', r.status === 200 && releaseMails().length === 1, `found ${releaseMails().length}`);
      r = await call('POST', `/api/admin/invites/${ntInviteId}/release`, { seekerId: vId }, ntAdmin, NT_BASE);
      check('a repeat release sends no second email', r.status === 200 && releaseMails().length === 1, `found ${releaseMails().length}`);
      const beforeDecision = outcomeMails().length;
      r = await call('POST', `/api/employer/${ntInviteToken}/decision`, { seekerId: vId, decision: 'taking' }, null, NT_BASE);
      check('employer decision emails the Selected outcome once', r.status === 200 && outcomeMails().length === beforeDecision + 1 && outcomeMails()[outcomeMails().length - 1].subject.includes('Selected / Passed'), JSON.stringify(outcomeMails().map(m => m.subject)));
      r = await call('POST', `/api/employer/${ntInviteToken}/decision`, { seekerId: vId, decision: 'taking' }, null, NT_BASE);
      check('a repeated identical decision sends no second email', r.status === 200 && outcomeMails().length === beforeDecision + 1, `found ${outcomeMails().length}`);

      /* Expired verification token: register a second seeker, reboot the
       * instance with that seeker's expiry edited into the past on disk
       * (the store is a JSON file), and the emailed token must be 400. */
      const wCreds = { name: 'Expiry Seeker', email: 'expiry.seeker@example.com', phone: '0712345678', password: 'expiry-pass-1' };
      r = await call('POST', '/api/seeker/register', wCreds, null, NT_BASE);
      check('expiry-flow seeker registers', r.status === 201, JSON.stringify(r.json));
      const wMails = ntTo(wCreds.email, 'Verify your MatchWork email');
      const wTokMatch = wMails.length && wMails[0].text.match(/#verify=([0-9a-f]{64})/);
      const wToken = wTokMatch ? wTokMatch[1] : 'missing-token';
      ntChild.kill('SIGTERM');
      await new Promise(res => setTimeout(res, 400));
      const ntDb = JSON.parse(fs.readFileSync(ntData, 'utf8'));
      const wRec = ntDb.seekers.find(s => s.email === wCreds.email);
      wRec.emailVerifyExpiresAt = Date.now() - 1000;
      fs.writeFileSync(ntData, JSON.stringify(ntDb, null, 2));
      ntChild = bootNotify();
      check('notify server reboots for the expiry check', await waitForHealth(50, NT_BASE));
      r = await call('POST', '/api/auth/verify-email', { token: wToken }, null, NT_BASE);
      check('an EXPIRED verification token is rejected (400)', r.status === 400, JSON.stringify(r.json));
      r = await call('POST', '/api/seeker/login', { email: wCreds.email, password: wCreds.password }, null, NT_BASE);
      check('the expired-token seeker can still log in (verification never blocks)', r.status === 200 && !!r.cookie, JSON.stringify(r.json));
    } finally {
      ntChild.kill('SIGTERM');
      fs.rmSync(ntDir, { recursive: true, force: true });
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
          env: { ...process.env, PORT: String(SMTP_APP_PORT), DATA_FILE: path.join(smtpDir, 'db.json'), ADMIN_PASSWORD, MW_EMAIL_GATE: 'off', MAIL_CAPTURE_FILE: '', SMTP_HOST: '127.0.0.1', SMTP_PORT: String(stubPort), SMTP_USER: 'admin@matchwork.co.ke', SMTP_PASS: 'stub-app-password', MAIL_FROM: 'no-reply@matchwork.co.ke', NODE_TLS_REJECT_UNAUTHORIZED: '0', MPESA_CONSUMER_KEY: '', MPESA_CONSUMER_SECRET: '', MPESA_PASSKEY: '', FACE_VERIFY_PROVIDER: '', ZOHO_CLIENT_ID: '', ZOHO_CLIENT_SECRET: '', ZOHO_REFRESH_TOKEN: '', ZOHO_MAIL_ACCOUNT_ID: '', ZOHO_ACCOUNTS_URL: '', ZOHO_MAIL_API_BASE: '' },
          stdio: ['ignore', 'pipe', 'pipe']
        });
        let smtpLog = '';
        smtpChild.stdout.on('data', d => { smtpLog += d; });
        smtpChild.stderr.on('data', d => { smtpLog += d; });
        try {
          check('smtp-mode server boots', await waitForHealth(50, SMTP_BASE));
          const smtpCreds = { name: 'SMTP Seeker', email: 'smtp.seeker@example.com', phone: '0712345678', password: 'smtp-old-pass-1' };
          r = await call('POST', '/api/seeker/register', smtpCreds, null, SMTP_BASE);
          check('smtp-flow seeker registers on the smtp server', r.status === 201, JSON.stringify(r.json));
          r = await call('POST', '/api/auth/forgot-password', { email: smtpCreds.email }, null, SMTP_BASE);
          check('forgot-password over SMTP returns the generic 200', r.status === 200 && r.json.message === 'If an account exists for that email, a reset link is on its way. The link works for 1 hour.', JSON.stringify(r.json));
          let mail = '';
          for (let i = 0; i < 25 && !mail; i++) {
            // The seeker also gets a registration verification email over
            // SMTP — pick the RESET one (the only message with a #reset= link).
            mail = received.find(m => m.includes('To: ' + smtpCreds.email) && m.includes('#reset=')) || '';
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

    /* --- Password reset over the ZOHO MAIL API (local HTTP stub) ---
     * A sixth server instance with ZOHO_CLIENT_ID / ZOHO_CLIENT_SECRET /
     * ZOHO_REFRESH_TOKEN set and ZOHO_ACCOUNTS_URL / ZOHO_MAIL_API_BASE
     * pointed at a plain-HTTP stub in THIS process impersonating both
     * Zoho hosts (the real API is HTTPS; the base URLs are env-overridable
     * exactly so this stub can stand in). Proves the HTTPS mailer end to
     * end — the route around Render Free's SMTP port block:
     *   register → the verification email goes out through the stub →
     *   forgot-password → the reset email is "sent" through the stub →
     *   the stub saw a form-encoded refresh_token exchange carrying the
     *   client id, ONE token call across both sends (token cached), an
     *   accounts lookup that picked the account owning MAIL_FROM (the
     *   stub offers a decoy account first), and a message POST with the
     *   Zoho-oauthtoken header and the #reset= link in the JSON content
     *   → the emailed token completes the reset.
     * Then a SEVENTH instance (empty token cache) against the stub with
     * the token stage flipped to refuse: forgot-password must still
     * answer the generic 200, no send may reach the stub, the failure is
     * logged at stage=token, and the client secret appears in NO log. */
    const httpLib = require('http');
    const zohoDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mw-smoke-zoho-'));
    const ZOHO_PORT = PORT + 5;
    const ZOHO_BASE = `http://127.0.0.1:${ZOHO_PORT}`;
    const ZOHO_FAIL_PORT = PORT + 6;
    const ZOHO_FAIL_BASE = `http://127.0.0.1:${ZOHO_FAIL_PORT}`;
    const ZOHO_SECRET = 'stub-client-secret';
    const zohoSeen = { tokenCalls: 0, tokenRequests: [], exchangeRequests: [], accountCalls: 0, sends: [] };
    let zohoFailToken = false;
    let zohoStub = null;
    try {
      zohoStub = httpLib.createServer((req, res) => {
        let body = '';
        req.on('data', c => { body += c; });
        req.on('end', () => {
          const send = (code, obj) => { res.writeHead(code, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(obj)); };
          if (req.method === 'POST' && req.url === '/oauth/v2/token') {
            zohoSeen.tokenCalls++;
            zohoSeen.tokenRequests.push({ contentType: req.headers['content-type'] || '', body });
            const grantParams = new URLSearchParams(body);
            if (grantParams.get('grant_type') === 'authorization_code') {
              // The one-time OAuth exchange (POST /api/admin/zoho/exchange):
              // only the designated good code yields a refresh token.
              zohoSeen.exchangeRequests.push({ contentType: req.headers['content-type'] || '', body });
              if (!zohoFailToken && grantParams.get('code') === 'stub-good-code') {
                return send(200, { access_token: 'stub-access-token', token_type: 'Bearer', expires_in: 3600, refresh_token: 'stub-exchanged-refresh-token' });
              }
              return send(400, { error: 'invalid_code' });
            }
            if (zohoFailToken) return send(400, { error: 'invalid_code' });
            return send(200, { access_token: 'stub-access-token', token_type: 'Bearer', expires_in: 3600 });
          }
          if (req.method === 'GET' && req.url === '/api/accounts') {
            zohoSeen.accountCalls++;
            return send(200, { status: { code: 200, description: 'success' }, data: [
              { accountId: 'acct-decoy', emailAccounts: [{ mailId: 'someone-else@example.com' }] },
              { accountId: 'acct-matchwork', emailAccounts: [{ mailId: 'no-reply@matchwork.co.ke' }] }
            ] });
          }
          const m = /^\/api\/accounts\/([^/]+)\/messages$/.exec(req.url || '');
          if (req.method === 'POST' && m) {
            let parsed = null;
            try { parsed = JSON.parse(body); } catch (e) { /* asserted below */ }
            zohoSeen.sends.push({ accountId: decodeURIComponent(m[1]), auth: req.headers.authorization || '', body: parsed });
            return send(200, { status: { code: 200, description: 'success' }, data: { messageId: 'stub-msg-1' } });
          }
          return send(404, { status: { code: 404, description: 'not found' } });
        });
      });
      await new Promise(res => zohoStub.listen(0, '127.0.0.1', res));
      const zohoStubBase = `http://127.0.0.1:${zohoStub.address().port}`;
      const zohoEnv = (port, dataFile) => ({
        MW_EMAIL_GATE: 'off',
        ...process.env, PORT: String(port), DATA_FILE: dataFile, ADMIN_PASSWORD,
        MAIL_CAPTURE_FILE: '', MAIL_FROM: 'no-reply@matchwork.co.ke',
        SMTP_HOST: '', SMTP_USER: '', SMTP_PASS: '',
        ZOHO_CLIENT_ID: 'stub-client-id', ZOHO_CLIENT_SECRET: ZOHO_SECRET, ZOHO_REFRESH_TOKEN: 'stub-refresh-token',
        ZOHO_MAIL_ACCOUNT_ID: '', ZOHO_ACCOUNTS_URL: zohoStubBase, ZOHO_MAIL_API_BASE: zohoStubBase,
        MPESA_CONSUMER_KEY: '', MPESA_CONSUMER_SECRET: '', MPESA_PASSKEY: '', FACE_VERIFY_PROVIDER: ''
      });
      const GENERIC_MSG = 'If an account exists for that email, a reset link is on its way. The link works for 1 hour.';
      const zohoChild = spawn(process.execPath, [path.join(__dirname, '..', 'server.js')], {
        env: zohoEnv(ZOHO_PORT, path.join(zohoDir, 'db.json')),
        stdio: ['ignore', 'pipe', 'pipe']
      });
      let zohoLog = '';
      zohoChild.stdout.on('data', d => { zohoLog += d; });
      zohoChild.stderr.on('data', d => { zohoLog += d; });
      try {
        check('zoho-api server boots', await waitForHealth(50, ZOHO_BASE));
        const zohoCreds = { name: 'Zoho Seeker', email: 'zoho.seeker@example.com', phone: '0712345678', password: 'zoho-old-pass-1' };
        r = await call('POST', '/api/seeker/register', zohoCreds, null, ZOHO_BASE);
        check('zoho-flow seeker registers on the zoho-api server', r.status === 201, JSON.stringify(r.json));
        // Registration sends a verification email (fire-and-forget) —
        // wait until the stub has seen that first send.
        for (let i = 0; i < 25 && !zohoSeen.sends.length; i++) await new Promise(res2 => setTimeout(res2, 200));
        check('register sends the verification email through the Zoho API stub', zohoSeen.sends.length >= 1, `sends=${zohoSeen.sends.length} | ${zohoLog.trim().split('\n').slice(-2).join(' | ')}`);
        r = await call('POST', '/api/auth/forgot-password', { email: zohoCreds.email }, null, ZOHO_BASE);
        check('forgot-password in zoho-api mode returns the generic 200', r.status === 200 && r.json.message === GENERIC_MSG, JSON.stringify(r.json));
        const resetSend = zohoSeen.sends.find(s => s.body && s.body.toAddress === zohoCreds.email && String(s.body.content || '').includes('#reset='));
        check('the Zoho stub received the reset email send', !!resetSend, `sends=${zohoSeen.sends.length}`);
        check('the send used the account owning MAIL_FROM (not the decoy first account)', !!resetSend && resetSend.accountId === 'acct-matchwork', resetSend && resetSend.accountId);
        check('the send carried the Zoho-oauthtoken auth header', !!resetSend && resetSend.auth === 'Zoho-oauthtoken stub-access-token', resetSend && resetSend.auth);
        check('the send JSON body has fromAddress/toAddress/subject and the #reset= link in content',
          !!resetSend && resetSend.body.fromAddress === 'no-reply@matchwork.co.ke' && /reset/i.test(resetSend.body.subject || '') && String(resetSend.body.content || '').includes('https://matchwork.co.ke/#reset='),
          resetSend ? JSON.stringify(resetSend.body).slice(0, 200) : 'no send');
        const tokReq = zohoSeen.tokenRequests[0];
        const tokParams = tokReq ? new URLSearchParams(tokReq.body) : null;
        check('the token request is form-encoded with grant_type=refresh_token and the client id',
          !!tokReq && /application\/x-www-form-urlencoded/.test(tokReq.contentType) && !!tokParams && tokParams.get('grant_type') === 'refresh_token' && tokParams.get('client_id') === 'stub-client-id',
          tokReq && tokReq.contentType);
        check('the access token is cached (two sends, one token call, one accounts lookup)', zohoSeen.tokenCalls === 1 && zohoSeen.accountCalls === 1, `tokenCalls=${zohoSeen.tokenCalls} accountCalls=${zohoSeen.accountCalls}`);
        check('no Zoho API failure was logged by the zoho server', !zohoLog.includes('[mail] Zoho API failed'), zohoLog.trim().split('\n').slice(-3).join(' | '));
        check('the client secret never appears in the zoho server log', !zohoLog.includes(ZOHO_SECRET), 'log leak');
        const zohoTokMatch = resetSend && String(resetSend.body.content).match(/#reset=([0-9a-f]{64})/);
        const zohoResetToken = zohoTokMatch ? zohoTokMatch[1] : 'missing-token';
        r = await call('POST', '/api/auth/reset-password', { token: zohoResetToken, password: 'zoho-new-pass-1' }, null, ZOHO_BASE);
        check('the Zoho-emailed token completes the reset', r.status === 200 && r.json.ok === true, JSON.stringify(r.json));
        r = await call('POST', '/api/seeker/login', { email: zohoCreds.email, password: 'zoho-new-pass-1' }, null, ZOHO_BASE);
        check('new password logs in after the Zoho reset', r.status === 200 && !!r.cookie, JSON.stringify(r.json));
      } finally {
        zohoChild.kill('SIGTERM');
      }

      /* Token-stage failure: a fresh instance (empty token cache) with
       * the stub now refusing the exchange. */
      zohoFailToken = true;
      const sendsBeforeFail = zohoSeen.sends.length;
      const zohoFailChild = spawn(process.execPath, [path.join(__dirname, '..', 'server.js')], {
        env: zohoEnv(ZOHO_FAIL_PORT, path.join(zohoDir, 'db-fail.json')),
        stdio: ['ignore', 'pipe', 'pipe']
      });
      let zohoFailLog = '';
      zohoFailChild.stdout.on('data', d => { zohoFailLog += d; });
      zohoFailChild.stderr.on('data', d => { zohoFailLog += d; });
      try {
        check('zoho-fail server boots', await waitForHealth(50, ZOHO_FAIL_BASE));
        const failCreds = { name: 'Zoho Fail Seeker', email: 'zoho.fail@example.com', phone: '0712345678', password: 'zoho-fail-pass-1' };
        r = await call('POST', '/api/seeker/register', failCreds, null, ZOHO_FAIL_BASE);
        check('zoho-fail seeker registers (mail failure never breaks registration)', r.status === 201, JSON.stringify(r.json));
        r = await call('POST', '/api/auth/forgot-password', { email: failCreds.email }, null, ZOHO_FAIL_BASE);
        check('forgot-password still answers the generic 200 when the Zoho token stage fails', r.status === 200 && r.json.message === GENERIC_MSG, JSON.stringify(r.json));
        for (let i = 0; i < 25 && !zohoFailLog.includes('stage=token'); i++) await new Promise(res2 => setTimeout(res2, 200));
        check('the token-stage failure is logged as [mail] Zoho API failed at stage=token', zohoFailLog.includes('[mail] Zoho API failed at stage=token'), zohoFailLog.trim().split('\n').slice(-3).join(' | '));
        check('the auth log reports the unsent reset as mode=zoho-api with a token: error', zohoFailLog.includes('mode=zoho-api: token:'), zohoFailLog.trim().split('\n').slice(-3).join(' | '));
        check('no message send reached the stub while the token stage was failing', zohoSeen.sends.length === sendsBeforeFail, `sends=${zohoSeen.sends.length} before=${sendsBeforeFail}`);
        check('the client secret never appears in the zoho-fail server log', !zohoFailLog.includes(ZOHO_SECRET), 'log leak');
      } finally {
        zohoFailChild.kill('SIGTERM');
      }

      /* --- OAuth code exchange (POST /api/admin/zoho/exchange) ---
       * An EIGHTH instance with the Zoho client id/secret set but NO
       * ZOHO_REFRESH_TOKEN anywhere: mail starts in mode "none". The
       * owner-only exchange endpoint trades the console's one-time code
       * for the refresh token server-side: 501 where the client itself
       * is unconfigured (the main instance has the env blanked);
       * forbidden without an owner session; a bad code is a 400
       * carrying only Zoho's error word and stores nothing; a good code
       * persists the token in the store settings (never in the
       * response), after which a forgot-password email sends through
       * zoho-api mode using the STORED token — and still does after a
       * reboot, because server.js reloads the stored token at boot. */
      zohoFailToken = false;
      const EX_PORT = PORT + 7;
      const EX_BASE = `http://127.0.0.1:${EX_PORT}`;
      const exData = path.join(zohoDir, 'db-exchange.json');
      const exEnv = () => ({
        ...process.env, PORT: String(EX_PORT), DATA_FILE: exData, ADMIN_PASSWORD,
        MAIL_CAPTURE_FILE: '', MAIL_FROM: 'no-reply@matchwork.co.ke',
        SMTP_HOST: '', SMTP_USER: '', SMTP_PASS: '',
        ZOHO_CLIENT_ID: 'stub-client-id', ZOHO_CLIENT_SECRET: ZOHO_SECRET, ZOHO_REFRESH_TOKEN: '',
        ZOHO_MAIL_ACCOUNT_ID: '', ZOHO_ACCOUNTS_URL: zohoStubBase, ZOHO_MAIL_API_BASE: zohoStubBase,
        MPESA_CONSUMER_KEY: '', MPESA_CONSUMER_SECRET: '', MPESA_PASSKEY: '', FACE_VERIFY_PROVIDER: ''
      });
      let exChild = spawn(process.execPath, [path.join(__dirname, '..', 'server.js')], {
        env: exEnv(), stdio: ['ignore', 'pipe', 'pipe']
      });
      let exLog = '';
      const exCapture = (c) => { c.stdout.on('data', d => { exLog += d; }); c.stderr.on('data', d => { exLog += d; }); };
      exCapture(exChild);
      try {
        check('exchange server boots (client set, no refresh token)', await waitForHealth(50, EX_BASE));
        r = await call('POST', '/api/admin/zoho/exchange', { code: 'stub-good-code' }, adminToken);
        check('exchange where the Zoho client is NOT configured is 501', r.status === 501 && r.json.ok === false && r.json.error === 'zoho client not configured', `status ${r.status} ${JSON.stringify(r.json)}`);
        r = await call('POST', '/api/admin/zoho/exchange', { code: 'stub-good-code' }, null, EX_BASE);
        check('exchange without an admin session is 401', r.status === 401, `status ${r.status}`);
        r = await call('POST', '/api/admin/login', { password: ADMIN_PASSWORD }, null, EX_BASE);
        const exAdmin = r.cookie;
        check('exchange-instance admin login works', r.status === 200 && !!exAdmin, JSON.stringify(r.json));
        const exCreds = { name: 'Exchange Seeker', email: 'exchange.seeker@example.com', phone: '0712345678', password: 'exchange-pass-1' };
        r = await call('POST', '/api/seeker/register', exCreds, null, EX_BASE);
        check('exchange-flow seeker registers', r.status === 201, JSON.stringify(r.json));
        r = await call('POST', '/api/seeker/login', { email: exCreds.email, password: exCreds.password }, null, EX_BASE);
        const exSeeker = r.cookie;
        r = await call('POST', '/api/admin/zoho/exchange', { code: 'stub-good-code' }, exSeeker, EX_BASE);
        check('exchange with a SEEKER session is 401 (owner admin only)', r.status === 401, `status ${r.status}`);
        r = await call('POST', '/api/auth/forgot-password', { email: exCreds.email }, null, EX_BASE);
        check('forgot-password before the exchange still answers the generic 200', r.status === 200 && r.json.message === GENERIC_MSG, JSON.stringify(r.json));
        check('before the exchange the reset mail is unsent with mode=none (no refresh token yet)', exLog.includes(`Password reset email to ${exCreds.email} was not sent (mode=none`), exLog.trim().split('\n').slice(-3).join(' | '));
        r = await call('POST', '/api/admin/zoho/exchange', { code: 'stub-bad-code' }, exAdmin, EX_BASE);
        check("a bad code is 400 with only Zoho's error word", r.status === 400 && r.json.ok === false && r.json.error === 'invalid_code', JSON.stringify(r.json));
        const exDb1 = JSON.parse(fs.readFileSync(exData, 'utf8'));
        check('the bad code stored nothing in the settings', !(exDb1.settings && exDb1.settings.zohoRefreshToken), JSON.stringify(exDb1.settings || null));
        const sendsBeforeExchange = zohoSeen.sends.length;
        r = await call('POST', '/api/admin/zoho/exchange', { code: 'stub-good-code' }, exAdmin, EX_BASE);
        check('a good code exchanges to { ok: true }', r.status === 200 && r.json.ok === true, JSON.stringify(r.json));
        check('the exchange response never contains the refresh token', !JSON.stringify(r.json).includes('stub-exchanged-refresh-token'), JSON.stringify(r.json));
        const exDb2 = JSON.parse(fs.readFileSync(exData, 'utf8'));
        check('the refresh token is persisted in the store settings', !!exDb2.settings && exDb2.settings.zohoRefreshToken === 'stub-exchanged-refresh-token', JSON.stringify(exDb2.settings || null));
        const exReq = zohoSeen.exchangeRequests[zohoSeen.exchangeRequests.length - 1];
        const exParams = exReq ? new URLSearchParams(exReq.body) : null;
        check('the exchange request is form-encoded: grant_type=authorization_code with the env client id/secret',
          !!exReq && /application\/x-www-form-urlencoded/.test(exReq.contentType) && !!exParams && exParams.get('grant_type') === 'authorization_code' && exParams.get('code') === 'stub-good-code' && exParams.get('client_id') === 'stub-client-id' && exParams.get('client_secret') === ZOHO_SECRET,
          exReq && exReq.contentType);
        r = await call('POST', '/api/auth/forgot-password', { email: exCreds.email }, null, EX_BASE);
        check('forgot-password after the exchange still answers the generic 200', r.status === 200 && r.json.message === GENERIC_MSG, JSON.stringify(r.json));
        const exSend = zohoSeen.sends.slice(sendsBeforeExchange).find(s => s.body && s.body.toAddress === exCreds.email && String(s.body.content || '').includes('#reset='));
        check('after the exchange the reset email sends through the Zoho API stub', !!exSend, `sends=${zohoSeen.sends.length} before=${sendsBeforeExchange}`);
        const refreshGrants = zohoSeen.tokenRequests.map(t => new URLSearchParams(t.body)).filter(p => p.get('grant_type') === 'refresh_token');
        const lastGrant = refreshGrants[refreshGrants.length - 1];
        check('the send exchanged the STORED refresh token (the env has none)', !!lastGrant && lastGrant.get('refresh_token') === 'stub-exchanged-refresh-token', lastGrant && lastGrant.get('refresh_token'));
        check('the stored refresh token never appears in the exchange-instance log', !exLog.includes('stub-exchanged-refresh-token'), 'log leak');

        /* Reboot on the same data file: the boot wiring must restore
         * the stored token, so mail keeps sending in zoho-api mode. */
        const sendsBeforeReboot = zohoSeen.sends.length;
        exChild.kill('SIGTERM');
        await new Promise(res2 => setTimeout(res2, 400));
        exChild = spawn(process.execPath, [path.join(__dirname, '..', 'server.js')], {
          env: exEnv(), stdio: ['ignore', 'pipe', 'pipe']
        });
        exCapture(exChild);
        check('exchange server reboots on the same data file', await waitForHealth(50, EX_BASE));
        r = await call('POST', '/api/auth/forgot-password', { email: exCreds.email }, null, EX_BASE);
        check('forgot-password after the reboot still answers the generic 200', r.status === 200 && r.json.message === GENERIC_MSG, JSON.stringify(r.json));
        const exSend2 = zohoSeen.sends.slice(sendsBeforeReboot).find(s => s.body && s.body.toAddress === exCreds.email && String(s.body.content || '').includes('#reset='));
        check('after the reboot the reset email STILL sends through the Zoho API (stored token reloaded at boot)', !!exSend2, `sends=${zohoSeen.sends.length} before=${sendsBeforeReboot}`);
      } finally {
        exChild.kill('SIGTERM');
      }
    } finally {
      if (zohoStub) zohoStub.close();
      fs.rmSync(zohoDir, { recursive: true, force: true });
    }
  } finally {
    child.kill('SIGTERM');
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }

  console.log(`\nSMOKE SUMMARY: ${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
}

main().catch(e => { console.error('SMOKE ERROR', e); process.exit(1); });
