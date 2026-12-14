'use strict';
/**
 * Focused test: the seeker verification Submit button (Thomas, 2026-12-15).
 *
 * Two regressions from the night Thomas tested the live flow on his phone:
 *   1. renderVerify hid the QR panel + camera button for real accounts
 *      (server status 'unverified' vs the demo's 'none').
 *   2. Tapping "Submit — verify me now" did nothing: api.js gated the
 *      server POST on the demo submitVerification's return value, but in
 *      server mode setVerificationFor is the admin stub and returns
 *      undefined — so the submission never reached the server.
 *
 * Drives the REAL page in jsdom (same harness pattern as smoke-ui):
 * register via API, log in through the page's own form, then call the
 * page's submitVerification with fallback captures and assert the
 * server record lands in pending_review.
 */
const { spawn } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

const PORT = 4196;
const BASE = `http://127.0.0.1:${PORT}`;
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mw-vsubmit-'));
const DATA_FILE = path.join(tmpDir, 'db.json');
const MAIL = path.join(tmpDir, 'mail.log');
const EMAIL = 'verify.submit@example.com';
const PASSWORD = 'verify' + '-submit-1';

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

async function main() {
  const server = spawn(process.execPath, ['server.js'], {
    cwd: path.join(__dirname, '..'),
    env: { ...process.env, PORT: String(PORT), DATA_FILE, ADMIN_PASSWORD: 'foc' + 'used-admin-1', MW_EMAIL_GATE: 'off', API_RATE_MAX: '1000', CREDENTIAL_RATE_MAX: '200', MPESA_CONSUMER_KEY: '', MPESA_CONSUMER_SECRET: '', MPESA_PASSKEY: '', FACE_VERIFY_PROVIDER: '', MAIL_CAPTURE_FILE: MAIL, SMTP_HOST: '', SMTP_USER: '', SMTP_PASS: '', ZOHO_CLIENT_ID: '', ZOHO_CLIENT_SECRET: '', ZOHO_REFRESH_TOKEN: '', ZOHO_MAIL_ACCOUNT_ID: '', ZOHO_ACCOUNTS_URL: '', ZOHO_MAIL_API_BASE: '' },
    stdio: 'ignore'
  });
  try {
    check('server boots', await waitUp());
    let r = await call('POST', '/api/seeker/register', { name: 'Verify Submit', email: EMAIL, phone: '0712345678', password: PASSWORD });
    check('seeker registers', r.status === 200 || r.status === 201, 'status ' + r.status);

    let JSDOM;
    try { ({ JSDOM } = require('/home/hatch/workspace/mw-tests/node_modules/jsdom')); }
    catch (e) { console.log('SKIP  jsdom not available — DOM test not run'); return; }
    const page = await (await fetch(BASE + '/')).text();
    const dom = new JSDOM(page, {
      url: BASE + '/',
      runScripts: 'dangerously',
      resources: 'usable',
      pretendToBeVisual: true,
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

    ev(`document.getElementById("loginEmail").value = "${EMAIL}"`);
    ev(`document.getElementById("loginPassword").value = "${PASSWORD}"`);
    ev('document.getElementById("loginForm").dispatchEvent(new window.Event("submit", { bubbles: true, cancelable: true }))');
    for (let i = 0; i < 80; i++) {
      await sleep(250);
      if (ev('state && state.account && state.account.email') === EMAIL) break;
    }
    check('seeker logs in through the real form', ev('state && state.account && state.account.email') === EMAIL);
    check('fresh account verification status is unverified', ev('verifyStatus()') === 'unverified', String(ev('verifyStatus()')));

    /* Regression 1: the capture UI must be visible for 'unverified'. */
    const qrVisible = ev('renderVerify(); !document.getElementById("qrPanel").classList.contains("hidden")');
    const devVisible = ev('!document.getElementById("useDeviceBtn").classList.contains("hidden")');
    check('QR panel visible for an unverified account', qrVisible === true);
    check('device-camera button visible for an unverified account', devVisible === true);

    /* Regression 2: the submit must reach the server. */
    const ret = ev(`submitVerification("${EMAIL}", { idType: "National ID", face: "fallback", front: "fallback", back: "fallback", faceFb: true, frontFb: true, backFb: true })`);
    check('submitVerification returns success', ret === true, String(ret));

    let status = null;
    for (let i = 0; i < 30; i++) {
      await sleep(300);
      const login = await call('POST', '/api/seeker/login', { email: EMAIL, password: PASSWORD });
      const me = await call('GET', '/api/seeker/me', null, login.cookie);
      status = me.json && me.json.seeker && me.json.seeker.verification && me.json.seeker.verification.status;
      if (status === 'pending_review') break;
    }
    check('server record lands in pending_review', status === 'pending_review', String(status));

    for (let i = 0; i < 30 && ev('verifyStatus()') !== 'pending_review'; i++) await sleep(300);
    check('page status refreshes to pending_review', ev('verifyStatus()') === 'pending_review', String(ev('verifyStatus()')));
    check('page shows the submitted message', /Verification submitted/.test(ev('document.getElementById("verifyStatus").textContent') || ''));

    /* Thomas, 2026-12-15 (second complaint): real photos must REACH the
     * server (not hash references) and NOBODY is verified until a human
     * gives the okay — reject sends the seeker back to submit again. */
    const adminLogin = await call('POST', '/api/admin/login', { password: 'foc' + 'used-admin-1' });
    check('admin login for the decision flow', adminLogin.status === 200 && !!adminLogin.cookie, 'status ' + adminLogin.status);
    const e2 = 'verify.photos@example.com';
    await call('POST', '/api/seeker/register', { name: 'Photo Seeker', email: e2, phone: '0712345678', password: 'photo' + '-seeker-1' });
    const login2 = await call('POST', '/api/seeker/login', { email: e2, password: 'photo' + '-seeker-1' });
    const id2 = login2.json.seeker.id;
    const img = 'data:image/jpeg;base64,/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAP//////////////////////////////////////////////////////////////////////////////////////2wBDAf//////////////////////////////////////////////////////////////////////////////////////wAARCAABAAEDASIAAhEBAxEB/8QAFAABAAAAAAAAAAAAAAAAAAAACf/EABQQAQAAAAAAAAAAAAAAAAAAAAD/xAAUAQEAAAAAAAAAAAAAAAAAAAAA/8QAFBEBAAAAAAAAAAAAAAAAAAAAAP/aAAwDAQACEQMRAD8AvwEf/9k=';
    let r2 = await call('POST', '/api/seeker/verification', { docType: 'passport', selfieRef: img, idFrontRef: img }, login2.cookie);
    check('real-photo submission also waits in pending_review', r2.status === 200 && r2.json.verification.status === 'pending_review', JSON.stringify(r2.json));
    check('the photo itself is stored, not a reference', typeof r2.json.verification.selfieRef === 'string' && r2.json.verification.selfieRef.indexOf('data:image/jpeg') === 0, String(r2.json.verification.selfieRef).slice(0, 40));
    r2 = await call('POST', '/api/admin/seekers/' + id2 + '/decide-verification', { decision: 'reject' }, adminLogin.cookie);
    check('admin reject marks the submission rejected', r2.status === 200 && r2.json.verification.status === 'rejected', JSON.stringify(r2.json));
    r2 = await call('POST', '/api/seeker/verification', { docType: 'passport', selfieRef: img, idFrontRef: img }, login2.cookie);
    check('a rejected seeker can submit again (pending_review)', r2.status === 200 && r2.json.verification.status === 'pending_review', JSON.stringify(r2.json));
    r2 = await call('POST', '/api/admin/seekers/' + id2 + '/decide-verification', { decision: 'approve' }, adminLogin.cookie);
    check('admin approve then verifies the seeker', r2.status === 200 && r2.json.verification.status === 'verified' && !!r2.json.verification.decidedAt, JSON.stringify(r2.json));
  } finally {
    server.kill('SIGTERM');
    try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch (e) {}
  }
  console.log(`\nFOCUSED-VERIFY-SUBMIT SUMMARY: ${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
}
main().catch(e => { console.error(e); process.exit(1); });
