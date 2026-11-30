import type { Metadata } from "next";
import type { ReactNode } from "react";
import { connection } from "next/server";

import { BrandingProvider } from "@/components/layout/branding-provider";
import { buildBranding, type Branding } from "@/lib/branding";
import { getDb, queryOne } from "@/lib/db/connection";
import { hashOpaqueToken } from "@/lib/services/opaque-tokens";
import {
  getOrganizationBranding,
  getPublicAuthBranding,
  resolveSettings,
} from "@/lib/settings";

type EmbeddedSigningLayoutProps = {
  children: ReactNode;
  params: Promise<{ token: string }>;
};

async function loadEmbeddedSigningBranding(token: string): Promise<Branding> {
  const trimmed = token.trim();

  if (trimmed.length > 0 && trimmed.length <= 256) {
    try {
      const tokenHash = hashOpaqueToken(trimmed);
      const row = await queryOne<{ organization_id: string }>(
        getDb(),
        `
          SELECT e.organization_id
          FROM public.signers s
          JOIN public.envelopes e ON e.id = s.envelope_id
          WHERE s.signing_token_hash = $1
             OR s.spent_signing_token_hash = $1
          LIMIT 1
        `,
        [tokenHash],
      );

      if (row?.organization_id) {
        return await getOrganizationBranding(row.organization_id);
      }
    } catch {
      // Fall back to neutral public branding so invalid tokens never leak
      // another organisation's identity.
    }
  }

  try {
    return await getPublicAuthBranding();
  } catch {
    return buildBranding(resolveSettings(null));
  }
}

export async function generateMetadata({
  params,
}: {
  params: Promise<{ token: string }>;
}): Promise<Metadata> {
  await connection();

  const { token } = await params;
  const branding = await loadEmbeddedSigningBranding(token);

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

// Embedded signing pages carry the branding of the organisation that sent the
// document, resolved strictly from the signing token. Invalid or unknown tokens
// fall back to neutral platform branding.
export default async function EmbeddedSigningLayout({
  children,
  params,
}: Readonly<EmbeddedSigningLayoutProps>) {
  await connection();

  const { token } = await params;
  const branding = await loadEmbeddedSigningBranding(token);

  return <BrandingProvider branding={branding}>{children}</BrandingProvider>;
}
