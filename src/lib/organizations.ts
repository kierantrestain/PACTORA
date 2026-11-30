import { randomBytes, randomUUID } from "node:crypto";

import {
  getDb,
  queryMany,
  queryOne,
  withTenantTransaction,
  withTransaction,
  type DbExecutor,
  type DbPool,
} from "./db/connection.ts";
import { resolveDeploymentModel, type EnvSource } from "./utils/env.ts";
import type { SignupMode } from "./signup-policy.ts";

export const ORGANIZATION_ROLES = ["owner", "admin", "member"] as const;
export type OrganizationRole = (typeof ORGANIZATION_ROLES)[number];

export const LICENSE_MODELS = ["hosted", "perpetual"] as const;
export type LicenseModel = (typeof LICENSE_MODELS)[number];

export const PLAN_TIERS = [
  "free",
  "standard",
  "business",
  "enterprise",
  "perpetual",
] as const;
export type PlanTier = (typeof PLAN_TIERS)[number];

export const ENTITLEMENT_STATUSES = [
  "active",
  "trialing",
  "past_due",
  "suspended",
  "cancelled",
] as const;
export type EntitlementStatus = (typeof ENTITLEMENT_STATUSES)[number];

export const DEFAULT_MIGRATED_ORGANIZATION_ID = "org_default";

export const ORGANIZATION_ID_PATTERN = /^[a-z0-9][a-z0-9_-]{1,63}$/;

export type OrganizationSummary = {
  brandColor: string | null;
  createdAt: number;
  entitlementStatus: EntitlementStatus;
  envelopeLimitMonthly: number | null;
  id: string;
  isDefaultInstall: boolean;
  licenseModel: LicenseModel;
  logoVersion: string | null;
  name: string;
  planTier: PlanTier;
  seatLimit: number | null;
  slug: string;
};

export type UserOrganizationMembership = OrganizationSummary & {
  joinedAt: number;
  role: OrganizationRole;
  userId: string;
};

export class OrganizationError extends Error {
  readonly code: string;
  readonly statusCode: number;

  constructor(message: string, statusCode = 400, code = "organization_error") {
    super(message);
    this.name = "OrganizationError";
    this.statusCode = statusCode;
    this.code = code;
  }
}

export function isOrgAdminRole(role: string | null | undefined): boolean {
  return role === "owner" || role === "admin";
}

export function isOrgOwnerRole(role: string | null | undefined): boolean {
  return role === "owner";
}

export function normalizeOrganizationRole(
  value: unknown,
): OrganizationRole | null {
  if (value === "owner" || value === "admin" || value === "member") {
    return value;
  }

  // Backward compatibility with V1.1 invitation/user role naming.
  if (value === "user") {
    return "member";
  }

  return null;
}

export function isValidOrganizationId(value: unknown): value is string {
  return typeof value === "string" && ORGANIZATION_ID_PATTERN.test(value);
}

export function normalizeOrganizationName(value: string): string {
  const cleaned = value.trim().replace(/\s+/g, " ");

  if (cleaned.length === 0) {
    throw new OrganizationError(
      "Organisation name is required.",
      400,
      "invalid_organization_name",
    );
  }

  if (cleaned.length > 120) {
    throw new OrganizationError(
      "Organisation name must be 120 characters or fewer.",
      400,
      "invalid_organization_name",
    );
  }

  return cleaned;
}

export function deriveDefaultOrganizationName(
  fullName: string,
  email?: string | null,
): string {
  const cleanedName = fullName.trim().replace(/\s+/g, " ");

  if (cleanedName.length > 0) {
    const suffix = cleanedName.endsWith("s") ? "' Workspace" : "'s Workspace";
    const maxPrefix = 120 - suffix.length;
    return `${cleanedName.slice(0, maxPrefix)}${suffix}`;
  }

  const localPart = email?.split("@")[0]?.trim();

  if (localPart && localPart.length > 0) {
    return `${localPart.slice(0, 100)}'s Workspace`;
  }

  return "My Workspace";
}

export function slugifyOrganizationName(name: string): string {
  const base = name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 50)
    .replace(/-+$/g, "");

  return base.length > 0 ? base : "workspace";
}

async function generateUniqueSlug(
  name: string,
  database: DbExecutor,
): Promise<string> {
  const base = slugifyOrganizationName(name);

  for (let attempt = 0; attempt < 8; attempt += 1) {
    const candidate =
      attempt === 0
        ? base
        : `${base.slice(0, 52)}-${randomBytes(3).toString("hex")}`;
    const existing = await queryOne<{ id: string }>(
      database,
      `select id from public.organizations where slug = $1`,
      [candidate],
    );

    if (!existing) {
      return candidate;
    }
  }

  return `org-${randomBytes(6).toString("hex")}`;
}

type OrgSummaryRow = {
  brand_color: string | null;
  created_at: number;
  entitlement_status: EntitlementStatus;
  envelope_limit_monthly: number | null;
  id: string;
  is_default_install: boolean;
  license_model: LicenseModel;
  logo_hash: string | null;
  name: string;
  plan_tier: PlanTier;
  seat_limit: number | null;
  slug: string;
};

type MembershipRow = OrgSummaryRow & {
  joined_at: number;
  role: OrganizationRole;
  user_id: string;
};

function toOrgSummary(row: OrgSummaryRow): OrganizationSummary {
  return {
    brandColor: row.brand_color,
    createdAt: row.created_at,
    entitlementStatus: row.entitlement_status,
    envelopeLimitMonthly: row.envelope_limit_monthly,
    id: row.id,
    isDefaultInstall: row.is_default_install,
    licenseModel: row.license_model,
    logoVersion: row.logo_hash,
    name: row.name,
    planTier: row.plan_tier,
    seatLimit: row.seat_limit,
    slug: row.slug,
  };
}

function toMembership(row: MembershipRow): UserOrganizationMembership {
  return {
    ...toOrgSummary(row),
    joinedAt: row.joined_at,
    role: row.role,
    userId: row.user_id,
  };
}

export async function getOrganizationById(
  organizationId: string,
  database: DbExecutor = getDb(),
): Promise<OrganizationSummary | null> {
  const row = await queryOne<OrgSummaryRow>(
    database,
    `select id, slug, name, is_default_install, brand_color, logo_hash,
            license_model, plan_tier, entitlement_status, seat_limit,
            envelope_limit_monthly, created_at
       from public.organizations
      where id = $1`,
    [organizationId],
  );

  return row ? toOrgSummary(row) : null;
}

export async function getDefaultInstallOrganization(
  database: DbExecutor = getDb(),
): Promise<OrganizationSummary | null> {
  const row = await queryOne<OrgSummaryRow>(
    database,
    `select id, slug, name, is_default_install, brand_color, logo_hash,
            license_model, plan_tier, entitlement_status, seat_limit,
            envelope_limit_monthly, created_at
       from public.organizations
      order by is_default_install desc, created_at asc, id asc
      limit 1`,
  );

  return row ? toOrgSummary(row) : null;
}

export async function getDefaultInstallOrganizationId(
  database: DbExecutor = getDb(),
): Promise<string | null> {
  const row = await queryOne<{ id: string }>(
    database,
    `select id
       from public.organizations
      order by is_default_install desc, created_at asc, id asc
      limit 1`,
  );

  return row?.id ?? null;
}

export async function listUserOrganizations(
  userId: string,
  database: DbExecutor = getDb(),
): Promise<UserOrganizationMembership[]> {
  const rows = await queryMany<MembershipRow>(
    database,
    `select o.id, o.slug, o.name, o.is_default_install, o.brand_color,
            o.logo_hash, o.license_model, o.plan_tier, o.entitlement_status,
            o.seat_limit, o.envelope_limit_monthly, o.created_at,
            m.role, m.user_id, m.joined_at
       from public.organization_memberships m
       join public.organizations o on o.id = m.organization_id
      where m.user_id = $1
      order by m.joined_at asc, o.created_at asc, o.id asc`,
    [userId],
  );

  return rows.map(toMembership);
}

export async function getUserOrganizationMembership(
  userId: string,
  organizationId: string,
  database: DbExecutor = getDb(),
): Promise<UserOrganizationMembership | null> {
  const row = await queryOne<MembershipRow>(
    database,
    `select o.id, o.slug, o.name, o.is_default_install, o.brand_color,
            o.logo_hash, o.license_model, o.plan_tier, o.entitlement_status,
            o.seat_limit, o.envelope_limit_monthly, o.created_at,
            m.role, m.user_id, m.joined_at
       from public.organization_memberships m
       join public.organizations o on o.id = m.organization_id
      where m.user_id = $1 and m.organization_id = $2`,
    [userId, organizationId],
  );

  return row ? toMembership(row) : null;
}

export async function getPrimaryOrganizationIdForUser(
  userId: string,
  database: DbExecutor = getDb(),
): Promise<string | null> {
  const row = await queryOne<{ organization_id: string }>(
    database,
    `select organization_id
       from public.organization_memberships
      where user_id = $1
      order by joined_at asc, organization_id asc
      limit 1`,
    [userId],
  );

  return row?.organization_id ?? null;
}

export async function createOrganizationForUser(
  input: {
    allowedEmailDomains?: string[];
    env?: EnvSource;
    invitationAllowedDomains?: string[];
    isDefaultInstall?: boolean;
    licenseModel?: LicenseModel;
    name: string;
    ownerUserId: string;
    planTier?: PlanTier;
    sessionToken?: string | null;
    signupMode?: SignupMode;
  },
  database?: DbExecutor,
  pool?: DbPool,
): Promise<UserOrganizationMembership> {
  const name = normalizeOrganizationName(input.name);
  const deployment = resolveDeploymentModel(input.env);
  const licenseModel: LicenseModel =
    input.licenseModel ?? (deployment === "hosted" ? "hosted" : "perpetual");
  const planTier: PlanTier =
    input.planTier ?? (licenseModel === "perpetual" ? "perpetual" : "standard");
  const signupMode: SignupMode = input.signupMode ?? "closed";
  const allowedEmailDomains = input.allowedEmailDomains ?? [];
  const invitationAllowedDomains = input.invitationAllowedDomains ?? [];
  const now = Math.floor(Date.now() / 1000);

  const run = async (db: DbExecutor): Promise<UserOrganizationMembership> => {
    const id = `org_${randomUUID().replaceAll("-", "").slice(0, 20)}`;
    const slug = await generateUniqueSlug(name, db);

    const orgRow = await queryOne<OrgSummaryRow>(
      db,
      `insert into public.organizations (
         id, slug, name, is_default_install, signup_mode,
         allowed_email_domains, invitation_allowed_domains,
         license_model, plan_tier, entitlement_status,
         created_by_user_id, created_at, updated_at
       )
       values ($1, $2, $3, $4, $5, $6, $7, $8, $9, 'active', $10, $11, $11)
       returning id, slug, name, is_default_install, brand_color, logo_hash,
                 license_model, plan_tier, entitlement_status, seat_limit,
                 envelope_limit_monthly, created_at`,
      [
        id,
        slug,
        name,
        input.isDefaultInstall === true,
        signupMode,
        allowedEmailDomains,
        invitationAllowedDomains,
        licenseModel,
        planTier,
        input.ownerUserId,
        now,
      ],
    );

    if (!orgRow) {
      throw new OrganizationError(
        "Could not create organisation.",
        500,
        "create_failed",
      );
    }

    await db.query(
      `insert into public.organization_memberships (
         organization_id, user_id, role, joined_at, updated_at
       )
       values ($1, $2, 'owner', $3, $3)`,
      [id, input.ownerUserId, now],
    );

    if (input.sessionToken) {
      await db.query(
        `update public.session
            set active_organization_id = $1
          where token = $2 and "userId" = $3`,
        [id, input.sessionToken, input.ownerUserId],
      );
    }

    return {
      ...toOrgSummary(orgRow),
      joinedAt: now,
      role: "owner",
      userId: input.ownerUserId,
    };
  };

  return database ? run(database) : withTransaction(run, pool ?? getDb());
}

/**
 * Adds a user to an organisation (used by invitation acceptance and self-hosted
 * member signup). Never elevates a user to platform admin.
 */
export async function addOrganizationMember(
  input: {
    organizationId: string;
    role: OrganizationRole;
    sessionToken?: string | null;
    userId: string;
  },
  database: DbExecutor = getDb(),
): Promise<void> {
  const now = Math.floor(Date.now() / 1000);

  await database.query(
    `insert into public.organization_memberships (
       organization_id, user_id, role, joined_at, updated_at
     )
     values ($1, $2, $3, $4, $4)
     on conflict (organization_id, user_id) do update
       set role = case
             when public.organization_memberships.role = 'owner' then 'owner'
             when excluded.role = 'owner' then 'owner'
             when public.organization_memberships.role = 'admin' or excluded.role = 'admin' then 'admin'
             else 'member'
           end,
           updated_at = excluded.updated_at`,
    [input.organizationId, input.userId, input.role, now],
  );

  if (input.sessionToken) {
    await database.query(
      `update public.session
          set active_organization_id = $1
        where token = $2 and "userId" = $3`,
      [input.organizationId, input.sessionToken, input.userId],
    );
  }
}

/**
 * Resolves the active organisation for an authenticated session exclusively
 * from the server-side `session.active_organization_id` column validated
 * against `organization_memberships`. Never trusts client headers or params.
 */
export async function resolveActiveOrganizationForSession(
  input: {
    sessionToken: string;
    userId: string;
  },
  database: DbExecutor = getDb(),
): Promise<{
  active: UserOrganizationMembership;
  organizations: UserOrganizationMembership[];
} | null> {
  const [sessionRow, organizations] = await Promise.all([
    queryOne<{ active_organization_id: string | null }>(
      database,
      `select active_organization_id
         from public.session
        where token = $1 and "userId" = $2`,
      [input.sessionToken, input.userId],
    ),
    listUserOrganizations(input.userId, database),
  ]);

  if (organizations.length === 0) {
    return null;
  }

  const preferredId = sessionRow?.active_organization_id ?? null;
  const active =
    (preferredId
      ? organizations.find((org) => org.id === preferredId)
      : undefined) ?? organizations[0];

  if (sessionRow && preferredId !== active.id) {
    await database.query(
      `update public.session
          set active_organization_id = $1
        where token = $2 and "userId" = $3`,
      [active.id, input.sessionToken, input.userId],
    );
  }

  return { active, organizations };
}

/**
 * Switches a session's active organisation after strictly verifying membership.
 */
export async function switchSessionOrganization(
  input: {
    organizationId: string;
    sessionToken: string;
    userId: string;
  },
  database: DbExecutor = getDb(),
): Promise<UserOrganizationMembership> {
  if (!isValidOrganizationId(input.organizationId)) {
    throw new OrganizationError(
      "Invalid organisation identifier.",
      400,
      "invalid_organization_id",
    );
  }

  const membership = await getUserOrganizationMembership(
    input.userId,
    input.organizationId,
    database,
  );

  if (!membership) {
    throw new OrganizationError(
      "You do not have access to this organisation.",
      403,
      "not_a_member",
    );
  }

  await database.query(
    `update public.session
        set active_organization_id = $1
      where token = $2 and "userId" = $3`,
    [membership.id, input.sessionToken, input.userId],
  );

  return membership;
}

/**
 * Tenant-scoped export of an organisation's metadata, members, teams,
 * envelopes, agreements, templates, builder documents, invitations, webhooks
 * and audit trail. Executes inside a tenant-scoped RLS transaction so it can
 * never read another tenant's rows.
 */
export async function exportOrganizationBundle(
  organizationId: string,
  pool: DbPool = getDb(),
) {
  return withTenantTransaction(
    organizationId,
    async (tx) => {
      const organization = await queryOne(
        tx,
        `select id, slug, name, brand_color, terms_url, privacy_url,
                support_address, sender_address, signup_mode,
                allowed_email_domains, invitation_allowed_domains,
                retention_days, part11_mode, require_two_factor,
                session_idle_minutes, session_max_hours, license_model,
                plan_tier, entitlement_status, seat_limit,
                envelope_limit_monthly, created_at, updated_at
           from public.organizations
          where id = $1`,
        [organizationId],
      );
      const members = await queryMany(
        tx,
        `select u.id, u.name, u.email, m.role, m.joined_at, m.identity_verified_at
           from public.organization_memberships m
           join public."user" u on u.id = m.user_id
          where m.organization_id = $1
          order by m.joined_at asc, u.id asc`,
        [organizationId],
      );
      const teams = await queryMany(
        tx,
        `select id, name, created_at, updated_at
           from public.teams
          where organization_id = $1
          order by lower(name) asc`,
        [organizationId],
      );
      const envelopes = await queryMany(
        tx,
        `select id, user_id, title, status, source_pdf_filename,
                source_pdf_hash, signed_pdf_sha256, evidence_sha256,
                sent_at, completed_at, declined_at, voided_at, created_at
           from public.envelopes
          where organization_id = $1
          order by created_at desc`,
        [organizationId],
      );
      const agreements = await queryMany(
        tx,
        `select envelope_id, counterparty, contract_value_cents, currency,
                effective_date, end_date, renewal_notice_days, auto_renews,
                tags, created_at, updated_at
           from public.agreement_records
          where organization_id = $1
          order by created_at desc`,
        [organizationId],
      );
      const templates = await queryMany(
        tx,
        `select id, user_id, name, source_pdf_filename, page_count,
                created_at, updated_at
           from public.templates
          where organization_id = $1
          order by created_at desc`,
        [organizationId],
      );
      const builderDocuments = await queryMany(
        tx,
        `select id, user_id, title, is_template, envelope_id,
                created_at, updated_at
           from public.builder_documents
          where organization_id = $1
          order by updated_at desc`,
        [organizationId],
      );
      const invitations = await queryMany(
        tx,
        `select id, email, role, created_at, expires_at, accepted_at, revoked_at
           from public.workspace_invitations
          where organization_id = $1
          order by created_at desc`,
        [organizationId],
      );
      const emailAccounts = await queryMany(
        tx,
        `select id, scope, provider, preset_id, email_address, display_name,
                status, is_default, shared_with, created_at
           from public.email_accounts
          where organization_id = $1
          order by created_at desc`,
        [organizationId],
      );
      const webhooks = await queryMany(
        tx,
        `select id, url, description, events, enabled, created_at, updated_at
           from public.webhook_endpoints
          where organization_id = $1
          order by created_at desc`,
        [organizationId],
      );
      const auditEvents = await queryMany(
        tx,
        `select id, sequence, event, actor_user_id, actor_email,
                target_user_id, metadata, created_at
           from public.system_audit_events
          where organization_id = $1
          order by sequence desc
          limit 5000`,
        [organizationId],
      );

      return {
        exportedAt: Math.floor(Date.now() / 1000),
        format: "pactora-organization-export",
        version: 1,
        organization,
        members,
        teams,
        envelopes,
        agreements,
        templates,
        builderDocuments,
        invitations,
        emailAccounts,
        webhooks,
        auditEvents,
      };
    },
    pool,
  );
}
