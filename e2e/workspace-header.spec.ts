import { expect, test } from "@playwright/test";

import { signInAsAdministrator } from "./support/admin-session";

// Runs after signing-flow.spec.ts, which sets up the install and its
// administrator.
//
// Regression (1.1.0): between 768 and 1023 pixels wide the full workspace
// navigation did not fit beside the logo, so the account button wrapped onto
// a row of its own. Tablets now get the scrolling navigation phones use.

for (const { height, name, width } of [
  { height: 1080, name: "tablet portrait", width: 810 },
  { height: 1366, name: "large tablet", width: 1024 },
  { height: 900, name: "desktop", width: 1440 },
]) {
  test(`the header keeps the logo and account button on one row (${name})`, async ({
    page,
  }) => {
    await page.setViewportSize({ height, width });
    await signInAsAdministrator(page);
    await page.goto("/dashboard");

    const header = page.locator("header").first();
    const logo = header.getByRole("link").first();
    const account = header.getByRole("button").last();
    const logoBox = await logo.boundingBox();
    const accountBox = await account.boundingBox();

    expect(logoBox).not.toBeNull();
    expect(accountBox).not.toBeNull();
    expect(
      Math.abs(
        logoBox!.y +
          logoBox!.height / 2 -
          (accountBox!.y + accountBox!.height / 2),
      ),
    ).toBeLessThan(12);

    // Exactly one workspace navigation is shown, and nothing overflows.
    await expect(
      header
        .getByRole("navigation", { name: "Workspace" })
        .filter({ visible: true }),
    ).toHaveCount(1);
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= window.innerWidth,
      ),
    ).toBe(true);
  });
}
