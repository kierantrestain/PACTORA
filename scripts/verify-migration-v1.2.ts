#!/usr/bin/env node
// Post-migration integrity check for PACTORA V1.2 multi-tenant schema.
//
// Usage:
//   DATABASE_URL=... node --disable-warning=MODULE_TYPELESS_PACKAGE_JSON scripts/verify-migration-v1.2.ts
import pg from "pg";

import { resolveMigrationDatabaseUrl } from "../db/database-url.mjs";

const TENANT_TABLES_NOT_NULL = [
  "envelopes",
  "templates",
  "bulk_send_batches",
  "builder_documents",
  "agreement_records",
  "teams",
  "team_members",
  "workspace_invitations",
  "user_onboarding",
  "scheduled_envelope_deletions",
  "email_accounts",
  "email_account_teams",
  "email_account_preferences",
  "email_oauth_states",
  "email_templates",
  "api_keys",
  "webhook_endpoints",
  "webhook_deliveries",
  "embed_allowed_origins",
] as const;

const RLS_TABLES = [
  ...TENANT_TABLES_NOT_NULL,
  "email_deliveries",
] as const;

export type VerificationSummary = {
  migrationApplied: boolean;
  organizationsCount: number;
  membershipsCount: number;
  usersCount: number;
  usersWithoutMembership: number;
  orphanCounts: Record<string, number>;
  rlsMissing: string[];
  ok: boolean;
};

export async function verifyV12Migration(
  client: pg.Client | pg.Pool,
): Promise<VerificationSummary> {
  const mig = await client.query(
    "select 1 from public.signudoc_migrations where version = '20261130120000_multi_tenant_organizations'",
  );
  const migrationApplied = (mig.rowCount ?? 0) > 0;

  const orgs = await client.query<{ c: string }>(
    "select count(*)::text as c from public.organizations",
  );
  const memberships = await client.query<{ c: string }>(
    "select count(*)::text as c from public.organization_memberships",
  );
  const users = await client.query<{ c: string }>(
    'select count(*)::text as c from public."user"',
  );
  const unlinkedUsers = await client.query<{ c: string }>(
    `select count(*)::text as c
       from public."user" u
       where not exists (
         select 1 from public.organization_memberships m where m.user_id = u.id
       )`,
  );

  const orphanCounts: Record<string, number> = {};

  for (const table of TENANT_TABLES_NOT_NULL) {
    const res = await client.query<{ c: string }>(
      `select count(*)::text as c
         from public."${table}" t
         where t.organization_id is null
            or not exists (select 1 from public.organizations o where o.id = t.organization_id)`,
    );
    orphanCounts[table] = Number.parseInt(res.rows[0]?.c ?? "0", 10);
  }

  const rlsRes = await client.query<{
    relname: string;
    relrowsecurity: boolean;
    relforcerowsecurity: boolean;
  }>(
    `select c.relname, c.relrowsecurity, c.relforcerowsecurity
       from pg_class c
       join pg_namespace n on n.oid = c.relnamespace
       where n.nspname = 'public' and c.relname = any($1::text[])`,
    [RLS_TABLES],
  );

  const rlsMap = new Map(
    rlsRes.rows.map((r) => [r.relname, r.relrowsecurity && r.relforcerowsecurity]),
  );
  const rlsMissing = RLS_TABLES.filter((t) => !rlsMap.get(t));

  const usersWithoutMembership = Number.parseInt(
    unlinkedUsers.rows[0]?.c ?? "0",
    10,
  );
  const totalOrphans = Object.values(orphanCounts).reduce((a, b) => a + b, 0);

  return {
    migrationApplied,
    organizationsCount: Number.parseInt(orgs.rows[0]?.c ?? "0", 10),
    membershipsCount: Number.parseInt(memberships.rows[0]?.c ?? "0", 10),
    usersCount: Number.parseInt(users.rows[0]?.c ?? "0", 10),
    usersWithoutMembership,
    orphanCounts,
    rlsMissing,
    ok:
      migrationApplied &&
      usersWithoutMembership === 0 &&
      totalOrphans === 0 &&
      rlsMissing.length === 0,
  };
}

async function main() {
  const target = resolveMigrationDatabaseUrl();

  if (!target) {
    console.error("[verify-v1.2] DATABASE_URL is not set.");
    process.exitCode = 1;
    return;
  }

  const client = new pg.Client({ connectionString: target.value });
  await client.connect();

  try {
    const summary = await verifyV12Migration(client);
    console.log(JSON.stringify(summary, null, 2));

    if (!summary.ok) {
      process.exitCode = 1;
    }
  } finally {
    await client.end();
  }
}

const isDirect =
  process.argv[1] !== undefined &&
  import.meta.url.endsWith(process.argv[1].replaceAll("\\", "/"));

if (isDirect) {
  main().catch((error) => {
    console.error("[verify-v1.2] failed:", error);
    process.exitCode = 1;
  });
}
