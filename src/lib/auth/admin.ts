import { getDb, queryOne, type DbExecutor } from "../db/connection.ts";
import { isMissingSchemaError } from "../settings.ts";
import {
  isOrgAdminUser,
  isOrgOwnerUser,
  isPlatformAdminUser,
  requireOrgAdminSession,
  requireOrgOwnerSession,
  requirePlatformAdminSession,
} from "./tenant.ts";

export {
  isOrgAdminUser,
  isOrgOwnerUser,
  isPlatformAdminUser,
  requireOrgAdminSession,
  requireOrgOwnerSession,
  requirePlatformAdminSession,
};

/**
 * Checks whether a user is an administrator of the given organisation (or,
 * when no organizationId is supplied, a platform administrator / legacy admin).
 * Always verified fresh against Postgres.
 */
export async function isAdminUser(
  userId: string,
  database: DbExecutor = getDb(),
  organizationId?: string,
): Promise<boolean> {
  if (organizationId) {
    return isOrgAdminUser(userId, organizationId, database);
  }

  try {
    const row = await queryOne<{
      is_platform_admin?: boolean;
      role: string;
    }>(
      database,
      `select role, is_platform_admin from public."user" where id = $1`,
      [userId],
    );

    return row?.is_platform_admin === true || row?.role === "admin";
  } catch (error) {
    if (isMissingSchemaError(error)) {
      return false;
    }

    throw error;
  }
}

/** For API routes only an organisation owner or administrator may call. */
export const requireAdminSession = requireOrgAdminSession;
