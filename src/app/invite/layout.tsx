import type { Metadata } from "next";
import type { ReactNode } from "react";
import { connection } from "next/server";

import { BrandingProvider } from "@/components/layout/branding-provider";
import { buildBranding, type Branding } from "@/lib/branding";
import { ServiceConfigurationError } from "@/lib/services/service-config";
import { getPublicAuthBranding, resolveSettings } from "@/lib/settings";

async function loadPublicBranding(): Promise<Branding> {
  try {
    return await getPublicAuthBranding();
  } catch (error) {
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

export default async function InviteLayout({
  children,
}: Readonly<{ children: ReactNode }>) {
  await connection();

  return (
    <BrandingProvider branding={await loadPublicBranding()}>
      {children}
    </BrandingProvider>
  );
}
