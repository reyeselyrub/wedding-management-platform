# GitHub Publication Guide (Private-First Phase 11B Plan)

This guide covers the finalized repository metadata, **All Rights Reserved** copyright decision, privacy-safe Git commit setup, private-first push procedure, and hosted standalone demo recommendation for **`wedding-management-platform`**.

> [!IMPORTANT]
> **Preparation Only — Zero Remote Actions Executed Yet:**
> Local Git has **not** been initialized, no commits have been created, no remote repository exists, and nothing has been pushed or deployed. Execute the steps below **only** after confirming the remaining owner items in Section 2.

---

## 1. Finalized GitHub Repository Metadata

- **Repository Name:** `wedding-management-platform`
- **Description:**
  > A full-stack, multi-tenant wedding management platform featuring personalized digital invitations, RSVP management, guest administration, seating planning, secure authentication, and transactional communications.
- **Topics (16):**
  `react`, `typescript`, `vite`, `supabase`, `postgresql`, `cloudflare-workers`, `full-stack`, `wedding-management`, `wedding-website`, `rsvp`, `portfolio-project`, `responsive-design`, `web-development`, `multi-tenant`, `authentication`, `accessibility`
- **Default Branch:** `main`
- **Social Preview Image:** Capture or reuse a cleared `1280×640` crop of `docs/screenshots/01-wedding-homepage.png` or `03-dashboard-rsvp-tracking.png`.

---

## 2. Repository Licensing Decision (All Rights Reserved)

The project owner has selected an **All Rights Reserved** approach for **original, protectable project code and materials** — **not** MIT, Apache-2.0, GPL, or PolyForm Noncommercial.

Standard usage statement (mirrored in [README.md](README.md)):
> **© 2026 Eva Coding Studio. All Rights Reserved (Original Protectable Materials).**
> This repository is published for portfolio presentation and technical evaluation purposes. No general-purpose license is granted to copy, redistribute, sell, or create derivative works from original, protectable project code, documentation, or design materials for commercial reuse without prior written permission.
> - **Third-party software & fonts** retain their respective open-source licenses ([THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md)).
> - **AI-generated visual assets** remain subject to applicable generation-provider terms and applicable law ([ASSET_LICENSES.md](ASSET_LICENSES.md)).
> - **GitHub Terms of Service** apply to publicly hosted repositories (public visibility does **not** technically prevent downloading, viewing, or forking).

> **Note:** Do not add an open-source `LICENSE` file without explicit owner approval.

---

## 3. Private-First GitHub Publication Procedure (14 Steps)

1. **Confirm asset provenance clarifications (`SEC-PUB-01`):** Provide the AI provider name(s) used for the 28 confirmed AI-generated image masters plus brief origin notes for `envelope-opening.mp4` and `src/assets/approved/*.svg` (see [ASSET_LICENSES.md](ASSET_LICENSES.md)).
2. **Confirm GitHub author identity (privacy-safe):** A personal Gmail address is configured in global Git config on this machine — **do not commit with it**. In GitHub *Settings → Emails*, enable **Keep my email addresses private**, copy `<id>+<username>@users.noreply.github.com`, and configure **locally for this repo only**:

   ```bash
   git init -b main
   git config user.name "<Your Preferred Display Name>"
   git config user.email "<id>+<username>@users.noreply.github.com"
   ```

3. **Confirm the final publication manifest** in [PUBLICATION_CHECKLIST.md](PUBLICATION_CHECKLIST.md) (`assets-source/` stays gitignored locally).
4. **Stage and verify zero sensitive or excluded files:**

   ```bash
   git add .
   git status
   git diff --cached --stat
   ```

   Verify `.dev.vars`, `.env`, `.env.local`, `.env.development.local`, `assets-source/`, `node_modules/`, `dist/`, `.wrangler/`, `supabase/.temp/`, `supabase/.branches/`, and temp logs are **absent**.
5. **Run the final staged-file secret scan** (confirming zero real credentials, personal emails, or local paths).
6. **Create the single honest initial commit** (never backdate or fabricate history):

   ```bash
   git commit -m "chore: initial portfolio repository snapshot"
   ```

7. **Create an empty Private GitHub repository** named `wedding-management-platform` (do **not** auto-initialize README, `.gitignore`, or `LICENSE`).
8. **Add remote and push `main`:**

   ```bash
   git remote add origin https://github.com/<your-username>/wedding-management-platform.git
   git push -u origin main
   ```

9. **Execute GitHub Actions (`CI`)** — Wait for all 3 jobs in `.github/workflows/ci.yml` (`application-quality`, `build-verification`, `database-and-integration`) to run on `ubuntu-latest`.
10. **Review remote CI results** and verify `database-and-integration` passes cleanly against Linux Docker/Supabase.
11. **Enable GitHub security & governance features** (*Settings → Code security*):
    - **Private Vulnerability Reporting** (required to match [SECURITY.md](SECURITY.md) — zero personal email published).
    - **Dependabot alerts** & **Dependabot security updates** (pairs with `.github/dependabot.yml`).
    - **Secret scanning** & **Push protection** (where available for repository visibility/plan).
    - **Branch protection / Ruleset on `main`:** require the 3 CI status checks, block force-pushes and deletions.
12. **Verify documentation, links, screenshots, and repository metadata** (description + 16 topics).
13. **Flip visibility Private → Public** only after explicit owner approval and completed `ASSET_LICENSES.md` notes. *(A private repo is a staging & verification step — not a substitute for redistribution terms.)*
14. **Optionally deploy the credential-free hosted standalone demo** (Section 4 below).

---

## 4. Hosted Standalone Demo Recommendation (`npm run build:demo`)

The standalone demo compiles to a static, credential-free bundle (`dist/`) with **zero** backend, database, email, or secret requirements.

| Host | SPA Deep-Link Routing (`/invite/demo-sophia`, `/dashboard/*`) | Custom Security Headers (`public/_headers`) | Zero-Backend Cost / Fit | Verdict |
| :--- | :--- | :--- | :--- | :---: |
| **Cloudflare Pages** | Native SPA fallback to `dist/index.html` | Native support for `public/_headers` (CSP, HSTS, `X-Frame-Options: DENY`, `no-referrer`, `max-age=604800` on `/media/*`) | Free tier; aligns with Worker architecture | **Recommended** |
| **Netlify** | `_redirects` (`/* /index.html 200`) | Native support for `public/_headers` | Free tier | Good alternative |
| **GitHub Pages** | Needs `404.html` redirect workaround | **Not supported** (no custom CSP / HSTS / `X-Frame-Options` headers) | Free tier | Not recommended |

**Build settings (when ready in a future deployment step — not executed in Phase 11B):**
- Build command: `npm run build:demo`
- Output directory: `dist`
- Required environment variables: **None** (`.env.demo` sets `VITE_APP_MODE=demo`, `VITE_DATA_SOURCE=mock`, `VITE_DEMO_MODE=true`).
- Confirm **strict separation:** Never deploy `npm run build:demo` for a commercial client wedding, and never deploy `npm run build` without real Worker, Supabase, and Phase 7B Resend configuration.
