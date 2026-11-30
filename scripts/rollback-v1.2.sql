-- PACTORA 1.2 Rollback Script (Pre-Multi-Tenant Cutover Only)
--
-- WARNING:
--   If multiple independent customer organisations have already been created
--   and have created records, DO NOT run this script against production without
--   first taking a verified backup. To roll back a multi-tenant production
--   deployment, restore the pre-migration snapshot taken before V1.2 cutover
--   (Neon point-in-time recovery or scripts/selfhost-restore.sh).
--
-- This script cleanly reverts the 20261130120000_multi_tenant_organizations.sql
-- schema changes when only the original single-tenant installation ('org_default')
-- exists, restoring exact V1.1 schema compatibility.

begin;

do $$
declare
  org_count integer;
begin
  select count(*) into org_count from public.organizations;
  if org_count > 1 then
    raise exception 'Refusing automated schema rollback: % organizations exist. Restore from pre-V1.2 backup instead.', org_count;
  end if;
end $$;

-- 1. Disable and drop RLS policies
do $$
declare
  tbl text;
  tenant_tables constant text[] := array[
    'envelopes','templates','bulk_send_batches','builder_documents',
    'agreement_records','teams','team_members','workspace_invitations',
    'user_onboarding','scheduled_envelope_deletions','email_accounts',
    'email_account_teams','email_account_preferences','email_oauth_states',
    'email_deliveries','email_templates','api_keys','webhook_endpoints',
    'webhook_deliveries','embed_allowed_origins'
  ];
begin
  foreach tbl in array tenant_tables loop
    execute format('drop policy if exists pactora_tenant_isolation on public.%I', tbl);
    execute format('alter table public.%I no force row level security', tbl);
    execute format('alter table public.%I disable row level security', tbl);
  end loop;
end $$;

drop function if exists public.pactora_current_org_id();

-- 2. Restore V1.1 primary keys and unique constraints
alter table public.embed_allowed_origins drop constraint if exists embed_allowed_origins_pkey;
alter table public.embed_allowed_origins drop constraint if exists embed_allowed_origins_organization_fk;
alter table public.embed_allowed_origins drop column if exists organization_id;
alter table public.embed_allowed_origins add primary key (origin);

alter table public.email_templates drop constraint if exists email_templates_pkey;
alter table public.email_templates drop constraint if exists email_templates_organization_fk;
alter table public.email_templates drop column if exists organization_id;
alter table public.email_templates add primary key (kind);

alter table public.user_onboarding drop constraint if exists user_onboarding_pkey;
alter table public.user_onboarding drop constraint if exists user_onboarding_organization_fk;
alter table public.user_onboarding drop column if exists organization_id;
alter table public.user_onboarding add primary key (user_id);

alter table public.email_account_preferences drop constraint if exists email_account_preferences_pkey;
alter table public.email_account_preferences drop constraint if exists email_account_preferences_account_org_fk;
alter table public.email_account_preferences drop column if exists organization_id;
alter table public.email_account_preferences add primary key (user_id);

-- 3. Drop V1.2 tenant columns & constraints and restore V1.1 indexes
alter table public.email_account_teams drop constraint if exists email_account_teams_account_org_fk;
alter table public.email_account_teams drop constraint if exists email_account_teams_team_org_fk;
alter table public.email_account_teams drop column if exists organization_id;

drop index if exists public.email_accounts_org_one_default;
drop index if exists public.email_accounts_org_personal_mailbox;
drop index if exists public.email_accounts_org_organization_mailbox;
drop index if exists public.idx_email_accounts_org_scope;
alter table public.email_accounts drop constraint if exists email_accounts_id_organization_unique;
alter table public.email_accounts drop constraint if exists email_accounts_organization_fk;
alter table public.email_accounts drop column if exists organization_id;
create unique index if not exists email_accounts_one_default on public.email_accounts ((true)) where is_default;
create unique index if not exists email_accounts_personal_mailbox on public.email_accounts (owner_user_id, provider, lower(email_address)) where scope = 'personal';
create unique index if not exists email_accounts_organization_mailbox on public.email_accounts (provider, lower(email_address)) where scope = 'organization';

alter table public.email_oauth_states drop constraint if exists email_oauth_states_organization_fk;
alter table public.email_oauth_states drop column if exists organization_id;

drop index if exists public.idx_email_deliveries_org_created;
drop index if exists public.idx_email_deliveries_org_sender_created;
alter table public.email_deliveries drop constraint if exists email_deliveries_organization_fk;
alter table public.email_deliveries drop column if exists organization_id;

alter table public.team_members drop constraint if exists team_members_team_org_fk;
alter table public.team_members drop constraint if exists team_members_membership_fk;
drop index if exists public.idx_team_members_org_user;
alter table public.team_members drop column if exists organization_id;

drop index if exists public.teams_org_name_unique;
alter table public.teams drop constraint if exists teams_id_organization_unique;
alter table public.teams drop constraint if exists teams_organization_fk;
alter table public.teams drop column if exists organization_id;
create unique index if not exists teams_name_unique on public.teams (lower(name));

drop index if exists public.workspace_invitations_org_open_email;
drop index if exists public.idx_workspace_invitations_org_created;
alter table public.workspace_invitations drop constraint if exists workspace_invitations_organization_fk;
alter table public.workspace_invitations drop column if exists organization_id;
create unique index if not exists workspace_invitations_open_email on public.workspace_invitations (lower(email)) where accepted_at is null and revoked_at is null;

alter table public.webhook_deliveries drop constraint if exists webhook_deliveries_endpoint_org_fk;
alter table public.webhook_deliveries drop constraint if exists webhook_deliveries_organization_fk;
drop index if exists public.idx_webhook_deliveries_org_created;
alter table public.webhook_deliveries drop column if exists organization_id;

alter table public.webhook_endpoints drop constraint if exists webhook_endpoints_id_organization_unique;
alter table public.webhook_endpoints drop constraint if exists webhook_endpoints_organization_fk;
drop index if exists public.idx_webhook_endpoints_org_enabled;
alter table public.webhook_endpoints drop column if exists organization_id;

alter table public.api_keys drop constraint if exists api_keys_organization_fk;
drop index if exists public.idx_api_keys_org_created;
alter table public.api_keys drop column if exists organization_id;

alter table public.scheduled_envelope_deletions drop constraint if exists scheduled_envelope_deletions_envelope_org_fk;
alter table public.scheduled_envelope_deletions drop constraint if exists scheduled_envelope_deletions_organization_fk;
alter table public.scheduled_envelope_deletions drop column if exists organization_id;

alter table public.pending_file_deletions drop constraint if exists pending_file_deletions_organization_fk;
alter table public.pending_file_deletions drop column if exists organization_id;

alter table public.agreement_records drop constraint if exists agreement_records_envelope_org_fk;
alter table public.agreement_records drop constraint if exists agreement_records_organization_fk;
drop index if exists public.idx_agreement_records_org_end_date;
alter table public.agreement_records drop column if exists organization_id;

alter table public.builder_documents drop constraint if exists builder_documents_organization_fk;
drop index if exists public.idx_builder_documents_org_user_updated_at;
alter table public.builder_documents drop column if exists organization_id;

alter table public.bulk_send_batches drop constraint if exists bulk_send_batches_org_user_key;
alter table public.bulk_send_batches drop constraint if exists bulk_send_batches_template_org_fk;
alter table public.bulk_send_batches drop constraint if exists bulk_send_batches_organization_fk;
drop index if exists public.idx_bulk_send_batches_org_created_at;
alter table public.bulk_send_batches drop column if exists organization_id;
alter table public.bulk_send_batches add constraint bulk_send_batches_user_key unique (user_id, batch_key);

alter table public.templates drop constraint if exists templates_id_organization_unique;
alter table public.templates drop constraint if exists templates_organization_fk;
drop index if exists public.idx_templates_org_user_created_at;
alter table public.templates drop column if exists organization_id;

alter table public.envelopes drop constraint if exists envelopes_id_organization_unique;
alter table public.envelopes drop constraint if exists envelopes_organization_fk;
drop index if exists public.idx_envelopes_org_created_at;
drop index if exists public.idx_envelopes_org_user_created_at;
drop index if exists public.idx_envelopes_org_status;
alter table public.envelopes drop column if exists organization_id;

drop index if exists public.idx_seal_keys_global_active;
drop index if exists public.idx_seal_keys_org_active;
alter table public.seal_keys drop constraint if exists seal_keys_organization_fk;
alter table public.seal_keys drop column if exists organization_id;
create unique index if not exists idx_seal_keys_single_active on public.seal_keys ((true)) where retired_at is null;

drop index if exists public.idx_system_audit_events_org_created_at;
alter table public.system_audit_events drop constraint if exists system_audit_events_organization_fk;
alter table public.system_audit_events drop column if exists organization_id;

drop index if exists public.session_active_org_idx;
alter table public.session drop column if exists active_organization_id;

drop index if exists public.user_platform_admin_idx;
alter table public."user" drop column if exists is_platform_admin;

drop table if exists public.organization_memberships;
drop table if exists public.organizations;

delete from public.signudoc_migrations
  where version = '20261130120000_multi_tenant_organizations';

commit;
