import {
  type DbExecutor,
  type DbPool,
  getDb,
  queryMany,
  queryOne,
  withTransaction,
} from "./db/connection.ts";
import {
  getDefaultInstallOrganizationId,
  getPrimaryOrganizationIdForUser,
  isOrgAdminRole,
  isOrgOwnerRole,
  normalizeOrganizationRole,
  type OrganizationRole,
} from "./organizations.ts";
import type { RequestClient } from "./security/request.ts";
import { recordSystemAuditEvent } from "./services/system-audit.ts";

// The members of an organisation and their organisation-scoped roles
// (owner, admin, member).
//
// An owner can manage all roles (owner, admin, member). An admin can promote
// members to admin or demote admins to member, but cannot assign or change
// the owner role. The last active owner cannot be demoted, and changing a
// member's organisation role never alters platform administration or roles in
// any other organisation.

/** Serializes role changes, so two removals cannot both leave "one more". */
export const ROLE_CHANGE_LOCK_ID = 746108324;
const MAX_LISTED_PEOPLE = 500;
const MAX_SEARCH_LENGTH = 100;

export type PersonRole = OrganizationRole | "user";

export type Person = {
  /** The account has asked to be closed and is waiting out its notice. */
  closing: boolean;
  createdAt: string;
  email: string;
  emailVerified: boolean;
  id: string;
  /**
   * Named to sign a Part 11 envelope that is still out, so the Part 11
   * controls stay offered after the mode is turned off.
   */
  hasOpenPart11Signing: boolean;
  /** When an administrator confirmed who this is, for Part 11 signing. */
  identityVerifiedAt: number | null;
  identityVerificationNote: string | null;
  name: string;
  role: OrganizationRole;
  /** When wrong passwords at signing locked the account for signing. */
  signingLockedAt: number | null;
  /** Signs in with an authenticator code after the password. */
  twoFactorEnabled: boolean;
};

export type PeopleList = {
  /** Owners and administrators in this organisation, not only the ones listed. */
  administratorCount: number;
  /** Owners in this organisation. */
  ownerCount?: number;
  /** The first accounts that match, at most five hundred of them. */
  people: Person[];
  /** How many accounts match. More than `people` holds when it was cut. */
  total: number;
};

export class PeopleError extends Error {
  readonly statusCode: number;

  constructor(message: string, statusCode: number) {
    super(message);
    this.name = "PeopleError";
    this.statusCode = statusCode;
  }
}

type PersonRow = {
  closing: boolean;
  hasOpenPart11Signing: boolean;
  createdAt: Date;
  email: string;
  emailVerified: boolean;
  id: string;
  identityVerificationNote: string | null;
  identityVerifiedAt: number | null;
  name: string;
  role: string;
  signingLockedAt: number | null;
  twoFactorEnabled: boolean | null;
};

const MEMBERSHIP_IDENTITY_VERIFIED_AT_SQL = `
  CASE
    WHEN m.identity_verified_name IS NOT DISTINCT FROM u.name
      AND lower(m.identity_verified_email) = lower(u.email)
    THEN m.identity_verified_at
  END
`;

const PERSON_COLUMNS = `
  u.id,
  u.name,
  u.email,
  m.role,
  u."emailVerified" AS "emailVerified",
  u."createdAt" AS "createdAt",
  ${MEMBERSHIP_IDENTITY_VERIFIED_AT_SQL} AS "identityVerifiedAt",
  m.identity_verification_note AS "identityVerificationNote",
  u.signing_locked_at AS "signingLockedAt",
  u."twoFactorEnabled" AS "twoFactorEnabled",
  EXISTS (
    SELECT 1 FROM account_closure_requests c WHERE c.user_id = u.id
  ) AS closing,
  EXISTS (
    SELECT 1
    FROM signers s
    JOIN envelopes e ON e.id = s.envelope_id
    WHERE s.user_id = u.id
      AND e.organization_id = m.organization_id
      AND e.part11
      AND e.status = 'sent'
      AND s.status IN ('pending', 'notified')
  ) AS "hasOpenPart11Signing"
`;

function mapPerson(row: PersonRow): Person {
  return {
    closing: row.closing,
    createdAt: row.createdAt.toISOString(),
    email: row.email,
    emailVerified: row.emailVerified,
    hasOpenPart11Signing: row.hasOpenPart11Signing,
    id: row.id,
    identityVerificationNote: row.identityVerificationNote ?? null,
    identityVerifiedAt: row.identityVerifiedAt ?? null,
    name: row.name,
    role: normalizeOrganizationRole(row.role) ?? "member",
    signingLockedAt: row.signingLockedAt ?? null,
    twoFactorEnabled: row.twoFactorEnabled === true,
  };
}

// Part of a name or of an email address, whatever its case. Nothing typed
// matches everyone.
const MATCHES_SEARCH = `(
  position($1 in lower(u.name)) > 0 OR position($1 in lower(u.email)) > 0
)`;

/**
 * The members of an organisation, owners and administrators first, then by
 * name. The list stops at five hundred, so the search is done here and not
 * on what a page was sent.
 */
export async function listPeople(
  {
    organizationId,
    search = "",
  }: { organizationId?: string; search?: string } = {},
  database: DbExecutor = getDb(),
): Promise<PeopleList> {
  const orgId =
    organizationId ?? (await getDefaultInstallOrganizationId(database));

  if (!orgId) {
    return {
      administratorCount: 0,
      ownerCount: 0,
      people: [],
      total: 0,
    };
  }

  const needle = search.trim().toLowerCase().slice(0, MAX_SEARCH_LENGTH);
  const rows = await queryMany<PersonRow>(
    database,
    `
      SELECT ${PERSON_COLUMNS}
      FROM public.organization_memberships m
      JOIN public."user" u ON u.id = m.user_id
      WHERE m.organization_id = $2
        AND ${MATCHES_SEARCH}
      ORDER BY
        (m.role = 'owner') DESC,
        (m.role = 'admin') DESC,
        lower(u.name) ASC,
        u.id ASC
      LIMIT ${MAX_LISTED_PEOPLE}
    `,
    [needle, orgId],
  );
  const counts = await queryOne<{
    administratorCount: number;
    ownerCount: number;
    total: number;
  }>(
    database,
    `
      SELECT
        count(*) FILTER (WHERE ${MATCHES_SEARCH})::int AS total,
        count(*) FILTER (WHERE m.role IN ('owner', 'admin'))::int AS "administratorCount",
        count(*) FILTER (WHERE m.role = 'owner')::int AS "ownerCount"
      FROM public.organization_memberships m
      JOIN public."user" u ON u.id = m.user_id
      WHERE m.organization_id = $2
    `,
    [needle, orgId],
  );

  return {
    administratorCount: counts?.administratorCount ?? 0,
    ownerCount: counts?.ownerCount ?? 0,
    people: rows.map(mapPerson),
    // Never fewer than are listed, should an account arrive in between.
    total: Math.max(counts?.total ?? 0, rows.length),
  };
}

/**
 * The administrator who keeps an organisation's records: the owner or
 * administrator who has been in this organisation longest and whose own
 * account is not on its way to being closed. `exceptUserId` is the account
 * that is giving the records up. Returns null when there is no such
 * administrator in the organisation.
 */
export async function findRecordKeeper(
  exceptUserId: string,
  database: DbExecutor,
  organizationId?: string,
): Promise<string | null> {
  const orgId =
    organizationId ??
    (await getPrimaryOrganizationIdForUser(exceptUserId, database)) ??
    (await getDefaultInstallOrganizationId(database));

  if (!orgId) {
    return null;
  }

  const keeper = await queryOne<{ id: string }>(
    database,
    `
      SELECT u.id
      FROM public.organization_memberships m
      JOIN public."user" u ON u.id = m.user_id
      WHERE m.organization_id = $2
        AND m.user_id <> $1
        AND m.role IN ('owner', 'admin')
        AND NOT EXISTS (
          SELECT 1 FROM account_closure_requests c WHERE c.user_id = u.id
        )
      ORDER BY (m.role = 'owner') DESC, m.joined_at ASC, u."createdAt" ASC, u.id ASC
      LIMIT 1
    `,
    [exceptUserId, orgId],
  );

  return keeper?.id ?? null;
}

export function parsePersonRole(value: unknown): OrganizationRole | null {
  return normalizeOrganizationRole(value);
}

/**
 * Revokes only the API keys belonging to `targetUserId` within `organizationId`.
 */
async function revokeOrgApiKeysForUser(
  userId: string,
  organizationId: string,
  reason: string,
  tx: DbExecutor,
  actor: { email: string | null; userId: string | null },
): Promise<number> {
  const revokedAt = Math.floor(Date.now() / 1000);
  const revoked = await tx.query<{ id: string; name: string; prefix: string }>(
    `
      UPDATE api_keys
      SET revoked_at = $1
      WHERE user_id = $2
        AND organization_id = $3
        AND revoked_at IS NULL
      RETURNING id, name, prefix
    `,
    [revokedAt, userId, organizationId],
  );

  for (const key of revoked.rows) {
    await recordSystemAuditEvent(
      {
        actorEmail: actor.email,
        actorUserId: actor.userId,
        createdAt: revokedAt,
        event: "api_key_revoked",
        metadata: {
          apiKeyId: key.id,
          name: key.name,
          prefix: key.prefix,
          reason,
        },
        organizationId,
        targetUserId: userId,
      },
      tx,
    );
  }

  return revoked.rowCount ?? 0;
}

/**
 * Updates a member's role within an organisation. Never modifies platform
 * administration or roles in any other organisation.
 */
export async function setPersonRole(
  actingUserId: string,
  targetUserId: string,
  role: PersonRole,
  database: DbPool = getDb(),
  client: RequestClient = {},
  organizationId?: string,
): Promise<Person> {
  const nextRole = normalizeOrganizationRole(role);

  if (!nextRole) {
    throw new PeopleError("Choose a valid role.", 400);
  }

  const orgId =
    organizationId ??
    (await getPrimaryOrganizationIdForUser(actingUserId, database)) ??
    (await getDefaultInstallOrganizationId(database));

  if (!orgId) {
    throw new PeopleError("No organisation found.", 400);
  }

  return withTransaction(async (tx) => {
    await tx.query("SELECT pg_advisory_xact_lock($1)", [ROLE_CHANGE_LOCK_ID]);

    const actor = await queryOne<{ email: string; role: string }>(
      tx,
      `
        SELECT m.role, u.email
        FROM public.organization_memberships m
        JOIN public."user" u ON u.id = m.user_id
        WHERE m.organization_id = $1 AND m.user_id = $2
      `,
      [orgId, actingUserId],
    );

    if (!actor || !isOrgAdminRole(actor.role)) {
      throw new PeopleError("Only an administrator can do this.", 403);
    }

    const target = await queryOne<PersonRow>(
      tx,
      `
        SELECT ${PERSON_COLUMNS}
        FROM public.organization_memberships m
        JOIN public."user" u ON u.id = m.user_id
        WHERE m.organization_id = $1 AND m.user_id = $2
        FOR UPDATE OF m, u
      `,
      [orgId, targetUserId],
    );

    if (!target) {
      throw new PeopleError("That account no longer exists.", 404);
    }

    const currentRole = normalizeOrganizationRole(target.role) ?? "member";

    if (
      (isOrgOwnerRole(currentRole) || isOrgOwnerRole(nextRole)) &&
      !isOrgOwnerRole(actor.role)
    ) {
      throw new PeopleError(
        "Only an organisation owner can assign or change the owner role.",
        403,
      );
    }

    if (currentRole === nextRole) {
      return mapPerson(target);
    }

    let keeperId: string | null = null;

    if (isOrgAdminRole(nextRole) && !isOrgAdminRole(currentRole)) {
      if (!target.emailVerified) {
        throw new PeopleError(
          "This person has not confirmed their email address yet. They can be made an administrator once they have.",
          409,
        );
      }

      if (target.closing) {
        throw new PeopleError(
          "This account is being closed, so it cannot become an administrator.",
          409,
        );
      }
    }

    if (isOrgOwnerRole(currentRole) && !isOrgOwnerRole(nextRole)) {
      const otherOwner = await queryOne<{ user_id: string }>(
        tx,
        `
          SELECT m.user_id
          FROM public.organization_memberships m
          WHERE m.organization_id = $1
            AND m.user_id <> $2
            AND m.role = 'owner'
            AND NOT EXISTS (
              SELECT 1 FROM account_closure_requests c WHERE c.user_id = m.user_id
            )
          LIMIT 1
        `,
        [orgId, targetUserId],
      );

      if (!otherOwner) {
        throw new PeopleError(
          "There has to be at least one owner for this organisation. Make someone else an owner first.",
          409,
        );
      }
    }

    if (isOrgAdminRole(currentRole) && !isOrgAdminRole(nextRole)) {
      // The administrator who stays in this organisation, and who takes over
      // the handed-over records.
      keeperId = await findRecordKeeper(targetUserId, tx, orgId);

      if (!keeperId) {
        throw new PeopleError(
          "There has to be at least one administrator. Make someone else an administrator first.",
          409,
        );
      }
    }

    const now = Math.floor(Date.now() / 1000);

    await tx.query(
      `
        UPDATE public.organization_memberships
        SET role = $1, updated_at = $2
        WHERE organization_id = $3 AND user_id = $4
      `,
      [nextRole, now, orgId, targetUserId],
    );

    if (isOrgAdminRole(currentRole) && !isOrgAdminRole(nextRole)) {
      // A key acts as its administrator within this organisation. One who is
      // no longer an org administrator loses only their keys in this
      // organisation.
      await revokeOrgApiKeysForUser(targetUserId, orgId, "role_removed", tx, {
        email: actor.email,
        userId: actingUserId,
      });
    }

    await recordSystemAuditEvent(
      {
        actorEmail: actor.email,
        actorUserId: actingUserId,
        event: "role_changed",
        ipAddress: client.ipAddress ?? null,
        metadata: {
          from: currentRole,
          targetEmail: target.email,
          targetName: target.name,
          to: nextRole,
        },
        organizationId: orgId,
        targetUserId,
        userAgent: client.userAgent ?? null,
      },
      tx,
    );

    if (keeperId) {
      // The account's row has been held since it was read above. Move only
      // handed-over envelopes belonging to this organisation.
      const moved = await tx.query(
        `
          UPDATE envelopes
          SET user_id = $1
          WHERE user_id = $2
            AND organization_id = $3
            AND handed_over_at IS NOT NULL
        `,
        [keeperId, targetUserId, orgId],
      );

      if ((moved.rowCount ?? 0) > 0) {
        console.info(
          `Moved ${moved.rowCount} handed-over envelopes from ${targetUserId}, no longer an administrator in ${orgId}, to ${keeperId}.`,
        );
      }
    }

    return mapPerson({ ...target, role: nextRole });
  }, database);
}
