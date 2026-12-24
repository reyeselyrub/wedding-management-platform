## Summary

Describe what changed and why.

## Scope & Mode Impact

- [ ] Standalone portfolio demo (`npm run dev` / `npm run build:demo`)
- [ ] Real API-backed frontend (`src/`)
- [ ] Cloudflare Worker BFF (`worker/`)
- [ ] PostgreSQL migrations / RLS / pgTAP (`supabase/`)
- [ ] Documentation / CI / repository tooling

## Verification Checklist

- [ ] `npm run typecheck` passes (0 errors)
- [ ] `npm run lint` passes (0 errors)
- [ ] `npm run check:cycles` passes (0 circular dependencies)
- [ ] `npm test` and `npm run test:worker` pass
- [ ] `npm run build` + `npm run verify:prod-bundle` pass (0 source maps, 0 demo/mock markers)
- [ ] If backend/SQL changed: `npm run db:reset`, `npm run db:test`, `npm run test:integration`, and `npm run db:types` verified
- [ ] Zero secrets, personal emails, real client data, or unverified media assets added
- [ ] Existing editorial design, responsive layout, and security/RLS boundaries preserved
