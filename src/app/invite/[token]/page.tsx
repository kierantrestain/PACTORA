import type { Metadata } from "next";

import { InviteShell } from "@/components/auth/invite-shell";
import { AuthShell } from "@/components/layout/auth-shell";
import { BrandingProvider } from "@/components/layout/branding-provider";
import { getAuthSession } from "@/lib/auth/server";
import { readInvitation } from "@/lib/invitations";
import { getOrganizationBranding } from "@/lib/settings";

export const metadata: Metadata = { title: "Join workspace" };

type InvitePageProps = {
  params: Promise<{ token: string }>;
};

// The link in a workspace invitation. Resolves branding from the invitation's
// organisation when valid so invited members see that organisation's identity
// without leaking any unrelated tenant's branding on invalid links.
export default async function InvitePage({ params }: InvitePageProps) {
  const { token } = await params;
  const [session, invitation] = await Promise.all([
    getAuthSession().catch(() => null),
    readInvitation(token).catch(() => null),
  ]);
  const orgBranding = invitation
    ? await getOrganizationBranding(invitation.organizationId).catch(() => null)
    : null;

  const content = (
    <AuthShell>
      <InviteShell
        signedInAs={
          session
            ? { email: session.user.email, name: session.user.name }
            : null
        }
        token={token}
      />
    </AuthShell>
  );

  if (orgBranding) {
    return (
      <BrandingProvider branding={orgBranding}>{content}</BrandingProvider>
    );
  }

  return content;
}
