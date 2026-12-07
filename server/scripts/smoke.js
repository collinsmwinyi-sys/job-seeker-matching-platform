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

async function call(method, url, body, token) {
  // Cookie-only auth: `token` here is the mw_session cookie value captured
  // from a login response's Set-Cookie header (never from a response body).
  const res = await fetch(BASE + url, {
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

async function waitForHealth(tries = 50) {
  for (let i = 0; i < tries; i++) {
    try { const r = await fetch(BASE + '/api/health'); if (r.ok) return true; } catch (e) { /* not up yet */ }
    await new Promise(r => setTimeout(r, 200));
  }
  return false;
}

async function main() {
  const child = spawn(process.execPath, [path.join(__dirname, '..', 'server.js')], {
    env: { ...process.env, PORT: String(PORT), DATA_FILE, ADMIN_PASSWORD },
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
  } finally {
    child.kill('SIGTERM');
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }

  console.log(`\nSMOKE SUMMARY: ${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
}

main().catch(e => { console.error('SMOKE ERROR', e); process.exit(1); });
