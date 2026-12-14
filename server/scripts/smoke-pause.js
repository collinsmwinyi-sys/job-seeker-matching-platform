'use strict';
/**
 * Pause / resume smoke test (Thomas, 2026-12-10): boots the server on
 * a test port with a throwaway data file and proves, over HTTP:
 *
 *   - Employees: the existing deactivate/reactivate IS the pause —
 *     a paused (inactive) employee cannot log in and their live
 *     session dies; resuming restores the login.
 *   - Seekers: an admin can pause/resume a seeker; staff cannot (403).
 *     A paused seeker cannot log in (plain paused message), their
 *     live session stops, no matches are computed for them, and they
 *     vanish from the employer's candidate list. Resuming restores
 *     sign-in and matching. Their record is never deleted.
 *   - Employers: an admin can pause/resume an employer invite; staff
 *     cannot (403). A paused employer's private page refuses with the
 *     paused notice and their job leaves every seeker's matches.
 *     Resuming restores both.
 *   - A legacy seeker record with NO paused field loads unpaused.
 *
 * Everything runs on the seeded SAMPLE world (plus one pre-written
 * legacy record) — no real account is ever touched.
 *
 * Run:  node scripts/smoke-pause.js
 */
const { spawn } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

const PORT = 4191;
const BASE = `http://127.0.0.1:${PORT}`;
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mw-pause-'));
const DATA_FILE = path.join(tmpDir, 'db.json');
const ADMIN_PASSWORD = 'pause-owner-pass';
const DEMO = 'demo1234'; // the sample world's password (seed.js)

const { hashPassword } = require('../src/security');

/* A legacy seeker + a job she matches, written to disk BEFORE boot
 * exactly as an old database would hold them: no `paused` field
 * anywhere. She is verified with a complete profile and interview, so
 * matching runs for her. */
fs.writeFileSync(DATA_FILE, JSON.stringify({
  seekers: [{
    id: 'seeker_legacy_1', name: 'Legacy Wanjiru', email: 'legacy.seeker@example.com',
    passwordHash: hashPassword('legacy-seeker-pass'), createdAt: '2026-05-01T09:00:00.000Z',
    emailVerified: true, emailVerifiedAt: null, emailVerifyTokenHash: null, emailVerifyExpiresAt: null,
    verification: { status: 'verified', docType: 'national-id', selfieRef: 'x', idFrontRef: 'x', idBackRef: 'x', submittedAt: '2026-05-01T09:00:00.000Z' },
    profile: {
      location: 'Nairobi, Kenya', field: 'Retail & Sales', category: '', pathways: [],
      skills: ['sales', 'team leadership', 'customer service', 'inventory'],
      experience: 'Five years in retail.', desiredRoles: ['Store Manager'],
      workModes: ['onsite', 'hybrid', 'remote'], internPayPref: 'any', jobTypePref: 'any',
      cvFileName: 'Legacy_CV.txt', cvText: '', cvStorageId: '', documents: []
    },
    interview: {
      keywords: ['retail', 'store'],
      part1: { done: true, thread: [], score: 80, summary: 'Legacy summary.', completedAt: '2026-05-01T09:00:00.000Z' },
      part2: { done: true, answers: [{ question: 'Q', mode: 'typed', text: 'A', durationSec: 10 }], completedAt: '2026-05-01T09:00:00.000Z' }
    }
  }],
  jobs: [{
    id: 'job_legacy_1', title: 'Legacy Store Manager', employer: 'Legacy Shops', location: 'Nairobi, Kenya',
    field: 'Retail & Sales', category: '', pathway: null,
    skills: ['sales', 'team leadership', 'customer service', 'inventory'],
    roles: ['store manager'], keywords: ['retail', 'store'], workMode: 'onsite',
    requiredDocs: [], requiredDocsNote: '', interviewRequired: true, pay: null,
    jobType: 'permanent', contractMonths: null, contractRenewable: false,
    status: 'open', source: 'admin', enteredBy: 'Overall Admin', createdAt: '2026-05-01T09:00:00.000Z'
  }]
}, null, 2));

let passed = 0, failed = 0;
function check(name, cond, extra) {
  if (cond) { passed++; console.log(`PASS  ${name}`); }
  else { failed++; console.log(`FAIL  ${name}${extra ? ' — ' + extra : ''}`); }
}

async function call(method, url, body, token) {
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
  return { status: res.status, json, cookie };
}

async function waitForHealth(tries = 50) {
  for (let i = 0; i < tries; i++) {
    try { const r = await fetch(BASE + '/api/health'); if (r.ok) return true; } catch (e) { /* not up yet */ }
    await new Promise(r => setTimeout(r, 200));
  }
  return false;
}

const adminLogin = (email, password) => call('POST', '/api/admin/login', email ? { email, password } : { password });
const seekerLogin = (email, password) => call('POST', '/api/seeker/login', { email, password });

async function main() {
  const child = spawn(process.execPath, [path.join(__dirname, '..', 'server.js')], {
    env: { ...process.env, PORT: String(PORT), DATA_FILE, ADMIN_PASSWORD, MW_EMAIL_GATE: 'off', API_RATE_MAX: '1000', CREDENTIAL_RATE_MAX: '200', MPESA_CONSUMER_KEY: '', MPESA_CONSUMER_SECRET: '', MPESA_PASSKEY: '', FACE_VERIFY_PROVIDER: '', MAIL_CAPTURE_FILE: '', SMTP_HOST: '', SMTP_USER: '', SMTP_PASS: '', ZOHO_CLIENT_ID: '', ZOHO_CLIENT_SECRET: '', ZOHO_REFRESH_TOKEN: '', ZOHO_MAIL_ACCOUNT_ID: '', ZOHO_ACCOUNTS_URL: '', ZOHO_MAIL_API_BASE: '' },
    stdio: ['ignore', 'pipe', 'pipe']
  });
  let serverLog = '';
  child.stdout.on('data', d => { serverLog += d; });
  child.stderr.on('data', d => { serverLog += d; });

  try {
    check('server boots and answers /api/health', await waitForHealth(), serverLog.trim().split('\n').pop());

    /* ---------- Legacy record: no paused field → unpaused ---------- */
    let r = await seekerLogin('legacy.seeker@example.com', 'legacy-seeker-pass');
    check('legacy seeker (no paused field) logs in normally', r.status === 200, JSON.stringify(r.json));
    const legacyToken = r.cookie;
    r = await call('GET', '/api/seeker/matches', null, legacyToken);
    check('legacy seeker is matched (unpaused by default)', r.status === 200 && (r.json.matches || []).some(m => m.id === 'job_legacy_1'), JSON.stringify(r.json && r.json.matches));
    const onDisk = JSON.parse(fs.readFileSync(DATA_FILE, 'utf8'));
    check('the legacy seeker record was normalised to paused=false on load', (onDisk.seekers.find(s => s.id === 'seeker_legacy_1') || {}).paused === false);

    /* ---------- Cast: owner, an admin employee, a staff employee ---------- */
    r = await adminLogin(null, ADMIN_PASSWORD);
    check('owner login works', r.status === 200 && r.json.role === 'owner');
    const owner = r.cookie;

    r = await call('POST', '/api/admin/seed', {}, owner);
    check('owner seeds the sample world', r.status === 200, JSON.stringify(r.json));

    r = await call('POST', '/api/admin/staff', { name: 'Admin Ann', email: 'ann.admin@example.com', phone: '0712345678', password: 'ann-temp-pass', role: 'admin' }, owner);
    check('owner creates an Admin employee', r.status === 201, JSON.stringify(r.json));
    r = await adminLogin('ann.admin@example.com', 'ann-temp-pass');
    check('admin employee logs in flagged for the password change', r.status === 200 && r.json.mustChangePassword === true, JSON.stringify(r.json));
    const annFlagged = r.cookie;
    r = await call('POST', '/api/admin/staff/password', { password: 'ann-own-pass-1' }, annFlagged);
    check('admin employee sets her own password at first login', r.status === 200, JSON.stringify(r.json));
    const ann = annFlagged;

    r = await adminLogin('kevin.staff@matchwork.demo', DEMO);
    check('sample Staff employee (Kevin) logs in', r.status === 200 && r.json.role === 'staff', JSON.stringify(r.json));
    const kevin = r.cookie;

    /* ---------- Baseline: Amina matched, employer sees her ---------- */
    r = await seekerLogin('amina.demo@example.com', DEMO);
    check('sample seeker Amina logs in', r.status === 200, JSON.stringify(r.json));
    let amina = r.cookie;
    r = await call('GET', '/api/seeker/matches', null, amina);
    check('baseline: Amina is matched to the retail chain job (esample2)', r.status === 200 && (r.json.matches || []).some(m => m.id === 'esample2'), JSON.stringify((r.json.matches || []).map(m => m.id)));
    r = await call('GET', '/api/employer/sample-invite-two');
    check('baseline: the employer page opens', r.status === 200, JSON.stringify(r.json));
    check('baseline: the employer sees Amina as a candidate', (r.json.candidates || []).some(c => c.seekerId === 'seeker_sample_amina'), JSON.stringify((r.json.candidates || []).map(c => c.seekerId)));

    /* ---------- Staff canNOT pause anyone ---------- */
    r = await call('POST', '/api/admin/seekers/seeker_sample_amina/pause', { paused: true }, kevin);
    check('staff canNOT pause a seeker (403)', r.status === 403, `status ${r.status}`);
    r = await call('POST', '/api/admin/invites/inv_sample_two/pause', { paused: true }, kevin);
    check('staff canNOT pause an employer (403)', r.status === 403, `status ${r.status}`);
    r = await seekerLogin('amina.demo@example.com', DEMO);
    check('Amina is untouched by the refused pauses (still logs in)', r.status === 200);
    amina = r.cookie;

    /* ---------- Admin pauses the seeker ---------- */
    r = await call('POST', '/api/admin/seekers/seeker_sample_amina/pause', { paused: true }, ann);
    check('admin CAN pause a seeker', r.status === 200 && r.json.paused === true, JSON.stringify(r.json));

    r = await call('GET', '/api/seeker/me', null, amina);
    check('the paused seeker\u2019s live session stops working', r.status === 401 || r.status === 403, `status ${r.status}`);
    r = await seekerLogin('amina.demo@example.com', DEMO);
    check('the paused seeker cannot log in', r.status === 403, `status ${r.status}`);
    check('the refusal is the plain paused message', /paused/i.test((r.json && r.json.error) || '') && /contact MatchWork/i.test((r.json && r.json.error) || ''), JSON.stringify(r.json));

    r = await call('GET', '/api/admin/seekers', null, ann);
    const aminaRow = (r.json.seekers || []).find(s => s.id === 'seeker_sample_amina');
    check('the admin seekers list flags Amina as paused', !!aminaRow && aminaRow.paused === true, JSON.stringify(aminaRow && aminaRow.paused));
    check('no matches are computed for the paused seeker', !!aminaRow && (aminaRow.matches || []).length === 0, JSON.stringify(aminaRow && aminaRow.matches));

    r = await call('GET', '/api/employer/sample-invite-two');
    check('the paused seeker vanishes from the employer\u2019s candidates', r.status === 200 && !(r.json.candidates || []).some(c => c.seekerId === 'seeker_sample_amina'), JSON.stringify((r.json.candidates || []).map(c => c.seekerId)));

    /* ---------- Resume restores the seeker fully ---------- */
    r = await call('POST', '/api/admin/seekers/seeker_sample_amina/pause', { paused: false }, ann);
    check('admin resumes the seeker', r.status === 200 && r.json.paused === false, JSON.stringify(r.json));
    r = await seekerLogin('amina.demo@example.com', DEMO);
    check('the resumed seeker logs in again', r.status === 200, JSON.stringify(r.json));
    amina = r.cookie;
    r = await call('GET', '/api/seeker/matches', null, amina);
    check('the resumed seeker is matched again (record intact)', r.status === 200 && (r.json.matches || []).some(m => m.id === 'esample2'));
    r = await call('GET', '/api/employer/sample-invite-two');
    check('the resumed seeker is back in the employer\u2019s candidates', (r.json.candidates || []).some(c => c.seekerId === 'seeker_sample_amina'));

    /* ---------- Admin pauses the employer ---------- */
    r = await call('POST', '/api/admin/invites/inv_sample_two/pause', { paused: true }, ann);
    check('admin CAN pause an employer', r.status === 200 && r.json.invite && r.json.invite.paused === true, JSON.stringify(r.json));

    r = await call('GET', '/api/employer/sample-invite-two');
    check('the paused employer\u2019s page refuses', r.status === 403, `status ${r.status}`);
    check('the refusal is the plain paused notice', /paused/i.test((r.json && r.json.error) || '') && /contact MatchWork/i.test((r.json && r.json.error) || ''), JSON.stringify(r.json));
    r = await call('POST', '/api/employer/sample-invite-two/decision', { seekerId: 'seeker_sample_amina', decision: 'taking' });
    check('the paused employer cannot act through the link either (decision refused)', r.status === 403, `status ${r.status}`);

    r = await call('GET', '/api/seeker/matches', null, amina);
    check('the paused employer\u2019s job leaves the seeker\u2019s matches', r.status === 200 && !(r.json.matches || []).some(m => m.id === 'esample2'), JSON.stringify((r.json.matches || []).map(m => m.id)));
    r = await call('GET', '/api/admin/invites', null, ann);
    const invRow = (r.json.invites || []).find(i => i.id === 'inv_sample_two');
    check('the admin invites list flags the employer as paused, with no candidates', !!invRow && invRow.paused === true && !(invRow.candidates || []).length, JSON.stringify(invRow && { paused: invRow.paused, candidates: (invRow.candidates || []).length }));

    /* ---------- Resume restores the employer fully ---------- */
    r = await call('POST', '/api/admin/invites/inv_sample_two/pause', { paused: false }, ann);
    check('admin resumes the employer', r.status === 200 && r.json.invite && r.json.invite.paused === false, JSON.stringify(r.json));
    r = await call('GET', '/api/employer/sample-invite-two');
    check('the resumed employer\u2019s page opens again, candidates restored', r.status === 200 && (r.json.candidates || []).some(c => c.seekerId === 'seeker_sample_amina'), `status ${r.status}`);
    r = await call('GET', '/api/seeker/matches', null, amina);
    check('the resumed employer\u2019s job matches the seeker again', r.status === 200 && (r.json.matches || []).some(m => m.id === 'esample2'));

    /* ---------- Employees: pause = deactivate, resume = reactivate ---------- */
    r = await call('POST', '/api/admin/staff', { name: 'Staff Sue', email: 'sue.staff@example.com', phone: '0712345678', password: 'sue-temp-pass', role: 'staff' }, owner);
    check('owner creates a Staff employee', r.status === 201, JSON.stringify(r.json));
    const sueId = r.json.staff.id;
    r = await adminLogin('sue.staff@example.com', 'sue-temp-pass');
    const sueFlagged = r.cookie;
    r = await call('POST', '/api/admin/staff/password', { password: 'sue-own-pass-1' }, sueFlagged);
    check('the new employee sets her own password at first login', r.status === 200, JSON.stringify(r.json));
    r = await call('GET', '/api/admin/seekers', null, sueFlagged);
    check('the employee\u2019s session works before the pause', r.status === 200, `status ${r.status}`);

    r = await call('PATCH', '/api/admin/staff/' + sueId, { active: false }, owner);
    check('owner pauses the employee (active=false)', r.status === 200 && r.json.staff.active === false, JSON.stringify(r.json));
    r = await call('GET', '/api/admin/seekers', null, sueFlagged);
    check('the paused employee\u2019s live session dies', r.status === 401, `status ${r.status}`);
    r = await adminLogin('sue.staff@example.com', 'sue-own-pass-1');
    check('the paused employee cannot log in', r.status === 401, `status ${r.status} ${JSON.stringify(r.json)}`);

    r = await call('PATCH', '/api/admin/staff/' + sueId, { active: true }, owner);
    check('owner resumes the employee (active=true)', r.status === 200 && r.json.staff.active === true, JSON.stringify(r.json));
    r = await adminLogin('sue.staff@example.com', 'sue-own-pass-1');
    check('the resumed employee logs in with the password she set herself', r.status === 200, JSON.stringify(r.json));

    /* ---------- Unknown records 404 ---------- */
    r = await call('POST', '/api/admin/seekers/nope/pause', { paused: true }, ann);
    check('pausing an unknown seeker 404s', r.status === 404, `status ${r.status}`);
    r = await call('POST', '/api/admin/invites/nope/pause', { paused: true }, ann);
    check('pausing an unknown employer 404s', r.status === 404, `status ${r.status}`);
  } catch (e) {
    failed++;
    console.log('FAIL  unexpected error — ' + (e && e.stack || e));
  } finally {
    child.kill('SIGKILL');
    console.log(`\nPAUSE SUMMARY: ${passed} passed, ${failed} failed`);
    process.exit(failed ? 1 : 0);
  }
}

main();
