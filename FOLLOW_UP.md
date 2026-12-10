# MatchWork — follow-ups that need credentials, spend, or a decision

These items from the code review **cannot** be completed in code alone.
Each lists exactly what is needed. The provider code in
`server/src/integrations.js` is env-gated and **fails safe**: when a
provider is not configured it never fakes a success (no fake face match,
no fake payment), and the manual flows stay in charge.

## 1. Real face-match verification (highest trust priority)

**Status: plumbing BUILT.** Both verification endpoints
(`POST /api/seeker/verification` and `POST /api/verify/:token`) decide
through `integrations.verifyIdentity()`, selected by
`FACE_VERIFY_PROVIDER`:

- unset / `none` (default): no provider runs and no face comparison is
  claimed — real captures are accepted as verified exactly as before;
  fallback captures still land in `pending_review` (the provider result
  is always ignored for fallback captures).
- `mock` (**test mode only**): a deterministic harness for tests — a
  selfie ref containing `mock-pass` passes, `mock-fail` goes to
  `pending_review` with reason "Mock provider: face did not match", any
  other ref is "unclear" → `pending_review`. The admin Verifications tab
  prefixes mock records with "TEST MODE" so test data is never mistaken
  for a real provider decision. Never set this in production.
- `smile`: Smile Identity. The REST call is implemented in
  `integrations.js` (`smileVerify`, isolated, not live-tested) and any
  provider error/timeout resolves to `pending_review` — a seeker is
  never hard-failed by provider downtime.

Provider outcomes are stored on the verification record
(`verification.provider`, `verification.providerReason`) and shown in
the admin Verifications tab.

**Go-live checklist (Smile Identity):**
1. Open a Smile Identity account at smileidentity.com and complete their
   business onboarding.
2. From the Smile dashboard, get the **Partner ID** and **API key** for
   the production environment (start with their test environment keys to
   rehearse — the sandbox base URL is the default in code; set
   `FACE_VERIFY_BASE_URL` for production).
3. In the Render dashboard, set env vars: `FACE_VERIFY_PROVIDER=smile`,
   `FACE_VERIFY_PARTNER_ID`, `FACE_VERIFY_API_KEY` (names are already
   declared in `server/render.yaml`).
4. **Pricing:** per-check pricing is quoted by Smile per account/volume
   — get the quote before enabling, and budget per verification.
5. Confirm the exact production request shape against Smile's current
   docs (https://docs.smileidentity.com): MatchWork stores capture
   *references*, so going live also needs the capture-image payloads
   wired through (depends on media storage, item 5).

## 2. M-Pesa Daraja payments (replace manual interview-fee confirmation)

**Status: BUILT against the Daraja sandbox.** `integrations.js`
implements OAuth + STK push (`CustomerPayBillOnline`); the employer's
page offers "Pay with M-Pesa" only when the server reports Daraja
configured (`mpesaEnabled`); `POST /api/employer/:token/pay-fee` sends
the prompt and records a Pending ledger row; the Daraja callback at
`POST /api/payments/mpesa/callback` confirms it through the **same**
`fees.js` confirmation path the admin uses (receipt number stored,
idempotent on duplicate callbacks). While unconfigured, pay-fee returns
501 and manual admin confirmation works exactly as before. Fee amounts
are unchanged: KES 2,500 regular / 1,300 Community Impact & Care / 0
volunteering (volunteering roles can't be charged — pay-fee refuses).

**Go-live checklist (Daraja):**
1. Create a developer account at https://developer.safaricom.co.ke and
   verify it.
2. Create an app in the Daraja portal (start with the sandbox app) and
   note its **Consumer Key** and **Consumer Secret**. The sandbox
   shortcode is 174379 with the well-known sandbox passkey — the code
   defaults to it when `MPESA_SHORTCODE` is unset.
3. Test end-to-end on sandbox: set `MPESA_CONSUMER_KEY`,
   `MPESA_CONSUMER_SECRET`, `MPESA_PASSKEY` (sandbox passkey) in Render
   and point `MPESA_CALLBACK_URL` at the public callback (step 5).
4. For production: obtain the business **Paybill or Till number** and
   its Lipa Na M-Pesa **passkey**, and complete Safaricom's go-live
   approval — this requires business documents (business registration,
   KRA PIN, and the other items on Daraja's go-live checklist).
5. In the Render dashboard, set the production env vars (names are
   already declared in `server/render.yaml`): `MPESA_CONSUMER_KEY`,
   `MPESA_CONSUMER_SECRET`, `MPESA_SHORTCODE` (production Paybill/Till),
   `MPESA_PASSKEY`, `MPESA_CALLBACK_URL` =
   `https://matchwork.co.ke/api/payments/mpesa/callback`, and
   `MPESA_BASE_URL=https://api.safaricom.co.ke` for production.
6. Do one small real payment through an employer link and confirm the
   ledger row flips Pending → Confirmed with the M-Pesa receipt number
   before announcing the option to employers.

## 3. Durable database (replace the single JSON file)
- **Spend/decision needed:** either keep the paid Render persistent disk
  now configured in `server/render.yaml` (starter plan + disk), or
  provision Postgres (Render Postgres / Neon / Supabase — connection
  string `DATABASE_URL`) and approve a maintenance window to migrate
  `db.json` data.
- **Then:** replace `server/src/store.js` internals with a Postgres
  implementation keeping the same `load/save/get` interface.

## 4. Email sending (password reset, verification + notifications built)

**Status: password-reset email BUILT.** Seekers reset their own password
from the Log in screen: `POST /api/auth/forgot-password` always answers
with the same generic message (no account enumeration), stores only the
SHA-256 hash of a 32-byte token on the seeker record (60-minute expiry),
and emails the `https://matchwork.co.ke/#reset=<token>` link through
`integrations.sendMail()`; `POST /api/auth/reset-password` sets the new
password, burns the token, and invalidates the seeker's sessions. The
admin-assisted reset (admin Seekers tab) remains as the fallback for
extreme cases. `sendMail` has four modes, in order: `MAIL_CAPTURE_FILE`
(test mode — appends JSON lines to a file; **never set it in
production**), the **Zoho Mail API** (below), SMTP (below that), or
`none` (reset requests are then only logged server-side).

**Zoho Mail API mode: BUILT.** Render's free tier blocks outbound SMTP
ports 25/465/587, so the SMTP mode below can never connect there — the
production logs proved it (`SMTP failed at stage=connect … timed out`).
The Zoho API mode is the HTTPS route around that block: when
`ZOHO_CLIENT_ID` and `ZOHO_CLIENT_SECRET` are set and a refresh token
exists — from the `ZOHO_REFRESH_TOKEN` env var, or one stored
server-side by the one-time OAuth exchange endpoint (checklist step 3
below) — `sendMail` exchanges the refresh token for an access token
(cached in memory), resolves the mail account that owns `MAIL_FROM`
(`ZOHO_MAIL_ACCOUNT_ID` overrides the lookup), and POSTs the message to
Zoho's Mail REST API — all over port 443, which the free tier does not
block. Failures are diagnosed by stage (`token` / `account` / `send`)
in the same one-line log style as SMTP, and never break the request
path. This makes reset, verification and notification email send on
the current free service; SMTP remains wired as the fallback once the
paid plan makes its ports reachable.

**Go-live checklist (Zoho Mail API — the mode that works on Render Free):**
1. In the Zoho API Console (api-console.zoho.com), create a **Self
   Client** for the MatchWork account and note its **Client ID** and
   **Client Secret**.
2. In the Render dashboard, set the env vars (names are already
   declared in `server/render.yaml`): `ZOHO_CLIENT_ID` and
   `ZOHO_CLIENT_SECRET` (and `MAIL_FROM`, already set), and let the
   service redeploy. `ZOHO_MAIL_ACCOUNT_ID` is optional — leave it
   unset and the account owning `MAIL_FROM` is discovered
   automatically.
3. Get the **refresh token** (it does not expire; guard it like a
   password). Zoho's console generates a one-time authorization code
   but offers no UI to exchange it, so the server does the exchange
   itself — it already holds the client id/secret from step 2, and the
   owner only ever handles the short-lived single-use code:
   - In the console, Generate Code for the Self Client with the scopes
     `ZohoMail.accounts.READ` and `ZohoMail.messages.CREATE`.
   - While logged in as the owner admin, POST the code to
     `POST /api/admin/zoho/exchange` with JSON body `{"code": "…"}`.
     The server exchanges it at Zoho's token endpoint, persists the
     refresh token in the data store (`settings.zohoRefreshToken`),
     and answers only `{ ok: true }` — the token is never returned by
     any endpoint, and boot wiring reloads it on every restart, so no
     `ZOHO_REFRESH_TOKEN` env var is needed on this path.
   - **Alternative:** exchange the code by hand (curl/Postman against
     `https://accounts.zoho.com/oauth/v2/token`, `grant_type=
     authorization_code`) and set the resulting token as the
     `ZOHO_REFRESH_TOKEN` env var on Render instead. The env var takes
     precedence over the stored token when both exist.
4. Test on the live site: request a password reset for a real account,
   confirm the email arrives (check spam the first time), and complete
   the reset from the link. The Render logs should show no
   `[mail] Zoho API failed` line.

**Go-live checklist (Zoho SMTP fallback — needs the paid Render plan):**
1. Make sure `no-reply@matchwork.co.ke` exists as a Zoho mailbox and
   that the domain's MX/SPF/DKIM records are live (the Zoho domain
   setup).
2. In Zoho, enable **SMTP/IMAP access** for that mailbox (Zoho Mail
   settings / Admin Console), then create an **app password** for
   `no-reply@` (Zoho Accounts → Security → App Passwords) — SMTP login
   uses the app password, not the account password.
3. In the Render dashboard, set the env vars (names are already
   declared in `server/render.yaml`): `SMTP_HOST=smtp.zoho.com`,
   `SMTP_PORT=465`, `SMTP_USER=no-reply@matchwork.co.ke`,
   `SMTP_PASS=<the app password>`, `MAIL_FROM=no-reply@matchwork.co.ke`.
4. Test on the live site: request a password reset for a real account,
   confirm the email arrives (check spam the first time), and complete
   the reset from the link.
5. **Email verification + notifications: BUILT** (on top of the same
   `sendMail`; sending activates exactly when reset email does — the
   Zoho Mail API mode above works on the free plan today, and SMTP
   joins it as a fallback on the paid plan). All of it lives in
   `server/src/notify.js`, fire-and-forget, de-duplicated on the records:
   - **Email verification on register:** registration issues a token
     (SHA-256 hash stored on the seeker, 24-hour expiry — the reset
     pattern) and emails `https://matchwork.co.ke/#verify=<token>`;
     `POST /api/auth/verify-email` consumes it (single-use; invalid and
     expired get one identical 400). Verification is additive — it never
     gates login, matching or applying — and the seeker's "Your data"
     tab shows the verified/unverified state. Note the `#verify=` hash
     is shared with the phone identity-verification links: api.js tells
     them apart server-side (the phone endpoint validates without
     consuming and 410s a known link; only a 404 hands the token to the
     email endpoint).
   - **New-match notifications:** the seeker's matching run
     (`GET /api/seeker/matches`) compares against
     `seeker.notifiedMatchJobIds`; the first run sets the baseline
     silently, later runs email once per newly appearing match. The
     email is count-only — no job titles, no employer names.
   - **Outcome notifications:** the admin approve-outcome step and the
     employer decision endpoint email decided outcomes only
     (Shortlisted, Selected / Passed, Waitlisted, Not Selected,
     Closed), de-duplicated by `app.lastOutcomeNotified`; the admin
     release action emails once per release
     (`rel.releaseNotifiedAt`). Outcome/release emails name the role
     title, never the employer's name.

## 5. Video/audio interview storage + capture storage
- **Credentials/spend needed:** object storage bucket (S3 / Cloudflare R2 /
  Backblaze B2) — `MEDIA_STORAGE_BUCKET`, `MEDIA_STORAGE_ACCESS_KEY`
  (+ secret), and a retention policy decision (how long recordings and ID
  captures are kept, who can view them — privacy/legal review advised,
  these are biometric-adjacent data).
- **Then:** implement `mediaStorage.put()` (signed upload URLs), store
  `mediaRef`s on Part 2 answers, and give employers playback of released
  candidates' recordings.

## 6. Real CV parsing (PDF/DOCX)
- **Decision needed:** approve adding a parser dependency (e.g.
  `pdf-parse` / `mammoth`) or an external parsing API — the fix branch
  deliberately added none. Until then the UI honestly states PDF/DOCX CVs
  are stored by file name only and only .txt/.md contents are read.
- **Then:** add an upload endpoint, extract text server-side into
  `profile.cvText`, and feed it to matching.

## 7. Operational decisions (no code blocked, just choices)
- **Admin review queue:** `pending_review` verifications need a named
  person/process checking them, and an SLA — decide who.
- **Session/rate-limit scale:** the in-memory rate limiter and 7-day
  session expiry are per-instance; if Render is scaled to >1 instance,
  move both to the database/Redis.
- **Demo hygiene:** the GitHub Pages demo still stores demo passwords in
  browser localStorage (labelled demo-only). Decide whether to keep the
  public demo at all once the server edition is the real product.

## 8. Contract jobs (built Dec 9, 2026 — fee rules for the admin)

Roles can be **Permanent** (the default) or **Contract** (fixed term,
with a length in months and a renewable flag). Employers choose on the
intake/edit form, the admin can set it on the backend job form, match
cards show the type ("Contract · 6 months · Renewable"), and seekers
can restrict matching to permanent-only or contract-only in their
profile (default: both kinds).

**Contract pay-per-hire** (`server/src/money.js`) is a share of the
tier's permanent fee, by contract length — the same bands apply to
the special hire fees (social work, internship placements);
volunteering stays free, the interview fee never changes with job
type, and subscriptions count contract roles exactly like permanent
ones:

| Contract length | Share | Entry (12,000) | Professional (30,000) | Specialist (65,000) |
|---|---|---|---|---|
| Up to 6 months | 50% | 6,000 | 15,000 | 32,500 |
| 7–12 months | 75% | 9,000 | 22,500 | 48,750 |
| Over 12 months | 100% | 12,000 | 30,000 | 65,000 |

- **Conversion:** taking a contract hire on permanently costs only the
  difference between the permanent fee and the contract fee already
  paid (`conversionFee` / `conversionFeeFor` / `conversionBalance`,
  floored at 0). There is deliberately **no in-app conversion button**:
  hire fees are recorded by the admin in the Payments ledger (the
  employer's "taking" decision never auto-charges), so record a
  conversion the same way — a Payments entry for the balance amount.
- **Extension:** extending a contract into a higher band costs the
  step-up difference (`extensionFee` / `extensionAmount`); extending
  within the same band costs nothing. Record it in the Payments
  ledger the same way.
- A contract role submitted without a length is rejected on the
  employer routes; the admin form defaults the length to 6 months.
  In `money.js`, a missing/invalid length prices at the full fee.
