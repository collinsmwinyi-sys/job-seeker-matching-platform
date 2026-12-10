'use strict';
/**
 * Phase 2 UI smoke test.
 *
 * Boots a throwaway server, seeds it through the API, then:
 *  1. proves the served page loads the API wiring (/api.js),
 *  2. drives a full seeker journey through MWCore — the exact client the
 *     browser page uses — including the admin stage→approve visibility rule,
 *  3. drives the employer-link journey through MWCore,
 *  4. runs a real DOM test in jsdom: the actual page, served by the server,
 *     logging in as the seeded sample seeker and rendering her matches.
 *
 * Run:  node scripts/smoke-ui.js
 */
const { spawn } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const PORT = 4399;
const BASE = `http://127.0.0.1:${PORT}`;
const DATA_FILE = path.join(os.tmpdir(), `mw-smoke-ui-${process.pid}.json`);

let passed = 0, failed = 0;
function check(name, cond) {
  if (cond) { passed++; console.log('PASS  ' + name); }
  else { failed++; console.log('FAIL  ' + name); }
}
const sleep = ms => new Promise(r => setTimeout(r, ms));

async function waitForServer() {
  for (let i = 0; i < 60; i++) {
    try { const r = await fetch(BASE + '/api/health'); if (r.ok) return; } catch (e) { /* not up yet */ }
    await sleep(250);
  }
  throw new Error('server did not start');
}

async function main() {
  const server = spawn(process.execPath, ['server.js'], {
    cwd: ROOT,
    env: { ...process.env, PORT: String(PORT), DATA_FILE, ADMIN_PASSWORD: 'adminpass123', ZOHO_CLIENT_ID: '', ZOHO_CLIENT_SECRET: '' },
    stdio: ['ignore', 'pipe', 'pipe']
  });
  server.stderr.on('data', d => process.stderr.write('[server] ' + d));
  try {
    await waitForServer();

    /* ---- 1. Served page + wiring ---- */
    const pageRes = await fetch(BASE + '/');
    const page = await pageRes.text();
    check('GET / serves the MatchWork page', pageRes.status === 200 && /MatchWork/.test(page));
    check('page loads the API wiring (/api.js)', page.includes('<script src="/api.js"></script>'));
    const apiJs = await (await fetch(BASE + '/api.js')).text();
    check('/api.js served and exposes MWCore', apiJs.includes('MWCore') && apiJs.includes('window.MWCore'));
    check('admin panel page includes the Zoho email connect section', page.includes('id="adminZohoSection"') && page.includes('id="zohoCodeInput"') && page.includes('id="zohoConnectBtn"') && page.includes('id="zohoConnectMsg"') && page.includes('Connect Zoho'));
    check('/api.js wires the Zoho exchange endpoint + bridge', apiJs.includes('/api/admin/zoho/exchange') && apiJs.includes('mwZohoExchange'));
    check('page includes the contract-jobs UI (employer + admin job-type fields, seeker preference, match badge)',
      page.includes('id="empJobType"') && page.includes('id="ajJobType"') && page.includes('name="jobTypePref"') && page.includes('jobTypeBadge'));
    check('page enables inline spellcheck on composing fields (interview/profile composers, experience, employer role fields)',
      page.includes('<textarea id="introInput" spellcheck="true"') && page.includes('<textarea id="jobInput" spellcheck="true"') &&
      page.includes('<textarea id="fExp" spellcheck="true"') && page.includes('<input id="empJobTitle" spellcheck="true"') &&
      page.includes('<input type="text" id="ajTitle" spellcheck="true"'));
    check('page keeps spellcheck OFF email, password and code fields',
      page.includes('<input id="loginEmail" type="email"') && !page.includes('id="loginEmail" spellcheck') &&
      page.includes('<input id="loginPassword" type="password"') && !page.includes('id="loginPassword" spellcheck') &&
      !page.includes('id="zohoCodeInput" spellcheck'));

    /* ---- MWCore: the same client the browser runs ---- */
    const MWCore = require(path.join(ROOT, 'public', 'api.js'));
    MWCore.setBase(BASE);
    const api = MWCore.api;

    await api.admin.login({ password: 'adminpass123' });
    check('admin login via MWCore', !!MWCore.getToken('admin'));
    const seedRes = await api.admin.seed();
    const seedSeekers = (await api.admin.seekers()).seekers;
    const seedJobs = (await api.admin.jobs()).jobs;
    check('seed via API loads the sample world', seedRes.ok && seedRes.seeded === true && seedSeekers.length === 6 && seedJobs.length === 25);

    /* ---- Zoho connect: the admin client method the panel button uses ---- */
    check('MWCore admin client exposes zohoExchange', typeof api.admin.zohoExchange === 'function');
    /* This throwaway server has no Zoho client configured (envs blanked at
     * spawn), so a real call must come back with the endpoint's own error —
     * proving the client posts to the exchange endpoint and the server's
     * error word propagates to the caller. */
    let zohoErr = null;
    try { await api.admin.zohoExchange('smoke-ui-code'); } catch (e) { zohoErr = e; }
    check('zohoExchange posts to the endpoint and surfaces its error', !!zohoErr && (((zohoErr.body || {}).error) || zohoErr.message) === 'zoho client not configured');

    /* ---- MWCore mappers: contract-job fields + job-type preference ---- */
    const demoContract = MWCore.jobApiToDemo({ id: 'jx', title: 'T', employer: 'E', jobType: 'contract', contractMonths: 6, contractRenewable: true });
    check('jobApiToDemo maps contract fields (defaults permanent otherwise)',
      demoContract.job_type === 'contract' && demoContract.contract_months === 6 && demoContract.contract_renewable === true &&
      MWCore.jobApiToDemo({ id: 'jy', title: 'T', employer: 'E' }).job_type === 'permanent');
    const apiContract = MWCore.jobDemoToApi({ title: 'T', company: 'E', job_type: 'contract', contract_months: 9, contract_renewable: false });
    const apiPermanent = MWCore.jobDemoToApi({ title: 'T', company: 'E', job_type: 'permanent', contract_months: 9, contract_renewable: true });
    check('jobDemoToApi maps contract fields and clears them for permanent roles',
      apiContract.jobType === 'contract' && apiContract.contractMonths === 9 && apiContract.contractRenewable === false &&
      apiPermanent.jobType === 'permanent' && apiPermanent.contractMonths === null && apiPermanent.contractRenewable === false);
    check('profile mappers carry the job-type preference both ways',
      MWCore.profileApiToDemo({ profile: { jobTypePref: 'contract-only' } }).jobTypePref === 'contract_only' &&
      MWCore.profileApiToDemo({ profile: {} }).jobTypePref === 'any' &&
      MWCore.profileDemoToApi({ jobTypePref: 'permanent_only' }).jobTypePref === 'permanent-only' &&
      MWCore.profileDemoToApi({}).jobTypePref === 'any');

    /* ---- 2. Seeker journey through the UI's endpoints ---- */
    const email = 'journey.tester@example.com';
    await api.seeker.register({ name: 'Journey Tester', email, password: 'journey123' });
    await api.seeker.login({ email, password: 'journey123' });
    check('seeker register + login via MWCore', !!MWCore.getToken('seeker'));
    let me = (await api.seeker.me()).seeker;
    check('new seeker starts unverified (needs_verification)', me.needs_verification === true);

    await api.seeker.profile({
      location: 'Nairobi, Kenya', field: 'Technology & Software', category: '',
      skills: ['JavaScript', 'Node.js', 'React'], experience: '4 years building web apps',
      desiredRoles: ['Backend Developer'], workModes: ['remote'], pathways: [], internPayPref: null, cvText: 'Journey Tester — Node.js developer CV.', cvFileName: 'journey-cv.txt'
    });
    await api.seeker.verification({ docType: 'national-id', selfieRef: 'cap_test', idFrontRef: 'cap_test', idBackRef: 'cap_test' });
    me = (await api.seeker.me()).seeker;
    check('verification submission marks the seeker verified', me.steps.verified === true);

    await api.seeker.part1({
      thread: [
        { question: 'Tell us about your experience', answer: 'Four years of Node.js and React work.' },
        { question: 'What are your strengths?', answer: 'APIs, testing and mentoring.' }
      ],
      keywords: ['JavaScript'], score: 82, summary: 'Solid backend profile.'
    });
    await api.seeker.part2({
      answers: [1, 2, 3, 4, 5].map(i => ({ question: 'Q' + i, mode: 'typed', text: 'Answer ' + i, durationSec: 30 }))
    });
    me = (await api.seeker.me()).seeker;
    check('interview Part 1 + Part 2 recorded (matching-ready)', me.steps.part1Done && me.steps.part2Done);

    const jobRes = await api.admin.jobCreate({
      title: 'Backend Developer', employer: 'Smoke Test Ltd', location: 'Nairobi, Kenya',
      field: 'Technology & Software', category: '', skills: ['JavaScript', 'Node.js'], roles: ['Backend Developer'],
      keywords: ['api'], workMode: 'remote', status: 'open'
    });
    const matches = (await api.seeker.matches()).matches;
    const target = matches.find(m => m.id === jobRes.job.id);
    check('matching returns the matching backend job (score >= 50)', !!target && target.score >= 50);

    /* ---- Contract jobs through the live API: badge fields + preference filtering ---- */
    const contractRes = await api.admin.jobCreate({
      title: 'Backend Developer (Contract)', employer: 'Smoke Test Ltd', location: 'Nairobi, Kenya',
      field: 'Technology & Software', category: '', skills: ['JavaScript', 'Node.js'], roles: ['Backend Developer'],
      keywords: ['api'], workMode: 'remote', status: 'open',
      jobType: 'contract', contractMonths: 6, contractRenewable: true
    });
    let liveMatches = (await api.seeker.matches()).matches;
    const liveContract = liveMatches.find(m => m.id === contractRes.job.id);
    check('contract job matches with its type fields on the match payload (the card badge data)',
      !!liveContract && liveContract.jobType === 'contract' && liveContract.contractMonths === 6 && liveContract.contractRenewable === true);
    await api.seeker.profile({ jobTypePref: 'contract-only' });
    liveMatches = (await api.seeker.matches()).matches;
    check('contract-only preference hides the permanent job, keeps the contract job',
      !liveMatches.some(m => m.id === jobRes.job.id) && liveMatches.some(m => m.id === contractRes.job.id));
    await api.seeker.profile({ jobTypePref: 'any' });
    liveMatches = (await api.seeker.matches()).matches;
    check('preference restored to either — both jobs match again',
      liveMatches.some(m => m.id === jobRes.job.id) && liveMatches.some(m => m.id === contractRes.job.id));

    const applied = await api.seeker.apply(jobRes.job.id);
    await api.seeker.jobInterview(applied.application.id, [
      { from: 'interviewer', text: 'Why this role?' },
      { from: 'seeker', text: 'It fits my Node.js experience.' }
    ]);
    let apps = (await api.seeker.applications()).applications;
    const myApp = apps.find(a => a.job.id === jobRes.job.id);
    check('application created after the job interview', !!myApp && myApp.outcome === 'AI Interview Completed / In Review');

    /* ---- stage → approve visibility rule ---- */
    const adminApps = (await api.admin.applications()).applications;
    const adminApp = adminApps.find(a => a.id === myApp.id);
    await api.admin.stageOutcome(adminApp.id, 'Shortlisted');
    apps = (await api.seeker.applications()).applications;
    check('staged outcome is INVISIBLE to the seeker', apps.find(a => a.id === myApp.id).outcome === 'AI Interview Completed / In Review');
    await api.admin.approveOutcome(adminApp.id);
    apps = (await api.seeker.applications()).applications;
    check('approved outcome becomes visible to the seeker', apps.find(a => a.id === myApp.id).outcome === 'Shortlisted');

    /* ---- 3. Employer-link journey ---- */
    const inv = await api.admin.inviteCreate({ employerName: 'Journey Hotels Ltd', contactEmail: 'hr@journeyhotels.example' });
    await api.employer.intake(inv.token, {
      company: 'Journey Hotels Ltd', contactPerson: 'HR Person', contactEmail: 'hr@journeyhotels.example',
      title: 'Backend Developer', location: 'Nairobi, Kenya', field: 'Technology & Software', category: '',
      pathway: null, workMode: 'remote', skills: ['JavaScript', 'Node.js'], roles: ['Backend Developer'], keywords: ['api'], pay: null
    });
    await api.admin.inviteApprove(inv.invite.id);
    await api.admin.inviteConfirmFee(inv.invite.id, me.id);
    await api.admin.inviteRelease(inv.invite.id, me.id);
    let emp = await api.employer.get(inv.token);
    const cand = (emp.candidates || []).find(c => c.seekerId === me.id);
    check('employer link shows the released candidate', !!cand && cand.released === true);
    check('employer does NOT see contact details before handover', !(cand && cand.contact));
    await api.employer.chat(inv.token, me.id, 'Hello, we would like to interview you this week.');
    await api.employer.decision(inv.token, me.id, 'taking');
    await api.admin.inviteHandover(inv.invite.id, me.id);
    emp = await api.employer.get(inv.token);
    const cand2 = (emp.candidates || []).find(c => c.seekerId === me.id);
    check('contact email revealed only after taking + handover', !!(cand2 && cand2.contact && cand2.contact.email === email));

    /* ---- 4. Real DOM test in jsdom ---- */
    await domTest();
  } finally {
    server.kill('SIGTERM');
    try { fs.unlinkSync(DATA_FILE); } catch (e) {}
  }
  console.log(`\nSMOKE-UI SUMMARY: ${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
}

async function domTest() {
  let JSDOM;
  try {
    ({ JSDOM } = require('/home/hatch/workspace/mw-tests/node_modules/jsdom'));
  } catch (e) {
    console.log('SKIP  jsdom not available — DOM test not run');
    return;
  }
  const page = await (await fetch(BASE + '/')).text();
  const dom = new JSDOM(page, {
    url: BASE + '/',
    runScripts: 'dangerously',
    resources: 'usable',
    pretendToBeVisual: true,
    beforeParse(window) {
      /* jsdom lacks fetch/IntersectionObserver — inject equivalents. */
      window.fetch = (url, opts) => fetch(new URL(url, BASE).href, opts);
      window.IntersectionObserver = class { observe() {} unobserve() {} disconnect() {} };
      if (window.Element && window.Element.prototype) window.Element.prototype.scrollIntoView = function () {};
      window.scrollTo = function () {};
    }
  });
  const { window } = dom;
  const ev = expr => window.eval(expr);
  try {
    for (let i = 0; i < 80 && !ev('window.__mwServerMode === true'); i++) await sleep(250);
    check('DOM: page boots in server mode (API wiring active)', ev('window.__mwServerMode === true') === true);
    ev('document.getElementById("loginEmail").value = "amina.demo@example.com"');
    ev('document.getElementById("loginPassword").value = "demo1234"');
    ev('document.getElementById("loginForm").dispatchEvent(new window.Event("submit", { bubbles: true, cancelable: true }))');
    for (let i = 0; i < 80; i++) {
      await sleep(250);
      if (ev('!!(window.MWCore && MWCore.getToken("seeker"))') && ev('state && state.account && state.account.email === "amina.demo@example.com"')) break;
    }
    check('DOM: sample seeker logs in through the real form', ev('state && state.account && state.account.email') === 'amina.demo@example.com');
    for (let i = 0; i < 40; i++) {
      await sleep(250);
      const t = ev('document.getElementById("railMatch") ? document.getElementById("railMatch").textContent : ""');
      if (/Retail Store Manager/.test(t)) break;
    }
    const matchedText = ev('document.getElementById("railMatch") ? document.getElementById("railMatch").textContent : ""');
    check('DOM: seeded matches render on the home dashboard', /Retail Store Manager/.test(matchedText));
    const appsText = ev('document.getElementById("homeApps") ? document.getElementById("homeApps").textContent : ""');
    check('DOM: seeded applications render with their outcomes', /Digital Marketing Specialist/.test(appsText) && /Shortlisted/.test(appsText));
    /* Menu count badges: the sidebar pills must equal the real counts the
     * My Matches page (computeMatches) and the Applications page
     * (state.applications) themselves list — no separate figures. */
    const matchCount = ev('computeMatches().length');
    check('DOM: My Matches badge shows the real match count', matchCount > 0 &&
      ev('document.getElementById("navMatchesCount").textContent') === String(matchCount) &&
      ev('document.getElementById("navMatchesCount").classList.contains("hidden")') === false);
    const appCount = ev('(state.applications || []).length');
    check('DOM: Applications badge shows the real application count', appCount > 0 &&
      ev('document.getElementById("navAppsCount").textContent') === String(appCount) &&
      ev('document.getElementById("navAppsCount").classList.contains("hidden")') === false);
    /* A new application appearing through the app's own render path updates
     * the badge in the same session — no reload. */
    ev('state.applications.push(Object.assign({}, state.applications[0], { jobId: "badge-refresh-check" })); renderApplications()');
    check('DOM: Applications badge refreshes when a new application appears',
      ev('document.getElementById("navAppsCount").textContent') === String(appCount + 1));
    ev('state.applications.pop(); renderApplications()');
    check('DOM: Applications badge settles back after the extra application is removed',
      ev('document.getElementById("navAppsCount").textContent') === String(appCount));
    /* Contract jobs: the badge helpers and the rendered match cards. */
    check('DOM: job-type text renders contract length + renewable (and Permanent by default)',
      ev('jobTypeText({job_type:"contract",contract_months:6,contract_renewable:true})') === 'Contract · 6 months · Renewable' &&
      ev('jobTypeText({job_type:"contract",contract_months:9,contract_renewable:false})') === 'Contract · 9 months' &&
      ev('jobTypeText({})') === 'Permanent');
    ev('runMatching()');
    const matchCardsText = ev('document.getElementById("matchResults") ? document.getElementById("matchResults").textContent : ""');
    check('DOM: rendered match cards show the job-type badge', /Permanent/.test(matchCardsText));
    /* Zoho connect section: rendered in the admin panel, and the page's
     * own connectZoho() handler drives the api.js bridge — stubbed here
     * the way activate() defines it — posting the pasted code, showing
     * both outcomes, and clearing the single-use code after each attempt. */
    check('DOM: Zoho connect section renders in the admin panel', !!ev('document.getElementById("adminZohoSection")') && !!ev('document.getElementById("zohoConnectBtn")'));
    ev('window.__zohoCodes = []; window.mwZohoExchange = function (code) { window.__zohoCodes.push(code); return Promise.resolve({ ok: true }); }');
    ev('document.getElementById("zohoCodeInput").value = "dom-test-code"');
    await ev('connectZoho()');
    check('DOM: Connect Zoho posts the pasted code through the bridge', ev('window.__zohoCodes.length') === 1 && ev('window.__zohoCodes[0]') === 'dom-test-code');
    check('DOM: successful connect shows the connected message and clears the code', /Zoho connected/.test(ev('document.getElementById("zohoConnectMsg").textContent')) && ev('document.getElementById("zohoCodeInput").value') === '');
    ev('window.mwZohoExchange = function () { var e = new Error("invalid_code"); e.body = { ok: false, error: "invalid_code" }; return Promise.reject(e); }');
    ev('document.getElementById("zohoCodeInput").value = "dom-bad-code"');
    await ev('connectZoho()');
    check('DOM: rejected code shows the error with the server error word and clears the code', /That code was not accepted \(invalid_code\)/.test(ev('document.getElementById("zohoConnectMsg").textContent')) && ev('document.getElementById("zohoCodeInput").value') === '');
    /* Zero cases: no applications and no matches -> no pills at all. */
    ev('state.applications = []; renderApplications()');
    check('DOM: Applications badge hides at zero applications',
      ev('document.getElementById("navAppsCount").classList.contains("hidden")') === true);
    /* Signing out through the page's own logout clears the seeker token, so
     * the matches source itself (computeMatches) returns none — the pill
     * must hide at a zero count. */
    ev('doLogout()');
    check('DOM: My Matches badge hides at zero matches',
      ev('computeMatches().length') === 0 &&
      ev('document.getElementById("navMatchesCount").classList.contains("hidden")') === true);
  } catch (e) {
    check('DOM test completed without errors (' + e.message + ')', false);
  } finally {
    window.close();
  }
}

main().catch(e => { console.error('SMOKE-UI ERROR', e); process.exit(1); });
