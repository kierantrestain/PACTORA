import {
  type DbExecutor,
  type DbPool,
  getDb,
  queryMany,
  queryOne,
  withTransaction,
} from "./db/connection.ts";
import { SIGNUDOC_NAME } from "./branding.ts";
import { namesMatch } from "./name-match.ts";
import {
  getDefaultInstallOrganizationId,
  getPrimaryOrganizationIdForUser,
  isOrgAdminRole,
} from "./organizations.ts";
import { createEmailService, type EmailService } from "./services/email.ts";
import { recordSystemAuditEvent } from "./services/system-audit.ts";
import {
  getBranding,
  getOrganizationBranding,
  getOrganizationSettings,
  getSettings,
  readOrganizationSettings,
  saveOrganizationSettings,
} from "./settings.ts";
import { type SignatureMeaning } from "./types/domain.ts";

// Part 11 mode: the controls 21 CFR Part 11 asks of a system that keeps
// signed electronic records, for installs that turn it on.
//
// - Every signer signs with their own account on this install (11.100(a)),
//   and an administrator has recorded that they checked who the person is
//   (11.100(b)).
// - The signer gives their email address and password to open the document
//   and again for each signature (11.200(a)). Five wrong passwords lock the
//   account for signing until an administrator unlocks it, and the
//   administrators are told (11.300(d)).
// - Each signature says what it means: approval, review, responsibility or
//   authorship, printed beside it with the signer's name and the time
//   (11.50).
// - Finished envelopes are never deleted by the retention period or a data
//   request, and a void needs a reason.
//
// Whether an install meets Part 11 depends on how it is validated and run.
// This is the software's part only.

export const MAX_SIGNING_PASSWORD_ATTEMPTS = 5;

export {
  parseSignatureMeaning,
  SIGNATURE_MEANING_DETAILS,
  signatureMeaningLabel,
} from "./signature-meanings.ts";

export class Part11Error extends Error {
  readonly statusCode: number;

  constructor(message: string, statusCode: number) {
    super(message);
    this.name = "Part11Error";
    this.statusCode = statusCode;
  }
}

/** Whether Part 11 mode is on right now for this organisation (or install). */
export async function isPart11ModeOn(organizationId?: string): Promise<boolean> {
  if (organizationId) {
    return (await getOrganizationSettings(organizationId)).part11Mode;
  }

  return (await getSettings()).part11Mode;
}

/**
 * When an administrator confirmed who an account's holder is, as long as
 * the account still has the name and email address they confirmed, or
 * null. A confirmation is of a person: once the account's name or address
 * changes it no longer says who signs with it. `u` is the "user" row.
 */
export const CURRENT_IDENTITY_VERIFIED_AT_SQL = `
  CASE
    WHEN u.identity_verified_name IS NOT DISTINCT FROM u.name
      AND lower(u.identity_verified_email) = lower(u.email)
    THEN u.identity_verified_at
  END
`;

const MEMBERSHIP_IDENTITY_VERIFIED_AT_SQL = `
  CASE
    WHEN m.identity_verified_name IS NOT DISTINCT FROM u.name
      AND lower(m.identity_verified_email) = lower(u.email)
    THEN m.identity_verified_at
  END
`;

export type Part11SignerAccount = {
  email: string;
  emailVerified: boolean;
  identityVerifiedAt: number | null;
  name: string;
  signingLockedAt: number | null;
  userId: string;
};

/**
 * The member accounts these addresses belong to within the organisation,
 * keyed by lower-case address.
 */
export async function findSignerAccounts(
  emails: readonly string[],
  database: DbExecutor = getDb(),
  organizationId?: string,
): Promise<Map<string, Part11SignerAccount>> {
  if (emails.length === 0) {
    return new Map();
  }

  const orgId =
    organizationId ?? (await getDefaultInstallOrganizationId(database));

  if (!orgId) {
    return new Map();
  }

  const rows = await queryMany<Part11SignerAccount>(
    database,
    `
      SELECT
        u.id AS "userId",
        u.email,
        u.name,
        u."emailVerified" AS "emailVerified",
        ${MEMBERSHIP_IDENTITY_VERIFIED_AT_SQL} AS "identityVerifiedAt",
        u.signing_locked_at AS "signingLockedAt"
      FROM public.organization_memberships m
      JOIN public."user" u ON u.id = m.user_id
      WHERE m.organization_id = $2
        AND lower(u.email) = ANY($1)
    `,
    [emails.map((email) => email.toLowerCase()), orgId],
  );

  return new Map(rows.map((row) => [row.email.toLowerCase(), row]));
}

/**
 * Why this signer cannot sign a Part 11 envelope, or null when they can.
 * Said in words the sender can act on.
 */
export function describePart11SignerProblem(
  signer: {
    email: string;
    name: string;
    signatureMeaning?: SignatureMeaning | null;
  },
  account: Part11SignerAccount | undefined,
): string | null {
  if (!account) {
    return `${signer.name} (${signer.email}) needs an account on this site before they can sign. Part 11 mode only lets people sign with their own account.`;
  }

  if (!account.emailVerified) {
    return `${signer.name} has not confirmed their email address yet.`;
  }

  if (account.identityVerifiedAt === null) {
    return `An administrator has to confirm ${signer.name}'s identity under Settings, People before they can sign.`;
  }

  // The signature is shown and recorded under the confirmed person's name,
  // so the envelope has to be sent to that person, not under another name.
  if (!namesMatch(signer.name, account.name)) {
    return `The account for ${signer.email} is confirmed as ${account.name}. Part 11 signatures are made in the confirmed name, so use that name for this signer.`;
  }

  if (account.signingLockedAt !== null) {
    return `${signer.name}'s account is locked for signing after too many wrong passwords. An administrator can unlock it under Settings, People.`;
  }

  if (!signer.signatureMeaning) {
    return `Choose what ${signer.name}'s signature means (approval, review, responsibility or authorship).`;
  }

  return null;
}

type Actor = {
  email: string;
  ipAddress?: string | null;
  organizationId?: string;
  userAgent?: string | null;
  userId: string;
};

async function resolvePart11OrgId(
  userId: string,
  organizationId: string | undefined,
  database: DbExecutor,
): Promise<string> {
  const resolved =
    organizationId ??
    (await getPrimaryOrganizationIdForUser(userId, database)) ??
    (await getDefaultInstallOrganizationId(database));

  if (!resolved) {
    throw new Part11Error("No organisation found.", 400);
  }

  return resolved;
}

async function assertActorIsAdmin(
  actor: Actor,
  organizationId: string,
  tx: DbExecutor,
) {
  const row = await queryOne<{ role: string }>(
    tx,
    `
      SELECT role
      FROM public.organization_memberships
      WHERE organization_id = $1 AND user_id = $2
    `,
    [organizationId, actor.userId],
  );

  if (!isOrgAdminRole(row?.role)) {
    throw new Part11Error("Only an administrator can do this.", 403);
  }
}

type TargetRow = {
  email: string;
  emailVerified: boolean;
  identityVerifiedAt: number | null;
  name: string;
  signingLockedAt: number | null;
};

async function lockTarget(
  targetUserId: string,
  organizationId: string,
  tx: DbExecutor,
): Promise<TargetRow> {
  const target = await queryOne<TargetRow>(
    tx,
    `
      SELECT
        u.email,
        u.name,
        u."emailVerified" AS "emailVerified",
        m.identity_verified_at AS "identityVerifiedAt",
        u.signing_locked_at AS "signingLockedAt"
      FROM public.organization_memberships m
      JOIN public."user" u ON u.id = m.user_id
      WHERE m.organization_id = $1 AND m.user_id = $2
      FOR UPDATE OF m, u
    `,
    [organizationId, targetUserId],
  );

  if (!target) {
    throw new Part11Error("That account no longer exists.", 404);
  }

  return target;
}

/**
 * Records that an administrator checked who this person is (for example
 * against an ID document or an HR record), or takes that back. The note
 * says how, and goes in the organisation's audit trail with the change.
 */
export async function setIdentityVerification(
  actor: Actor,
  targetUserId: string,
  input: { note?: string | null; verified: boolean },
  database: DbPool = getDb(),
  organizationId?: string,
): Promise<void> {
  const note = input.note?.trim().slice(0, 500) || null;

  if (input.verified && !note) {
    throw new Part11Error(
      "Say how you checked this person's identity, for example the document you saw.",
      400,
    );
  }

  const orgId = await resolvePart11OrgId(
    actor.userId,
    organizationId ?? actor.organizationId,
    database,
  );

  await withTransaction(async (tx) => {
    await assertActorIsAdmin(actor, orgId, tx);

    const target = await lockTarget(targetUserId, orgId, tx);

    if (input.verified && !target.emailVerified) {
      throw new Part11Error(
        "This person has not confirmed their email address yet.",
        409,
      );
    }

    const now = Math.floor(Date.now() / 1000);

    await tx.query(
      `
        UPDATE public.organization_memberships
        SET
          identity_verified_at = $1,
          identity_verified_by = $2,
          identity_verification_note = $3,
          identity_verified_name = $4,
          identity_verified_email = $5,
          updated_at = $6
        WHERE organization_id = $7 AND user_id = $8
      `,
      input.verified
        ? [now, actor.userId, note, target.name, target.email, now, orgId, targetUserId]
        : [null, null, null, null, null, now, orgId, targetUserId],
    );
    await tx.query(
      `
        UPDATE "user"
        SET
          identity_verified_at = $1,
          identity_verified_by = $2,
          identity_verification_note = $3,
          identity_verified_name = $4,
          identity_verified_email = $5,
          "updatedAt" = now()
        WHERE id = $6
      `,
      input.verified
        ? [now, actor.userId, note, target.name, target.email, targetUserId]
        : [null, null, null, null, null, targetUserId],
    );
    await recordSystemAuditEvent(
      {
        actorEmail: actor.email,
        actorUserId: actor.userId,
        createdAt: now,
        event: input.verified
          ? "identity_verified"
          : "identity_verification_revoked",
        ipAddress: actor.ipAddress ?? null,
        metadata: {
          note,
          previousVerifiedAt: target.identityVerifiedAt,
          targetEmail: target.email,
          targetName: target.name,
        },
        organizationId: orgId,
        targetUserId,
        userAgent: actor.userAgent ?? null,
      },
      tx,
    );
  }, database);
}

/** Lets a person whose wrong passwords locked them sign again. */
export async function unlockSigning(
  actor: Actor,
  targetUserId: string,
  database: DbPool = getDb(),
  organizationId?: string,
): Promise<void> {
  const orgId = await resolvePart11OrgId(
    actor.userId,
    organizationId ?? actor.organizationId,
    database,
  );

  await withTransaction(async (tx) => {
    await assertActorIsAdmin(actor, orgId, tx);

    const target = await lockTarget(targetUserId, orgId, tx);

    if (target.signingLockedAt === null) {
      return;
    }

    await tx.query(
      `
        UPDATE "user"
        SET signing_locked_at = NULL, signing_failed_attempts = 0
        WHERE id = $1
      `,
      [targetUserId],
    );
    await recordSystemAuditEvent(
      {
        actorEmail: actor.email,
        actorUserId: actor.userId,
        event: "signing_unlocked",
        ipAddress: actor.ipAddress ?? null,
        metadata: {
          lockedAt: target.signingLockedAt,
          targetEmail: target.email,
          targetName: target.name,
        },
        organizationId: orgId,
        targetUserId,
        userAgent: actor.userAgent ?? null,
      },
      tx,
    );
  }, database);
}

/** Checks a password against an account's stored hash. */
export type PasswordVerifier = (input: {
  hash: string;
  password: string;
}) => Promise<boolean>;

async function defaultPasswordVerifier(input: {
  hash: string;
  password: string;
}): Promise<boolean> {
  // The same hashing Better Auth signs people in with. Loaded here, not at
  // the top, so this module can be used where the auth server is not set up.
  const { getAuth } = await import("./auth/server.ts");
  const context = await getAuth().$context;

  return context.password.verify(input);
}

export type SigningPasswordResult =
  | { ok: true }
  | {
      attemptsLeft: number;
      /**
       * An administrator took back the identity confirmation, or the email
       * address is no longer confirmed, since the envelope was sent.
       */
      identityNotConfirmed?: true;
      locked: boolean;
      ok: false;
    };

/**
 * The two parts of a Part 11 signature: the account's email address (its
 * identification code) and its password. Wrong answers count against the
 * account, and the fifth in a row locks it for signing and tells the
 * administrators. A right answer clears the count.
 */
export async function checkSigningCredentials(
  input: {
    email: string;
    ipAddress?: string | null;
    organizationId?: string;
    password: string;
    /**
     * The name the signature is made in. It has to be the confirmed
     * person's: a confirmation of someone else, made after the envelope was
     * sent, does not count for it.
     */
    signerName?: string;
    userAgent?: string | null;
    userId: string;
  },
  {
    database = getDb(),
    emailService,
    organizationId,
    verifyPassword = defaultPasswordVerifier,
  }: {
    database?: DbPool;
    emailService?: EmailService;
    organizationId?: string;
    verifyPassword?: PasswordVerifier;
  } = {},
): Promise<SigningPasswordResult> {
  const orgId =
    organizationId ??
    input.organizationId ??
    (await getPrimaryOrganizationIdForUser(input.userId, database)) ??
    (await getDefaultInstallOrganizationId(database));

  const outcome = await withTransaction(async (tx) => {
    const account = await queryOne<{
      email: string;
      emailVerified: boolean;
      failedAttempts: number;
      hash: string | null;
      identityVerifiedAt: number | null;
      lockedAt: number | null;
      name: string;
    }>(
      tx,
      orgId
        ? `
            SELECT
              u.email,
              u.name,
              u.signing_failed_attempts AS "failedAttempts",
              u.signing_locked_at AS "lockedAt",
              u."emailVerified" AS "emailVerified",
              ${MEMBERSHIP_IDENTITY_VERIFIED_AT_SQL} AS "identityVerifiedAt",
              (
                SELECT a.password FROM account a
                WHERE a."userId" = u.id AND a."providerId" = 'credential'
                LIMIT 1
              ) AS hash
            FROM public.organization_memberships m
            JOIN public."user" u ON u.id = m.user_id
            WHERE m.organization_id = $2 AND u.id = $1
            FOR UPDATE OF u
          `
        : `
            SELECT
              u.email,
              u.name,
              u.signing_failed_attempts AS "failedAttempts",
              u.signing_locked_at AS "lockedAt",
              u."emailVerified" AS "emailVerified",
              ${CURRENT_IDENTITY_VERIFIED_AT_SQL} AS "identityVerifiedAt",
              (
                SELECT a.password FROM account a
                WHERE a."userId" = u.id AND a."providerId" = 'credential'
                LIMIT 1
              ) AS hash
            FROM "user" u
            WHERE u.id = $1
            FOR UPDATE OF u
          `,
      orgId ? [input.userId, orgId] : [input.userId],
    );

    if (!account) {
      return { attemptsLeft: 0, locked: true, ok: false as const };
    }

    if (account.lockedAt !== null) {
      return { attemptsLeft: 0, locked: true, ok: false as const };
    }

    // Checked again at every signature: what was true at send may not be
    // now. Not a wrong password, so it does not count towards the lock.
    if (
      !account.emailVerified ||
      account.identityVerifiedAt === null ||
      (input.signerName !== undefined &&
        !namesMatch(input.signerName, account.name))
    ) {
      return {
        attemptsLeft: Math.max(
          0,
          MAX_SIGNING_PASSWORD_ATTEMPTS - account.failedAttempts,
        ),
        identityNotConfirmed: true as const,
        locked: false,
        ok: false as const,
      };
    }

    const emailMatches =
      input.email.trim().toLowerCase() === account.email.toLowerCase();
    const passwordMatches =
      account.hash !== null && input.password.length > 0
        ? await verifyPassword({ hash: account.hash, password: input.password })
        : false;

    if (emailMatches && passwordMatches) {
      if (account.failedAttempts > 0) {
        await tx.query(
          `UPDATE "user" SET signing_failed_attempts = 0 WHERE id = $1`,
          [input.userId],
        );
      }

      return { ok: true as const };
    }

    const failedAttempts = account.failedAttempts + 1;
    const locked = failedAttempts >= MAX_SIGNING_PASSWORD_ATTEMPTS;
    const now = Math.floor(Date.now() / 1000);

    await tx.query(
      `
        UPDATE "user"
        SET signing_failed_attempts = $1, signing_locked_at = $2
        WHERE id = $3
      `,
      [failedAttempts, locked ? now : null, input.userId],
    );
    await recordSystemAuditEvent(
      {
        actorEmail: account.email,
        actorUserId: input.userId,
        createdAt: now,
        event: locked ? "signing_locked" : "reauthentication_failed",
        ipAddress: input.ipAddress ?? null,
        metadata: { failedAttempts },
        organizationId: orgId ?? null,
        targetUserId: input.userId,
        userAgent: input.userAgent ?? null,
      },
      tx,
    );

    return {
      account,
      attemptsLeft: Math.max(0, MAX_SIGNING_PASSWORD_ATTEMPTS - failedAttempts),
      locked,
      ok: false as const,
    };
  }, database);

  if (
    !outcome.ok &&
    "account" in outcome &&
    outcome.account &&
    outcome.locked
  ) {
    await alertAdministrators(
      { email: outcome.account.email, name: outcome.account.name },
      { database, emailService, organizationId: orgId ?? undefined },
    );
  }

  if (outcome.ok) {
    return { ok: true };
  }

  return {
    attemptsLeft: outcome.attemptsLeft,
    ...("identityNotConfirmed" in outcome && outcome.identityNotConfirmed
      ? { identityNotConfirmed: true as const }
      : {}),
    locked: outcome.locked,
    ok: false,
  };
}

/** Tells every administrator of the organisation that an account was locked for signing. */
async function alertAdministrators(
  person: { email: string; name: string },
  {
    database,
    emailService,
    organizationId,
  }: {
    database: DbExecutor;
    emailService?: EmailService;
    organizationId?: string;
  },
): Promise<void> {
  try {
    const admins = organizationId
      ? await queryMany<{ email: string }>(
          database,
          `
            SELECT u.email
            FROM public.organization_memberships m
            JOIN public."user" u ON u.id = m.user_id
            WHERE m.organization_id = $1 AND m.role IN ('owner', 'admin')
          `,
          [organizationId],
        )
      : [];
    // The alert goes out even when the branding cannot be read.
    const productName = await (organizationId
      ? getOrganizationBranding(organizationId, process.env, database)
      : getBranding()
    )
      .then((branding) => branding.productName)
      .catch(() => SIGNUDOC_NAME);
    const service = emailService ?? createEmailService();
    const textBody = [
      `${person.name} <${person.email}> gave the wrong password ${MAX_SIGNING_PASSWORD_ATTEMPTS} times in a row while signing on ${productName}.`,
      "",
      "Their account can no longer sign until an administrator unlocks it under Settings, People.",
      "If this was not them, someone may be trying to sign in their name. Check with them before unlocking.",
    ].join("\n");

    // One failed delivery must not keep the alert from the others.
    for (const admin of admins) {
      try {
        await service.send({
          subject: `Signing locked for ${person.name}`,
          template: "signing_lock_alert",
          textBody,
          to: admin.email,
        });
      } catch (error) {
        console.error("Failed to send a signing lock alert:", error);
      }
    }
  } catch (error) {
    // The lock is in place and in the audit trail; the email is a courtesy.
    console.error("Failed to tell administrators about a signing lock:", error);
  }
}

/**
 * Turns Part 11 mode on or off for the organisation. Turning it on needs the
 * retention period off first, because Part 11 records are kept for as long
 * as the regulations that apply to them say, not by a timer here.
 */
export async function setPart11Mode(
  actor: Actor,
  enabled: boolean,
  database: DbPool = getDb(),
  organizationId?: string,
): Promise<void> {
  const orgId = await resolvePart11OrgId(
    actor.userId,
    organizationId ?? actor.organizationId,
    database,
  );

  await withTransaction(async (tx) => {
    await assertActorIsAdmin(actor, orgId, tx);
    // Lock the organisation row so two changes cannot cross.
    await tx.query(
      `SELECT id FROM public.organizations WHERE id = $1 FOR UPDATE`,
      [orgId],
    );

    const current = await readOrganizationSettings(orgId, tx);
    const wasEnabled = current?.part11Mode ?? false;

    if (wasEnabled === enabled) {
      return;
    }

    if (enabled && current?.retentionDays != null) {
      throw new Part11Error(
        "Turn off the retention period under Organization first. Part 11 records are kept for as long as the rules that apply to them require.",
        409,
      );
    }

    await saveOrganizationSettings(orgId, { part11Mode: enabled }, tx);
    await recordSystemAuditEvent(
      {
        actorEmail: actor.email,
        actorUserId: actor.userId,
        event: "part11_mode_changed",
        ipAddress: actor.ipAddress ?? null,
        metadata: { from: wasEnabled, to: enabled },
        organizationId: orgId,
        userAgent: actor.userAgent ?? null,
      },
      tx,
    );
  }, database);
}
