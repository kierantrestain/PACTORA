import type { ReactNode } from "react";

import { SettingsFrame } from "@/components/settings/settings-frame";
import { getTenantSession } from "@/lib/auth/tenant";
import { getOrganizationSettings } from "@/lib/settings";

export default async function SettingsLayout({
  children,
}: Readonly<{ children: ReactNode }>) {
  const tenant = await getTenantSession();
  const settings = tenant
    ? await getOrganizationSettings(tenant.organizationId)
    : null;

  return (
    <SettingsFrame
      viewer={{
        hosted: settings?.hosted ?? false,
        isAdmin: tenant?.isOrgAdmin ?? false,
        isPlatformAdmin: tenant?.isPlatformAdmin ?? false,
      }}
    >
      {children}
    </SettingsFrame>
  );
}
