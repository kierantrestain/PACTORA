import { UploadShell } from "@/components/envelopes/upload-shell";
import { getTenantSession } from "@/lib/auth/tenant";
import { supportsDirectUploads } from "@/lib/services/storage";
import { buildPendingUploadPrefix } from "@/lib/services/storage-keys";

export default async function NewEnvelopePage() {
  // On Vercel Blob the browser sends the PDF straight to storage, into this
  // user's pending folder. With local storage it goes through the app.
  const tenant = supportsDirectUploads() ? await getTenantSession() : null;

  return (
    <UploadShell
      directUploadPrefix={
        tenant
          ? buildPendingUploadPrefix(tenant.user.id, tenant.organizationId)
          : null
      }
    />
  );
}
