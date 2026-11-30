# PACTORA 1.1.0 build status

Recorded on 2026-11-30 for the 1.1.0 release from `main`. Local runs used
Node.js 22.23 and PostgreSQL 17 in Docker; the Docker image, GitHub Actions
and Vercel use Node.js 24.

## Release gates

| Gate | Result | Change from the 1.1 baseline (2026-11-27) |
| --- | --- | --- |
| `npm run typecheck` | Pass | — |
| `npm run lint` | Pass: 0 errors, 8 warnings (pre-existing, `window.location.assign`) | — |
| `npm test` (unit) | **631 / 631** pass | +1: owner registration decision |
| `npm run test:db` (PostgreSQL) | **475 / 475** pass | +1: owner claimed on a public deployment with the token |
| `npm run test:e2e` (Playwright, production build) | **28 / 28** pass (3.0 min) | +3: header layout at 810, 1024 and 1440 px |
| Production build (`next build`) | Pass, locally and on Vercel | — |
| `docker build` | Pass | — |
| Docker self-host verification (`scripts/selfhost-verify.sh`) | Pass, locally and in GitHub Actions | New gate |
| `npm audit --omit=dev` | 0 vulnerabilities in shipped dependencies | 7 moderate, dev-only (`minimatch` ReDoS via ESLint tooling) |
| GitHub Actions on `main` | CI (typecheck, lint, unit, build, database, e2e), Self-hosting, CodeQL and Dependency audit pass; Scorecard waits for `main` to become the default branch | First runs ever: no `main` existed before |
| Production smoke test (`scripts/production-smoke.sh`) | **16 / 16** pass on `https://pactora-indol.vercel.app` | New gate |

No test was skipped, disabled or loosened. The OCSP warning in the e2e log
is the seal's SSRF guard refusing a revocation lookup to the test CA on
127.0.0.1, which is the intended behaviour.

## Defects found and fixed in this pass

| Defect | Fix | Regression test |
| --- | --- | --- |
| On a public deployment with a provisioning token (the live Vercel set-up), `/signup` was a dead end; the operator had to hand-craft an API call | The sign-up page asks for the owner setup token; `/api/register` passes it to `completeSetup`, which checks it in constant time under the existing lock. No token configured: still unclaimable from the web | `owner-provisioning.test.ts`, `owner-provisioning.dbtest.ts`, live smoke test |
| Tablets (768 to 1023 px): the workspace navigation overflowed and the account button wrapped onto its own row | Full navigation from 1024 px; tablets use the scrolling navigation | `e2e/workspace-header.spec.ts` |
| `email/engine.dbtest.ts` failed on GitHub's runners (11 tests): it connected to `localhost`, which resolves to `::1` there, while its SMTP server listened on 127.0.0.1 only | Test server listens dual-stack, IPv4 fallback | The suite itself, in CI |
| Docker installs never ran the email retry or daily jobs | `scheduler` service in `docker-compose.selfhost.yml` | `scripts/selfhost-verify.sh` (checks it is running and the job answers) |
| No backup or restore tooling for Docker installs, only prose | `scripts/selfhost-backup.sh`, `scripts/selfhost-restore.sh` with a SHA-256 manifest | `scripts/selfhost-verify.sh` |

## Self-hosting verification (Docker)

`scripts/selfhost-verify.sh`, run locally and by `.github/workflows/selfhost.yml`:

1. Clean install with generated secrets; `/api/health` ok.
2. Owner created inside the container with `npm run owner:provision`; signed in.
3. A PDF stored as a draft envelope; its SHA-256 recorded.
4. Scheduler running; the email job answers with the cron secret.
5. `down` and `up` with volumes kept: signed in again, same document bytes.
6. `scripts/selfhost-backup.sh`; the first install destroyed with its volumes.
7. `scripts/selfhost-restore.sh` into a new install with the same secrets:
   signed in, document SHA-256 identical (`dd2cb826…9b649b2c` in the local run).

## Live deployment (Vercel and Neon)

| Item | Result |
| --- | --- |
| Project | `pactora` (team `kierantrestain-9646's projects`), Git-connected to this repository |
| Production URL | `https://pactora-indol.vercel.app`, public (Vercel Authentication covers previews and deployment URLs only), so signers need no Vercel account |
| Deployed commit | `main` at the release commit, built as a production deployment (see the release notes for the deployment ID) |
| Database | Existing Neon database reused. The production build applied exactly the three additive 1.1 migrations (`applied 3 of 43`); the 1.0 schema's 40 were already present. The new audit-event constraint was checked to be a strict superset of the old one before deploying |
| Storage | Existing Vercel Blob store, private access (`BLOB_ACCESS = "private"`) |
| Secrets | `BETTER_AUTH_SECRET`, `SETUP_TOKEN`, database and Blob variables unchanged; values were never read |
| Scheduled jobs | Vercel Cron: retention, backup, webhooks, and the email retry job (daily on this plan) |
| Smoke test | 16 / 16 (above) |
| Owner account | Not created: the production database has no accounts yet. The owner creates it at `/signup` with `SETUP_TOKEN` (see `RELEASE_REPORT.md`) |

Signed-in flows (document creation, sending, signing, retrieval) were not run
against production, because that needs the owner account, which only the
project owner should create. The same build passes them in the e2e suite, and
`SMOKE_EMAIL=… SMOKE_PASSWORD=… scripts/production-smoke.sh` runs the signed-in
checks once the owner exists.

## Environment notes

- The sandbox's Docker build used `--network host` and the proxy CA as a
  build secret; GitHub Actions builds with neither.
- `PASSWORD_BREACH_CHECK=off` in the self-host verification, because a CI
  runner or sandbox may not reach api.pwnedpasswords.com. Real installs keep
  it on.
