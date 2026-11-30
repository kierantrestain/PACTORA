import type { Metadata } from "next";
import { connection } from "next/server";

import { PublicDocumentShell } from "@/components/layout/public-document-shell";
import { RenewDownloadButton } from "@/components/downloads/renew-download-button";
import { buildBranding, type Branding } from "@/lib/branding";
import { getDb, queryOne } from "@/lib/db/connection";
import { hashOpaqueToken } from "@/lib/services/opaque-tokens";
import {
  getOrganizationBranding,
  getPublicAuthBranding,
  resolveSettings,
} from "@/lib/settings";

type ExpiredDownloadPageProps = {
  params: Promise<{ token: string }>;
};

async function loadDownloadBranding(token: string): Promise<Branding> {
  const trimmed = token.trim();

  if (trimmed.length > 0 && trimmed.length <= 256) {
    try {
      const tokenHash = hashOpaqueToken(trimmed);
      const row = await queryOne<{ organization_id: string }>(
        getDb(),
        `
          SELECT e.organization_id
          FROM public.recipient_download_tokens t
          JOIN public.envelopes e ON e.id = t.envelope_id
          WHERE t.token_hash = $1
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
}: ExpiredDownloadPageProps): Promise<Metadata> {
  await connection();

  const { token } = await params;
  const branding = await loadDownloadBranding(token);

  return {
    robots: { follow: false, index: false },
    title: branding.hosted
      ? "Download link expired"
      : `Download link expired · ${branding.productName}`,
  };
}

export default async function ExpiredDownloadPage({
  params,
}: ExpiredDownloadPageProps) {
  await connection();

  const { token } = await params;
  const branding = await loadDownloadBranding(token);

  return (
    <PublicDocumentShell
      branding={branding}
      description="Download links work for a limited time. You can have new ones sent to the email address this document was sent to."
      title="This download link has expired"
    >
      <div className="mx-auto w-full max-w-[52rem]">
        <RenewDownloadButton token={token} />
      </div>
    </PublicDocumentShell>
  );
}
