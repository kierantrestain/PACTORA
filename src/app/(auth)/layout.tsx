import type { Metadata } from "next";
import type { ReactNode } from "react";
import { connection } from "next/server";

import { AuthShell } from "@/components/layout/auth-shell";
import { BrandingProvider } from "@/components/layout/branding-provider";
import { buildBranding, type Branding } from "@/lib/branding";
import { ServiceConfigurationError } from "@/lib/services/service-config";
import { getPublicAuthBranding, resolveSettings } from "@/lib/settings";

async function loadBranding(): Promise<Branding> {
  try {
    return await getPublicAuthBranding();
  } catch (error) {
    // No database connected: the sign-up page says so, under the
    // product's own name.
    if (error instanceof ServiceConfigurationError) {
      return buildBranding(resolveSettings(null));
    }

    throw error;
  }
}

export async function generateMetadata(): Promise<Metadata> {
  await connection();

  let branding: Branding;

  try {
    branding = await getPublicAuthBranding();
  } catch {
    return {};
  }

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
}

export default async function UnauthenticatedLayout({
  children,
}: Readonly<{
  children: ReactNode;
}>) {
  await connection();

  // A fresh install's front doors (/ and /login) lead to /signup, which
  // lives under this layout, so the redirect is made by those pages rather
  // than here.
  return (
    <BrandingProvider branding={await loadBranding()}>
      <AuthShell>{children}</AuthShell>
    </BrandingProvider>
  );
}
