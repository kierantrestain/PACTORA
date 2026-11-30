PACTORA 1.1.0 is a self-hosted and hosted e-signature platform the customer owns: unlimited users, documents and signatures, no licence server, MIT licensed.

## Highlights

- **Simple first run.** Sign up with a name, email and password. Local and access-protected installs need no token; on a public install the operator creates the owner at `/signup` with an owner setup token, so nobody else can claim it.
- **Universal email.** Send from Gmail, Google Workspace, Microsoft 365, Outlook (OAuth, send-only), Zoho, Yahoo, iCloud (app passwords), any SMTP server, or Resend. Sender-authorised routing with no silent fallback, delivery history, idempotency, encrypted retries with backoff, editable wording. With no mailbox, senders copy signing links.
- **Settings** in ten sections with search; workspace invitations; a dismissible Getting Started list.
- **Docker self-hosting.** App, PostgreSQL, private document storage and a job scheduler in one compose file, with backup, restore and verification scripts, verified in CI on every change.
- **Fixes:** owner creation on public deployments, the tablet header, and an SMTP test that failed on IPv6-first hosts.

## Install

**Self-hosted (Docker):**

```bash
git clone https://github.com/kierantrestain/PACTORA && cd PACTORA && git checkout v1.1.0
cp .env.selfhost.example .env.selfhost   # set POSTGRES_PASSWORD, BETTER_AUTH_SECRET, APP_URL, OWNER_PROVISIONING_TOKEN
docker compose -f docker-compose.selfhost.yml --env-file .env.selfhost up -d --build --wait
```

Then open `/signup` and enter the owner setup token. HTTPS, backups and upgrades: [Run it with Docker](https://github.com/kierantrestain/PACTORA/blob/v1.1.0/docs/self-hosting.md#run-it-with-docker).

**Hosted (your own Vercel and Neon):** use the Deploy button in the [README](https://github.com/kierantrestain/PACTORA/blob/v1.1.0/README.md#get-started), add `OWNER_PROVISIONING_TOKEN` in the project's environment variables, redeploy, and create the owner at `/signup`.

## Upgrading from 1.0

Three additive migrations apply automatically (Vercel production build, or container start). Existing documents, signatures, audit trails and keys are untouched. Keep `BETTER_AUTH_SECRET` unchanged; `SETUP_TOKEN` still works and is also read as `OWNER_PROVISIONING_TOKEN`. Back up first on Docker (`scripts/selfhost-backup.sh`); rollback means restoring that backup with the previous release.

## Verification

| Gate | Result |
| --- | --- |
| Typecheck, lint | Pass (0 errors) |
| Unit tests | 631 / 631 |
| Database tests (PostgreSQL 17) | 475 / 475 |
| End-to-end (Playwright, production build) | 28 / 28 |
| Docker install, restart, backup, restore into a new install | Pass (byte-identical document) |
| Shipped dependencies (`npm audit --omit=dev`) | 0 vulnerabilities |
| GitHub Actions on `main` | CI, Self-hosting, CodeQL, Dependency audit pass |
| Live smoke test, https://pactora-indol.vercel.app | 16 / 16 |

Details: [BUILD_STATUS.md](https://github.com/kierantrestain/PACTORA/blob/v1.1.0/docs/pactora/BUILD_STATUS.md), [FEATURE_MATRIX.md](https://github.com/kierantrestain/PACTORA/blob/v1.1.0/docs/pactora/FEATURE_MATRIX.md), [COMMERCIAL_HANDOVER.md](https://github.com/kierantrestain/PACTORA/blob/v1.1.0/docs/pactora/COMMERCIAL_HANDOVER.md).

## Known limits

- Gmail and Microsoft OAuth sending are tested against local stand-ins, not yet against Google or Microsoft (needs OAuth app credentials and, for Gmail, Google's scope verification).
- Signatures are simple electronic signatures by default; advanced or qualified signatures in signers' names need a trust service provider contract. Not certified for SOC 2, ISO 27001, HIPAA or 21 CFR Part 11 (Part 11 mode provides technical controls only).
- No native S3 driver: use local disk (or a mounted bucket) or Vercel Blob.

🤖 Generated with [Claude Code](https://claude.com/claude-code)

https://claude.ai/code/session_016vNLndZQusCU39rnmU62Zc
