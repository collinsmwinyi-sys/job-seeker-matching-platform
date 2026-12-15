'use strict';
/**
 * Single-file JSON data store with atomic writes.
 *
 * The whole database lives in one JSON file (DATA_FILE env, default
 * ./data/db.json). Every mutation is followed by save(), which writes to a
 * temp file and renames it over the real file, so a crash mid-write can never
 * leave a half-written database. Good enough for Phase 1 scale; the shape of
 * the data mirrors what a SQL schema would hold later.
 */
const fs = require('fs');
const path = require('path');

const DATA_FILE = process.env.DATA_FILE || path.join(__dirname, '..', 'data', 'db.json');

function emptyDb() {
  return {
    seekers: [],        // seeker accounts + profile + verification + interview
    sessions: [],       // { tokenHash, kind: 'seeker'|'admin', userId, createdAt }
    owner: null,        // { passwordHash } — the Overall Admin
    staff: [],          // { id, name, email, passwordHash, role: 'staff'|'admin'|'manager', mustChangePassword, active, jobsEntered, createdAt }
    jobs: [],           // backend jobs (admin/staff-created or via employer invite)
    applications: [],   // { id, seekerId, jobId, outcome, stagedOutcome, jobInterview, ... }
    invites: [],        // employer invite links and their whole journey state
    payments: [],       // Payments ledger rows
    blockedLog: [],     // redacted copies of blocked chat messages (admin-only)
    verifyLinks: [],    // phone verification links: { tokenHash, seekerId, email, expiresAt(ms), used }
    uploads: [],        // uploaded file metadata: { id, seekerId, kind, fileName, size, storedName, uploadedAt } — bytes live on disk (routes-files.js)
    fileGrants: [],     // short-lived employer file-view passes: { id, tokenHash, fileId, inviteId, expiresAt } — only the hash is stored (routes-files.js)
    settings: {}        // singleton server settings: { zohoRefreshToken } — the Zoho Mail API refresh token persisted by the one-time OAuth exchange (routes-admin.js); never exposed through any API response
  };
}

/* Employee roles are cumulative — each includes everything below it:
 * staff (day-to-day work) < admin (+ verification & outcome decisions)
 * < manager (+ payments ledger, team management). The Overall Admin
 * (owner) sits above manager as a separate password-only account.
 * Records written before roles existed carry no `role` field and load
 * as 'staff' (see load()). */
const STAFF_ROLES = ['staff', 'admin', 'manager'];

function staffRoleOf(staff) {
  return staff && STAFF_ROLES.includes(staff.role) ? staff.role : 'staff';
}

let db = emptyDb();

function load() {
  try {
    const raw = fs.readFileSync(DATA_FILE, 'utf8');
    db = Object.assign(emptyDb(), JSON.parse(raw));
  } catch (e) {
    if (e.code !== 'ENOENT') throw e;
    db = emptyDb();
    save();
  }
  // Legacy staff records (no role, or an unrecognised one) are plain staff.
  // mustChangePassword (Thomas's rule, 2026-12-10): an employee account is
  // created — or reset — with a temporary password and the flag set; the
  // employee must set their own password at first sign-in, which clears
  // it. Records written before the flag existed load as false.
  if (Array.isArray(db.staff)) db.staff.forEach(s => { s.role = staffRoleOf(s); s.mustChangePassword = !!s.mustChangePassword; });
  // Pause flags (Thomas, 2026-12-10): a paused seeker cannot sign in
  // or be matched; a paused employer's link is closed and their jobs
  // leave matching. Records written before the flags existed load
  // unpaused — no data edit is ever needed.
  if (Array.isArray(db.seekers)) db.seekers.forEach(s => { s.paused = !!s.paused; });
  if (Array.isArray(db.invites)) db.invites.forEach(i => { i.paused = !!i.paused; });
  // Employer self-serve + Founding Employers (2026-12-11): invites
  // created before the public Employers section existed were all made
  // by staff, so a missing source loads as 'staff'; founding slots are
  // only ever stamped at creation, so a missing flag loads as false
  // (never granted retroactively). notifiedMatchSeekerIds is the
  // employer match-notification baseline (notify.js): null means "not
  // baselined yet" — the first computation stays silent.
  if (Array.isArray(db.invites)) db.invites.forEach(i => {
    if (i.source !== 'self') i.source = 'staff';
    i.founding = !!i.founding;
    if (i.foundingJoinedAt === undefined) i.foundingJoinedAt = null;
    if (i.foundingUntil === undefined) i.foundingUntil = null;
    if (!Array.isArray(i.notifiedMatchSeekerIds)) i.notifiedMatchSeekerIds = null;
  });
  return db;
}

function save() {
  fs.mkdirSync(path.dirname(DATA_FILE), { recursive: true });
  const tmp = DATA_FILE + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(db, null, 2));
  fs.renameSync(tmp, DATA_FILE); // atomic on the same filesystem
}

function get() {
  return db;
}

module.exports = { load, save, get, DATA_FILE, STAFF_ROLES, staffRoleOf };
