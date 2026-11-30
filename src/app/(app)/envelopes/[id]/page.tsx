import {
  EnvelopeDetailShell,
  type EnvelopeDeletionNotice,
} from "@/components/envelopes/envelope-detail-shell";
import { getTenantSession } from "@/lib/auth/tenant";
import { getDb } from "@/lib/db/connection";
import {
  formatEnvelopeOwner,
  resolveEnvelopeViewerAccess,
} from "@/lib/envelope-access";
import { getScheduledEnvelopeDeletion } from "@/lib/envelope-deletion";
import { getEnvelopeDetailDataForUser } from "@/lib/envelopes";

const deletionDateFormatter = new Intl.DateTimeFormat("en-US", {
  day: "numeric",
  month: "long",
  timeZone: "UTC",
  year: "numeric",
});

type EnvelopeDetailPageProps = {
  params: Promise<{
    id: string;
  }>;
};

export default async function EnvelopeDetailPage({
  params,
}: EnvelopeDetailPageProps) {
  const { id } = await params;

  let detailRecord: Awaited<ReturnType<typeof getEnvelopeDetailDataForUser>> =
    null;
  let initialState: "error" | "not-found" | undefined;
  let canDeleteFinished = false;
  let ownerLabel: string | undefined;
  let ownerListView: "all" | "team" = "all";
  let scheduledDeletion: EnvelopeDeletionNotice | undefined;

  try {
    const tenant = await getTenantSession();
    const database = getDb();
    // Its sender's, or, once sent, a teammate's or any organisation administrator's.
    const access = tenant
      ? await resolveEnvelopeViewerAccess(
          tenant.user.id,
          id,
          database,
          tenant.organizationId,
        )
      : null;

    detailRecord =
      access && tenant
        ? await getEnvelopeDetailDataForUser(
            access.ownerUserId,
            id,
            database,
            tenant.organizationId,
          )
        : null;
    initialState = detailRecord ? undefined : "not-found";
    ownerLabel =
      access && !access.viewerIsOwner ? formatEnvelopeOwner(access) : undefined;
    // Only an organisation administrator may delete a finished envelope.
    canDeleteFinished =
      detailRecord !== null && tenant !== null && tenant.isOrgAdmin;
    // Back to everyone's envelopes for an administrator, to the team's
    // for a teammate.
    ownerListView = canDeleteFinished ? "all" : "team";

    const scheduled =
      detailRecord && tenant
        ? await getScheduledEnvelopeDeletion(
            id,
            database,
            tenant.organizationId,
          )
        : null;

    scheduledDeletion = scheduled
      ? {
          deleteOnLabel: deletionDateFormatter.format(
            new Date(scheduled.deleteAfter * 1000),
          ),
          // Why is for administrators; the sender is told who asked.
          reason: canDeleteFinished ? scheduled.reason : null,
          requestedByEmail: scheduled.requestedByEmail,
        }
      : undefined;
  } catch {
    initialState = "error";
  }

  return (
    <EnvelopeDetailShell
      canDeleteFinished={canDeleteFinished}
      envelopeId={id}
      initialState={initialState}
      key={id}
      ownerLabel={ownerLabel}
      ownerListView={ownerListView}
      record={detailRecord ?? undefined}
      scheduledDeletion={scheduledDeletion}
    />
  );
}
