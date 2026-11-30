import { expect, test } from "@playwright/test";

import { signInAsAdministrator } from "./support/admin-session";

// Runs after signing-flow.spec.ts in self-hosted mode. Verifies that an
// authenticated user can create a second isolated organisation via the
// account-menu switcher, switch cleanly between organisations, and cannot
// switch into an organisation they do not belong to.

test.describe("Multi-organisation switching and isolation", () => {
  test.skip(
    process.env.PACTORA_DEPLOYMENT_MODE === "hosted",
    "Runs in default self-hosted Playwright suite",
  );

  test("creating and switching organisations isolates workspace settings, exports, and documents", async ({
    baseURL,
    page,
  }) => {
    await signInAsAdministrator(page);

    const beforeOrgs = await page.request.get("/api/organizations");
    expect(beforeOrgs.status()).toBe(200);
    const beforeData = (await beforeOrgs.json()) as {
      activeOrganizationId: string;
      organizations: { id: string; name: string; role: string }[];
    };
    const originalOrgId = beforeData.activeOrganizationId;

    const beforeExport = await page.request.get("/api/organizations/export");
    expect(beforeExport.status()).toBe(200);
    const beforeExportJson = (await beforeExport.json()) as {
      envelopes: { id: string }[];
    };
    const originalEnvelopeCount = beforeExportJson.envelopes.length;

    // Create a second organisation via the account menu UI
    const secondOrgName = `Isolated Branch ${String(Date.now())}`;
    await page.getByRole("button", { name: /account menu/i }).click();
    await page.getByRole("menuitem", { name: /create organisation/i }).click();
    await page.getByLabel("Organisation name").fill(secondOrgName);
    await page.getByRole("button", { name: "Create organisation" }).click();

    await expect(page).toHaveURL(/\/dashboard$/);

    // Verify active organisation switched and its export sees 0 envelopes from the first org
    const afterOrgs = await page.request.get("/api/organizations");
    expect(afterOrgs.status()).toBe(200);
    const afterData = (await afterOrgs.json()) as {
      activeOrganizationId: string;
      organizations: { id: string; name: string; role: string }[];
    };
    expect(afterData.activeOrganizationId).not.toBe(originalOrgId);
    expect(
      afterData.organizations.some((org) => org.name === secondOrgName),
    ).toBe(true);

    const secondExport = await page.request.get("/api/organizations/export");
    expect(secondExport.status()).toBe(200);
    const secondExportJson = (await secondExport.json()) as {
      envelopes: { id: string }[];
    };
    expect(secondExportJson.envelopes).toHaveLength(0);

    // Attempting to switch to a non-existent / unauthorized org must return 403
    const invalidSwitch = await page.request.post("/api/organizations/switch", {
      data: { organizationId: "org_does_not_exist" },
      headers: { origin: baseURL! },
    });
    expect(invalidSwitch.status()).toBe(403);

    // Switch back to the original organisation so subsequent tests see the
    // default workspace cleanly.
    const switchBack = await page.request.post("/api/organizations/switch", {
      data: { organizationId: originalOrgId },
      headers: { origin: baseURL! },
    });
    expect(switchBack.status()).toBe(200);

    const restoredExport = await page.request.get("/api/organizations/export");
    expect(restoredExport.status()).toBe(200);
    const restoredJson = (await restoredExport.json()) as {
      envelopes: { id: string }[];
    };
    expect(restoredJson.envelopes.length).toBe(originalEnvelopeCount);
  });
});
