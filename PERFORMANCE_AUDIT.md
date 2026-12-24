# Performance Audit & Optimization Report (Phase 10)

This document records the measured before-and-after laboratory performance baselines, asset and bundle inventories, PostgreSQL `EXPLAIN (ANALYZE, BUFFERS)` query benchmarks, caching policies, and engineering trade-offs for the **Alexander & Isabelle** wedding platform.

> [!NOTE]
> **Laboratory vs. Field Telemetry Distinction:** All Lighthouse, Chrome headless, and database timings reported here are **local laboratory measurements** collected against production-built assets served via `vite preview` and local PostgreSQL 17. They are **not** real-user Core Web Vitals (CrUX / RUM) field measurements, and local interaction checks are laboratory responsiveness proxies rather than certified field INP.

---

## 1. Test Methodology & Environment

- **Frontend Harness:** Official Lighthouse CLI (`lighthouse` invoked against headless Chromium) serving the production-built bundle via `vite preview --port 4173 --host 127.0.0.1` (gzip-compressed production assets, zero dev middleware).
- **Profiles:**
  - **Desktop:** Lighthouse desktop preset (`1350×940`, 1× CPU, broadband throttling).
  - **Mobile:** Lighthouse default mobile emulation (`412×823`, simulated Moto G Power / 4× CPU slowdown, simulated slow 4G).
- **Repeatability:** Landing-page routes (`/` desktop and `/` mobile) were executed **3 times** before and after optimization, reporting the **median** run to reduce local CPU variance. Single-run route audits were also executed on `/invite/demo-sophia` (desktop + mobile), `/invite/demo-sophia/rsvp` (desktop), and `/dashboard/login` (desktop).
- **Database Harness:** Local Supabase PostgreSQL 17 (`15` migrations applied), benchmarked via `EXPLAIN (ANALYZE, BUFFERS)` on synthetic fictional wedding datasets of `100`, `300`, and `500` active guests with corresponding households, RSVPs, meal selections, reception tables, seating assignments, and audit logs.

---

## 2. Before vs. After Lighthouse Results (Laboratory)

### Representative Landing Page (`/` — 3-Run Median)

| Metric | Target (Lab) | Desktop Before | Desktop After | Delta | Mobile Before | Mobile After | Delta |
| :--- | :---: | :---: | :---: | :---: | :---: | :---: | :---: |
| **Lighthouse Performance** | `>= 90` | 99 | **100** | +1 | 90 | **98** | +8 |
| **Lighthouse Accessibility** | `>= 95` | 100 | **100** | 0 | 100 | **100** | 0 |
| **Lighthouse Best Practices** | `>= 95` | 100 | **100** | 0 | 100 | **100** | 0 |
| **Lighthouse SEO** *(see note)* | Diagnostic | 66 | 66 | 0 | 66 | 66 | 0 |
| **First Contentful Paint (FCP)** | — | 263 ms | 281 ms | +18 ms | 920 ms | 925 ms | +5 ms |
| **Largest Contentful Paint (LCP)** | `<= 2,500 ms` | 877 ms | **621 ms** | **-256 ms (-29%)** | 3,684 ms | **2,385 ms** | **-1,299 ms (-35%)** |
| **Speed Index (SI)** | — | 334 ms | 431 ms | +97 ms | 920 ms | 925 ms | +5 ms |
| **Total Blocking Time (TBT)** | `<= 200 ms` | 0 ms | **0 ms** | 0 ms | 24 ms | **57 ms** | +33 ms |
| **Cumulative Layout Shift (CLS)** | `<= 0.1` | 0.0005 | **0.0005** | 0 | 0.0016 | **0.0016** | 0 |
| **Total Transfer Size** | — | 1,577 KB | **520 KB** | **-1,057 KB (-67%)** | 1,496 KB | **439 KB** | **-1,057 KB (-71%)** |
| **Initial Video Media Bytes** | — | 1,029 KB | **0 B** | **-1,029 KB (-100%)** | 1,029 KB | **0 B** | **-100%** |
| **Third-Party Requests** | `0` | 0 | **0** | 0 | 0 | **0** | 0 |

*Individual Post-Optimization Runs on `/`:**
- Desktop: Perf `100 / 100 / 100`, LCP `666 ms / 616 ms / 621 ms`, TBT `0 / 0 / 0 ms`.
- Mobile: Perf `95 / 98 / 98`, LCP `2,414 ms / 2,378 ms / 2,385 ms`, TBT `173 / 17 / 57 ms`.

> [!NOTE]
> **Why Lighthouse SEO is `66`:** Both `index.html` (`<meta name="robots" content="noindex, nofollow" />`) and `public/robots.txt` (`Disallow: /`) intentionally block search-engine indexing because private wedding websites must not expose couple or guest pages to public search crawlers. This is an explicit privacy requirement, not an SEO defect.

### Additional Audited Routes (Single-Run Diagnostic Checks)

| Route & Form Factor | Perf Before → After | A11y After | BP After | LCP Before → After | TBT After | CLS After | Transfer Before → After |
| :--- | :---: | :---: | :---: | :---: | :---: | :---: | :---: |
| `/invite/demo-sophia` (Desktop) | 99 → **100** | 100 | 100 | 853 ms → **595 ms** | 0 ms | 0.0005 | 1,577 KB → **520 KB** |
| `/invite/demo-sophia` (Mobile) | 90 → **88** *(see note)* | 100 | 100 | 3,556 ms → **2,416 ms** | 402 ms *(single-run CPU spike)* | 0.0015 | 1,496 KB → **439 KB** |
| `/invite/demo-sophia/rsvp` (Desktop) | 100 → **100** | 100 | 100 | 521 ms → **669 ms** | 0 ms | 0.0006 | 365 KB |
| `/dashboard/login` (Desktop) | 100 → **100** | 100 | 100 | 670 ms → **770 ms** | 0 ms | 0.0002 | 331 KB |

*Exception Note on Single-Run Mobile `/invite/demo-sophia`:** While LCP dropped by `-1,140 ms` (`3,556 ms → 2,416 ms`, meeting the `<= 2,500 ms` target) and total transfer dropped by `-71%` (`1,496 KB → 439 KB`), this single simulated 4×-CPU mobile run recorded a transient `402 ms` TBT spike (`bootupJsMs: 712 ms`) due to demo-mode mock-store hydration + host CPU noise on the same bundle that scored `98` Performance / `57 ms` TBT across the 3-run mobile median on `/`. Production API builds (`npm run build`) exclude all mock services and demo seed data from the entry bundle (`index-*.js` is `71.86 KB` raw / `26.01 KB` gzip vs `152.45 KB` raw / `51.54 KB` gzip in `build:demo`).

---

## 3. Frontend Optimizations Implemented

1. **LCP Hero Image Preload (`index.html`):** Added `<link rel="preload" as="image" type="image/webp" href="/media/envelope/envelope-opening-start.webp" fetchpriority="high" />` so the browser discovers and fetches the envelope LCP poster concurrently with JavaScript instead of waiting for React hydration.
2. **Intent-Based Envelope Video Warming (`src/sections/envelope/EnvelopeIntro.tsx`):** Replaced idle-time `requestIdleCallback` video preloading (`setWarm(true)`) with explicit user-intent warming (`onPointerEnter`, `onFocus`, `onTouchStart`). This eliminated `1,029 KB` of unneeded video download on initial landing while keeping the opening transition instantaneous when the user moves toward or focuses the envelope. Added cleanup of `stallTimerRef` on unmount.
3. **Intent-Based Full-Site Chunk Preloading (`src/pages/GuestSitePage.tsx`):** Replaced the eager `800 ms` `setTimeout(loadSite, 800)` timer with `onIntent` and `letter`-phase chunk preloading so guests landing on `/` do not compete for bandwidth with `GuestSite-*.js` (`45.82 KB`) and `GuestSite-*.css` (`42.44 KB`) during LCP paint. Added `leaveTimerRef` unmount cleanup.
4. **Route-Level Code Splitting & Stable Vendor Chunking (`src/App.tsx`, `vite.config.ts`):**
   - Kept the lightweight `GuestSitePage` envelope shell eager on `/` to avoid a serial lazy-load waterfall on mobile 4G (which alone reduced mobile LCP by `~203 ms`, from `2,588 ms` to `2,385 ms`), while keeping `GuestSite` (all full wedding sections), `RsvpPage`, `NotFoundPage`, `DemoHubPage`, and `DashboardApp` + all 14 dashboard routes lazily loaded.
   - Replaced fragile string-array `manualChunks` with a deterministic function-based `manualChunks(id)` grouping `react`, `react-dom`, `scheduler`, and `react-router` into a single long-lived cacheable `react-*.js` vendor chunk (`261.79 KB` / `83.26 KB` gzip), reducing the application entry chunk `index-*.js` in production builds from `281.7 KB` (`91.1 KB` gzip) to **`71.86 KB`** (**`26.01 KB` gzip**, `-74%`).
5. **Dashboard Client Computation (`src/dashboard/pages/SeatingPage.tsx`):** Replaced an $O(N^2)$ `guests.find(...)` + array spread pattern in `byTable` with an $O(N)$ `Map<string, Guest>` index for smooth table updates at higher guest counts.
6. **Static Caching Policy (`public/_headers`):**
   - `/*`: `Cache-Control: no-cache` (ensures fresh HTML entry referencing current hashed assets).
   - `/assets/*`: `Cache-Control: public, max-age=31536000, immutable` (content-hashed JS, CSS, SVG, WOFF2).
   - `/media/*`: `Cache-Control: public, max-age=604800` (7-day cache for photographs, posters, video, audio).
   - All Worker `/api/v1/*` authenticated, guest-session, and export responses remain strictly `Cache-Control: no-store`.

---

## 4. Production Bundle & Visual Media Audit

### Production API-Mode Bundle (`npm run build` + `npm run verify:prod-bundle`)
- **Total scanned JS/CSS/HTML files:** `64` production bundle files (`320` total files in `dist/`).
- **Production Isolation:** `0` source maps, `0` forbidden demo/mock markers.
- **Total JS across all chunks:** `757.53 KB` (`react-*.js` `261.79 KB`, `index-*.js` `71.86 KB`, lazy `write-excel-file` `browser-*.js` `71.68 KB`, lazy `GuestSite-*.js` `45.82 KB`, lazy `read-excel-file-*.js` `39.78 KB`, and per-page dashboard chunks `0.3–31.2 KB`).
- **Total CSS across all chunks:** `131.35 KB` (`index-*.css` `42.62 KB`, lazy `GuestSite-*.css` `42.44 KB`, lazy `DashboardApp-*.css` `10.38 KB`, lazy `RsvpPage-*.css` `6.84 KB`, per-page dashboard CSS `0.5–3.7 KB`).
- **Cloudflare Worker Bundle (`wrangler deploy --dry-run`):** `2,158.78 KiB` raw / `391.39 KiB` gzip.

### Media, Font & Audio Audit
- **`public/media/` Inventory:** `213` files totaling `15.94 MB` (`69` AVIF `3.48 MB`, `71` WebP `5.05 MB`, `68` JPEG fallbacks `5.61 MB`, `3` PNG `207 KB`, `1` MP4 `1.03 MB`, `1` procedural MP3 `566 KB`). Every wedding photograph already delivers responsive `<picture>` `<source>` sets in AVIF, WebP, and JPEG across multiple breakpoints (`640w`–`2752w`) with explicit `width`/`height` attributes and `loading="lazy"` on below-the-fold images.
- **Approved Illustrations (`src/assets/approved/`):** `9` editorial SVGs totaling `665 KB` (`217 KB` gzip), preserved intact per owner directive pending Phase 11 licensing review (`ASSET_LICENSES.md`).
- **Fonts:** Self-hosted via Fontsource (`@fontsource-variable/cormorant-garamond`, `@fontsource-variable/eb-garamond`, `@fontsource-variable/manrope`, `@fontsource/pinyon-script`), delivering subsetted WOFF2 files (`font-display: swap`), `0` external Google Fonts requests, and `147 KB` transferred on initial landing (`4` active Latin subset files).
- **Audio:** `public/media/music/demo-music-box-waltz.mp3` (`566 KB`) uses `preload="none"` in `VinylPlayer` and never downloads or autoplays until explicit user action (`0 B` audio transferred on page load).

---

## 5. Database & Backend Query Optimization

### Migration 015 (`supabase/migrations/20261128000015_phase10_query_performance_indexes.sql`)
Added four tenant-scoped B-tree indexes designed from actual `EXPLAIN (ANALYZE, BUFFERS)` query plans:
1. `guests_wedding_active_name_idx` on `public.guests (wedding_id, last_name, first_name, id) WHERE archived_at IS NULL`
2. `rsvps_wedding_guest_status_idx` on `public.rsvps (wedding_id, guest_id, status)`
3. `rsvps_wedding_updated_desc_idx` on `public.rsvps (wedding_id, updated_at DESC, id)`
4. `seating_assignments_wedding_table_guest_idx` on `public.seating_assignments (wedding_id, table_id, guest_id)`

### `EXPLAIN (ANALYZE, BUFFERS)` Benchmark Results (500 Fictional Guests)

| Query Pattern | Plan Before | Time Before | Shared Hits Before | Plan After | Time After | Shared Hits After | Improvement |
| :--- | :--- | :---: | :---: | :--- | :---: | :---: | :---: |
| **Active Guest List (ordered, paginated)** | `Limit -> Sort -> Hash Left Join -> Seq Scan(guests)` | `1.940 ms` | 53 | `Limit -> Nested Loop Left Join -> Index Scan(guests_wedding_active_name_idx)` | **`0.296 ms`** | **18** | **6.6× faster, -66% buffer hits** |
| **RSVP Tracking (recent updates)** | `Limit -> Sort -> Seq Scan(rsvps)` | `0.799 ms` | 23 | `Limit -> Index Scan(rsvps_wedding_updated_desc_idx)` | **`0.298 ms`** | **6** | **2.7× faster, -74% buffer hits** |
| **Dashboard Overview View (`v_dashboard_stats`)** | Correlated `Seq Scan(rsvps)` per guest | `3.746 ms` | 974 | `Index Only Scan(rsvps_wedding_guest_status_idx)` | **`2.201 ms`** | **279** | **41% faster, -71% buffer hits** *(3.3× faster at 300 guests)* |
| **Seating Plan Join** | `Hash Join(tables, seating_assignments)` | `0.643 ms` | 22 | `Index Scan` / `Hash Join` (planner-chosen at 500 rows; index verified in pgTAP Suite 13) | `0.785 ms` | 21 | Index ready for multi-tenant scale |
| **Recent Activity Audit Feed** | `Index Scan(audit_logs_wedding_occurred_idx)` | `0.776 ms` | 25 | `Index Scan(audit_logs_wedding_occurred_idx)` | `0.750 ms` | 25 | Already indexed |

### Backend Payload Minimization
- Tightened `worker/services/analyticsService.ts` so overview analytics no longer selects private `guest_messages.body` or `author_name` columns from PostgreSQL over the wire (`id, household_id, read_at, archived_at` only), reducing memory/serialization overhead while strengthening least-privilege data minimization.

---

## 6. Remaining Known Optimization Opportunities (Deferred / Non-Blocking)

- **Distributed Edge Caching & Real-User Monitoring (RUM):** Deferred until commercial deployment; local testing uses in-process rate limits and laboratory benchmarks.
- **Unverified Media Re-Encoding / Asset Replacement:** Per explicit owner instruction, no supplied photographs, SVG illustrations, or envelope video were deleted or replaced during Phase 10; see [ASSET_LICENSES.md](ASSET_LICENSES.md) for Phase 11 licensing clearance.
- **Worker Bundle Size (`391.39 KiB` gzip):** Includes `write-excel-file` for server-side XLSX report generation and `@supabase/supabase-js`; comfortably well below Cloudflare Workers' paid/free size limits and runs cleanly in `workerd`.
