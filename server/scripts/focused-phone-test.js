'use strict';
/**
 * Focused test: phone numbers across MatchWork (Thomas, 2026-12-14 —
 * "MatchWork should have phone number, registering and all").
 *
 *   1. Seeker registration refuses a missing phone and a too-short one.
 *   2. A valid phone is stored (digits normalised) and returned.
 *   3. The admin signup email carries the phone.
 *   4. /me shows it; PUT /profile can correct it and refuses junk.
 *   5. The admin seekers list includes it.
 *   6. A self-serve employer request stores contactPhone.
 *   7. The employer intake stores contactPhone on the invite.
 */
const { spawn } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

const PORT = 4195;
const BASE = `http://127.0.0.1:${PORT}`;
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mw-phone-'));
const DATA_FILE = path.join(tmpDir, 'db.json');
const MAIL = path.join(tmpDir, 'mail.log');
const ADMIN_PASSWORD = 'test-admin-pass-123';

let passed = 0, failed = 0;
function check(name, cond, extra) {
  if (cond) { passed++; console.log(`PASS  ${name}`); }
  else { failed++; console.log(`FAIL  ${name}${extra ? ' — ' + extra : ''}`); }
}
const sleep = ms => new Promise(r => setTimeout(r, ms));

async function call(method, url, body, token) {
  // Cookie-only auth: `token` is the mw_session cookie value captured
  // from a login response's Set-Cookie header.
  const headers = { 'Content-Type': 'application/json' };
  if (token) headers.Cookie = 'mw_session=' + token;
  const res = await fetch(BASE + url, { method, headers, body: body ? JSON.stringify(body) : undefined });
  let json = null;
  try { json = await res.json(); } catch (e) { /* no body */ }
  let cookie = null;
  try {
    for (const sc of (res.headers.getSetCookie ? res.headers.getSetCookie() : [])) {
      const mm = /mw_session=([^;]+)/.exec(sc);
      if (mm) cookie = mm[1];
    }
  } catch (e) { /* older node */ }
  return { status: res.status, json, cookie };
}
function mails() {
  try { return fs.readFileSync(MAIL, 'utf8').trim().split('\n').filter(Boolean).map(l => JSON.parse(l)); }
  catch (e) { return []; }
}

async function main() {
  const child = spawn(process.execPath, ['server.js'], {
    cwd: path.join(__dirname, '..'),
    env: { ...process.env, PORT: String(PORT), DATA_FILE, ADMIN_PASSWORD, MW_EMAIL_GATE: 'off', API_RATE_MAX: '1000', CREDENTIAL_RATE_MAX: '200', MPESA_CONSUMER_KEY: '', MPESA_CONSUMER_SECRET: '', MPESA_PASSKEY: '', FACE_VERIFY_PROVIDER: '', MAIL_CAPTURE_FILE: MAIL, SMTP_HOST: '', SMTP_USER: '', SMTP_PASS: '', ZOHO_CLIENT_ID: '', ZOHO_CLIENT_SECRET: '', ZOHO_REFRESH_TOKEN: '', ZOHO_MAIL_ACCOUNT_ID: '', ZOHO_ACCOUNTS_URL: '', ZOHO_MAIL_API_BASE: '' },
    stdio: 'ignore'
  });
  try {
    let up = false;
    for (let i = 0; i < 50 && !up; i++) {
      try { const r = await fetch(BASE + '/'); up = r.status === 200; } catch (e) { /* not yet */ }
      if (!up) await sleep(200);
    }
    check('server boots', up);
    if (!up) return;

    // 1–2. Missing / invalid phone refused.
    let r = await call('POST', '/api/seeker/register', { name: 'No Phone', email: 'nophone@example.com', password: 'password123' });
    check('register without phone refused', r.status === 400, JSON.stringify(r.json));
    r = await call('POST', '/api/seeker/register', { name: 'Bad Phone', email: 'badphone@example.com', phone: '123', password: 'password123' });
    check('register with short phone refused', r.status === 400, JSON.stringify(r.json));

    // 3. Valid phone stored normalised.
    r = await call('POST', '/api/seeker/register', { name: 'Phone Seeker', email: 'phone.seeker@example.com', phone: '+254 712 345 678', password: 'password123' });
    check('register with phone 201', r.status === 201, JSON.stringify(r.json));
    check('phone normalised in response', r.json && r.json.seeker && r.json.seeker.phone === '+254712345678', JSON.stringify(r.json && r.json.seeker));

    // 4. Admin email carries the phone.
    await sleep(400);
    const note = mails().filter(m => m.to === 'admin@matchwork.co.ke' && m.subject === 'New seeker signed up on MatchWork').pop();
    check('admin signup email includes phone', !!note && note.text.includes('+254712345678'), note ? '' : 'no mail captured');

    // 5. Login, /me, profile update.
    r = await call('POST', '/api/seeker/login', { email: 'phone.seeker@example.com', password: 'password123' });
    const tok = r.cookie;
    check('seeker login sets session cookie', !!tok, JSON.stringify(r.json));
    r = await call('GET', '/api/seeker/me', null, tok);
    check('/me shows phone', r.json && r.json.seeker && r.json.seeker.phone === '+254712345678', JSON.stringify(r.json));
    r = await call('PUT', '/api/seeker/profile', { phone: '0733 000 111' }, tok);
    check('profile phone update ok', r.status === 200 && r.json.seeker.phone === '0733000111', JSON.stringify(r.json));
    r = await call('PUT', '/api/seeker/profile', { phone: '12' }, tok);
    check('profile invalid phone refused', r.status === 400, JSON.stringify(r.json));

    // Admin session.
    r = await call('POST', '/api/admin/login', { password: ADMIN_PASSWORD });
    const atok = r.cookie;
    check('admin login sets session cookie', !!atok, JSON.stringify(r.json));

    // 6. Admin seekers list carries the phone.
    r = await call('GET', '/api/admin/seekers', null, atok);
    const row = (r.json && r.json.seekers || []).find(s => s.email === 'phone.seeker@example.com');
    check('admin seekers list includes phone', !!row && row.phone === '0733000111', JSON.stringify(row));

    // 7. Employer self-serve request stores contactPhone.
    r = await call('POST', '/api/employer-access/request', { company: 'Phone Test Ltd', email: 'phonetest@example.com', contactPerson: 'Pam Employer', phone: '0722 555 444' });
    check('employer request ok', r.status === 200 && r.json && r.json.ok === true, JSON.stringify(r.json));
    await sleep(300);
    r = await call('GET', '/api/admin/invites', null, atok);
    let inv = (r.json && r.json.invites || []).find(i => i.contactEmail === 'phonetest@example.com');
    check('invite carries contactPhone from request', !!inv && inv.contactPhone === '0722 555 444', JSON.stringify(inv));

    // 8. Intake stores contactPhone.
    const accessMail = mails().filter(m => m.to === 'phonetest@example.com' && m.subject === 'Your MatchWork employer link').pop();
    const m = accessMail && /#employer=([0-9a-f]{64})/.exec(accessMail.text || '');
    check('employer token extracted', !!m);
    if (m) {
      r = await call('POST', `/api/employer/${m[1]}/intake`, { title: 'Phone Test Driver', company: 'Phone Test Ltd', location: 'Nairobi', field: 'Operations & Logistics', contactPhone: '+254 700 111 222' });
      check('intake 201', r.status === 201, JSON.stringify(r.json));
      r = await call('GET', '/api/admin/invites', null, atok);
      inv = (r.json && r.json.invites || []).find(i => i.contactEmail === 'phonetest@example.com');
      check('invite contactPhone updated at intake', !!inv && inv.contactPhone === '+254 700 111 222', JSON.stringify(inv));
    }
  } finally {
    child.kill('SIGKILL');
  }
  console.log(`\n${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
}

main().catch(e => { console.error(e); process.exit(1); });
