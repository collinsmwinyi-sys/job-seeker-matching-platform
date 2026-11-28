# MatchWork — Job-Seeker Matching Platform

MatchWork matches **any job seeker, anywhere** to jobs they may not even know exist — based on their profile, CV, and a short introduction interview. There is no job board to browse and no employer area on the site: seekers register, get verified, and are matched behind the scenes.

## How to open it

**Option 1 — GitHub Pages (recommended)**

1. Create a GitHub repository and add `index.html` (and this `README.md`) to it.
2. In the repository, go to **Settings → Pages**.
3. Under "Build and deployment", choose **Deploy from a branch**, select your main branch and the `/ (root)` folder, and save.
4. GitHub will give you a public link like `https://<your-username>.github.io/<repo-name>/` — open it in any browser (phone or computer). Camera verification works best over HTTPS, which GitHub Pages provides.

**Option 2 — Open the file directly**

Download `index.html` and open it in a browser. Everything works except that some browsers restrict camera access for local files, so GitHub Pages is preferred for the live verification steps.

## The seeker flow

1. **Register & complete your profile** — name, email, location (anywhere in the world), field, skills, experience, and desired roles.
2. **Upload a CV** — chosen from your device; the file name is shown, and a preview appears if it's a text file.
3. **Live verification (no uploads)** — Step 1: capture your face live on camera, inside a face guide, with capture/retake. Step 2: choose National ID or Passport and capture it live on camera, holding it up inside a document guide. If the camera is denied or unavailable, a clearly marked fallback lets you continue.
4. **Introduction AI Interview** — a one-time, general, chat-style interview (5 questions, one by one). A local score and summary are generated from your answers, profile, and skills. This interview is **used for matching**, alongside your profile and CV.
5. **Matching** — a matching function scores you against jobs held in the backend (skill overlap + field/role match + keywords from your introduction interview). **Only jobs scoring 50 or above are revealed**, in your private "My Matches" area, each with its score, matched and missing skills, and an Apply button. Jobs below the threshold are never shown, and there is no list of all jobs anywhere on the site.
6. **Apply + job-specific AI interview** — applying to a matched job opens a *separate*, job-tailored AI interview (different from the introduction interview). When you finish it, the application appears under **"My matches & outcomes"** with a colour-coded status.
7. **Outcomes** — application statuses are: Applied → In Review → AI Interview → Shortlisted → final outcome: **Selected / Passed**, **Waitlisted**, or **Not Selected**, then **Closed** — so a seeker always knows where they stand. In this standalone demo, a completed job interview sets the status to "AI Interview Completed / In Review" (labelled as a demo note in the app); in the full platform, employers update the later stages behind the scenes.

## Important notes

- **Standalone demo:** This single-file version (`index.html`, no build step, no server) stores **all data in your own browser using `localStorage`** — profile, CV details, verification captures, interviews, matches, and applications persist on reload on that device/browser, and nothing is sent to any server. Clearing browser data or using the "Reset my data" button removes it.
- The sample backend jobs used for matching live only in the code and are never displayed as a list — that mirrors the real platform, where employers and their jobs are held in a private backend with no employer portal and no public job board on the seeker site.
- The full platform vision adds server-side accounts, real CV parsing, reviewer-approved identity verification, real employer-fed job inventory in the backend, and notifications — this file is an interactive demonstration of that experience.

## Files

- `index.html` — the complete app (HTML, CSS, and JavaScript in one file; Google Fonts is the only external resource).
- `README.md` — this file.
