import { getDb, queryOne, type DbPool } from "./db/connection.ts";
import {
  getDefaultInstallOrganizationId,
  getPrimaryOrganizationIdForUser,
} from "./organizations.ts";
import { isMissingSchemaError } from "./settings.ts";

// The optional Getting Started checklist. Every step is worked out from
// what the organisation already has, so nothing here can drift from reality;
// only whether the person dismissed the list in this organisation is stored.

export type OnboardingSteps = {
  brandingAdded: boolean;
  emailConnected: boolean;
  firstDocumentCreated: boolean;
  teamInvited: boolean;
  workspaceNamed: boolean;
};

export type OnboardingState = {
  dismissed: boolean;
  isAdmin: boolean;
  steps: OnboardingSteps;
};

async function hasConnectedEmailAccount(
  userId: string,
  organizationId: string,
  database: DbPool,
): Promise<boolean> {
  try {
    const row = await queryOne<{ connected: boolean }>(
      database,
      `select exists (
         select 1 from public.email_accounts
         where organization_id = $2
           and status = 'connected'
           and (scope = 'organization' or owner_user_id = $1)
       ) as connected`,
      [userId, organizationId],
    );

    return row?.connected === true;
  } catch (error) {
    if (isMissingSchemaError(error)) {
      return false;
    }

    throw error;
  }
}

export async function getOnboardingState(
  userId: string,
  {
    database = getDb(),
    organizationId,
  }: { database?: DbPool; organizationId?: string } = {},
): Promise<OnboardingState> {
  const orgId =
    organizationId ??
    (await getPrimaryOrganizationIdForUser(userId, database)) ??
    (await getDefaultInstallOrganizationId(database));

  if (!orgId) {
    return {
      dismissed: false,
      isAdmin: false,
      steps: {
        brandingAdded: false,
        emailConnected: false,
        firstDocumentCreated: false,
        teamInvited: false,
        workspaceNamed: false,
      },
    };
  }

  const row = await queryOne<{
    branding: boolean;
    dismissed: boolean;
    document: boolean;
    invited: boolean;
    is_admin: boolean;
    named: boolean;
  }>(
    database,
    `
      select
        coalesce((select name is not null and btrim(name) <> '' and lower(btrim(name)) <> 'pactora'
          from public.organizations where id = $2), false) as named,
        coalesce((select logo_hash is not null or brand_color is not null
          from public.organizations where id = $2), false) as branding,
        (exists (select 1 from public.envelopes where user_id = $1 and organization_id = $2)
          or exists (select 1 from public.builder_documents where user_id = $1 and organization_id = $2))
          as document,
        ((select count(*) from public.organization_memberships where organization_id = $2) > 1
          or exists (select 1 from public.workspace_invitations where organization_id = $2)) as invited,
        coalesce((select role in ('owner', 'admin') from public.organization_memberships
          where organization_id = $2 and user_id = $1), false)
          as is_admin,
        coalesce((select dismissed_at is not null from public.user_onboarding
          where organization_id = $2 and user_id = $1), false) as dismissed
    `,
    [userId, orgId],
  );

  return {
    dismissed: row?.dismissed ?? false,
    isAdmin: row?.is_admin ?? false,
    steps: {
      brandingAdded: row?.branding ?? false,
      emailConnected: await hasConnectedEmailAccount(userId, orgId, database),
      firstDocumentCreated: row?.document ?? false,
      teamInvited: row?.invited ?? false,
      workspaceNamed: row?.named ?? false,
    },
  };
}

export async function setOnboardingDismissed(
  userId: string,
  dismissed: boolean,
  {
    database = getDb(),
    organizationId,
  }: { database?: DbPool; organizationId?: string } = {},
): Promise<void> {
  const orgId =
    organizationId ??
    (await getPrimaryOrganizationIdForUser(userId, database)) ??
    (await getDefaultInstallOrganizationId(database));

  if (!orgId) {
    return;
  }

  const now = Math.floor(Date.now() / 1000);

  await database.query(
    `insert into public.user_onboarding (organization_id, user_id, dismissed_at, updated_at)
     values ($1, $2, $3, $4)
     on conflict (organization_id, user_id) do update
       set dismissed_at = excluded.dismissed_at, updated_at = excluded.updated_at`,
    [orgId, userId, dismissed ? now : null, now],
  );
}
