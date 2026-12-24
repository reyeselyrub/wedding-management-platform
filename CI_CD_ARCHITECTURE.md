# CI/CD Architecture

This document explains the repository's GitHub Actions continuous integration pipeline (`.github/workflows/ci.yml`), Dependabot automation (`.github/dependabot.yml`), supply-chain hardening, and the boundary between **locally verified checks** and **remote GitHub execution**.

---

## 1. Pipeline Overview

```mermaid
flowchart LR
    T["Push / PR to main\n(or workflow_dispatch)"] --> J1["Job 1: application-quality\nTypecheck · Lint · Cycles\nAudit · Vitest · Worker"]
    T --> J2["Job 2: build-verification\nProd Build · Isolation Gate\nDemo Build · Wrangler Dry-Run"]
    T --> J3["Job 3: database-and-integration\nSupabase CLI · pgTAP\nDB Types Diff · Integration"]
    J1 --> G["Branch Protection Gate (Phase 11B)"]
    J2 --> G
    J3 --> G
```

No automatic deployment job exists. Production deployment (Cloudflare Pages / Workers, hosted Supabase, and **Phase 7B** Resend email activation) is intentionally deferred and requires explicit manual approval.

---

## 2. Job Matrix

| Job ID | Runner & Timeout | Steps Executed | Secrets Required |
| :--- | :--- | :--- | :---: |
| `application-quality` | `ubuntu-latest` (15m) | `npm ci`, `npm run typecheck`, `npm run lint`, `npm run check:cycles`, `npm audit --audit-level=high`, `npm test`, `npm run test:worker` | None |
| `build-verification` | `ubuntu-latest` (15m) | `npm ci`, `npm run build`, `npm run verify:prod-bundle`, `npm run build:demo`, `npx wrangler deploy --dry-run --outdir .wrangler/dry-run`, cleanup | None |
| `database-and-integration` | `ubuntu-latest` (30m) | `npm ci`, `npx supabase start` (excluding unused Studio/Realtime/Storage/Edge Runtime/Logflare/Vector/Supavisor), `npm run db:reset`, `npm run db:test`, `npm run db:types` + `git diff --exit-code`, `npm run test:integration` (no `.dev.vars` — each suite passes isolated `--var` bindings via `wranglerHarness.ts`), `if: always()` teardown (`npx supabase stop --no-backup`) | None (ephemeral harness keys only) |

---

## 3. Supply-Chain & Security Controls

1. **Least-privilege permissions:** Top-level `permissions: { contents: read }` with `persist-credentials: false` on every `actions/checkout`.
2. **Full 40-character commit SHA pinning:** Every third-party action is pinned to an immutable commit SHA (with human-readable tag comment):
   - `actions/checkout@08eba0b27e820071cde6df949e0beb9ba4906955 # v4.3.0`
   - `actions/setup-node@49933ea5288caeca8642d1e84afbd3f7d6820020 # v4.4.0`
3. **No untrusted trigger escalation:** Uses `push`, `pull_request`, and `workflow_dispatch` only — **never** `pull_request_target`.
4. **Concurrency cancellation:** Stale runs on the same branch/PR are canceled automatically (`cancel-in-progress: true`).
5. **Reproducible lockfile installs:** Every job uses `npm ci` (never `npm install`).
6. **Clean teardown:** `database-and-integration` always stops local Supabase and deletes ephemeral `.dev.vars` / `.env.development.local` files via `if: always()`.
7. **Dependabot automation (`.github/dependabot.yml`):** Weekly grouped minor/patch `npm` PRs (max 5 open) and weekly `github-actions` SHA updates (max 3 open).

---

## 4. Handling Dependabot Updates Safely

When Dependabot opens a PR:
1. Wait for all 3 CI jobs to pass.
2. Check whether the update affects `hono`, `@supabase/supabase-js`, `zod`, `wrangler`, or `supabase` CLI — run `npm audit` and review release notes for breaking changes.
3. Never run `npm audit fix --force` blindly; pin exact versions for security-sensitive backend dependencies.
4. For `npm` updates affecting runtime or font licenses, update [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).

---

## 5. Verification Status (Local vs. Remote)

| Check | Status in Phase 11A |
| :--- | :--- |
| Every command invoked by `ci.yml` (`typecheck`, `lint`, `check:cycles`, `npm test`, `test:worker`, `build`, `verify:prod-bundle`, `build:demo`, `wrangler dry-run`, `db:reset`, `db:test`, `test:integration`, `npm audit` = `0` vulnerabilities after `hono@4.13.28`) | **Verified locally** (see [FINAL_PUBLICATION_READINESS.md](FINAL_PUBLICATION_READINESS.md)) |
| YAML hygiene (zero tabs, zero `pull_request_target`, 40-char SHA pinning verified) | **Verified locally** |
| Actual execution on GitHub-hosted `ubuntu-latest` runners | **Pending Phase 11B** (requires pushing to GitHub) |
| Branch protection / ruleset enforcement & Dependabot live PRs | **Pending Phase 11B** (requires remote GitHub repository) |
