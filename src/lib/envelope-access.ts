import { type DbExecutor, getDb, queryOne } from "./db/connection.ts";
import {
  getDefaultInstallOrganizationId,
  getPrimaryOrganizationIdForUser,
  isOrgAdminRole,
} from "./organizations.ts";

// Whose envelope a signed-in account is looking at within an organisation.
// Its sender sees it, as before. Someone on a team with the sender in the
// same organisation sees it once it has been sent, to read and download. An
// organisation owner or administrator sees every envelope in that
// organisation that has been sent, to read, download and, once it is
// finished, delete. A draft stays its sender's own until it is sent.
// Everything else that changes an envelope (sending, voiding, reminders,
// editing) stays with its sender.

export type EnvelopeViewerAccess = {
  ownerEmail: string;
  ownerName: string | null;
  ownerUserId: string;
  /** Whether the viewer is an owner or administrator of the organisation. */
  viewerIsAdmin: boolean;
  /**
   * False when an administrator, or someone on a team with the sender, is
   * looking at someone else's envelope.
   */
  viewerIsOwner: boolean;
};

type AccessRow = {
  ownerEmail: string;
  ownerName: string | null;
  ownerUserId: string;
  sharesTeam: boolean;
  status: string;
  viewerOrgRole: string | null;
};

/**
 * SQL that is true when the account whose id is the parameter `viewer`
 * (for example "$1") is on a team with the sender of the envelope row
 * named by `alias` within the same organisation.
 */
export function sharesTeamCondition(
  viewer: string,
  alias = "envelopes",
  organizationParam?: string,
): string {
  const orgFilter = organizationParam
    ? `
      AND viewer_membership.organization_id = ${organizationParam}
      AND owner_membership.organization_id = ${organizationParam}`
    : `
      AND viewer_membership.organization_id = ${alias}.organization_id
      AND owner_membership.organization_id = ${alias}.organization_id`;

  return `EXISTS (
    SELECT 1
    FROM team_members viewer_membership
    JOIN team_members owner_membership
      ON owner_membership.team_id = viewer_membership.team_id
    WHERE viewer_membership.user_id = ${viewer}
      AND owner_membership.user_id = ${alias}.user_id${orgFilter}
  )`;
}

/**
 * The envelope's sender, when `viewerUserId` may see it within the target
 * organisation: as its sender, as someone on a team with them in that
 * organisation, or as an owner/administrator of that organisation. Null
 * when the envelope does not exist in that organisation or is not theirs
 * to see, which callers report as "not found".
 */
export async function resolveEnvelopeViewerAccess(
  viewerUserId: string,
  envelopeId: string,
  database: DbExecutor = getDb(),
  organizationId?: string,
): Promise<EnvelopeViewerAccess | null> {
  const orgId =
    organizationId ??
    (await getPrimaryOrganizationIdForUser(viewerUserId, database)) ??
    (await getDefaultInstallOrganizationId(database));

  if (!orgId) {
    return null;
  }

  const row = await queryOne<AccessRow>(
    database,
    `
      SELECT
        e.user_id AS "ownerUserId",
        owner.email AS "ownerEmail",
        owner.name AS "ownerName",
        e.status,
        (
          SELECT m.role
          FROM public.organization_memberships m
          WHERE m.organization_id = $3 AND m.user_id = $2
        ) AS "viewerOrgRole",
        ${sharesTeamCondition("$2", "e", "$3")} AS "sharesTeam"
      FROM envelopes e
      JOIN public."user" owner ON owner.id = e.user_id
      WHERE e.id = $1 AND e.organization_id = $3
    `,
    [envelopeId, viewerUserId, orgId],
  );

  if (!row) {
    return null;
  }

  const viewerIsOwner = row.ownerUserId === viewerUserId;
  const viewerIsAdmin = isOrgAdminRole(row.viewerOrgRole);

  // Someone else's envelope only for an organisation administrator or a
  // teammate in the same organisation, and never their draft.
  if (
    !viewerIsOwner &&
    ((!viewerIsAdmin && !row.sharesTeam) || row.status === "draft")
  ) {
    return null;
  }

  return {
    ownerEmail: row.ownerEmail,
    ownerName: row.ownerName,
    ownerUserId: row.ownerUserId,
    viewerIsAdmin,
    viewerIsOwner,
  };
}

/** How someone other than the sender sees who sent an envelope. */
export function formatEnvelopeOwner(
  access: Pick<EnvelopeViewerAccess, "ownerEmail" | "ownerName">,
): string {
  const name = access.ownerName?.trim();

  return name ? `${name} (${access.ownerEmail})` : access.ownerEmail;
}
