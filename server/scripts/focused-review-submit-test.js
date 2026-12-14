'use strict';
/**
 * Focused test: Part 2 review + explicit Submit, and the login catch-up
 * that rescues work saved only on the device (Thomas, 2026-12-15).
 *
 * Gladys's real session exposed both: her profile save was rejected by
 * the API rate limit (the verify screen polled /me every 4s and burned
 * the whole budget) and the page still showed everything as done, while
 * the server record stayed empty. So now:
 *   - Part 2 ends on a REVIEW screen (question on top, answer below,
 *     restart any answer) and completes only when the seeker taps
 *     Submit — enabled once all questions are answered.
 *   - On login / session restore, finished local work the server lacks
 *     is pushed up BEFORE the server copy is read back down.
 */
const { spawn } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

const PORT = 4197;
const BASE = `http://127.0.0.1:${PORT}`;
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mw-review-'));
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
/* Reading progress through the ADMIN list never disturbs the seeker's
   own session (logins are single-session per account, so a test-side
   seeker login would log the page out). */
async function adminSteps(email) {
  const list = await call('GET', '/api/admin/seekers', null, await adminCookie());
  const rec = (list.json.seekers || []).find(s => s.email === email);
  return rec && rec.interview ? rec.interview : {};
}
async function makeVerifiedSeeker(email, password) {
  await call('POST', '/api/seeker/register', { name: 'Review Seeker', email, phone: '0712345678', password });
  const login = await call('POST', '/api/seeker/login', { email, password });
  await call('POST', '/api/seeker/verification', { docType: 'national-id', selfieRef: 'fallback', idFrontRef: 'fallback', idBackRef: 'fallback' }, login.cookie);
  const list = await call('GET', '/api/admin/seekers', null, await adminCookie());
  const rec = (list.json.seekers || []).find(s => s.email === email);
  const dec = await call('POST', `/api/admin/seekers/${rec.id}/decide-verification`, { decision: 'approve' }, await adminCookie());
  return { login, id: rec.id, decided: dec.status };
}
async function stepsFor(email, password) {
  const login = await call('POST', '/api/seeker/login', { email, password });
  const me = await call('GET', '/api/seeker/me', null, login.cookie);
  return me.json.seeker.steps;
}

async function main() {
  const server = spawn(process.execPath, ['server.js'], {
    cwd: path.join(__dirname, '..'),
    env: { ...process.env, PORT: String(PORT), DATA_FILE, ADMIN_PASSWORD: ADMIN_PW, MW_EMAIL_GATE: 'off', API_RATE_MAX: '1000', CREDENTIAL_RATE_MAX: '200', MPESA_CONSUMER_KEY: '', MPESA_CONSUMER_SECRET: '', MPESA_PASSKEY: '', FACE_VERIFY_PROVIDER: '', MAIL_CAPTURE_FILE: MAIL, SMTP_HOST: '', SMTP_USER: '', SMTP_PASS: '', ZOHO_CLIENT_ID: '', ZOHO_CLIENT_SECRET: '', ZOHO_REFRESH_TOKEN: '', ZOHO_MAIL_ACCOUNT_ID: '', ZOHO_ACCOUNTS_URL: '', ZOHO_MAIL_API_BASE: '' },
    stdio: 'ignore'
  });
  try {
    check('server boots', await waitUp());

    let JSDOM;
    try { ({ JSDOM } = require('/home/hatch/workspace/mw-tests/node_modules/jsdom')); }
    catch (e) { console.log('SKIP  jsdom not available — DOM test not run'); return; }

    /* ---------- Seeker A: the review + submit flow ---------- */
    const EA = 'review.flow@example.com', PA = 'review' + '-flow-1';
    const a = await makeVerifiedSeeker(EA, PA);
    check('seeker A verified by an admin decision', a.decided === 200);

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
    ev(`document.getElementById("loginEmail").value = "${EA}"`);
    ev(`document.getElementById("loginPassword").value = "${PA}"`);
    ev('document.getElementById("loginForm").dispatchEvent(new window.Event("submit", { bubbles: true, cancelable: true }))');
    for (let i = 0; i < 80; i++) { await sleep(250); if (ev('state && state.account && state.account.email') === EA) break; }
    check('seeker A logs in through the real form', ev('state && state.account && state.account.email') === EA);
    check('seeker A workspace unlocked (verified)', ev('isVerified()') === true);

    /* Part 1 marked complete locally (the chat drive is covered by the
       engine's own behaviour; here we test Part 2's completion rule). */
    ev(`state.intro = { questions: ["Tell me about yourself"], answers: ["I am a retail team leader with four years of experience."], thread: [], score: 70, summary: "Summary.", topics: [], done: true, video: null }; save();`);
    check('Part 1 reads done', ev('introPart1Done()') === true);
    /* Part 1's completed view carries its own Retake button, beside the
       answers — the same place Part 2 keeps its restart controls. */
    ev('renderIntro()');
    check('completed Part 1 view shows a Retake Part 1 button', ev('!!document.getElementById("introRetakeBtn")') === true);
    ev('window.confirm = () => true');
    try { ev('document.getElementById("introRetakeBtn").click()'); } catch (e) { /* engine start may throw in jsdom */ }
    for (let i = 0; i < 20 && ev('introPart1Done()') !== false; i++) await sleep(250);
    check('retake clears the completed Part 1', ev('introPart1Done()') === false);
    /* Restore the completed Part 1 for the Part 2 flow below. */
    ev(`state.intro = { questions: ["Tell me about yourself"], answers: ["I am a retail team leader with four years of experience."], thread: [], score: 70, summary: "Summary.", topics: [], done: true, video: null }; save();`);
    check('Part 1 restored done for the Part 2 flow', ev('introPart1Done()') === true);
    /* In the real flow Part 1 reaches the server when the conversation
       finishes; here the page's sync bridge stands in for that. */
    ev('window.mwSyncPart1()');
    let sta = {};
    for (let i = 0; i < 40; i++) { await sleep(250); sta = await adminSteps(EA); if (sta.part1Done) break; }
    check('Part 1 syncs to the server through the page bridge', sta.part1Done === true);

    for (let k = 0; k < 5; k++) {
      ev(`keepVideoAnswer("typed", null, "My typed answer number ${k + 1} with enough detail.", "")`);
      ev('afterVideoAnswer()');
    }
    check('five answers kept but Part 2 NOT complete before submit', ev('videoDone()') === false);
    check('review screen shows after the last answer', /Review your answers/.test(ev('document.getElementById("videoBody").textContent') || ''));
    check('review lists question on top with the answer below', (() => {
      const t = ev('document.getElementById("videoBody").textContent') || '';
      const qi = t.indexOf('Q1.'); const ai = t.indexOf('My typed answer number 1');
      return qi >= 0 && ai > qi;
    })());
    check('submit button present and enabled once all answered', ev('!!document.getElementById("vSubmitBtn") && !document.getElementById("vSubmitBtn").disabled') === true);
    let st = await adminSteps(EA);
    check('server has no Part 2 before submit', st.part2Done === false);

    ev('document.getElementById("vSubmitBtn").click()');
    for (let i = 0; i < 40; i++) { await sleep(250); st = await adminSteps(EA); if (st.part2Done) break; }
    check('server records Part 2 after submit', st.part2Done === true);
    check('page shows Part 2 complete after submit', ev('videoDone()') === true);

    /* Review with answers missing: submit stays disabled. */
    ev('retakeVideo()');
    ev('keepVideoAnswer("typed", null, "Only answer one.", ""); afterVideoAnswer()');
    ev('keepVideoAnswer("typed", null, "Only answer two.", ""); afterVideoAnswer()');
    ev('vReviewing = true; renderVideo()');
    check('partial review shows the answered count', /2 of 5 questions answered/.test(ev('document.getElementById("videoBody").textContent') || ''));
    check('submit disabled until all questions are answered', ev('!!document.getElementById("vSubmitBtn") && document.getElementById("vSubmitBtn").disabled') === true);
    check('unanswered questions are shown as not answered yet', /Not answered yet/.test(ev('document.getElementById("videoBody").textContent') || ''));
    window.close();

    /* ---------- Seeker B: login catch-up rescues device-only work ---------- */
    const EB = 'catch.up@example.com', PB = 'catch' + '-up-111';
    await makeVerifiedSeeker(EB, PB);
    const page2 = await (await fetch(BASE + '/')).text();
    const dom2 = new JSDOM(page2, {
      url: BASE + '/', runScripts: 'dangerously', resources: 'usable', pretendToBeVisual: true,
      beforeParse(window) {
        window.fetch = (url, opts) => fetch(new URL(url, BASE).href, opts);
        window.IntersectionObserver = class { observe() {} unobserve() {} disconnect() {} };
        if (window.Element && window.Element.prototype) window.Element.prototype.scrollIntoView = function () {};
        window.scrollTo = function () {};
      }
    });
    const w2 = dom2.window;
    const ev2 = expr => w2.eval(expr);
    for (let i = 0; i < 80 && !ev2('window.__mwServerMode === true'); i++) await sleep(250);
    ev2(`document.getElementById("loginEmail").value = "${EB}"`);
    ev2(`document.getElementById("loginPassword").value = "${PB}"`);
    ev2('document.getElementById("loginForm").dispatchEvent(new window.Event("submit", { bubbles: true, cancelable: true }))');
    for (let i = 0; i < 80; i++) { await sleep(250); if (ev2('state && state.account && state.account.email') === EB) break; }
    check('seeker B logs in', ev2('state && state.account && state.account.email') === EB);
    let stb = await adminSteps(EB);
    check('seeker B server starts with no interview', stb.part1Done === false && stb.part2Done === false);

    /* Simulate work finished on this device whose saves never landed:
       a filled profile, a done Part 1 and a done Part 2, all local. */
    ev2(`state.profile = { name: "Catch Up", email: "${EB}", location: "Nakuru (Rift Valley)", field: "Retail & Sales", skills: "Customer service", experience: "Two years in retail.", roles: "Shop assistant", pathways: [], internPayPref: "any", jobTypePref: "any", workModes: ["remote", "hybrid", "onsite"] };`);
    ev2(`state.intro = { questions: ["Tell me about yourself"], answers: ["I work in retail and I lead a small team every day."], thread: [], score: 66, summary: "Local summary.", topics: [], done: true, video: { answers: [1,2,3,4,5].map(function (i) { return { q: i - 1, question: "Question " + i, mode: "typed", duration: null, at: new Date().toISOString(), text: "Local answer " + i, transcript: "" }; }), done: true, completedAt: new Date().toISOString() } }; save();`);
    /* Log in again through the real form: the catch-up must push first. */
    ev2(`document.getElementById("loginEmail").value = "${EB}"`);
    ev2(`document.getElementById("loginPassword").value = "${PB}"`);
    ev2('document.getElementById("loginForm").dispatchEvent(new window.Event("submit", { bubbles: true, cancelable: true }))');
    for (let i = 0; i < 60; i++) { await sleep(250); stb = await adminSteps(EB); if (stb.part1Done && stb.part2Done) break; }
    check('catch-up pushes local Part 1 to the server on login', stb.part1Done === true);
    check('catch-up pushes local Part 2 to the server on login', stb.part2Done === true);
    const loginB = await call('POST', '/api/seeker/login', { email: EB, password: PB });
    const meB = await call('GET', '/api/seeker/me', null, loginB.cookie);
    check('catch-up pushes the local profile too', !!(meB.json.seeker.profile && meB.json.seeker.profile.location && meB.json.seeker.profile.location.indexOf('Nakuru') === 0), JSON.stringify(meB.json.seeker.profile && meB.json.seeker.profile.location));
    w2.close();
  } finally {
    server.kill();
    try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch (e) { /* ignore */ }
  }
  console.log(`\n${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
}
main().catch(e => { console.error(e); process.exit(1); });
