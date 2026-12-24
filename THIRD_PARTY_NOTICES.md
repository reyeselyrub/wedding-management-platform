# Third-Party Software & Asset Notices

This document summarizes the third-party software packages, self-hosted fonts, and notable licensing obligations for the **Alexander & Isabelle** wedding platform (`package-lock.json` snapshot verified during Phase 11A: **545 resolved packages**).

> [!NOTE]
> **Owner-Authored Code:** This notices file covers **third-party dependencies and bundled assets only**. It does **not** alter or override the owner's **All Rights Reserved** notice covering original, protectable application code, documentation, and visual design (see [README.md](README.md) and [GITHUB_PUBLICATION_GUIDE.md](GITHUB_PUBLICATION_GUIDE.md)). Likewise, the All Rights Reserved notice does **not** restrict rights granted to visitors under the third-party licenses listed below.

---

## 1. License Distribution Summary (`package-lock.json`)

| SPDX License Expression | Package Count | Scope | Notes |
| :--- | :---: | :--- | :--- |
| `MIT` | 434 | Prod & Dev | Standard permissive license (e.g., React, Vite, Hono, Zod, Supabase JS, React Router, TypeScript) |
| `Apache-2.0` | 41 | Prod & Dev | Standard permissive license |
| `ISC` | 14 | Prod & Dev | Standard permissive license |
| `LGPL-3.0-or-later` | 10 | Dev only | Optional platform binaries for `sharp` (`@img/sharp-libvips-*`) |
| `BSD-2-Clause` | 11 | Prod & Dev | Standard permissive license |
| `MIT OR Apache-2.0` | 7 | Dev only | Cloudflare Workers tooling (`wrangler`, `@cloudflare/*`) |
| `0BSD` | 6 | Prod & Dev | Standard permissive license |
| `BSD-3-Clause` | 5 | Prod & Dev | Standard permissive license |
| `OFL-1.1` | 4 | **Production** | Self-hosted Fontsource font packages (listed below) |
| `BlueOak-1.0.0` | 4 | Prod & Dev | Permissive model license (`graceful-fs` prod; glob/cache dev) |
| `Apache-2.0 AND LGPL-3.0-or-later` | 3 | Dev only | `@img/sharp-win32-*` native binaries |
| `CC0-1.0` | 2 | Dev only | `@speed-highlight/core`, `language-subtag-registry` |
| `Apache-2.0 AND LGPL-3.0-or-later AND MIT` | 1 | Dev only | `@img/sharp-wasm32` |
| `MPL-2.0` | 1 | Dev only | `axe-core` (transitive dev dependency) |
| `CC-BY-4.0` | 1 | Dev only | `caniuse-lite` (Browserslist/Vite build-time data) |
| `Python-2.0` | 1 | Dev only | `argparse` (transitive dev dependency) |
| **Total** | **545** | — | Zero unknown/unlicensed packages in `package-lock.json` |

---

## 2. Production Assets & Typography Requiring Notice

### Self-Hosted Fonts (`OFL-1.1` — SIL Open Font License 1.1)
Bundled into `dist/assets/` via Fontsource npm packages:
- `@fontsource-variable/cormorant-garamond@5.3.0`
- `@fontsource-variable/eb-garamond@5.3.0`
- `@fontsource-variable/manrope@5.3.0`
- `@fontsource/pinyon-script@5.3.0`

Under the SIL OFL-1.1, these font files may be freely used, studied, modified, and redistributed **with** the copyright/OFL-1.1 license notices (retained in `node_modules/@fontsource*/LICENSE`), provided the font software itself is not sold by itself.

### Runtime Application Dependencies (Key Direct Packages)
- `react`, `react-dom` (`MIT`)
- `react-router-dom` (`MIT`)
- `@supabase/supabase-js` (`MIT`)
- `hono@4.13.28` (`MIT`) — *Patched in Phase 11B from `4.13.23` to remediate low-severity advisory `GHSA-fchq-xxfc-3c5m` (`CVE-2026-154431`). `npm audit` and `npm audit --omit=dev` both report `0` vulnerabilities.*
- `zod` (`MIT`)
- `read-excel-file`, `write-excel-file` (`MIT`)
- `graceful-fs` (`BlueOak-1.0.0`, transitive)

---

## 3. Notable Dev-Only Copyleft / Attribution Packages

None of the following packages are bundled into the frontend `dist/` output or the Cloudflare Worker bundle (`worker/`):

| Package | License | Usage | Publication / Commercial Impact |
| :--- | :--- | :--- | :--- |
| `@img/sharp-libvips-*` (`1.3.4`), `@img/sharp-win32-*` (`0.35.5`), `@img/sharp-wasm32` (`0.35.5`) | `LGPL-3.0-or-later` (and combined `Apache-2.0` / `MIT`) | Dev-only image optimization script (`npm run assets:optimize`) | Installed only during development via `devDependencies`; **not** redistributed in built web bundles or Worker runtime |
| `axe-core@4.14.1` | `MPL-2.0` | Dev-only transitive dependency | Not bundled in production; MPL-2.0 applies only if `axe-core` source files themselves are modified and redistributed |
| `caniuse-lite@1.0.30001828` | `CC-BY-4.0` | Dev-only browser compatibility table | Data credit: [Can I Use](https://caniuse.com/) (not shipped in runtime JS bundles) |
| `argparse@2.0.1` | `Python-2.0` | Dev-only transitive CLI helper | Not bundled in production |
| `wrangler@4.176.0` & `@cloudflare/*` | `MIT OR Apache-2.0` | Local Worker runtime & dry-run bundler | Dev tooling only |

---

## 4. Non-Software Media Assets

See [ASSET_LICENSES.md](ASSET_LICENSES.md) for the complete media redistribution gate covering:
- **Cleared original audio:** `public/media/music/demo-music-box-waltz.mp3` (generated via `scripts/generate-demo-music.py`)
- **Custom inline vector ornaments:** `src/components/ornaments/*.tsx`
- **C2PA metadata & unverified media:** `public/favicon.svg`, `src/assets/approved/*.svg`, `public/media/{couple,wedding-party,dress-code,venue,invitation,envelope,letter}/*`, and `assets-source/` (gitignored).

---

## 5. Regenerating This Inventory

After dependency updates or Dependabot merges, re-verify package counts and licenses locally:

```bash
npm ls --all
node -e "const fs=require('fs');const l=JSON.parse(fs.readFileSync('package-lock.json','utf8'));const c={};for(const [k,v] of Object.entries(l.packages)){if(!k)continue;const lic=v.license||'UNKNOWN';c[lic]=(c[lic]||0)+1;}console.log(c);"
```
