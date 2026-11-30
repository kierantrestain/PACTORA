import { notFound } from "next/navigation";

import { DocumentEditor } from "@/components/builder/document-editor";
import { getTenantSession } from "@/lib/auth/tenant";
import { getDb } from "@/lib/db/connection";
import { getBuilderDocument } from "@/lib/document-builder/store";

export default async function BuilderDocumentPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;
  const tenant = await getTenantSession();
  const document = tenant
    ? await getBuilderDocument(
        tenant.user.id,
        id,
        getDb(),
        tenant.organizationId,
      )
    : null;

  if (!document || !tenant) {
    notFound();
  }

  return (
    <DocumentEditor
      currentUser={{ email: tenant.user.email, name: tenant.user.name }}
      document={document}
    />
  );
}
