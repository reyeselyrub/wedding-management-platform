# Contributing

Thank you for your interest in the **Alexander & Isabelle** wedding platform portfolio repository.

> **Licensing note:** **All rights reserved** for original, protectable project code, documentation, and design materials. No general-purpose open-source reuse license has been granted. Third-party dependencies retain their own licenses ([THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md)), and AI-generated assets remain subject to applicable provider terms ([ASSET_LICENSES.md](ASSET_LICENSES.md)).

## Development Modes

- **Standalone Demo (no Docker/keys):** `npm ci && npm run dev`
- **Full-Stack Local Backend:** `npm run db:start`, `npm run db:reset`, `npm run auth:setup-local`, `npm run dev:full` (see [README.md](README.md))

## Quality & Security Rules

1. **No real data or secrets:** Never commit `.env`, `.dev.vars`, `.env.development.local`, API keys, personal emails, or real guest data. Use fictional `@example.*` fixtures only.
2. **Preserve bundle isolation:** Demo modules, personas, and floating controls must remain compile-time excluded from `npm run build` (enforced by `npm run verify:prod-bundle`).
3. **Preserve security boundaries:** Do not weaken PostgreSQL `FORCE ROW LEVEL SECURITY`, mandatory TOTP MFA (`AAL2`), CSRF checks, or invitation encryption separation.
4. **Asset provenance:** Do not add unverified third-party photos, audio, fonts, or SVGs without documenting redistribution rights in [ASSET_LICENSES.md](ASSET_LICENSES.md).
5. **Run checks before opening a PR:**

   ```bash
   npm run typecheck
   npm run lint
   npm run check:cycles
   npm test
   npm run test:worker
   npm run build
   npm run verify:prod-bundle
   npm run build:demo
   npx wrangler deploy --dry-run --outdir .wrangler/dry-run
   ```

   If you modify SQL migrations, RLS, or Worker APIs, also run:

   ```bash
   npm run db:reset
   npm run db:test
   npm run auth:setup-local
   npm run test:integration
   ```

6. **Security reports:** Never report vulnerabilities in public issues. Follow [SECURITY.md](SECURITY.md).
