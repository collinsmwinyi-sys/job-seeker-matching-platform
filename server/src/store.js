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
    staff: [],          // { id, name, email, passwordHash, active, jobsEntered, createdAt }
    jobs: [],           // backend jobs (admin/staff-created or via employer invite)
    applications: [],   // { id, seekerId, jobId, outcome, stagedOutcome, jobInterview, ... }
    invites: [],        // employer invite links and their whole journey state
    payments: [],       // Payments ledger rows
    blockedLog: [],     // redacted copies of blocked chat messages (admin-only)
    verifyLinks: [],    // phone verification links: { tokenHash, seekerId, email, expiresAt(ms), used }
    uploads: [],        // uploaded file metadata: { id, seekerId, kind, fileName, size, storedName, uploadedAt } — bytes live on disk (routes-files.js)
    settings: {}        // singleton server settings: { zohoRefreshToken } — the Zoho Mail API refresh token persisted by the one-time OAuth exchange (routes-admin.js); never exposed through any API response
  };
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

module.exports = { load, save, get, DATA_FILE };
