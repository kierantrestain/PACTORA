PACTORA 1.2.0 transforms PACTORA into a full **multi-tenant commercial platform** while preserving 100% of V1.1 functionality, existing production data, accounts, documents, signing evidence, and dedicated perpetual-licence self-hosted installations.

## Highlights

- **Genuine multi-tenant architecture:** Introduces `organizations`, `organization_memberships` (`owner`, `admin`, `member`), server-derived `session.active_organization_id`, in-app organisation switcher and creation dialog, tenant-scoped permissions, and explicit separation of platform administration (`user.is_platform_admin`) from organisation administration.
- **Public hosted registration for any business:** In `PACTORA_DEPLOYMENT_MODE=hosted`, `/signup` accepts any valid email address (Gmail, Outlook, iCloud, corporate domains), requires mandatory email verification (never silently verified), transactionally creates an independent organisation with the registering user as its `owner` (never a platform administrator), and never exposes another organisation's name or email-domain restrictions.
- **Complete tenant isolation + PostgreSQL RLS:** Every organisation-owned resource (envelopes, documents, templates, Document Builder, agreements, teams, invitations, contacts/recipients, email accounts/templates/deliveries, API keys, webhooks, embed origins, branding, audit trails, scheduled jobs, storage prefixes `orgs/<orgId>/...`, and tenant data exports) is scoped by `organization_id` with tenant-aware foreign keys, indexes, server-side authorisation, and PostgreSQL `FORCE ROW LEVEL SECURITY` across 20 tenant tables as defence in depth.
- **Explicit Hosted & Self-Hosted commercial models:** `PACTORA_DEPLOYMENT_MODE=hosted` runs the multi-tenant SaaS platform; `PACTORA_DEPLOYMENT_MODE=self-hosted` preserves dedicated Docker/server installations with owner provisioning, perpetual licensing, and zero dependency on hosted PACTORA services.
- **Account-free public signing preserved:** External recipients continue signing via `/sign/[token]` and `/embed/sign/[token]` without creating an account, resolving the envelope's organisation branding, consent disclosure, email routing, and tamper-evident audit trail.
- **Safe, additive V1.1 → V1.2 migration:** `db/migrations/20261130120000_multi_tenant_organizations.sql` migrates existing V1.1 data intact into `org_default` without resetting the database or altering user IDs, password hashes, documents, audit hash chains, or storage keys. Accompanied by `npm run db:verify-v1.2` (`scripts/verify-migration-v1.2.ts`) and guarded rollback (`scripts/rollback-v1.2.sql`).

## Deployment & Upgrading from 1.1

### Hosted (Vercel + Neon)
- `PACTORA_DEPLOYMENT_MODE` defaults to `hosted` on Vercel (unless `PACTORA_ACCESS_PROTECTED=1` or `PACTORA_DEPLOYMENT_MODE=self-hosted` is set).
- Configure `RESEND_API_KEY` (with a verified sending domain) or `PLATFORM_SMTP_URL` + `PLATFORM_EMAIL_FROM` for registration verification, password recovery, and invitation emails.
- The production build automatically applies `20261130120000_multi_tenant_organizations.sql`. Run `npm run db:verify-v1.2` against `DATABASE_URL` to verify zero orphans and active RLS policies.

### Self-hosted (Docker)
```bash
scripts/selfhost-backup.sh
git fetch --tags && git checkout v1.2.0
docker compose -f docker-compose.selfhost.yml --env-file .env.selfhost up -d --build --wait
docker compose -f docker-compose.selfhost.yml --env-file .env.selfhost exec app npm run db:verify-v1.2
```
`docker-compose.selfhost.yml` sets `PACTORA_DEPLOYMENT_MODE=self-hosted` by default.

## Verification

| Gate | Result |
| --- | --- |
| Typecheck & lint | Pass (0 errors) |
| Database integration & RLS tests (PostgreSQL 17) | **478 / 478** pass (54 suites) |
| V1.1 → V1.2 migration integrity & rollback guard | Pass (`migration-v12.dbtest.ts` + `verify-migration-v1.2.ts`) |
| Playwright E2E regression (self-hosted + multi-org, production build) | **29 / 29** pass |
| Playwright hosted multi-tenant acceptance (`PACTORA_DEPLOYMENT_MODE=hosted`) | **1 / 1** pass |
| Function trace bundle verification (`scripts/check-function-traces.ts`) | Pass (3 / 3 bundles) |

See [v1.2-multi-tenant.md](https://github.com/kierantrestain/PACTORA/blob/v1.2.0/docs/pactora/v1.2-multi-tenant.md), [BUILD_STATUS.md](https://github.com/kierantrestain/PACTORA/blob/v1.2.0/docs/pactora/BUILD_STATUS.md), and [COMMERCIAL_HANDOVER.md](https://github.com/kierantrestain/PACTORA/blob/v1.2.0/docs/pactora/COMMERCIAL_HANDOVER.md).
