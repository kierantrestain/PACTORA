import { NextResponse } from "next/server";

import { requireAdminSession } from "@/lib/auth/admin";
import {
  BrandLogoError,
  MAX_LOGO_BYTES,
  removeBrandLogo,
  saveBrandLogo,
} from "@/lib/brand-logo";
import { buildBrandLogoPath } from "@/lib/branding";
import { logRouteError, logSecurityEvent } from "@/lib/security/logging";
import {
  applyRateLimit,
  buildRateLimitKey,
} from "@/lib/security/route-controls";
import {
  getClientIpAddress,
  getRequestPathname,
  getRequestUserAgent,
} from "@/lib/security/request";
import { recordSystemAuditEvent } from "@/lib/services/system-audit";
import { isHostedMode } from "@/lib/utils/env";
import { readLimitedBody } from "@/lib/utils/limited-body";

// The install's logo, set from the Organization tab in Settings.
// Administrators only. The image is the request body itself.

const privateNoStore = { "cache-control": "private, no-store" };

const TOO_LARGE_MESSAGE = "The logo must be 512 KB or smaller.";

async function authorize(request: Request) {
  const sessionResult = await requireAdminSession(request);

  if (sessionResult instanceof Response) {
    return sessionResult;
  }

  // The hosted service runs under its own name and mark.
  if (isHostedMode()) {
    return NextResponse.json(
      { error: "This site does not use its own logo." },
      { headers: privateNoStore, status: 409 },
    );
  }

  const rateLimitResponse = await applyRateLimit({
    category: "brand_logo_update",
    key: buildRateLimitKey(["brand-logo", sessionResult.user.id]),
    limit: 30,
    request,
    userId: sessionResult.user.id,
    windowMs: 10 * 60 * 1000,
  });

  return rateLimitResponse ?? sessionResult;
}

export async function PUT(request: Request) {
  const session = await authorize(request);

  if (session instanceof Response) {
    return session;
  }

  const declaredLength = Number(request.headers.get("content-length") ?? "0");

  if (Number.isFinite(declaredLength) && declaredLength > MAX_LOGO_BYTES) {
    return NextResponse.json(
      { error: TOO_LARGE_MESSAGE },
      { headers: privateNoStore, status: 413 },
    );
  }

  try {
    const body = await readLimitedBody(request, MAX_LOGO_BYTES);

    if (!body) {
      return NextResponse.json(
        { error: TOO_LARGE_MESSAGE },
        { headers: privateNoStore, status: 413 },
      );
    }

    const version = await saveBrandLogo(
      body,
      undefined,
      undefined,
      session.organizationId,
    );

    try {
      await recordSystemAuditEvent({
        actorEmail: session.user.email,
        actorUserId: session.user.id,
        event: "logo_changed",
        ipAddress: getClientIpAddress(request.headers),
        metadata: { action: "replaced", version },
        organizationId: session.organizationId,
        userAgent: getRequestUserAgent(request.headers),
      });
    } catch (auditError) {
      logSecurityEvent("error", {
        category: "admin_audit_failure",
        message: 'Could not record "logo_changed" in the audit trail.',
        metadata: {
          error: auditError instanceof Error ? auditError.message : "unknown",
        },
        userId: session.user.id,
      });
    }

    return NextResponse.json(
      { logoUrl: buildBrandLogoPath(version, session.organizationId) },
      { headers: privateNoStore },
    );
  } catch (error) {
    if (error instanceof BrandLogoError) {
      return NextResponse.json(
        { error: error.message },
        { headers: privateNoStore, status: error.statusCode },
      );
    }

    logRouteError(error, {
      category: "brand_logo_failure",
      ipAddress: getClientIpAddress(request.headers),
      message: "Unexpected failure while saving the logo.",
      path: getRequestPathname(request),
      userId: session.user.id,
    });

    return NextResponse.json(
      { error: "The logo could not be saved." },
      { headers: privateNoStore, status: 500 },
    );
  }
}

export async function DELETE(request: Request) {
  const session = await authorize(request);

  if (session instanceof Response) {
    return session;
  }

  try {
    await removeBrandLogo(undefined, undefined, session.organizationId);
    try {
      await recordSystemAuditEvent({
        actorEmail: session.user.email,
        actorUserId: session.user.id,
        event: "logo_changed",
        ipAddress: getClientIpAddress(request.headers),
        metadata: { action: "removed" },
        organizationId: session.organizationId,
        userAgent: getRequestUserAgent(request.headers),
      });
    } catch (auditError) {
      logSecurityEvent("error", {
        category: "admin_audit_failure",
        message: 'Could not record "logo_changed" in the audit trail.',
        metadata: {
          error: auditError instanceof Error ? auditError.message : "unknown",
        },
        userId: session.user.id,
      });
    }

    return NextResponse.json({ logoUrl: null }, { headers: privateNoStore });
  } catch (error) {
    logRouteError(error, {
      category: "brand_logo_failure",
      ipAddress: getClientIpAddress(request.headers),
      message: "Unexpected failure while removing the logo.",
      path: getRequestPathname(request),
      userId: session.user.id,
    });

    return NextResponse.json(
      { error: "The logo could not be removed." },
      { headers: privateNoStore, status: 500 },
    );
  }
}
