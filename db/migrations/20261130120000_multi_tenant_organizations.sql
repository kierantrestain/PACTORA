-- PACTORA 1.2: Multi-tenant organisations, memberships, tenant-scoped resources,
-- active organisation session context, commercial entitlements, and Row-Level
-- Security defence in depth.
--
-- Additive and non-destructive: existing V1.1 installations (users, password
-- hashes, envelopes, signatures, templates, builder documents, agreements,
-- audit trails, teams, invitations, email accounts, webhooks, API keys and
-- storage references) are migrated intact into their own primary organisation
-- ('org_default') without resetting or deleting any data.

-- 1. Core organisation & membership tables ------------------------------------

create table if not exists public.organizations (
  id text primary key,
  slug text not null unique check (slug ~ '^[a-z0-9][a-z0-9-]{0,62}$'),
  name text not null check (length(btrim(name)) between 1 and 120),
  is_default_install boolean not null default false,

  -- Branding & legal
  brand_color text check (brand_color is null or brand_color ~ '^#[0-9a-f]{6}$'),
  logo_content_type text,
  logo_data bytea,
  logo_hash text,
  terms_url text,
  privacy_url text,
  support_address text,

  -- Legacy / org sender email metadata
  sender_address text,
  email_ready_at bigint,

  -- Organisation-level signup & invitation policies (never global in hosted mode)
  signup_mode text not null default 'closed'
    check (signup_mode in ('closed', 'domains', 'open')),
  allowed_email_domains text[] not null default '{}',
  invitation_allowed_domains text[] not null default '{}',

  -- Signing, security & retention policies
  consent_disclosure text
    check (consent_disclosure is null or char_length(consent_disclosure) between 1 and 6000),
  retention_days integer check (retention_days is null or retention_days >= 30),
  part11_mode boolean not null default false,
  require_two_factor boolean not null default false,
  session_idle_minutes integer
    check (session_idle_minutes is null or session_idle_minutes between 5 and 1440),
  session_max_hours integer
    check (session_max_hours is null or session_max_hours between 1 and 168),

  -- Commercial licence / subscription entitlement
  license_model text not null default 'hosted'
    check (license_model in ('hosted', 'perpetual')),
  plan_tier text not null default 'standard'
    check (plan_tier in ('free', 'standard', 'business', 'enterprise', 'perpetual')),
  entitlement_status text not null default 'active'
    check (entitlement_status in ('active', 'trialing', 'past_due', 'suspended', 'cancelled')),
  seat_limit integer check (seat_limit is null or seat_limit > 0),
  envelope_limit_monthly integer check (envelope_limit_monthly is null or envelope_limit_monthly > 0),
  entitlement_metadata jsonb not null default '{}'::jsonb,

  created_by_user_id text references public."user"(id) on delete set null,
  created_at bigint not null default extract(epoch from now())::bigint,
  updated_at bigint not null default extract(epoch from now())::bigint,

  constraint organizations_logo_check check (
    (logo_content_type is null and logo_data is null and logo_hash is null)
    or (
      logo_content_type in ('image/png', 'image/jpeg', 'image/webp')
      and logo_data is not null
      and octet_length(logo_data) between 1 and 524288
      and logo_hash ~ '^[0-9a-f]{16}$'
    )
  )
);

create unique index if not exists organizations_single_default_install
  on public.organizations ((true))
  where is_default_install;

create table if not exists public.organization_memberships (
  organization_id text not null references public.organizations(id) on delete cascade,
  user_id text not null references public."user"(id) on delete cascade,
  role text not null default 'member' check (role in ('owner', 'admin', 'member')),
  identity_verified_at bigint,
  identity_verified_by text,
  identity_verification_note text,
  identity_verified_name text,
  identity_verified_email text,
  joined_at bigint not null default extract(epoch from now())::bigint,
  updated_at bigint not null default extract(epoch from now())::bigint,
  primary key (organization_id, user_id)
);

create index if not exists org_memberships_user_idx
  on public.organization_memberships (user_id, organization_id);

create index if not exists org_memberships_org_role_idx
  on public.organization_memberships (organization_id, role);

-- 2. Platform administration & session active organisation context ----------

alter table public."user"
  add column if not exists is_platform_admin boolean not null default false;

create index if not exists user_platform_admin_idx
  on public."user" (is_platform_admin)
  where is_platform_admin;

alter table public.session
  add column if not exists active_organization_id text
    references public.organizations(id) on delete set null;

create index if not exists session_active_org_idx
  on public.session (active_organization_id)
  where active_organization_id is not null;

-- 3. Add nullable organization_id columns to all tenant-owned tables --------

alter table public.envelopes add column if not exists organization_id text;
alter table public.templates add column if not exists organization_id text;
alter table public.bulk_send_batches add column if not exists organization_id text;
alter table public.builder_documents add column if not exists organization_id text;
alter table public.agreement_records add column if not exists organization_id text;
alter table public.teams add column if not exists organization_id text;
alter table public.team_members add column if not exists organization_id text;
alter table public.workspace_invitations add column if not exists organization_id text;
alter table public.user_onboarding add column if not exists organization_id text;
alter table public.scheduled_envelope_deletions add column if not exists organization_id text;
alter table public.pending_file_deletions add column if not exists organization_id text;
alter table public.email_accounts add column if not exists organization_id text;
alter table public.email_account_teams add column if not exists organization_id text;
alter table public.email_account_preferences add column if not exists organization_id text;
alter table public.email_oauth_states add column if not exists organization_id text;
alter table public.email_deliveries add column if not exists organization_id text;
alter table public.email_templates add column if not exists organization_id text;
alter table public.api_keys add column if not exists organization_id text;
alter table public.webhook_endpoints add column if not exists organization_id text;
alter table public.webhook_deliveries add column if not exists organization_id text;
alter table public.embed_allowed_origins add column if not exists organization_id text;
alter table public.seal_keys add column if not exists organization_id text;
alter table public.system_audit_events add column if not exists organization_id text;

-- 4. Migrate existing V1.1 installation data into 'org_default' -------------

do $$
declare
  has_legacy_data boolean;
  default_org_id constant text := 'org_default';
  org_name text;
  org_slug text;
  now_epoch bigint := extract(epoch from now())::bigint;
  first_admin_id text;
  settings_row record;
begin
  select (
    exists (select 1 from public.app_settings)
    or exists (select 1 from public."user")
    or exists (select 1 from public.envelopes)
    or exists (select 1 from public.templates)
    or exists (select 1 from public.builder_documents)
    or exists (select 1 from public.teams)
    or exists (select 1 from public.workspace_invitations)
    or exists (select 1 from public.email_accounts)
    or exists (select 1 from public.email_templates)
    or exists (select 1 from public.api_keys)
    or exists (select 1 from public.webhook_endpoints)
    or exists (select 1 from public.embed_allowed_origins)
  ) into has_legacy_data;

  if has_legacy_data then
    select * into settings_row from public.app_settings where id = true;

    select id into first_admin_id
      from public."user"
      where role = 'admin'
      order by "createdAt" asc, id asc
      limit 1;

    org_name := coalesce(
      nullif(btrim(settings_row.organization_name), ''),
      'Primary Workspace'
    );

    org_slug := lower(regexp_replace(org_name, '[^a-zA-Z0-9]+', '-', 'g'));
    org_slug := btrim(org_slug, '-');
    if org_slug is null or length(org_slug) = 0 then
      org_slug := 'default';
    end if;
    org_slug := left(org_slug, 63);
    org_slug := btrim(org_slug, '-');
    if org_slug is null or length(org_slug) = 0 then
      org_slug := 'default';
    end if;

    insert into public.organizations (
      id,
      slug,
      name,
      is_default_install,
      brand_color,
      logo_content_type,
      logo_data,
      logo_hash,
      terms_url,
      privacy_url,
      support_address,
      sender_address,
      email_ready_at,
      signup_mode,
      allowed_email_domains,
      invitation_allowed_domains,
      consent_disclosure,
      retention_days,
      part11_mode,
      require_two_factor,
      session_idle_minutes,
      session_max_hours,
      license_model,
      plan_tier,
      entitlement_status,
      created_by_user_id,
      created_at,
      updated_at
    )
    values (
      default_org_id,
      org_slug,
      org_name,
      true,
      settings_row.brand_color,
      settings_row.logo_content_type,
      settings_row.logo_data,
      settings_row.logo_hash,
      settings_row.terms_url,
      settings_row.privacy_url,
      settings_row.support_address,
      settings_row.sender_address,
      settings_row.email_ready_at,
      coalesce(settings_row.signup_mode, 'closed'),
      coalesce(settings_row.allowed_email_domains, '{}'::text[]),
      coalesce(settings_row.allowed_email_domains, '{}'::text[]),
      settings_row.consent_disclosure,
      settings_row.retention_days,
      coalesce(settings_row.part11_mode, false),
      coalesce(settings_row.require_two_factor, false),
      settings_row.session_idle_minutes,
      settings_row.session_max_hours,
      'perpetual',
      'perpetual',
      'active',
      first_admin_id,
      coalesce(settings_row.created_at, now_epoch),
      coalesce(settings_row.updated_at, now_epoch)
    )
    on conflict (id) do nothing;

    -- Preserve platform administration on existing V1.1 bootstrap administrators
    update public."user"
      set is_platform_admin = true
      where role = 'admin';

    -- Create organisation memberships for every existing V1.1 user
    insert into public.organization_memberships (
      organization_id,
      user_id,
      role,
      identity_verified_at,
      identity_verified_by,
      identity_verification_note,
      identity_verified_name,
      identity_verified_email,
      joined_at,
      updated_at
    )
    select
      default_org_id,
      u.id,
      case when u.role = 'admin' then 'owner' else 'member' end,
      u.identity_verified_at,
      u.identity_verified_by,
      u.identity_verification_note,
      u.identity_verified_name,
      u.identity_verified_email,
      coalesce(extract(epoch from u."createdAt")::bigint, now_epoch),
      coalesce(extract(epoch from u."updatedAt")::bigint, now_epoch)
    from public."user" u
    on conflict (organization_id, user_id) do nothing;

    -- Set active_organization_id for existing active sessions
    update public.session
      set active_organization_id = default_org_id
      where active_organization_id is null;

    -- Backfill every tenant-owned table to 'org_default'
    update public.envelopes set organization_id = default_org_id where organization_id is null;
    update public.templates set organization_id = default_org_id where organization_id is null;
    update public.bulk_send_batches set organization_id = default_org_id where organization_id is null;
    update public.builder_documents set organization_id = default_org_id where organization_id is null;
    update public.agreement_records set organization_id = default_org_id where organization_id is null;
    update public.teams set organization_id = default_org_id where organization_id is null;
    update public.team_members set organization_id = default_org_id where organization_id is null;
    update public.workspace_invitations set organization_id = default_org_id where organization_id is null;
    update public.user_onboarding set organization_id = default_org_id where organization_id is null;
    update public.scheduled_envelope_deletions set organization_id = default_org_id where organization_id is null;
    update public.pending_file_deletions set organization_id = default_org_id where organization_id is null;
    update public.email_accounts set organization_id = default_org_id where organization_id is null;
    update public.email_account_teams set organization_id = default_org_id where organization_id is null;
    update public.email_account_preferences set organization_id = default_org_id where organization_id is null;
    update public.email_oauth_states set organization_id = default_org_id where organization_id is null;
    update public.email_deliveries
      set organization_id = default_org_id
      where organization_id is null
        and (stream = 'agreement' or template in ('workspace_invitation', 'test_email', 'signing_lock_alert'));
    update public.email_templates set organization_id = default_org_id where organization_id is null;
    update public.api_keys set organization_id = default_org_id where organization_id is null;
    update public.webhook_endpoints set organization_id = default_org_id where organization_id is null;
    update public.webhook_deliveries set organization_id = default_org_id where organization_id is null;
    update public.embed_allowed_origins set organization_id = default_org_id where organization_id is null;
    update public.system_audit_events set organization_id = default_org_id where organization_id is null;
  end if;
end $$;

-- 5. Enforce NOT NULL, tenant-aware foreign keys, unique constraints & indexes

-- envelopes
alter table public.envelopes
  alter column organization_id set not null;
alter table public.envelopes
  add constraint envelopes_organization_fk
  foreign key (organization_id) references public.organizations(id) on delete cascade;
alter table public.envelopes
  add constraint envelopes_id_organization_unique unique (id, organization_id);
create index if not exists idx_envelopes_org_created_at
  on public.envelopes (organization_id, created_at desc);
create index if not exists idx_envelopes_org_user_created_at
  on public.envelopes (organization_id, user_id, created_at desc);
create index if not exists idx_envelopes_org_status
  on public.envelopes (organization_id, status, created_at desc);

-- templates
alter table public.templates
  alter column organization_id set not null;
alter table public.templates
  add constraint templates_organization_fk
  foreign key (organization_id) references public.organizations(id) on delete cascade;
alter table public.templates
  add constraint templates_id_organization_unique unique (id, organization_id);
create index if not exists idx_templates_org_user_created_at
  on public.templates (organization_id, user_id, created_at desc, id);

-- bulk_send_batches
alter table public.bulk_send_batches
  alter column organization_id set not null;
alter table public.bulk_send_batches
  add constraint bulk_send_batches_organization_fk
  foreign key (organization_id) references public.organizations(id) on delete cascade;
alter table public.bulk_send_batches
  add constraint bulk_send_batches_template_org_fk
  foreign key (template_id, organization_id) references public.templates(id, organization_id) on delete cascade;
alter table public.bulk_send_batches
  drop constraint if exists bulk_send_batches_user_key;
alter table public.bulk_send_batches
  add constraint bulk_send_batches_org_user_key unique (organization_id, user_id, batch_key);
create index if not exists idx_bulk_send_batches_org_created_at
  on public.bulk_send_batches (organization_id, created_at desc);

-- builder_documents
alter table public.builder_documents
  alter column organization_id set not null;
alter table public.builder_documents
  add constraint builder_documents_organization_fk
  foreign key (organization_id) references public.organizations(id) on delete cascade;
create index if not exists idx_builder_documents_org_user_updated_at
  on public.builder_documents (organization_id, user_id, updated_at desc, id);

-- agreement_records
alter table public.agreement_records
  alter column organization_id set not null;
alter table public.agreement_records
  add constraint agreement_records_organization_fk
  foreign key (organization_id) references public.organizations(id) on delete cascade;
alter table public.agreement_records
  add constraint agreement_records_envelope_org_fk
  foreign key (envelope_id, organization_id) references public.envelopes(id, organization_id) on delete cascade;
create index if not exists idx_agreement_records_org_end_date
  on public.agreement_records (organization_id, end_date, envelope_id)
  where end_date is not null;

-- teams & team_members (strictly tenant-bound composite FKs)
alter table public.teams
  alter column organization_id set not null;
alter table public.teams
  add constraint teams_organization_fk
  foreign key (organization_id) references public.organizations(id) on delete cascade;
alter table public.teams
  add constraint teams_id_organization_unique unique (id, organization_id);
drop index if exists public.teams_name_unique;
create unique index if not exists teams_org_name_unique
  on public.teams (organization_id, lower(name));

alter table public.team_members
  alter column organization_id set not null;
alter table public.team_members
  add constraint team_members_team_org_fk
  foreign key (team_id, organization_id) references public.teams(id, organization_id) on delete cascade;
alter table public.team_members
  add constraint team_members_membership_fk
  foreign key (organization_id, user_id) references public.organization_memberships(organization_id, user_id) on delete cascade;
create index if not exists idx_team_members_org_user
  on public.team_members (organization_id, user_id, team_id);

-- workspace_invitations
alter table public.workspace_invitations
  alter column organization_id set not null;
alter table public.workspace_invitations
  add constraint workspace_invitations_organization_fk
  foreign key (organization_id) references public.organizations(id) on delete cascade;
alter table public.workspace_invitations
  drop constraint if exists workspace_invitations_role_check;
alter table public.workspace_invitations
  add constraint workspace_invitations_role_check
  check (role in ('owner', 'admin', 'member', 'user'));
drop index if exists public.workspace_invitations_open_email;
create unique index if not exists workspace_invitations_org_open_email
  on public.workspace_invitations (organization_id, lower(email))
  where accepted_at is null and revoked_at is null;
create index if not exists idx_workspace_invitations_org_created
  on public.workspace_invitations (organization_id, created_at desc);

-- user_onboarding (per-org per-user PK)
alter table public.user_onboarding
  alter column organization_id set not null;
alter table public.user_onboarding
  drop constraint if exists user_onboarding_pkey;
alter table public.user_onboarding
  add primary key (organization_id, user_id);
alter table public.user_onboarding
  add constraint user_onboarding_organization_fk
  foreign key (organization_id) references public.organizations(id) on delete cascade;

-- scheduled_envelope_deletions
alter table public.scheduled_envelope_deletions
  alter column organization_id set not null;
alter table public.scheduled_envelope_deletions
  add constraint scheduled_envelope_deletions_organization_fk
  foreign key (organization_id) references public.organizations(id) on delete cascade;
alter table public.scheduled_envelope_deletions
  add constraint scheduled_envelope_deletions_envelope_org_fk
  foreign key (envelope_id, organization_id) references public.envelopes(id, organization_id) on delete cascade;

-- pending_file_deletions
alter table public.pending_file_deletions
  add constraint pending_file_deletions_organization_fk
  foreign key (organization_id) references public.organizations(id) on delete set null;

-- email_accounts, email_account_teams, email_account_preferences, email_oauth_states
alter table public.email_accounts
  alter column organization_id set not null;
alter table public.email_accounts
  add constraint email_accounts_organization_fk
  foreign key (organization_id) references public.organizations(id) on delete cascade;
alter table public.email_accounts
  add constraint email_accounts_id_organization_unique unique (id, organization_id);

drop index if exists public.email_accounts_one_default;
create unique index if not exists email_accounts_org_one_default
  on public.email_accounts (organization_id)
  where is_default;

drop index if exists public.email_accounts_personal_mailbox;
create unique index if not exists email_accounts_org_personal_mailbox
  on public.email_accounts (organization_id, owner_user_id, provider, lower(email_address))
  where scope = 'personal';

drop index if exists public.email_accounts_organization_mailbox;
create unique index if not exists email_accounts_org_organization_mailbox
  on public.email_accounts (organization_id, provider, lower(email_address))
  where scope = 'organization';

create index if not exists idx_email_accounts_org_scope
  on public.email_accounts (organization_id, scope);

alter table public.email_account_teams
  alter column organization_id set not null;
alter table public.email_account_teams
  add constraint email_account_teams_account_org_fk
  foreign key (account_id, organization_id) references public.email_accounts(id, organization_id) on delete cascade;
alter table public.email_account_teams
  add constraint email_account_teams_team_org_fk
  foreign key (team_id, organization_id) references public.teams(id, organization_id) on delete cascade;

alter table public.email_account_preferences
  alter column organization_id set not null;
alter table public.email_account_preferences
  drop constraint if exists email_account_preferences_pkey;
alter table public.email_account_preferences
  add primary key (organization_id, user_id);
alter table public.email_account_preferences
  add constraint email_account_preferences_account_org_fk
  foreign key (account_id, organization_id) references public.email_accounts(id, organization_id) on delete cascade;

alter table public.email_oauth_states
  alter column organization_id set not null;
alter table public.email_oauth_states
  add constraint email_oauth_states_organization_fk
  foreign key (organization_id) references public.organizations(id) on delete cascade;

-- email_deliveries (nullable organization_id: null = platform auth mail)
alter table public.email_deliveries
  add constraint email_deliveries_organization_fk
  foreign key (organization_id) references public.organizations(id) on delete set null;
create index if not exists idx_email_deliveries_org_created
  on public.email_deliveries (organization_id, created_at desc, id)
  where organization_id is not null;
create index if not exists idx_email_deliveries_org_sender_created
  on public.email_deliveries (organization_id, sender_user_id, created_at desc, id)
  where organization_id is not null;

-- email_templates (per-org PK)
alter table public.email_templates
  alter column organization_id set not null;
alter table public.email_templates
  drop constraint if exists email_templates_pkey;
alter table public.email_templates
  add primary key (organization_id, kind);
alter table public.email_templates
  add constraint email_templates_organization_fk
  foreign key (organization_id) references public.organizations(id) on delete cascade;

-- api_keys
alter table public.api_keys
  alter column organization_id set not null;
alter table public.api_keys
  add constraint api_keys_organization_fk
  foreign key (organization_id) references public.organizations(id) on delete cascade;
create index if not exists idx_api_keys_org_created
  on public.api_keys (organization_id, created_at desc);

-- webhook_endpoints & webhook_deliveries
alter table public.webhook_endpoints
  alter column organization_id set not null;
alter table public.webhook_endpoints
  add constraint webhook_endpoints_organization_fk
  foreign key (organization_id) references public.organizations(id) on delete cascade;
alter table public.webhook_endpoints
  add constraint webhook_endpoints_id_organization_unique unique (id, organization_id);
create index if not exists idx_webhook_endpoints_org_enabled
  on public.webhook_endpoints (organization_id)
  where enabled;

alter table public.webhook_deliveries
  alter column organization_id set not null;
alter table public.webhook_deliveries
  add constraint webhook_deliveries_organization_fk
  foreign key (organization_id) references public.organizations(id) on delete cascade;
alter table public.webhook_deliveries
  add constraint webhook_deliveries_endpoint_org_fk
  foreign key (endpoint_id, organization_id) references public.webhook_endpoints(id, organization_id) on delete cascade;
create index if not exists idx_webhook_deliveries_org_created
  on public.webhook_deliveries (organization_id, created_at desc, id desc);

-- embed_allowed_origins (per-org PK)
alter table public.embed_allowed_origins
  alter column organization_id set not null;
alter table public.embed_allowed_origins
  drop constraint if exists embed_allowed_origins_pkey;
alter table public.embed_allowed_origins
  add primary key (organization_id, origin);
alter table public.embed_allowed_origins
  add constraint embed_allowed_origins_organization_fk
  foreign key (organization_id) references public.organizations(id) on delete cascade;

-- seal_keys (nullable organization_id: null = platform fallback cert)
alter table public.seal_keys
  add constraint seal_keys_organization_fk
  foreign key (organization_id) references public.organizations(id) on delete cascade;
drop index if exists public.idx_seal_keys_single_active;
create unique index if not exists idx_seal_keys_global_active
  on public.seal_keys ((true))
  where retired_at is null and organization_id is null;
create unique index if not exists idx_seal_keys_org_active
  on public.seal_keys (organization_id)
  where retired_at is null and organization_id is not null;

-- system_audit_events (nullable organization_id: null = platform event)
alter table public.system_audit_events
  add constraint system_audit_events_organization_fk
  foreign key (organization_id) references public.organizations(id) on delete set null;
create index if not exists idx_system_audit_events_org_created_at
  on public.system_audit_events (organization_id, created_at desc)
  where organization_id is not null;

-- 6. Database-level Row-Level Security (RLS) defence in depth ---------------
-- When a transaction sets `app.current_organization_id` via
-- `set_config('app.current_organization_id', org_id, true)`, PostgreSQL
-- enforces tenant isolation on every SELECT/INSERT/UPDATE/DELETE even for the
-- table owner role (FORCE ROW LEVEL SECURITY). System jobs and public token
-- lookups that run without a tenant context leave the setting unset/empty.

create or replace function public.pactora_current_org_id()
returns text
language sql
stable
as $$
  select nullif(current_setting('app.current_organization_id', true), '')
$$;

do $$
declare
  tbl text;
  tenant_tables constant text[] := array[
    'envelopes',
    'templates',
    'bulk_send_batches',
    'builder_documents',
    'agreement_records',
    'teams',
    'team_members',
    'workspace_invitations',
    'user_onboarding',
    'scheduled_envelope_deletions',
    'email_accounts',
    'email_account_teams',
    'email_account_preferences',
    'email_oauth_states',
    'email_deliveries',
    'email_templates',
    'api_keys',
    'webhook_endpoints',
    'webhook_deliveries',
    'embed_allowed_origins'
  ];
begin
  foreach tbl in array tenant_tables loop
    execute format('alter table public.%I enable row level security', tbl);
    execute format('alter table public.%I force row level security', tbl);
    execute format('drop policy if exists pactora_tenant_isolation on public.%I', tbl);
    execute format(
      'create policy pactora_tenant_isolation on public.%I '
      'using (public.pactora_current_org_id() is null or organization_id = public.pactora_current_org_id()) '
      'with check (public.pactora_current_org_id() is null or organization_id = public.pactora_current_org_id())',
      tbl
    );
  end loop;
end $$;
