import { NextResponse } from "next/server";
import { z } from "zod";

import { requireAdminSession } from "@/lib/auth/admin";
import {
  addEmailDomain,
  getEmailStatus,
  recheckEmailDomain,
} from "@/lib/email-status";
import { sendTestEmail } from "@/lib/email-test";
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
import { createEmailService } from "@/lib/services/email";
import {
  buildEmailAddresses,
  isResendTestSender,
} from "@/lib/services/email-addresses";
import { recordSystemAuditEvent } from "@/lib/services/system-audit";
import {
  getOrganizationSettings,
  markOrganizationEmailReady,
} from "@/lib/settings";

// Email setup for the Organization tab in Settings: whether email works,
// and the steps an administrator can take from the app when it does not.

const actionSchema = z.object({
  action: z.enum(["add_domain", "recheck", "send_test"]),
});

function failure(request: Request, error: unknown, userId: string) {
  logRouteError(error, {
    category: "email_setup_failure",
    ipAddress: getClientIpAddress(request.headers),
    message: "Unexpected failure while checking email setup.",
    path: getRequestPathname(request),
    userId,
  });

  return NextResponse.json(
    { error: "Email setup could not be checked. Please try again." },
    { status: 500 },
  );
}

export async function GET(request: Request) {
  const sessionResult = await requireAdminSession(request);

  if (sessionResult instanceof Response) {
    return sessionResult;
  }

  try {
    const settings = await getOrganizationSettings(sessionResult.organizationId);
    return NextResponse.json({
      status: await getEmailStatus({
        organizationId: sessionResult.organizationId,
        recordReady: (ready) =>
          markOrganizationEmailReady(
            sessionResult.organizationId,
            ready,
            settings,
          ),
        settings,
      }),
    });
  } catch (error) {
    return failure(request, error, sessionResult.user.id);
  }
}

export async function POST(request: Request) {
  const sessionResult = await requireAdminSession(request);

  if (sessionResult instanceof Response) {
    return sessionResult;
  }

  const session = sessionResult;
  const rateLimitResponse = await applyRateLimit({
    category: "email_setup_action",
    key: buildRateLimitKey(["email-setup", session.user.id]),
    limit: 20,
    request,
    userId: session.user.id,
    windowMs: 10 * 60 * 1000,
  });

  if (rateLimitResponse) {
    return rateLimitResponse;
  }

  const parsed = actionSchema.safeParse(await request.json().catch(() => null));

  if (!parsed.success) {
    return NextResponse.json({ error: "Unknown action." }, { status: 400 });
  }

  try {
    const orgSettings = await getOrganizationSettings(session.organizationId);
    const statusOptions = {
      organizationId: session.organizationId,
      recordReady: (ready: boolean) =>
        markOrganizationEmailReady(session.organizationId, ready, orgSettings),
      settings: orgSettings,
    };

    if (parsed.data.action === "send_test") {
      const baseEmailService = createEmailService({
        resolveAddresses: async () => buildEmailAddresses(orgSettings),
      });
      const scopedEmailService = {
        send: (
          message: Parameters<typeof baseEmailService.send>[0],
          options?: Parameters<typeof baseEmailService.send>[1],
        ) =>
          baseEmailService.send(
            {
              ...message,
              organizationId: session.organizationId,
              senderUserId: session.user.id,
            },
            options,
          ),
        sendBatch: baseEmailService.sendBatch,
      };
      const result = await sendTestEmail({
        emailService: scopedEmailService,
        name: session.user.name,
        to: session.user.email,
      });

      if (result.sent) {
        const { senderAddress } = buildEmailAddresses(orgSettings);
        if (!isResendTestSender(senderAddress)) {
          await markOrganizationEmailReady(
            session.organizationId,
            true,
            orgSettings,
          );
        }
      }

      const refreshedSettings = await getOrganizationSettings(
        session.organizationId,
      );

      return NextResponse.json(
        {
          status: await getEmailStatus({
            organizationId: session.organizationId,
            recordReady: (ready) =>
              markOrganizationEmailReady(
                session.organizationId,
                ready,
                refreshedSettings,
              ),
            settings: refreshedSettings,
          }),
          test: result,
        },
        { status: result.sent ? 200 : 502 },
      );
    }

    const status =
      parsed.data.action === "add_domain"
        ? await addEmailDomain({
            ...statusOptions,
            // Only a domain Resend actually created is a change to record.
            onDomainCreated: async (domain) => {
              try {
                await recordSystemAuditEvent({
                  actorEmail: session.user.email,
                  actorUserId: session.user.id,
                  event: "email_domain_changed",
                  ipAddress: getClientIpAddress(request.headers),
                  metadata: { action: "added", domain },
                  organizationId: session.organizationId,
                  userAgent: getRequestUserAgent(request.headers),
                });
              } catch (auditError) {
                logSecurityEvent("error", {
                  category: "admin_audit_failure",
                  message:
                    'Could not record "email_domain_changed" in the audit trail.',
                  metadata: {
                    error:
                      auditError instanceof Error
                        ? auditError.message
                        : "unknown",
                  },
                  userId: session.user.id,
                });
              }
            },
          })
        : await recheckEmailDomain(statusOptions);

    return NextResponse.json({ status });
  } catch (error) {
    return failure(request, error, session.user.id);
  }
}
