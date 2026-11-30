import pg from "pg";

import { runMigrations } from "../../../db/migrate.mjs";
import {
  lockEnvelopeAuditChain,
  recordAuditEvent,
  type RecordAuditEventInput,
} from "../services/audit.ts";

// For the tests that need a real Postgres (npm run test:db). They use the
// same disposable database as the end-to-end test and bring its schema up
// to date. Some of them empty its accounts and settings, which the
// end-to-end test does on every run anyway.

const DEFAULT_TEST_DATABASE_URL =
  "postgres://signudoc:signudoc@127.0.0.1:5432/signudoc_e2e";

async function ensureDatabaseExists(connectionString: string, name: string) {
  const maintenanceUrl = new URL(connectionString);

  maintenanceUrl.pathname = "/postgres";

  const client = new pg.Client({
    connectionString: maintenanceUrl.toString(),
  });

  try {
    await client.connect();

    const existing = await client.query(
      "select 1 from pg_database where datname = $1",
      [name],
    );

    if (existing.rowCount === 0) {
      await client.query(`create database "${name}"`);
    }
  } catch {
    // No access to the maintenance database: assume the test database was
    // made some other way and let the connection below report any problem.
  } finally {
    await client.end().catch(() => undefined);
  }
}

const LEGACY_TENANT_TABLES = [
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

async function removeLegacyTestCompatTriggers(pool: pg.Pool): Promise<void> {
  await pool.query(
    `drop trigger if exists _test_legacy_user_membership on public."user"`,
  );
  await pool.query(
    `drop function if exists public._test_legacy_sync_user_membership()`,
  );
  await pool.query(
    `drop trigger if exists _test_legacy_app_settings_sync on public.app_settings`,
  );
  await pool.query(
    `drop function if exists public._test_legacy_sync_app_settings()`,
  );

  for (const table of LEGACY_TENANT_TABLES) {
    await pool.query(
      `drop trigger if exists _test_legacy_default_org on public.${table}`,
    );
  }

  await pool.query(
    `drop function if exists public._test_legacy_fill_default_org()`,
  );
}

/**
 * Test-database-only compatibility shims so pre-V1.2 `.dbtest.ts` regression
 * suites that insert raw SQL fixtures directly into `public."user"` or
 * `public.envelopes` without `organization_id` still exercise the real V1.2
 * schema and application code. Never installed in production migrations, and
 * explicitly disabled via `{ legacyFixtureCompat: false }` in V1.2
 * multi-tenant isolation and migration tests.
 */
async function installLegacyTestCompatTriggers(pool: pg.Pool): Promise<void> {
  await pool.query(`
    insert into public.organizations (
      id, slug, name, is_default_install, license_model, plan_tier, entitlement_status
    )
    values ('org_default', 'default', 'PACTORA', true, 'perpetual', 'perpetual', 'active')
    on conflict (id) do nothing
  `);

  await pool.query(`
    create or replace function public._test_legacy_sync_user_membership()
    returns trigger
    language plpgsql
    as $$
    declare
      default_org_id text;
      mapped_role text;
    begin
      select id into default_org_id
        from public.organizations
       order by is_default_install desc, created_at asc, id asc
       limit 1;

      if default_org_id is null then
        insert into public.organizations (
          id, slug, name, is_default_install, license_model, plan_tier, entitlement_status
        )
        values ('org_default', 'default', 'PACTORA', true, 'perpetual', 'perpetual', 'active')
        on conflict (id) do nothing;
        default_org_id := 'org_default';
      end if;

      mapped_role := case when new.role = 'admin' then 'owner' else 'member' end;

      if tg_op = 'INSERT' then
        insert into public.organization_memberships (
          organization_id, user_id, role,
          identity_verified_at, identity_verified_by,
          identity_verification_note, identity_verified_name,
          identity_verified_email
        )
        values (
          default_org_id, new.id, mapped_role,
          new.identity_verified_at, new.identity_verified_by,
          new.identity_verification_note, new.identity_verified_name,
          new.identity_verified_email
        )
        on conflict (organization_id, user_id) do nothing;
      elsif tg_op = 'UPDATE' then
        if new.role is distinct from old.role then
          update public.organization_memberships
             set role = mapped_role,
                 updated_at = extract(epoch from now())::bigint
           where organization_id = default_org_id
             and user_id = new.id;
        end if;
        if new.identity_verified_at is distinct from old.identity_verified_at
           or new.identity_verified_name is distinct from old.identity_verified_name
           or new.identity_verified_email is distinct from old.identity_verified_email then
          update public.organization_memberships
             set identity_verified_at = new.identity_verified_at,
                 identity_verified_by = new.identity_verified_by,
                 identity_verification_note = new.identity_verification_note,
                 identity_verified_name = new.identity_verified_name,
                 identity_verified_email = new.identity_verified_email,
                 updated_at = extract(epoch from now())::bigint
           where organization_id = default_org_id
             and user_id = new.id;
        end if;
      end if;

      return new;
    end;
    $$
  `);

  await pool.query(`
    drop trigger if exists _test_legacy_user_membership on public."user";
    create trigger _test_legacy_user_membership
      after insert or update of role, identity_verified_at, identity_verified_name, identity_verified_email on public."user"
      for each row
      execute function public._test_legacy_sync_user_membership()
  `);

  await pool.query(`
    create or replace function public._test_legacy_sync_app_settings()
    returns trigger
    language plpgsql
    as $$
    begin
      if tg_op = 'DELETE' then
        update public.organizations
           set name = 'PACTORA',
               allowed_email_domains = '{}',
               brand_color = null,
               consent_disclosure = null,
               email_ready_at = null,
               part11_mode = false,
               privacy_url = null,
               require_two_factor = false,
               retention_days = null,
               sender_address = null,
               session_idle_minutes = null,
               session_max_hours = null,
               signup_mode = 'open',
               support_address = null,
               terms_url = null
         where is_default_install = true;
        return old;
      end if;

      update public.organizations
         set name = coalesce(nullif(btrim(new.organization_name), ''), 'PACTORA'),
             allowed_email_domains = coalesce(new.allowed_email_domains, '{}'),
             brand_color = new.brand_color,
             consent_disclosure = new.consent_disclosure,
             email_ready_at = new.email_ready_at,
             part11_mode = coalesce(new.part11_mode, false),
             privacy_url = new.privacy_url,
             require_two_factor = coalesce(new.require_two_factor, false),
             retention_days = new.retention_days,
             sender_address = new.sender_address,
             session_idle_minutes = new.session_idle_minutes,
             session_max_hours = new.session_max_hours,
             signup_mode = coalesce(new.signup_mode, 'closed'),
             support_address = new.support_address,
             terms_url = new.terms_url
       where is_default_install = true;

      return new;
    end;
    $$
  `);

  await pool.query(`
    drop trigger if exists _test_legacy_app_settings_sync on public.app_settings;
    create trigger _test_legacy_app_settings_sync
      after insert or update or delete on public.app_settings
      for each row
      execute function public._test_legacy_sync_app_settings()
  `);

  await pool.query(`
    create or replace function public._test_legacy_fill_default_org()
    returns trigger
    language plpgsql
    as $$
    declare
      default_org_id text;
    begin
      if new.organization_id is null then
        select id into default_org_id
          from public.organizations
         order by is_default_install desc, created_at asc, id asc
         limit 1;

        if default_org_id is null then
          insert into public.organizations (
            id, slug, name, is_default_install, license_model, plan_tier, entitlement_status
          )
          values ('org_default', 'default', 'PACTORA', true, 'perpetual', 'perpetual', 'active')
          on conflict (id) do nothing;
          default_org_id := 'org_default';
        end if;

        new.organization_id := default_org_id;
      end if;

      return new;
    end;
    $$
  `);

  for (const table of LEGACY_TENANT_TABLES) {
    await pool.query(`
      drop trigger if exists _test_legacy_default_org on public.${table};
      create trigger _test_legacy_default_org
        before insert on public.${table}
        for each row
        execute function public._test_legacy_fill_default_org()
    `);
  }
}

export async function openTestDatabase(
  options: { legacyFixtureCompat?: boolean } = {},
): Promise<pg.Pool> {
  const connectionString =
    process.env.E2E_DATABASE_URL ?? DEFAULT_TEST_DATABASE_URL;
  const name = new URL(connectionString).pathname.replace(/^\//, "");

  if (!name.toLowerCase().includes("e2e")) {
    throw new Error(
      `Refusing to run database tests on "${name}". The test database must have "e2e" in its name.`,
    );
  }

  await ensureDatabaseExists(connectionString, name);
  await runMigrations({ connectionString, log: () => undefined });

  const pool = new pg.Pool({ connectionString, max: 12 });

  if (options.legacyFixtureCompat === false) {
    await removeLegacyTestCompatTriggers(pool);
  } else {
    await installLegacyTestCompatTriggers(pool);
  }

  return pool;
}

/**
 * Resolves once another session is waiting on a lock that `holder` has,
 * so a test can check what that session holds while it waits. Fails if
 * none does within about five seconds.
 */
export async function waitUntilBlockedBy(
  database: pg.Pool,
  holder: pg.PoolClient,
): Promise<void> {
  const self = await holder.query<{ pid: number }>(
    "select pg_backend_pid() as pid",
  );
  const holderPid = self.rows[0]?.pid;

  for (let attempt = 0; attempt < 500; attempt += 1) {
    const waiting = await database.query(
      `
        select 1
        from pg_stat_activity
        where $1::integer = any(pg_blocking_pids(pid))
        limit 1
      `,
      [holderPid],
    );

    if (waiting.rowCount) {
      return;
    }

    await new Promise((resolve) => setTimeout(resolve, 10));
  }

  throw new Error("Nothing started waiting on the held lock.");
}

type QueryFunction = (text: unknown, values?: unknown[]) => unknown;

/**
 * The same database, except that `then` runs right after one chosen
 * statement has, whether it went to the pool or to a client taken from it.
 */
export function afterStatement(
  pool: pg.Pool,
  isTheStatement: (text: string, values: unknown[]) => boolean,
  then: () => Promise<void>,
): pg.Pool {
  function intercept<T extends object>(target: T): T {
    return new Proxy(target, {
      get(object, property) {
        const value: unknown = Reflect.get(object, property);

        if (property === "query") {
          const query: QueryFunction = async (text, values) => {
            const result = await (value as QueryFunction).call(
              object,
              text,
              values,
            );

            if (
              typeof text === "string" &&
              isTheStatement(text, values ?? [])
            ) {
              await then();
            }

            return result;
          };

          return query;
        }

        if (property === "connect") {
          return async () =>
            intercept(
              await (value as () => Promise<pg.PoolClient>).call(object),
            );
        }

        return typeof value === "function"
          ? (value.bind(object) as unknown)
          : value;
      },
    });
  }

  return intercept(pool);
}

/**
 * Records an audit event the way a signer opening the signing page does,
 * timed against something else that writes to the same envelope: the
 * event's transaction takes the envelope's audit chain, `start()` gets
 * under way until it has to wait for that chain, and only then is the event
 * stored.
 *
 * Storing it checks the event's foreign key, which needs a share of the
 * envelope's row. So if `start()` holds that row too tightly while it
 * waits, each waits for the other, Postgres cancels one of them, and this
 * rejects.
 */
export async function recordAuditEventWhileWaitedOn<T>(
  database: pg.Pool,
  event: RecordAuditEventInput,
  start: () => Promise<T>,
): Promise<T> {
  const client = await database.connect();

  try {
    await client.query("begin");
    await lockEnvelopeAuditChain(event.envelopeId, client);

    const started = start();

    // Looked at below. Until then a rejection must not go unhandled.
    started.catch(() => undefined);

    for (let attempt = 0; ; attempt += 1) {
      const waiting = await database.query(
        `select 1 from pg_locks where locktype = 'advisory' and not granted limit 1`,
      );

      if (waiting.rowCount) {
        break;
      }

      if (attempt === 500) {
        throw new Error("Nothing came to wait for the audit chain.");
      }

      await new Promise((resolve) => setTimeout(resolve, 10));
    }

    await recordAuditEvent(event, client);
    await client.query("commit");

    return await started;
  } catch (error) {
    await client.query("rollback").catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
}
