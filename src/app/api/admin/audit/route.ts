import { NextResponse } from "next/server";

import { toCsv } from "@/lib/audit-export";
import { requireAdminSession } from "@/lib/auth/admin";
import { logRouteError } from "@/lib/security/logging";
import { getClientIpAddress, getRequestPathname } from "@/lib/security/request";
import { buildContentDisposition } from "@/lib/services/storage";
import {
  listSystemAuditEvents,
  listSystemAuditEventsBetween,
  verifySystemAuditChain,
} from "@/lib/services/system-audit";

const noStore = { "cache-control": "private, no-store" };

function readTimestamp(value: string | null): number | null {
  if (!value) {
    return null;
  }

  const parsed = Date.parse(value);

  return Number.isFinite(parsed) ? Math.floor(parsed / 1000) : null;
}

// The install's own audit trail, for administrators. ?format=csv&from=&to=
// (ISO dates) downloads a range; otherwise a page of the newest events,
// with ?before=<sequence> for the next page.
export async function GET(request: Request) {
  const sessionResult = await requireAdminSession(request);

  if (sessionResult instanceof Response) {
    return sessionResult;
  }

  const url = new URL(request.url);

  try {
    if (url.searchParams.get("format") === "csv") {
      const to =
        readTimestamp(url.searchParams.get("to")) ??
        Math.floor(Date.now() / 1000);
      const from = readTimestamp(url.searchParams.get("from")) ?? 0;
      const events = await listSystemAuditEventsBetween(
        from,
        to,
        undefined,
        sessionResult.organizationId,
      );
      const isoTime = (timestamp: number | null | undefined) =>
        typeof timestamp === "number"
          ? new Date(timestamp * 1000).toISOString()
          : "";
      const chainSummary = sessionResult.isPlatformAdmin
        ? (() => verifySystemAuditChain())()
        : null;
      const resolvedChain = chainSummary ? await chainSummary : null;
      const body = toCsv([
        ["Organisation audit trail"],
        ["From (UTC)", isoTime(from), "To (UTC)", isoTime(to)],
        ["Exported at (UTC)", new Date().toISOString()],
        [
          "Hash chain check",
          resolvedChain
            ? resolvedChain.ok
              ? `intact (${resolvedChain.events} events)`
              : `BROKEN at sequence ${resolvedChain.brokenAtSequence}`
            : `organisation-scoped (${events.length} events)`,
        ],
        [],
        [
          "sequence",
          "time_utc",
          "event",
          "actor_email",
          "actor_user_id",
          "target_user_id",
          "ip_address",
          "user_agent",
          "details",
          "event_id",
        ],
        ...events.map((event) => [
          event.sequence,
          isoTime(event.createdAt),
          event.event,
          event.actorEmail,
          event.actorUserId,
          event.targetUserId,
          event.ipAddress,
          event.userAgent,
          event.metadata,
          event.id,
        ]),
      ]);

      return new Response(body, {
        headers: {
          ...noStore,
          "content-disposition": buildContentDisposition(
            "organization-audit-trail.csv",
          ),
          "content-type": "text/csv; charset=utf-8",
          "x-content-type-options": "nosniff",
        },
      });
    }

    const before = Number(url.searchParams.get("before"));
    const events = await listSystemAuditEvents({
      before: Number.isInteger(before) && before > 0 ? before : null,
      limit: 50,
      organizationId: sessionResult.organizationId,
    });
    const chain = sessionResult.isPlatformAdmin
      ? await verifySystemAuditChain()
      : { events: events.length, ok: true as const };

    return NextResponse.json({ chain, events }, { headers: noStore });
  } catch (error) {
    logRouteError(error, {
      category: "system_audit_read_failure",
      ipAddress: getClientIpAddress(request.headers),
      message: "Unexpected failure while reading the install's audit trail.",
      path: getRequestPathname(request),
      userId: sessionResult.user.id,
    });

    return NextResponse.json(
      { error: "The audit trail could not be read." },
      { headers: noStore, status: 500 },
    );
  }
}
