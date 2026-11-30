import { redirect } from "next/navigation";

import { TwoStepSetupRequired } from "@/components/auth/two-step-setup-required";
import { getAuthSession } from "@/lib/auth/server";
import { getTenantSession } from "@/lib/auth/tenant";
import { getOrganizationSettings, getSettings } from "@/lib/settings";
import { needsTwoFactorSetup } from "@/lib/sign-in-security";

// Where the app sends someone who must set up two-step sign-in before
// anything else, because the organisation requires it.
export default async function TwoStepSetupPage() {
  const tenant = await getTenantSession();

  if (tenant) {
    const settings = await getOrganizationSettings(tenant.organizationId);

    if (!(await needsTwoFactorSetup(settings, tenant.user))) {
      redirect("/dashboard");
    }

    return <TwoStepSetupRequired email={tenant.user.email} />;
  }

  const session = await getAuthSession();

  if (!session) {
    redirect("/login");
  }

  if (!(await needsTwoFactorSetup(await getSettings(), session.user))) {
    redirect("/dashboard");
  }

  return <TwoStepSetupRequired email={session.user.email} />;
}
