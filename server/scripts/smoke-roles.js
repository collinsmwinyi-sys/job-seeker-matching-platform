'use strict';
/**
 * Employee-roles smoke test: boots the server on a test port with a
 * throwaway data file and proves the cumulative role gates
 * (staff < admin < manager < owner) over HTTP:
 *
 *   - the owner appoints staff / admin / manager accounts;
 *   - staff CAN the day-to-day work (seekers, documents, verification
 *     records, invite create + approve, jobs, support actions) and
 *     canNOT decide outcomes/verifications, touch payments, the team
 *     or settings;
 *   - admin CAN decide verifications and outcomes, canNOT payments,
 *     team or settings;
 *   - manager CAN the payments ledger and managing staff/admin
 *     accounts, canNOT create or touch a Manager account, change
 *     roles, or open owner-only settings;
 *   - the owner CAN everything, including role changes;
 *   - a legacy staff record with NO role field loads and logs in as
 *     plain staff;
 *   - the forced first-login password change: a created (or reset)
 *     employee is flagged — their session can only set their password,
 *     sign out, or read /me — and once they set it, the flag clears
 *     and the workspace opens; an unflagged employee cannot self-change
 *     again (the owner/manager reset is the route, and it re-flags).
 *
 * Run:  node scripts/smoke-roles.js
 */
const { spawn } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

const PORT = 4188;
const BASE = `http://127.0.0.1:${PORT}`;
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mw-roles-'));
const DATA_FILE = path.join(tmpDir, 'db.json');
const ADMIN_PASSWORD = 'roles-owner-pass';

const { hashPassword } = require('../src/security');

/* A legacy staff record, written to disk BEFORE boot exactly as an old
 * database would hold it: no `role` field at all. */
fs.writeFileSync(DATA_FILE, JSON.stringify({
  staff: [{
    id: 'staff_legacy_1', name: 'Legacy Larry', email: 'legacy@example.com',
    passwordHash: hashPassword('legacy-pass-1'), active: true, jobsEntered: 0,
    createdAt: new Date().toISOString()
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

async function login(email, password) {
  const r = await call('POST', '/api/admin/login', email ? { email, password } : { password });
  return r;
}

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

    /* ---------- Legacy record: no role field → plain staff ---------- */
    let r = await login('legacy@example.com', 'legacy-pass-1');
    check('legacy staff record (no role field) logs in as role staff, never flagged', r.status === 200 && r.json.role === 'staff' && !r.json.mustChangePassword, JSON.stringify(r.json));
    const legacyToken = r.cookie;
    r = await call('POST', '/api/admin/staff/password', { password: 'legacy-own-pass-1' }, legacyToken);
    check('legacy staff (never flagged) canNOT self-change a password (403)', r.status === 403, `status ${r.status}`);
    r = await call('GET', '/api/admin/seekers', null, legacyToken);
    check('legacy staff can read the seekers list', r.status === 200, `status ${r.status}`);
    r = await call('GET', '/api/admin/payments', null, legacyToken);
    check('legacy staff canNOT read payments (403)', r.status === 403, `status ${r.status}`);
    const onDisk = JSON.parse(fs.readFileSync(DATA_FILE, 'utf8'));
    check('the legacy record was normalised to role staff on load', (onDisk.staff.find(s => s.id === 'staff_legacy_1') || {}).role === 'staff');

    /* ---------- Owner: appoint the team ---------- */
    r = await login(null, ADMIN_PASSWORD);
    check('owner login works', r.status === 200 && r.json.role === 'owner');
    const owner = r.cookie;

    r = await call('POST', '/api/admin/seed', {}, owner);
    check('owner seeds the sample world', r.status === 200, JSON.stringify(r.json));

    const mk = async (name, email, role) => call('POST', '/api/admin/staff', { name, email, password: 'temp-pass-123', role }, owner);
    r = await mk('Sally Staff', 'sally@example.com', 'staff');
    check('owner creates a Staff account (role echoed)', r.status === 201 && r.json.staff.role === 'staff', JSON.stringify(r.json));
    check('a created employee is flagged to set their own password', r.json.staff.mustChangePassword === true, JSON.stringify(r.json.staff));
    const staffId = r.json.staff.id;
    r = await mk('Adam Admin', 'adam@example.com', 'admin');
    check('owner creates an Admin account', r.status === 201 && r.json.staff.role === 'admin', JSON.stringify(r.json));
    r = await mk('Mary Manager', 'mary@example.com', 'manager');
    check('owner appoints a Manager account', r.status === 201 && r.json.staff.role === 'manager', JSON.stringify(r.json));
    const mgrId = r.json.staff.id;
    r = await mk('Second Manager', 'mgr2@example.com', 'manager');
    check('owner appoints a second Manager', r.status === 201 && r.json.staff.role === 'manager', JSON.stringify(r.json));
    const mgr2Id = r.json.staff.id;
    r = await mk('Bad Role', 'badrole@example.com', 'superuser');
    check('an unknown role is rejected (400)', r.status === 400, `status ${r.status}`);
    r = await call('POST', '/api/admin/staff', { name: 'No Role', email: 'norole@example.com', phone: '0712345678', password: 'temp-pass-123' }, owner);
    check('creating without a role defaults to staff', r.status === 201 && r.json.staff.role === 'staff', JSON.stringify(r.json));

    /* ---------- Logins carry the role; /me never leaks hashes ---------- */
    const sally = await login('sally@example.com', 'temp-pass-123');
    check('staff login returns role staff', sally.status === 200 && sally.json.role === 'staff' && sally.json.staff.role === 'staff', JSON.stringify(sally.json));
    check('a new employee login reports mustChangePassword', sally.json.mustChangePassword === true, JSON.stringify(sally.json));
    const adam = await login('adam@example.com', 'temp-pass-123');
    check('admin login returns role admin, flagged', adam.status === 200 && adam.json.role === 'admin' && adam.json.mustChangePassword === true, JSON.stringify(adam.json));
    const mary = await login('mary@example.com', 'temp-pass-123');
    check('manager login returns role manager, flagged', mary.status === 200 && mary.json.role === 'manager' && mary.json.mustChangePassword === true, JSON.stringify(mary.json));
    r = await call('GET', '/api/admin/me', null, mary.cookie);
    check('/me reports the manager role, the flag, and NO password hash', r.status === 200 && r.json.admin.role === 'manager' && r.json.admin.mustChangePassword === true && !JSON.stringify(r.json).includes('passwordHash'), JSON.stringify(r.json));

    /* ---------- FORCED first-login password change ----------
     * A flagged session can call ONLY the password-set endpoint (and
     * sign out, and /me): every workspace route refuses until the
     * employee has set their own password. */
    let staffSess = sally.cookie;
    r = await call('GET', '/api/admin/seekers', null, staffSess);
    check('flagged staff session is refused the seekers list (403 + flag)', r.status === 403 && r.json.mustChangePassword === true, `status ${r.status} ${JSON.stringify(r.json)}`);
    r = await call('POST', '/api/admin/jobs', { title: 'Gated Job', employer: 'Gated Co' }, staffSess);
    check('flagged staff session is refused job posting (403)', r.status === 403, `status ${r.status}`);
    r = await call('GET', '/api/admin/payments', null, staffSess);
    check('flagged staff session is refused payments (403)', r.status === 403, `status ${r.status}`);
    r = await call('POST', '/api/admin/staff/password', { password: 'short' }, staffSess);
    check('the forced change enforces the 8-character minimum (400)', r.status === 400, `status ${r.status}`);
    r = await call('POST', '/api/admin/staff/password', { password: 'sally-own-pass-1' }, staffSess);
    check('flagged staff CAN set their own password', r.status === 200 && r.json.admin && r.json.admin.mustChangePassword === false, JSON.stringify(r.json));
    r = await call('GET', '/api/admin/seekers', null, staffSess);
    check('the same session opens the workspace once the password is set', r.status === 200, `status ${r.status}`);
    r = await call('POST', '/api/admin/staff/password', { password: 'sally-second-1' }, staffSess);
    check('once unflagged, self-service change is refused again (403)', r.status === 403, `status ${r.status}`);
    r = await login('sally@example.com', 'temp-pass-123');
    check('the temporary password no longer logs in', r.status === 401, `status ${r.status}`);
    const sallyRelogin = await login('sally@example.com', 'sally-own-pass-1');
    check('staff logs in with the password she set herself, unflagged', sallyRelogin.status === 200 && !sallyRelogin.json.mustChangePassword, JSON.stringify(sallyRelogin.json));
    staffSess = sallyRelogin.cookie;

    /* Adam and Mary complete their forced changes too, so the role
     * matrix below runs on ungated sessions. */
    r = await call('POST', '/api/admin/staff/password', { password: 'adam-own-pass-1' }, adam.cookie);
    check('flagged admin CAN set their own password', r.status === 200, `status ${r.status}`);
    r = await call('POST', '/api/admin/staff/password', { password: 'mary-own-pass-1' }, mary.cookie);
    check('flagged manager CAN set their own password', r.status === 200, `status ${r.status}`);

    /* A flagged employee can still sign out. */
    const mgr2 = await login('mgr2@example.com', 'temp-pass-123');
    check('the second manager login also reports the flag', mgr2.status === 200 && mgr2.json.mustChangePassword === true, JSON.stringify(mgr2.json));
    r = await call('GET', '/api/admin/seekers', null, mgr2.cookie);
    check('a flagged manager session is gated too (403)', r.status === 403, `status ${r.status}`);
    r = await call('POST', '/api/admin/logout', {}, mgr2.cookie);
    check('a flagged employee CAN sign out', r.status === 200, `status ${r.status}`);

    const staff = staffSess, admin = adam.cookie, manager = mary.cookie;

    /* ---------- Shared fixtures ---------- */
    r = await call('GET', '/api/admin/seekers', null, owner);
    const seekers = r.json.seekers || [];
    const verifiedSeeker = seekers.find(s => s.verification && s.verification.status === 'verified');
    const anySeeker = seekers[0];
    check('sample world has seekers incl. a verified one', !!anySeeker && !!verifiedSeeker);

    /* ---------- STAFF can: day-to-day work ---------- */
    r = await call('GET', '/api/admin/seekers', null, staff);
    check('staff CAN read the seekers list (with verification records)', r.status === 200 && (r.json.seekers || []).some(s => !!s.verification), `status ${r.status}`);
    r = await call('POST', '/api/admin/jobs', { title: 'Staff Entered Job', employer: 'Staff Co', location: 'Nairobi', field: 'Retail', category: 'Retail', workMode: 'onsite', skills: ['retail'], roles: ['manager'], keywords: ['retail'] }, staff);
    check('staff CAN post a backend job', r.status === 201 && !!r.json.job.id, JSON.stringify(r.json));
    const staffJobId = r.json.job.id;
    check('the job is stamped with the staff member\u2019s name', r.json.job.enteredBy === 'Sally Staff', JSON.stringify(r.json.job.enteredBy));
    r = await call('PATCH', `/api/admin/jobs/${staffJobId}`, { status: 'closed' }, staff);
    check('staff CAN edit a backend job', r.status === 200 && r.json.job.status === 'closed', `status ${r.status}`);
    /* Founding Employers (2026-12-11): the first 30 invites are founding
       (interview fees waived). Fill the cohort first so the invite below is
       NON-founding and the manager fee-confirmation checks further down
       exercise the normal paid path. */
    for (let i = 0; i < 30; i++) {
      await call('POST', '/api/admin/invites', { employerName: 'Roles Filler ' + i, contactEmail: 'rfiller' + i + '@roles-filler.example' }, staff);
    }
    r = await call('POST', '/api/admin/invites', { employerName: 'Staff Invite Ltd', contactEmail: 'hr@staff-invite.example' }, staff);
    check('staff CAN create an employer invite link', r.status === 201 && !!r.json.token, JSON.stringify(r.json));
    check('the invite past the founding cap is NOT founding', !!r.json.invite && r.json.invite.founding === false, JSON.stringify(r.json.invite && { founding: r.json.invite.founding }));
    const invId = r.json.invite.id, invToken = r.json.token;
    r = await call('POST', `/api/employer/${invToken}/intake`, {
      company: 'Staff Invite Ltd', contactPerson: 'HR', contactEmail: 'hr@staff-invite.example',
      title: 'Retail Store Manager', location: 'Nairobi', field: 'Retail', category: 'Retail',
      workMode: 'onsite', skills: ['retail management'], roles: ['store manager'], keywords: ['retail']
    });
    check('employer intake through the staff-created link works', r.status === 201, JSON.stringify(r.json));
    r = await call('POST', `/api/admin/invites/${invId}/approve`, {}, staff);
    check('staff CAN approve an employer', r.status === 200 && r.json.invite.status === 'approved', JSON.stringify(r.json));
    r = await call('POST', `/api/admin/invites/${invId}/unblock-chat`, {}, staff);
    check('staff CAN unblock a chat (support)', r.status === 200, `status ${r.status}`);
    r = await call('POST', `/api/admin/seekers/${anySeeker.id}/reset-password`, { password: 'support-reset-1' }, staff);
    check('staff CAN reset a seeker password (support fallback)', r.status === 200, `status ${r.status}`);

    /* Documents: a seeker uploads; staff can download it. */
    r = await call('POST', '/api/seeker/register', { name: 'Doc Seeker', email: 'doc.seeker@example.com', phone: '0712345678', password: 'doc-pass-123' });
    check('documents-test seeker registers', r.status === 201, JSON.stringify(r.json));
    r = await call('POST', '/api/seeker/login', { email: 'doc.seeker@example.com', phone: '0712345678', password: 'doc-pass-123' });
    const docSeekerToken = r.cookie;
    const pdfB64 = Buffer.from('%PDF-1.4 roles test certificate').toString('base64');
    r = await call('POST', '/api/seeker/uploads', { kind: 'document', fileName: 'roles-cert.pdf', contentBase64: pdfB64 }, docSeekerToken);
    check('seeker uploads a document', r.status === 201 && !!r.json.id, JSON.stringify(r.json));
    const uploadId = r.json.id;
    const rawFile = await fetch(`${BASE}/api/files/${uploadId}`, { headers: { Cookie: `mw_session=${staff}` } });
    check('staff CAN download a seeker document', rawFile.status === 200 && (await rawFile.text()).includes('roles test certificate'), `status ${rawFile.status}`);

    /* ---------- STAFF canNOT ---------- */
    const staffCant = [
      ['GET', '/api/admin/applications', null, 'read applications'],
      ['POST', `/api/admin/applications/app_sample_amina_j5/stage-outcome`, { outcome: 'Shortlisted' }, 'stage an outcome'],
      ['POST', `/api/admin/seekers/${verifiedSeeker.id}/revoke-verification`, {}, 'revoke a verification'],
      ['POST', `/api/admin/invites/${invId}/revoke`, {}, 'revoke an employer link'],
      ['POST', `/api/admin/invites/${invId}/confirm-fee`, { seekerId: anySeeker.id }, 'confirm an interview fee'],
      ['POST', `/api/admin/invites/${invId}/release`, { seekerId: anySeeker.id }, 'release a candidate'],
      ['GET', '/api/admin/payments', null, 'read the payments ledger'],
      ['POST', '/api/admin/payments', { type: 'Other', amountKes: 100 }, 'record a payment'],
      ['GET', '/api/admin/staff', null, 'read the team list'],
      ['POST', '/api/admin/staff', { name: 'X', email: 'x@example.com', phone: '0712345678', password: 'temp-pass-123' }, 'create a team account'],
      ['PATCH', `/api/admin/staff/${staffId}`, { active: false }, 'patch a team account'],
      ['GET', '/api/admin/blocked-log', null, 'read the blocked log'],
      ['GET', '/api/admin/seed-status', null, 'read sample-data status'],
      ['POST', '/api/admin/seed', {}, 'load sample data'],
      ['POST', '/api/admin/zoho/exchange', { code: 'x' }, 'connect Zoho'],
      ['DELETE', `/api/admin/jobs/${staffJobId}`, null, 'delete a job']
    ];
    for (const [m, u, b, label] of staffCant) {
      r = await call(m, u, b, staff);
      check(`staff canNOT ${label} (403)`, r.status === 403, `status ${r.status}`);
    }

    /* ---------- ADMIN can: decisions ---------- */
    r = await call('GET', '/api/admin/applications', null, admin);
    check('admin CAN read applications', r.status === 200 && (r.json.applications || []).length > 0, `status ${r.status}`);
    const sampleApp = (r.json.applications || []).find(a => a.id === 'app_sample_amina_j5') || r.json.applications[0];
    r = await call('POST', `/api/admin/applications/${sampleApp.id}/stage-outcome`, { outcome: 'Shortlisted' }, admin);
    check('admin CAN stage an outcome', r.status === 200, JSON.stringify(r.json));
    r = await call('POST', `/api/admin/applications/${sampleApp.id}/approve-outcome`, {}, admin);
    check('admin CAN approve an outcome', r.status === 200 && r.json.outcome === 'Shortlisted', JSON.stringify(r.json));
    r = await call('POST', `/api/admin/seekers/${verifiedSeeker.id}/revoke-verification`, {}, admin);
    check('admin CAN revoke a verification', r.status === 200 && r.json.verification.status === 'revoked', JSON.stringify(r.json));
    r = await call('POST', `/api/admin/invites/${invId}/revoke`, {}, admin);
    check('admin CAN revoke an employer link', r.status === 200 && r.json.status === 'revoked', JSON.stringify(r.json));
    r = await call('POST', `/api/admin/invites/${invId}/revoke`, { restore: true }, admin);
    check('admin CAN restore a revoked link', r.status === 200 && r.json.status === 'approved', JSON.stringify(r.json));

    /* ---------- ADMIN canNOT ---------- */
    const adminCant = [
      ['GET', '/api/admin/payments', null, 'read the payments ledger'],
      ['POST', '/api/admin/payments', { type: 'Other', amountKes: 100 }, 'record a payment'],
      ['POST', `/api/admin/invites/${invId}/confirm-fee`, { seekerId: anySeeker.id }, 'confirm an interview fee'],
      ['GET', '/api/admin/staff', null, 'read the team list'],
      ['POST', '/api/admin/staff', { name: 'X', email: 'x2@example.com', phone: '0712345678', password: 'temp-pass-123' }, 'create a team account'],
      ['POST', '/api/admin/seed', {}, 'load sample data'],
      ['POST', '/api/admin/zoho/exchange', { code: 'x' }, 'connect Zoho'],
      ['DELETE', `/api/admin/jobs/${staffJobId}`, null, 'delete a job']
    ];
    for (const [m, u, b, label] of adminCant) {
      r = await call(m, u, b, admin);
      check(`admin canNOT ${label} (403)`, r.status === 403, `status ${r.status}`);
    }

    /* ---------- MANAGER can: payments + team (staff/admin only) ---------- */
    r = await call('GET', '/api/admin/payments', null, manager);
    check('manager CAN read the payments ledger', r.status === 200, `status ${r.status}`);
    r = await call('POST', '/api/admin/payments', { type: 'Other', amountKes: 500, employer: 'Manager Co', status: 'Confirmed' }, manager);
    check('manager CAN record a payment', r.status === 201 && !!r.json.payment.id, JSON.stringify(r.json));
    const payId = r.json.payment.id;
    r = await call('PATCH', `/api/admin/payments/${payId}`, { amountKes: 600 }, manager);
    check('manager CAN edit a payment', r.status === 200 && r.json.payment.amountKes === 600, JSON.stringify(r.json));
    r = await call('DELETE', `/api/admin/payments/${payId}`, null, manager);
    check('manager CAN delete a payment record', r.status === 200, `status ${r.status}`);
    r = await call('POST', `/api/admin/invites/${invId}/confirm-fee`, { seekerId: anySeeker.id }, manager);
    check('manager CAN confirm an interview fee', r.status === 200 && !!r.json.payment, JSON.stringify(r.json));
    r = await call('POST', `/api/admin/invites/${invId}/release`, { seekerId: anySeeker.id }, manager);
    check('manager CAN release a candidate after the fee', r.status === 200 && r.json.release.released === true, JSON.stringify(r.json));

    r = await call('GET', '/api/admin/staff', null, manager);
    const mgrView = r.json.staff || [];
    check('manager CAN read the team list', r.status === 200, `status ${r.status}`);
    check('the manager team list hides ALL Manager accounts (incl. their own)',
      mgrView.length > 0 && mgrView.every(s => s.role !== 'manager') && !mgrView.some(s => s.id === mgrId || s.id === mgr2Id),
      JSON.stringify(mgrView.map(s => s.role)));
    check('the manager team list includes staff and admin accounts',
      mgrView.some(s => s.id === staffId) && mgrView.some(s => s.email === 'adam@example.com'), JSON.stringify(mgrView.map(s => s.email)));
    r = await call('POST', '/api/admin/staff', { name: 'Mgr Made Staff', email: 'mgrmade@example.com', phone: '0712345678', password: 'temp-pass-123', role: 'staff' }, manager);
    check('manager CAN create a Staff account', r.status === 201 && r.json.staff.role === 'staff', JSON.stringify(r.json));
    r = await call('POST', '/api/admin/staff', { name: 'Mgr Made Admin', email: 'mgrmadeadmin@example.com', phone: '0712345678', password: 'temp-pass-123', role: 'admin' }, manager);
    check('manager CAN create an Admin account', r.status === 201 && r.json.staff.role === 'admin', JSON.stringify(r.json));
    r = await call('PATCH', `/api/admin/staff/${staffId}`, { active: false }, manager);
    check('manager CAN deactivate a Staff account', r.status === 200 && r.json.staff.active === false, JSON.stringify(r.json));
    r = await call('GET', '/api/admin/seekers', null, staff);
    check('deactivation kills the staff member\u2019s live session', r.status === 401, `status ${r.status}`);
    r = await login('sally@example.com', 'temp-pass-123');
    check('a deactivated staff account cannot log in', r.status === 401, `status ${r.status}`);
    r = await call('PATCH', `/api/admin/staff/${staffId}`, { active: true, password: 'sally-new-pass-1' }, manager);
    check('manager CAN reactivate + reset a Staff password (reset re-flags)', r.status === 200 && r.json.staff.active === true && r.json.staff.mustChangePassword === true, JSON.stringify(r.json));
    const sallyReset = await login('sally@example.com', 'sally-new-pass-1');
    check('staff logs in with the manager-reset password, flagged again', sallyReset.status === 200 && sallyReset.json.role === 'staff' && sallyReset.json.mustChangePassword === true, JSON.stringify(sallyReset.json));
    r = await call('GET', '/api/admin/seekers', null, sallyReset.cookie);
    check('the reset session is gated again (403)', r.status === 403 && r.json.mustChangePassword === true, `status ${r.status}`);
    r = await call('POST', '/api/admin/staff/password', { password: 'sally-final-pass-1' }, sallyReset.cookie);
    check('she sets her own password again after the reset', r.status === 200, `status ${r.status}`);
    r = await call('GET', '/api/admin/seekers', null, sallyReset.cookie);
    check('the cycle repeats: the workspace opens again', r.status === 200, `status ${r.status}`);

    /* ---------- MANAGER canNOT ---------- */
    r = await call('POST', '/api/admin/staff', { name: 'Mgr Made Mgr', email: 'mgrmadegmgr@example.com', phone: '0712345678', password: 'temp-pass-123', role: 'manager' }, manager);
    check('manager canNOT create a Manager account (403)', r.status === 403, `status ${r.status}`);
    r = await call('PATCH', `/api/admin/staff/${mgr2Id}`, { active: false }, manager);
    check('manager canNOT deactivate a Manager account (403)', r.status === 403, `status ${r.status}`);
    r = await call('PATCH', `/api/admin/staff/${mgr2Id}`, { password: 'whatever-pass-1' }, manager);
    check('manager canNOT reset a Manager password (403)', r.status === 403, `status ${r.status}`);
    r = await call('PATCH', `/api/admin/staff/${staffId}`, { role: 'manager' }, manager);
    check('manager canNOT change a role (403)', r.status === 403, `status ${r.status}`);
    const mgrCant = [
      ['POST', '/api/admin/zoho/exchange', { code: 'x' }, 'connect Zoho'],
      ['POST', '/api/admin/seed', {}, 'load sample data'],
      ['POST', '/api/admin/unseed', {}, 'remove sample data'],
      ['GET', '/api/admin/seed-status', null, 'read sample-data status'],
      ['GET', '/api/admin/blocked-log', null, 'read the blocked log'],
      ['DELETE', `/api/admin/jobs/${staffJobId}`, null, 'delete a job']
    ];
    for (const [m, u, b, label] of mgrCant) {
      r = await call(m, u, b, manager);
      check(`manager canNOT ${label} (403)`, r.status === 403, `status ${r.status}`);
    }

    /* ---------- OWNER can: everything ---------- */
    r = await call('PATCH', `/api/admin/staff/${staffId}`, { role: 'admin' }, owner);
    check('owner CAN change a role (staff → admin)', r.status === 200 && r.json.staff.role === 'admin', JSON.stringify(r.json));
    r = await login('sally@example.com', 'sally-final-pass-1');
    check('the promoted account logs in with its new role', r.status === 200 && r.json.role === 'admin', JSON.stringify(r.json));
    r = await call('PATCH', `/api/admin/staff/${staffId}`, { role: 'staff' }, owner);
    check('owner CAN change the role back', r.status === 200 && r.json.staff.role === 'staff', JSON.stringify(r.json));
    r = await call('GET', '/api/admin/staff', null, owner);
    check('owner team list includes Manager accounts', (r.json.staff || []).some(s => s.id === mgrId), JSON.stringify((r.json.staff || []).map(s => s.role)));
    r = await call('GET', '/api/admin/blocked-log', null, owner);
    check('owner CAN read the blocked log', r.status === 200, `status ${r.status}`);
    r = await call('DELETE', `/api/admin/jobs/${staffJobId}`, null, owner);
    check('owner CAN delete a job', r.status === 200, `status ${r.status}`);

    /* Self-service password change exists ONLY as the forced
     * first-login change (proven above): once an employee has set
     * their own password, this endpoint refuses them — the
     * owner/manager reset is the only route back, and it re-flags. */
    r = await call('POST', '/api/admin/staff/password', { password: 'mary-another-1' }, manager);
    check('manager canNOT change their own password once unflagged (403)', r.status === 403, `status ${r.status}`);
    r = await call('POST', '/api/admin/staff/password', { password: 'adam-another-1' }, admin);
    check('admin canNOT change their own password once unflagged (403)', r.status === 403, `status ${r.status}`);
    const sallyFresh = await login('sally@example.com', 'sally-final-pass-1');
    r = await call('POST', '/api/admin/staff/password', { password: 'sally-another-1' }, sallyFresh.cookie);
    check('staff canNOT change their own password once unflagged (403)', r.status === 403, `status ${r.status}`);
    r = await call('POST', '/api/admin/staff/password', { password: 'owner-attempt-1' }, owner);
    check('the Overall Admin cannot use the employee password endpoint (403)', r.status === 403, `status ${r.status}`);
    r = await login('mary@example.com', 'mary-another-1');
    check('the refused self-change did not take effect', r.status === 401, `status ${r.status}`);
    r = await login('mary@example.com', 'mary-own-pass-1');
    check('manager still logs in with the password she set at first login', r.status === 200 && r.json.role === 'manager' && !r.json.mustChangePassword, JSON.stringify(r.json));
  } finally {
    child.kill('SIGTERM');
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }

  console.log(`\nROLES SUMMARY: ${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
}

main().catch(e => { console.error(e); process.exit(1); });
