'use strict';
/**
 * Seed / unseed the sample world from the command line.
 *
 *   node scripts/seed.js            load sample data into DATA_FILE
 *   node scripts/seed.js --remove   remove exactly the sample records
 *   node scripts/seed.js --api      seed a RUNNING server instead
 *                                   (env: MW_BASE_URL default
 *                                   http://localhost:3000, MW_ADMIN_PASSWORD)
 *
 * Direct mode edits the JSON store on disk, so the server must be STOPPED
 * (a running server holds its own in-memory copy and would overwrite the
 * file on its next save). --api mode goes through POST /api/admin/seed on
 * the live server — the same endpoint the admin "Load sample data" button
 * uses — and is safe while the server runs.
 */
const path = require('path');

async function apiMode(remove) {
  const base = process.env.MW_BASE_URL || 'http://localhost:3000';
  const password = process.env.MW_ADMIN_PASSWORD || process.env.ADMIN_PASSWORD;
  if (!password) { console.error('Set MW_ADMIN_PASSWORD (or ADMIN_PASSWORD) for --api mode.'); process.exit(1); }
  const login = await fetch(base + '/api/admin/login', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ password })
  });
  const lj = await login.json().catch(() => null);
  if (!login.ok || !lj || !lj.token) { console.error('Admin login failed:', JSON.stringify(lj)); process.exit(1); }
  const res = await fetch(base + '/api/admin/' + (remove ? 'unseed' : 'seed'), {
    method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + lj.token }, body: '{}'
  });
  const j = await res.json().catch(() => null);
  if (!res.ok) { console.error('Seed request failed:', JSON.stringify(j)); process.exit(1); }
  console.log(remove ? 'Sample data removed (API mode).' : (j.seeded ? 'Sample data loaded (API mode).' : 'Sample data was already present — nothing changed.'));
}

function directMode(remove) {
  const store = require('../src/store');
  const seed = require('../src/seed');
  const db = store.load();
  if (remove) {
    seed.removeSampleWorld(db);
    store.save();
    console.log('Sample data removed from ' + store.DATA_FILE + '.');
  } else {
    const built = seed.buildSampleWorld(db);
    if (built) { store.save(); console.log('Sample data loaded into ' + store.DATA_FILE + '.'); }
    else console.log('Sample data was already present — nothing changed.');
  }
  console.log('Demo logins: amina.demo@example.com / brian.demo@example.com / catherine.demo@example.com / david.demo@example.com / esther.demo@example.com / faith.demo@example.com — password demo1234. Staff: kevin.staff@matchwork.demo / demo1234.');
}

const remove = process.argv.includes('--remove');
if (process.argv.includes('--api')) apiMode(remove).catch(e => { console.error(e); process.exit(1); });
else directMode(remove);
