# PACTORA 1.1.0 release report

Release commit: `7fe1d6b` on `main`, the commit running in production and
verified by CI. Release notes: `RELEASE_NOTES_v1.1.0.md`. Test results: `BUILD_STATUS.md`.
Capabilities and evidence: `FEATURE_MATRIX.md`. Commercial guide:
`COMMERCIAL_HANDOVER.md`. Dependencies: `LICENSE_AUDIT.md`. Security model:
`/SECURITY.md`.

## Repository

- `main` is the authoritative branch and holds all 1.1 work: the 1.0 default
  branch `claude/magical-rubin-34ojfa`, the 1.1 development branch
  `claude/exciting-bardeen-lcwt8a` (a fast-forward of it), and this release's
  fixes. Every historical branch and commit is kept.
- GitHub Actions run on every pull request and on `main`: CI (typecheck,
  lint, unit, build, database, end-to-end), Self-hosting (Docker install,
  restart, backup, restore), CodeQL, Dependency audit, and Scorecard.

## What is in 1.1.0

1. **Sign-up and owners.** Name, email and password only. The first owner is
   token-free where the install is local or access-protected; a public
   install is claimed at `/signup` with the operator's owner setup token
   (`OWNER_PROVISIONING_TOKEN` or `SETUP_TOKEN`), or with
   `npm run owner:provision`. Without a token, nobody can claim it from the web.
2. **Onboarding.** An optional, dismissible Getting Started list. Nothing,
   not even email, is needed before the first document; without a mailbox,
   senders copy signing links.
3. **Universal email engine.** Gmail, Google Workspace, Microsoft 365,
   Outlook (OAuth, send-only), Zoho, Yahoo, iCloud (app passwords), custom
   SMTP and optional Resend. Sender-authorised routing with no silent
   fallback, persistent delivery history, idempotency, encrypted retries with
   backoff, reconnect on expiry, editable wording, export and erasure.
4. **Settings** in ten sections with search; invitations UI.
5. **Self-hosting.** Docker image, compose file with PostgreSQL, a private
   files volume and a job scheduler; backup, restore and verification
   scripts; HTTPS, upgrade and rollback guidance.
6. **Fixes in this pass:** the public-deployment owner dead end, the tablet
   header wrap, and the SMTP test that failed on IPv6-first hosts.

## Migration from 1.0

Three additive migrations (`20261128090000_invitations_and_onboarding`,
`20261128091000_link_shared_audit_event`, `20261128100000_email_accounts`),
applied automatically by the Vercel production build (`db/migrate.mjs`) or
when the Docker container starts. Existing documents, signatures, audit trails
and keys are untouched; the audit-event constraint only gains `link_shared`.
`BETTER_AUTH_SECRET` must stay the same. `SETUP_TOKEN` keeps working and is
now also read as `OWNER_PROVISIONING_TOKEN`.

## Live deployment

- **Production:** `https://pactora-indol.vercel.app`, running the release
  build of `main`, with the migrations applied to the existing Neon database.
  Health, public pages, public signing links, security headers, owner-claim
  protection and the email job pass `scripts/production-smoke.sh` (16/16).
- **Not yet done on production, by design:** the owner account. The database
  has no accounts, and creating the owner is for the project owner, not an
  agent.

## Actions for the project owner (dashboard)

0. **Publish the release.** GitHub → Releases → Draft a new release → tag
   `v1.1.0`, target commit `7fe1d6b63e6129c112bb0b5f628963a89aecf967`, title
   "PACTORA 1.1.0", body from `docs/pactora/RELEASE_NOTES_v1.1.0.md`. (This
   session's GitHub access may not push tags or create releases.) Publishing
   runs the Release artifacts workflow, which attaches the SBOM and signed
   provenance.
1. **Create the owner (2 minutes).** Vercel → Project `pactora` → Settings →
   Environment Variables → `SETUP_TOKEN` → reveal and copy. Open
   `https://pactora-indol.vercel.app/signup`, enter your name, email, a
   password of 15+ characters, and the token. You land on the dashboard.
   Afterwards you may delete `SETUP_TOKEN`.
2. **Make `main` the default branch.** GitHub → Settings → General → Default
   branch → `main`. (This session's GitHub access cannot change repository
   settings.) Scorecard only runs on the default branch, so it fails until
   then.
3. **Make `main` the production branch.** Vercel → Project `pactora` →
   Settings → Git → Production Branch → `main`. Until then, a push to
   `claude/magical-rubin-34ojfa` would redeploy production with 1.0 code.
4. **Optional, email.** Connect a mailbox in Settings, Email & Integrations,
   or set `PLATFORM_SMTP_URL`. For Google and Microsoft buttons, create OAuth
   apps and set `GOOGLE_CLIENT_ID`/`GOOGLE_CLIENT_SECRET` and
   `MICROSOFT_CLIENT_ID`/`MICROSOFT_CLIENT_SECRET`, with redirect URIs
   `https://pactora-indol.vercel.app/api/auth/callback/google`,
   `…/api/auth/callback/microsoft` and `…/api/email/oauth/callback`.
5. **Optional, full live check.** After step 1:
   `SMOKE_EMAIL=you@… SMOKE_PASSWORD=… scripts/production-smoke.sh https://pactora-indol.vercel.app`
   also signs in, stores, retrieves and deletes a draft.

## Remaining external blockers

| Blocker | Needed from |
| --- | --- |
| Live Gmail and Microsoft OAuth sending | OAuth client credentials; Google's verification of the `gmail.send` scope for external users; Microsoft tenant consent where required |
| Signed-in flows on production | The owner account (action 1) |
| Default branch and Vercel production branch | Repository and project owner (actions 2 and 3) |
| eIDAS advanced or qualified signatures in signers' names | A contract with a trust service provider (the integration is built and tested against a stand-in) |
| Native S3 storage | Not built; use local disk (optionally a mounted bucket) or Vercel Blob |
