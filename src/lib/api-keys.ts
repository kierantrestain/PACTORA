import {
  createHash,
  randomBytes,
  randomUUID,
  timingSafeEqual,
} from "node:crypto";

import {
  getDb,
  queryMany,
  queryOne,
  withTransaction,
  type DbExecutor,
  type DbPool,
} from "./db/connection.ts";
import {
  getDefaultInstallOrganizationId,
  getPrimaryOrganizationIdForUser,
  isOrgAdminRole,
} from "./organizations.ts";
import { recordSystemAuditEvent } from "./services/system-audit.ts";

// API keys for the public API. An administrator creates one in Settings,
// sees it once, and from then on it acts as that administrator. Only a
// hash of the key is stored. See db/migrations/20261118090000_api_keys.sql.

export const API_KEY_PREFIX = "sdk_";
export const MAX_API_KEYS_PER_USER = 25;
export const API_KEY_SCOPES = ["read", "write"] as const;
export const API_KEY_EXPIRY_DAYS = [30, 90, 365] as const;

/** How much of a key is kept in the clear to tell keys apart. */
const DISPLAY_PREFIX_LENGTH = 12;
/** last_used_at is written at most this often. */
const LAST_USED_WRITE_INTERVAL_SECONDS = 60;
const DAY_IN_SECONDS = 24 * 60 * 60;

export type ApiKeyScope = (typeof API_KEY_SCOPES)[number];

export class ApiKeyError extends Error {
  readonly statusCode: number;

  constructor(message: string, statusCode: number) {
    super(message);
    this.name = "ApiKeyError";
    this.statusCode = statusCode;
  }
}

export type ApiKeySummary = {
  createdAt: number;
  expiresAt: number | null;
  id: string;
  lastUsedAt: number | null;
  name: string;
  organizationId: string;
  /**
   * Whether the owner has asked to close their account. Their keys are
   * turned away from then on and are deleted with the account.
   */
  ownerClosing: boolean;
  ownerEmail: string;
  ownerName: string;
  prefix: string;
  revokedAt: number | null;
  scope: ApiKeyScope;
  userId: string;
};

export type ApiKeyPrincipal = {
  apiKey: {
    id: string;
    name: string;
    scope: ApiKeyScope;
  };
  organizationId: string;
  user: {
    email: string;
    id: string;
    name: string;
  };
};

type Actor = {
  email: string;
  ipAddress?: string | null;
  organizationId?: string;
  userAgent?: string | null;
  userId: string;
};

const SUMMARY_COLUMNS = `
  k.id,
  k.organization_id AS "organizationId",
  k.user_id AS "userId",
  k.name,
  k.prefix,
  k.scope,
  k.created_at AS "createdAt",
  k.last_used_at AS "lastUsedAt",
  k.expires_at AS "expiresAt",
  k.revoked_at AS "revokedAt",
  u.email AS "ownerEmail",
  u.name AS "ownerName",
  EXISTS (
    SELECT 1 FROM account_closure_requests c WHERE c.user_id = k.user_id
  ) AS "ownerClosing"
`;

function nowInSeconds() {
  return Math.floor(Date.now() / 1000);
}

export function hashApiKey(key: string): string {
  return createHash("sha256").update(key).digest("hex");
}

/** A new key: the fixed prefix, then 32 random bytes. */
export function generateApiKey(): string {
  return `${API_KEY_PREFIX}${randomBytes(32).toString("base64url")}`;
}

/**
 * Whether a string has the shape of one of our keys. Checked before the
 * database is asked, so stray headers cost nothing.
 */
export function looksLikeApiKey(value: string): boolean {
  return /^sdk_[A-Za-z0-9_-]{43}$/.test(value);
}

/**
 * The key from an `Authorization: Bearer …` header, or null. The scheme is
 * matched without regard to case, as HTTP asks.
 */
export function readBearerToken(headers: Headers): string | null {
  const header = headers.get("authorization");

  if (!header) {
    return null;
  }

  const match = /^Bearer\s+(\S+)\s*$/i.exec(header);

  return match?.[1] ?? null;
}

export function parseApiKeyScope(value: unknown): ApiKeyScope | null {
  return value === "read" || value === "write" ? value : null;
}

export function scopeAllows(granted: ApiKeyScope, needed: ApiKeyScope) {
  return granted === "write" || needed === "read";
}

export function parseApiKeyName(value: unknown): string | null {
  if (typeof value !== "string") {
    return null;
  }

  const name = value.trim().replace(/\s+/g, " ");

  return name.length >= 1 && name.length <= 80 ? name : null;
}

/** 30, 90 or 365 days, or null for a key that does not expire. */
export function parseApiKeyExpiry(value: unknown): number | null | undefined {
  if (value === null || value === undefined || value === "never") {
    return null;
  }

  const days = typeof value === "string" ? Number(value) : value;

  return (API_KEY_EXPIRY_DAYS as readonly unknown[]).includes(days)
    ? (days as number)
    : undefined;
}

async function resolveApiKeyOrganizationId(
  userId: string | null | undefined,
  organizationId: string | undefined,
  database: DbExecutor,
): Promise<string> {
  if (organizationId) {
    return organizationId;
  }

  if (userId) {
    const primary = await getPrimaryOrganizationIdForUser(userId, database);

    if (primary) {
      return primary;
    }
  }

  const fallback = await getDefaultInstallOrganizationId(database);

  if (!fallback) {
    throw new ApiKeyError("No organisation found.", 400);
  }

  return fallback;
}

/**
 * Creates a key for the organisation administrator `actor`. Returns the key
 * itself, which is never stored and cannot be shown again, and its summary.
 */
export async function createApiKey(
  actor: Actor,
  input: { expiresInDays: number | null; name: string; scope: ApiKeyScope },
  database: DbPool = getDb(),
  organizationId?: string,
): Promise<{ key: string; summary: ApiKeySummary }> {
  const key = generateApiKey();
  const createdAt = nowInSeconds();
  const id = randomUUID();
  const expiresAt =
    input.expiresInDays === null
      ? null
      : createdAt + input.expiresInDays * DAY_IN_SECONDS;
  const orgId = await resolveApiKeyOrganizationId(
    actor.userId,
    organizationId ?? actor.organizationId,
    database,
  );

  // The summary is read in the same transaction, so a failed read undoes
  // the key instead of leaving one live whose secret was never shown.
  const summary = await withTransaction(async (tx) => {
    // Held while counting, so two requests at once cannot both slip under
    // the limit, and while the membership role is checked, so a removal that
    // lands at the same moment is seen.
    const membership = await queryOne<{ role: string }>(
      tx,
      `SELECT role
       FROM public.organization_memberships
       WHERE organization_id = $1 AND user_id = $2
       FOR UPDATE`,
      [orgId, actor.userId],
    );

    if (!isOrgAdminRole(membership?.role)) {
      throw new ApiKeyError("Only an administrator can do this.", 403);
    }

    const active = await queryOne<{ count: number }>(
      tx,
      `
        SELECT count(*)::int AS count
        FROM api_keys
        WHERE organization_id = $1
          AND user_id = $2
          AND revoked_at IS NULL
          AND (expires_at IS NULL OR expires_at > $3)
      `,
      [orgId, actor.userId, createdAt],
    );

    if ((active?.count ?? 0) >= MAX_API_KEYS_PER_USER) {
      throw new ApiKeyError(
        `You can have up to ${String(MAX_API_KEYS_PER_USER)} keys. Revoke one you no longer use first.`,
        409,
      );
    }

    await tx.query(
      `
        INSERT INTO api_keys (
          id, organization_id, user_id, name, prefix, key_hash, scope,
          created_at, expires_at
        ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
      `,
      [
        id,
        orgId,
        actor.userId,
        input.name,
        key.slice(0, DISPLAY_PREFIX_LENGTH),
        hashApiKey(key),
        input.scope,
        createdAt,
        expiresAt,
      ],
    );
    await recordSystemAuditEvent(
      {
        actorEmail: actor.email,
        actorUserId: actor.userId,
        createdAt,
        event: "api_key_created",
        ipAddress: actor.ipAddress ?? null,
        metadata: {
          apiKeyId: id,
          expiresAt,
          name: input.name,
          prefix: key.slice(0, DISPLAY_PREFIX_LENGTH),
          scope: input.scope,
        },
        organizationId: orgId,
        userAgent: actor.userAgent ?? null,
      },
      tx,
    );

    const created = await getApiKeySummary(id, tx, orgId);

    if (!created) {
      throw new Error("A key that was just created could not be read back.");
    }

    return created;
  }, database);

  return { key, summary };
}

async function getApiKeySummary(
  id: string,
  database: DbExecutor,
  organizationId?: string,
): Promise<ApiKeySummary | null> {
  if (organizationId !== undefined) {
    return queryOne<ApiKeySummary>(
      database,
      `
        SELECT ${SUMMARY_COLUMNS}
        FROM api_keys k
        JOIN "user" u ON u.id = k.user_id
        WHERE k.id = $1 AND k.organization_id = $2
      `,
      [id, organizationId],
    );
  }

  return queryOne<ApiKeySummary>(
    database,
    `
      SELECT ${SUMMARY_COLUMNS}
      FROM api_keys k
      JOIN "user" u ON u.id = k.user_id
      WHERE k.id = $1
    `,
    [id],
  );
}

/** How many revoked keys Settings still lists, newest first. */
export const LISTED_REVOKED_API_KEYS = 50;

/**
 * Every key in the organisation that is not revoked (expired ones too, so
 * none that could still matter is ever out of sight), newest first, then
 * the most recently revoked. Administrators manage each other's keys within
 * their own organisation.
 */
export async function listApiKeys(
  database: DbExecutor = getDb(),
  organizationId?: string,
): Promise<ApiKeySummary[]> {
  const orgId =
    organizationId ?? (await getDefaultInstallOrganizationId(database));

  if (!orgId) {
    return [];
  }

  // One statement, so both groups come from the same moment: a key revoked
  // while the list is read shows once, not as both working and revoked.
  return queryMany<ApiKeySummary>(
    database,
    `
      WITH listed AS (
        SELECT id, 0 AS list_group, created_at AS sorted_by
        FROM api_keys
        WHERE organization_id = $2 AND revoked_at IS NULL
        UNION ALL
        (
          SELECT id, 1 AS list_group, revoked_at AS sorted_by
          FROM api_keys
          WHERE organization_id = $2 AND revoked_at IS NOT NULL
          ORDER BY revoked_at DESC, id
          LIMIT $1
        )
      )
      SELECT ${SUMMARY_COLUMNS}
      FROM listed l
      JOIN api_keys k ON k.id = l.id AND k.organization_id = $2
      JOIN "user" u ON u.id = k.user_id
      ORDER BY l.list_group, l.sorted_by DESC, k.id
    `,
    [LISTED_REVOKED_API_KEYS, orgId],
  );
}

/** Revokes a key for the organisation administrator `actor`. Revoking twice is fine. */
export async function revokeApiKey(
  actor: Actor,
  keyId: string,
  database: DbPool = getDb(),
  organizationId?: string,
): Promise<ApiKeySummary> {
  const revokedAt = nowInSeconds();
  const orgId = await resolveApiKeyOrganizationId(
    actor.userId,
    organizationId ?? actor.organizationId,
    database,
  );

  await withTransaction(async (tx) => {
    const membership = await queryOne<{ role: string }>(
      tx,
      `SELECT role
       FROM public.organization_memberships
       WHERE organization_id = $1 AND user_id = $2
       FOR UPDATE`,
      [orgId, actor.userId],
    );

    if (!isOrgAdminRole(membership?.role)) {
      throw new ApiKeyError("Only an administrator can do this.", 403);
    }

    const key = await queryOne<{
      name: string;
      prefix: string;
      revokedAt: number | null;
      userId: string;
    }>(
      tx,
      `
        SELECT name, prefix, user_id AS "userId", revoked_at AS "revokedAt"
        FROM api_keys
        WHERE id = $1 AND organization_id = $2
        FOR UPDATE
      `,
      [keyId, orgId],
    );

    if (!key) {
      throw new ApiKeyError("That key no longer exists.", 404);
    }

    if (key.revokedAt !== null) {
      return;
    }

    await tx.query(
      `UPDATE api_keys SET revoked_at = $1 WHERE id = $2 AND organization_id = $3`,
      [revokedAt, keyId, orgId],
    );
    await recordSystemAuditEvent(
      {
        actorEmail: actor.email,
        actorUserId: actor.userId,
        createdAt: revokedAt,
        event: "api_key_revoked",
        ipAddress: actor.ipAddress ?? null,
        metadata: {
          apiKeyId: keyId,
          name: key.name,
          prefix: key.prefix,
          reason: "revoked",
        },
        organizationId: orgId,
        targetUserId: key.userId,
        userAgent: actor.userAgent ?? null,
      },
      tx,
    );
  }, database);

  const summary = await getApiKeySummary(keyId, database, orgId);

  if (!summary) {
    throw new ApiKeyError("That key no longer exists.", 404);
  }

  return summary;
}

/**
 * Revokes every key an account still has (scoped to one organisation when
 * `organizationId` is passed, or across all organisations on account closure),
 * inside the caller's transaction.
 */
export async function revokeApiKeysForUser(
  userId: string,
  reason: string,
  tx: DbExecutor,
  actor: { email: string | null; userId: string | null } = {
    email: null,
    userId: null,
  },
  organizationId?: string,
): Promise<number> {
  const revokedAt = nowInSeconds();
  const revoked =
    organizationId !== undefined
      ? await tx.query<{
          id: string;
          name: string;
          organizationId: string;
          prefix: string;
        }>(
          `
            UPDATE api_keys
            SET revoked_at = $1
            WHERE user_id = $2
              AND organization_id = $3
              AND revoked_at IS NULL
            RETURNING id, name, prefix, organization_id AS "organizationId"
          `,
          [revokedAt, userId, organizationId],
        )
      : await tx.query<{
          id: string;
          name: string;
          organizationId: string;
          prefix: string;
        }>(
          `
            UPDATE api_keys
            SET revoked_at = $1
            WHERE user_id = $2 AND revoked_at IS NULL
            RETURNING id, name, prefix, organization_id AS "organizationId"
          `,
          [revokedAt, userId],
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
        organizationId: key.organizationId,
        targetUserId: userId,
      },
      tx,
    );
  }

  return revoked.rowCount ?? 0;
}

/**
 * The account and organisation a presented key acts as, or null if the key is
 * unknown, revoked, expired, or belongs to someone who is no longer an active
 * owner/admin of that organisation or is closing their account.
 */
export async function authenticateApiKey(
  presented: string,
  database: DbExecutor = getDb(),
  now: number = nowInSeconds(),
): Promise<ApiKeyPrincipal | null> {
  if (!looksLikeApiKey(presented)) {
    return null;
  }

  const presentedHash = hashApiKey(presented);
  const row = await queryOne<{
    email: string;
    emailVerified: boolean;
    id: string;
    keyHash: string;
    lastUsedAt: number | null;
    name: string;
    organizationId: string;
    orgRole: string;
    scope: ApiKeyScope;
    userId: string;
    userName: string;
  }>(
    database,
    `
      SELECT
        k.id,
        k.organization_id AS "organizationId",
        k.name,
        k.scope,
        k.key_hash AS "keyHash",
        k.last_used_at AS "lastUsedAt",
        u.id AS "userId",
        u.email,
        u.name AS "userName",
        u."emailVerified" AS "emailVerified",
        m.role AS "orgRole"
      FROM api_keys k
      JOIN "user" u ON u.id = k.user_id
      JOIN public.organization_memberships m
        ON m.organization_id = k.organization_id
       AND m.user_id = k.user_id
      WHERE k.key_hash = $1
        AND k.revoked_at IS NULL
        AND (k.expires_at IS NULL OR k.expires_at > $2)
        AND NOT EXISTS (
          SELECT 1 FROM account_closure_requests c WHERE c.user_id = u.id
        )
    `,
    [presentedHash, now],
  );

  if (
    !row ||
    !isOrgAdminRole(row.orgRole) ||
    row.emailVerified !== true ||
    // The lookup was by hash already; this only guards against a database
    // that compares text loosely.
    !timingSafeEqual(Buffer.from(row.keyHash), Buffer.from(presentedHash))
  ) {
    return null;
  }

  if (
    row.lastUsedAt === null ||
    now - row.lastUsedAt >= LAST_USED_WRITE_INTERVAL_SECONDS
  ) {
    await database
      .query(
        `
          UPDATE api_keys SET last_used_at = $1::bigint
          WHERE id = $2
            AND (last_used_at IS NULL OR last_used_at <= $1::bigint - $3::bigint)
        `,
        [now, row.id, LAST_USED_WRITE_INTERVAL_SECONDS],
      )
      .catch((error: unknown) => {
        console.error("Recording when an API key was used failed:", error);
      });
  }

  return {
    apiKey: { id: row.id, name: row.name, scope: row.scope },
    organizationId: row.organizationId,
    user: { email: row.email, id: row.userId, name: row.userName },
  };
}
