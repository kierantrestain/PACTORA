import type { Metadata } from "next";
import type { ReactNode } from "react";
import { redirect } from "next/navigation";

import { BrandingProvider } from "@/components/layout/branding-provider";
import { getAuthSession } from "@/lib/auth/server";
import { getTenantSession } from "@/lib/auth/tenant";
import { getInstallMetadata } from "@/lib/install";
import {
  getOrganizationBranding,
  getOrganizationSettings,
} from "@/lib/settings";
import { needsTwoFactorSetup } from "@/lib/sign-in-security";

export async function generateMetadata(): Promise<Metadata> {
  const tenant = await getTenantSession().catch(() => null);

  if (!tenant) {
    return getInstallMetadata();
  }

  try {
    const branding = await getOrganizationBranding(tenant.organizationId);

    if (branding.hosted) {
      return {};
    }

    return {
      description: `Send and sign documents with ${branding.productName}.`,
      title: {
        default: branding.productName,
        template: `%s · ${branding.productName}`,
      },
    };
  } catch {
    return getInstallMetadata();
  }
}

export default async function CanvasLayout({
  children,
}: Readonly<{
  children: ReactNode;
}>) {
  const tenant = await getTenantSession();

  if (!tenant) {
    const session = await getAuthSession();

    if (!session) {
      redirect("/login");
    }

    redirect("/login?error=no_organization");
  }

  const [settings, branding] = await Promise.all([
    getOrganizationSettings(tenant.organizationId),
    getOrganizationBranding(tenant.organizationId),
  ]);

  if (await needsTwoFactorSetup(settings, tenant.user)) {
    redirect("/two-step-setup");
  }

  return <BrandingProvider branding={branding}>{children}</BrandingProvider>;
}
