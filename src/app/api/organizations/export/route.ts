import { NextResponse } from "next/server";

import { requireOrgAdminSession } from "@/lib/auth/tenant";
import { exportOrganizationBundle } from "@/lib/organizations";
import { logRouteError } from "@/lib/security/logging";
import {
  applyRateLimit,
  buildRateLimitKey,
} from "@/lib/security/route-controls";
import { getClientIpAddress, getRequestPathname } from "@/lib/security/request";

export async function GET(request: Request) {
  const sessionResult = await requireOrgAdminSession(request);

  if (sessionResult instanceof Response) {
    return sessionResult;
  }

  const rateLimitResponse = await applyRateLimit({
    category: "organization_export",
    key: buildRateLimitKey([
      "organization-export",
      sessionResult.organizationId,
      sessionResult.user.id,
    ]),
    limit: 10,
    request,
    userId: sessionResult.user.id,
    windowMs: 60 * 60 * 1000,
  });

  if (rateLimitResponse) {
    return rateLimitResponse;
  }

  try {
    const bundle = await exportOrganizationBundle(sessionResult.organizationId);

    return new NextResponse(JSON.stringify(bundle, null, 2), {
      headers: {
        "cache-control": "no-store",
        "content-disposition":
          'attachment; filename="pactora-organization-export.json"',
        "content-type": "application/json; charset=utf-8",
      },
      status: 200,
    });
  } catch (error) {
    logRouteError(error, {
      category: "organization_export_failure",
      ipAddress: getClientIpAddress(request.headers),
      message: "Unexpected failure while exporting organisation bundle.",
      path: getRequestPathname(request),
      userId: sessionResult.user.id,
    });

    return NextResponse.json(
      { error: "Could not export organisation data." },
      { headers: { "cache-control": "no-store" }, status: 500 },
    );
  }
}
