import { TemplatesShell } from "@/components/templates/templates-shell";
import { getTenantSession } from "@/lib/auth/tenant";
import { getDb } from "@/lib/db/connection";
import { listTemplatesForUser } from "@/lib/templates";

export default async function TemplatesPage() {
  let templates: Awaited<ReturnType<typeof listTemplatesForUser>> = [];
  let initialState: "error" | undefined;

  try {
    const tenant = await getTenantSession();

    templates = tenant
      ? await listTemplatesForUser(
          tenant.user.id,
          getDb(),
          tenant.organizationId,
        )
      : [];
  } catch {
    initialState = "error";
  }

  return <TemplatesShell initialState={initialState} templates={templates} />;
}
