import { toNextJsHandler } from "better-auth/next-js";

import { getAuth } from "@/lib/auth/server";
import { runWithSignupOrganizationName } from "@/lib/auth/setup-context";

type AuthHandlers = ReturnType<typeof toNextJsHandler>;

let cachedHandlers: AuthHandlers | null = null;

// Built on the first request rather than at import time, so that `next build`
// does not need a database or auth secret to collect page data.
function getHandlers(): AuthHandlers {
  cachedHandlers ??= toNextJsHandler(getAuth());

  return cachedHandlers;
}

function isEmailSignUpPath(request: Request): boolean {
  try {
    const pathname = new URL(request.url).pathname.replace(/\/+$/, "");
    return pathname === "/api/auth/sign-up/email";
  } catch {
    return false;
  }
}

async function readSignupOrganizationName(
  request: Request,
): Promise<string | null> {
  try {
    const cloned = request.clone();
    const body = (await cloned.json().catch(() => null)) as {
      organizationName?: unknown;
    } | null;

    if (typeof body?.organizationName !== "string") {
      return null;
    }

    const trimmed = body.organizationName.trim().slice(0, 120);
    return trimmed.length > 0 ? trimmed : null;
  } catch {
    return null;
  }
}

export function DELETE(request: Request) {
  return getHandlers().DELETE(request);
}

export function GET(request: Request) {
  return getHandlers().GET(request);
}

export function PATCH(request: Request) {
  return getHandlers().PATCH(request);
}

export async function POST(request: Request) {
  const authHandler = getHandlers();

  if (isEmailSignUpPath(request)) {
    const orgName = await readSignupOrganizationName(request);

    return runWithSignupOrganizationName(orgName, () =>
      authHandler.POST(request),
    );
  }

  return authHandler.POST(request);
}

export function PUT(request: Request) {
  return getHandlers().PUT(request);
}
