# MatchWork — Job-Seeker Matching Platform

MatchWork matches **any job seeker, anywhere** to jobs they may not even know exist — based on their profile, CV, and a short introduction interview. There is no job board to browse and no employer area on the site: seekers register an account, verify their identity live, and only then log in and get matched behind the scenes. **Nothing is matched — and no matches are shown — until after the seeker has registered, verified, logged in, uploaded their CV and answered the profile questions, and completed the Introduction Interview.**

## How to open it

**Option 1 — GitHub Pages (recommended)**

1. Create a GitHub repository and add `index.html` (and this `README.md`) to it.
2. In the repository, go to **Settings → Pages**.
3. Under "Build and deployment", choose **Deploy from a branch**, select your main branch and the `/ (root)` folder, and save.
4. GitHub will give you a public link like `https://<your-username>.github.io/<repo-name>/` — open it in any browser (phone or computer). Camera verification works best over HTTPS, which GitHub Pages provides.

**Option 2 — Open the file directly**

Download `index.html` and open it in a browser. Everything works except that some browsers restrict camera access for local files, so GitHub Pages is preferred for the live verification steps.

## The seeker flow — Register → Verify → Log in → CV + Profile → Interview → Matching

The order is fixed and enforced in code: each step unlocks the next, and the workspace stays locked until a seeker is both logged in **and** verified.

1. **Register your account** — full name, email, and a password (typed twice to confirm). In this standalone version the account is stored only in your own browser (`localStorage`); the full platform uses secure, server-side accounts. Registering does **not** log you in — it takes you straight to verification.
2. **Verify FIRST — live verification (no uploads)** — immediately after registering, before logging in. Step 1: capture your face live on camera, inside a face guide, with capture/retake. Step 2: choose National ID or Passport and capture it live on camera, holding it up inside a document guide. If the camera is denied or unavailable, a clearly marked fallback lets you continue. Your verification status is stored on your account, and when it's done the page shows a clear **"Verification done — now log in"** prompt.
3. **Log in** — only verified accounts can log in. If you try to log in with an unverified account, you are sent back to verification first and the workspace does not open. While you're logged out (or unverified), your CV, profile questions, the Introduction Interview, My Matches, and your outcomes are all hidden behind a locked workspace with a clear message ("Verify your identity first" or "Log in to continue", depending on where you are in the order). Your session is remembered in the browser, logging back in returns you to all your saved progress, and **Log out** (in the header, next to your name) locks the workspace again.
4. **Upload your CV + complete your profile** (inside your workspace, once logged in and verified) — answer the profile questions: name, email, location (anywhere in the world), field, skills, experience, and desired roles — and upload a CV from your device (the file name is shown, and a preview appears if it's a text file). The field list includes one umbrella category, **Community Impact & Care — Social Work, Volunteering & Internships** (see below); choosing it reveals pathway checkboxes so you can say which of its three pathways you're open to. Both the CV and the saved profile are required before matching.
5. **Introduction AI Interview** — a one-time, general, chat-style interview (5 questions, one by one), available only inside the workspace. A local score and summary are generated from your answers, profile, and skills. This interview is **used for matching**, alongside your profile and CV.
6. **Matching starts** — only after ALL of the above (logged in + verified + CV/profile done + Introduction Interview complete) does matching run. A matching function scores you against jobs held in the backend (skill overlap + field/role match + keywords from your introduction interview). **Only jobs scoring 50 or above are revealed**, in your private "My Matches" area, each with its score, matched and missing skills, and an Apply button. Jobs below the threshold are never shown, and there is no list of all jobs anywhere on the site.
7. **Apply + job-specific AI interview** — applying to a matched job opens a *separate*, job-tailored AI interview (different from the introduction interview). When you finish it, the application appears under **"My matches & outcomes"** with a colour-coded status.
8. **Outcomes** — application statuses are: Applied → In Review → AI Interview → Shortlisted → final outcome: **Selected / Passed**, **Waitlisted**, or **Not Selected**, then **Closed** — so a seeker always knows where they stand. In this standalone demo, a completed job interview sets the status to "AI Interview Completed / In Review" (labelled as a demo note in the app); in the full platform, employers update the later stages behind the scenes.

## Umbrella category: Community Impact & Care (Social Work, Volunteering & Internships)

Social work, volunteering, and internships live together in **one umbrella category** on MatchWork — **Community Impact & Care**, subtitled *Social Work, Volunteering & Internships* — not three separate categories. It is a single option in the profile field dropdown, labelled **"Community Impact & Care — Social Work, Volunteering & Internships"**, with **three pathways inside the one category**:

1. **Social Work — Professional Care** — paid roles: social worker, case worker, community support, counsellor. Match cards label these **Paid role**.
2. **Volunteering — Give Your Time** — unpaid roles: outreach volunteer, youth mentor, charity/event volunteer. Match cards label these **Volunteer role**.
3. **Internships — Learn & Launch** — trainee roles: NGO intern, social services intern, programme intern. Match cards label these **Internship**, plus a pay label — **Paid internship** (with stipend) or **Unpaid internship** (no salary) — because internships in this pathway, like everywhere on MatchWork, come in both forms (see "Internships: paid and unpaid" below).

When a seeker chooses this category in their profile, **pathway checkboxes** appear so they can tick which pathways they're open to — any or all of them (all three are ticked by default), saved with their profile.

Seekers can be matched into the category by choosing it as their field, by listing related skills (e.g. social work, community support, case support, volunteering, community outreach, mentoring, youth work), or by naming related desired roles — terms like **social worker**, **volunteer**, **intern**, and **internship** all match. The pathways are cross-matched, not siloed: **shared impact skills — empathy, community, mentoring, case support, communication — count across all three pathways** under the same ≥50 matching logic, so a seeker with mentoring skills can match a social work role, and a social work seeker can match an internship.

The backend holds opportunities across all three pathways under this one category — for example a community social work assistant role (Social Work pathway), community outreach and youth mentoring volunteer roles (Volunteering pathway), and a social services / NGO programme internship (Internships pathway) — in varied locations worldwide. Each opportunity is tagged with its pathway, and when one is revealed in "My Matches" its card shows a **pathway badge with its type label (Paid role / Volunteer role / Internship)**. As with every category, these opportunities are never shown as a list: a seeker only ever sees an individual opportunity if the matching system scores it 50 or above for them.

## Internships: paid and unpaid — always labelled

Internships come in **paid and unpaid** forms, and MatchWork treats that difference as essential information — never a surprise after applying. Every internship in the hidden backend dataset carries a `pay` field — `{kind: "paid", label: "Paid internship", detail: "$1,200/month stipend"}` or `{kind: "unpaid", label: "Unpaid internship", detail: "Training, mentoring & certificate — no salary"}` — and both kinds exist across fields:

- **Paid:** Software Development Intern (Technology, $1,200/month stipend), Marketing Intern (Marketing, $900/month stipend), and Community Programmes Intern inside Community Impact & Care ($800/month stipend).
- **Unpaid:** Social Services Intern — NGO Programme inside Community Impact & Care (Berlin; training, mentoring & certificate — no salary), and Design Intern (Toronto; training, mentoring & portfolio reviews — no salary).

**Labels on match cards:** when an internship is revealed as a match, its card shows the pay label prominently before the seeker applies — **"Paid internship — $… stipend"** in green, or **"Unpaid internship — training & experience, no salary"** for unpaid roles. For Community Impact & Care internships, the pay label appears next to the pathway badge and its "Internship" type label.

**Seeker preference:** the profile includes an **internship pay preference** — "Paid internships only" or "Paid or unpaid internships" (the default). It is saved with the profile (`internPayPref`) and respected by matching: a seeker who chooses **Paid internships only** is never shown an unpaid internship, however well it would otherwise score; a seeker open to both can be matched to paid and unpaid internships alike, each clearly labelled. All internships match under the same ≥50 logic, via intern/internship/trainee desired roles, field, skills, and introduction-interview keywords.

## Themes

Use the **Theme picker in the header** (top right) to switch the look of the site instantly — no reload needed:

- **Indigo — Modern** (default): polished indigo/violet gradients.
- **Emerald**: fresh green.
- **Royal Purple**: deep violet with a magenta accent.
- **Sunset**: warm orange-to-rose gradients.
- **Midnight — Dark**: a full dark theme for low-light use.

Themes are built on CSS variables, so every part of the site (hero, buttons, cards, badges, chats, forms) recolours together with a smooth transition, gradient buttons and hero, and a subtle lift when you hover over cards. Your chosen theme is saved in your browser (`localStorage`) and is applied automatically on your next visit — it even survives resetting your MatchWork profile data.

## Important notes

- **Standalone demo:** This single-file version (`index.html`, no build step, no server) stores **all data in your own browser using `localStorage`** — your account (name, email, password) and login session, profile, CV details, verification captures, interviews, matches, and applications persist on reload on that device/browser, and nothing is sent to any server. Because the password is stored in the browser for this demo, don't reuse a password you use anywhere else; the full platform uses secure server-side accounts. Clearing browser data or using the "Reset my data" button removes everything, including the account.
- The sample backend jobs used for matching live only in the code and are never displayed as a list — that mirrors the real platform, where employers and their jobs are held in a private backend with no employer portal and no public job board on the seeker site.
- The full platform vision adds server-side accounts, real CV parsing, reviewer-approved identity verification, real employer-fed job inventory in the backend, and notifications — this file is an interactive demonstration of that experience.

## Files

- `index.html` — the complete app (HTML, CSS, and JavaScript in one file; Google Fonts is the only external resource).
- `README.md` — this file.
