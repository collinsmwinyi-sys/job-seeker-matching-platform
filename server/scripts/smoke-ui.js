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
const MAIL_FILE = path.join(os.tmpdir(), `mw-smoke-ui-mail-${process.pid}.log`);

function mailedEmployerToken(email, subject) {
  // The newest captured email to `email` with `subject`, its
  // #employer= token extracted — approval and match emails mint the
  // employer's current link (Thomas, 2026-12-11).
  try {
    const lines = fs.readFileSync(MAIL_FILE, 'utf8').trim().split('\n').filter(Boolean).map(l => JSON.parse(l));
    const mail = lines.filter(m => m.to === email && m.subject === subject).pop();
    const m = mail && /#employer=([0-9a-f]{64})/.exec(mail.text || '');
    return m ? m[1] : null;
  } catch (e) { return null; }
}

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
    env: { ...process.env, PORT: String(PORT), DATA_FILE, ADMIN_PASSWORD: 'adminpass123', MW_EMAIL_GATE: 'off', API_RATE_MAX: '1000', CREDENTIAL_RATE_MAX: '200', ZOHO_CLIENT_ID: '', ZOHO_CLIENT_SECRET: '', MAIL_CAPTURE_FILE: MAIL_FILE },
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

    /* ---- 1b. SEO pack: head metadata + sitemap/robots served ---- */
    check('SEO: keyword-led title with brand', page.includes('<title>MatchWork — Get Matched to Jobs in Kenya, Privately</title>'));
    check('SEO: meta description present', page.includes('<meta name="description" content="MatchWork privately matches verified job seekers in Kenya'));
    check('SEO: robots meta allows indexing', page.includes('<meta name="robots" content="index, follow">'));
    check('SEO: canonical points at https://matchwork.co.ke/', page.includes('<link rel="canonical" href="https://matchwork.co.ke/">'));
    check('SEO: Open Graph tags present', page.includes('property="og:site_name" content="MatchWork"') && page.includes('property="og:url" content="https://matchwork.co.ke/"') && page.includes('property="og:title"'));
    check('SEO: Twitter card tags present', page.includes('<meta name="twitter:card" content="summary">') && page.includes('<meta name="twitter:title"'));
    const ldMatch = page.match(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/);
    let ldOk = false;
    try {
      const ld = JSON.parse(ldMatch[1]);
      const types = (ld['@graph'] || []).map(n => n['@type']);
      ldOk = types.includes('Organization') && types.includes('WebSite') &&
        ld['@graph'].every(n => n.url === 'https://matchwork.co.ke/');
    } catch (e) { ldOk = false; }
    check('SEO: JSON-LD parses with Organization + WebSite for matchwork.co.ke', ldOk);
    const sitemapRes = await fetch(BASE + '/sitemap.xml');
    const sitemap = await sitemapRes.text();
    check('SEO: /sitemap.xml served and lists the homepage', sitemapRes.status === 200 && sitemap.includes('<loc>https://matchwork.co.ke/</loc>'));
    const robotsRes = await fetch(BASE + '/robots.txt');
    const robotsTxt = await robotsRes.text();
    check('SEO: /robots.txt served, allows all, names the sitemap', robotsRes.status === 200 && robotsTxt.includes('User-agent: *') && robotsTxt.includes('Allow: /') && robotsTxt.includes('Sitemap: https://matchwork.co.ke/sitemap.xml'));
    check('admin panel page includes the Zoho email connect section', page.includes('id="adminZohoSection"') && page.includes('id="zohoCodeInput"') && page.includes('id="zohoConnectBtn"') && page.includes('id="zohoConnectMsg"') && page.includes('Connect Zoho'));
    check('/api.js wires the Zoho exchange endpoint + bridge', apiJs.includes('/api/admin/zoho/exchange') && apiJs.includes('mwZohoExchange'));
    check('page includes per-answer interview editing (Part 1 edit-in-place, Part 2 edit/re-record, no-matches wording)',
      page.includes('Edit this answer') && page.includes('saveIntroAnswerEdit') && page.includes('data-vredo') && page.includes('redoVideoFrom') && page.includes('No matches yet'));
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
    await api.seeker.register({ name: 'Journey Tester', email, phone: '0712345678', password: 'journey123' });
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
    check('verification submission waits in pending_review (nobody is auto-verified)', me.verification && me.verification.status === 'pending_review', JSON.stringify(me.verification));
    const loginRes = await fetch(BASE + '/api/admin/login', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ password: 'admin' + 'pass123' })
    });
    const adminCookie = ((loginRes.headers.getSetCookie ? loginRes.headers.getSetCookie() : []).find(c => c.startsWith('mw_session=')) || '').split(';')[0];
    const decideRes = await fetch(BASE + '/api/admin/seekers/' + me.id + '/decide-verification', {
      method: 'POST', headers: { 'Content-Type': 'application/json', Cookie: adminCookie },
      body: JSON.stringify({ decision: 'approve' })
    });
    check('admin approve endpoint verifies the seeker', decideRes.status === 200, 'status ' + decideRes.status);
    await api.admin.login({ password: 'admin' + 'pass123' }); // the raw login above replaces the shared admin session — restore MWCore's
    me = (await api.seeker.me()).seeker;
    check('after the admin okay the seeker is verified', me.steps.verified === true);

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
    // The approval email mints the employer's current link (Thomas,
    // 2026-12-11): the intake token dies, the emailed token takes over.
    await sleep(300);
    const emailedToken = mailedEmployerToken('hr@journeyhotels.example', 'Your job is live on MatchWork');
    check('approval email carries the employer a fresh working link', !!emailedToken && emailedToken !== inv.token);
    let oldLinkDead = false;
    try { await api.employer.get(inv.token); } catch (e) { oldLinkDead = e.status === 404; }
    check('the pre-approval link stops working once the approval email is sent', oldLinkDead);
    const empToken = emailedToken || inv.token;
    await api.admin.inviteConfirmFee(inv.invite.id, me.id);
    await api.admin.inviteRelease(inv.invite.id, me.id);
    let emp = await api.employer.get(empToken);
    const cand = (emp.candidates || []).find(c => c.seekerId === me.id);
    check('employer link shows the released candidate', !!cand && cand.released === true);
    check('employer does NOT see contact details before handover', !(cand && cand.contact));
    await api.employer.chat(empToken, me.id, 'Hello, we would like to interview you this week.');
    await api.employer.decision(empToken, me.id, 'taking');
    await api.admin.inviteHandover(inv.invite.id, me.id);
    emp = await api.employer.get(empToken);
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

    /* ---- Admin panel: tabbed layout + signed-in state ----
     * Helpers read the real DOM the server-mode page renders. */
    const vis = id => ev('!document.getElementById("' + id + '").classList.contains("hidden")');
    const tabBtnHidden = t => ev('document.querySelector(\'[data-atab="' + t + '"]\').classList.contains("hidden")');
    const visiblePanes = () => ev('document.querySelectorAll(".admintabpane:not(.hidden)").length');
    async function adminLogin(email, pw) {
      ev('document.getElementById("adminLoginEmail").value = ' + JSON.stringify(email));
      ev('document.getElementById("adminLoginPw").value = ' + JSON.stringify(pw));
      ev('document.getElementById("adminLoginForm").dispatchEvent(new window.Event("submit", { bubbles: true, cancelable: true }))');
      for (let i = 0; i < 80; i++) { await sleep(250); if (ev('adminAuthed === true') && vis('adminPanel')) break; }
    }

    /* Signed out: the panel page shows ONLY the log-in card, and the top
     * nav keeps its public prompts. */
    ev('openAdmin()');
    check('DOM: signed-out panel shows only the admin log-in card (no panel, no sections)',
      vis('adminAuthCard') && !vis('adminPanel') && !vis('adminSetPwCard'));
    check('DOM: signed-out nav shows Log in and no admin sign-out',
      !vis('adminNavArea') && ev('document.body.classList.contains("admin-in")') === false &&
      ev('window.getComputedStyle(document.getElementById("navLogin")).display') !== 'none');

    /* Owner sign-in through the real form: the log-in card disappears,
     * the panel header names the signed-in admin, and the top nav swaps
     * Log in / Register for the admin sign-out. */
    await adminLogin('', 'adminpass123');
    check('DOM: owner sign-in hides the log-in card and opens the panel',
      ev('adminAuthed') === true && !vis('adminAuthCard') && vis('adminPanel'));
    check('DOM: panel header and nav name the signed-in Overall Admin',
      /Overall Admin/.test(ev('document.getElementById("adminSignedInAs").textContent')) &&
      /Overall Admin/.test(ev('document.getElementById("adminGreeting").textContent')) && vis('adminNavArea'));
    check('DOM: while an admin is signed in the nav drops Log in / Register',
      ev('document.body.classList.contains("admin-in")') === true &&
      ev('window.getComputedStyle(document.getElementById("navLogin")).display') === 'none' &&
      ev('window.getComputedStyle(document.getElementById("navRegister")).display') === 'none');

    /* Tabs: the owner sees every tab; only the active pane shows. */
    check('DOM: owner sees all panel tabs including Settings',
      ['tabJobs', 'tabSeekers', 'tabVerifications', 'tabApps', 'tabInvites', 'tabPayments', 'tabTeam', 'tabSettings'].every(t => !tabBtnHidden(t)));
    check('DOM: Jobs pane is the default and the only visible pane', vis('tabJobs') && visiblePanes() === 1);

    /* Jobs tab: the list and the add/edit form are separate views,
     * flipped by the one button at the top of each view. */
    const jobsListText = () => ev('document.getElementById("adminJobsList").textContent');
    check('DOM: Jobs tab opens on the list view — Add a job button on top, form hidden',
      vis('adminJobsListView') && !vis('adminJobFormView') && vis('adminJobAddBtn') && /Retail Store Manager/.test(jobsListText()));
    ev('document.getElementById("adminJobAddBtn").click()');
    check('DOM: Add a job swaps the pane to the form view (list hidden, fresh add form)',
      vis('adminJobFormView') && !vis('adminJobsListView') && vis('adminJobBackBtn') &&
      ev('document.getElementById("adminJobFormTitle").textContent') === 'Add a backend job' &&
      ev('document.getElementById("ajEditId").value') === '');
    ev('document.getElementById("adminJobBackBtn").click()');
    check('DOM: Back to list returns to the list view without saving',
      vis('adminJobsListView') && !vis('adminJobFormView') && !/DOM Split Test Job/.test(jobsListText()));
    /* Save a new job through the real form: back on the list, job in the
     * table, confirmation showing on the list view. */
    ev('document.getElementById("adminJobAddBtn").click()');
    ev('document.getElementById("ajTitle").value = "DOM Split Test Job"');
    ev('document.getElementById("ajCompany").value = "Split Test Ltd"');
    ev('document.getElementById("ajLocation").value = "Nairobi, Kenya"');
    ev('document.getElementById("adminJobForm").dispatchEvent(new window.Event("submit", { bubbles: true, cancelable: true }))');
    for (let i = 0; i < 40; i++) { await sleep(250); if (vis('adminJobsListView') && /DOM Split Test Job/.test(jobsListText())) break; }
    check('DOM: saving a new job returns to the list with the job in the table',
      vis('adminJobsListView') && !vis('adminJobFormView') && /DOM Split Test Job/.test(jobsListText()) &&
      /Saved/.test(ev('document.getElementById("adminJobListMsg").textContent')));
    /* Edit on a row opens the same form view, populated; saving the edit
     * returns to the list with the change showing. */
    ev('Array.from(document.querySelectorAll("#adminJobsList [data-aedit]")).find(b => b.closest("tr").textContent.includes("DOM Split Test Job")).click()');
    check('DOM: Edit opens the form view populated with the job',
      vis('adminJobFormView') && !vis('adminJobsListView') &&
      ev('document.getElementById("ajTitle").value') === 'DOM Split Test Job' &&
      ev('document.getElementById("ajCompany").value') === 'Split Test Ltd' &&
      ev('document.getElementById("adminJobFormTitle").textContent') === 'Edit backend job');
    ev('document.getElementById("ajTitle").value = "DOM Split Test Job Edited"');
    ev('document.getElementById("adminJobForm").dispatchEvent(new window.Event("submit", { bubbles: true, cancelable: true }))');
    for (let i = 0; i < 40; i++) { await sleep(250); if (vis('adminJobsListView') && /DOM Split Test Job Edited/.test(jobsListText())) break; }
    check('DOM: saving an edit returns to the list with the change in the table',
      vis('adminJobsListView') && !vis('adminJobFormView') && /DOM Split Test Job Edited/.test(jobsListText()));
    /* The form's own Cancel edit button returns to the list too. */
    ev('Array.from(document.querySelectorAll("#adminJobsList [data-aedit]")).find(b => b.closest("tr").textContent.includes("DOM Split Test Job Edited")).click()');
    ev('document.getElementById("adminJobCancel").click()');
    check('DOM: Cancel edit returns to the list view',
      vis('adminJobsListView') && !vis('adminJobFormView'));

    ev('document.querySelector(\'[data-atab="tabSeekers"]\').click()');
    check('DOM: clicking Seekers on the left swaps the right pane to Seekers only',
      vis('tabSeekers') && !vis('tabJobs') && visiblePanes() === 1 &&
      ev('document.querySelector(\'[data-atab="tabSeekers"]\').classList.contains("on")') === true);
    check('DOM: the open tab is remembered for the next visit',
      ev('localStorage.getItem("matchwork_admin_tab_v1")') === 'tabSeekers');
    ev('document.querySelector(\'[data-atab="tabSettings"]\').click()');
    check('DOM: Settings tab holds the Sample data and Email (Zoho) sections',
      vis('tabSettings') && visiblePanes() === 1 &&
      ev('document.getElementById("tabSettings").contains(document.getElementById("adminSampleSection"))') === true &&
      ev('document.getElementById("tabSettings").contains(document.getElementById("adminZohoSection"))') === true);

    /* ---- Compact admin lists: one compact row per record, the full
     * record (photos, documents, actions) hidden in details that open
     * on click — one open at a time per section. ---- */
    const rowHeads = sel => 'document.querySelectorAll("' + sel + ' [data-crow]")';
    const openCount = sel => ev('document.querySelectorAll("' + sel + ' .cdetails:not(.hidden)").length');
    const rowIdxByText = (sel, text) => ev('Array.from(' + rowHeads(sel) + ').findIndex(r => r.textContent.includes(' + JSON.stringify(text) + '))');
    const detailsOpenFor = (sel, text) => ev('(() => { const r = Array.from(' + rowHeads(sel) + ').find(x => x.textContent.includes(' + JSON.stringify(text) + ')); return !!r && !r.parentElement.querySelector(".cdetails").classList.contains("hidden"); })()');
    const detailsTextFor = (sel, text) => ev('(() => { const r = Array.from(' + rowHeads(sel) + ').find(x => x.textContent.includes(' + JSON.stringify(text) + ')); return r ? r.parentElement.querySelector(".cdetails").textContent : ""; })()');
    async function waitRows(sel, n) {
      for (let i = 0; i < 40; i++) { await sleep(250); if (ev('document.querySelectorAll("' + sel + ' [data-crow]").length') >= n) break; }
    }

    /* Seekers: compact rows (name, email, field, verified/paused chips). */
    ev('document.querySelector(\'[data-atab="tabSeekers"]\').click()');
    await waitRows('#adminSeekers', 6);
    check('DOM: Seekers renders one compact row per seeker with all details closed',
      ev('document.querySelectorAll("#adminSeekers [data-crow]").length') >= 6 && openCount('#adminSeekers') === 0 &&
      rowIdxByText('#adminSeekers', 'amina.demo@example.com') >= 0);
    ev(rowHeads('#adminSeekers') + '[' + rowIdxByText('#adminSeekers', 'amina.demo@example.com') + '].click()');
    check('DOM: clicking a seeker row opens its full record (progress, matches, actions)',
      openCount('#adminSeekers') === 1 && detailsOpenFor('#adminSeekers', 'amina.demo@example.com') &&
      /Reset password/.test(detailsTextFor('#adminSeekers', 'amina.demo@example.com')) &&
      /Matched jobs/.test(detailsTextFor('#adminSeekers', 'amina.demo@example.com')));
    ev(rowHeads('#adminSeekers') + '[' + rowIdxByText('#adminSeekers', 'catherine.demo@example.com') + '].click()');
    check('DOM: opening a second seeker closes the first (one open at a time)',
      openCount('#adminSeekers') === 1 && detailsOpenFor('#adminSeekers', 'catherine.demo@example.com') &&
      !detailsOpenFor('#adminSeekers', 'amina.demo@example.com'));

    /* Applications: compact rows (seeker, job, status, date). */
    ev('document.querySelector(\'[data-atab="tabApps"]\').click()');
    await waitRows('#adminApps', 5);
    check('DOM: Applications renders one compact row per application with all details closed',
      ev('document.querySelectorAll("#adminApps [data-crow]").length') >= 5 && openCount('#adminApps') === 0);
    ev(rowHeads('#adminApps') + '[0].click()');
    check('DOM: clicking an application row opens the outcome controls in its details',
      openCount('#adminApps') === 1 &&
      ev('!!document.querySelector("#adminApps .cdetails:not(.hidden) [data-appstatus]")') === true);
    ev(rowHeads('#adminApps') + '[1].click()');
    check('DOM: opening a second application closes the first',
      openCount('#adminApps') === 1 &&
      ev('document.querySelectorAll("#adminApps .cdetails")[0].classList.contains("hidden")') === true);

    /* Employer Links: compact rows (employer, role, status). */
    ev('document.querySelector(\'[data-atab="tabInvites"]\').click()');
    await waitRows('#adminInvites', 2);
    check('DOM: Employer Links renders one compact row per employer with all details closed',
      ev('document.querySelectorAll("#adminInvites [data-crow]").length') >= 2 && openCount('#adminInvites') === 0);
    ev(rowHeads('#adminInvites') + '[' + rowIdxByText('#adminInvites', 'Nairobi retail chain') + '].click()');
    check('DOM: clicking an employer row opens the full link record (link, candidates)',
      openCount('#adminInvites') === 1 && detailsOpenFor('#adminInvites', 'Nairobi retail chain') &&
      ev('!!document.querySelector("#adminInvites .cdetails:not(.hidden) [data-inv-link]")') === true &&
      /Matched candidates/.test(detailsTextFor('#adminInvites', 'Nairobi retail chain')));
    ev(rowHeads('#adminInvites') + '[' + rowIdxByText('#adminInvites', 'Journey Hotels Ltd') + '].click()');
    check('DOM: opening a second employer closes the first',
      openCount('#adminInvites') === 1 && detailsOpenFor('#adminInvites', 'Journey Hotels Ltd') &&
      !detailsOpenFor('#adminInvites', 'Nairobi retail chain'));

    /* Verifications: compact rows (name, email, document, status, date);
     * the Revoke action inside the details still works end to end. */
    ev('document.querySelector(\'[data-atab="tabVerifications"]\').click()');
    await waitRows('#adminVerifications', 4);
    check('DOM: Verifications renders one compact row per record with all details (photos) closed',
      ev('document.querySelectorAll("#adminVerifications [data-crow]").length') >= 4 && openCount('#adminVerifications') === 0 &&
      rowIdxByText('#adminVerifications', 'amina.demo@example.com') >= 0);
    ev(rowHeads('#adminVerifications') + '[' + rowIdxByText('#adminVerifications', 'amina.demo@example.com') + '].click()');
    check('DOM: clicking a verification row opens its photos and the Revoke action',
      openCount('#adminVerifications') === 1 && detailsOpenFor('#adminVerifications', 'amina.demo@example.com') &&
      /Selfie/.test(detailsTextFor('#adminVerifications', 'amina.demo@example.com')) &&
      ev('!!document.querySelector("#adminVerifications .cdetails:not(.hidden) .vRevoke")') === true);
    ev(rowHeads('#adminVerifications') + '[' + rowIdxByText('#adminVerifications', 'brian.demo@example.com') + '].click()');
    check('DOM: opening a second verification closes the first',
      openCount('#adminVerifications') === 1 && detailsOpenFor('#adminVerifications', 'brian.demo@example.com') &&
      !detailsOpenFor('#adminVerifications', 'amina.demo@example.com'));
    ev(rowHeads('#adminVerifications') + '[' + rowIdxByText('#adminVerifications', 'amina.demo@example.com') + '].click()');
    ev('Array.from(document.querySelectorAll("#adminVerifications .match")).find(c => c.textContent.includes("amina.demo@example.com")).querySelector(".vRevoke").click()');
    const aminaRowText = () => ev('(() => { const r = Array.from(document.querySelectorAll("#adminVerifications [data-crow]")).find(x => x.textContent.includes("amina.demo@example.com")); return r ? r.textContent : ""; })()');
    for (let i = 0; i < 40; i++) { await sleep(250); if (/Revoked/.test(aminaRowText())) break; }
    check('DOM: Revoke inside the details works — the record now reads Revoked', /Revoked/.test(aminaRowText()));

    /* ---- Row numbers & record IDs: the PEOPLE lists (Seekers,
     * Verifications, Applications, Team) lead each row with a
     * sequential number (1, 2, 3… in the order shown, restarting per
     * section); the OTHER lists (Jobs, Payments, Employer Links)
     * lead with the record's own ID instead. ---- */
    const rowNums = sel => ev('Array.from(document.querySelectorAll("' + sel + ' .rownum")).map(e => e.textContent)');
    const seqFromOne = sel => { const ns = rowNums(sel); return ns.length > 0 && ns.every((t, i) => t === (i + 1) + '.'); };
    const headTextOf = (sel, text) => ev('(() => { const r = Array.from(document.querySelectorAll("' + sel + ' [data-crow]")).find(x => x.textContent.includes(' + JSON.stringify(text) + ')); return r ? r.textContent : ""; })()');

    /* Verifications were just re-rendered by the Revoke above — the
     * numbers must still run 1, 2, 3… in the order shown. */
    check('DOM: Verifications rows are numbered from 1 and stay sequential after the Revoke re-render',
      seqFromOne('#adminVerifications') &&
      rowNums('#adminVerifications').length === ev('document.querySelectorAll("#adminVerifications [data-crow]").length'));

    /* Seekers: numbered; pausing a seeker re-renders the list and
     * the numbers stay sequential (then resume her). */
    ev('document.querySelector(\'[data-atab="tabSeekers"]\').click()');
    await waitRows('#adminSeekers', 6);
    check('DOM: Seekers rows are numbered 1, 2, 3 in the order shown',
      seqFromOne('#adminSeekers') &&
      rowNums('#adminSeekers').length === ev('document.querySelectorAll("#adminSeekers [data-crow]").length'));
    ev(rowHeads('#adminSeekers') + '[' + rowIdxByText('#adminSeekers', 'amina.demo@example.com') + '].click()');
    const aminaDetailBtn = label => ev('(() => { const c = Array.from(document.querySelectorAll("#adminSeekers .match")).find(x => x.textContent.includes("amina.demo@example.com")); if (!c) return false; const b = Array.from(c.querySelectorAll(".cdetails button")).find(x => x.textContent.trim() === ' + JSON.stringify(label) + '); if (!b) return false; b.click(); return true; })()');
    check('DOM: Amina can be paused from her seeker details', aminaDetailBtn('Pause') === true);
    for (let i = 0; i < 40; i++) { await sleep(250); if (/Paused/.test(headTextOf('#adminSeekers', 'amina.demo@example.com'))) break; }
    check('DOM: Seeker numbers stay sequential after the Pause re-render',
      /Paused/.test(headTextOf('#adminSeekers', 'amina.demo@example.com')) && seqFromOne('#adminSeekers'));
    check('DOM: Amina can be resumed from her seeker details', aminaDetailBtn('Resume') === true);
    for (let i = 0; i < 40; i++) { await sleep(250); if (!/Paused/.test(headTextOf('#adminSeekers', 'amina.demo@example.com'))) break; }
    check('DOM: Seeker numbers stay sequential after the Resume re-render',
      !/Paused/.test(headTextOf('#adminSeekers', 'amina.demo@example.com')) && seqFromOne('#adminSeekers'));

    /* Applications: numbered people rows. */
    ev('document.querySelector(\'[data-atab="tabApps"]\').click()');
    await waitRows('#adminApps', 5);
    check('DOM: Applications rows are numbered 1, 2, 3 in the order shown',
      seqFromOne('#adminApps') &&
      rowNums('#adminApps').length === ev('document.querySelectorAll("#adminApps [data-crow]").length'));

    /* Employer Links: organisations, not people — the row leads
     * with the invite's own ID, not a sequence number. */
    ev('document.querySelector(\'[data-atab="tabInvites"]\').click()');
    await waitRows('#adminInvites', 2);
    check('DOM: Employer Links rows lead with the invite own ID (inv_...), full ID in the title, and no row numbers',
      ev('(() => { const es = Array.from(document.querySelectorAll("#adminInvites [data-crow] .recid")); return es.length >= 2 && es.every(e => /^inv_/.test(e.textContent) && e.getAttribute("title") === e.textContent); })()') === true &&
      ev('document.querySelectorAll("#adminInvites .rownum").length') === 0);

    /* Jobs table: a leading ID column with each job's own ID. */
    ev('document.querySelector(\'[data-atab="tabJobs"]\').click()');
    for (let i = 0; i < 40; i++) { await sleep(250); if (ev('document.querySelectorAll("#adminJobsList table tbody tr").length') >= 10) break; }
    check('DOM: Jobs table leads with an ID column showing each job own ID',
      ev('document.querySelector("#adminJobsList table thead th").textContent') === 'ID' &&
      ev('(() => { const trs = Array.from(document.querySelectorAll("#adminJobsList table tbody tr")); return trs.length >= 10 && trs.every(tr => { const c = tr.querySelector("td .recid"); return !!c && c.textContent.trim().length > 0 && c.getAttribute("title") === c.textContent.trim(); }); })()') === true &&
      ev('Array.from(document.querySelectorAll("#adminJobsList td .recid")).some(e => e.textContent === "esample2" || e.textContent.indexOf("job_") === 0)') === true &&
      ev('document.querySelectorAll("#adminJobsList .rownum").length') === 0);

    /* Payments ledger: a leading ID column with each payment's
     * own ID. */
    ev('document.querySelector(\'[data-atab="tabPayments"]\').click()');
    for (let i = 0; i < 40; i++) { await sleep(250); if (ev('document.querySelectorAll("#adminPaymentsList table tbody tr").length') >= 6) break; }
    check('DOM: Payments ledger leads with an ID column showing each payment own ID',
      ev('document.querySelector("#adminPaymentsList table thead th").textContent') === 'ID' &&
      ev('(() => { const trs = Array.from(document.querySelectorAll("#adminPaymentsList table tbody tr")); return trs.length >= 6 && trs.every(tr => { const c = tr.querySelector("td .recid"); return !!c && c.textContent.indexOf("pay_") === 0; }); })()') === true &&
      ev('Array.from(document.querySelectorAll("#adminPaymentsList td .recid")).some(e => e.textContent === "pay_sample_fee_amina")') === true &&
      ev('document.querySelectorAll("#adminPaymentsList .rownum").length') === 0);

    /* Team: numbered people rows. */
    ev('document.querySelector(\'[data-atab="tabTeam"]\').click()');
    for (let i = 0; i < 40; i++) { await sleep(250); if (ev('document.querySelectorAll("#adminTeamList .rownum").length') >= 1) break; }
    check('DOM: Team rows are numbered 1, 2, 3 in the order shown',
      seqFromOne('#adminTeamList') &&
      ev('document.querySelectorAll("#adminTeamList .rownum").length') === ev('document.querySelectorAll("#adminTeamList .match").length'));

    /* Sign out (header nav — the panel's own button was removed,
     * Thomas, 2026-12-11): back to the public site as a visitor. */
    ev('document.getElementById("navAdminLogout").click()');
    for (let i = 0; i < 40; i++) { await sleep(250); if (ev('adminAuthed === false')) break; }
    check('DOM: panel Sign out returns to the public site as a visitor',
      ev('adminAuthed') === false && ev('currentView') === 'landing' && !vis('adminArea') &&
      !vis('adminNavArea') && ev('document.body.classList.contains("admin-in")') === false &&
      ev('window.getComputedStyle(document.getElementById("navLogin")).display') !== 'none');

    /* The remembered tab is restored on the next sign-in. */
    ev('localStorage.setItem("matchwork_admin_tab_v1", "tabPayments")');
    ev('openAdmin()');
    await adminLogin('', 'adminpass123');
    check('DOM: the last-open tab (Payments) is restored on sign-in', vis('tabPayments') && !vis('tabJobs') && visiblePanes() === 1);

    /* Staff sign-in (sample Kevin): only the staff-level tabs show, the
     * header names him and his role, and the nav Sign out works too. */
    ev('document.getElementById("navAdminLogout").click()');
    for (let i = 0; i < 40; i++) { await sleep(250); if (ev('adminAuthed === false')) break; }
    ev('openAdmin()');
    await adminLogin('kevin.staff@matchwork.demo', 'demo1234');
    check('DOM: staff sign-in opens the staff workspace (no log-in card)',
      ev('adminRole') === 'staff' && vis('adminPanel') && !vis('adminAuthCard'));
    check('DOM: staff sees only staff-level tabs (Applications, Payments, Team, Settings hidden)',
      !tabBtnHidden('tabJobs') && !tabBtnHidden('tabSeekers') && !tabBtnHidden('tabVerifications') && !tabBtnHidden('tabInvites') &&
      tabBtnHidden('tabApps') && tabBtnHidden('tabPayments') && tabBtnHidden('tabTeam') && tabBtnHidden('tabSettings') &&
      vis('tabJobs') && visiblePanes() === 1);
    check('DOM: panel header names the signed-in staff member and role',
      /Kevin Maina/.test(ev('document.getElementById("adminSignedInAs").textContent')) &&
      /Staff/.test(ev('document.getElementById("adminSignedInAs").textContent')));
    ev('document.getElementById("navAdminLogout").click()');
    for (let i = 0; i < 40; i++) { await sleep(250); if (ev('adminAuthed === false')) break; }
    check('DOM: nav Sign out clears the staff session back to visitor state',
      ev('adminAuthed') === false && ev('currentView') === 'landing' && !vis('adminNavArea') &&
      ev('document.body.classList.contains("admin-in")') === false);
    ev('openAdmin()');
    check('DOM: after sign-out the panel page again shows only the log-in card',
      vis('adminAuthCard') && !vis('adminPanel'));
  } catch (e) {
    check('DOM test completed without errors (' + e.message + ')', false);
  } finally {
    window.close();
  }
}

main().catch(e => { console.error('SMOKE-UI ERROR', e); process.exit(1); });
