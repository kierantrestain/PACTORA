import { NextResponse } from "next/server";

import { requireTenantSession } from "@/lib/auth/tenant";
import {
  OrganizationError,
  switchSessionOrganization,
} from "@/lib/organizations";
import { logRouteError } from "@/lib/security/logging";
import {
  applyRateLimit,
  buildRateLimitKey,
} from "@/lib/security/route-controls";
import { getClientIpAddress, getRequestPathname } from "@/lib/security/request";

const NO_STORE_HEADERS = { "cache-control": "private, no-store" };

export async function POST(request: Request) {
  const sessionResult = await requireTenantSession(request);

  if (sessionResult instanceof Response) {
    return sessionResult;
  }

  const rateLimitResponse = await applyRateLimit({
    category: "organization_switch",
    key: buildRateLimitKey(["organization-switch", sessionResult.user.id]),
    limit: 60,
    request,
    userId: sessionResult.user.id,
    windowMs: 10 * 60 * 1000,
  });

  if (rateLimitResponse) {
    return rateLimitResponse;
  }

  const body = (await request.json().catch(() => null)) as {
    organizationId?: unknown;
  } | null;

  if (!body || typeof body.organizationId !== "string") {
    return NextResponse.json(
      { code: "invalid_organization_id", error: "Invalid organisation identifier." },
      { headers: NO_STORE_HEADERS, status: 400 },
    );
  }

  try {
    const organization = await switchSessionOrganization({
      organizationId: body.organizationId,
      sessionToken: sessionResult.session.token,
      userId: sessionResult.user.id,
    });

    return NextResponse.json(
      { organization },
      { headers: NO_STORE_HEADERS, status: 200 },
    );
  } catch (error) {
    if (error instanceof OrganizationError) {
      return NextResponse.json(
        { code: error.code, error: error.message },
        { headers: NO_STORE_HEADERS, status: error.statusCode },
      );
    }

    logRouteError(error, {
      category: "organization_switch_failure",
      ipAddress: getClientIpAddress(request.headers),
      message: "Unexpected failure while switching active organisation.",
      path: getRequestPathname(request),
      userId: sessionResult.user.id,
    });

    return NextResponse.json(
      { error: "Could not switch organisation." },
      { headers: NO_STORE_HEADERS, status: 500 },
    );
  }
}
