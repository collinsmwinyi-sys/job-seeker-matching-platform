'use strict';
/** Focused check (job description + duties, Thomas 2026-12-11):
 *  admin creates a job with description/duties → fields round-trip
 *  through the admin API (trimmed, capped at 4000) → a matching
 *  seeker's /matches payload carries them → employer intake accepts
 *  them and the employer's own page payload shows them. */
const { spawn } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

const PORT = 4193;
const BASE = `http://127.0.0.1:${PORT}`;
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mw-jobdesc-'));
const DATA_FILE = path.join(tmpDir, 'db.json');
const ADMIN_PASSWORD = 'jobdesc-admin-pass';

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
    try { const r = await fetch(BASE + '/api/health'); if (r.ok) return true; } catch (e) { /* not up */ }
    await new Promise(r => setTimeout(r, 200));
  }
  return false;
}

async function main() {
  const child = spawn(process.execPath, ['/home/hatch/workspace/matchwork-check/server/server.js'], {
    env: { ...process.env, PORT: String(PORT), DATA_FILE, ADMIN_PASSWORD, MPESA_CONSUMER_KEY: '', MPESA_CONSUMER_SECRET: '', MPESA_PASSKEY: '', FACE_VERIFY_PROVIDER: '', MAIL_CAPTURE_FILE: path.join(tmpDir, 'mail.log'), SMTP_HOST: '', SMTP_USER: '', SMTP_PASS: '', ZOHO_CLIENT_ID: '', ZOHO_CLIENT_SECRET: '', ZOHO_REFRESH_TOKEN: '', ZOHO_MAIL_ACCOUNT_ID: '', ZOHO_ACCOUNTS_URL: '', ZOHO_MAIL_API_BASE: '' },
    stdio: ['ignore', 'pipe', 'pipe']
  });
  let serverLog = '';
  child.stdout.on('data', d => { serverLog += d; });
  child.stderr.on('data', d => { serverLog += d; });

  try {
    check('server boots and answers /api/health', await waitForHealth(), serverLog.trim().split('\n').pop());

    let r = await call('POST', '/api/admin/login', { password: ADMIN_PASSWORD });
    check('admin login works', r.status === 200, JSON.stringify(r.json));
    const adminToken = r.cookie;

    /* --- Admin creates a job with description + duties --- */
    const DESC = 'Run one of our Nairobi retail stores end to end.\nYou own the shop floor, the team rota and the customer experience.';
    const DUTIES = 'Open and close the store\nLead a team of six\nOwn stock counts and cashing up';
    const LONG = 'x'.repeat(4500);
    r = await call('POST', '/api/admin/jobs', {
      title: 'Retail Store Manager', employer: 'JobDesc Retail Group', location: 'Nairobi',
      field: 'Retail', category: 'Retail', workMode: 'onsite',
      skills: ['retail management', 'customer service', 'stock control'],
      roles: ['store manager', 'retail manager'], keywords: ['retail', 'store'],
      description: '  ' + DESC + '  ', duties: LONG
    }, adminToken);
    check('admin creates job with description/duties', r.status === 201 && !!r.json.job.id, JSON.stringify(r.json));
    const jobId = r.json.job.id;
    check('description is trimmed on save', r.json.job.description === DESC, JSON.stringify(r.json.job.description));
    check('duties are capped at 4000 chars', typeof r.json.job.duties === 'string' && r.json.job.duties.length === 4000, `len=${r.json.job.duties && r.json.job.duties.length}`);

    /* --- Round-trip through the admin list + a PATCH --- */
    r = await call('GET', '/api/admin/jobs', null, adminToken);
    const listed = (r.json.jobs || []).find(j => j.id === jobId);
    check('admin jobs list returns description/duties', !!listed && listed.description === DESC && listed.duties.length === 4000);
    r = await call('PATCH', `/api/admin/jobs/${jobId}`, { duties: DUTIES }, adminToken);
    check('admin PATCH updates duties', r.status === 200 && r.json.job.duties === DUTIES, JSON.stringify(r.json && r.json.job && r.json.job.duties));
    check('PATCH leaves description untouched', r.json.job.description === DESC);

    /* --- A legacy job without the fields still works --- */
    r = await call('POST', '/api/admin/jobs', {
      title: 'Legacy Role', employer: 'JobDesc Retail Group', location: 'Nairobi',
      field: 'Retail', category: 'Retail', workMode: 'onsite',
      skills: ['retail management'], roles: ['store manager'], keywords: ['retail']
    }, adminToken);
    check('job without description/duties still creates', r.status === 201 && !!r.json.job.id, JSON.stringify(r.json));

    /* --- Complete a matching seeker --- */
    const creds = { name: 'JobDesc Seeker', email: 'jobdesc.seeker@example.com', password: 'jobdesc-pass-123' };
    r = await call('POST', '/api/seeker/register', creds);
    check('seeker registers', r.status === 201, JSON.stringify(r.json));
    r = await call('POST', '/api/seeker/login', { email: creds.email, password: creds.password });
    const seekerToken = r.cookie;
    check('seeker logs in', r.status === 200 && !!seekerToken);
    r = await call('PUT', '/api/seeker/profile', {
      location: 'Nairobi', field: 'Retail', category: 'Retail',
      skills: ['retail management', 'customer service', 'stock control', 'team leadership'],
      experience: '8 years in retail management', desiredRoles: ['store manager', 'retail manager'],
      workModes: ['onsite', 'hybrid'], internPayPref: 'any', cvFileName: 'jobdesc-cv.pdf'
    }, seekerToken);
    check('profile saved', r.status === 200 && r.json.seeker.steps.profileDone === true, JSON.stringify(r.json && r.json.seeker && r.json.seeker.steps));
    r = await call('POST', '/api/seeker/verification', { docType: 'national-id', selfieRef: 'cap_selfie_1', idFrontRef: 'cap_front_1', idBackRef: 'cap_back_1' }, seekerToken);
    check('verification completes', r.status === 200 && r.json.verification.status === 'verified', JSON.stringify(r.json));
    r = await call('POST', '/api/seeker/interview/part1', {
      thread: [{ from: 'interviewer', text: 'Tell me about your experience.' }, { from: 'seeker', text: 'Eight years running retail stores.' }],
      score: 82, summary: 'Experienced retail manager.', keywords: ['retail', 'store']
    }, seekerToken);
    check('interview part 1 done', r.status === 200 && r.json.seeker.interview.part1.done === true);
    r = await call('POST', '/api/seeker/interview/part2', {
      answers: [{ question: 'Tell me about yourself.', mode: 'video', durationSec: 62, transcript: 'I manage retail teams.' }]
    }, seekerToken);
    check('interview part 2 done', r.status === 200 && r.json.seeker.interview.part2.done === true);

    /* --- The matches payload carries description + duties --- */
    r = await call('GET', '/api/seeker/matches', null, seekerToken);
    const match = (r.json.matches || []).find(m => m.id === jobId);
    check('seeker matches the job (score >= 50)', !!match && match.score >= 50, JSON.stringify(r.json.matches));
    check('match payload includes the full description', !!match && match.description === DESC, JSON.stringify(match && match.description));
    check('match payload includes the duties', !!match && match.duties === DUTIES, JSON.stringify(match && match.duties));
    const legacy = (r.json.matches || []).find(m => m.title === 'Legacy Role');
    check('legacy job match carries empty description/duties, not undefined', !!legacy && legacy.description === '' && legacy.duties === '', JSON.stringify(legacy));

    /* --- Employer intake accepts them; employer page shows them --- */
    r = await call('POST', '/api/admin/invites', { employerName: 'JobDesc Hotels', contactEmail: 'hr@jobdesc.example' }, adminToken);
    check('admin creates invite', r.status === 201 && !!r.json.token, JSON.stringify(r.json));
    const inviteToken = r.json.token;
    const EDESC = 'Front-of-house retail role in our hotel gift shops.';
    const EDUTIES = 'Serve guests\nRestock shelves daily';
    r = await call('POST', `/api/employer/${inviteToken}/intake`, {
      company: 'JobDesc Hotels', contactPerson: 'JD HR', contactEmail: 'hr@jobdesc.example',
      title: 'Retail Store Manager', location: 'Nairobi', field: 'Retail', category: 'Retail',
      workMode: 'onsite', skills: ['retail management', 'customer service', 'stock control'],
      roles: ['store manager'], keywords: ['retail'], description: EDESC, duties: EDUTIES
    });
    check('employer intake with description/duties accepted', r.status === 201, JSON.stringify(r.json));
    r = await call('GET', `/api/employer/${inviteToken}`);
    check('employer page payload shows own-job description', r.status === 200 && !!r.json.job && r.json.job.description === EDESC, JSON.stringify(r.json && r.json.job));
    check('employer page payload shows own-job duties', !!r.json.job && r.json.job.duties === EDUTIES, JSON.stringify(r.json && r.json.job));
  } finally {
    child.kill('SIGKILL');
  }
  console.log(`\nJOBDESC SUMMARY: ${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
}

main().catch(e => { console.error(e); process.exit(1); });
