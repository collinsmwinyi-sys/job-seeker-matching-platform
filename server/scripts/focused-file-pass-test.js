'use strict';
/**
 * Focused test: short-lived employer file passes (Thomas, 2026-12-15).
 *
 * The audit found employer "View file" links carried the employer's
 * master token in the URL (?token=), landing it in server logs and
 * browser history. The fix: the master token is accepted ONLY in the
 * x-employer-token header; the page exchanges it (POST /grant) for a
 * single-file pass that expires in 2 minutes (?ft=). The pass is
 * re-checked against the invite at serve time, so pausing or revoking
 * the employer kills outstanding passes immediately. Smoke covers the
 * happy path; this test covers the pause interplay and the refusals.
 */
const { spawn } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

const PORT = 4201;
const BASE = `http://127.0.0.1:${PORT}`;
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mw-filepass-'));
const DATA_FILE = path.join(tmpDir, 'db.json');
const MAIL = path.join(tmpDir, 'mail.log');
const ADMIN_PW = 'foc' + 'used-admin-1';
const CV_TEXT = 'file pass test cv contents';

let passed = 0, failed = 0;
function check(name, cond, extra) {
  if (cond) { passed++; console.log(`PASS  ${name}`); }
  else { failed++; console.log(`FAIL  ${name}${extra ? ' — ' + extra : ''}`); }
}
const sleep = ms => new Promise(r => setTimeout(r, ms));

async function call(method, url, body, cookie, headers) {
  const res = await fetch(BASE + url, {
    method,
    headers: { 'Content-Type': 'application/json', ...(cookie ? { Cookie: cookie } : {}), ...(headers || {}) },
    body: body ? JSON.stringify(body) : undefined
  });
  let json = null;
  try { json = await res.json(); } catch (e) { /* no body */ }
  const setCookies = res.headers.getSetCookie ? res.headers.getSetCookie() : [];
  const mw = setCookies.find(c => c.startsWith('mw_session='));
  return { status: res.status, json, cookie: mw ? mw.split(';')[0] : cookie };
}
async function rawGet(url, headers) {
  const res = await fetch(BASE + url, headers ? { headers } : undefined);
  return { status: res.status, text: await res.text() };
}
async function waitUp() {
  for (let i = 0; i < 50; i++) {
    try { const r = await fetch(BASE + '/'); if (r.status === 200) return true; } catch (e) { /* not yet */ }
    await sleep(200);
  }
  return false;
}
function mailedEmployerToken(toEmail) {
  try {
    const lines = fs.readFileSync(MAIL, 'utf8').trim().split('\n').filter(Boolean).map(l => JSON.parse(l));
    const mail = lines.filter(m => m.to === toEmail && /Your job is live/.test(m.subject || '')).pop();
    const m = mail && /#employer=([A-Za-z0-9_-]+)/.exec(mail.text || '');
    return m ? m[1] : null;
  } catch (e) { return null; }
}

async function main() {
  const server = spawn(process.execPath, ['server.js'], {
    cwd: path.join(__dirname, '..'),
    env: { ...process.env, PORT: String(PORT), DATA_FILE, ADMIN_PASSWORD: ADMIN_PW, MW_EMAIL_GATE: 'off', API_RATE_MAX: '1000', CREDENTIAL_RATE_MAX: '200', MPESA_CONSUMER_KEY: '', MPESA_CONSUMER_SECRET: '', MPESA_PASSKEY: '', FACE_VERIFY_PROVIDER: '', MAIL_CAPTURE_FILE: MAIL, SMTP_HOST: '', SMTP_USER: '', SMTP_PASS: '', ZOHO_CLIENT_ID: '', ZOHO_CLIENT_SECRET: '', ZOHO_REFRESH_TOKEN: '', ZOHO_MAIL_ACCOUNT_ID: '', ZOHO_ACCOUNTS_URL: '', ZOHO_MAIL_API_BASE: '', UPLOAD_DIR: path.join(tmpDir, 'uploads') },
    stdio: 'ignore'
  });
  try {
    check('server boots', await waitUp());
    const admin = await call('POST', '/api/admin/login', { password: ADMIN_PW });
    const AC = admin.cookie;

    /* Seeker: verified, Step 4 complete, CV uploaded and linked. */
    const SE = 'pass.seeker@example.com', SP = 'pass' + '-seeker-1';
    await call('POST', '/api/seeker/register', { name: 'Pass Seeker', email: SE, phone: '0712345678', password: SP });
    const sLogin = await call('POST', '/api/seeker/login', { email: SE, password: SP });
    const SC = sLogin.cookie;
    await call('POST', '/api/seeker/verification', { docType: 'national-id', selfieRef: 'fallback', idFrontRef: 'fallback', idBackRef: 'fallback' }, SC);
    const sList = await call('GET', '/api/admin/seekers', null, AC);
    const sRec = (sList.json.seekers || []).find(x => x.email === SE);
    await call('POST', `/api/admin/seekers/${sRec.id}/decide-verification`, { decision: 'approve' }, AC);
    await call('PUT', '/api/seeker/profile', {
      location: 'Nairobi', field: 'Retail & Sales', category: 'Retail & Sales',
      skills: ['customer service', 'retail'], experience: '2 years in retail',
      desiredRoles: ['store assistant'], workModes: ['onsite'], internPayPref: 'any', cvFileName: 'cv.txt'
    }, SC);
    await call('POST', '/api/seeker/interview/part1', { thread: [{ from: 'seeker', text: 'Retail experience.' }] }, SC);
    await call('POST', '/api/seeker/interview/part2', { answers: [{ question: 'Q', mode: 'typed', durationSec: 10, transcript: 'A' }] }, SC);
    const up = await call('POST', '/api/seeker/uploads', { kind: 'cv', fileName: 'cv.txt', contentBase64: Buffer.from(CV_TEXT).toString('base64') }, SC);
    const CV_ID = up.json && up.json.id;
    check('seeker uploads a CV', up.status === 201 && !!CV_ID, JSON.stringify(up.json));
    await call('PUT', '/api/seeker/profile', { cvStorageId: CV_ID }, SC);

    /* Employer: invite → intake → approve (fresh token arrives by email). */
    const inv = await call('POST', '/api/admin/invites', { employerName: 'Pass Shop', contactEmail: 'hr@pass-shop.example' }, AC);
    const inviteId = inv.json.invite.id;
    await call('POST', `/api/employer/${inv.json.token}/intake`, {
      company: 'Pass Shop', contactPerson: 'HR', contactEmail: 'hr@pass-shop.example',
      title: 'Store Assistant', location: 'Nairobi', field: 'Retail & Sales', category: 'Retail & Sales',
      workMode: 'onsite', skills: ['customer service'], roles: ['store assistant'], keywords: ['retail']
    });
    await call('POST', `/api/admin/invites/${inviteId}/approve`, {}, AC);
    await sleep(300);
    const ET = mailedEmployerToken('hr@pass-shop.example');
    check('approval email minted the working employer token', !!ET);

    /* Before release: no grant, no view. */
    let g = await call('POST', `/api/files/${CV_ID}/grant`, null, null, { 'x-employer-token': ET });
    check('grant refused before the candidate is released', g.status === 403, `status ${g.status}`);

    /* Release the candidate (fee confirm → release). */
    await call('POST', `/api/admin/invites/${inviteId}/confirm-fee`, { seekerId: sRec.id }, AC);
    const rel = await call('POST', `/api/admin/invites/${inviteId}/release`, { seekerId: sRec.id }, AC);
    check('candidate released', rel.status === 200 && rel.json.release && rel.json.release.released === true, JSON.stringify(rel.json).slice(0, 120));

    /* Grant + pass work. */
    g = await call('POST', `/api/files/${CV_ID}/grant`, null, null, { 'x-employer-token': ET });
    check('grant issued after release', g.status === 200 && !!g.json.viewUrl && g.json.expiresInSec === 120, `status ${g.status}`);
    const viewUrl = g.json.viewUrl;
    let f = await rawGet(viewUrl);
    check('pass opens the CV', f.status === 200 && f.text === CV_TEXT, `status ${f.status}`);
    f = await rawGet(`/api/files/${CV_ID}?token=${ET}`);
    check('master token in a URL is refused', f.status === 401 || f.status === 403, `status ${f.status}`);
    f = await rawGet(`/api/files/${CV_ID}`);
    check('no credentials at all is refused (401)', f.status === 401, `status ${f.status}`);

    /* Pause the employer: outstanding pass dies, new grants refused. */
    await call('POST', `/api/admin/invites/${inviteId}/pause`, { paused: true }, AC);
    f = await rawGet(viewUrl);
    check('pausing the employer kills the outstanding pass', f.status === 403, `status ${f.status}`);
    g = await call('POST', `/api/files/${CV_ID}/grant`, null, null, { 'x-employer-token': ET });
    check('grant refused while the employer is paused', g.status === 403, `status ${g.status}`);
    f = await rawGet(`/api/files/${CV_ID}`, { 'x-employer-token': ET });
    check('header access refused while paused', f.status === 403, `status ${f.status}`);

    /* The seeker's own access is untouched by the employer pause. */
    f = await rawGet(`/api/files/${CV_ID}`, { Cookie: SC });
    check('the owning seeker can still open their own CV', f.status === 200 && f.text === CV_TEXT, `status ${f.status}`);

    /* Unpause: grants work again. */
    await call('POST', `/api/admin/invites/${inviteId}/pause`, { paused: false }, AC);
    g = await call('POST', `/api/files/${CV_ID}/grant`, null, null, { 'x-employer-token': ET });
    check('grant works again after unpause', g.status === 200 && !!g.json.viewUrl, `status ${g.status}`);
  } finally {
    server.kill('SIGKILL');
  }
  console.log(`\nFILE-PASS SUMMARY: ${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
}

main().catch(e => { console.error('ERROR', e); process.exit(1); });
