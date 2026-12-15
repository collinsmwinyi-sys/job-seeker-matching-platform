'use strict';
/**
 * MatchWork server edition — entry point.
 * Serves the front-end at / (public/index.html + public/api.js) and the
 * REST API at /api. Phase 2: the front-end detects this server via
 * /api/health and runs wired to the API (real server-side accounts and
 * data); opened without the server it keeps its standalone demo behaviour.
 */
const path = require('path');
const express = require('express');
const store = require('./src/store');

store.load();

/* Zoho Mail API: a refresh token persisted by the one-time OAuth code
 * exchange (POST /api/admin/zoho/exchange) is handed to the mailer so
 * API mode survives restarts without ZOHO_REFRESH_TOKEN in the env. */
const { setStoredZohoRefreshToken, setStoredZohoClient, setStoredMpesa } = require('./src/integrations');
if (store.get().settings && store.get().settings.zohoRefreshToken) {
  setStoredZohoRefreshToken(store.get().settings.zohoRefreshToken);
}
if (store.get().settings && store.get().settings.zohoClientId && store.get().settings.zohoClientSecret) {
  setStoredZohoClient(store.get().settings.zohoClientId, store.get().settings.zohoClientSecret);
}
if (store.get().settings && store.get().settings.mpesa) {
  setStoredMpesa(store.get().settings.mpesa);
}

const { rateLimit, securityHeaders } = require('./src/ratelimit');

const app = express();
app.use(securityHeaders);
// File uploads/downloads mount BEFORE the global JSON parser: the upload
// route carries its own 8 MB parser (a 5 MB file is ~6.7 MB in base64,
// over the global 2 MB cap). All other /api traffic falls through.
app.use('/api', require('./src/routes-files'));
app.use(express.json({ limit: '2mb' }));

// Rate limiting (in-memory, per IP): a general cap for the API, and a much
// stricter cap on credential endpoints (login / admin setup). The caps are
// env-tunable for test harnesses (API_RATE_MAX / CREDENTIAL_RATE_MAX);
// the defaults below are the production values.
app.use('/api', rateLimit({ windowMs: 15 * 60 * 1000, max: Number(process.env.API_RATE_MAX) || 600 }));
const credentialLimit = rateLimit({ windowMs: 15 * 60 * 1000, max: Number(process.env.CREDENTIAL_RATE_MAX) || 20, message: 'Too many login attempts — please wait a few minutes and try again.' });
app.use('/api/seeker/login', credentialLimit);
app.use('/api/admin/login', credentialLimit);
app.use('/api/admin/setup', credentialLimit);

app.get('/api/health', (req, res) => res.json({
  ok: true, service: 'matchwork-server', phase: 2,
  // Lets the admin screen choose between "set the admin password" and
  // "log in" without a session (the demo decided this from a local record).
  adminConfigured: !!(process.env.ADMIN_PASSWORD || store.get().owner)
}));
app.use('/api/auth', require('./src/routes-auth'));
app.use('/api/seeker', require('./src/routes-seeker'));
app.use('/api/admin', require('./src/routes-admin'));
app.use('/api/employer', require('./src/routes-employer'));
app.use('/api/employer-access', require('./src/routes-employer-access'));
app.use('/api/payments', require('./src/routes-payments'));
app.use('/api/verify', require('./src/routes-verify'));

/* The page and its client script must never be served stale from a
   phone cache: the client and server move together. */
app.use(function (req, res, next) {
  if (req.path === '/' || req.path === '/index.html' || req.path === '/api.js') res.setHeader('Cache-Control', 'no-cache');
  next();
});
/* Browsers and crawlers ask for /favicon.ico by default even though
   the page links /favicon.png — serve the same icon there so it never
   lands in the 404 reports. */
app.get('/favicon.ico', function (req, res) { res.sendFile(path.join(__dirname, 'public', 'favicon.png')); });
app.use(express.static(path.join(__dirname, 'public')));

app.use('/api', (req, res) => res.status(404).json({ error: 'Not found.' }));

const PORT = process.env.PORT || 3000;
app.listen(PORT, () => {
  console.log(`MatchWork server listening on port ${PORT} (data: ${store.DATA_FILE})`);
});

// One-week follow-up sweep (Thomas, 2026-12-14): seekers who registered
// 7+ days ago and still have not verified their identity get one nudge
// email. Runs a few seconds after boot and every 6 hours after that;
// the sweep de-duplicates on the seeker record (followUpSentAt), so
// restarts can never double-send. Best-effort: a sweep failure is
// logged, never fatal.
try {
  const { runFollowUpSweep } = require('./src/notify');
  const sweep = () => { try { runFollowUpSweep(); } catch (e) { console.error('[followup] sweep failed:', e && e.message); } };
  setTimeout(sweep, 3000).unref();
  setInterval(sweep, 6 * 60 * 60 * 1000).unref();
} catch (e) { console.error('[followup] sweep not started:', e && e.message); }
