'use strict';
/**
 * Focused test: registration finishes by email (Thomas, 2026-12-15).
 *
 * "Let email be sent so that one can click it to finish registration
 * and login." Accounts registered now carry emailGate: they cannot log
 * in until they click the link in the confirmation email. The Log in
 * screen offers to resend the link (a fresh token replaces the old).
 * Accounts created before the gate (no emailGate flag) keep logging in
 * exactly as before — nobody already on the platform is locked out.
 */
const { spawn } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { hashPassword } = require('../src/security');

const PORT = 4198;
const BASE = `http://127.0.0.1:${PORT}`;
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mw-gate-'));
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
function mails() {
  try { return fs.readFileSync(MAIL, 'utf8').trim().split('\n').filter(Boolean).map(l => JSON.parse(l)); }
  catch (e) { return []; }
}
function verifyTokenFor(email) {
  const mine = mails().filter(m => m.to === email && /#verify=/.test(m.text || ''));
  if (!mine.length) return null;
  const m = (mine[mine.length - 1].text || '').match(/#verify=([A-Za-z0-9_-]+)/);
  return m ? m[1] : null;
}

async function main() {
  /* A pre-gate account, written straight into the data file the way
     accounts looked before 2026-12-15: no emailGate flag at all. */
  const legacy = {
    id: 'seeker_legacy1', name: 'Legacy User', email: 'legacy@example.com', phone: '0712345678',
    passwordHash: hashPassword('legacy-pass-1'), createdAt: '2026-12-13T10:00:00.000Z',
    emailVerified: false, emailVerifiedAt: null, emailVerifyTokenHash: null, emailVerifyExpiresAt: null,
    followUpSentAt: null,
    verification: { status: 'unverified', docType: null, selfieRef: null, idFrontRef: null, idBackRef: null, submittedAt: null },
    profile: { location: '', field: '', category: '', pathways: [], skills: [], experience: '', desiredRoles: [], workModes: ['remote', 'hybrid', 'onsite'], internPayPref: 'any', jobTypePref: 'any', cvFileName: '', cvText: '', cvStorageId: '', documents: [] },
    interview: { keywords: [], part1: { done: false, thread: [], score: null, summary: '', completedAt: null }, part2: { done: false, answers: [], completedAt: null } }
  };
  fs.writeFileSync(DATA_FILE, JSON.stringify({ seekers: [legacy] }));

  const server = spawn(process.execPath, ['server.js'], {
    cwd: path.join(__dirname, '..'),
    env: { ...process.env, PORT: String(PORT), DATA_FILE, ADMIN_PASSWORD: ADMIN_PW, API_RATE_MAX: '1000', CREDENTIAL_RATE_MAX: '200', MPESA_CONSUMER_KEY: '', MPESA_CONSUMER_SECRET: '', MPESA_PASSKEY: '', FACE_VERIFY_PROVIDER: '', MAIL_CAPTURE_FILE: MAIL, SMTP_HOST: '', SMTP_USER: '', SMTP_PASS: '', ZOHO_CLIENT_ID: '', ZOHO_CLIENT_SECRET: '', ZOHO_REFRESH_TOKEN: '', ZOHO_MAIL_ACCOUNT_ID: '', ZOHO_ACCOUNTS_URL: '', ZOHO_MAIL_API_BASE: '' },
    stdio: 'ignore'
  });
  try {
    check('server boots', await waitUp());

    /* ---------- The gate: register → blocked → click → in ---------- */
    const EA = 'gated@example.com', PA = 'gated' + '-pass-1';
    const reg = await call('POST', '/api/seeker/register', { name: 'Gated User', email: EA, phone: '0712345678', password: PA });
    check('register succeeds', reg.status === 201, 'status ' + reg.status);
    check('register message points to the email link', /click the link in your email/i.test((reg.json || {}).message || ''));
    await sleep(300);
    const mail = mails().find(m => m.to === EA && /#verify=/.test(m.text || ''));
    check('confirmation email was sent', !!mail);
    check('email no longer calls verification optional', !!mail && !/optional/i.test(mail.text), mail ? mail.subject : 'no mail');
    const blocked = await call('POST', '/api/seeker/login', { email: EA, password: PA });
    check('login before the click is refused', blocked.status === 403, 'status ' + blocked.status);
    check('refusal carries the email_unverified code', !!blocked.json && blocked.json.code === 'email_unverified');
    check('refusal explains the email step', /finish registering/i.test((blocked.json || {}).error || ''));
    const wrongPw = await call('POST', '/api/seeker/login', { email: EA, password: 'wrong-password' });
    check('wrong password still reads as a plain 401', wrongPw.status === 401, 'status ' + wrongPw.status);
    const token = verifyTokenFor(EA);
    check('the email carries a usable token', !!token);
    const ver = await call('POST', '/api/auth/verify-email', { token });
    check('clicking the link verifies the email', ver.status === 200, 'status ' + ver.status);
    const inNow = await call('POST', '/api/seeker/login', { email: EA, password: PA });
    check('login works after the click', inNow.status === 200 && !!inNow.cookie, 'status ' + inNow.status);
    const again = await call('POST', '/api/auth/verify-email', { token });
    check('the link is single-use', again.status === 400, 'status ' + again.status);

    /* ---------- Resend: fresh link, old link dies ---------- */
    const EB = 'resend@example.com', PB = 'resend' + '-pass-1';
    await call('POST', '/api/seeker/register', { name: 'Resend User', email: EB, phone: '0712345678', password: PB });
    await sleep(300);
    const firstToken = verifyTokenFor(EB);
    const resend = await call('POST', '/api/auth/resend-verification', { email: EB });
    check('resend answers 200', resend.status === 200, 'status ' + resend.status);
    await sleep(300);
    const secondToken = verifyTokenFor(EB);
    check('resend emailed a fresh, different link', !!secondToken && secondToken !== firstToken);
    const oldDead = await call('POST', '/api/auth/verify-email', { token: firstToken });
    check('the old link no longer works', oldDead.status === 400, 'status ' + oldDead.status);
    const newWorks = await call('POST', '/api/auth/verify-email', { token: secondToken });
    check('the new link works', newWorks.status === 200, 'status ' + newWorks.status);
    const bIn = await call('POST', '/api/seeker/login', { email: EB, password: PB });
    check('the resent user can log in', bIn.status === 200, 'status ' + bIn.status);
    const before = mails().length;
    const ghost = await call('POST', '/api/auth/resend-verification', { email: 'nobody@example.com' });
    check('resend for an unknown email still answers 200', ghost.status === 200, 'status ' + ghost.status);
    await sleep(300);
    check('…and sends nothing', mails().length === before);

    /* ---------- Grandfathering: pre-gate accounts are untouched ---------- */
    const legacyIn = await call('POST', '/api/seeker/login', { email: 'legacy@example.com', password: 'legacy-pass-1' });
    check('a pre-gate account logs in without email verification', legacyIn.status === 200 && !!legacyIn.cookie, 'status ' + legacyIn.status);

    /* ---------- The page: register → login refusal → resend button ---------- */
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
      }
    });
    const { window } = dom;
    const ev = expr => window.eval(expr);
    for (let i = 0; i < 80 && !ev('window.__mwServerMode === true'); i++) await sleep(250);
    check('page boots in server mode', ev('window.__mwServerMode === true') === true);
    const setVal = (id, v) => ev(`document.getElementById("${id}").value = ${JSON.stringify(v)}`);
    const submit = id => ev(`document.getElementById("${id}").dispatchEvent(new window.Event("submit", { bubbles: true, cancelable: true }))`);
    const msgOf = id => ev(`document.getElementById("${id}").textContent`) || '';

    setVal('regName', 'Page User'); setVal('regEmail', 'page.user@example.com');
    if (ev('!!document.getElementById("regPhone")')) setVal('regPhone', '0712345678');
    setVal('regPassword', 'page-pass-123'); setVal('regPassword2', 'page-pass-123');
    submit('registerForm');
    for (let i = 0; i < 40 && !/finish registering/i.test(msgOf('loginMsg')); i++) await sleep(250);
    check('page register message points to the email link', /emailed you a link to finish registering/i.test(msgOf('loginMsg')), msgOf('loginMsg').slice(0, 80));
    setVal('loginPassword', 'page-pass-123');
    submit('loginForm');
    for (let i = 0; i < 40 && !/finish registering first/i.test(msgOf('loginMsg')); i++) await sleep(250);
    check('page login refusal explains the email step', /finish registering first/i.test(msgOf('loginMsg')), msgOf('loginMsg').slice(0, 80));
    check('resend button appears on the refusal', ev('!document.getElementById("loginResendBtn").classList.contains("hidden")') === true);
    ev('document.getElementById("loginResendBtn").click()');
    for (let i = 0; i < 40 && !/sent the confirmation email again/i.test(msgOf('loginMsg')); i++) await sleep(250);
    check('resend click confirms a fresh email', /sent the confirmation email again/i.test(msgOf('loginMsg')), msgOf('loginMsg').slice(0, 80));
    check('the emailed page link verifies', !!verifyTokenFor('page.user@example.com'));
    window.close();
  } finally {
    server.kill('SIGKILL');
  }
  console.log(`\nEMAIL-GATE SUMMARY: ${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
}

main().catch(e => { console.error('ERROR', e); process.exit(1); });
