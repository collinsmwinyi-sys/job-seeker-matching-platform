'use strict';
/**
 * Focused test: seeker welcome email + one-week follow-up (Thomas,
 * 2026-12-14).
 *
 *   1. Registration sends the welcome email with the next steps.
 *   2. The boot sweep emails a seeker registered 8 days ago who never
 *      verified — and nobody else (verified / too recent / already
 *      sent are all skipped).
 *   3. A restart does not send it again (followUpSentAt persists).
 */
const { spawn } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

const PORT = 4197;
const BASE = `http://127.0.0.1:${PORT}`;
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mw-followup-'));
const DATA_FILE = path.join(tmpDir, 'db.json');
const MAIL = path.join(tmpDir, 'mail.log');
const ADMIN_PASSWORD = 'test-admin-pass-123';

let passed = 0, failed = 0;
function check(name, cond, extra) {
  if (cond) { passed++; console.log(`PASS  ${name}`); }
  else { failed++; console.log(`FAIL  ${name}${extra ? ' — ' + extra : ''}`); }
}
const sleep = ms => new Promise(r => setTimeout(r, ms));

async function call(method, url, body) {
  const res = await fetch(BASE + url, { method, headers: { 'Content-Type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
  let json = null;
  try { json = await res.json(); } catch (e) { /* no body */ }
  return { status: res.status, json };
}
function mails() {
  try { return fs.readFileSync(MAIL, 'utf8').trim().split('\n').filter(Boolean).map(l => JSON.parse(l)); }
  catch (e) { return []; }
}
function boot() {
  return spawn(process.execPath, ['server.js'], {
    cwd: path.join(__dirname, '..'),
    env: { ...process.env, PORT: String(PORT), DATA_FILE, ADMIN_PASSWORD, MW_EMAIL_GATE: 'off', API_RATE_MAX: '1000', CREDENTIAL_RATE_MAX: '200', MPESA_CONSUMER_KEY: '', MPESA_CONSUMER_SECRET: '', MPESA_PASSKEY: '', FACE_VERIFY_PROVIDER: '', MAIL_CAPTURE_FILE: MAIL, SMTP_HOST: '', SMTP_USER: '', SMTP_PASS: '', ZOHO_CLIENT_ID: '', ZOHO_CLIENT_SECRET: '', ZOHO_REFRESH_TOKEN: '', ZOHO_MAIL_ACCOUNT_ID: '', ZOHO_ACCOUNTS_URL: '', ZOHO_MAIL_API_BASE: '' },
    stdio: 'ignore'
  });
}
async function waitUp() {
  for (let i = 0; i < 50; i++) {
    try { const r = await fetch(BASE + '/'); if (r.status === 200) return true; } catch (e) { /* not yet */ }
    await sleep(200);
  }
  return false;
}
function seeker(email, daysAgo, status, followUpSentAt) {
  return {
    id: 'seeker_' + email.split('@')[0].replace(/\W/g, ''), name: 'Seed ' + email.split('@')[0], email,
    phone: '0712345678', passwordHash: 'x', createdAt: new Date(Date.now() - daysAgo * 864e5).toISOString(),
    emailVerified: false, emailVerifiedAt: null, emailVerifyTokenHash: null, emailVerifyExpiresAt: null,
    followUpSentAt: followUpSentAt || null,
    verification: { status, docType: null, selfieRef: null, idFrontRef: null, idBackRef: null, submittedAt: null },
    profile: { location: '', field: '', category: '', pathways: [], skills: [], experience: '', desiredRoles: [], workModes: ['remote', 'hybrid', 'onsite'], internPayPref: 'any', jobTypePref: 'any', cvFileName: '', cvText: '', cvStorageId: '', documents: [] },
    interview: { keywords: [], part1: { done: false, thread: [], score: null, summary: '', completedAt: null }, part2: { done: false, answers: [], completedAt: null } }
  };
}

async function main() {
  // Phase 1: welcome email on registration.
  let child = boot();
  try {
    check('server boots (phase 1)', await waitUp());
    const reg = await call('POST', '/api/seeker/register', { name: 'Welcome Tester', email: 'welcome.tester@example.com', phone: '0712345678', password: 'password123' });
    check('register 201', reg.status === 201, JSON.stringify(reg.json));
    await sleep(500);
    const welcome = mails().filter(m => m.to === 'welcome.tester@example.com' && m.subject.startsWith('Welcome to MatchWork'));
    check('welcome email sent', welcome.length === 1, `count=${welcome.length}`);
    check('welcome lists the three steps', welcome.length === 1 && welcome[0].text.includes('Verify your identity') && welcome[0].text.includes('Complete your profile') && welcome[0].text.includes('introduction interview'));
    check('welcome says seekers never pay', welcome.length === 1 && welcome[0].text.includes('never pay'));
  } finally { child.kill('SIGKILL'); }

  // Phase 2: seed the four sweep cases and reboot.
  const db = {
    seekers: [
      seeker('old-unverified@example.com', 8, 'unverified', null),
      seeker('old-verified@example.com', 8, 'verified', null),
      seeker('recent@example.com', 1, 'unverified', null),
      seeker('old-sent@example.com', 8, 'unverified', new Date(Date.now() - 864e5).toISOString())
    ],
    sessions: [], owner: null, staff: [], jobs: [], applications: [], invites: [],
    payments: [], blockedLog: [], verifyLinks: [], uploads: [], settings: {}
  };
  fs.writeFileSync(DATA_FILE, JSON.stringify(db, null, 2));
  const followUps = () => mails().filter(m => m.subject === 'One step left — finish your MatchWork verification');
  child = boot();
  try {
    check('server boots (phase 2)', await waitUp());
    await sleep(4500); // boot sweep fires at ~3s
    const fu = followUps();
    check('exactly one follow-up sent', fu.length === 1, `count=${fu.length} to=${fu.map(m => m.to).join(',')}`);
    check('follow-up went to the old unverified seeker', fu.length === 1 && fu[0].to === 'old-unverified@example.com');
    check('follow-up lists remaining steps', fu.length === 1 && fu[0].text.includes('Verify your identity') && fu[0].text.includes('Complete your profile') && fu[0].text.includes('introduction interview'));
  } finally { child.kill('SIGKILL'); }

  // Phase 3: restart — no duplicate.
  child = boot();
  try {
    check('server boots (phase 3)', await waitUp());
    await sleep(4500);
    check('no duplicate follow-up after restart', followUps().length === 1, `count=${followUps().length}`);
  } finally { child.kill('SIGKILL'); }

  console.log(`\n${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
}

main().catch(e => { console.error(e); process.exit(1); });
