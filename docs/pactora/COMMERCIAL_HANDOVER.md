# PACTORA 1.2 commercial handover

A short guide for whoever sells, installs and supports PACTORA. Evidence for
every claim here is in `BUILD_STATUS.md` (test results), `v1.2-multi-tenant.md`
(multi-tenant architecture and migration), `FEATURE_MATRIX.md` (capabilities
and the test behind each) and `LICENSE_AUDIT.md`.

## 1. Product

PACTORA is a multi-tenant electronic-signature and document platform available
in two commercial deployment models:

- **Hosted multi-tenant platform (`PACTORA_DEPLOYMENT_MODE=hosted`):**
  Independent businesses register with any valid email address (Gmail, Outlook,
  iCloud or corporate domains), verify their email, and receive their own
  isolated organisation with independent branding, templates, documents,
  agreements, email integrations, API keys, webhooks, retention/security
  settings, and commercial licence entitlements — enforced by server-derived
  active organisation sessions and PostgreSQL Row-Level Security.
- **Dedicated self-hosted installation (`PACTORA_DEPLOYMENT_MODE=self-hosted`):**
  A customer-owned perpetual-licence installation running in Docker or the
  customer's own cloud infrastructure with independent database, storage, and
  email settings and no mandatory dependency on the hosted PACTORA service.

- Create documents in the Document Builder (editable blocks, pricing tables
  with taxes and discounts) or upload PDFs; save reusable templates with
  variables, roles and fields.
- Send to many recipients in a signing order (sequential, parallel, with
  approvers), with reminders, deadlines, decline, void and correction.
- Sealed PDFs (PAdES, long-term validation), an audit certificate, a
  hash-chained audit trail, and a public Verify page anyone can check a copy
  against.
- Agreement repository: search, tags, values, expiry and renewal reminders,
  CSV export.
- Organisation settings, teams and roles, invitations, API keys, webhooks,
  embedded signing, SSO, and an optional FDA 21 CFR Part 11 mode.
- Email from the customer's own mailboxes (Gmail, Google Workspace, Microsoft
  365, Outlook, Zoho, Yahoo, iCloud, any SMTP server, or Resend), or none:
  senders can copy signing links instead.

## 2. Verified feature summary

| Area                                                            | Status                                                                                                                           |
| --------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------- |
| Accounts, owner provisioning, roles, invitations, onboarding    | Verified (unit, database and browser tests)                                                                                      |
| Document Builder, templates, PDF upload, fields, signing orders | Verified (browser tests)                                                                                                         |
| Sending, signing, decline, void, reminders, completion          | Verified (browser tests)                                                                                                         |
| Sealing, audit certificate, tamper detection, verification      | Verified (unit, database and browser tests)                                                                                      |
| Agreement repository, renewals, export                          | Verified (database tests)                                                                                                        |
| Email engine: SMTP, routing, retries, history, privacy          | Verified against a real STARTTLS SMTP server                                                                                     |
| Gmail and Microsoft OAuth sending                               | Built and tested against local stand-ins; **not yet run against Google or Microsoft** (needs the vendor's OAuth app credentials) |
| Docker self-hosting, restart, backup and restore                | Verified in CI on every change (`scripts/selfhost-verify.sh`)                                                                    |
| Hosted deployment on Vercel and Neon                            | See `BUILD_STATUS.md`, "Live deployment"                                                                                         |

## 3. Deployment options

|                | Hosted (customer's Vercel + Neon)                            | Self-hosted (Docker)                                          |
| -------------- | ------------------------------------------------------------ | ------------------------------------------------------------- |
| Who runs it    | Customer's own Vercel and Neon accounts                      | Customer's own server or VM                                   |
| Install        | Deploy the repository to Vercel, connect Neon and Blob       | `docker compose -f docker-compose.selfhost.yml up -d --build` |
| Owner account  | Owner setup token at `/signup`, or `npm run owner:provision` | Same, or from inside the container                            |
| Storage        | Vercel Blob (private)                                        | Local volume (or any mounted filesystem)                      |
| Scheduled jobs | Vercel Cron (`vercel.json`)                                  | `scheduler` service in the compose file                       |
| Backups        | Neon point-in-time restore, optional daily backup job        | `scripts/selfhost-backup.sh` / `selfhost-restore.sh`          |
| Guide          | `docs/self-hosting.md`, "Deploy to Vercel"                   | `docs/self-hosting.md`, "Run it with Docker"                  |

Signers never need an account on either option. The production URL must be
publicly reachable so that recipients can open their signing links; put
preview deployments, not production, behind Vercel Authentication.

## 4. Perpetual-licence operating model

- PACTORA is licensed under the MIT License. A customer may run any version
  they receive indefinitely, on any number of installations, for any number
  of users, documents and signatures.
- There is no licence server, activation, phone-home or kill switch. The
  software keeps working with no connection to the vendor.
- Revenue comes from services around the software, never from conditions on
  using it: setup and handover, an optional yearly support plan (lapsing it
  does not affect the software), and custom work such as integrations,
  branding or a Part 11 validation package.
- Updates are GitHub releases. Customers may take them, skip them, or stay on
  a version.

## 5. Third-party infrastructure costs (paid by the customer to the provider)

| Item           | Hosted option                                                                                | Self-hosted option                                                   |
| -------------- | -------------------------------------------------------------------------------------------- | -------------------------------------------------------------------- |
| Hosting        | Vercel Pro, $20/month for the deploying account (Hobby is non-commercial only)               | Any VM that runs Docker; 2 vCPU / 4 GB RAM is ample for a small team |
| Database       | Neon free plan, then usage-based (Launch plan)                                               | Included (PostgreSQL container)                                      |
| File storage   | Vercel Blob, from the Pro plan's credit, then $0.023/GB-month                                | Server disk                                                          |
| Email          | The customer's existing mailbox (no cost), or Resend (free up to 3,000/month, Pro $20/month) | Same                                                                 |
| Domain and TLS | Registrar price; TLS included on Vercel                                                      | Registrar price; free TLS with Caddy or Let's Encrypt                |

Prices are the providers' published list prices in November 2026. They
change, so check them before quoting. The README, "What it costs", works
through the free-plan limits (about 250 documents a month at $0).

## 6. Customer installation and onboarding

1. Choose hosted or self-hosted (section 3) and follow the matching section of
   `docs/self-hosting.md`.
2. Set the secrets: `BETTER_AUTH_SECRET` (keep it safe and with the backups;
   it protects the seal key and stored mailbox credentials) and, for a public
   install, `OWNER_PROVISIONING_TOKEN`.
3. Create the owner at `/signup` with the token (or with
   `npm run owner:provision`). The token can be removed afterwards.
4. The dashboard's Getting Started list offers the optional steps: workspace
   name, branding, connect a mailbox, first document, invite the team. None
   is required to start sending.
5. Check `/api/health` returns `{"status":"ok"}`.

## 7. Administrator handbook (where things are)

| Task                                                               | Where                                                                                               |
| ------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------- |
| Invite people, change roles, teams                                 | Settings, Team & Permissions                                                                        |
| Who may sign up                                                    | Settings, Workspace                                                                                 |
| Connect or share mailboxes, edit email wording, delivery history   | Settings, Email & Integrations                                                                      |
| Logo, colours, sender name                                         | Settings, Branding                                                                                  |
| What signers read and agree to before signing (consent disclosure) | Settings, Document Defaults                                                                         |
| Two-step sign-in, signed-in devices, sign-in rules, Part 11 mode   | Settings, Security                                                                                  |
| Retention, exports, signer data erasure, backups                   | Settings, Data & Backups                                                                            |
| API keys, webhooks, embedding, sending domain                      | Settings, Advanced Administration                                                                   |
| Upgrade                                                            | `docs/self-hosting.md`, "Keep your install up to date" (Vercel) or "Upgrade and roll back" (Docker) |

## 8. Demonstration workflow (10 minutes)

1. Sign in; show the dashboard and the Getting Started list.
2. Document Builder: a proposal with a pricing table, a discount and tax; add
   a signer role; save it as a template.
3. Create a document from the template, add two recipients in order, place a
   signature and a date field, and send (or copy the signing link if no
   mailbox is connected).
4. Open the link in a private window, or on a phone, as the first signer:
   consent, sign, finish. Then the second signer.
5. Back in PACTORA: the completed agreement, the sealed PDF and audit
   certificate downloads, and the Agreements list with value and renewal date.
6. Upload the sealed PDF to the public `/verify` page to show the seal check.

## 9. Licence obligations and compliance limitations

- Keep `LICENSE` (including the SignuDoc upstream copyright) and
  `THIRD_PARTY_NOTICES.md` with every copy distributed; `LICENSES/` holds the
  texts of bundled third-party licences. Production dependencies are listed
  with their licences in `LICENSE_AUDIT.md` and `sbom.cdx.json`.
- **Signature level.** Out of the box PACTORA produces _simple electronic
  signatures_ (eIDAS SES; the kind the US E-SIGN Act and UETA recognise),
  and seals each finished PDF with the install's own PAdES certificate. That
  certificate is self-signed by default, so readers show the seal as
  "validity unknown" until it is trusted. With an organisation seal
  certificate from a certificate authority (`SEAL_P12_BASE64`) the seal
  becomes an eIDAS _advanced electronic seal_; it is never a qualified seal.
  _Advanced_ or _qualified_ signatures in the signers' own names (eIDAS
  AdES/QES) need a contract with a trust service provider connected through
  the signing-provider interface; that flow is tested against a stand-in
  provider only, and no install has one by default.
- Part 11 mode provides the technical controls 21 CFR Part 11 asks for; it is
  not a certification. Validation of a regulated system is the customer's
  responsibility.
- PACTORA has not been certified or audited for SOC 2, ISO 27001, HIPAA or
  any other scheme. `docs/soc2` describes controls, not an attestation.
- The default consent text is not legal advice; customers should have their
  counsel review it.

## 10. Support and maintenance

- **Customer responsibilities:** keep `BETTER_AUTH_SECRET` and backups safe,
  apply updates, keep the server patched (self-hosted), own the legal terms
  and privacy notice shown to signers.
- **Routine:** take and test backups; watch `/api/health`; review Settings,
  Email & Integrations, Delivery history for failed mail; renew OAuth
  connections a provider revokes (PACTORA flags them as "Needs reconnecting").
- **Releases:** security fixes and updates ship as GitHub releases with notes
  and migration guidance; migrations apply automatically on deploy or start.
- **Vendor support offer:** fixed yearly fee, defined response times, help
  with upgrades and restores. Not required to run the software.
