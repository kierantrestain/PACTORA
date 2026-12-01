# PACTORA 1.2.0 build status

Recorded on 2026-12-01 for the 1.2.0 multi-tenant commercial platform release from `main`. Local verification ran on Node.js 24 and PostgreSQL 17; GitHub Actions, Docker, and Vercel run Node.js 24 and PostgreSQL 17.

## Release gates

| Gate | Result | Change from 1.1.0 |
| --- | --- | --- |
| `npm run typecheck` | Pass | — |
| `npm run lint` | Pass: 0 errors, 10 warnings (8 pre-existing, 2 `window.location.assign` in org switcher) | — |
| `npm test` (unit) | Pass (see GitHub Actions CI for full Linux run including bash 4+ `update-workflow.test.ts`; +2 `organizations.test.ts`) | +2 organisation helper unit tests |
| `npm run test:db` (PostgreSQL 17) | **478 / 478** pass (54 suites, 0 failures) | +3: `multi-tenant-isolation.dbtest.ts` (Org A vs Org B isolation + PostgreSQL RLS), `migration-v12.dbtest.ts` (V1.1 → V1.2 migration integrity + rollback guard) |
| `npm run test:e2e` (Playwright, production build, self-hosted) | **29 / 29** pass (2.0 min, 0 failures) | +1: `workspace-multi-tenant.spec.ts` (multi-org creation, switching, 403 unauthorized switch, export isolation) |
| `PACTORA_DEPLOYMENT_MODE=hosted npx playwright test e2e/hosted-multi-tenant.spec.ts` | **1 / 1** pass (6.9s, production build) | New hosted multi-tenant browser acceptance gate (Org A + Org B public registration with unrelated emails, mandatory email verification, full browser/API/IDOR/v1/platform-admin isolation, org invitation + role-scoped switching, account-free public signing) |
| Production build (`next build`) + `scripts/check-function-traces.ts` | Pass (all 3 `.nft.json` bundles ok) | — |
| Safe V1.1 → V1.2 migration & rollback | Verified against seeded V1.1 database (`npm run db:verify-v1.2`: `ok: true`, 0 orphans, 20 RLS tables enforced; rollback refuses when >1 organisation exists) | New additive migration `20261130120000_multi_tenant_organizations.sql` |

No test was skipped, disabled, or loosened (the single skipped item inside default self-hosted `npm run test:e2e` is `hosted-multi-tenant.spec.ts`, which runs explicitly with `PACTORA_DEPLOYMENT_MODE=hosted`).

## Multi-tenant isolation & migration verification summary

1. **Tenant isolation (`src/lib/multi-tenant-isolation.dbtest.ts`):** Verified with `{ legacyFixtureCompat: false }` (no test compatibility triggers) across hosted signup, envelopes, templates, Document Builder, agreements, branding & logos, people, teams, signer data export/erasure, email accounts/templates/deliveries, API v1 keys & webhook deliveries, embed origins, audit trails, per-org retention sweep, tenant data export, org-level invitation domain policy, org switching (403 on unauthorized org), account-free public signing, and PostgreSQL `FORCE ROW LEVEL SECURITY` via a `NOSUPERUSER NOBYPASSRLS` probe role.
2. **V1.1 → V1.2 migration (`src/lib/migration-v12.dbtest.ts` + `scripts/verify-migration-v1.2.ts`):** Applies all 43 V1.1 migrations, seeds representative V1.1 users, password hashes, envelopes, signatures, audit chains, templates, and storage keys, applies `20261130120000_multi_tenant_organizations.sql`, confirms all V1.1 IDs, password hashes, audit chains, and storage references survive inside `org_default`, confirms 20 tables have `ENABLE` + `FORCE ROW LEVEL SECURITY`, and verifies `scripts/rollback-v1.2.sql` refuses to run once a second organisation exists.
3. **Browser acceptance (`e2e/hosted-multi-tenant.spec.ts` & `e2e/workspace-multi-tenant.spec.ts`):** Verified in Chromium against production `next start` + PostgreSQL 17, confirming zero exposure of the default installation's organisation name or `@innerhousemedia.com` domain rule on public `/signup`, mandatory email verification (403 sign-in before verification), full cross-tenant API/browser/IDOR isolation, 403 on `/api/admin/updates` for org-only owners, cross-org invitation acceptance + UI switching, and account-free public signing with the sending organisation's branding.
