'use strict';
/**
 * MatchWork — Phase 2 client wiring.
 *
 * This file has two halves:
 *
 *  1. MWCore — an environment-agnostic API client + shape mappers (the
 *     server speaks in API shapes; the UI speaks in the demo's shapes).
 *     MWCore runs in the browser AND in Node (scripts/smoke-ui.js drives
 *     the exact client code the browser uses).
 *
 *  2. Browser wiring (only when a document exists): when the page is
 *     served by the MatchWork server (detected via GET /api/health), the
 *     UI's actions are wired to the API — auth, profile, verification,
 *     interviews, matches, applications, chats, the admin panels and the
 *     employer link pages — and the demo's render functions are fed from
 *     server-hydrated caches. When the health check fails (the file opened
 *     standalone, e.g. the GitHub Pages demo), NOTHING below activates and
 *     the page keeps its original browser-local demo behaviour untouched.
 *
 * Honesty notes (mirroring the server README): verification posts capture
 * metadata/references only — no face comparison and no image upload;
 * Part 2 recordings stay in the browser session — only answer metadata
 * is stored server-side.
 */
(function () {

/* ================= MWCore: API client ================= */

var MWCore = (function () {
  var base = '';
  var tokens = { seeker: null, admin: null };

  function setBase(b) { base = b || ''; }
  function setToken(role, t) { tokens[role] = t || null; }
  function getToken(role) { return tokens[role]; }

  async function req(method, path, body, role) {
    var headers = { 'Content-Type': 'application/json' };
    // Cookie-only auth: the session lives in the HttpOnly `mw_session`
    // cookie. Browsers send it automatically (credentials: 'same-origin');
    // under Node (smoke tests) there is no cookie jar, so a cookie value
    // captured from a Set-Cookie response header is replayed as a Cookie
    // header, kept ONLY in memory — never in localStorage, and the server
    // no longer returns session tokens in response bodies.
    var tok = role ? tokens[role] : null;
    if (tok && tok !== 'cookie') headers.Cookie = 'mw_session=' + tok;
    var res = await fetch(base + path, {
      method: method, headers: headers,
      body: body ? JSON.stringify(body) : undefined,
      credentials: 'same-origin'
    });
    try {
      var setCookies = (res.headers && res.headers.getSetCookie) ? res.headers.getSetCookie() : [];
      for (var i = 0; i < setCookies.length; i++) {
        var m = /mw_session=([^;]*)/.exec(setCookies[i]);
        if (m && role) tokens[role] = m[1] ? decodeURIComponent(m[1]) : null;
      }
    } catch (e) { /* browsers hide Set-Cookie; their own jar handles it */ }
    var json = null;
    try { json = await res.json(); } catch (e) { /* no body */ }
    if (!res.ok) {
      var err = new Error((json && json.error) || ('Request failed (' + res.status + ')'));
      err.status = res.status; err.body = json;
      throw err;
    }
    return json;
  }

  var api = {
    health: function () { return req('GET', '/api/health'); },
    seeker: {
      register: function (b) { return req('POST', '/api/seeker/register', b); },
      login: async function (b) { var r = await req('POST', '/api/seeker/login', b, 'seeker'); if (!tokens.seeker) tokens.seeker = 'cookie'; return r; },
      logout: function () { return req('POST', '/api/seeker/logout', {}, 'seeker'); },
      me: function () { return req('GET', '/api/seeker/me', null, 'seeker'); },
      rename: function (name) { return req('PATCH', '/api/seeker/me', { name: name }, 'seeker'); },
      profile: function (b) { return req('PUT', '/api/seeker/profile', b, 'seeker'); },
      upload: function (b) { return req('POST', '/api/seeker/uploads', b, 'seeker'); },
      verification: function (b) { return req('POST', '/api/seeker/verification', b, 'seeker'); },
      verificationLink: function () { return req('POST', '/api/seeker/verification-link', {}, 'seeker'); },
      part1: function (b) { return req('POST', '/api/seeker/interview/part1', b, 'seeker'); },
      part2: function (b) { return req('POST', '/api/seeker/interview/part2', b, 'seeker'); },
      matches: function () { return req('GET', '/api/seeker/matches', null, 'seeker'); },
      apply: function (jobId) { return req('POST', '/api/seeker/applications', { jobId: jobId }, 'seeker'); },
      jobInterview: function (id, thread) { return req('POST', '/api/seeker/applications/' + id + '/job-interview', { thread: thread }, 'seeker'); },
      applications: function () { return req('GET', '/api/seeker/applications', null, 'seeker'); },
      chats: function () { return req('GET', '/api/seeker/chats', null, 'seeker'); },
      chatSend: function (inviteId, text) { return req('POST', '/api/seeker/chats/' + inviteId + '/messages', { text: text }, 'seeker'); },
      changePassword: function (b) { return req('POST', '/api/seeker/change-password', b, 'seeker'); }
    },
    admin: {
      setup: function (pw) { return req('POST', '/api/admin/setup', { password: pw }); },
      login: async function (b) { var r = await req('POST', '/api/admin/login', b, 'admin'); if (!tokens.admin) tokens.admin = 'cookie'; return r; },
      logout: function () { return req('POST', '/api/admin/logout', {}, 'admin'); },
      me: function () { return req('GET', '/api/admin/me', null, 'admin'); },
      jobs: function () { return req('GET', '/api/admin/jobs', null, 'admin'); },
      jobCreate: function (b) { return req('POST', '/api/admin/jobs', b, 'admin'); },
      jobPatch: function (id, b) { return req('PATCH', '/api/admin/jobs/' + id, b, 'admin'); },
      jobDelete: function (id) { return req('DELETE', '/api/admin/jobs/' + id, null, 'admin'); },
      seekers: function () { return req('GET', '/api/admin/seekers', null, 'admin'); },
      seekerResetPassword: function (id, password) { return req('POST', '/api/admin/seekers/' + id + '/reset-password', { password: password }, 'admin'); },
      seekerPause: function (id, paused) { return req('POST', '/api/admin/seekers/' + id + '/pause', { paused: !!paused }, 'admin'); },
      revokeVerification: function (id) { return req('POST', '/api/admin/seekers/' + id + '/revoke-verification', {}, 'admin'); },
      decideVerification: function (id, decision) { return req('POST', '/api/admin/seekers/' + id + '/decide-verification', { decision: decision }, 'admin'); },
      applications: function () { return req('GET', '/api/admin/applications', null, 'admin'); },
      stageOutcome: function (id, outcome) { return req('POST', '/api/admin/applications/' + id + '/stage-outcome', { outcome: outcome }, 'admin'); },
      approveOutcome: function (id) { return req('POST', '/api/admin/applications/' + id + '/approve-outcome', {}, 'admin'); },
      cancelStaged: function (id) { return req('POST', '/api/admin/applications/' + id + '/cancel-staged', {}, 'admin'); },
      invites: function () { return req('GET', '/api/admin/invites', null, 'admin'); },
      inviteCreate: function (b) { return req('POST', '/api/admin/invites', b, 'admin'); },
      inviteApprove: function (id) { return req('POST', '/api/admin/invites/' + id + '/approve', {}, 'admin'); },
      inviteMarkFilled: function (id) { return req('POST', '/api/admin/invites/' + id + '/mark-filled', {}, 'admin'); },
      inviteReopen: function (id) { return req('POST', '/api/admin/invites/' + id + '/reopen', {}, 'admin'); },
      inviteRevoke: function (id, restore) { return req('POST', '/api/admin/invites/' + id + '/revoke', { restore: !!restore }, 'admin'); },
      invitePause: function (id, paused) { return req('POST', '/api/admin/invites/' + id + '/pause', { paused: !!paused }, 'admin'); },
      inviteConfirmFee: function (id, seekerId) { return req('POST', '/api/admin/invites/' + id + '/confirm-fee', { seekerId: seekerId }, 'admin'); },
      inviteRelease: function (id, seekerId) { return req('POST', '/api/admin/invites/' + id + '/release', { seekerId: seekerId }, 'admin'); },
      inviteHandover: function (id, seekerId) { return req('POST', '/api/admin/invites/' + id + '/confirm-handover', { seekerId: seekerId }, 'admin'); },
      inviteUnblock: function (id) { return req('POST', '/api/admin/invites/' + id + '/unblock-chat', {}, 'admin'); },
      inviteApproveEdit: function (id) { return req('POST', '/api/admin/invites/' + id + '/approve-edit', {}, 'admin'); },
      inviteRejectEdit: function (id) { return req('POST', '/api/admin/invites/' + id + '/reject-edit', {}, 'admin'); },
      staff: function () { return req('GET', '/api/admin/staff', null, 'admin'); },
      staffCreate: function (b) { return req('POST', '/api/admin/staff', b, 'admin'); },
      staffPatch: function (id, b) { return req('PATCH', '/api/admin/staff/' + id, b, 'admin'); },
      staffPassword: function (pw) { return req('POST', '/api/admin/staff/password', { password: pw }, 'admin'); },
      payments: function () { return req('GET', '/api/admin/payments', null, 'admin'); },
      paymentCreate: function (b) { return req('POST', '/api/admin/payments', b, 'admin'); },
      paymentPatch: function (id, b) { return req('PATCH', '/api/admin/payments/' + id, b, 'admin'); },
      paymentDelete: function (id) { return req('DELETE', '/api/admin/payments/' + id, null, 'admin'); },
      blockedLog: function () { return req('GET', '/api/admin/blocked-log', null, 'admin'); },
      seedStatus: function () { return req('GET', '/api/admin/seed-status', null, 'admin'); },
      seed: function () { return req('POST', '/api/admin/seed', {}, 'admin'); },
      unseed: function () { return req('POST', '/api/admin/unseed', {}, 'admin'); },
      zohoExchange: function (code, clientId, clientSecret) { return req('POST', '/api/admin/zoho/exchange', { code: code, clientId: clientId || '', clientSecret: clientSecret || '' }, 'admin'); },
      mpesaGet: function () { return req('GET', '/api/admin/mpesa', null, 'admin'); },
      mpesaSave: function (b) { return req('POST', '/api/admin/mpesa', b, 'admin'); }
    },
    employer: {
      get: function (t) { return req('GET', '/api/employer/' + t); },
      intake: function (t, b) { return req('POST', '/api/employer/' + t + '/intake', b); },
      edit: function (t, b) { return req('POST', '/api/employer/' + t + '/edit', b); },
      payFee: function (t, seekerId, phone) { return req('POST', '/api/employer/' + t + '/pay-fee', { seekerId: seekerId, phone: phone }); },
      chat: function (t, seekerId, text) { return req('POST', '/api/employer/' + t + '/chat', { seekerId: seekerId, text: text }); },
      chatGet: function (t, seekerId) { return req('GET', '/api/employer/' + t + '/chat/' + seekerId); },
      decision: function (t, seekerId, decision) { return req('POST', '/api/employer/' + t + '/decision', { seekerId: seekerId, decision: decision }); },
      markFilled: function (t) { return req('POST', '/api/employer/' + t + '/mark-filled', {}); },
      reopen: function (t) { return req('POST', '/api/employer/' + t + '/reopen', {}); }
    },
    employerAccess: {
      request: function (b) { return req('POST', '/api/employer-access/request', b); },
      status: function () { return req('GET', '/api/employer-access/status'); }
    },
    verify: {
      get: function (t) { return req('GET', '/api/verify/' + t); },
      submit: function (t, b) { return req('POST', '/api/verify/' + t, b); }
    },
    auth: {
      forgotPassword: function (email) { return req('POST', '/api/auth/forgot-password', { email: email }); },
      resetPassword: function (token, password) { return req('POST', '/api/auth/reset-password', { token: token, password: password }); },
      verifyEmail: function (token) { return req('POST', '/api/auth/verify-email', { token: token }); },
      resendVerification: function (email) { return req('POST', '/api/auth/resend-verification', { email: email }); }
    }
  };

  /* ================= Shape mappers (API <-> demo UI) ================= */

  var IMPACT_FIELD_STR = 'Community Impact & Care — Social Work, Volunteering & Internships';
  var DOC_LABEL = { 'national-id': 'National ID', 'drivers-licence': 'Driver\'s Licence', 'passport': 'Passport' };
  var DOC_API = { 'National ID': 'national-id', 'Driver\'s Licence': 'drivers-licence', 'Passport': 'passport' };
  var PATHWAY_API = { social: 'social-work', volunteer: 'volunteering', intern: 'internships' };
  var PATHWAY_DEMO = { 'social-work': 'social', 'volunteering': 'volunteer', 'internships': 'intern' };

  function splitListStr(s) { return String(s || '').toLowerCase().split(',').map(function (x) { return x.trim(); }).filter(Boolean); }
  function splitListKeep(s) { return String(s || '').split(',').map(function (x) { return x.trim(); }).filter(Boolean); }

  function jobApiToDemo(j) {
    if (!j) return null;
    var out = {
      id: j.id, title: j.title || '', company: j.employer || '', location: j.location || '',
      work_mode: j.workMode || 'onsite',
      field: j.category === 'Community Impact & Care' ? IMPACT_FIELD_STR : (j.field || ''),
      skills: j.skills || [], roles: j.roles || [], keywords: j.keywords || [],
      status: j.status || 'open', enteredBy: j.enteredBy || 'Overall Admin', sample: !!j.sample
    };
    var pw = PATHWAY_DEMO[j.pathway || ''];
    if (pw) out.pathway = pw;
    if (j.pay) out.pay = j.pay;
    out.job_type = j.jobType === 'contract' ? 'contract' : 'permanent';
    out.contract_months = out.job_type === 'contract' ? (j.contractMonths || null) : null;
    out.contract_renewable = out.job_type === 'contract' ? !!j.contractRenewable : false;
    out.required_docs = Array.isArray(j.requiredDocs) ? j.requiredDocs.filter(function (k) { return ['education', 'licence', 'certificate', 'transcript'].indexOf(k) >= 0; }) : [];
    out.required_docs_note = j.requiredDocsNote || '';
    out.interview_required = j.interviewRequired !== false;
    out.description = j.description || '';
    out.duties = j.duties || '';
    return out;
  }

  function jobDemoToApi(j) {
    var impact = j.field === IMPACT_FIELD_STR;
    var out = {
      title: j.title || '', employer: j.company || '', location: j.location || '',
      field: impact ? 'Community Impact & Care' : (j.field || ''),
      category: impact ? 'Community Impact & Care' : '',
      workMode: j.work_mode || 'onsite',
      skills: j.skills || [], roles: j.roles || [], keywords: j.keywords || [],
      pay: j.pay || null, status: j.status || 'open'
    };
    out.pathway = j.pathway ? (PATHWAY_API[j.pathway] || null) : null;
    out.jobType = j.job_type === 'contract' ? 'contract' : 'permanent';
    out.contractMonths = out.jobType === 'contract' ? (Number(j.contract_months) || null) : null;
    out.contractRenewable = out.jobType === 'contract' ? !!j.contract_renewable : false;
    out.requiredDocs = Array.isArray(j.required_docs) ? j.required_docs : [];
    out.requiredDocsNote = j.required_docs_note || '';
    out.interviewRequired = j.interview_required !== false;
    out.description = j.description || '';
    out.duties = j.duties || '';
    return out;
  }

  function profileApiToDemo(s) {
    var p = s.profile || {};
    return {
      name: s.name || '', email: s.email || '', phone: s.phone || '', location: p.location || '',
      field: p.category === 'Community Impact & Care' ? IMPACT_FIELD_STR : (p.field || ''),
      skills: (p.skills || []).join(', '), experience: p.experience || '',
      roles: (p.desiredRoles || []).join(', '), pathways: p.pathways || [],
      internPayPref: p.internPayPref === 'paid-only' ? 'paid_only' : (p.internPayPref || 'any'),
      jobTypePref: p.jobTypePref === 'permanent-only' ? 'permanent_only' : p.jobTypePref === 'contract-only' ? 'contract_only' : 'any',
      workModes: (p.workModes && p.workModes.length) ? p.workModes : ['remote', 'hybrid', 'onsite']
    };
  }

  function profileDemoToApi(p, cv, docs) {
    var impact = p.field === IMPACT_FIELD_STR;
    return {
      location: p.location || '',
      field: impact ? 'Community Impact & Care' : (p.field || ''),
      category: impact ? 'Community Impact & Care' : '',
      pathways: p.pathways || [], skills: splitListKeep(p.skills), experience: p.experience || '',
      desiredRoles: splitListKeep(p.roles), workModes: p.workModes || ['remote', 'hybrid', 'onsite'],
      phone: p.phone || '',
      internPayPref: p.internPayPref === 'paid_only' ? 'paid-only' : 'any',
      jobTypePref: p.jobTypePref === 'permanent_only' ? 'permanent-only' : p.jobTypePref === 'contract_only' ? 'contract-only' : 'any',
      cvFileName: cv ? (cv.name || '') : '', cvText: cv ? (cv.text || '') : '',
      cvStorageId: cv ? (cv.storageId || '') : '',
      documents: (docs || []).filter(function (d) { return d && ['education', 'licence', 'certificate', 'transcript'].indexOf(d.type) >= 0; }).map(function (d) { return { type: d.type, title: d.title || '', fileName: d.fileName || '', storageId: d.storageId || '' }; })
    };
  }

  return {
    api: api, setBase: setBase, setToken: setToken, getToken: getToken,
    DOC_LABEL: DOC_LABEL, DOC_API: DOC_API, PATHWAY_API: PATHWAY_API, PATHWAY_DEMO: PATHWAY_DEMO,
    IMPACT_FIELD_STR: IMPACT_FIELD_STR, jobApiToDemo: jobApiToDemo, jobDemoToApi: jobDemoToApi,
    profileApiToDemo: profileApiToDemo, profileDemoToApi: profileDemoToApi,
    splitListStr: splitListStr, splitListKeep: splitListKeep
  };
})();

if (typeof module !== 'undefined' && module.exports) module.exports = MWCore;
if (typeof window !== 'undefined') window.MWCore = MWCore;

/* ================= Browser wiring ================= */

if (typeof window === 'undefined' || typeof document === 'undefined') return;

var api = MWCore.api;
var SERVER = false;
var ADMIN_CONFIGURED = false;
// Session tokens are NOT stored in localStorage (cookie-only auth).
var INVITE_TOK_KEY = 'mw_invite_tokens';

var cache = {
  matches: [],            // demo-shaped matches for the signed-in seeker
  chats: [],              // raw GET /api/seeker/chats rows
  jobsRaw: [],            // raw API jobs (admin)
  seekers: [],            // raw API seekers (admin)
  applications: [],       // raw API applications (admin)
  invitesRaw: [],         // raw API invites (admin)
  invites: [],            // demo-mapped invites (admin)
  staff: [], payments: [], blocked: [],
  empInvite: null, empData: null, empCandidates: [], empSnapshots: {},
  empStarted: new Set(), samplePresent: false
};

function inviteTokenFor(serverId) {
  try { var m = JSON.parse(localStorage.getItem(INVITE_TOK_KEY) || '{}'); if (m[serverId]) return m[serverId]; } catch (e) {}
  return 'srv_' + serverId;
}
function rememberInviteToken(serverId, token) {
  try { var m = JSON.parse(localStorage.getItem(INVITE_TOK_KEY) || '{}'); m[serverId] = token; localStorage.setItem(INVITE_TOK_KEY, JSON.stringify(m)); } catch (e) {}
}
function seekerIdByEmail(email) {
  var s = cache.seekers.find(function (x) { return norm(x.email) === norm(email || ''); });
  return s ? s.id : null;
}
function emailBySeekerId(id) {
  var s = cache.seekers.find(function (x) { return x.id === id; });
  return s ? s.email : id;
}
function hashStr(s) { var h = 5381; s = String(s || ''); for (var i = 0; i < s.length; i++) h = ((h << 5) + h + s.charCodeAt(i)) >>> 0; return h.toString(36); }
function captureRef(v) { if (!v) return null; if (v === 'fallback') return 'fallback'; return v; }
/* Real captures travel as the photo itself (a data URL), not a hash
 * reference — the team must SEE the selfie and ID photos to give the
 * okay in the Verifications tab (Thomas, 2026-12-15: "she uploaded
 * everything yet I can't see them"). */
function setMsg(id, ok, text) { var m = $(id); if (!m) return; m.className = 'formmsg' + (ok ? ' ok' : ' err'); m.textContent = text; }

/* ---------- Session displacement (server form of one-login-per-browser) ----------
 * The demo rule survives as behaviour: signing in with one role signs the
 * other role OUT on this browser (its server session is destroyed too),
 * with the same plain-language notice. */
function displaceOtherRole(newRole) {
  var displaced = null;
  if (newRole !== 'seeker' && MWCore.getToken('seeker')) {
    // Cookie-only caveat: in a browser the new login's Set-Cookie has
    // already replaced the old role's cookie, so a logout call now would
    // destroy the NEW session. Only send the logout when we hold a real
    // (Node/in-memory) cookie value for the old role; in browsers the old
    // session is simply orphaned server-side and expires within 7 days.
    if (MWCore.getToken('seeker') !== 'cookie') api.seeker.logout().catch(function () {});
    MWCore.setToken('seeker', null);     if (isLoggedIn()) { displaced = 'seeker'; state.session = null; save(); applyAuthUI(); renderProgress(); }
  }
  if (newRole === 'seeker' && MWCore.getToken('admin')) {
    if (MWCore.getToken('admin') !== 'cookie') api.admin.logout().catch(function () {});
    MWCore.setToken('admin', null);     if (adminAuthed && adminRole) { displaced = adminRole; setAdminRole(null); renderAdmin(); }
  }
  if (newRole) writeActiveLogin(newRole, newRole === 'seeker' ? (state.session ? state.session.email : '') : (adminStaffEmail || ''));
  return displaced;
}

/* ================= Seeker hydration & sync ================= */

function cvSizeText(p) {
  if (p.cvText) return Math.max(1, Math.round(p.cvText.length / 1024)) + ' KB';
  return 'on file';
}

function introApiToDemo(s) {
  var p1 = s.interview.part1, p2 = s.interview.part2;
  if (!p1.done) return null;
  return {
    answers: [], flags: [], unanswered: [], questions: [], topics: [],
    usable: !/could not be used/.test(p1.summary || ''),
    score: p1.score, summary: p1.summary || '', done: true,
    video: {
      done: !!p2.done, completedAt: null,
      answers: (p2.answers || []).map(function (a, i) {
        return { q: i, question: a.question, mode: a.mode, duration: a.durationSec || null, at: null, text: a.text || '', transcript: a.transcript || '' };
      })
    }
  };
}

function matchApiToDemo(m) {
  return { job: MWCore.jobApiToDemo(m), score: m.score, matched: m.matchedSkills || [], missing: m.missingSkills || [] };
}

function mergeSeekerJobs() {
  var byId = {};
  cache.matches.forEach(function (m) { byId[m.job.id] = m.job; });
  (state.applications || []).forEach(function (a) { if (a._job) byId[a.jobId] = a._job; });
  EFFECTIVE_JOBS = Object.keys(byId).map(function (k) { return byId[k]; });
}

function hydrateSeeker(s, extras) {
  extras = extras || {};
  state.account = {
    name: s.name, email: s.email, phone: s.phone || '', verified: !!s.steps.verified,
    emailVerified: !!s.emailVerified,
    created: (s.createdAt || '').slice(0, 10), sample: !!s.sample
  };
  state.profile = MWCore.profileApiToDemo(s);
  state.documents = (s.profile && Array.isArray(s.profile.documents)) ? s.profile.documents : [];
  state.cv = s.profile.cvFileName ? { name: s.profile.cvFileName, size: cvSizeText(s.profile), text: s.profile.cvText || '', storageId: s.profile.cvStorageId || '' } : null;
  state.verify = { status: s.verification.status, idType: MWCore.DOC_LABEL[s.verification.docType] || 'National ID' };
  state.intro = introApiToDemo(s);
  state.session = { email: s.email, name: s.name, ts: Date.now() };
  if (extras.matchesResp) {
    cache.matches = (extras.matchesResp.matches || []).map(matchApiToDemo);
    state.lastMatches = cache.matches.map(function (m) { return m.job.id; });
    state.seenMatches = state.lastMatches.slice();
  }
  if (extras.applications) {
    state.applications = extras.applications.map(function (a) {
      return {
        _serverId: a.id, _job: a.job ? MWCore.jobApiToDemo(a.job) : null,
        jobId: a.jobId, title: a.job ? a.job.title : '', company: a.job ? a.job.employer : '',
        jobFilled: !!(a.job && a.job.status === 'filled'),
        location: a.job ? a.job.location : '', status: a.outcome,
        documentsProvided: a.documentsProvided || [],
        date: (a.appliedAt || '').slice(0, 10), answers: [], questions: []
      };
    });
  }
  if (extras.chats) cache.chats = extras.chats;
  mergeSeekerJobs();
  save();
}

async function refreshSeekerData() {
  var rs = await Promise.all([api.seeker.me(), api.seeker.matches(), api.seeker.applications(), api.seeker.chats()]);
  hydrateSeeker(rs[0].seeker, { matchesResp: rs[1], applications: rs[2].applications, chats: rs[3].chats });
  return rs[0].seeker;
}

async function refreshMatches() {
  var mR = await api.seeker.matches();
  cache.matches = (mR.matches || []).map(matchApiToDemo);
  state.lastMatches = cache.matches.map(function (m) { return m.job.id; });
  mergeSeekerJobs();
  save();
}

/* Light refresh after verification: steps + verify record only, so an
 * in-progress interview on this screen is never disturbed. */
async function refreshSeekerLight() {
  try {
    var r = await api.seeker.me();
    state.verify = { status: r.seeker.verification.status, idType: MWCore.DOC_LABEL[r.seeker.verification.docType] || 'National ID' };
    if (state.account) state.account.verified = !!r.seeker.steps.verified;
    save(); renderVerify(); renderProgress(); applyAuthUI();
  } catch (e) { /* stay on local state */ }
}

/* Sync honesty (2026-12-15): a failed save must never look like a saved
   one. Show a plain banner; the work stays on this device and
   pushLocalIfAhead uploads it on the next login/session restore. */
function mwSyncNote(show) {
  try {
    var b = document.getElementById('mwSyncBanner');
    if (show) {
      if (!b) {
        b = document.createElement('div'); b.id = 'mwSyncBanner'; b.setAttribute('role', 'alert');
        b.style.cssText = 'position:fixed;top:0;left:0;right:0;z-index:9999;background:#8c2f12;color:#fff;padding:10px 14px;font-size:14px;text-align:center';
        b.innerHTML = 'We couldn\u2019t save your latest changes to the server \u2014 they are kept on this device and will upload automatically when you reopen MatchWork. Please check your connection. <button type="button" style="margin-left:10px;background:#fff;color:#8c2f12;border:0;border-radius:6px;padding:2px 10px;cursor:pointer">OK</button>';
        b.querySelector('button').onclick = function () { if (b.remove) b.remove(); };
        document.body.appendChild(b);
      }
    } else if (b && b.remove) { b.remove(); }
  } catch (e) {}
}

/* If this device holds finished work the server has not got yet (an
   earlier save failed silently, e.g. a rate limit), push it BEFORE the
   server copy is read back over the local state. Only for the same
   account the device was last used with. */
async function pushLocalIfAhead() {
  if (!MWCore.getToken('seeker') || !state.account || !state.account.email) return;
  try {
    var me = await api.seeker.me();
    if (!me.seeker || me.seeker.email !== state.account.email) return;
    var steps = me.seeker.steps || {};
    var sp = me.seeker.profile || {};
    if (state.profile && state.profile.name && !(sp.location || sp.field || (sp.skills || []).length)) await syncProfileDocs();
    /* Documents added on this device that the server lacks ride the
       same push — their own add/remove sync may have been missed. */
    if (Array.isArray(state.documents) && state.documents.length > ((sp.documents || []).length)) await syncProfileDocs();
    /* Applications made on this device that the server lacks (a
       no-interview apply whose own sync was missed) are pushed too —
       otherwise the next hydrate would wipe them. */
    try {
      var al = await api.seeker.applications();
      var sJobs = {};
      (al.applications || []).forEach(function (a) { sJobs[a.jobId] = true; });
      var locals = state.applications || [];
      for (var ai = 0; ai < locals.length; ai++) { if (!sJobs[locals[ai].jobId]) await syncJobApplication(locals[ai].jobId); }
    } catch (e) { /* applications list unreadable — refresh still applies */ }
    if (state.intro && state.intro.done && !steps.part1Done) await syncPart1();
    if (typeof videoDone === 'function' && videoDone() && !steps.part2Done) await syncPart2();
  } catch (e) { /* the refresh that follows still applies */ }
}

async function syncPart1() {
  if (!MWCore.getToken('seeker') || !state.intro || !state.intro.done) return;
  var qs = state.intro.questions || [], ans = state.intro.answers || [];
  var thread = [];
  var n = Math.max(qs.length, ans.length);
  for (var i = 0; i < n; i++) {
    if (qs[i]) thread.push({ from: 'interviewer', text: qs[i] });
    if (ans[i] !== undefined) thread.push({ from: 'seeker', text: ans[i] });
  }
  var keywords = [];
  (state.intro.topics || []).forEach(function (t) { if (t && t.label) keywords.push(t.label); });
  MWCore.splitListKeep((state.profile || {}).skills).forEach(function (k) { if (keywords.indexOf(k) < 0) keywords.push(k); });
  try {
    await api.seeker.part1({ thread: thread, score: state.intro.score, summary: state.intro.summary, keywords: keywords.slice(0, 12) });
    mwSyncNote(false);
    await refreshMatches();
  } catch (e) { mwSyncNote(true); }
}

async function syncPart2() {
  if (!MWCore.getToken('seeker')) return;
  try {
    await api.seeker.part2({
      answers: videoAnswers().map(function (a) {
        return { question: a.question, mode: a.mode, durationSec: a.duration || 0, text: a.text || '', transcript: a.transcript || '' };
      })
    });
    mwSyncNote(false);
    await refreshSeekerData();
    renderApplications(); renderProgress(); runMatching(); updateMatchNotification();
  } catch (e) { mwSyncNote(true); }
}

/* The page's own handlers (submit/edit buttons in index.html) live in
   a different script scope and cannot see these functions — expose the
   bridges they call. (Their earlier `typeof syncPart1` checks silently
   never fired: api.js is one IIFE.) */
window.mwSyncPart1 = syncPart1;
window.mwSyncPart2 = syncPart2;
window.mwSyncProfileDocs = syncProfileDocs;
window.mwSyncJobApplication = syncJobApplication;

async function syncProfileDocs() {
  if (!MWCore.getToken('seeker') || !state.profile) return;
  try { await api.seeker.profile(MWCore.profileDemoToApi(state.profile, state.cv, state.documents)); mwSyncNote(false); } catch (e) { mwSyncNote(true); }
}

async function syncJobApplication(jobId) {
  if (!MWCore.getToken('seeker')) return;
  var local = (state.applications || []).find(function (a) { return a.jobId === jobId; });
  if (!local || local._serverId) return;
  try {
    var created = null;
    try { created = await api.seeker.apply(jobId); }
    catch (e) { if (e.status !== 409) throw e; }
    var appId = created && created.application ? created.application.id : null;
    if (!appId) {
      var list = await api.seeker.applications();
      var found = (list.applications || []).find(function (a) { return a.jobId === jobId; });
      appId = found ? found.id : null;
    }
    if (appId) {
      var qs = local.questions || [], ans = local.answers || [];
      var thread = [];
      var n = Math.max(qs.length, ans.length);
      for (var i = 0; i < n; i++) {
        if (qs[i]) thread.push({ from: 'interviewer', text: qs[i] });
        if (ans[i] !== undefined) thread.push({ from: 'seeker', text: ans[i] });
      }
      await api.seeker.jobInterview(appId, thread);
    }
    var apps = await api.seeker.applications();
    var meR = await api.seeker.me();
    hydrateSeeker(meR.seeker, { applications: apps.applications });
    renderApplications(); renderProgress();
  } catch (e) { /* local application stays visible; server catches up on login */ }
}

/* ================= Seeker-side overrides ================= */

var __orig = {};
function installSeekerOverrides() {
  __orig.finishIntro = window.finishIntro;
  window.finishIntro = function () {
    var r = __orig.finishIntro.apply(null, arguments);
    syncPart1();
    return r;
  };
  __orig.keepVideoAnswer = window.keepVideoAnswer;
  window.keepVideoAnswer = function () {
    var r = __orig.keepVideoAnswer.apply(null, arguments);
    if (r && videoDone()) syncPart2();
    return r;
  };
  __orig.jobAdvance = window.jobAdvance;
  window.jobAdvance = function () {
    var before = {};
    (state.applications || []).forEach(function (a) { before[a.jobId] = true; });
    var jobAtStart = currentJobRef();
    var r = __orig.jobAdvance.apply(null, arguments);
    (state.applications || []).forEach(function (a) { if (!before[a.jobId]) syncJobApplication(a.jobId); });
    return r;
  };
  __orig.submitVerification = window.submitVerification;
  window.submitVerification = function (email, work) {
    var ok = __orig.submitVerification.apply(null, arguments);
    /* Do NOT gate the server submission on the demo function's return
     * value: in server mode window.setVerificationFor is the admin stub
     * (it only forwards revocations), so it returns undefined for a
     * seeker's own submission and the POST never fired — the Submit
     * button looked completely dead (Thomas, 2026-12-15). The server
     * record is the truth; refreshSeekerLight re-reads it. */
    var mine = !!(MWCore.getToken('seeker') && state.account && norm(email) === norm(state.account.email));
    if (mine) {
      api.seeker.verification({
        docType: MWCore.DOC_API[work.idType] || 'national-id',
        selfieRef: captureRef(work.face), idFrontRef: captureRef(work.front), idBackRef: captureRef(work.back)
      }).then(refreshSeekerLight).catch(function () {});
    }
    return ok || mine;
  };
  __orig.doLogout = window.doLogout;
  window.doLogout = function () {
    if (MWCore.getToken('seeker')) {
      api.seeker.logout().catch(function () {});
      MWCore.setToken('seeker', null);     }
    clearActiveLogin();
    return __orig.doLogout.apply(null, arguments);
  };
  window.computeMatches = function () {
    if (!MWCore.getToken('seeker')) return [];
    return cache.matches;
  };
  window.employerReplyPending = function () {
    return (cache.chats || []).some(function (c) {
      var ms = c.messages || [];
      return ms.length && ms[ms.length - 1].side === 'employer';
    });
  };
  window.renderSeekerThread = renderSeekerThreadServer;
}

function currentJobRef() {
  try { return typeof currentJob !== 'undefined' ? currentJob : null; } catch (e) { return null; }
}

/* The candidate side of an employer interview, fed by GET /api/seeker/chats
 * (same copy and layout as the demo's thread). */
function renderSeekerThreadServer(d, app) {
  var chat = (cache.chats || []).find(function (c) { return c.jobId === app.jobId; });
  if (!chat) return;
  var sid = 'st_' + String(app.jobId).replace(/[^a-z0-9]/gi, '_');
  var wrap = document.createElement('div'); wrap.style.marginTop = '12px';
  var h = '<h4 style="margin:6px 0">Employer interview — ' + esc(chat.employer) + '</h4>';
  if (app.employerNote) h += '<p class="sub"><strong>Employer update:</strong> ' + esc(app.employerNote) + '</p>';
  h += '<p class="sub">This is your in-platform interview with the employer for this role. Keep all communication here — contact details (email, phone, WhatsApp, links, payment numbers) cannot be shared in this chat and are blocked automatically, including disguised spellings. Contact details are only exchanged through the platform after a decision and an admin-confirmed handover.</p><div class="chat">';
  (chat.messages || []).forEach(function (m) {
    h += '<div class="msg ' + (m.side === 'seeker' ? 'me' : 'ai') + '">' + (m.side === 'employer' ? '<strong>Employer:</strong> ' : '') + esc(m.text) + '</div>';
  });
  h += '</div>';
  if (chat.paused) {
    h += '<div class="flagbox"><strong>This chat has been paused</strong> because contact details were shared in it. The platform admin has been alerted and can unblock it. Your account and your other matches are not affected.</div>';
  } else {
    h += '<label for="' + sid + '_ta">Reply to the employer</label><textarea id="' + sid + '_ta" placeholder="Type your reply…"></textarea><div class="btnrow"><button type="button" class="btn" id="' + sid + '_send">Send reply</button></div>';
    if ((chat.strikes || 0) > 0) h += '<p class="formmsg err">Warning: ' + chat.strikes + ' of your messages in this chat were blocked for containing contact details. After 3 blocked messages the chat is paused and the admin is alerted.</p>';
  }
  wrap.innerHTML = h; d.appendChild(wrap);
  var btn = document.getElementById(sid + '_send');
  if (btn) btn.onclick = async function () {
    var ta = document.getElementById(sid + '_ta');
    var text = ta ? ta.value : '';
    if (!String(text).trim()) { renderApplications(); return; }
    try {
      await api.seeker.chatSend(chat.inviteId, text);
    } catch (e) {
      if (e.status === 422) alert('Contact details can\u2019t be shared here \u2014 all communication stays on the platform. Your message was blocked and not sent.');
    }
    try { var cR = await api.seeker.chats(); cache.chats = cR.chats; } catch (e) {}
    renderApplications(); refreshAdminData();
  };
}

/* ================= Admin hydration & mappers ================= */

function displayEnteredBy(j) {
  if (!j.enteredBy) return 'Overall Admin';
  var isStaff = cache.staff.some(function (s) { return s.name === j.enteredBy; });
  return isStaff ? j.enteredBy + ' (Staff)' : j.enteredBy;
}

function jobApiToDemoAdmin(j) {
  var out = MWCore.jobApiToDemo(j);
  out.enteredBy = displayEnteredBy(j);
  return out;
}

function snapshotFromAdminSeeker(s) {
  var apps = cache.applications.filter(function (a) { return a.applicant && a.applicant.id === s.id; });
  var verified = s.verification && s.verification.status === 'verified';
  return {
    account: {
      _serverId: s.id, name: s.name, email: s.email, phone: s.phone || '', verified: verified, sample: !!s.sample, paused: !!s.paused,
      created: (s.createdAt || '').slice(0, 10)
    },
    profile: s.profile && (s.profile.location || s.profile.field || (s.profile.skills || []).length) ? {
      name: s.name, email: s.email, location: s.profile.location || '',
      field: s.profile.category === 'Community Impact & Care' ? MWCore.IMPACT_FIELD_STR : (s.profile.field || ''),
      skills: (s.profile.skills || []).join(', '), experience: s.profile.experience || '',
      roles: (s.profile.desiredRoles || []).join(', '), pathways: s.profile.pathways || [],
      internPayPref: s.profile.internPayPref === 'paid-only' ? 'paid_only' : 'any',
      workModes: s.profile.workModes || ['remote', 'hybrid', 'onsite']
    } : null,
    cv: s.profile && s.profile.cvFileName ? { name: s.profile.cvFileName, size: '', text: s.profile.cvText || '', storageId: s.profile.cvStorageId || '' } : null,
    intro: s.interview.part1Done ? {
      done: true, score: s.interview.part1Score, summary: s.interview.part1Summary || '', answers: [],
      video: {
        done: !!s.interview.part2Done,
        answers: Array.from({ length: s.interview.part2Answers || 0 }, function () { return { question: '', mode: 'video', duration: null }; })
      }
    } : null,
    verify: {
      status: s.verification.status, idType: MWCore.DOC_LABEL[s.verification.docType] || 'National ID',
      face: s.verification.selfieRef || null, idFront: s.verification.idFrontRef || null, idBack: s.verification.idBackRef || null,
      faceFallback: s.verification.selfieRef === 'fallback', idFrontFallback: s.verification.idFrontRef === 'fallback', idBackFallback: s.verification.idBackRef === 'fallback',
      submittedAt: s.verification.submittedAt || '', verifiedAt: s.verification.verifiedAt || '',
      revokedAt: s.verification.revokedAt || '',
      decidedAt: s.verification.decidedAt || '', decidedBy: s.verification.decidedBy || '',
      provider: s.verification.provider || null, providerReason: s.verification.providerReason || null
    },
    applications: apps.map(function (a) {
      var job = cache.jobsRaw.find(function (j) { return j.id === (a.job && a.job.id); });
      return {
        _serverId: a.id, jobId: a.job ? a.job.id : '', title: a.job ? a.job.title : '',
        company: a.job ? a.job.employer : '', location: job ? (job.location || '') : '',
        status: a.outcome, date: (a.appliedAt || '').slice(0, 10),
        documentsProvided: a.documentsProvided || [],
        score: typeof a.matchScore === 'number' ? a.matchScore : undefined, answers: []
      };
    }),
    lastMatches: (s.matches || []).map(function (m) { return m.id; }),
    seenMatches: (s.matches || []).map(function (m) { return m.id; }),
    sample: !!s.sample
  };
}

function blockedForInvite(inviteId, email) {
  return (cache.blocked || []).filter(function (b) {
    return b.inviteId === inviteId && emailBySeekerId(b.seekerId) === email;
  }).map(function (b) {
    return { side: b.side === 'seeker' ? 'candidate' : 'employer', kind: 'contact details', redacted: b.redacted, date: b.at || '' };
  });
}

function pendingEditDemo(inv, jobDemo, jobRaw) {
  var rev = inv.pendingRevision;
  var merged = Object.assign({}, jobRaw || {}, rev, { id: jobRaw ? jobRaw.id : '' });
  var job = MWCore.jobApiToDemo(merged);
  return {
    company: rev.employer || (jobDemo ? jobDemo.company : '') || '',
    contactPerson: inv.contactPerson || '', contactEmail: inv.contactEmail || '', contactPhone: inv.contactPhone || '',
    job: job, submittedAt: ''
  };
}

function inviteApiToDemo(inv) {
  var jobRaw = cache.jobsRaw.find(function (j) { return j.id === inv.jobId }) || null;
  var job = jobRaw ? jobApiToDemoAdmin(jobRaw) : null;
  var releases = {}, decisions = {}, handover = {}, threads = {};
  (inv.releases || []).forEach(function (r) {
    releases[emailBySeekerId(r.seekerId)] = {
      feePaid: r.feeStatus === 'paid' || r.feeStatus === 'waived', feeWaived: r.feeStatus === 'waived', feeDate: r.feeConfirmedAt || '',
      released: !!r.released, releasedDate: r.releasedAt || '', _seekerId: r.seekerId
    };
  });
  Object.keys(inv.decision || {}).forEach(function (id) { decisions[emailBySeekerId(id)] = inv.decision[id] === 'taking' ? 'taking' : 'not_taking'; });
  Object.keys(inv.handover || {}).forEach(function (id) { handover[emailBySeekerId(id)] = true; });
  var bySeeker = {};
  ((inv.chat && inv.chat.messages) || []).forEach(function (m) {
    var k = emailBySeekerId(m.seekerId);
    (bySeeker[k] = bySeeker[k] || []).push({ side: m.side === 'seeker' ? 'candidate' : 'employer', text: m.text, date: m.at || '' });
  });
  Object.keys(bySeeker).forEach(function (k) {
    threads[k] = {
      messages: bySeeker[k], blocked: blockedForInvite(inv.id, k),
      employerStrikes: (inv.chat && inv.chat.strikesEmployer) || 0,
      candidateStrikes: (inv.chat && inv.chat.strikesSeeker) || 0,
      paused: !!(inv.chat && inv.chat.paused)
    };
  });
  return {
    _serverId: inv.id, _ctx: 'admin', token: inviteTokenFor(inv.id),
    employerName: inv.employerName, contactEmail: inv.contactEmail, contactPerson: inv.contactPerson || '', contactPhone: inv.contactPhone || '',
    company: job ? job.company : inv.employerName,
    status: inv.status === 'revoked' ? 'revoked' : 'active',
    stage: inv.status === 'created' ? 'invited' : (inv.status === 'revoked' ? 'submitted' : inv.status),
    created: inv.createdAt || '', job: job,
    releases: releases, decisions: decisions, decisionDates: {}, threads: threads, handover: handover,
    flagged: !!(inv.chat && inv.chat.paused),
    paused: !!inv.paused,
    source: inv.source === 'self' ? 'self' : 'staff',
    founding: !!inv.founding, foundingActive: !!inv.foundingActive, foundingUntil: inv.foundingUntil || null,
    pendingEdit: inv.pendingRevision ? pendingEditDemo(inv, job, jobRaw) : null,
    editRejected: inv.lastEditRejected ? 'rejected' : undefined,
    sample: !!inv.sample
  };
}

function paymentApiToDemo(p) {
  var job = cache.jobsRaw.find(function (j) { return j.id === p.jobId; });
  var seeker = cache.seekers.find(function (s) { return s.id === p.seekerId; });
  return {
    _serverId: p.id, date: String(p.date || '').slice(0, 10), employer: p.employer || '',
    job: p.jobLabel || (job ? job.title : ''), candidate: p.candidateLabel || (seeker ? seeker.name : ''),
    type: p.type || '', amount: p.amountKes || 0, method: p.method || '', status: p.status || '',
    reference: p.reference || '', notes: p.notes || '', releaseRef: p.releaseId || undefined, sample: !!p.sample
  };
}

async function hydrateAdminData() {
  var jobsR = await api.admin.jobs();
  cache.jobsRaw = jobsR.jobs;
  /* Fetch only what the signed-in role's level may see — the server
   * enforces the same cumulative gates (staff 1 < admin 2 < manager 3
   * < owner 4), so asking above the level would just 403. */
  var lvl = (typeof adminLevel === 'function') ? adminLevel() : (adminRole === 'owner' ? 4 : 1);
  var rs = await Promise.all([
    api.admin.seekers(),
    api.admin.invites(),
    lvl >= 2 ? api.admin.applications() : Promise.resolve(null),
    lvl >= 3 ? api.admin.staff() : Promise.resolve(null),
    lvl >= 3 ? api.admin.payments() : Promise.resolve(null),
    lvl >= 4 ? api.admin.blockedLog() : Promise.resolve(null),
    lvl >= 4 ? api.admin.seedStatus() : Promise.resolve(null)
  ]);
  cache.seekers = rs[0].seekers;
  cache.invitesRaw = rs[1].invites;
  if (rs[2]) cache.applications = rs[2].applications;
  if (rs[3]) cache.staff = rs[3].staff;
  if (rs[4]) cache.payments = rs[4].payments;
  if (rs[5]) cache.blocked = rs[5].blocked;
  if (rs[6]) cache.samplePresent = !!rs[6].present;
  cache.invites = cache.invitesRaw.map(inviteApiToDemo);
  EFFECTIVE_JOBS = cache.jobsRaw.map(jobApiToDemoAdmin);
}

async function hydrateInvites() {
  var rs = await Promise.all([
    api.admin.invites(),
    adminRole === 'owner' ? api.admin.blockedLog() : Promise.resolve(null)
  ]);
  cache.invitesRaw = rs[0].invites;
  if (rs[1]) cache.blocked = rs[1].blocked;
  cache.invites = cache.invitesRaw.map(inviteApiToDemo);
}
async function hydratePayments() {
  var r = await api.admin.payments();
  cache.payments = r.payments;
}
async function hydrateStaff() {
  var r = await api.admin.staff();
  cache.staff = r.staff;
  EFFECTIVE_JOBS = cache.jobsRaw.map(jobApiToDemoAdmin);
}
async function hydrateSeekersAdmin() {
  var canApps = (typeof adminLevel === 'function') ? adminLevel() >= 2 : adminRole === 'owner';
  var rs = await Promise.all([
    api.admin.seekers(),
    canApps ? api.admin.applications() : Promise.resolve(null)
  ]);
  cache.seekers = rs[0].seekers;
  if (rs[1]) cache.applications = rs[1].applications;
}

/* Mirrors the demo's auto-seed: on a completely empty server, the first
 * owner login loads the sample world so the demo logins work. */
async function maybeAutoSeedServer() {
  if (adminRole !== 'owner') return;
  var empty = !cache.seekers.length && !cache.jobsRaw.length && !cache.invitesRaw.length && !cache.payments.length && !cache.staff.length;
  if (!empty) return;
  try { await api.admin.seed(); await hydrateAdminData(); } catch (e) { /* leave empty */ }
}

function installAdminOverrides() {
  window.loadInvites = function () { return cache.invites.concat(cache.empInvite ? [cache.empInvite] : []); };
  window.saveInvites = function (list) { if (Array.isArray(list)) cache.invites = list.filter(function (i) { return i._ctx !== 'employer'; }); };
  window.loadStaff = function () {
    return cache.staff.map(function (s) { return { _serverId: s.id, name: s.name, email: s.email, role: s.role || 'staff', mustChangePassword: !!s.mustChangePassword, active: s.active, sample: !!s.sample, jobsEntered: s.jobsEntered || 0 }; });
  };
  window.saveStaff = function () {};
  window.loadPayments = function () { return cache.payments.map(paymentApiToDemo); };
  window.savePayments = function () {};
  window.persistJobs = function () {};
  window.adminRecord = function () { return ADMIN_CONFIGURED ? { server: true } : null; };
  window.allSeekerSnapshots = function () {
    var out = {};
    cache.seekers.forEach(function (s) { out[norm(s.email)] = snapshotFromAdminSeeker(s); });
    return out;
  };
  var origFind = window.findSeekerSnapshot;
  window.findSeekerSnapshot = function (email) {
    if (email && cache.empSnapshots) {
      var keys = Object.keys(cache.empSnapshots);
      for (var i = 0; i < keys.length; i++) {
        var snap = cache.empSnapshots[keys[i]];
        if (snap && snap.account && norm(snap.account.email || '') === norm(email)) return snap;
      }
    }
    var all = window.allSeekerSnapshots();
    if (email && all[norm(email)]) return all[norm(email)];
    if (state.account && email && norm(state.account.email) === norm(email)) return seekerSnapshot();
    return null;
  };
  window.inviteMatches = function (inv) {
    if (!inv) return [];
    if (inv._ctx === 'employer') {
      return (cache.empCandidates || []).map(function (c) { return { key: c.seekerId, score: c.score }; }).sort(function (a, b) { return b.score - a.score; });
    }
    var raw = cache.invitesRaw.find(function (i) { return i.id === inv._serverId; });
    if (!raw || !raw.candidates) return [];
    return raw.candidates.map(function (c) { return { key: emailBySeekerId(c.seekerId), score: c.score, _seekerId: c.seekerId }; });
  };
  window.approveAdminOutcome = function (ck, val) {
    var row = adminAppRows().find(function (r) { return adminAppCardKey(r) === ck; });
    if (!row) return false;
    var appRec = cache.applications.find(function (a) {
      return a.applicant && norm(a.applicant.email) === norm(row.key) && a.job && a.job.id === row.app.jobId;
    });
    if (!appRec) return false;
    (async function () {
      try {
        await api.admin.stageOutcome(appRec.id, val);
        await api.admin.approveOutcome(appRec.id);
        appRec.outcome = val; appRec.stagedOutcome = null;
        if (MWCore.getToken('seeker')) { try { await refreshSeekerData(); } catch (e) {} }
      } catch (e) {
        var n = $('adminAppMsg');
        if (n) { n.className = 'formmsg err'; n.textContent = 'That outcome could not be saved on the server: ' + e.message; }
      }
      renderApplications(); renderAdminApps(); renderAdminSeekers();
    })();
    return true;
  };
  window.toggleAdminJob = function (id) {
    var j = EFFECTIVE_JOBS.find(function (x) { return x.id === id; });
    if (!j) return;
    var next = j.status === 'closed' ? 'open' : 'closed';
    api.admin.jobPatch(id, { status: next }).then(async function () {
      var r = await api.admin.jobs(); cache.jobsRaw = r.jobs; EFFECTIVE_JOBS = cache.jobsRaw.map(jobApiToDemoAdmin);
      renderAdminJobs(); refreshSeekerMatches();
    }).catch(function () {});
  };
  window.deleteAdminJob = function (id) {
    if (!confirm('Delete this backend job permanently? Seekers will no longer be matched to it.')) return;
    api.admin.jobDelete(id).then(async function () {
      var r = await api.admin.jobs(); cache.jobsRaw = r.jobs; EFFECTIVE_JOBS = cache.jobsRaw.map(jobApiToDemoAdmin);
      renderAdminJobs(); refreshSeekerMatches();
    }).catch(function () {});
  };
  window.setAccountVerified = function (email, flag) {
    if (flag) return; // verification itself is the seeker's own submission
    var id = seekerIdByEmail(email);
    if (!id) return;
    api.admin.revokeVerification(id).then(async function () {
      await hydrateSeekersAdmin();
      renderAdminVerifications(); renderAdminSeekers();
    }).catch(function () {});
  };
  window.setVerificationFor = function (email, patch) {
    if (!patch) return;
    if (patch.status === 'revoked') { window.setAccountVerified(email, false); return; }
    if (patch.status === 'verified' || patch.status === 'rejected') {
      var id = seekerIdByEmail(email);
      if (!id) return;
      api.admin.decideVerification(id, patch.status === 'verified' ? 'approve' : 'reject').then(async function () {
        await hydrateSeekersAdmin();
        renderAdminVerifications(); renderAdminSeekers();
      }).catch(function () {});
    }
  };
  window.loadSampleData = function () {
    if (!MWCore.getToken('admin')) return;
    api.admin.seed().then(async function () {
      await hydrateAdminData(); cache.samplePresent = true;
      renderAdmin(); renderDemoNotes(); renderSampleStatus();
    }).catch(function () {});
  };
  window.removeSampleData = function () {
    if (!MWCore.getToken('admin')) return;
    api.admin.unseed().then(async function () {
      await hydrateAdminData(); cache.samplePresent = false;
      if (state.account && state.account.sample) {
        state.account = null; state.profile = null; state.cv = null; state.intro = null; state.verify = null;
        state.applications = []; state.lastMatches = []; state.seenMatches = []; state.session = null; save();
      }
      renderAdmin(); renderDemoNotes(); renderSampleStatus();
    }).catch(function () {});
  };
  window.sampleDataPresent = function () { return !!cache.samplePresent; };
}

/* ================= Employer link pages (server) ================= */

function empJobDemo(j) {
  if (!j) return null;
  var out = {
    id: '', title: j.title || '', company: j.employer || '', location: j.location || '',
    work_mode: j.workMode || 'onsite',
    field: j.category === 'Community Impact & Care' ? MWCore.IMPACT_FIELD_STR : (j.field || ''),
    skills: [], roles: [], keywords: [], status: j.status || 'open'
  };
  var pw = MWCore.PATHWAY_DEMO[j.pathway || ''];
  if (pw) out.pathway = pw;
  if (j.pay) out.pay = j.pay;
  out.job_type = j.jobType === 'contract' ? 'contract' : 'permanent';
  out.contract_months = out.job_type === 'contract' ? (j.contractMonths || null) : null;
  out.contract_renewable = out.job_type === 'contract' ? !!j.contractRenewable : false;
  out.required_docs = Array.isArray(j.requiredDocs) ? j.requiredDocs : [];
  out.required_docs_note = j.requiredDocsNote || '';
  out.interview_required = j.interviewRequired !== false;
  return out;
}

function empSnapshot(c) {
  var p = c.profile || {};
  return {
    account: { name: p.name || 'Candidate', email: c.contact ? c.contact.email : '', verified: !!p.verified, sample: false },
    profile: {
      name: p.name || '', email: '', location: p.location || '', field: p.field || '',
      skills: (p.skills || []).join(', '), experience: p.experience || '', roles: (p.desiredRoles || []).join(', ')
    },
    cv: p.cvPresent ? { name: 'CV document', size: '', text: '', storageId: p.cvStorageId || '' } : null,
    intro: {
      done: true, score: c.introduction ? c.introduction.part1Score : null,
      summary: c.introduction ? (c.introduction.part1Summary || '') : '', answers: [],
      video: {
        done: (c.videoAnswers || []).length > 0,
        answers: (c.videoAnswers || []).map(function (a) {
          return { question: a.question, mode: a.mode, duration: a.durationSec || null, text: a.text || '', transcript: '' };
        })
      }
    },
    verify: { status: p.verified ? 'verified' : 'none' },
    documentsProvided: c.documentsProvided || [],
    applications: [], lastMatches: [], seenMatches: [], sample: false
  };
}

async function empLoad(token) {
  var data = await api.employer.get(token);
  var inv = {
    _serverId: null, _ctx: 'employer', token: token,
    employerName: data.employerName, contactEmail: '', contactPerson: '',
    company: data.job ? data.job.employer : data.employerName,
    status: 'active', stage: data.status === 'created' ? 'invited' : data.status,
    created: '', job: empJobDemo(data.job),
    releases: {}, decisions: {}, decisionDates: {}, threads: {}, handover: {},
    flagged: false, pendingEdit: null,
    // M-Pesa STK fee payment is offered only when the server reports
    // Daraja configured; feeAmounts feeds the per-candidate fee label.
    mpesaEnabled: !!data.mpesaEnabled, feeAmounts: {},
    // Founding Employers: while the offer runs, interview fees show as
    // waived at their real price (feeWaivedAmounts, per candidate).
    founding: !!data.founding, foundingUntil: data.foundingUntil || null, feeWaivedAmounts: {},
    source: data.source || 'staff',
    editRejected: data.note && /not approved/.test(data.note) ? 'rejected' : undefined, sample: false
  };
  (data.candidates || []).forEach(function (c) {
    if (typeof c.feeAmount === 'number') inv.feeAmounts[c.seekerId] = c.feeAmount;
    if (c.feeWaived && typeof c.feeListAmount === 'number') inv.feeWaivedAmounts[c.seekerId] = c.feeListAmount;
  });
  if (data.pendingRevision && inv.job) {
    var merged = Object.assign({}, inv.job, {
      title: data.pendingRevision.title !== undefined ? data.pendingRevision.title : inv.job.title,
      company: data.pendingRevision.employer !== undefined ? data.pendingRevision.employer : inv.job.company,
      location: data.pendingRevision.location !== undefined ? data.pendingRevision.location : inv.job.location,
      work_mode: data.pendingRevision.workMode || inv.job.work_mode,
      field: data.pendingRevision.category === 'Community Impact & Care' ? MWCore.IMPACT_FIELD_STR : (data.pendingRevision.field !== undefined ? data.pendingRevision.field : inv.job.field),
      skills: data.pendingRevision.skills || [], roles: data.pendingRevision.roles || [], keywords: data.pendingRevision.keywords || []
    });
    var pw = MWCore.PATHWAY_DEMO[data.pendingRevision.pathway || ''];
    if (pw) merged.pathway = pw; else delete merged.pathway;
    if (data.pendingRevision.pay !== undefined) { if (data.pendingRevision.pay) merged.pay = data.pendingRevision.pay; else delete merged.pay; }
    if (data.pendingRevision.requiredDocs !== undefined) merged.required_docs = data.pendingRevision.requiredDocs || [];
    if (data.pendingRevision.requiredDocsNote !== undefined) merged.required_docs_note = data.pendingRevision.requiredDocsNote || '';
    if (data.pendingRevision.interviewRequired !== undefined) merged.interview_required = data.pendingRevision.interviewRequired !== false;
    if (data.pendingRevision.jobType !== undefined) merged.job_type = data.pendingRevision.jobType === 'contract' ? 'contract' : 'permanent';
    if (data.pendingRevision.contractMonths !== undefined) merged.contract_months = data.pendingRevision.contractMonths || null;
    if (data.pendingRevision.contractRenewable !== undefined) merged.contract_renewable = !!data.pendingRevision.contractRenewable;
    if (merged.job_type !== 'contract') { merged.contract_months = null; merged.contract_renewable = false; }
    inv.pendingEdit = { company: merged.company, contactPerson: '', contactEmail: '', job: merged, submittedAt: '' };
  }
  cache.empData = data;
  cache.empCandidates = data.candidates || [];
  cache.empSnapshots = {};
  for (var i = 0; i < cache.empCandidates.length; i++) {
    var c = cache.empCandidates[i];
    if (!c.released) continue;
    inv.releases[c.seekerId] = { feePaid: true, released: true };
    if (c.decision) inv.decisions[c.seekerId] = c.decision === 'taking' ? 'taking' : 'not_taking';
    if (c.contact) inv.handover[c.seekerId] = true;
    cache.empSnapshots[c.seekerId] = empSnapshot(c);
    var msgs = [], paused = false;
    try {
      var ch = await api.employer.chatGet(token, c.seekerId);
      msgs = ch.messages || []; paused = !!ch.paused;
    } catch (e) { /* no chat yet */ }
    if (msgs.length || cache.empStarted.has(c.seekerId)) {
      inv.threads[c.seekerId] = {
        messages: msgs.map(function (m) { return { side: m.side === 'seeker' ? 'candidate' : 'employer', text: m.text, date: m.at || '' }; }),
        blocked: [], employerStrikes: 0, candidateStrikes: 0, paused: paused
      };
    }
  }
  cache.empInvite = inv;
  return inv;
}

/* Employer "View file" links carry only a data-file-pass attribute
 * (see fileViewLink in index.html). One delegated handler exchanges
 * the employer's master token — sent in a header, never in a URL —
 * for a 2-minute single-file pass, then opens the file with that
 * pass. The blank tab is opened synchronously inside the click so
 * popup blockers don't eat it. */
if (!window.__mwFilePassWired) {
  window.__mwFilePassWired = true;
  document.addEventListener('click', function (e) {
    var a = e.target && e.target.closest ? e.target.closest('[data-file-pass]') : null;
    if (!a) return;
    e.preventDefault();
    var tok = (typeof employerTokenFromHash === 'function') ? employerTokenFromHash() : null;
    if (!tok) return;
    var id = a.getAttribute('data-file-pass');
    var w = window.open('', '_blank');
    fetch('/api/files/' + encodeURIComponent(id) + '/grant', {
      method: 'POST', headers: { 'x-employer-token': tok }, credentials: 'same-origin'
    }).then(function (r) { return r.json().then(function (j) { return { ok: r.ok, j: j }; }); })
      .then(function (x) {
        if (x.ok && x.j && x.j.viewUrl) { if (w) w.location = x.j.viewUrl; else window.open(x.j.viewUrl, '_blank'); }
        else { if (w) w.close(); alert((x.j && x.j.error) || 'Could not open the file.'); }
      })
      .catch(function () { if (w) w.close(); alert('Could not open the file.'); });
  });
}

function installEmployerOverrides() {
  var origRender = window.renderEmployerView;
  __origRenderEmployerView = origRender;
  window.renderEmployerView = function () {
    var tok = employerTokenFromHash();
    if (!tok) return origRender.apply(null, arguments);
    if (cache.empInvite && cache.empInvite.token === tok) return origRender.apply(null, arguments);
    EMPLOYER_VIEW_ACTIVE = true; EMPLOYER_VIEW_TOKEN = tok;
    var hdr = document.querySelector('header'), hero = document.querySelector('.hero'), mn = document.querySelector('main'), ft = document.querySelector('footer');
    if (hdr) hdr.classList.add('hidden'); if (hero) hero.classList.add('hidden');
    if (mn) mn.classList.add('hidden'); if (ft) ft.classList.add('hidden');
    var view = $('employerView'); if (view) view.classList.remove('hidden');
    var body = $('empBody'); if (body) body.innerHTML = '<p class="sub">Loading your page…</p>';
    empLoad(tok).then(function () { origRender(); }).catch(function (err) {
      cache.empInvite = {
        _ctx: 'employer', token: tok, employerName: '', contactEmail: '', status: 'revoked', stage: 'invited',
        /* A paused employer's page load is refused with a paused
         * message (403) — flag it so the view shows the paused notice
         * instead of the generic not-active one. */
        employerPaused: !!(err && /paused/i.test(err.message || '')),
        job: null, releases: {}, decisions: {}, decisionDates: {}, threads: {}, handover: {}, flagged: false
      };
      origRender();
    });
    return true;
  };
  window.bindEmployerActions = function (inv) {
    var body = $('empBody'); if (!body) return;
    var form = $('empIntakeForm');
    if (form) {
      form.addEventListener('submit', async function (e) {
        e.preventDefault();
        var payKind = $('empPayKind').value; var pay = null;
        if (payKind) pay = { kind: payKind, label: payKind === 'paid' ? 'Paid internship' : 'Unpaid internship', detail: $('empPayDetail').value.trim() || (payKind === 'paid' ? 'Stipend (amount set by employer)' : 'Training & experience — no salary') };
        var pw = $('empPathway').value;
        var tf = (typeof readEmpTypeFields === 'function') ? readEmpTypeFields() : { job_type: 'permanent', contract_months: null, contract_renewable: false };
        try {
          await api.employer.intake(inv.token, {
            company: $('empCompany').value.trim(), contactPerson: $('empContact').value.trim(),
            contactEmail: $('empEmail').value.trim(), contactPhone: $('empPhone') ? $('empPhone').value.trim() : '', title: $('empJobTitle').value.trim(),
            location: $('empJobLoc').value.trim(), field: $('empJobField').value,
            category: $('empJobField').value === MWCore.IMPACT_FIELD_STR ? 'Community Impact & Care' : '',
            pathway: pw ? (MWCore.PATHWAY_API[pw] || null) : null, pay: pay,
            jobType: tf.job_type, contractMonths: tf.contract_months, contractRenewable: !!tf.contract_renewable,
            workMode: $('empWorkMode').value,
            skills: MWCore.splitListKeep($('empSkills').value), roles: MWCore.splitListKeep($('empRoles').value),
            keywords: MWCore.splitListKeep($('empKeywords').value),
            description: $('empDescription') ? $('empDescription').value.trim() : '',
            duties: $('empDuties') ? $('empDuties').value.trim() : '',
            requiredDocs: (typeof readEmpDocFields === 'function') ? readEmpDocFields() : [],
            requiredDocsNote: $('empDocsNote') ? $('empDocsNote').value.trim() : '',
            interviewRequired: $('empInterview') ? $('empInterview').value !== 'no' : true
          });
          cache.empInvite = null;
          await empLoad(inv.token);
          origRenderEmployerViewCall();
          if (adminAuthed) renderAdminInvites();
        } catch (err) { alert(err.message); }
      });
      return;
    }
    var eform = $('empEditForm');
    if (eform) {
      eform.addEventListener('submit', async function (e) {
        e.preventDefault();
        var vals = readEmpEditForm(inv);
        empEditMode = false;
        var wasApproved = inv.stage === 'approved';
        var changed = empValsChanged(empValsOf(inv), vals);
        try {
          await api.employer.edit(inv.token, {
            title: vals.job.title, employer: vals.job.company, location: vals.job.location,
            field: vals.job.field === MWCore.IMPACT_FIELD_STR ? 'Community Impact & Care' : vals.job.field,
            category: vals.job.field === MWCore.IMPACT_FIELD_STR ? 'Community Impact & Care' : '',
            pathway: vals.job.pathway ? (MWCore.PATHWAY_API[vals.job.pathway] || null) : null,
            jobType: vals.job.job_type === 'contract' ? 'contract' : 'permanent',
            contractMonths: vals.job.job_type === 'contract' ? (vals.job.contract_months || null) : null,
            contractRenewable: vals.job.job_type === 'contract' ? !!vals.job.contract_renewable : false,
            workMode: vals.job.work_mode, skills: vals.job.skills, roles: vals.job.roles,
            keywords: vals.job.keywords, pay: vals.job.pay || null,
            description: vals.job.description || '', duties: vals.job.duties || '',
            requiredDocs: vals.job.required_docs || [], requiredDocsNote: vals.job.required_docs_note || '',
            interviewRequired: vals.job.interview_required !== false
          });
          if (wasApproved) {
            empEditNotice = changed ? 'Your edited details were sent to the admin for approval. Your current approved details stay in use until the edit is approved.' : 'You did not change anything, so no edit was sent to the admin.';
          } else {
            empEditNotice = 'Details updated — awaiting admin confirmation.';
          }
          cache.empInvite = null;
          await empLoad(inv.token);
          origRenderEmployerViewCall();
          if (adminAuthed) renderAdminInvites();
        } catch (err) { alert(err.message); }
      });
      var cancel = eform.querySelector('[data-emp-edit-cancel]');
      if (cancel) cancel.onclick = function () { empEditMode = false; window.renderEmployerView(); };
      return;
    }
    body.querySelectorAll('[data-emp-pay]').forEach(function (b) {
      b.onclick = async function () {
        var key = b.getAttribute('data-emp-pay'); if (!key) return;
        var inp = body.querySelector('[data-emp-pay-phone="' + key + '"]');
        var msg = body.querySelector('[data-emp-pay-msg="' + key + '"]');
        var phone = inp ? inp.value.trim() : '';
        if (!phone) { if (msg) msg.textContent = 'Enter the M-Pesa phone number to receive the payment prompt.'; return; }
        b.disabled = true;
        try {
          var r = await api.employer.payFee(inv.token, key, phone);
          if (msg) msg.textContent = (r && r.message) || 'Check your phone and enter your M-Pesa PIN to complete the payment.';
        } catch (err) {
          if (msg) msg.textContent = err.message;
          b.disabled = false;
        }
      };
    });
    body.querySelectorAll('[data-emp-filled]').forEach(function (b) {
      b.onclick = async function () {
        // Two-step on-page confirm (Thomas, 2026-12-11): the first
        // click arms the button, the second confirms. No browser
        // pop-up — those are easy to miss and block some browsers.
        if (b.getAttribute('data-armed') !== '1') {
          b.setAttribute('data-armed', '1');
          b.textContent = 'Click again to confirm — stop matching for this role';
          setTimeout(function () { if (b.isConnected) { b.removeAttribute('data-armed'); b.textContent = 'Mark this position as filled'; } }, 6000);
          return;
        }
        b.disabled = true;
        try {
          await api.employer.markFilled(inv.token);
          cache.empInvite = null;
          await empLoad(inv.token);
          origRenderEmployerViewCall();
          if (adminAuthed) renderAdminInvites();
        } catch (err) { alert(err.message); b.disabled = false; }
      };
    });
    body.querySelectorAll('[data-emp-reopen]').forEach(function (b) {
      b.onclick = async function () {
        b.disabled = true;
        try {
          await api.employer.reopen(inv.token);
          cache.empInvite = null;
          await empLoad(inv.token);
          origRenderEmployerViewCall();
          if (adminAuthed) renderAdminInvites();
        } catch (err) { alert(err.message); b.disabled = false; }
      };
    });
    body.querySelectorAll('[data-emp-edit]').forEach(function (b) { b.onclick = function () { empEditMode = true; window.renderEmployerView(); }; });
    var disRej = body.querySelector('[data-emp-dismiss-rejected]');
    if (disRej) disRej.onclick = function () { delete inv.editRejected; window.renderEmployerView(); };
    body.querySelectorAll('[data-emp-interview]').forEach(function (b) {
      b.onclick = async function () {
        var key = EMP_KEYMAP[b.getAttribute('data-emp-interview')]; if (!key) return;
        cache.empStarted.add(key);
        cache.empInvite = null;
        await empLoad(inv.token);
        origRenderEmployerViewCall();
      };
    });
    body.querySelectorAll('[data-emp-send]').forEach(function (b) {
      b.onclick = async function () {
        var domId = b.getAttribute('data-emp-send');
        var key = EMP_KEYMAP[domId]; if (!key) return;
        var ta = body.querySelector('[data-emp-ta="' + domId + '"]');
        if (!ta) return;
        try {
          await api.employer.chat(inv.token, key, ta.value);
        } catch (err) {
          if (err.status === 422) {
            var st = (err.body && err.body.strikes) || 0;
            empFlash = 'Contact details can\u2019t be shared here \u2014 all communication stays on the platform. Your message was blocked. Warning ' + st + ' of 3' + ((err.body && err.body.paused) ? ' \u2014 this chat is now paused and the admin has been alerted.' : '.');
          } else if (err.status === 423) {
            empFlash = 'This chat is paused. The platform admin has been alerted and can unblock it.';
          } else { alert(err.message); return; }
        }
        cache.empInvite = null;
        await empLoad(inv.token);
        origRenderEmployerViewCall();
        if (adminAuthed) renderAdminInvites();
      };
    });
    body.querySelectorAll('[data-emp-decide]').forEach(function (b) {
      b.onclick = async function () {
        var parts = b.getAttribute('data-emp-decide').split('|');
        var key = EMP_KEYMAP[parts[0]], dec = parts[1]; if (!key) return;
        try {
          await api.employer.decision(inv.token, key, dec === 'taking' ? 'taking' : 'not-taking');
        } catch (err) { alert(err.message); return; }
        cache.empInvite = null;
        await empLoad(inv.token);
        origRenderEmployerViewCall();
        if (MWCore.getToken('seeker')) { try { await refreshSeekerData(); renderApplications(); } catch (e) {} }
        if (adminAuthed) renderAdminInvites();
      };
    });
  };
}
var __origRenderEmployerView = null;
function origRenderEmployerViewCall() {
  if (__origRenderEmployerView) return __origRenderEmployerView();
  return false;
}

/* ================= Phone verification (server) ================= */

var __vlink = null, __vlinkPending = null;

function seedLocalVerifyLink(rec) {
  var links = loadVLinks();
  links[rec.token] = { email: rec.email, expires: rec.expires, used: false };
  saveVLinks(links);
}

function installVerifyOverrides() {
  window.createVerifyLink = function () {
    if (!state.account) return null;
    if (__vlink && __vlink.expires > Date.now() + 5000 && norm(__vlink.email) === norm(state.account.email)) {
      seedLocalVerifyLink(__vlink);
      return __vlink.token;
    }
    if (!__vlinkPending) {
      __vlinkPending = api.seeker.verificationLink().then(function (r) {
        __vlink = { token: r.token, expires: Date.parse(r.expiresAt), email: state.account.email };
        seedLocalVerifyLink(__vlink);
        state._vtoken = r.token; save();
        __vlinkPending = null;
        renderVerify();
      }).catch(function () { __vlinkPending = null; });
    }
    return state._vtoken || null;
  };
  window.showPhoneVerify = function (token) {
    var hdr = document.querySelector('header'), hero = document.querySelector('.hero'), mn = document.querySelector('main'), ft = document.querySelector('footer');
    if (hdr) hdr.classList.add('hidden'); if (hero) hero.classList.add('hidden');
    if (mn) mn.classList.add('hidden'); if (ft) ft.classList.add('hidden');
    var view = $('phoneVerifyView'); if (view) view.classList.remove('hidden');
    var body = $('pvBody'); if (!body) return;
    PHONE_VIEW_ACTIVE = true;
    body.innerHTML = '<p class="sub">Checking your link…</p>';
    api.verify.get(token).then(function (r) {
      body.innerHTML = '<p class="sub">You are verifying the MatchWork account <strong>' + esc(r.email) + '</strong>. Take a live selfie, then photograph your National ID, Driver&#39;s Licence or Passport — the <strong>front</strong> and the <strong>back</strong> for a National ID or Driver&#39;s Licence; for a Passport the back cover is optional. <strong>Once you submit, our team checks your selfie against your ID photo — you are verified as soon as they approve it.</strong></p><div id="pvCapture"></div>';
      buildCaptureUI($('pvCapture'), {
        onSubmit: function (work) {
          api.verify.submit(token, {
            docType: MWCore.DOC_API[work.idType] || 'national-id',
            selfieRef: captureRef(work.face), idFrontRef: captureRef(work.front), idBackRef: captureRef(work.back)
          }).then(function () {
            body.innerHTML = '<div class="oknote"><strong>✓ Verification submitted.</strong><br>Your selfie and ID captures have been submitted and are pending a face check — no face comparison has been performed yet. You can close this page and return to MatchWork on your other device: log in and continue to Step 4.</div>';
          }).catch(function () {
            body.innerHTML = '<div class="note"><strong>Something went wrong</strong> — the account for this link was not found. Generate a new code from the verification step on MatchWork.</div>';
          });
        }
      });
    }).catch(function (e) {
      var reason = (e.body && e.body.reason) || 'notfound';
      body.innerHTML = '<div class="note"><strong>This verification link is not active.</strong><br>' + (reason === 'used' ? 'It has already been used. Go back to the verification step on MatchWork and generate a new code.' : reason === 'expired' ? 'It has expired. Go back to the verification step on MatchWork and generate a new code.' : 'It is not recognised. Check the link, or generate a new code from the verification step on MatchWork.') + '</div>';
    });
  };
}

/* ================= Form intercepts (capture phase) =================
 * The demo's own submit handlers are registered on the forms themselves;
 * a capture-phase listener on document runs first, and stopPropagation
 * keeps the local handler from firing in server mode. */

var SUBMITS = {
  registerForm: async function () {
    var name = $('regName').value.trim(), email = $('regEmail').value.trim();
    var phone = $('regPhone') ? $('regPhone').value.trim() : '';
    var pw = $('regPassword').value, pw2 = $('regPassword2').value;
    var msg = $('regMsg'); msg.className = 'formmsg err';
    if (pw.length < 8) { msg.textContent = 'Please choose a password of at least 8 characters.'; return; }
    if (pw !== pw2) { msg.textContent = 'Your passwords don\'t match — please type the same password twice.'; return; }
    try {
      await api.seeker.register({ name: name, email: email, phone: phone, password: pw });
    } catch (e) { msg.textContent = e.message; return; }
    msg.className = 'formmsg ok';
    msg.textContent = 'Almost done — we have emailed you a link to finish registering. Click it, then log in with the details you just registered.';
    applyAuthUI(); renderVerify(); renderProgress();
    $('loginEmail').value = email; $('loginPassword').value = '';
    showScreen('login');
    var lm = $('loginMsg'); lm.className = 'formmsg ok';
    lm.textContent = 'Almost done — we have emailed you a link to finish registering. Click it, then log in with the details you just registered.';
    var lp = $('loginPassword'); if (lp) lp.focus();
  },
  loginForm: async function () {
    var email = $('loginEmail').value.trim(), pw = $('loginPassword').value;
    var msg = $('loginMsg'); msg.className = 'formmsg err';
    var rb = $('loginResendBtn'); if (rb) rb.classList.add('hidden');
    try {
      await api.seeker.login({ email: email, password: pw });
    } catch (e) {
      msg.textContent = e.message;
      /* Registration not finished (email gate): offer a fresh link. */
      if (rb && e && e.body && e.body.code === 'email_unverified') {
        rb.classList.remove('hidden');
        rb.onclick = async function () {
          rb.disabled = true;
          try {
            await api.auth.resendVerification(email);
            msg.className = 'formmsg ok';
            msg.textContent = 'We have sent the confirmation email again — check your inbox (and the spam folder), click the link in it, then log in.';
            rb.classList.add('hidden');
          } catch (e2) { msg.className = 'formmsg err'; msg.textContent = (e2 && e2.message) || 'Could not send the email again — please try again in a few minutes.'; }
          rb.disabled = false;
        };
      }
      return;
    }
    var displaced = displaceOtherRole('seeker');
    try { await pushLocalIfAhead(); await refreshSeekerData(); } catch (e) { msg.textContent = 'Signed in, but your data could not be loaded. Please try again.'; return; }
    msg.className = 'formmsg ok';
    msg.textContent = isVerified() ? 'Welcome back — you\'re logged in.' : 'Welcome — you\'re logged in. Next: Step 3 — verify your identity.';
    afterLogin();
    if (displaced) showSessionNotice(displacedNotice(displaced, 'seeker'));
  },
  profileForm: async function () {
    if (!canAccessWorkspace()) {
      alert(isLoggedIn() ? 'Verify your identity first — your profile only opens once you are logged in and verified.' : 'Log in to continue — your profile only opens after you register, log in, and verify your identity.');
      return;
    }
    state.profile = {
      name: $('fName').value.trim(), email: $('fEmail').value.trim(), location: $('fLocation').value.trim(),
      field: $('fField').value, skills: $('fSkills').value.trim(), experience: $('fExp').value.trim(),
      phone: $('fPhone') ? $('fPhone').value.trim() : '',
      roles: $('fRoles').value.trim(), pathways: selectedPathways(), internPayPref: selectedInternPayPref(),
      workModes: selectedWorkModes()
    };
    save();
    $('profileSaved').classList.remove('hidden');
    renderProgress();
    try {
      await api.seeker.profile(MWCore.profileDemoToApi(state.profile, state.cv, state.documents));
      mwSyncNote(false);
      if (state.profile.name && state.cv && introFullyDone()) { await refreshMatches(); runMatching(); }
      else if (MWCore.getToken('seeker')) { await refreshMatches(); }
    } catch (e) { $('profileSaved').classList.add('hidden'); mwSyncNote(true); }
    window.scrollTo({ top: 0, behavior: 'smooth' });
  },
  adminSetupForm: async function () {
    var pw = $('adminSetupPw').value, pw2 = $('adminSetupPw2').value;
    var msg = $('adminSetupMsg'); msg.className = 'formmsg err';
    if (pw.length < 8) { msg.textContent = 'Please choose an admin password of at least 8 characters.'; return; }
    if (pw !== pw2) { msg.textContent = 'Your passwords don\'t match — please type the same password twice.'; return; }
    try {
      await api.admin.setup(pw);
      ADMIN_CONFIGURED = true;
      await api.admin.login({ password: pw });
    } catch (e) {
      if (e.status === 403) { ADMIN_CONFIGURED = true; msg.textContent = 'Admin access is already set up on the server — use the login form below.'; renderAdmin(); return; }
      msg.textContent = e.message; return;
    }
    var displaced = displaceOtherRole('owner');
    setAdminRole('owner'); msg.textContent = '';
    await hydrateAdminData(); await maybeAutoSeedServer();
    renderAdmin();
    if (displaced) showSessionNotice(displacedNotice(displaced, 'owner'));
  },
  adminLoginForm: async function () {
    var msg = $('adminLoginMsg'); msg.className = 'formmsg err';
    var staffEmail = (($('adminLoginEmail') || {}).value || '').trim();
    var pw = $('adminLoginPw').value;
    var r;
    try {
      r = await api.admin.login(staffEmail ? { email: staffEmail, password: pw } : { password: pw });
    } catch (e) { msg.textContent = e.message; return; }
    var displaced = displaceOtherRole(r.role);
    if (r.role !== 'owner') {
      setAdminRole(r.role, r.staff.email);
      msg.className = 'formmsg ok';
      msg.textContent = 'Welcome, ' + r.staff.name + ' — your ' + adminRoleLabel(r.role) + ' workspace is open below.';
    } else {
      setAdminRole('owner');
      msg.className = 'formmsg ok';
      msg.textContent = 'Welcome back — admin panel open below.';
    }
    /* Forced first-login password change: a flagged employee sees ONLY
     * the set-password card (renderAdmin), and the server refuses every
     * other admin call until they set their own password — so there is
     * nothing to hydrate yet. */
    setAdminMustChangePw(r.role !== 'owner' && !!r.mustChangePassword);
    if (adminMustChangePw) { renderAdmin(); if (displaced) showSessionNotice(displacedNotice(displaced, r.role)); return; }
    await hydrateAdminData(); await maybeAutoSeedServer();
    renderAdmin();
    if (displaced) showSessionNotice(displacedNotice(displaced, r.role));
  },
  adminSetPwForm: async function () {
    var np = $('adminSetPwNew').value, np2 = $('adminSetPwNew2').value;
    var m = $('adminSetPwMsg'); m.className = 'formmsg err';
    if (np.length < 8) { m.textContent = 'The new password must be at least 8 characters.'; return; }
    if (np !== np2) { m.textContent = 'The new passwords don\'t match.'; return; }
    try {
      await api.admin.staffPassword(np);
    } catch (e) { m.textContent = e.message; return; }
    /* The flag has cleared server-side; the workspace opens now. */
    setAdminMustChangePw(false);
    $('adminSetPwForm').reset();
    await hydrateAdminData();
    renderAdmin();
  },
  adminJobForm: async function () {
    var payKind = $('ajPayKind').value; var pay = null;
    if (payKind) pay = { kind: payKind, label: payKind === 'paid' ? 'Paid internship' : 'Unpaid internship', detail: $('ajPayDetail').value.trim() || (payKind === 'paid' ? 'Stipend (amount set by employer)' : 'Training & experience — no salary') };
    var demoJob = {
      title: $('ajTitle').value.trim(), company: $('ajCompany').value.trim(), location: $('ajLocation').value.trim(),
      work_mode: $('ajWorkMode').value, field: $('ajField').value,
      skills: MWCore.splitListStr($('ajSkills').value), roles: MWCore.splitListStr($('ajRoles').value),
      keywords: MWCore.splitListStr($('ajKeywords').value), status: $('ajStatus').value
    };
    var pw = $('ajPathway').value; if (pw) demoJob.pathway = pw;
    if (pay) demoJob.pay = pay;
    // Same employer choices as the employer form (admin-prefixed ids):
    // documents to ask candidates for + whether a job interview is held.
    // jobDemoToApi already maps these onto requiredDocs / interviewRequired.
    var ajDocs = [];
    if ($('ajDocEducation') && $('ajDocEducation').checked) ajDocs.push('education');
    if ($('ajDocLicence') && $('ajDocLicence').checked) ajDocs.push('licence');
    if ($('ajDocCertificate') && $('ajDocCertificate').checked) ajDocs.push('certificate');
    if ($('ajDocTranscript') && $('ajDocTranscript').checked) ajDocs.push('transcript');
    demoJob.required_docs = ajDocs;
    demoJob.required_docs_note = $('ajDocsNote') ? $('ajDocsNote').value.trim() : '';
    demoJob.description = $('ajDescription') ? $('ajDescription').value.trim() : '';
    demoJob.duties = $('ajDuties') ? $('ajDuties').value.trim() : '';
    demoJob.interview_required = !$('ajInterview') || $('ajInterview').value !== 'no';
    var body = MWCore.jobDemoToApi(demoJob);
    var editId = $('ajEditId').value;
    try {
      if (editId) await api.admin.jobPatch(editId, body); else await api.admin.jobCreate(body);
    } catch (e) { setMsg('adminJobMsg', false, e.message); return; }
    var r = await api.admin.jobs(); cache.jobsRaw = r.jobs; EFFECTIVE_JOBS = cache.jobsRaw.map(jobApiToDemoAdmin);
    resetAdminJobForm(); renderAdminJobs(); refreshSeekerMatches();
    showAdminJobsList();
    setMsg('adminJobListMsg', true, 'Saved — matching now uses the updated backend job list.');
  },
  adminInviteForm: async function () {
    var employerName = $('aiEmpName').value.trim(), contactEmail = $('aiEmpEmail').value.trim();
    var contactPhone = $('aiEmpPhone') ? $('aiEmpPhone').value.trim() : '';
    try {
      var r = await api.admin.inviteCreate({ employerName: employerName, contactEmail: contactEmail, contactPhone: contactPhone });
      rememberInviteToken(r.invite.id, r.token);
      await hydrateInvites();
      $('adminInviteForm').reset();
      renderAdminInvites();
      setMsg('adminInviteMsg', true, 'Invite created for ' + employerName + ' — copy the one link from the invite below and send it to the employer. It carries their whole journey: details, status, released candidates, interview, and decision.');
    } catch (e) { setMsg('adminInviteMsg', false, e.message); }
  },
  adminStaffForm: async function () {
    var name = $('asName').value.trim(), email = $('asEmail').value.trim(), pw = $('asPw').value;
    var role = ($('asRole') || {}).value || 'staff';
    var msg = $('adminStaffMsg'); msg.className = 'formmsg err';
    if (pw.length < 8) { msg.textContent = 'The temporary password must be at least 8 characters.'; return; }
    try {
      await api.admin.staffCreate({ name: name, email: email, password: pw, role: role });
    } catch (e) { msg.textContent = e.message; return; }
    await hydrateStaff();
    $('adminStaffForm').reset();
    msg.className = 'formmsg ok';
    msg.textContent = adminRoleLabel(role) + ' account created for ' + name + '. They sign in on this admin login screen with their email and the temporary password, and set their own password when they first sign in.';
    renderAdminTeam();
  },
  adminPayForm: async function () {
    var idx = $('apEditIdx').value;
    var body = {
      date: $('apDate').value || new Date().toISOString().slice(0, 10),
      employer: $('apEmployer').value.trim(), jobLabel: $('apJob').value.trim(), candidateLabel: $('apCandidate').value.trim(),
      type: $('apType').value, amountKes: Number($('apAmount').value || 0), method: $('apMethod').value,
      status: $('apStatus').value, reference: $('apRef').value.trim(), notes: $('apNotes').value.trim()
    };
    try {
      if (idx !== '' && window.loadPayments()[+idx]) await api.admin.paymentPatch(window.loadPayments()[+idx]._serverId, body);
      else await api.admin.paymentCreate(body);
    } catch (e) { setMsg('adminPayMsg', false, e.message); return; }
    await hydratePayments();
    resetPayForm(); renderAdminPayments();
    setMsg('adminPayMsg', true, 'Payment record saved.');
  },
  setPwForm: async function () {
    var m = $('setPwMsg'); m.className = 'formmsg err';
    if (!state.account) { m.textContent = 'No account found.'; return; }
    var np = $('setPwNew').value;
    if (np.length < 8) { m.textContent = 'The new password must be at least 8 characters.'; return; }
    if (np !== $('setPwNew2').value) { m.textContent = 'The new passwords don\'t match.'; return; }
    try {
      await api.seeker.changePassword({ currentPassword: $('setPwCurrent').value, newPassword: np });
    } catch (e) { m.textContent = e.status === 401 ? 'Your current password isn\'t right.' : e.message; return; }
    $('setPwForm').reset();
    m.className = 'formmsg ok'; m.textContent = 'Password changed — use it next time you log in.';
  }
};

function installIntercepts() {
  document.addEventListener('submit', function (e) {
    if (!SERVER) return;
    var id = e.target && e.target.id;
    if (id && SUBMITS[id]) { e.preventDefault(); e.stopPropagation(); SUBMITS[id](); }
  }, true);
  document.addEventListener('click', function (e) {
    if (!SERVER) return;
    var t = e.target;
    if (t && (t.id === 'adminLogout' || t.id === 'adminSetPwLogout' || t.id === 'navAdminLogout')) {
      e.preventDefault(); e.stopPropagation();
      if (MWCore.getToken('admin')) { api.admin.logout().catch(function () {}); MWCore.setToken('admin', null); }
      setAdminRole(null); clearActiveLogin(); cache.invites = []; cache.seekers = []; cache.applications = [];
      renderAdmin();
      /* Sign-out returns the person to the public site as a visitor. */
      showScreen('landing');
      try { window.scrollTo({ top: 0, behavior: 'smooth' }); } catch (err) {}
      return;
    }
    if (t && t.id === 'adminResetJobs') {
      e.preventDefault(); e.stopPropagation();
      setMsg('adminJobListMsg', false, 'On the server edition the backend job list is the one above — add, edit, close or delete jobs individually; there is no built-in default list to reset to.');
      return;
    }
    if (t && t.id === 'menuLogout') {
      e.preventDefault(); e.stopPropagation();
      window.doLogout();
      return;
    }
    var el = t && t.closest ? t.closest('[data-inv-fee],[data-inv-release],[data-inv-handover],[data-inv-unblock],[data-inv-revoke],[data-inv-pause],[data-inv-approve],[data-inv-filled],[data-inv-reopen],[data-inv-edit-approve],[data-inv-edit-reject],[data-paydel],[data-staff-toggle],[data-staff-reset]') : null;
    if (el) { e.preventDefault(); e.stopPropagation(); handleAdminAction(el); }
  }, true);
  /* Post-action syncs for controls whose demo handlers already did the
   * right local thing (bubble phase: they run after the demo handler). */
  document.addEventListener('change', function (e) {
    if (!SERVER) return;
    if (e.target && e.target.hasAttribute && e.target.hasAttribute('data-staff-role')) {
      var sel = e.target;
      var s3 = cache.staff[+sel.getAttribute('data-staff-role')]; if (!s3) return;
      var newRole = sel.value;
      var lbl = function (r) { return (typeof adminRoleLabel === 'function') ? adminRoleLabel(r) : r; };
      if (newRole === (s3.role || 'staff')) return;
      if (!confirm('Change ' + s3.name + "'s role from " + lbl(s3.role || 'staff') + ' to ' + lbl(newRole) + '?')) { renderAdminTeam(); return; }
      (async function () {
        try {
          await api.admin.staffPatch(s3.id, { role: newRole });
          await hydrateStaff(); renderAdminTeam();
        } catch (err) { alert(err.message); renderAdminTeam(); }
      })();
      return;
    }
    if (e.target && e.target.id === 'cvFile' && MWCore.getToken('seeker')) {
      setTimeout(function () {
        if (state.cv) {
          api.seeker.profile(MWCore.profileDemoToApi(state.profile || {}, state.cv, state.documents)).catch(function () {});
        }
      }, 350);
    }
  });
  document.addEventListener('click', function (e) {
    if (!SERVER) return;
    if (e.target && e.target.id === 'setSave' && MWCore.getToken('seeker') && state.account) {
      var nm = state.account.name;
      api.seeker.rename(nm).catch(function () {});
      if (state.profile) api.seeker.profile(MWCore.profileDemoToApi(state.profile, state.cv, state.documents)).catch(function () {});
    }
  });
}

/* Delegated admin actions on rendered cards (fee / release / handover /
 * unblock / revoke / approve / edit decisions / payment delete / staff). */
async function handleAdminAction(el) {
  var pair = function (attr) {
    var v = el.getAttribute(attr); if (!v) return null;
    var parts = v.split('|');
    return { token: parts[0], key: parts[1] };
  };
  var invByToken = function (token) { return cache.invites.find(function (i) { return i.token === token; }); };
  try {
    if (el.hasAttribute('data-inv-revoke')) {
      var inv = invByToken(el.getAttribute('data-inv-revoke')); if (!inv) return;
      await api.admin.inviteRevoke(inv._serverId, inv.status === 'active');
      await hydrateInvites(); renderAdminInvites();
      setMsg('adminInviteMsg', true, 'Invite link ' + (inv.status === 'active' ? 'revoked / frozen' : 'restored') + ' for ' + inv.employerName + '.');
    } else if (el.hasAttribute('data-inv-pause')) {
      var invP = invByToken(el.getAttribute('data-inv-pause')); if (!invP) return;
      await api.admin.invitePause(invP._serverId, !invP.paused);
      await hydrateInvites(); renderAdminInvites();
      setMsg('adminInviteMsg', true, 'Employer ' + (invP.paused ? 'resumed' : 'paused') + ' — ' + invP.employerName + (invP.paused ? ' can use their link again and their job is matching again.' : ' cannot use their link, and their job is out of matching, until resumed.'));
    } else if (el.hasAttribute('data-inv-approve')) {
      var inv2 = invByToken(el.getAttribute('data-inv-approve')); if (!inv2) return;
      await api.admin.inviteApprove(inv2._serverId);
      await hydrateInvites(); renderAdminInvites();
      setMsg('adminInviteMsg', true, 'Approved — matching is now running for ' + inv2.employerName + '.');
    } else if (el.hasAttribute('data-inv-filled')) {
      var invF = invByToken(el.getAttribute('data-inv-filled')); if (!invF) return;
      await api.admin.inviteMarkFilled(invF._serverId);
      await hydrateInvites(); renderAdminInvites();
      setMsg('adminInviteMsg', true, 'Position marked as filled for ' + invF.employerName + ' — matching has stopped for their job.');
    } else if (el.hasAttribute('data-inv-reopen')) {
      var invR = invByToken(el.getAttribute('data-inv-reopen')); if (!invR) return;
      await api.admin.inviteReopen(invR._serverId);
      await hydrateInvites(); renderAdminInvites();
      setMsg('adminInviteMsg', true, 'Position reopened for ' + invR.employerName + ' — matching is running again.');
    } else if (el.hasAttribute('data-inv-edit-approve')) {
      var inv3 = invByToken(el.getAttribute('data-inv-edit-approve')); if (!inv3) return;
      await api.admin.inviteApproveEdit(inv3._serverId);
      var jr = await api.admin.jobs(); cache.jobsRaw = jr.jobs; EFFECTIVE_JOBS = cache.jobsRaw.map(jobApiToDemoAdmin);
      await hydrateInvites(); renderAdminInvites(); refreshSeekerMatches();
      setMsg('adminInviteMsg', true, 'Edit approved — the updated details for ' + inv3.employerName + ' are now live and matching has re-run on them.');
    } else if (el.hasAttribute('data-inv-edit-reject')) {
      var inv4 = invByToken(el.getAttribute('data-inv-edit-reject')); if (!inv4) return;
      await api.admin.inviteRejectEdit(inv4._serverId);
      await hydrateInvites(); renderAdminInvites();
      setMsg('adminInviteMsg', true, 'Edit rejected for ' + inv4.employerName + ' — their previous approved details remain in use.');
    } else if (el.hasAttribute('data-inv-fee')) {
      var p1 = pair('data-inv-fee'); var inv5 = invByToken(p1.token); if (!inv5) return;
      await api.admin.inviteConfirmFee(inv5._serverId, seekerIdByEmail(p1.key));
      await Promise.all([hydrateInvites(), hydratePayments()]);
      renderAdminInvites(); renderAdminPayments();
    } else if (el.hasAttribute('data-inv-release')) {
      var p2 = pair('data-inv-release'); var inv6 = invByToken(p2.token); if (!inv6) return;
      var rel = inv6.releases[p2.key];
      if (!rel || !rel.feePaid) { alert('Mark the interview fee PAID for this candidate first — candidates are only released after the interview fee is paid.'); return; }
      await api.admin.inviteRelease(inv6._serverId, seekerIdByEmail(p2.key));
      await hydrateInvites(); renderAdminInvites();
    } else if (el.hasAttribute('data-inv-handover')) {
      var p3 = pair('data-inv-handover'); var inv7 = invByToken(p3.token); if (!inv7) return;
      await api.admin.inviteHandover(inv7._serverId, seekerIdByEmail(p3.key));
      await hydrateInvites(); renderAdminInvites();
    } else if (el.hasAttribute('data-inv-unblock')) {
      var p4 = pair('data-inv-unblock'); var inv8 = invByToken(p4.token); if (!inv8) return;
      await api.admin.inviteUnblock(inv8._serverId);
      await hydrateInvites(); renderAdminInvites();
    } else if (el.hasAttribute('data-paydel')) {
      var idx = +el.getAttribute('data-paydel');
      var rec = window.loadPayments()[idx]; if (!rec) return;
      if (!confirm('Delete this payment record?')) return;
      await api.admin.paymentDelete(rec._serverId);
      await hydratePayments(); renderAdminPayments();
    } else if (el.hasAttribute('data-staff-toggle')) {
      var s1 = cache.staff[+el.getAttribute('data-staff-toggle')]; if (!s1) return;
      await api.admin.staffPatch(s1.id, { active: !s1.active });
      await hydrateStaff(); renderAdminTeam();
    } else if (el.hasAttribute('data-staff-reset')) {
      var s2 = cache.staff[+el.getAttribute('data-staff-reset')]; if (!s2) return;
      var np = prompt('New temporary password for ' + s2.name + ' (at least 8 characters):');
      if (!np) return;
      if (np.length < 8) { alert('That password is too short.'); return; }
      await api.admin.staffPatch(s2.id, { password: np });
      alert('Password reset for ' + s2.name + '. Give them the new temporary password — they will set their own password when they next sign in.');
      await hydrateStaff(); renderAdminTeam();
    }
  } catch (e) {
    alert(e.message);
  }
}

/* ================= Activation ================= */

function installButtonReassignments() {
  var rb = $('resetBtn');
  if (rb) rb.onclick = function () {
    if (confirm('Remove all your MatchWork data from this browser — including your account, profile, interviews and applications?')) {
      if (MWCore.getToken('seeker')) { api.seeker.logout().catch(function () {}); MWCore.setToken('seeker', null); }
      try { localStorage.removeItem(LS_KEY); } catch (e) {}
      location.reload();
    }
  };
  var rm = $('runMatch');
  if (rm) rm.onclick = async function () {
    if (MWCore.getToken('seeker')) { try { await refreshSeekerData(); } catch (e) {} }
    runMatching();
  };
  var lo1 = $('logoutBtn'), lo2 = $('logoutBtn2');
  if (lo1) lo1.onclick = function () { window.doLogout(); };
  if (lo2) lo2.onclick = function () { window.doLogout(); };
  var qg = $('qrGenBtn');
  if (qg) qg.onclick = function () { __vlink = null; state._vtoken = null; save(); window.createVerifyLink(); renderVerify(); };
  var sl = $('sampleLoadBtn');
  if (sl) sl.onclick = function () { window.loadSampleData(); renderAdmin(); renderDemoNotes(); renderVerify(); applyAuthUI(); renderProgress(); };
  var sr = $('sampleRemoveBtn');
  if (sr) sr.onclick = function () { if (!confirm('Remove all sample data? Anything you created yourself stays.')) return; window.removeSampleData(); renderAdmin(); renderDemoNotes(); renderVerify(); applyAuthUI(); renderProgress(); fillProfile(); renderApplications(); };
  var origShowScreen = window.showScreen;
  window.showScreen = function (name) {
    var r = origShowScreen.apply(null, arguments);
    if (name === 'verify' && MWCore.getToken('seeker') && state.account && !isVerified()) window.createVerifyLink();
    return r;
  };
}

/* Public Employers section (server mode): the access-request form and
 * the Founding Employers offer line. The form posts to
 * /api/employer-access/request and shows the server's uniform reply —
 * the same message whether the email was new, known, or unusable. The
 * offer line only appears while founding slots remain. */
function installEmployerAccess() {
  var form = $('employerAccessForm');
  if (form) {
    form.addEventListener('submit', async function (e) {
      e.preventDefault();
      var msg = $('eaMsg');
      try {
        var r = await api.employerAccess.request({
          company: $('eaCompany') ? $('eaCompany').value.trim() : '',
          contactPerson: $('eaContact') ? $('eaContact').value.trim() : '',
          phone: $('eaPhone') ? $('eaPhone').value.trim() : '',
          email: $('eaEmail') ? $('eaEmail').value.trim() : ''
        });
        if (msg) { msg.className = 'formmsg ok'; msg.textContent = (r && r.message) || 'Check your email for your MatchWork employer link.'; }
        form.reset();
      } catch (err) {
        if (msg) { msg.className = 'formmsg err'; msg.textContent = err.message || 'Something went wrong — please try again.'; }
      }
    });
  }
  api.employerAccess.status().then(function (s) {
    if (!s || !s.foundingOpen) return;
    var offer = $('foundingOffer');
    if (offer) offer.classList.remove('hidden');
    var spots = $('foundingSpots');
    if (spots) spots.textContent = s.spotsLeft === 1 ? '1 founding place remaining.' : s.spotsLeft + ' founding places remaining.';
  }).catch(function () { /* offer line simply stays hidden */ });
}

async function activate() {
  var health;
  try { health = await api.health(); } catch (e) { return; }
  if (!health || !health.ok) return;
  SERVER = true;
  window.__mwServerMode = true;

  /* Real file uploads (defined only in live server mode; the standalone
   * page has no such function, so its `typeof` guard makes uploads a
   * no-op and behaviour is unchanged). Called by index.html right after
   * the seeker picks a CV or adds a document: reads the File as base64,
   * POSTs it to the server, stores the returned storage id on the record
   * (state.cv / the document object) and runs the existing profile sync
   * so the id persists server-side (profile.cvStorageId /
   * documents[].storageId). */
  window.mwUploadFile = function (kind, file, record) {
    if (!file || !record) return;
    var reader = new FileReader();
    reader.onload = async function () {
      try {
        var result = String(reader.result || '');
        var b64 = result.indexOf(',') >= 0 ? result.slice(result.indexOf(',') + 1) : result;
        var r = await api.seeker.upload({ kind: kind, fileName: file.name, contentBase64: b64 });
        record.storageId = r.id;
        save();
        if (typeof syncProfileDocs === 'function') await syncProfileDocs();
        if (typeof fillProfile === 'function') fillProfile();
        if (typeof renderDocuments === 'function') renderDocuments();
      } catch (e) { /* Upload failed (e.g. file too large): the file name stays on the record, as before. */ }
    };
    reader.readAsDataURL(file);
  };

  /* Admin-assisted password reset (server mode): the admin UI in
   * index.html calls this with the seeker's email + the new password it
   * collected via prompt(). Resolves the email to the server id, calls
   * the endpoint, then re-renders the Seekers tab with a confirmation. */
  window.mwAdminResetPassword = async function (email, newPassword) {
    var id = seekerIdByEmail(email);
    if (!id) { alert('That seeker was not found on the server.'); return; }
    try {
      await api.admin.seekerResetPassword(id, newPassword);
    } catch (e) { alert('Password reset failed: ' + e.message); return; }
    await hydrateSeekersAdmin();
    if (typeof renderAdminSeekers === 'function') renderAdminSeekers();
    alert('Password reset for ' + email + '. They can now log in with the new password.');
  };
  /* Pause / resume a seeker (server mode): the Seekers tab button in
   * index.html calls this with the seeker's email. Pausing ends the
   * seeker's sessions and takes them out of matching server-side;
   * resuming restores both. Admin level and above only (the server
   * enforces it — a staff account gets the refusal as an alert). */
  window.mwToggleSeekerPause = async function (email) {
    var s = cache.seekers.find(function (x) { return norm(x.email) === norm(email); });
    if (!s) { alert('That seeker was not found on the server.'); return; }
    try {
      await api.admin.seekerPause(s.id, !s.paused);
    } catch (e) { alert('That could not be done: ' + e.message); return; }
    await hydrateSeekersAdmin();
    if (typeof renderAdminSeekers === 'function') renderAdminSeekers();
    alert('Account ' + (s.paused ? 'resumed' : 'paused') + ' for ' + email + '.');
  };
  /* Self-service password reset (server mode): the reset views in
   * index.html call these bridges (same typeof-guard pattern as
   * mwUploadFile — in standalone mode they are undefined and the views
   * show the "available on the live site" note instead). */
  window.mwForgotPassword = function (email) { return api.auth.forgotPassword(email); };
  window.mwResetPassword = function (token, password) { return api.auth.resetPassword(token, password); };
  window.mwVerifyEmail = function (token) { return api.auth.verifyEmail(token); };
  /* Zoho Mail API connect (server mode): the admin panel's "Email (Zoho
   * Mail API)" section calls this with the one-time code the owner
   * pasted; the server exchanges it for the refresh token server-side —
   * the token itself never reaches this page. Undefined in standalone
   * mode (same typeof-guard pattern as the bridges above), where the
   * section shows the live-site note instead. */
  window.mwZohoExchange = function (code, clientId, clientSecret) { return api.admin.zohoExchange(code, clientId, clientSecret); };
  window.mwMpesaGet = function () { return api.admin.mpesaGet(); };
  window.mwMpesaSave = function (b) { return api.admin.mpesaSave(b); };

  ADMIN_CONFIGURED = !!health.adminConfigured;

  // Cookie-only session restore: optimistically mark both roles as
  // possibly signed in via the HttpOnly cookie; the /me probes below clear
  // whichever role has no live server session.
  MWCore.setToken('seeker', 'cookie');
  MWCore.setToken('admin', 'cookie');

  installSeekerOverrides();
  installAdminOverrides();
  installEmployerOverrides();
  installEmployerAccess();
  installVerifyOverrides();
  installIntercepts();
  installButtonReassignments();

  /* If both roles somehow hold tokens, keep only the most recent login
   * (the demo's boot rule, applied to server sessions). */
  var rec = readActiveLogin();
  if (MWCore.getToken('seeker') && MWCore.getToken('admin') && rec) {
    if (rec.role === 'seeker') { MWCore.setToken('admin', null); }
    else { MWCore.setToken('seeker', null); }
  }

  var hash = location.hash || '';
  var verifyMatch = hash.match(/verify=([A-Za-z0-9_-]+)/);
  if (verifyMatch) {
    var vToken = verifyMatch[1];
    /* #verify= carries TWO kinds of link: phone identity-verification
     * links and the email-verification link sent at registration. They
     * are told apart on the server: GET /api/verify/:token validates a
     * phone link WITHOUT consuming it, and answers 410 for a phone link
     * that exists but is used/expired — any non-404 answer means the
     * token belongs to the phone flow. Only a 404 ("not a phone link")
     * hands the token to POST /api/auth/verify-email, which consumes it;
     * index.html's showEmailVerified then renders the result. */
    var isPhoneLink = true;
    try { await api.verify.get(vToken); }
    catch (e) { if (!e || e.status !== 410) isPhoneLink = false; }
    if (isPhoneLink) { window.showPhoneVerify(vToken); return; }
    var emailOk = true;
    try { await api.auth.verifyEmail(vToken); } catch (e) { emailOk = false; }
    if (typeof window.showEmailVerified === 'function') window.showEmailVerified(emailOk);
    return;
  }
  if (employerTokenFromHash()) { window.renderEmployerView(); return; }

  if (MWCore.getToken('admin')) {
    try {
      var meA = await api.admin.me();
      var role = meA.admin.role;
      setAdminRole(role, role !== 'owner' && meA.admin.staff ? meA.admin.staff.email : null);
      /* A restored session that still owes the forced password change
       * lands on the set-password card only — no hydration (the server
       * would refuse every workspace call anyway). */
      setAdminMustChangePw(role !== 'owner' && !!meA.admin.mustChangePassword);
      if (!adminMustChangePw) await hydrateAdminData();
      renderAdmin();
    } catch (e) {
      MWCore.setToken('admin', null); setAdminRole(null); renderAdmin();
    }
  } else {
    renderAdmin();
  }

  if (MWCore.getToken('seeker')) {
    try {
      await pushLocalIfAhead();
      await refreshSeekerData();
      applyAuthUI(); fillProfile(); renderVerify(); renderIntro(); renderVideo();
      renderApplications(); renderProgress(); updateMatchNotification();
      // A visitor who arrived from a password-reset email link stays on
      // the set-new-password view even if they still hold a session.
      if (!window.__mwResetActive) routeAfterAuth();
    } catch (e) {
      MWCore.setToken('seeker', null);       state.session = null; save(); applyAuthUI(); renderProgress();
    }
  }
  renderDemoNotes(); renderSampleStatus();

  /* Desktop verification screen: notice when the phone flow completes. */
  setInterval(async function () {
    if (!MWCore.getToken('seeker') || !state.account || isVerified()) return;
    if (currentView !== 'verify') return;
    try {
      var r = await api.seeker.me();
      if (r.seeker.steps.verified) {
        state.verify = { status: 'verified', idType: MWCore.DOC_LABEL[r.seeker.verification.docType] || 'National ID' };
        state.account.verified = true;
        save(); renderVerify(); renderProgress(); applyAuthUI();
      }
    } catch (e) { /* ignore polling errors */ }
  }, 20000);
}

if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', function () { activate(); });
else activate();

})();
