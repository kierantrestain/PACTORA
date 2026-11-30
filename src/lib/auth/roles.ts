import { getDb, queryOne, type DbExecutor } from "../db/connection.ts";
import { isOrgAdminRole, isOrgOwnerRole } from "../organizations.ts";
import { isMissingSchemaError } from "../settings.ts";

export async function isPlatformAdminUser(
  userId: string,
  database: DbExecutor = getDb(),
): Promise<boolean> {
  try {
    const row = await queryOne<{ is_platform_admin: boolean }>(
      database,
      `select is_platform_admin from public."user" where id = $1`,
      [userId],
    );

    return row?.is_platform_admin === true;
  } catch (error) {
    if (isMissingSchemaError(error)) {
      return false;
    }

    throw error;
  }
}

export async function isOrgAdminUser(
  userId: string,
  organizationId: string,
  database: DbExecutor = getDb(),
): Promise<boolean> {
  const row = await queryOne<{ role: string }>(
    database,
    `select role
       from public.organization_memberships
      where organization_id = $1 and user_id = $2`,
    [organizationId, userId],
  );

  return isOrgAdminRole(row?.role);
}

export async function isOrgOwnerUser(
  userId: string,
  organizationId: string,
  database: DbExecutor = getDb(),
): Promise<boolean> {
  const row = await queryOne<{ role: string }>(
    database,
    `select role
       from public.organization_memberships
      where organization_id = $1 and user_id = $2`,
    [organizationId, userId],
  );

  return isOrgOwnerRole(row?.role);
}
