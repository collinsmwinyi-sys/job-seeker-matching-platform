'use strict';
/**
 * Focused test: admin signup notifications (Thomas, 2026-12-14).
 *
 * Boots the server on a test port with a throwaway data file and
 * MAIL_CAPTURE_FILE set, then checks:
 *   1. Seeker registration emails the admin ("New seeker signed up").
 *   2. A NEW self-serve employer request emails the admin
 *      ("New employer signed up").
 *   3. A RESEND of the same employer's link does NOT email again.
 *   4. The employer's job intake emails the admin
 *      ("A job was submitted for approval").
 * All admin mail goes to admin@matchwork.co.ke (the default address).
 */
const { spawn } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

const PORT = 4193;
const BASE = `http://127.0.0.1:${PORT}`;
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mw-adminnotify-'));
const DATA_FILE = path.join(tmpDir, 'db.json');
const MAIL = path.join(tmpDir, 'mail.log');
const ADMIN_PASSWORD = 'test-admin-pass-123';

let passed = 0, failed = 0;
function check(name, cond, extra) {
  if (cond) { passed++; console.log(`PASS  ${name}`); }
  else { failed++; console.log(`FAIL  ${name}${extra ? ' — ' + extra : ''}`); }
}
const sleep = ms => new Promise(r => setTimeout(r, ms));

async function call(method, url, body) {
  const res = await fetch(BASE + url, {
    method,
    headers: { 'Content-Type': 'application/json' },
    body: body ? JSON.stringify(body) : undefined
  });
  let json = null;
  try { json = await res.json(); } catch (e) { /* no body */ }
  return { status: res.status, json };
}

function mails() {
  try {
    return fs.readFileSync(MAIL, 'utf8').trim().split('\n').filter(Boolean).map(l => JSON.parse(l));
  } catch (e) { return []; }
}
function adminMails(subject) {
  return mails().filter(m => m.to === 'admin@matchwork.co.ke' && m.subject === subject);
}

async function main() {
  const child = spawn(process.execPath, ['server.js'], {
    cwd: path.join(__dirname, '..'),
    env: { ...process.env, PORT: String(PORT), DATA_FILE, ADMIN_PASSWORD, MW_EMAIL_GATE: 'off', API_RATE_MAX: '1000', CREDENTIAL_RATE_MAX: '200', MPESA_CONSUMER_KEY: '', MPESA_CONSUMER_SECRET: '', MPESA_PASSKEY: '', FACE_VERIFY_PROVIDER: '', MAIL_CAPTURE_FILE: MAIL, SMTP_HOST: '', SMTP_USER: '', SMTP_PASS: '', ZOHO_CLIENT_ID: '', ZOHO_CLIENT_SECRET: '', ZOHO_REFRESH_TOKEN: '', ZOHO_MAIL_ACCOUNT_ID: '', ZOHO_ACCOUNTS_URL: '', ZOHO_MAIL_API_BASE: '' },
    stdio: 'ignore'
  });
  try {
    // Wait for the server to answer.
    let up = false;
    for (let i = 0; i < 50 && !up; i++) {
      try { const r = await fetch(BASE + '/'); up = r.status === 200; } catch (e) { /* not yet */ }
      if (!up) await sleep(200);
    }
    check('server boots', up);
    if (!up) return;

    // 1. Seeker registration notifies the admin.
    const reg = await call('POST', '/api/seeker/register', { name: 'Notify Test Seeker', email: 'notifyseeker@example.com', phone: '0712345678', password: 'password123' });
    check('seeker register 201', reg.status === 201, JSON.stringify(reg.json));
    await sleep(400);
    const seekerMails = adminMails('New seeker signed up on MatchWork');
    check('admin got seeker-signup email', seekerMails.length === 1, `count=${seekerMails.length}`);
    check('seeker email names the seeker', seekerMails.length === 1 && seekerMails[0].text.includes('Notify Test Seeker') && seekerMails[0].text.includes('notifyseeker@example.com'));

    // 2. New self-serve employer request notifies the admin.
    const req1 = await call('POST', '/api/employer-access/request', { company: 'Notify Test Ltd', email: 'notifyemployer@example.com', contactPerson: 'Nora Employer' });
    check('employer request ok', req1.status === 200 && req1.json && req1.json.ok === true, JSON.stringify(req1.json));
    await sleep(400);
    const empMails = adminMails('New employer signed up on MatchWork');
    check('admin got employer-signup email', empMails.length === 1, `count=${empMails.length}`);
    check('employer email names the company', empMails.length === 1 && empMails[0].text.includes('Notify Test Ltd') && empMails[0].text.includes('notifyemployer@example.com'));

    // 3. A resend does NOT notify again.
    const req2 = await call('POST', '/api/employer-access/request', { email: 'notifyemployer@example.com' });
    check('employer resend ok', req2.status === 200 && req2.json && req2.json.ok === true);
    await sleep(400);
    check('no second employer-signup email on resend', adminMails('New employer signed up on MatchWork').length === 1,
      `count=${adminMails('New employer signed up on MatchWork').length}`);

    // 4. Job intake notifies the admin.
    const accessMail = mails().filter(m => m.to === 'notifyemployer@example.com' && m.subject === 'Your MatchWork employer link').pop();
    const m = accessMail && /#employer=([0-9a-f]{64})/.exec(accessMail.text || '');
    check('employer token extracted from access email', !!m);
    if (m) {
      const intake = await call('POST', `/api/employer/${m[1]}/intake`, { title: 'Notify Test Cashier', company: 'Notify Test Ltd', location: 'Nairobi', field: 'Retail', category: 'Retail' });
      check('intake 201', intake.status === 201, JSON.stringify(intake.json));
      await sleep(400);
      const jobMails = adminMails('A job was submitted for approval on MatchWork');
      check('admin got job-submitted email', jobMails.length === 1, `count=${jobMails.length}`);
      check('job email names the job and company', jobMails.length === 1 && jobMails[0].text.includes('Notify Test Cashier') && jobMails[0].text.includes('Notify Test Ltd'));
    }
  } finally {
    child.kill('SIGKILL');
  }
  console.log(`\n${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
}

main().catch(e => { console.error(e); process.exit(1); });
