import { notFound, redirect } from "next/navigation";

import { SignersShell } from "@/components/envelopes/signers-shell";
import { getTenantSession } from "@/lib/auth/tenant";
import { getDb } from "@/lib/db/connection";
import { getDraftSignerStepDataForUser } from "@/lib/envelopes";

type SignersPageProps = {
  params: Promise<{
    id: string;
  }>;
};

export default async function SignersPage({ params }: SignersPageProps) {
  const { id } = await params;
  let record: Awaited<ReturnType<typeof getDraftSignerStepDataForUser>> = null;
  let initialState: "error" | undefined;

  try {
    const tenant = await getTenantSession();
    record = tenant
      ? await getDraftSignerStepDataForUser(
          tenant.user.id,
          id,
          getDb(),
          tenant.organizationId,
        )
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
  }

  return (
    <SignersShell
      envelopeId={id}
      initialState={initialState}
      key={id}
      record={record ?? undefined}
    />
  );
}
