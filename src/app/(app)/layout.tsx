import type { Metadata } from "next";
import type { ReactNode } from "react";
import { redirect } from "next/navigation";

import { AppShell } from "@/components/layout/app-shell";
import { BrandingProvider } from "@/components/layout/branding-provider";
import { getAuthSession } from "@/lib/auth/server";
import { getTenantSession } from "@/lib/auth/tenant";
import { hasConnectedMailbox } from "@/lib/email/accounts";
import { emailNeedsAttention } from "@/lib/email-status";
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

export default async function AuthenticatedAppLayout({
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

  const [settings, branding, mailboxConnected] = await Promise.all([
    getOrganizationSettings(tenant.organizationId),
    getOrganizationBranding(tenant.organizationId),
    hasConnectedMailbox(tenant.organizationId),
  ]);

  // The organisation requires two-step sign-in and this person has not set it
  // up: nothing else until they have.
  if (await needsTwoFactorSetup(settings, tenant.user)) {
    redirect("/two-step-setup");
  }

  return (
    <BrandingProvider branding={branding}>
      <AppShell
        activeOrganization={{
          id: tenant.activeOrganization.id,
          name: tenant.activeOrganization.name,
          role: tenant.activeOrganization.role,
          slug: tenant.activeOrganization.slug,
        }}
        organizations={tenant.organizations.map((org) => ({
          id: org.id,
          name: org.name,
          role: org.role,
          slug: org.slug,
        }))}
        // Only an organisation admin/owner can do anything about email, so only
        // they are told when it still needs setting up.
        showEmailSetupNotice={
          tenant.isOrgAdmin &&
          !mailboxConnected &&
          emailNeedsAttention(settings)
        }
        user={{
          email: tenant.user.email,
          name: tenant.user.name,
        }}
      >
        {children}
      </AppShell>
    </BrandingProvider>
  );
}
