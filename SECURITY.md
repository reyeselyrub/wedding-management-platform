# Security Policy

## Scope & Status

This repository contains the **Alexander & Isabelle** editorial wedding invitation platform and 14-section management dashboard (standalone portfolio demo + full-stack Cloudflare Worker BFF & Supabase PostgreSQL architecture).

- **Current Publication Status:** Portfolio demonstration & engineering reference. Live commercial deployment and hosted Resend email delivery (**Phase 7B**) are intentionally deferred.
- **No Real Personal Data:** All names, emails (`@example.com`, `@example.test`, `@example.invalid`), phone numbers, and wedding records in this repository are strictly fictional.

---

## Reporting a Vulnerability

> [!IMPORTANT]
> **Phase 11 GitHub Activation Notice:**
> Per the project owner's explicit decision, **GitHub Private Vulnerability Reporting** is the preferred reporting mechanism once this repository is published in Phase 11. No personal email address is published in this repository.

- **Preferred Channel (Once Published on GitHub):** **GitHub Private Vulnerability Reporting** (*Security → Advisories → Report a vulnerability*). Activation in GitHub repository settings is scoped for Phase 11B (see [GITHUB_PUBLICATION_GUIDE.md](GITHUB_PUBLICATION_GUIDE.md)).
- **Please Do Not** open public GitHub issues for suspected security vulnerabilities involving authentication, MFA, multi-tenant RLS, invitation cryptography, or session handling.

### Dependency Advisory Status
- `npm audit` and `npm audit --omit=dev` both report **`0` vulnerabilities** as of Phase 11B.
- Previous low-severity advisory `hono <4.13.26` (`GHSA-fchq-xxfc-3c5m` / `CVE-2026-154431`, AWS Lambda adapter Host-header handling — unused on Cloudflare Workers) was **remediated** by updating the pinned version from `hono@4.13.23` to `hono@4.13.28` (`--save-exact`, same `4.13.x` minor line).

### What to Include in a Report
1. A concise description of the issue and affected component or file path.
2. Clear reproduction steps (using local development infrastructure and fictional test data only).
3. Potential impact (e.g., cross-tenant data access, MFA bypass, XSS, CSRF, or secret exposure).
4. Any suggested remediation or mitigation, if known.

---

## Safe Testing Boundaries

- Conduct security testing **only** against your own local instance (`npm run dev` or local Docker/Supabase via `npm run dev:full`).
- Never test against third-party services, real email addresses, or unowned infrastructure.
- Do not include real personal data, live API keys, or private credentials in reports or pull requests.

---

## Related Documentation

- [SECURITY_ARCHITECTURE.md](SECURITY_ARCHITECTURE.md) — Threat model, trust boundaries, cryptography, and defense-in-depth controls.
- [SECURITY_FINDINGS.md](SECURITY_FINDINGS.md) — Phase 9 security audit findings register and remediation status.
- [SECURITY_TEST_MATRIX.md](SECURITY_TEST_MATRIX.md) — OWASP ASVS / Top 10 / API Top 10 verification matrix and API surface inventory.
- [ASSET_LICENSES.md](ASSET_LICENSES.md) — Media provenance and redistribution clearance status prior to public publication.
