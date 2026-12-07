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

## 4. Email sending (verification + match/outcome notifications)
- **Credentials needed:** a transactional email provider account
  (e.g. Resend, SendGrid, Postmark) — `EMAIL_API_KEY` — and a verified
  sending domain/address (`EMAIL_FROM`, requires DNS SPF/DKIM records on
  matchwork.co.ke).
- **Then:** implement `email.send()`; add email verification on register
  and notifications when a match or approved outcome lands (today those
  are in-app only, despite "you'll be notified" copy).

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
