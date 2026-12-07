# MatchWork — follow-ups that need credentials, spend, or a decision

These items from the code review **cannot** be completed in code alone.
Each lists exactly what is needed. Until then, `server/src/integrations.js`
contains env-gated stubs for the external providers: when unconfigured
they return `{ ok: false, configured: false, error: 'not configured' }`
and **never fake success**.

## 1. Real face-match verification (highest trust priority)
- **Decision needed:** choose a provider (e.g. AWS Rekognition Face
  Comparison, Azure Face, or a regional KYC vendor) and its pricing plan.
- **Credentials needed:** provider API key/secret (`FACE_MATCH_API_KEY`,
  `FACE_MATCH_API_URL`), plus object storage for captures (item 5).
- **Then:** implement `faceMatch.compare()` in
  `server/src/integrations.js`; wire it into `POST /api/seeker/verification`
  and `POST /api/verify/:token` so a match → `verified`, a clear mismatch →
  retry, and an unclear result → `pending_review` for admin decision.
  (Fallback captures already land in `pending_review` as of the fix branch.)

## 2. M-Pesa Daraja payments (replace manual interview-fee confirmation)
- **Credentials needed:** Safaricom Daraja app — consumer key/secret
  (`MPESA_CONSUMER_KEY`, `MPESA_CONSUMER_SECRET`), business shortcode
  (`MPESA_SHORTCODE`), Lipa Na M-Pesa passkey (`MPESA_PASSKEY`), and a
  public HTTPS callback URL (the Render service URL works).
- **Decision needed:** confirm the fee amounts stay KES 2,500 regular /
  1,300 Community Impact & Care / 0 volunteering.
- **Then:** implement `payments.stkPush()`; mark fees paid **only** from a
  verified Daraja callback, never from a client post.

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
