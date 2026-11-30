import { notFound, redirect } from "next/navigation";

import { PrepareLiveShell } from "@/components/envelopes/prepare-live-shell";
import { getTenantSession } from "@/lib/auth/tenant";
import { getDb } from "@/lib/db/connection";
import { getPrepareEnvelopeDataForUser } from "@/lib/envelopes";

type PrepareEnvelopePageProps = {
  params: Promise<{
    id: string;
  }>;
};

export default async function PrepareEnvelopePage({
  params,
}: PrepareEnvelopePageProps) {
  const { id } = await params;
  let record: Awaited<ReturnType<typeof getPrepareEnvelopeDataForUser>> = null;
  let initialState: "error" | undefined;
  const tenant = await getTenantSession();

  try {
    record = tenant
      ? await getPrepareEnvelopeDataForUser(tenant.user.id, id, {
          database: getDb(),
          organizationId: tenant.organizationId,
        })
      : null;
  } catch {
    initialState = "error";
  }

  if (!initialState) {
    if (!record) {
      notFound();
    }

    if (record.status !== "draft") {
      redirect(`/envelopes/${id}`);
    }

    if (record.signers.length === 0) {
      redirect(`/envelopes/${id}/signers`);
    }
  }

  return (
    <PrepareLiveShell
      envelopeId={id}
      initialState={initialState}
      key={id}
      record={record ?? undefined}
    />
  );
}
