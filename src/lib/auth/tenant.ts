import { NextResponse } from "next/server";

import { getDb, type DbExecutor } from "../db/connection.ts";
import {
  isOrgAdminRole,
  isOrgOwnerRole,
  resolveActiveOrganizationForSession,
  type OrganizationRole,
  type UserOrganizationMembership,
} from "../organizations.ts";
import { logSecurityEvent } from "../security/logging.ts";
import { getClientIpAddress, getRequestPathname } from "../security/request.ts";
import { getOrganizationSettings } from "../settings.ts";
import { needsTwoFactorSetup } from "../sign-in-security.ts";
import {
  isOrgAdminUser,
  isOrgOwnerUser,
  isPlatformAdminUser,
} from "./roles.ts";
import { getAuthSessionFromHeaders } from "./server.ts";

export { isOrgAdminUser, isOrgOwnerUser, isPlatformAdminUser };

export type AuthSession = NonNullable<
  Awaited<ReturnType<typeof getAuthSessionFromHeaders>>
>;

export type TenantSession = AuthSession & {
  activeOrganization: UserOrganizationMembership;
  isOrgAdmin: boolean;
  isOrgOwner: boolean;
  isPlatformAdmin: boolean;
  organizationId: string;
  organizationRole: OrganizationRole;
  organizations: UserOrganizationMembership[];
};

export async function resolveTenantSessionFromHeaders(
  requestHeaders: Headers,
  database: DbExecutor = getDb(),
): Promise<TenantSession | null> {
  const session = await getAuthSessionFromHeaders(requestHeaders);

  if (!session) {
    return null;
  }

  const [resolved, platformAdmin] = await Promise.all([
    resolveActiveOrganizationForSession(
      {
        sessionToken: session.session.token,
        userId: session.user.id,
      },
      database,
    ),
    isPlatformAdminUser(session.user.id, database),
  ]);

  if (!resolved) {
    return null;
  }

  return {
    ...session,
    activeOrganization: resolved.active,
    isOrgAdmin: isOrgAdminRole(resolved.active.role),
    isOrgOwner: isOrgOwnerRole(resolved.active.role),
    isPlatformAdmin: platformAdmin,
    organizationId: resolved.active.id,
    organizationRole: resolved.active.role,
    organizations: resolved.organizations,
  };
}

export async function getTenantSession(): Promise<TenantSession | null> {
  const { headers } = await import("next/headers");
  const requestHeaders = await headers();

  return resolveTenantSessionFromHeaders(requestHeaders);
}

/**
 * Authenticated, email-verified user with a validated active organisation
 * membership. Enforces the active organisation's 2FA policy.
 */
export async function requireTenantSession(
  request: Request,
): Promise<TenantSession | NextResponse> {
  const session = await getAuthSessionFromHeaders(request.headers);

  if (!session) {
    return NextResponse.json({ error: "Unauthorized." }, { status: 401 });
  }

  if (session.user.emailVerified !== true) {
    logSecurityEvent("warn", {
      category: "email_verification_required",
      ipAddress: getClientIpAddress(request.headers),
      message: "Blocked an authenticated sender action for an unverified user.",
      path: getRequestPathname(request),
      userId: session.user.id,
    });

    return NextResponse.json(
      { error: "Verify your email address before continuing." },
      { status: 403 },
    );
  }

  const [resolved, platformAdmin] = await Promise.all([
    resolveActiveOrganizationForSession({
      sessionToken: session.session.token,
      userId: session.user.id,
    }),
    isPlatformAdminUser(session.user.id),
  ]);

  if (!resolved) {
    return NextResponse.json(
      {
        code: "no_organization",
        error: "You do not belong to an active organisation.",
      },
      { status: 403 },
    );
  }

  const orgSettings = await getOrganizationSettings(resolved.active.id);

  if (await needsTwoFactorSetup(orgSettings, session.user)) {
    return NextResponse.json(
      { error: "Set up two-step sign-in before continuing." },
      { status: 403 },
    );
  }

  return {
    ...session,
    activeOrganization: resolved.active,
    isOrgAdmin: isOrgAdminRole(resolved.active.role),
    isOrgOwner: isOrgOwnerRole(resolved.active.role),
    isPlatformAdmin: platformAdmin,
    organizationId: resolved.active.id,
    organizationRole: resolved.active.role,
    organizations: resolved.organizations,
  };
}

/**
 * Requires the authenticated user to be an owner or administrator of their
 * currently active organisation. Never grants platform-wide privileges.
 */
export async function requireOrgAdminSession(
  request: Request,
): Promise<TenantSession | NextResponse> {
  const tenant = await requireTenantSession(request);

  if (tenant instanceof NextResponse) {
    return tenant;
  }

  if (!tenant.isOrgAdmin) {
    return NextResponse.json(
      { error: "Only an organisation administrator can do this." },
      { status: 403 },
    );
  }

  return tenant;
}

/**
 * Requires the authenticated user to be an owner of their active organisation.
 */
export async function requireOrgOwnerSession(
  request: Request,
): Promise<TenantSession | NextResponse> {
  const tenant = await requireTenantSession(request);

  if (tenant instanceof NextResponse) {
    return tenant;
  }

  if (!tenant.isOrgOwner) {
    return NextResponse.json(
      { error: "Only an organisation owner can do this." },
      { status: 403 },
    );
  }

  return tenant;
}

/**
 * Requires genuine platform-level administration (`user.is_platform_admin`).
 * Organisation owners and admins NEVER satisfy this check.
 */
export async function requirePlatformAdminSession(
  request: Request,
): Promise<TenantSession | NextResponse> {
  const tenant = await requireTenantSession(request);

  if (tenant instanceof NextResponse) {
    return tenant;
  }

  if (!tenant.isPlatformAdmin) {
    return NextResponse.json(
      { error: "Only a platform administrator can do this." },
      { status: 403 },
    );
  }

  return tenant;
}
