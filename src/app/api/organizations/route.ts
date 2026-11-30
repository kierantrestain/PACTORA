import { NextResponse } from "next/server";

import { requireTenantSession } from "@/lib/auth/tenant";
import {
  createOrganizationForUser,
  normalizeOrganizationName,
  OrganizationError,
} from "@/lib/organizations";
import { logRouteError } from "@/lib/security/logging";
import {
  applyRateLimit,
  buildRateLimitKey,
} from "@/lib/security/route-controls";
import { getClientIpAddress, getRequestPathname } from "@/lib/security/request";

const NO_STORE_HEADERS = { "cache-control": "private, no-store" };

export async function GET(request: Request) {
  const sessionResult = await requireTenantSession(request);

  if (sessionResult instanceof Response) {
    return sessionResult;
  }

  return NextResponse.json(
    {
      activeOrganizationId: sessionResult.organizationId,
      organizations: sessionResult.organizations,
    },
    { headers: NO_STORE_HEADERS },
  );
}

export async function POST(request: Request) {
  const sessionResult = await requireTenantSession(request);

  if (sessionResult instanceof Response) {
    return sessionResult;
  }

  const rateLimitResponse = await applyRateLimit({
    category: "organization_create",
    key: buildRateLimitKey(["organization-create", sessionResult.user.id]),
    limit: 20,
    request,
    userId: sessionResult.user.id,
    windowMs: 60 * 60 * 1000,
  });

  if (rateLimitResponse) {
    return rateLimitResponse;
  }

  const body = (await request.json().catch(() => null)) as {
    name?: unknown;
  } | null;

  if (!body || typeof body.name !== "string") {
    return NextResponse.json(
      { code: "invalid_organization_name", error: "Organisation name is required." },
      { headers: NO_STORE_HEADERS, status: 400 },
    );
  }

  try {
    const name = normalizeOrganizationName(body.name);
    const organization = await createOrganizationForUser({
      name,
      ownerUserId: sessionResult.user.id,
      sessionToken: sessionResult.session.token,
    });

    return NextResponse.json(
      { organization },
      { headers: NO_STORE_HEADERS, status: 201 },
    );
  } catch (error) {
    if (error instanceof OrganizationError) {
      return NextResponse.json(
        { code: error.code, error: error.message },
        { headers: NO_STORE_HEADERS, status: error.statusCode },
      );
    }

    logRouteError(error, {
      category: "organization_create_failure",
      ipAddress: getClientIpAddress(request.headers),
      message: "Unexpected failure while creating an organisation.",
      path: getRequestPathname(request),
      userId: sessionResult.user.id,
    });

    return NextResponse.json(
      { error: "Could not create organisation." },
      { headers: NO_STORE_HEADERS, status: 500 },
    );
  }
}
