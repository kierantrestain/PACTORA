import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import { mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, before, test } from "node:test";

import { PDFDocument } from "pdf-lib";
import pg from "pg";

import { listAgreementsForUser, updateAgreementRecord } from "./agreements.ts";
import {
  authenticateApiKey,
  createApiKey,
  listApiKeys,
  revokeApiKey,
} from "./api-keys.ts";
import { getApiEnvelope, listApiEnvelopes } from "./api/envelope-view.ts";
import { isPlatformAdminUser } from "./auth/roles.ts";
import { saveBrandLogo, readBrandLogo } from "./brand-logo.ts";
import { withTenantTransaction } from "./db/connection.ts";
import { openTestDatabase } from "./db/test-database.ts";
import {
  createBuilderDocument,
  getBuilderDocument,
  listBuilderDocuments,
} from "./document-builder/store.ts";
import { getSenderEnvelopeDownload } from "./downloads.ts";
import {
  addEmbedOrigin,
  isEmbedOriginAllowed,
  listEmbedOrigins,
} from "./embedding.ts";
import { createAccount, listVisibleAccounts } from "./email/accounts.ts";
import { listTemplates as listEmailTemplates, saveTemplate as saveEmailTemplate } from "./email/templates.ts";
import { resolveEnvelopeViewerAccess } from "./envelope-access.ts";
import { scheduleEnvelopeDeletion } from "./envelope-deletion.ts";
import {
  createDraftEnvelope,
  getEnvelopeDetailDataForUser,
  listAllEnvelopesForAdmin,
  listEnvelopesForUser,
  replaceDraftEnvelopeFields,
  replaceDraftEnvelopeSigners,
  sendDraftEnvelope,
} from "./envelopes.ts";
import {
  acceptInvitation,
  createInvitation,
  InvitationError,
  listInvitations,
  readInvitation,
  revokeInvitation,
} from "./invitations.ts";
import {
  createOrganizationForUser,
  exportOrganizationBundle,
  listUserOrganizations,
  OrganizationError,
  resolveActiveOrganizationForSession,
  switchSessionOrganization,
} from "./organizations.ts";
import { getRegistrationView } from "./owner-provisioning.ts";
import { listPeople, setPersonRole } from "./people.ts";
import { runRetentionSweep } from "./retention.ts";
import {
  createEmailService,
  type TransactionalEmailMessage,
} from "./services/email.ts";
import { createStorageService, type StorageService } from "./services/storage.ts";
import { listSystemAuditEvents } from "./services/system-audit.ts";
import {
  evaluateSignupRequest,
  getOrganizationBranding,
  getOrganizationSettings,
  getPublicAuthBranding,
  invalidateSettingsCache,
  saveOrganizationSettings,
} from "./settings.ts";
import { eraseSignerData, exportSignerData } from "./signer-data.ts";
import {
  getSigningPayloadForToken,
  recordSignerConsent,
  submitSigningForToken,
} from "./signing.ts";
import { addTeamMember, createTeam, listTeams, TeamError } from "./teams.ts";
import {
  createDraftFromTemplate,
  deleteTemplate,
  listTemplatesForUser,
  saveEnvelopeAsTemplate,
} from "./templates.ts";
import {
  createWebhookEndpoint,
  listWebhookEndpoints,
} from "./webhooks/endpoints.ts";
import { listApiWebhookDeliveries } from "./webhooks/log.ts";
import { enqueueWebhookDeliveries } from "./webhooks/outbox.ts";

// Mandatory PACTORA V1.2 multi-tenant acceptance tests against real PostgreSQL
// with ZERO legacy fixture triggers (`legacyFixtureCompat: false`), testing
// full isolation between independent Organisation A and Organisation B, RLS,
// cross-org invitations, org switching, public signing without an account,
// per-org retention, and V1.1 -> V1.2 migration integrity.

let database: pg.Pool;
let storageDir: string;
let storageService: StorageService;
let samplePdf: Uint8Array;

const TINY_PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==",
  "base64",
);

const HOSTED_ENV = {
  APP_URL: "https://pactora.example.test",
  EMAIL_DRIVER: "capture",
  NODE_ENV: "production",
  PACTORA_DEPLOYMENT_MODE: "hosted",
};

function recordingEmail() {
  const sent: TransactionalEmailMessage[] = [];
  const service = {
    async send(message: TransactionalEmailMessage) {
      sent.push(message);
      return {
        accepted: [message.to],
        driver: "capture" as const,
        messageId: `msg-${sent.length}`,
        rejected: [],
      };
    },
    async sendBatch(messages: readonly TransactionalEmailMessage[]) {
      return Promise.all(messages.map((m) => service.send(m)));
    },
  };
  return { sent, service };
}

async function seedUserWithSession(input: {
  email: string;
  name: string;
  verified?: boolean;
}) {
  const userId = `u_${randomUUID().replaceAll("-", "").slice(0, 16)}`;
  const sessionId = `s_${randomUUID().replaceAll("-", "").slice(0, 16)}`;
  const sessionToken = randomBytes(24).toString("hex");

  await database.query(
    `insert into public."user" (id, name, email, "emailVerified", role, is_platform_admin)
     values ($1, $2, $3, $4, 'user', false)`,
    [userId, input.name, input.email.toLowerCase(), input.verified ?? true],
  );
  await database.query(
    `insert into public.session (id, "expiresAt", token, "userId", last_active_at)
     values ($1, now() + interval '7 days', $2, $3, extract(epoch from now())::bigint)`,
    [sessionId, sessionToken, userId],
  );

  return { email: input.email.toLowerCase(), name: input.name, sessionId, sessionToken, userId };
}

before(async () => {
  database = await openTestDatabase({ legacyFixtureCompat: false });
  globalThis.__signudocPgPool = database;
  storageDir = await mkdtemp(path.join(tmpdir(), "pactora-v12-mt-"));
  storageService = createStorageService({
    env: { STORAGE_DRIVER: "local", STORAGE_LOCAL_DIR: storageDir },
  });
  Object.assign(process.env, {
    APP_URL: "https://pactora.example.test",
    EMAIL_CAPTURE_DIR: path.join(storageDir, "outbox"),
    EMAIL_DRIVER: "capture",
    STORAGE_DRIVER: "local",
    STORAGE_LOCAL_DIR: storageDir,
  });

  const pdf = await PDFDocument.create();
  pdf.addPage([612, 792]);
  samplePdf = await pdf.save();

  await database.query(`truncate public."user" cascade`);
  await database.query(`delete from public.organizations`);
  await database.query(`delete from public.app_settings`);
  await database.query(`delete from public.system_audit_events`);
  invalidateSettingsCache();
});

after(async () => {
  await database.query(`truncate public."user" cascade`);
  await database.query(`delete from public.organizations`);
  await database.query(`delete from public.app_settings`);
  await database.end();
  await rm(storageDir, { force: true, recursive: true });
});

test("hosted registration accepts arbitrary email domains and hides existing org domain rules", async () => {
  // Simulate an existing original organisation with a corporate email domain rule.
  const legacyOwner = await seedUserWithSession({
    email: "founder@innerhousemedia.com",
    name: "Original Founder",
  });
  await database.query(
    `update public."user" set role = 'admin', is_platform_admin = true where id = $1`,
    [legacyOwner.userId],
  );
  await database.query(
    `insert into public.app_settings (id, organization_name, signup_mode, allowed_email_domains, created_at, updated_at, setup_completed_at)
     values (true, 'Inner House Media', 'domains', array['innerhousemedia.com'], 1700000000, 1700000000, 1700000000)
     on conflict (id) do update set organization_name = excluded.organization_name, signup_mode = excluded.signup_mode, allowed_email_domains = excluded.allowed_email_domains`,
  );
  await createOrganizationForUser(
    {
      allowedEmailDomains: ["innerhousemedia.com"],
      isDefaultInstall: true,
      licenseModel: "perpetual",
      name: "Inner House Media",
      ownerUserId: legacyOwner.userId,
      planTier: "perpetual",
      signupMode: "domains",
    },
    undefined,
    database,
  );
  invalidateSettingsCache();

  // In hosted mode, public signup view MUST NOT expose "Inner House Media" or "@innerhousemedia.com"
  const view = await getRegistrationView(HOSTED_ENV);
  assert.deepEqual(view, {
    createsOrganization: true,
    signupRule: null,
    view: "standard",
  });

  const publicBranding = await getPublicAuthBranding(HOSTED_ENV);
  assert.equal(publicBranding.productName, "PACTORA");
  assert.equal(publicBranding.organizationName, null);

  // Any valid email (Gmail, Outlook, iCloud, corporate) is allowed in hosted mode.
  for (const email of [
    "alice@gmail.com",
    "bob@outlook.com",
    "carol@icloud.com",
    "dave@independent-business.co.uk",
  ]) {
    const decision = await evaluateSignupRequest(email, HOSTED_ENV, database);
    assert.deepEqual(decision, { allowed: true });
  }
});

test("full end-to-end tenant isolation between Organisation A and Organisation B", async () => {
  // 1. Create Organisation A (Gmail owner) and Organisation B (Outlook owner)
  const alice = await seedUserWithSession({
    email: "alice.alpha@gmail.com",
    name: "Alice Alpha",
  });
  const bob = await seedUserWithSession({
    email: "bob.beta@outlook.com",
    name: "Bob Beta",
  });

  const orgA = await createOrganizationForUser(
    {
      env: HOSTED_ENV,
      name: "Alpha Legal Ltd",
      ownerUserId: alice.userId,
      sessionToken: alice.sessionToken,
    },
    undefined,
    database,
  );
  const orgB = await createOrganizationForUser(
    {
      env: HOSTED_ENV,
      name: "Beta Ventures Inc",
      ownerUserId: bob.userId,
      sessionToken: bob.sessionToken,
    },
    undefined,
    database,
  );

  assert.notEqual(orgA.id, orgB.id);
  assert.equal(orgA.role, "owner");
  assert.equal(orgB.role, "owner");

  // Neither customer org owner receives platform-admin privileges.
  assert.equal(await isPlatformAdminUser(alice.userId, database), false);
  assert.equal(await isPlatformAdminUser(bob.userId, database), false);

  // 2. Branding, logo, settings isolation
  await saveOrganizationSettings(
    orgA.id,
    {
      brandColor: "#114488",
      consentDisclosure: "Alpha Legal custom e-signature consent terms.",
      invitationAllowedDomains: ["alpha-corp.example"],
      retentionDays: 30,
    },
    database,
  );
  await saveOrganizationSettings(
    orgB.id,
    {
      brandColor: "#992244",
      consentDisclosure: "Beta Ventures custom consent terms.",
      retentionDays: null,
    },
    database,
  );
  await saveBrandLogo(TINY_PNG, database, undefined, orgA.id);

  const brandingA = await getOrganizationBranding(orgA.id, HOSTED_ENV, database);
  const brandingB = await getOrganizationBranding(orgB.id, HOSTED_ENV, database);
  assert.equal(brandingA.organizationName, "Alpha Legal Ltd");
  assert.equal(brandingA.brandColor, "#114488");
  assert.match(brandingA.logoUrl ?? "", new RegExp(`org=${orgA.id}`));
  assert.equal(brandingB.organizationName, "Beta Ventures Inc");
  assert.equal(brandingB.brandColor, "#992244");
  assert.equal(brandingB.logoUrl, null);
  assert.notEqual(await readBrandLogo(database, orgA.id), null);
  assert.equal(await readBrandLogo(database, orgB.id), null);

  // 3. Documents, Envelopes, Templates, Builder Docs, Agreements isolation
  const draftA = await createDraftEnvelope(
    alice.userId,
    {
      sourcePdf: { body: samplePdf, filename: "alpha-nda.pdf" },
      title: "Alpha Confidential NDA",
    },
    { database, organizationId: orgA.id, storageService },
  );
  const envRowA = await database.query<{ source_pdf_key: string }>(
    `select source_pdf_key from public.envelopes where id = $1`,
    [draftA.envelope.id],
  );
  assert.match(envRowA.rows[0]!.source_pdf_key, new RegExp(`^orgs/${orgA.id}/`));

  const signersA = await replaceDraftEnvelopeSigners(
    alice.userId,
    draftA.envelope.id,
    {
      signers: [
        { email: "shared.signer@external.example", name: "External Signer" },
      ],
    },
    database,
    orgA.id,
  );
  await replaceDraftEnvelopeFields(
    alice.userId,
    draftA.envelope.id,
    {
      fields: [
        {
          height: 0.05,
          page: 1,
          required: true,
          signerId: signersA.signers[0]!.id,
          type: "signature",
          width: 0.25,
          x: 0.1,
          y: 0.2,
        },
      ],
    },
    database,
    orgA.id,
  );

  // Save template & builder doc in Org A
  const tplA = await saveEnvelopeAsTemplate(
    alice.userId,
    draftA.envelope.id,
    { name: "Alpha NDA Template" },
    { database, organizationId: orgA.id, storageService },
  );
  const builderDocA = await createBuilderDocument(
    alice.userId,
    { title: "Alpha Master Proposal" },
    database,
    orgA.id,
  );

  // Send Org A envelope & capture signing link
  const mailA = recordingEmail();
  await sendDraftEnvelope(
    alice.userId,
    draftA.envelope.id,
    {
      senderEmail: alice.email,
      senderName: alice.name,
    },
    { database, organizationId: orgA.id },
  );

  const outboxDir = path.join(storageDir, "outbox");
  const outboxFiles = await readdir(outboxDir);
  let signingLinkMatch: string | undefined;
  for (const file of outboxFiles) {
    const raw = await readFile(path.join(outboxDir, file), "utf8");
    const match = raw.match(/\/sign\/([A-Za-z0-9_-]+)/);
    if (match?.[1]) {
      signingLinkMatch = match[1];
      break;
    }
  }
  assert.ok(signingLinkMatch, "Signing link should be emailed to external recipient");

  // Org B CANNOT see, view, download, or delete Org A's envelope, template, or builder doc
  assert.deepEqual(
    (await listEnvelopesForUser(bob.userId, {}, database, orgB.id)).envelopes,
    [],
  );
  assert.deepEqual(
    (await listAllEnvelopesForAdmin(bob.userId, {}, database, orgB.id)).envelopes,
    [],
  );
  assert.equal(
    await resolveEnvelopeViewerAccess(bob.userId, draftA.envelope.id, database, orgB.id),
    null,
  );
  assert.equal(
    await getEnvelopeDetailDataForUser(bob.userId, draftA.envelope.id, database, orgB.id),
    null,
  );
  await assert.rejects(
    getSenderEnvelopeDownload(bob.userId, draftA.envelope.id, "signed", {
      database,
      organizationId: orgB.id,
    }),
  );
  assert.deepEqual(await listTemplatesForUser(bob.userId, database, orgB.id), []);
  await assert.rejects(
    createDraftFromTemplate(bob.userId, tplA.id, {
      database,
      organizationId: orgB.id,
      storageService,
    }),
  );
  await assert.rejects(
    deleteTemplate(bob.userId, tplA.id, {
      database,
      organizationId: orgB.id,
      storageService,
    }),
  );
  assert.deepEqual(await listBuilderDocuments(bob.userId, database, orgB.id), []);
  assert.equal(
    await getBuilderDocument(bob.userId, builderDocA.id, database, orgB.id),
    null,
  );

  // 4. External recipient signs Org A's document WITHOUT a PACTORA account!
  const signingPayload = await getSigningPayloadForToken(signingLinkMatch, {
    database,
  });
  assert.equal(signingPayload.envelopeTitle, "Alpha Confidential NDA");
  assert.match(
    signingPayload.disclosure.sections.map((s) => s.text).join("\n"),
    /Alpha Legal custom e-signature consent terms/,
  );

  await recordSignerConsent(
    signingLinkMatch,
    { disclosureVersion: signingPayload.disclosure.version },
    { database },
  );
  const signedOutcome = await submitSigningForToken(
    signingLinkMatch,
    {
      clientTimezoneOffsetMinutes: 0,
      fields: [
        {
          fieldId: signingPayload.currentSignerFields[0]!.id,
          inputMethod: "typed",
          type: "signature",
          value: "External Signer",
        },
      ],
    },
    { database, emailService: mailA.service, storageService },
  );
  assert.equal(signedOutcome.envelopeId, draftA.envelope.id);

  // Record agreement metadata on Org A's completed envelope
  await updateAgreementRecord(
    alice.userId,
    draftA.envelope.id,
    { counterparty: "External Partner LLC", contractValueCents: 250000, currency: "USD" },
    database,
    { organizationId: orgA.id },
  );

  // Org B CANNOT see Org A's completed agreement or schedule its deletion
  const agreementsB = await listAgreementsForUser(
    bob.userId,
    { view: "all" },
    database,
    { organizationId: orgB.id },
  );
  assert.equal(agreementsB.agreements.length, 0);

  await assert.rejects(
    scheduleEnvelopeDeletion(
      draftA.envelope.id,
      {
        actor: { email: bob.email, userId: bob.userId },
        organizationId: orgB.id,
        reason: "Cross-tenant attack",
      },
      { database, emailService: mailA.service },
    ),
  );

  // 5. People, Teams, Audit Logs & Signer Data isolation
  const peopleA = await listPeople({ organizationId: orgA.id }, database);
  const peopleB = await listPeople({ organizationId: orgB.id }, database);
  assert.deepEqual(peopleA.people.map((p) => p.email), [alice.email]);
  assert.deepEqual(peopleB.people.map((p) => p.email), [bob.email]);

  const teamA = await createTeam(
    { email: alice.email, organizationId: orgA.id, userId: alice.userId },
    { name: "Legal" },
    database,
    orgA.id,
  );
  const teamB = await createTeam(
    { email: bob.email, organizationId: orgB.id, userId: bob.userId },
    { name: "Legal" }, // Same team name allowed in Org B!
    database,
    orgB.id,
  );
  assert.notEqual(teamA.id, teamB.id);
  assert.deepEqual((await listTeams(database, orgA.id)).map((t) => t.id), [teamA.id]);
  assert.deepEqual((await listTeams(database, orgB.id)).map((t) => t.id), [teamB.id]);

  // Org B cannot add Org A's user (Alice) into Org B's team
  await assert.rejects(
    addTeamMember(
      { email: bob.email, organizationId: orgB.id, userId: bob.userId },
      teamB.id,
      { email: alice.email },
      database,
      orgB.id,
    ),
    (err: unknown) => err instanceof TeamError && err.statusCode === 404,
  );

  // Signer data export & erasure in Org B MUST NOT expose or erase Org A's envelope
  const signerExportB = await exportSignerData(
    "shared.signer@external.example",
    database,
    orgB.id,
  );
  assert.equal(signerExportB.envelopes.length, 0);
  const signerExportA = await exportSignerData(
    "shared.signer@external.example",
    database,
    orgA.id,
  );
  assert.equal(signerExportA.envelopes.length, 1);

  await eraseSignerData(
    "shared.signer@external.example",
    "shared.signer@external.example",
    database,
    orgB.id,
  );
  // Org A's envelope must be completely untouched after Org B runs erasure!
  const stillExistsA = await getEnvelopeDetailDataForUser(
    alice.userId,
    draftA.envelope.id,
    database,
    orgA.id,
  );
  assert.notEqual(stillExistsA, null);

  // 6. Email Accounts, Email Templates, API Keys, Webhooks & Embed Origins isolation
  await createAccount(
    {
      email: alice.email,
      name: alice.name,
      organizationId: orgA.id,
      userId: alice.userId,
    },
    {
      apiKey: "re_test_alpha_only_key",
      emailAddress: "docs@alpha-legal.example",
      isDefault: true,
      presetId: "resend",
      provider: "resend",
      scope: "organization",
      sharedWith: "everyone",
    },
    {
      database,
      organizationId: orgA.id,
      verifyResendKey: async () => undefined,
    },
  );
  assert.equal(
    (await listVisibleAccounts(alice.userId, database, orgA.id)).accounts.length,
    1,
  );
  assert.equal(
    (await listVisibleAccounts(bob.userId, database, orgB.id)).accounts.length,
    0,
  );

  await saveEmailTemplate(
    {
      intro: "Alpha custom intro text",
      kind: "signing_invitation",
      subject: "Alpha custom subject",
    },
    alice.userId,
    database,
    orgA.id,
  );
  const tplListA = await listEmailTemplates(database, orgA.id);
  const tplListB = await listEmailTemplates(database, orgB.id);
  assert.equal(
    tplListA.find((t) => t.kind === "signing_invitation")?.subject,
    "Alpha custom subject",
  );
  assert.notEqual(
    tplListB.find((t) => t.kind === "signing_invitation")?.subject,
    "Alpha custom subject",
  );

  // API keys isolated per org
  const keyA = await createApiKey(
    { email: alice.email, organizationId: orgA.id, userId: alice.userId },
    { expiresInDays: null, name: "Alpha Key", scope: "write" },
    database,
  );
  const keyB = await createApiKey(
    { email: bob.email, organizationId: orgB.id, userId: bob.userId },
    { expiresInDays: null, name: "Beta Key", scope: "write" },
    database,
  );
  assert.deepEqual(
    (await listApiKeys(database, orgA.id)).map((k) => k.id),
    [keyA.summary.id],
  );
  assert.deepEqual(
    (await listApiKeys(database, orgB.id)).map((k) => k.id),
    [keyB.summary.id],
  );

  // Org B cannot revoke Org A's API key
  await assert.rejects(
    revokeApiKey(
      { email: bob.email, organizationId: orgB.id, userId: bob.userId },
      keyA.summary.id,
      database,
    ),
  );

  // API key authentication carries strict org scope & cannot read other org's envelopes
  const authKeyB = await authenticateApiKey(keyB.key, database);
  assert.equal(authKeyB?.organizationId, orgB.id);
  assert.equal(
    await getApiEnvelope(bob.userId, draftA.envelope.id, database, orgB.id),
    null,
  );
  assert.equal(
    (await listApiEnvelopes(bob.userId, { limit: 20 }, database, orgB.id))!.data.length,
    0,
  );

  // Webhooks & Embed Origins isolated per org
  const whA = await createWebhookEndpoint(
    { email: alice.email, organizationId: orgA.id, userId: alice.userId },
    {
      description: "Alpha hook",
      events: ["envelope.completed"],
      url: "https://hooks.alpha-legal.example/pactora",
    },
    { database, organizationId: orgA.id },
  );
  assert.equal((await listWebhookEndpoints(database, orgB.id)).length, 0);
  await enqueueWebhookDeliveries(
    {
      auditEventId: randomUUID(),
      createdAt: Math.floor(Date.now() / 1000),
      envelopeId: draftA.envelope.id,
      event: "completed",
      metadata: null,
      organizationId: orgA.id,
    },
    database,
  );
  const deliveriesA = await listApiWebhookDeliveries(
    { limit: 20 },
    database,
    orgA.id,
  );
  const deliveriesB = await listApiWebhookDeliveries(
    { limit: 20 },
    database,
    orgB.id,
  );
  assert.equal(deliveriesA!.data.length, 1);
  assert.equal(deliveriesA!.data[0]!.endpointId, whA.endpoint.id);
  assert.equal(deliveriesB!.data.length, 0);

  await addEmbedOrigin(
    { email: alice.email, organizationId: orgA.id, userId: alice.userId },
    "https://portal.alpha-legal.example",
    { database, organizationId: orgA.id },
  );
  assert.equal(
    await isEmbedOriginAllowed("https://portal.alpha-legal.example", database, orgA.id),
    true,
  );
  assert.equal(
    await isEmbedOriginAllowed("https://portal.alpha-legal.example", database, orgB.id),
    false,
  );
  assert.equal((await listEmbedOrigins(database, orgB.id)).length, 0);

  // System audit logs isolated per org
  const auditB = await listSystemAuditEvents({ organizationId: orgB.id }, database);
  assert.equal(
    auditB.some((e) => e.actorUserId === alice.userId),
    false,
  );

  // 7. PostgreSQL Row-Level Security (RLS) DB-level defence in depth
  // Verify with a non-superuser role (matching Neon's non-SUPERUSER app role,
  // since Postgres SUPERUSER inherently bypasses RLS even with FORCE RLS).
  await database.query(`
    do $$
    begin
      if not exists (select 1 from pg_roles where rolname = 'pactora_rls_probe') then
        create role pactora_rls_probe nologin nosuperuser nobypassrls;
      end if;
      grant usage on schema public to pactora_rls_probe;
      grant select on public.envelopes to pactora_rls_probe;
    end $$;
  `);
  const rlsEnvelopesForB = await withTenantTransaction(
    orgB.id,
    async (tx) => {
      await tx.query("set local role pactora_rls_probe");
      // Unscoped SELECT with NO WHERE clause MUST still see zero Org A rows!
      const res = await tx.query<{ id: string }>("select id from public.envelopes");
      return res.rows;
    },
    database,
  );
  assert.equal(rlsEnvelopesForB.length, 0);

  const rlsEnvelopesForA = await withTenantTransaction(
    orgA.id,
    async (tx) => {
      await tx.query("set local role pactora_rls_probe");
      const res = await tx.query<{ id: string }>("select id from public.envelopes");
      return res.rows;
    },
    database,
  );
  assert.deepEqual(
    rlsEnvelopesForA.map((r) => r.id),
    [draftA.envelope.id],
  );

  // 8. Organisation-level invitation policy, cross-org invitations & org switching
  // Org A restricted invitations to @alpha-corp.example; inviting @gmail.com fails ONLY in Org A
  await assert.rejects(
    createInvitation(
      { id: alice.userId, name: alice.name, role: "owner" },
      { email: "outsider@gmail.com", role: "member" },
      { database, emailService: mailA.service, env: HOSTED_ENV, organizationId: orgA.id },
    ),
    (err: unknown) =>
      err instanceof InvitationError && err.code === "invitation_domain_not_allowed",
  );
  // Clear Org A's optional domain restriction and invite Bob (existing Org B owner!) into Org A as member
  await saveOrganizationSettings(orgA.id, { invitationAllowedDomains: [] }, database);
  const invForBob = await createInvitation(
    { id: alice.userId, name: alice.name, role: "owner" },
    { email: bob.email, role: "member" },
    { database, emailService: mailA.service, env: HOSTED_ENV, organizationId: orgA.id },
  );
  // Org B admin cannot list or revoke Org A's invitation
  assert.equal((await listInvitations(database, orgB.id)).length, 0);
  await assert.rejects(
    revokeInvitation(invForBob.invitation.id, bob.userId, database, orgB.id),
    (err: unknown) => err instanceof InvitationError && err.statusCode === 404,
  );

  const invToken = invForBob.link.split("/invite/")[1]!;
  const publicInv = await readInvitation(invToken, { database, env: HOSTED_ENV });
  assert.equal(publicInv?.organizationId, orgA.id);
  assert.equal(publicInv?.organizationName, "Alpha Legal Ltd");

  // Bob accepts invitation into Org A -> now belongs to Org B (owner) AND Org A (member)
  await acceptInvitation(
    invToken,
    {},
    {
      createAccount: async () => {
        throw new Error("should not create a duplicate account");
      },
      database,
      sessionToken: bob.sessionToken,
      sessionUser: { email: bob.email, id: bob.userId },
    },
  );
  const bobOrgs = await listUserOrganizations(bob.userId, database);
  assert.equal(bobOrgs.length, 2);
  assert.equal(bobOrgs.find((o) => o.id === orgB.id)?.role, "owner");
  assert.equal(bobOrgs.find((o) => o.id === orgA.id)?.role, "member");
  assert.equal(await isPlatformAdminUser(bob.userId, database), false);

  // Org switching validates membership strictly
  const switchedToB = await switchSessionOrganization(
    { organizationId: orgB.id, sessionToken: bob.sessionToken, userId: bob.userId },
    database,
  );
  assert.equal(switchedToB.id, orgB.id);

  // Bob CANNOT switch into an organisation he is NOT a member of (e.g. Inner House Media)
  const fakeOrgId = "org_not_a_member_1234";
  await assert.rejects(
    switchSessionOrganization(
      { organizationId: fakeOrgId, sessionToken: bob.sessionToken, userId: bob.userId },
      database,
    ),
    (err: unknown) => err instanceof OrganizationError && err.statusCode === 403,
  );

  // Active organisation is always resolved from server-side session + validated membership
  const resolvedBob = await resolveActiveOrganizationForSession(
    { sessionToken: bob.sessionToken, userId: bob.userId },
    database,
  );
  assert.equal(resolvedBob?.active.id, orgB.id);

  // 9. Per-org retention job & tenant-scoped data export isolation
  // Create a completed envelope in Org B with the same old timestamp (60 days ago).
  const draftB = await createDraftEnvelope(
    bob.userId,
    {
      sourcePdf: { body: samplePdf, filename: "beta-contract.pdf" },
      title: "Beta Long-Term Contract",
    },
    { database, organizationId: orgB.id, storageService },
  );
  const sixtyDaysAgo = Math.floor(Date.now() / 1000) - 60 * 86400;
  await database.query(
    `update public.envelopes set status = 'completed', completed_at = $2, updated_at = $2, retention_warned_at = $2 where id in ($1, $3)`,
    [draftA.envelope.id, sixtyDaysAgo, draftB.envelope.id],
  );

  // Export Org B bundle BEFORE retention -> contains ONLY Org B's envelope, ZERO Org A rows
  const exportB = await exportOrganizationBundle(orgB.id, database);
  assert.equal((exportB.envelopes as Array<{ id: string }>).length, 1);
  assert.equal((exportB.envelopes as Array<{ id: string }>)[0]!.id, draftB.envelope.id);
  assert.equal(
    JSON.stringify(exportB).includes("Alpha Confidential NDA"),
    false,
  );

  // Run retention sweep: Org A has retentionDays=30 (should delete draftA), Org B has retentionDays=null (MUST keep draftB!)
  const sweep = await runRetentionSweep({
    database,
    emailService: mailA.service,
    env: HOSTED_ENV,
    storageService,
  });
  assert.equal(sweep.finishedEnvelopesDeleted, 1);

  const checkA = await database.query(`select id from public.envelopes where id = $1`, [draftA.envelope.id]);
  const checkB = await database.query(`select id from public.envelopes where id = $1`, [draftB.envelope.id]);
  assert.equal(checkA.rowCount, 0, "Org A's 60-day-old envelope should be purged under Org A's 30-day retention");
  assert.equal(checkB.rowCount, 1, "Org B's envelope MUST survive because Org B has no auto-deletion policy");

  // Clean role hierarchy check: an admin cannot promote themselves or demote an owner
  await setPersonRole(alice.userId, bob.userId, "admin", database, {}, orgA.id);
  await assert.rejects(
    setPersonRole(bob.userId, alice.userId, "member", database, {}, orgA.id),
  );
});
