# Publication Checklist & Manifest (Phase 11B → Remote GitHub)

Use this checklist as the final gate before initializing local Git, pushing to private GitHub (`wedding-management-platform`), and flipping visibility to public.

---

## 1. Publication Gate Checklist

### Code, Tests & Build Integrity
- [x] Full automated regression suite passing (`616 / 616` total: `76` frontend Vitest, `75` Worker unit, `7` real `workerd` runtime, `410` PostgreSQL `pgTAP`, `48` real integration + Mailpit) — verified after `hono@4.13.28` patch.
- [x] Zero TypeScript errors (`npm run typecheck`).
- [x] Zero ESLint errors (`npm run lint`).
- [x] Zero circular dependencies (`npm run check:cycles`).
- [x] Production bundle isolation passing (`npm run verify:prod-bundle`: `0` source maps, `0` forbidden demo/mock markers).
- [x] Standalone demo build passing (`npm run build:demo`).
- [x] Cloudflare Worker bundle dry-run passing (`npx wrangler deploy --dry-run`).
- [x] Isolated fresh-cache `npm ci` reproducibility verification + live standalone demo check completed.
- [x] Desktop (`1440×900`), mobile (`390×844`), and small mobile (`320×568`) visual verification completed.
- [x] Representative real API-backed workflow verification completed against local Supabase/Worker/Mailpit.

### Security & Privacy Hygiene
- [x] `npm audit` and `npm audit --omit=dev` both report **`0` vulnerabilities** (`hono@4.13.23` → `4.13.28` resolving `GHSA-fchq-xxfc-3c5m`).
- [x] Zero real credentials, private keys, personal emails, or user-specific local filesystem paths across intended publishable text files.
- [x] Zero PII, GPS tags, or local paths in media metadata (`231` publishable media/SVG/screenshot files + `30` local `assets-source/` files checked); C2PA provenance metadata intentionally preserved.
- [x] `.gitignore` excludes `.dev.vars`, `.env`, `.env.local`, `.env.development.local`, `assets-source/`, `supabase/.temp/`, `supabase/.branches/`, `.wrangler/`, `*.log`, `*.bak`, `*.tmp`, editor folders, and coverage/trace outputs.
- [x] `SECURITY.md` specifies GitHub Private Vulnerability Reporting with zero personal email address.
- [x] `.github/workflows/ci.yml` uses least-privilege permissions, 40-char pinned commit SHAs, zero `pull_request_target`, and zero production secrets.
- [x] `.github/dependabot.yml`, issue templates, PR template, and `CONTRIBUTING.md` ready.
- [x] Repository licensing decision recorded (**All Rights Reserved** for original protectable materials; third-party licenses preserved).

### Owner Decisions / Info Confirmed & Next Actions
- [x] **AI generation provider(s) confirmed (`SEC-PUB-01` Resolved):** Google Flow (28 image masters + `envelope-opening.mp4` video) and Anthropic Claude (9 editorial SVGs + `public/favicon.svg`); provider terms documented in [ASSET_LICENSES.md](ASSET_LICENSES.md).
- [x] **GitHub author identity confirmed:** `Elyrub Reyes` (`241478855+reyeselyrub@users.noreply.github.com`), configured **locally only** for this repository (global config untouched).
- [x] **Local Git (`main`), final staged-file secret scan & initial commit authorized.**
- [ ] **Create private GitHub repository `reyeselyrub/wedding-management-platform`**, push `main`, verify remote GitHub Actions CI passes on `ubuntu-latest`, enable Private Vulnerability Reporting + Dependabot + Secret Scanning + branch protection.
- [ ] **Explicit owner approval required before flipping Private → Public or deploying the optional hosted Cloudflare Pages demo.**

### Explicitly Deferred Beyond Phase 11
- [ ] **Phase 7B:** Hosted Resend account, verified sending domain (SPF/DKIM/DMARC), production Cron Trigger, and real inbox delivery.
- [ ] **Commercial Launch:** Distributed edge rate limiting, hosted Supabase + Cloudflare Workers production deployment, and manual assistive-tech (NVDA/JAWS/VoiceOver) QA pass.

---

## 2. Publication Manifest

| Path / Directory | Files | Approx. Size | Proposed Git Status | Provenance / License Status |
| :--- | :---: | :---: | :---: | :--- |
| Root configs, docs & templates (`.github/`, `.env*.example`, `.env.demo`, `.dev.vars.example`, `package*.json`, `*.md`, `vite*`, `vitest*`, `wrangler*`, `tsconfig*`, `eslint*`, `.gitignore`, `.gitattributes`) | ~56 | ~0.78 MB | **Include** | Owner-authored (**All Rights Reserved**; `hono@4.13.28` patched) |
| `src/` (excluding `src/assets/approved/`) | 217 | ~1.07 MB | **Include** | Owner-authored (**All Rights Reserved**) |
| `src/assets/approved/` | 9 SVGs | 0.63 MB | **Include** | **Anthropic Claude** (owner-confirmed AI-generated SVGs; C2PA preserved) |
| `worker/` | 105 | 1.25 MB | **Include** | Owner-authored (**All Rights Reserved**) |
| `supabase/` (migrations, seeds, templates, `pgTAP`, `config.jsonc`) | 32 | 0.68 MB | **Include** | Owner-authored (fictional `@example.*` seeds only) |
| `scripts/` | 11 | 0.05 MB | **Include** | Owner-authored |
| `tests/` | 11 | 0.06 MB | **Include** | Owner-authored |
| `docs/samples/` | 2 CSVs | < 0.01 MB | **Include** | Cleared (owner-created fictional CSVs) |
| `docs/screenshots/` | 6 PNGs | 1.60 MB | **Include** | `0` PNG metadata chunks; `01`–`02` reflect AI-generated website imagery; `03`–`06` dashboard UI |
| `public/favicon.svg`, `public/robots.txt`, `public/_headers` | 3 | < 0.01 MB | **Include** | **Anthropic Claude** favicon (C2PA preserved) + robots + headers |
| `public/media/music/demo-music-box-waltz.mp3` | 1 MP3 | 0.54 MB | **Include** | Cleared (original procedural audio) |
| `public/media/{couple,wedding-party,dress-code,venue,invitation,letter}/` + `wax-seal-*` | 207 | ~13.6 MB | **Include** | **Google Flow** (28 masters → 207 derivatives; `0` PII/GPS; C2PA preserved) |
| `public/media/envelope/envelope-opening.mp4` + `-{start,end}.{jpg,webp}` | 5 | ~1.05 MB | **Include** | **Google Flow** (video + 4 extracted stills; `0` PII/GPS; C2PA preserved) |
| `assets-source/` | 30 | 96.46 MB | **EXCLUDE (`.gitignore`)** | Private local masters only (`0` PII/GPS) |
| `node_modules/`, `dist/`, `.wrangler/`, `supabase/.temp/`, `supabase/.branches/`, `.dev.vars`, `.env.local`, `.env.development.local`, `*.log`, `*.bak`, `*.tmp` | — | — | **EXCLUDE (`.gitignore`)** | Generated / local-only / secret files |
