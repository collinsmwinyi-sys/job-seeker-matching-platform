# MatchWork — Job-Seeker Matching Platform

MatchWork matches **any job seeker, anywhere** to jobs they may not even know exist — based on their profile, CV, and a short introduction interview. There is no job board to browse and no employer area on the site: seekers register an account, verify their identity live, and only then log in and get matched behind the scenes. **Nothing is matched — and no real matches are shown — until after the seeker has registered, verified, logged in, uploaded their CV and answered the profile questions, and completed the Introduction Interview.** The only exception is the homepage showcase of clearly-labelled *example* matches described below, which uses no real data.

## How to open it

**Option 1 — GitHub Pages (recommended)**

1. Create a GitHub repository and add `index.html` (and this `README.md`) to it.
2. In the repository, go to **Settings → Pages**.
3. Under "Build and deployment", choose **Deploy from a branch**, select your main branch and the `/ (root)` folder, and save.
4. GitHub will give you a public link like `https://<your-username>.github.io/<repo-name>/` — open it in any browser (phone or computer). Camera verification works best over HTTPS, which GitHub Pages provides.

**Option 2 — Open the file directly**

Download `index.html` and open it in a browser. Everything works except that some browsers restrict camera access for local files, so GitHub Pages is preferred for the live verification steps.

## Homepage example matches (public showcase)

The public homepage — what a visitor sees before registering or logging in — includes a **"See how matching works — example matches"** section with a few static example match cards. Each card shows an anonymised example seeker (first name and general skill area only — no real user data, no contact information) matched to an illustrative role with a match score, matched-skills reasons, and, where relevant, a Community Impact & Care pathway badge and an internship's Paid/Unpaid label. Every card is clearly marked **"Example"**: these are not real backend jobs presented as a browsable board, and there is still no public job board. A seeker's own matches are private — they appear only in their workspace after they register, verify, log in, upload their CV, answer the profile questions and complete the Introduction Interview. Everything else (real matches, workspace, profile, outcomes, employer interview threads) likewise stays visible only after login.

## The seeker flow — Register → Verify → Log in → CV + Profile → Interview → Matching

The order is fixed and enforced in code: each step unlocks the next, and the workspace stays locked until a seeker is both logged in **and** verified.

1. **Register your account** — full name, email, and a password (typed twice to confirm). In this standalone version the account is stored only in your own browser (`localStorage`); the full platform uses secure, server-side accounts. Registering does **not** log you in — it takes you straight to verification.
2. **Verify FIRST — live verification (no uploads)** — immediately after registering, before logging in. Step 1: capture your face live on camera, inside a face guide, with capture/retake. Step 2: choose National ID or Passport and capture it live on camera, holding it up inside a document guide. If the camera is denied or unavailable, a clearly marked fallback lets you continue. Your verification status is stored on your account, and when it's done the page shows a clear **"Verification done — now log in"** prompt.
3. **Log in** — only verified accounts can log in. If you try to log in with an unverified account, you are sent back to verification first and the workspace does not open. While you're logged out (or unverified), your CV, profile questions, the Introduction Interview, My Matches, and your outcomes are all hidden behind a locked workspace with a clear message ("Verify your identity first" or "Log in to continue", depending on where you are in the order). Your session is remembered in the browser, logging back in returns you to all your saved progress, and **Log out** (in the header, next to your name) locks the workspace again.
4. **Upload your CV + complete your profile** (inside your workspace, once logged in and verified) — answer the profile questions: name, email, location (anywhere in the world), field, skills, experience, and desired roles — and upload a CV from your device (the file name is shown, and a preview appears if it's a text file). The field list includes one umbrella category, **Community Impact & Care — Social Work, Volunteering & Internships** (see below); choosing it reveals pathway checkboxes so you can say which of its three pathways you're open to. Both the CV and the saved profile are required before matching.
5. **Introduction AI Interview (two parts)** — available only inside the workspace, and **used for matching** alongside your profile and CV. **Part 1** is a chat-style conversation: the interviewer asks one question at a time, reacts to each answer, and follows up on what you said and on items from your profile/CV; a local score and summary are generated from the conversation. **Part 2** is a video interview on its own screen, and it is **a conversation too — not a fixed list of questions**: the opener is personalised from your Part 1 conversation and profile/CV, and after each answer you keep, the interviewer reacts briefly and **generates the next question from what you just said** (using the live speech transcript when your browser captures one, or your typed answer), so you never see future questions in advance. A conversation runs to **about 5 exchanges**, then a closing line and the completion state. Each answer is recorded per question — video, audio-only, or typed fallback (the camera/microphone only ever start when you tap **Open camera** for that question) — with its mode, duration, typed text and any transcript stored. Matching requires **both** parts. Neither part is **locked after completion**: a seeker can retake either at any time; a Part 2 retake starts a fresh conversation, a Part 1 retake re-locks Part 2, and retakes replace the previous interview for matching (see "If a seeker is not matched yet" below).
6. **Matching starts** — only after ALL of the above (logged in + verified + CV/profile done + Introduction Interview complete) does matching run. A matching function scores you against jobs held in the backend (skill overlap + field/role match + keywords from your introduction interview). **Only jobs scoring 50 or above are revealed**, in your private "My Matches" area, each with its score, matched and missing skills, and an Apply button. Jobs below the threshold are never shown, and there is no list of all jobs anywhere on the site.
7. **Apply + job-specific AI interview** — applying to a matched job opens a *separate*, job-tailored AI interview (different from the introduction interview). When you finish it, the application appears under **"My matches & outcomes"** with a colour-coded status.
8. **Outcomes** — application statuses are: Applied → In Review → AI Interview → Shortlisted → final outcome: **Selected / Passed**, **Waitlisted**, or **Not Selected**, then **Closed** — so a seeker always knows where they stand. In this standalone demo, a completed job interview sets the status to "AI Interview Completed / In Review" (labelled as a demo note in the app); in the full platform, employers update the later stages behind the scenes.

## If a seeker is not matched yet

Completing every step does not guarantee an immediate match — matching only reveals jobs that score 50 or above, and sometimes none do yet. That state is handled explicitly, never as an empty list:

- **Under-review status** — when a logged-in seeker has finished all steps (verified, CV + profile done, Introduction Interview complete) but currently has no matches, "My Matches" shows a clear panel: *"Not matched yet — your profile is under review. We're still looking for opportunities that fit you. You'll be notified as soon as you're matched."*
- **Notification on being matched** — the site tracks which matches each seeker has already seen (`seenMatches` in the seeker's stored state). When matching turns up matches the seeker hasn't seen yet — for example because a new backend job was added since their last visit — a banner appears in their workspace on log-in: **"Good news — you've been matched!"** with a **View my matches** button. Viewing the matches records them as seen and clears the banner, so it doesn't nag on every visit. The **Check for new matches now** button in "My Matches" runs the same check on demand.
- **The keep-improving loop** — the under-review panel (and a matching note in the profile area) tells the seeker how to improve their chances of being matched to more opportunities, with working actions:
  - **Update your CV** — replace the uploaded CV at any time; matching re-runs straight away with the new file.
  - **Retake your AI interview** — the Introduction Interview can be retaken whenever the seeker wants (from the panel, the profile area, or the interview section). A retake **replaces** the previous interview — its answers and score are discarded — and when the retaken interview is finished, matching recomputes from the latest one.
  - **Add more details** — edit the profile at any time (more skills, desired roles, experience, pathways); saving the profile re-runs matching immediately when all steps are complete.

## Umbrella category: Community Impact & Care (Social Work, Volunteering & Internships)

Social work, volunteering, and internships live together in **one umbrella category** on MatchWork — **Community Impact & Care**, subtitled *Social Work, Volunteering & Internships* — not three separate categories. It is a single option in the profile field dropdown, labelled **"Community Impact & Care — Social Work, Volunteering & Internships"**, with **three pathways inside the one category**:

1. **Social Work — Professional Care** — paid roles: social worker, case worker, community support, counsellor. Match cards label these **Paid role**.
2. **Volunteering — Give Your Time** — unpaid roles: outreach volunteer, youth mentor, charity/event volunteer. Match cards label these **Volunteer role**.
3. **Internships — Learn & Launch** — trainee roles: NGO intern, social services intern, programme intern. Match cards label these **Internship**, plus a pay label — **Paid internship** (with stipend) or **Unpaid internship** (no salary) — because internships in this pathway, like everywhere on MatchWork, come in both forms (see "Internships: paid and unpaid" below).

When a seeker chooses this category in their profile, **pathway checkboxes** appear so they can tick which pathways they're open to — any or all of them (all three are ticked by default), saved with their profile.

Seekers can be matched into the category by choosing it as their field, by listing related skills (e.g. social work, community support, case support, volunteering, community outreach, mentoring, youth work), or by naming related desired roles — terms like **social worker**, **volunteer**, **intern**, and **internship** all match. The pathways are cross-matched, not siloed: **shared impact skills — empathy, community, mentoring, case support, communication — count across all three pathways** under the same ≥50 matching logic, so a seeker with mentoring skills can match a social work role, and a social work seeker can match an internship.

The backend holds opportunities across all three pathways under this one category — for example a community social work assistant role (Social Work pathway), community outreach and youth mentoring volunteer roles (Volunteering pathway), and a social services / NGO programme internship (Internships pathway) — all based in Kenya (Nairobi, Kisumu, Nakuru, Mombasa, and Remote (Kenya) roles). Each opportunity is tagged with its pathway, and when one is revealed in "My Matches" its card shows a **pathway badge with its type label (Paid role / Volunteer role / Internship)**. As with every category, these opportunities are never shown as a list: a seeker only ever sees an individual opportunity if the matching system scores it 50 or above for them.

## Internships: paid and unpaid — always labelled

Internships come in **paid and unpaid** forms, and MatchWork treats that difference as essential information — never a surprise after applying. Every internship in the hidden backend dataset carries a `pay` field — `{kind: "paid", label: "Paid internship", detail: "KES 30,000/month stipend"}` or `{kind: "unpaid", label: "Unpaid internship", detail: "Training, mentoring & certificate — no salary"}` — and both kinds exist across fields:

- **Paid:** Software Development Intern (Technology, KES 30,000/month stipend), Marketing Intern (Marketing, KES 25,000/month stipend), and Community Programmes Intern inside Community Impact & Care (KES 20,000/month stipend).
- **Unpaid:** Social Services Intern — NGO Programme inside Community Impact & Care (Nairobi; training, mentoring & certificate — no salary), and Design Intern (Nairobi; training, mentoring & portfolio reviews — no salary).

**Labels on match cards:** when an internship is revealed as a match, its card shows the pay label prominently before the seeker applies — **"Paid internship — KES … stipend"** in green, or **"Unpaid internship — training & experience, no salary"** for unpaid roles. For Community Impact & Care internships, the pay label appears next to the pathway badge and its "Internship" type label.

**Seeker preference:** the profile includes an **internship pay preference** — "Paid internships only" or "Paid or unpaid internships" (the default). It is saved with the profile (`internPayPref`) and respected by matching: a seeker who chooses **Paid internships only** is never shown an unpaid internship, however well it would otherwise score; a seeker open to both can be matched to paid and unpaid internships alike, each clearly labelled. All internships match under the same ≥50 logic, via intern/internship/trainee desired roles, field, skills, and introduction-interview keywords.

## Work modes: Remote, Hybrid and On-site

Every opportunity carries a **work mode** — `work_mode: "remote" | "hybrid" | "onsite"` — because where the work happens matters as much as what it is:

- **The dataset:** all 18 built-in backend jobs have a realistic mode — software, design and support roles are Remote or Hybrid; retail, hospitality, healthcare, care and community roles are mostly On-site; some office roles (marketing, finance) are Hybrid. Remote jobs are not tied to a seeker's city; Hybrid and On-site jobs are tied to their stated location.
- **Set in two places:** the owner picks the mode in the **admin job add/edit form** (a Work mode select; the admin jobs table shows it), and employers pick it in the **employer invite-link intake form**. Either way it flows into the same backend job record and the same matching.
- **Seeker preference:** the profile asks **"Work modes I'm open to"** — Remote / Hybrid / On-site checkboxes, any combination, all three ticked by default — saved as `workModes` on the profile and editable at any time (edits re-run matching, like any other profile change). Profiles saved before work modes existed are treated as open to all three.
- **Matching rule:** if a job's mode is **not** among the seeker's chosen modes, the job is excluded from that seeker's matches entirely (the same exclusion applies on the employer/admin side when counting an invite job's matched candidates). If it **is** among their modes, the match reasons include **"Work mode fits your preference."**
- **Badges:** every match card, the homepage example-match cards, application cards, and the admin/employer candidate views show a clear mode badge next to the location — **🌐 Remote**, **🔀 Hybrid**, **🏢 On-site** (icon plus text label). Internship Paid/Unpaid labels and Community Impact & Care pathway badges are unchanged.

## Themes

Use the **Theme picker in the header** (top right) to switch the look of the site instantly — no reload needed:

- **Indigo — Modern** (default): polished indigo/violet gradients.
- **Emerald**: fresh green.
- **Royal Purple**: deep violet with a magenta accent.
- **Sunset**: warm orange-to-rose gradients.
- **Midnight — Dark**: a full dark theme for low-light use.

Themes are built on CSS variables, so every part of the site (hero, buttons, cards, badges, chats, forms) recolours together with a smooth transition, gradient buttons and hero, and a subtle lift when you hover over cards. Your chosen theme is saved in your browser (`localStorage`) and is applied automatically on your next visit — it even survives resetting your MatchWork profile data.

## Owner admin backend

The site has a **private owner admin backend** — the place where the backend jobs and employers that seekers never see are managed.

**How to reach it:** scroll to the very bottom of the page and click the discreet **Admin** link in the footer. There is deliberately no Admin item in the navigation and nothing that points seekers to it, and the admin log-in is completely separate from the job-seeker log-in.

**First-time setup:** the first time you open it, you are asked to **set up admin access** — create your own admin password (typed twice, minimum 8 characters). Only a SHA-256 hash of the password is stored in the browser (`localStorage`), never the password itself. On every later visit, the Admin link asks for that password; a wrong password is rejected. Use **Admin log out** in the panel to end the admin session (it is separate from any seeker session, and logging in as admin does not log you in as a seeker, or vice versa).

**What the admin panel manages:**

- **Backend Jobs & Employers** — a full table of *every* backend job (title, employer/company, location, field, Community Impact & Care pathway, internship pay label — Paid/Unpaid plus the stipend/training detail — and Open/Closed status). The owner can **add** a new job (including its field, pathway, skills, roles, keywords, and internship pay kind + detail), **edit** a job, **close/reopen** a job, and **delete** a job. The built-in jobs are the defaults; owner changes are saved as an override list in `localStorage`, and matching always uses the effective list — **Closed and deleted jobs never match**, and seekers still only ever see a job if it matches them at 50 or above. A **Reset backend jobs to defaults** button discards the override and restores the built-in list.
- **Seekers** — the seeker account and profile stored in this browser: name, email, verified status, whether the profile, CV and Introduction Interview are done, their matched jobs, and their applications with statuses.
- **Applications & Outcomes** — for each application, the owner can set the outcome: **In Review, Shortlisted, Selected / Passed, Waitlisted, Not Selected,** or **Closed**. The choice is saved to the same record the seeker reads, so the seeker's "My matches & outcomes" shows the new outcome on reload.

**Privacy rule:** the full backend jobs list renders *only* inside the admin panel after admin log-in. Nothing from the admin backend appears anywhere in the seeker experience.

**Browser-local demo limitation:** because this standalone version keeps everything in the browser, the admin panel shows and manages only the data stored in *this* browser (one seeker's demo data, plus the backend job list) — it is labelled as such in the panel. In the full platform, the same owner admin would show every employer, job, seeker and application across the whole system. Note that the seeker-side "Reset my data" button does not erase the admin password or the backend-jobs override; those live under their own storage keys (`matchwork_admin_v1`, `matchwork_jobs_override_v1`).

## One login per browser

An admin, a staff member and a job seeker can **never be signed in at the same time in the same browser**. A single active-login record is the source of truth: every successful login (seeker, staff, or Overall Admin) first signs out any other role's session in that browser and shows a plain-language notice explaining what was signed out and why (*"Only one login can be active in a browser at a time — for the other login, use a different browser or a different device."*). Logging out releases the claim. If stored state from an older version ever holds more than one role's session, the next page load repairs it by keeping only the most recent login. The different roles are expected to use different browsers or different devices at the same time.

## Employer invite link

Employers never get an account and never see the website. Instead, the admin sends each employer **one unique invite link** — generated in the admin panel's **Employer Invites** section (enter the employer name and contact email, then copy the link; it is the site URL plus `#employer=<token>`, hash-based so it works on GitHub Pages). That single link carries the employer's whole journey, and it only ever shows that employer's own record:

1. **Intake** — the link opens a standalone employer page (the seeker site is hidden entirely) with a form: company name, contact person, contact email, and one job — title, location, field (including the Community Impact & Care umbrella and its pathway), skills, roles, keywords, and, for internships, whether it is **Paid** (with stipend detail) or **Unpaid**. The submitted job joins the backend job list used for matching.
2. **Awaiting confirmation** — after submitting, the same link becomes a status page: *"Details received — awaiting admin confirmation."* No candidate information of any kind is shown.
3. **Admin approves → counts only** — once the admin approves the employer in the admin panel, matching runs (the same scoring used for seekers, against the seekers stored in this browser). The employer's page shows only **how many candidates matched** — no names, no profiles, no contact details — plus the rule that an **interview fee is required per candidate** they wish to interview.
4. **Interview-fee gate + release** — in the admin panel, the admin marks the interview fee **PAID** for a specific matched candidate and then **releases** that candidate (release is refused before the fee is marked paid). Only then does the candidate appear on the employer's page: profile summary, verified status, skills, CV presence, introduction summary and match score — **never their contact email or phone**.
5. **Interview inside the platform** — the employer clicks **Interview** and a chat thread opens, inside the platform, through the same link. The candidate sees the same thread as **"Employer interview"** in their own "My matches & outcomes" area and replies there; both sides read and write the same stored thread.
6. **Decision** — after interviewing, the employer clicks **"We are taking them"** or **"Not taking them"**. That sets the outcome the seeker sees (**Selected / Passed** or **Not Selected**, with a note that contact release is subject to admin handover confirmation).
7. **Handover** — the candidate's contact email is revealed on the employer's page **only after** the employer has decided "taking them" **and** the admin clicks **Confirm handover** in the admin panel. That official handover is the only moment contact details are ever exchanged.

**Editing job details — always with admin approval.** The employer can change their company and job details at any time from the same link (**Edit job details**, form pre-filled with the current details). If the admin has **not yet approved** them, saving simply updates the pending submission — it still awaits the same initial approval. If they are **already approved**, saving creates a **pending revision**: the approved details stay live and matching keeps using them, the employer's page shows *"Your edited details are with the admin for approval — your current approved details stay in use until the edit is approved"*, and in the admin panel the revision appears as a field-by-field **old value → new value** diff with **Approve edit** / **Reject edit**. Approving applies the edit and re-runs matching on the new details; rejecting discards it and the employer's page shows *"Your last edit was not approved — your previous details remain in use"*, with the option to edit again. Editing again while a revision is pending replaces that revision — revisions never stack.

**"Your matches" — the same link, checked over time.** The employer's page has a clearly labelled **Your matches** section that reflects the current state every time the link is opened — anonymous match counts before release, released candidates after fee + release — with the copy *"Bookmark this link — your matches appear here as matching runs… Come back to this same link any time to check for new matches: there is no separate matches page and no login."*

**Video interview answers on the employer's page.** A released candidate's card includes a **Video interview answers** block listing each of their Part 2 answers with the question that was actually asked (Part 2 is conversational, so questions differ per candidate), how it was answered (Video / Audio only / Typed) and its duration. A playable player is rendered **only** when the recording was made in that same browser (in this standalone demo, recordings live only in the browser session that made them); sample candidates are labelled honestly as samples with no player, and typed answers show their text. Nothing of this is visible before the fee + release step.

**First-open routing.** The employer link renders correctly on **first open** — including when it is pasted or clicked in a tab where the site is already open. A hash router keeps the page in sync with `#employer=<token>` at load, on hash changes, and on back/forward cache restores; clearing the hash returns to the normal site.

**Anti-bypass chat rules (the interview chat is filtered):** every interview message — from either side — is scanned before it is delivered. Anything that looks like private contact information is blocked: **email addresses, phone numbers** (including international/local formats and spaced or dashed digit strings), **WhatsApp/social-media handles and names** (WhatsApp, Telegram, Instagram, Facebook, Signal, etc.), **URLs/links**, **payment references** (M-Pesa, PayPal, etc.), and **disguised forms** such as spelled-out numbers ("zero seven two…") or "name at gmail dot com". A blocked message is **never delivered**; a redacted copy is stored where only the admin can see it, the sender gets the warning *"Contact details can't be shared here — all communication stays on the platform"*, and that side's strike count rises. At **3 strikes the chat is paused** and the invite is **flagged for the admin**, who can **unblock** the chat or **revoke/freeze the employer's link**. The candidate's account is **never** frozen or punished — blocking applies to the chat and to the employer's access only.

**Admin controls (Employer Invites section):** generate an invite and copy its link; approve a submitted employer; mark the interview fee paid per candidate; release a candidate; unblock a paused chat; confirm the handover; revoke/freeze or restore a link at any time. A revoked, frozen or unknown token shows only *"This link is not active — contact the platform admin."* An employer's token can only ever access its own invite record, its own job, its match counts, its released candidates and its own interview threads — nothing about any other seeker or employer is ever rendered on that page.

**Browser-local demo limitation:** invites are stored in `localStorage` (`matchwork_invites_v1`), so in this standalone version the admin, the employer link and the candidate all operate on the data in the *same browser* — that is how the demo lets you walk the whole journey on one machine. In the full platform, the same flow runs server-side: the admin generates the link from the real backend, the employer opens it on their own device, and candidates are real matched seekers.

## Important notes

- **Standalone demo:** This single-file version (`index.html`, no build step, no server) stores **all data in your own browser using `localStorage`** — your account (name, email, password) and login session, profile, CV details, verification captures, interviews, matches, and applications persist on reload on that device/browser, and nothing is sent to any server. Because the password is stored in the browser for this demo, don't reuse a password you use anywhere else; the full platform uses secure server-side accounts. Clearing browser data or using the "Reset my data" button removes everything, including the account.
- The sample backend jobs used for matching start as defaults in the code and are never displayed as a list to seekers — the only place the full list appears is the private owner admin backend (see above), where the owner can add, edit, close and delete jobs. That mirrors the real platform, where employers and their jobs are held in a private backend with no employer portal and no public job board on the seeker site.
- **The built-in dataset is 18 Kenya-based sample jobs for demonstration** — regular roles across retail, hospitality, customer support, technology, finance, healthcare, logistics, education and culinary; Community Impact & Care roles (social work, community outreach and youth mentoring volunteering); and five internships (paid and unpaid, with KES stipends) — located in Nairobi, Mombasa, Kisumu, Nakuru, Eldoret, Thika, Diani, or Remote (Kenya), with generic employer descriptors rather than real company names.
- The full platform vision adds server-side accounts, real CV parsing, reviewer-approved identity verification, real employer-fed job inventory in the backend, and notifications — this file is an interactive demonstration of that experience.

## Files

- `index.html` — the complete app (HTML, CSS, and JavaScript in one file; Google Fonts is the only external resource).
- `README.md` — this file.
