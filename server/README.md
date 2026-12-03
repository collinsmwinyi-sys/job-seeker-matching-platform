# MatchWork — Server Edition

A deployable, full-stack version of the MatchWork job-seeker matching
platform: real server-side accounts, matching, admin, employer invite links
and a payments ledger. It implements the same product spec as the GitHub
Pages demo: seekers-only site, no public job board, no employer accounts —
employers work through a single invite link.

**Phase 2 status — the front-end is wired to the API.** The page served at
`/` is the same MatchWork UI as the demo (same design, copy and flow), but
`public/api.js` now drives it from this server's REST API: accounts,
profiles, verification, interviews, matches, applications, admin panels and
employer-link pages all read and write server-side data. If the API is
unreachable the page falls back to its original browser-local demo mode —
so on this server edition it always runs server-backed.

**Verification honesty:** submitting a complete verification (live selfie
reference + ID captures) marks the seeker verified, matching the demo's
behaviour. **No face comparison is performed.** The real face-match step
(clear match → verified, clear mismatch → try again, unclear → admin
Pending Review) hooks into `POST /api/seeker/verification` in a later
phase; nothing in this codebase claims biometric verification happens
today. Capture images themselves are not stored server-side — the API
records capture references/metadata only.

## Run it

```bash
npm install
npm start          # http://localhost:3000  (API at /api, front-end at /)
```

Configuration (see `.env.example`): `PORT`, `ADMIN_PASSWORD` (Overall Admin
password; if unset, the admin screen offers a one-time setup),
`DATA_FILE` (default `./data/db.json`), `NODE_ENV=production` behind HTTPS.

Then open http://localhost:3000 — register a seeker account, or use the
sample data below to explore immediately.

## Seed the sample world

The demo's sample world (6 sample seekers incl. a fully matched one,
25 backend jobs, 2 employer invites — one with a released, fee-paid
candidate and a live chat — 6 payments, 1 staff account) can be loaded
three ways; every sample record is tagged and removable:

1. **Admin screen (easiest):** sign in as Overall Admin — on a completely
   empty server the sample world loads automatically on your first login.
   After that, use the **Load sample data / Remove sample data** buttons
   (login screen and Admin → Sample data), which call the seed endpoints.
2. **CLI (direct store write — server must be STOPPED):**
   `npm run seed` / `npm run seed -- --remove`
3. **CLI against a running server:** `node scripts/seed.js --api`
   (env: `MW_BASE_URL`, `MW_ADMIN_PASSWORD`).

Sample logins (password `demo1234` for all): seekers
`amina.demo@example.com` (fully complete, matched, released to an
employer), `brian.demo@example.com`, `catherine.demo@example.com`,
`david.demo@example.com`, `esther.demo@example.com`,
`faith.demo@example.com`; staff `kevin.staff@matchwork.demo`.

## Tests

```bash
npm run smoke      # Phase 1 API smoke test — 28 checks
npm run smoke:ui   # Phase 2: full seeker + employer journeys driven through
                   # the same client the page uses (MWCore), the
                   # stage→approve visibility rule, plus a real DOM test
                   # (jsdom) that logs in as the sample seeker on the
                   # served page and renders her matches — 20 checks
```

## What's wired (Phase 2)

- **Seeker:** register / login / logout / session restore, profile + CV
  fields, verification submission (in-page capture UI and the phone QR
  flow — the QR link is a real single-use server link, ~30 min,
  `GET/POST /api/verify/:token`), interview Part 1 thread + Part 2 answer
  metadata, matches (server-computed, ≥ 50, own only), applications +
  job-specific interviews, employer chat threads on the Applications
  screen, Settings (rename, password change).
- **Admin:** setup/login (owner + staff), Jobs CRUD, Seekers,
  Verifications (records + revoke), Applications with the two-step
  stage → approve outcome rule, Employer Links (create, approve,
  confirm fee, release, confirm handover, unblock chat, revoke/restore,
  approve/reject employer edits), Team (staff create, activate/deactivate,
  password reset, staff self-change), Payments ledger (CRUD + totals +
  CSV), sample data load/remove.
- **Employer link pages:** intake, status, job edit (pending-revision
  flow), released candidates with profile/CV/interview summaries,
  filtered in-platform chat, taking / not-taking decisions, contact
  details only after decision + admin handover.
- **One login per browser** is preserved as a notice + behaviour: signing
  in as one role ends the other role's session in that browser (server
  sessions already enforce one active session per account).

Known wiring limits: the admin Verifications tab shows the verification
record (status, document, times) without the capture photos (images are
not stored server-side); the employer intake/edit contact-person and
contact-email fields are display fields — the API edit carries the job
details; seeker chat replies and employer pages re-read from the server on
each render rather than live-pushing.

## What still isn't built

- Real face comparison in verification (match / retry / Pending Review).
- CV file upload + parsing (the API stores CV file name/text fields only).
- Video answer media storage (metadata/references only — recordings stay
  in the browser session, exactly as the UI copy says).
- Email / notifications (verification links are shown as QR + link in the
  UI; nothing is emailed).
- A durable database — data is one JSON file (see the Render caveat).

## Deploy

**Render** — this repo includes `render.yaml`. Push to GitHub, create a new
Blueprint/Web Service from the repo in Render, set `ADMIN_PASSWORD` in the
dashboard, deploy. **Persistence caveat: Render's free-tier filesystem is
ephemeral — the JSON store (`data/db.json`) resets on every redeploy or
restart.** Attach a persistent disk and point `DATA_FILE` at it, or move
to a real database, before real users sign up.

**Railway** — `railway init`, set `ADMIN_PASSWORD` (and `PORT` is provided by
Railway), deploy from the repo root; the included `Dockerfile` also works.
Mount a volume and point `DATA_FILE` at it so data survives deploys.

**VPS (Docker)** — `docker build -t matchwork .` then
`docker run -d -p 3000:3000 -e ADMIN_PASSWORD=... -v matchwork-data:/app/data matchwork`,
behind your usual HTTPS reverse proxy (Caddy/Nginx).

## Architecture

- **Node.js + Express only** (one dependency). Data lives in a single JSON
  file with atomic writes (`src/store.js`) — deliberately simple; the
  record shapes mirror a future SQL schema.
- Passwords: scrypt hashes (Node crypto). Session tokens: random, stored
  only as SHA-256 hashes, sent as httpOnly cookie or Bearer token. One
  active session per account (a new login replaces the old one).
- Employer invite tokens and phone-verification tokens: random, only the
  hash is stored; the raw token is returned once at creation so the admin /
  seeker can copy the link.
- `public/api.js` is split in two: `MWCore` (environment-agnostic API
  client + shape mappers, also used by the smoke-ui test in Node) and the
  browser wiring layer (hydrates the UI's existing state from the API and
  overrides its data/action functions; renders are untouched).

## API summary

Seeker (`/api/seeker`): `POST /register` (saves the account, does **not**
log in) · `POST /login` (allowed before verification; response flags
`needs_verification`) · `POST /logout` · `GET /me` · `PUT /profile` ·
`PATCH /me` (rename) · `POST /change-password` ·
`POST /verification-link` (creates a phone-verification link) ·
`POST /verification` (doc types `national-id` / `drivers-licence` /
`passport`; ID back capture required for National ID and Driver's Licence) ·
`POST /interview/part1` (a Part 1 retake re-locks Part 2) ·
`POST /interview/part2` (answer metadata: question, mode video/audio/typed,
duration, text/transcript) · `GET /matches` (own matches only, score ≥ 50;
matching requires verification + profile + both interview parts) ·
`POST /applications` (matched jobs only) · `POST /applications/:id/job-interview` ·
`GET /applications` (approved outcomes only — staged values are never exposed) ·
`GET /chats`, `POST /chats/:inviteId/messages` (filtered, see below).

Phone verification (`/api/verify/:token`): `GET /` (link status) ·
`POST /` (submit captures — same document rules; verifies the account and
consumes the link).

Admin (`/api/admin`): `POST /setup` (first run, only when `ADMIN_PASSWORD`
is unset) · `POST /login` (owner: password; staff: email + password) ·
`POST /staff/password` (staff self-change) · jobs CRUD (owner + staff;
**staff are jobs-only** — every other admin route is owner-only, enforced
server-side) · `GET /seekers` · `POST /seekers/:id/revoke-verification` ·
`GET /applications` · **outcomes are two-step, enforced by the API shape:
`POST /applications/:id/stage-outcome` then `POST /applications/:id/approve-outcome`
(or `cancel-staged`). There is no direct set-outcome endpoint.** ·
invites: `POST /invites`, `GET /invites`, `approve`, `confirm-fee`
(auto-records one Confirmed payment, deduplicated by release; volunteering
= KES 0), `release` (refused before the fee), `confirm-handover` (only after
a "taking" decision), `unblock-chat`, `revoke` (restores the prior status),
`approve-edit` / `reject-edit` · team: `POST /staff`, `GET /staff`,
`PATCH /staff/:id` (deactivate ends sessions; password reset) ·
payments: CRUD + `GET /payments/totals` (KES presets from the Money Plan:
interview fee 2,500 regular / 1,300 Community Impact & Care / 0
volunteering; pay-per-hire 12,000 / 30,000 / 65,000; subscriptions 6,500 /
19,500 / 52,000 per month; full table in `src/money.js`) ·
`GET /blocked-log` (redacted blocked chat messages) ·
`GET /seed-status`, `POST /seed`, `POST /unseed` (sample world).

Employer (`/api/employer/:token`): `GET /` (stage-aware: intake prompt →
"awaiting admin confirmation" → candidates; includes the raw
`pendingRevision` for the edit-pending panel; released candidates show a
profile summary, verified badge, CV presence, interview summary and Part 2
answer metadata — **never contact details**, which appear only after a
"taking" decision **and** admin handover confirmation) · `POST /intake` ·
`POST /edit` (pre-approval edits update the submission; post-approval edits
become a pending revision for admin approval) · `POST /chat` + `GET /chat/:seekerId` ·
`POST /decision` (`taking` / `not-taking`, drives the seeker's outcome).

**Anti-bypass chat filter** (`src/filter.js`): every employer-chat message
from either side is scanned; emails, phone numbers (incl. spaced/dashed and
spelled-out digits), URLs, social handles/names and payment references are
blocked (never delivered), a redacted copy is kept for the admin, the sender
gets a strike, and at 3 strikes the chat pauses. The candidate's account is
never frozen — pausing applies to the chat only.
