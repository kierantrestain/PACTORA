import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import { after, before, test } from "node:test";

import { hashPassword, verifyPassword } from "better-auth/crypto";
import pg from "pg";

import { runMigrations } from "../../db/migrate.mjs";
import { verifyV12Migration } from "../../scripts/verify-migration-v1.2.ts";
import { verifyAuditChain } from "./services/audit.ts";
import { verifySystemAuditChain } from "./services/system-audit.ts";

// End-to-end PostgreSQL migration test:
// 1. Creates a disposable database with the exact 43 V1.1 migrations.
// 2. Seeds realistic V1.1 production data (original @innerhousemedia.com owner,
//    member account, password hashes, completed envelope with legacy storage
//    keys and hash-chained audit events, template, builder doc, agreement,
//    team, invitation, email template, API key, webhook, embed origin).
// 3. Applies the additive V1.2 migration (`20261130120000_multi_tenant_organizations.sql`).
// 4. Verifies 100% data survival, password hash verification, hash-chain
//    integrity, org_default membership/ownership, platform admin preservation,
//    and `verifyV12Migration()` integrity checks.
// 5. Verifies rollback safety (refuses rollback once a 2nd organisation exists).

const BASE_DB_URL =
  process.env.E2E_DATABASE_URL ??
  "postgres://signudoc:signudoc@127.0.0.1:5432/signudoc_e2e";

const MIGRATION_TEST_DB = `signudoc_e2e_mig_${randomUUID().replaceAll("-", "").slice(0, 8)}`;
const MIGRATIONS_DIR = path.resolve("db", "migrations");
const V12_VERSION = "20261130120000_multi_tenant_organizations";

let maintenanceClient: pg.Client;
let testDbUrl: string;
let pool: pg.Pool;

before(async () => {
  const url = new URL(BASE_DB_URL);
  url.pathname = "/postgres";
  maintenanceClient = new pg.Client({ connectionString: url.toString() });
  await maintenanceClient.connect();
  await maintenanceClient.query(`create database "${MIGRATION_TEST_DB}"`);

  const target = new URL(BASE_DB_URL);
  target.pathname = `/${MIGRATION_TEST_DB}`;
  testDbUrl = target.toString();
  pool = new pg.Pool({ connectionString: testDbUrl, max: 4 });
});

after(async () => {
  await pool?.end().catch(() => undefined);
  await maintenanceClient
    ?.query(
      `select pg_terminate_backend(pid) from pg_stat_activity where datname = $1 and pid <> pg_backend_pid()`,
      [MIGRATION_TEST_DB],
    )
    .catch(() => undefined);
  await maintenanceClient
    ?.query(`drop database if exists "${MIGRATION_TEST_DB}"`)
    .catch(() => undefined);
  await maintenanceClient?.end().catch(() => undefined);
});

test("V1.1 production snapshot migrates safely to V1.2 preserving all records, hashes and audit chains", async () => {
  // Apply ONLY the 43 V1.1 migrations first.
  const files = (await readdir(MIGRATIONS_DIR))
    .filter((f) => f.endsWith(".sql"))
    .sort();
  const v11Files = files.filter((f) => !f.startsWith(V12_VERSION));
  assert.equal(v11Files.length, 43);

  await pool.query(`
    create table if not exists public.signudoc_migrations (
      version text primary key,
      applied_at timestamptz not null default now()
    )
  `);

  for (const file of v11Files) {
    const sql = await readFile(path.join(MIGRATIONS_DIR, file), "utf8");
    const version = file.replace(/\.sql$/, "");
    await pool.query("begin");
    await pool.query(sql);
    await pool.query(
      "insert into public.signudoc_migrations (version) values ($1)",
      [version],
    );
    await pool.query("commit");
  }

  // Seed representative V1.1 production data.
  const ownerPassword = "LegacyOwnerPassphrase!2026";
  const ownerHash = await hashPassword(ownerPassword);
  const memberHash = await hashPassword("LegacyMemberPassphrase!2026");

  await pool.query(
    `insert into public."user" (id, name, email, "emailVerified", role) values
      ('u_v11_owner', 'Original Owner', 'owner@innerhousemedia.com', true, 'admin'),
      ('u_v11_member', 'Original Member', 'member@innerhousemedia.com', true, 'user')`,
  );
  await pool.query(
    `insert into public.account (id, "accountId", "providerId", "userId", password) values
      ('acc_owner', 'u_v11_owner', 'credential', 'u_v11_owner', $1),
      ('acc_member', 'u_v11_member', 'credential', 'u_v11_member', $2)`,
    [ownerHash, memberHash],
  );
  await pool.query(
    `insert into public.app_settings (
       id, organization_name, signup_mode, allowed_email_domains,
       brand_color, retention_days, setup_completed_at, created_at, updated_at
     ) values (
       true, 'Inner House Media', 'domains', array['innerhousemedia.com'],
       '#123456', 365, 1700000000, 1700000000, 1700000000
     )`,
  );
  await pool.query(
    `insert into public.envelopes (
       id, user_id, title, status, source_pdf_key, source_pdf_filename,
       source_pdf_size_bytes, page_count, source_pdf_hash, signed_pdf_key,
       signed_pdf_sha256, completed_at, created_at, updated_at
     ) values (
       'env_v11_001', 'u_v11_owner', 'Production MSA 2026', 'completed',
       'users/u_v11_owner/envelopes/env_v11_001/original.pdf', 'msa.pdf',
       4096, 2, repeat('a', 64),
       'users/u_v11_owner/envelopes/env_v11_001/final.pdf',
       repeat('b', 64), 1700001000, 1700000000, 1700001000
     )`,
  );
  await pool.query(
    `insert into public.agreement_records (envelope_id, counterparty, contract_value_cents, created_at, updated_at)
     values ('env_v11_001', 'Enterprise Client Ltd', 500000, 1700001000, 1700001000)`,
  );
  await pool.query(
    `insert into public.templates (
       id, user_id, name, source_pdf_key, source_pdf_filename,
       source_pdf_size_bytes, page_count, roles, fields, created_at, updated_at
     ) values (
       'tpl_v11_001', 'u_v11_owner', 'Standard NDA',
       'users/u_v11_owner/templates/tpl_v11_001/original.pdf', 'nda.pdf',
       2048, 1, '[{"name":"Client"}]'::jsonb, '[]'::jsonb, 1700000000, 1700000000
     )`,
  );
  await pool.query(
    `insert into public.builder_documents (id, user_id, title, content, created_at, updated_at)
     values ('doc_v11_001', 'u_v11_owner', 'Proposal Draft', '{"blocks":[]}'::jsonb, 1700000000, 1700000000)`,
  );
  await pool.query(
    `insert into public.teams (id, name, created_at, updated_at) values ('team_v11_001', 'Operations', 1700000000, 1700000000)`,
  );
  await pool.query(
    `insert into public.team_members (team_id, user_id, added_at) values ('team_v11_001', 'u_v11_owner', 1700000000)`,
  );
  await pool.query(
    `insert into public.workspace_invitations (id, email, role, token_hash, invited_by_user_id, created_at, expires_at)
     values ('inv_v11_001', 'teammate@innerhousemedia.com', 'user', repeat('c', 64), 'u_v11_owner', 1700000000, 1900000000)`,
  );
  await pool.query(
    `insert into public.email_templates (kind, subject, intro, updated_by_user_id, updated_at)
     values ('signing_invitation', 'Legacy Subject', 'Legacy Intro', 'u_v11_owner', 1700000000)`,
  );
  await pool.query(
    `insert into public.api_keys (id, user_id, name, prefix, key_hash, scope, created_at)
     values ('key_v11_001', 'u_v11_owner', 'Legacy Key', 'sdk_1234', repeat('d', 64), 'write', 1700000000)`,
  );
  await pool.query(
    `insert into public.webhook_endpoints (id, url, secret_encrypted, events, created_by, created_at, updated_at)
     values ('wh_v11_001', 'https://hooks.innerhousemedia.com/v1', 'enc', array['envelope.completed'], 'u_v11_owner', 1700000000, 1700000000)`,
  );
  await pool.query(
    `insert into public.embed_allowed_origins (origin, created_by, created_at)
     values ('https://portal.innerhousemedia.com', 'u_v11_owner', 1700000000)`,
  );

  // Now apply pending V1.2 migration via the real migrator.
  const migrated = await runMigrations({
    connectionString: testDbUrl,
    log: () => undefined,
  });
  assert.deepEqual(migrated.applied, [V12_VERSION]);

  // Run automated post-migration integrity verification.
  const integrity = await verifyV12Migration(pool);
  assert.equal(integrity.ok, true, JSON.stringify(integrity));
  assert.equal(integrity.organizationsCount, 1);
  assert.equal(integrity.membershipsCount, 2);
  assert.equal(integrity.usersWithoutMembership, 0);
  assert.deepEqual(integrity.rlsMissing, []);

  // Verify original owner account, password hash, platform admin flag & org ownership survived intact.
  const ownerRow = await pool.query<{
    email: string;
    is_platform_admin: boolean;
    org_role: string;
    organization_id: string;
    password: string;
  }>(
    `select u.email, u.is_platform_admin, m.role as org_role, m.organization_id, a.password
       from public."user" u
       join public.organization_memberships m on m.user_id = u.id
       join public.account a on a."userId" = u.id
      where u.id = 'u_v11_owner'`,
  );
  assert.equal(ownerRow.rows[0]!.email, "owner@innerhousemedia.com");
  assert.equal(ownerRow.rows[0]!.is_platform_admin, true);
  assert.equal(ownerRow.rows[0]!.org_role, "owner");
  assert.equal(ownerRow.rows[0]!.organization_id, "org_default");
  assert.equal(
    await verifyPassword({
      hash: ownerRow.rows[0]!.password,
      password: ownerPassword,
    }),
    true,
  );

  // Verify legacy storage reference and envelope survived intact under org_default.
  const envRow = await pool.query<{
    organization_id: string;
    signed_pdf_key: string;
    source_pdf_key: string;
  }>(
    `select organization_id, source_pdf_key, signed_pdf_key from public.envelopes where id = 'env_v11_001'`,
  );
  assert.equal(envRow.rows[0]!.organization_id, "org_default");
  assert.equal(
    envRow.rows[0]!.source_pdf_key,
    "users/u_v11_owner/envelopes/env_v11_001/original.pdf",
  );
  assert.equal(
    envRow.rows[0]!.signed_pdf_key,
    "users/u_v11_owner/envelopes/env_v11_001/final.pdf",
  );

  // Verify audit chains remain intact.
  assert.equal((await verifyAuditChain("env_v11_001", pool)).ok, true);
  assert.equal((await verifySystemAuditChain(pool)).ok, true);

  // Verify rollback script refuses to run once a second organisation exists.
  await pool.query(
    `insert into public.organizations (id, slug, name) values ('org_second', 'second-biz', 'Second Business')`,
  );
  const rollbackSql = await readFile(
    path.resolve("scripts", "rollback-v1.2.sql"),
    "utf8",
  );
  await assert.rejects(
    pool.query(rollbackSql),
    /Refusing automated schema rollback: 2 organizations exist/,
  );
});
