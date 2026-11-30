import {
  type DbExecutor,
  type DbPool,
  getDb,
  queryOne,
  withTransaction,
} from "./db/connection.ts";
import {
  getDefaultInstallOrganizationId,
  getPrimaryOrganizationIdForUser,
  isOrgAdminRole,
} from "./organizations.ts";
import {
  clearRateLimit,
  consumeRateLimit,
  peekRateLimit,
} from "./security/rate-limit.ts";
import { recordSystemAuditEvent } from "./services/system-audit.ts";

// Sign-in security for the people who use the app (senders and
// administrators, not signers, who open their envelopes from an emailed
// link):
//
// - Two-step sign-in: an authenticator app code, or one of ten single-use
//   backup codes, after the password. Better Auth's two-factor plugin does
//   the work (auth/server.ts); this module holds the install's rules.
// - An administrator can require two-step sign-in of everyone. Until a
//   person has set it up, the app shows them nothing but the setup.
// - Ten wrong passwords for one email address within fifteen minutes stop
//   sign-in for that address until the fifteen minutes are up. The count is
//   kept per address whether or not an account has it, so the answer says
//   nothing about which addresses have accounts.
// - Sign-ins, failures, lockouts and changes to how someone signs in go in
//   the install's audit trail (services/system-audit.ts).

export const MAX_FAILED_SIGN_INS = 10;
export const SIGN_IN_LOCKOUT_MS = 15 * 60 * 1000;

export const SIGN_IN_LOCKED_MESSAGE =
  "Too many wrong passwords for this email address. Try again in 15 minutes, or reset your password.";

export class SignInSecurityError extends Error {
  readonly statusCode: number;

  constructor(message: string, statusCode: number) {
    super(message);
    this.name = "SignInSecurityError";
    this.statusCode = statusCode;
  }
}

function failedSignInKey(email: string): string {
  return `sign-in-failures:${email.trim().toLowerCase()}`;
}

export type SignInLockState =
  { locked: false } | { locked: true; retryAfterSeconds: number };

/** Whether sign-in for this address is stopped by wrong passwords. */
export async function getSignInLockState(
  email: string,
  options: { database?: DbExecutor; now?: number } = {},
): Promise<SignInLockState> {
  const decision = await peekRateLimit(
    {
      key: failedSignInKey(email),
      limit: MAX_FAILED_SIGN_INS,
      now: options.now,
    },
    { database: options.database },
  );

  return decision.allowed
    ? { locked: false }
    : { locked: true, retryAfterSeconds: decision.retryAfterSeconds };
}

/**
 * Counts a wrong password for this address. `justLocked` is true for the
 * one that used up the allowance, so the lockout is recorded once.
 */
export async function countFailedSignIn(
  email: string,
  options: { database?: DbExecutor; now?: number } = {},
): Promise<{ failures: number; justLocked: boolean }> {
  const decision = await consumeRateLimit(
    {
      key: failedSignInKey(email),
      limit: MAX_FAILED_SIGN_INS,
      now: options.now,
      windowMs: SIGN_IN_LOCKOUT_MS,
    },
    { database: options.database },
  );

  return {
    failures: decision.count,
    justLocked: decision.count === MAX_FAILED_SIGN_INS,
  };
}

/** Forgets the wrong passwords for this address after a sign-in worked. */
export async function clearFailedSignIns(
  email: string,
  options: { database?: DbExecutor } = {},
): Promise<void> {
  await clearRateLimit(failedSignInKey(email), options);
}

/**
 * Whether this account has a password stored here (a Better Auth credential
 * account with a non-empty password hash), as opposed to signing in only
 * through an identity provider.
 */
export async function userHasPassword(
  userId: string,
  options: { database?: DbExecutor } = {},
): Promise<boolean> {
  const password = await queryOne<{ found: number }>(
    options.database ?? getDb(),
    `SELECT 1 AS found FROM account WHERE "userId" = $1 AND "providerId" = 'credential' AND password IS NOT NULL AND password <> '' LIMIT 1`,
    [userId],
  );

  return password !== null;
}

/**
 * Whether this person must set up two-step sign-in before using the app.
 * `twoFactorEnabled` comes from the session, which is at most a few minutes
 * old; the setup itself replaces the session, so it is current right after.
 *
 * It applies to password sign-in. Someone with no password, who only signs
 * in through the organization's identity provider (auth/sso.ts), has the
 * provider's own MFA as their second step, and could not set one up here.
 */
export async function needsTwoFactorSetup(
  settings: { requireTwoFactor: boolean },
  user: object,
  options: { database?: DbExecutor } = {},
): Promise<boolean> {
  if (!settings.requireTwoFactor || usesTwoFactor(user)) {
    return false;
  }

  const userId = "id" in user && typeof user.id === "string" ? user.id : null;

  if (!userId) {
    return true;
  }

  return userHasPassword(userId, options);
}

/**
 * Whether a session's user has two-step sign-in on. The field is added by
 * the two-factor plugin, which the session's static type does not carry.
 */
export function usesTwoFactor(user: object): boolean {
  return (
    "twoFactorEnabled" in user &&
    (user as { twoFactorEnabled?: unknown }).twoFactorEnabled === true
  );
}

type Actor = {
  email: string;
  ipAddress?: string | null;
  organizationId?: string;
  userAgent?: string | null;
  userId: string;
};

async function resolveSecurityOrgId(
  userId: string,
  organizationId: string | undefined,
  database: DbExecutor,
): Promise<string> {
  const resolved =
    organizationId ??
    (await getPrimaryOrganizationIdForUser(userId, database)) ??
    (await getDefaultInstallOrganizationId(database));

  if (!resolved) {
    throw new SignInSecurityError("No organisation found.", 400);
  }

  return resolved;
}

async function lockActor(
  actor: Actor,
  organizationId: string,
  tx: DbExecutor,
) {
  const row = await queryOne<{ role: string; twoFactorEnabled: boolean }>(
    tx,
    `
      SELECT m.role, u."twoFactorEnabled" AS "twoFactorEnabled"
      FROM public.organization_memberships m
      JOIN public."user" u ON u.id = m.user_id
      WHERE m.organization_id = $1 AND m.user_id = $2
    `,
    [organizationId, actor.userId],
  );

  if (!isOrgAdminRole(row?.role)) {
    throw new SignInSecurityError("Only an administrator can do this.", 403);
  }

  return row!;
}

/**
 * Turns the two-step sign-in requirement on or off for the organisation. The
 * administrator who turns it on must already use two-step sign-in, so the
 * switch is never flipped by someone who has not tried what everyone else
 * will be asked to do.
 */
export async function setTwoFactorRequirement(
  actor: Actor,
  required: boolean,
  database: DbPool = getDb(),
  organizationId?: string,
): Promise<void> {
  const { readOrganizationSettings, saveOrganizationSettings } = await import(
    "./settings.ts"
  );
  const orgId = await resolveSecurityOrgId(
    actor.userId,
    organizationId ?? actor.organizationId,
    database,
  );

  await withTransaction(async (tx) => {
    const actorRow = await lockActor(actor, orgId, tx);

    // Hold the organisation row so two changes cannot cross.
    await tx.query(
      `SELECT id FROM public.organizations WHERE id = $1 FOR UPDATE`,
      [orgId],
    );

    const current = await readOrganizationSettings(orgId, tx);
    const wasRequired = current?.requireTwoFactor ?? false;

    if (wasRequired === required) {
      return;
    }

    if (
      required &&
      !actorRow.twoFactorEnabled &&
      (await needsTwoFactorSetup(
        { requireTwoFactor: true },
        { id: actor.userId },
        { database: tx },
      ))
    ) {
      throw new SignInSecurityError(
        "Set up two-step sign-in for your own account first, under Settings, Two-step sign-in.",
        409,
      );
    }

    await saveOrganizationSettings(orgId, { requireTwoFactor: required }, tx);
    await recordSystemAuditEvent(
      {
        actorEmail: actor.email,
        actorUserId: actor.userId,
        event: "two_factor_requirement_changed",
        ipAddress: actor.ipAddress ?? null,
        metadata: { from: wasRequired, to: required },
        organizationId: orgId,
        userAgent: actor.userAgent ?? null,
      },
      tx,
    );
  }, database);
}

/**
 * For someone who lost their authenticator and their backup codes: an
 * organisation administrator turns their two-step sign-in off and signs them
 * out everywhere. Only members of the administrator's organisation can be
 * reset.
 */
export async function resetTwoFactor(
  actor: Actor,
  targetUserId: string,
  database: DbPool = getDb(),
  organizationId?: string,
): Promise<void> {
  const orgId = await resolveSecurityOrgId(
    actor.userId,
    organizationId ?? actor.organizationId,
    database,
  );

  await withTransaction(async (tx) => {
    await lockActor(actor, orgId, tx);

    const target = await queryOne<{
      email: string;
      name: string;
      twoFactorEnabled: boolean;
    }>(
      tx,
      `
        SELECT u.email, u.name, u."twoFactorEnabled" AS "twoFactorEnabled"
        FROM public.organization_memberships m
        JOIN public."user" u ON u.id = m.user_id
        WHERE m.organization_id = $1 AND m.user_id = $2
        FOR UPDATE OF u
      `,
      [orgId, targetUserId],
    );

    if (!target) {
      throw new SignInSecurityError("That account no longer exists.", 404);
    }

    if (!target.twoFactorEnabled) {
      throw new SignInSecurityError(
        "This person does not use two-step sign-in.",
        409,
      );
    }

    await tx.query(`DELETE FROM "twoFactor" WHERE "userId" = $1`, [
      targetUserId,
    ]);
    await tx.query(
      `UPDATE "user" SET "twoFactorEnabled" = false, "updatedAt" = now() WHERE id = $1`,
      [targetUserId],
    );
    // Trusted-device marks are kept as verification rows with the user's id
    // as their value.
    await tx.query(
      `DELETE FROM verification WHERE identifier LIKE 'trust-device-%' AND value = $1`,
      [targetUserId],
    );
    await tx.query(`DELETE FROM session WHERE "userId" = $1`, [targetUserId]);
    await recordSystemAuditEvent(
      {
        actorEmail: actor.email,
        actorUserId: actor.userId,
        event: "two_factor_reset",
        ipAddress: actor.ipAddress ?? null,
        metadata: { targetEmail: target.email, targetName: target.name },
        organizationId: orgId,
        targetUserId,
        userAgent: actor.userAgent ?? null,
      },
      tx,
    );
  }, database);
}

/**
 * Sets how long sessions may go unused and how long they may last for the
 * organisation. Applies to sessions that are already open too, from their
 * next request.
 */
export async function setSessionLimits(
  actor: Actor,
  limits: {
    sessionIdleMinutes: number | null;
    sessionMaxHours: number | null;
  },
  database: DbPool = getDb(),
  organizationId?: string,
): Promise<void> {
  const { readOrganizationSettings, saveOrganizationSettings } = await import(
    "./settings.ts"
  );
  const orgId = await resolveSecurityOrgId(
    actor.userId,
    organizationId ?? actor.organizationId,
    database,
  );

  await withTransaction(async (tx) => {
    await lockActor(actor, orgId, tx);
    await tx.query(
      `SELECT id FROM public.organizations WHERE id = $1 FOR UPDATE`,
      [orgId],
    );

    const current = await readOrganizationSettings(orgId, tx);
    const changes: Record<string, { from: number | null; to: number | null }> =
      {};

    for (const field of ["sessionIdleMinutes", "sessionMaxHours"] as const) {
      const from = current?.[field] ?? null;

      if (from !== limits[field]) {
        changes[field] = { from, to: limits[field] };
      }
    }

    if (Object.keys(changes).length === 0) {
      return;
    }

    await saveOrganizationSettings(orgId, limits, tx);
    await recordSystemAuditEvent(
      {
        actorEmail: actor.email,
        actorUserId: actor.userId,
        event: "settings_changed",
        ipAddress: actor.ipAddress ?? null,
        metadata: { changes },
        organizationId: orgId,
        userAgent: actor.userAgent ?? null,
      },
      tx,
    );
  }, database);
}
