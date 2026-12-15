'use strict';
/**
 * Focused test: the page→server sync bridges (audit, Thomas 2026-12-15).
 *
 * The whole-website audit found two more calls of the same dead class
 * as the Part 1/Part 2 edit syncs: index.html called syncProfileDocs()
 * (document add/remove, CV file handling) and syncJobApplication()
 * (applying to a no-interview job) behind `typeof` guards — but both
 * live inside api.js's IIFE, so the calls silently never fired. A
 * no-interview application could vanish at the next login, and an
 * added document could be wiped by the next hydrate. api.js now
 * exposes window.mwSyncProfileDocs / window.mwSyncJobApplication, the
 * page calls those, and the login catch-up also pushes device-only
 * documents and applications the server lacks.
 */
const { spawn } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

const PORT = 4200;
const BASE = `http://127.0.0.1:${PORT}`;
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mw-bridges-'));
const DATA_FILE = path.join(tmpDir, 'db.json');
const MAIL = path.join(tmpDir, 'mail.log');
const ADMIN_PW = 'foc' + 'used-admin-1';

let passed = 0, failed = 0;
function check(name, cond, extra) {
  if (cond) { passed++; console.log(`PASS  ${name}`); }
  else { failed++; console.log(`FAIL  ${name}${extra ? ' — ' + extra : ''}`); }
}
const sleep = ms => new Promise(r => setTimeout(r, ms));

async function call(method, url, body, cookie) {
  const res = await fetch(BASE + url, {
    method,
    headers: { 'Content-Type': 'application/json', ...(cookie ? { Cookie: cookie } : {}) },
    body: body ? JSON.stringify(body) : undefined
  });
  let json = null;
  try { json = await res.json(); } catch (e) { /* no body */ }
  const setCookies = res.headers.getSetCookie ? res.headers.getSetCookie() : [];
  const mw = setCookies.find(c => c.startsWith('mw_session='));
  return { status: res.status, json, cookie: mw ? mw.split(';')[0] : cookie };
}
async function waitUp() {
  for (let i = 0; i < 50; i++) {
    try { const r = await fetch(BASE + '/'); if (r.status === 200) return true; } catch (e) { /* not yet */ }
    await sleep(200);
  }
  return false;
}
let ADMIN = null;
async function adminCookie() {
  if (!ADMIN) ADMIN = await call('POST', '/api/admin/login', { password: ADMIN_PW });
  return ADMIN.cookie;
}
async function makeVerifiedSeeker(email, password) {
  await call('POST', '/api/seeker/register', { name: 'Bridge Seeker', email, phone: '0712345678', password });
  const login = await call('POST', '/api/seeker/login', { email, password });
  await call('POST', '/api/seeker/verification', { docType: 'national-id', selfieRef: 'fallback', idFrontRef: 'fallback', idBackRef: 'fallback' }, login.cookie);
  const list = await call('GET', '/api/admin/seekers', null, await adminCookie());
  const rec = (list.json.seekers || []).find(s => s.email === email);
  await call('POST', `/api/admin/seekers/${rec.id}/decide-verification`, { decision: 'approve' }, await adminCookie());
  return { id: rec.id, login };
}
async function adminApps() {
  const r = await call('GET', '/api/admin/applications', null, await adminCookie());
  return (r.json && r.json.applications) || [];
}
function hasApp(apps, seekerId, jobId) {
  return apps.some(x => x.applicant && x.applicant.id === seekerId && x.job && x.job.id === jobId);
}
/* Applying requires a real match (score 50+), so the fixture seekers
   complete Step 4 with a profile that genuinely matches the job. */
async function completeStep4(login) {
  await call('PUT', '/api/seeker/profile', {
    location: 'Nairobi', field: 'Retail & Sales', category: 'Retail & Sales',
    skills: ['customer service', 'retail'], experience: '2 years in retail',
    desiredRoles: ['store assistant'], workModes: ['onsite'], internPayPref: 'any', cvFileName: 'cv.pdf'
  }, login.cookie);
  await call('POST', '/api/seeker/interview/part1', {
    thread: [{ from: 'interviewer', text: 'Tell me about your experience.' }, { from: 'seeker', text: 'Two years in retail customer service and stock work.' }]
  }, login.cookie);
  await call('POST', '/api/seeker/interview/part2', {
    answers: [{ question: 'Tell me about yourself.', mode: 'typed', durationSec: 30, transcript: 'Retail assistant.' }]
  }, login.cookie);
}
/* All progress reads go through the ADMIN lists: logging in as the
   seeker from the test would kill the page's session (sessions are
   single per account) and break the very sync being measured. */
async function adminSeeker(id) {
  const r = await call('GET', '/api/admin/seekers', null, await adminCookie());
  return ((r.json && r.json.seekers) || []).find(x => x.id === id) || null;
}

async function main() {
  const server = spawn(process.execPath, ['server.js'], {
    cwd: path.join(__dirname, '..'),
    env: { ...process.env, PORT: String(PORT), DATA_FILE, ADMIN_PASSWORD: ADMIN_PW, MW_EMAIL_GATE: 'off', API_RATE_MAX: '1000', CREDENTIAL_RATE_MAX: '200', MPESA_CONSUMER_KEY: '', MPESA_CONSUMER_SECRET: '', MPESA_PASSKEY: '', FACE_VERIFY_PROVIDER: '', MAIL_CAPTURE_FILE: MAIL, SMTP_HOST: '', SMTP_USER: '', SMTP_PASS: '', ZOHO_CLIENT_ID: '', ZOHO_CLIENT_SECRET: '', ZOHO_REFRESH_TOKEN: '', ZOHO_MAIL_ACCOUNT_ID: '', ZOHO_ACCOUNTS_URL: '', ZOHO_MAIL_API_BASE: '' },
    stdio: 'ignore'
  });
  try {
    check('server boots', await waitUp());

    const job = await call('POST', '/api/admin/jobs', {
      title: 'Store Assistant', employer: 'Bridge Shop', location: 'Nairobi', field: 'Retail & Sales', category: 'Retail & Sales',
      workMode: 'onsite', skills: ['customer service'], roles: ['store assistant'], keywords: ['retail'], interviewRequired: false
    }, await adminCookie());
    const JOB_ID = job.json && job.json.job && job.json.job.id;
    check('no-interview job created', !!JOB_ID, JSON.stringify(job.json).slice(0, 120));

    const EA = 'bridge.a@example.com', PA = 'bridge' + '-a-1234';
    const a = await makeVerifiedSeeker(EA, PA);
    await completeStep4(a.login);

    let JSDOM;
    try { ({ JSDOM } = require('/home/hatch/workspace/mw-tests/node_modules/jsdom')); }
    catch (e) { console.log('SKIP  jsdom not available — DOM test not run'); return; }
    const page = await (await fetch(BASE + '/')).text();
    const dom = new JSDOM(page, {
      url: BASE + '/', runScripts: 'dangerously', resources: 'usable', pretendToBeVisual: true,
      beforeParse(window) {
        window.fetch = (url, opts) => fetch(new URL(url, BASE).href, opts);
        window.IntersectionObserver = class { observe() {} unobserve() {} disconnect() {} };
        if (window.Element && window.Element.prototype) window.Element.prototype.scrollIntoView = function () {};
        window.scrollTo = function () {};
        window.alert = function () {};
      }
    });
    const { window } = dom;
    const ev = expr => window.eval(expr);
    for (let i = 0; i < 80 && !ev('window.__mwServerMode === true'); i++) await sleep(250);
    check('page boots in server mode', ev('window.__mwServerMode === true') === true);
    check('mwSyncProfileDocs bridge exists', ev('typeof window.mwSyncProfileDocs') === 'function');
    check('mwSyncJobApplication bridge exists', ev('typeof window.mwSyncJobApplication') === 'function');

    const setVal = (id, v) => ev(`document.getElementById("${id}").value = ${JSON.stringify(v)}`);
    const submit = id => ev(`document.getElementById("${id}").dispatchEvent(new window.Event("submit", { bubbles: true, cancelable: true }))`);
    setVal('loginEmail', EA); setVal('loginPassword', PA); submit('loginForm');
    for (let i = 0; i < 60 && ev('state && state.account && state.account.email') !== EA; i++) await sleep(250);
    check('seeker A logs in through the real form', ev('state && state.account && state.account.email') === EA);

    /* Document add through the real button → bridge → server. */
    setVal('docTitle', 'Bridge Certificate');
    ev('document.getElementById("docAddBtn").click()');
    let recA = null;
    for (let i = 0; i < 40; i++) {
      await sleep(250);
      recA = await adminSeeker(a.id);
      if (recA && recA.profile && (recA.profile.documents || []).some(d => d.title === 'Bridge Certificate')) break;
    }
    check('document added on the page reaches the server', !!recA && (recA.profile.documents || []).some(d => d.title === 'Bridge Certificate'),
      recA ? JSON.stringify((recA.profile || {}).documents || []) : 'no record');

    /* No-interview application sync through the bridge. */
    ev(`state.applications = state.applications || []; state.applications.push({ jobId: ${JSON.stringify(JOB_ID)}, title: 'Store Assistant', company: 'Bridge Shop', location: 'Nairobi', status: 'In Review', answers: [], flags: [], unanswered: [], questions: [], noInterview: true, documentsProvided: [], date: 'today' }); save();`);
    ev(`window.mwSyncJobApplication(${JSON.stringify(JOB_ID)})`);
    let apps = [];
    for (let i = 0; i < 40; i++) { await sleep(250); apps = await adminApps(); if (hasApp(apps, a.id, JOB_ID)) break; }
    check('no-interview application reaches the server', hasApp(apps, a.id, JOB_ID),
      JSON.stringify(apps.map(x => [x.job && x.job.id, x.applicant && x.applicant.id])));

    /* Catch-up: seeker B's device-only document + application ride the
       re-login push. */
    const EB = 'bridge.b@example.com', PB = 'bridge' + '-b-1234';
    const b = await makeVerifiedSeeker(EB, PB);
    await completeStep4(b.login);
    setVal('loginEmail', EB); setVal('loginPassword', PB); submit('loginForm');
    for (let i = 0; i < 60 && ev('state && state.account && state.account.email') !== EB; i++) await sleep(250);
    check('seeker B logs in through the real form', ev('state && state.account && state.account.email') === EB);
    ev(`state.documents = [{ type: 'certificate', title: 'B Device Cert', fileName: '' }]; state.applications = [{ jobId: ${JSON.stringify(JOB_ID)}, title: 'Store Assistant', company: 'Bridge Shop', location: 'Nairobi', status: 'In Review', answers: [], flags: [], unanswered: [], questions: [], noInterview: true, documentsProvided: [], date: 'today' }]; save();`);
    submit('loginForm'); // re-login: pushLocalIfAhead runs before hydrate
    let bOk = false;
    for (let i = 0; i < 48; i++) {
      await sleep(250);
      apps = await adminApps();
      const recB = await adminSeeker(b.id);
      const docOk = !!recB && (recB.profile.documents || []).some(d => d.title === 'B Device Cert');
      const appOk = hasApp(apps, b.id, JOB_ID);
      if (docOk && appOk) { bOk = true; break; }
    }
    check('catch-up pushes device-only document AND application on re-login', bOk);
    window.close();
  } finally {
    server.kill('SIGKILL');
  }
  console.log(`\nSYNC-BRIDGES SUMMARY: ${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
}

main().catch(e => { console.error('ERROR', e); process.exit(1); });
