import { readFile } from "node:fs/promises";

import { expect, test, type APIRequestContext } from "@playwright/test";
import pg from "pg";

import { e2eDatabaseUrl } from "../playwright.config";
import { extractLink, waitForEmail } from "./support/outbox";
import { writeSamplePdf } from "./support/sample-pdf";
import { startSignInWindowAfresh } from "./support/sign-in-limit";

const PASSWORD = "correct horse battery staple 42";

test.describe("Hosted multi-tenant commercial acceptance", () => {
  test.skip(
    process.env.PACTORA_DEPLOYMENT_MODE !== "hosted",
    "Runs with PACTORA_DEPLOYMENT_MODE=hosted",
  );

  test("independent businesses register with unrelated emails, operate in complete isolation, invite/switch orgs, and support account-free signing", async ({
    baseURL,
    browser,
  }, testInfo) => {
    const runId = String(Date.now());
    const aliceEmail = `alice+${runId}@gmail.test`;
    const bobEmail = `bob+${runId}@outlook.test`;
    const signerEmail = `signer+${runId}@client-example.test`;
    const orgAName = "Alpha Legal Studio";
    const orgBName = "Beta Advisory Group";
    const orgAEnvelopeTitle = `Alpha Master Services Agreement ${runId}`;

    // Seed a legacy V1.1-style original organisation with a corporate email
    // domain restriction to verify it is NEVER exposed to public customers.
    const db = new pg.Client({ connectionString: e2eDatabaseUrl });
    await db.connect();

    try {
      await db.query(
        `update public.organizations
            set name = 'Inner House Media',
                signup_mode = 'domains',
                allowed_email_domains = array['innerhousemedia.com']
          where is_default_install = true`,
      );
      await db.query(
        `update public.app_settings
            set organization_name = 'Inner House Media',
                signup_mode = 'domains',
                allowed_email_domains = array['innerhousemedia.com']`,
      );
      await startSignInWindowAfresh(db);
    } finally {
      await db.end();
    }

    const aliceContext = await browser.newContext({
      viewport: { height: 900, width: 1440 },
    });
    const bobContext = await browser.newContext({
      viewport: { height: 900, width: 1440 },
    });
    const signerContext = await browser.newContext({
      viewport: { height: 900, width: 1440 },
    });

    const alicePage = await aliceContext.newPage();
    const bobPage = await bobContext.newPage();

    let orgAId = "";
    let orgBId = "";
    let orgAEnvelopeId = "";
    let orgASigningLink = "";

    async function signUpAndVerify(
      page: typeof alicePage,
      input: { email: string; name: string; orgName: string },
    ) {
      await page.goto("/signup");
      await expect(
        page.getByRole("heading", { name: "Create your account" }),
      ).toBeVisible();

      // Must NOT expose the original installation's org name, domain rule,
      // or an owner setup token field.
      const bodyText = await page.locator("body").innerText();
      expect(bodyText).not.toContain("Inner House Media");
      expect(bodyText).not.toContain("innerhousemedia.com");
      await expect(page.getByLabel("Owner setup token")).toHaveCount(0);
      await expect(page.getByLabel("Setup token")).toHaveCount(0);

      await page.getByLabel("Full name").fill(input.name);
      await page.getByLabel("Email address").fill(input.email);
      await page.getByLabel("Password", { exact: true }).fill(PASSWORD);
      await page.getByLabel("Organisation name (optional)").fill(input.orgName);
      await page.getByRole("button", { name: "Create account" }).click();

      await expect(page.getByText(/check your inbox/i)).toBeVisible();

      // Unverified account must NOT be able to sign in before verification.
      const prematureSignIn = await page
        .context()
        .request.post("/api/auth/sign-in/email", {
          data: { email: input.email, password: PASSWORD },
          headers: { origin: baseURL! },
        });
      expect(prematureSignIn.status()).toBe(403);

      const verificationEmail = await waitForEmail({
        template: "email_verification",
        to: input.email,
      });
      expect(verificationEmail.text).not.toContain("Inner House Media");
      expect(verificationEmail.text).not.toContain("innerhousemedia.com");

      const verifyLink = extractLink(
        verificationEmail.text,
        "/api/auth/verify-email",
      );
      await page.goto(verifyLink);

      if (!/\/dashboard$/.test(page.url())) {
        await page.goto("/login");
        await page.getByLabel("Email address").fill(input.email);
        await page.getByLabel("Password", { exact: true }).fill(PASSWORD);
        await page.getByRole("button", { name: "Sign in" }).click();
      }
      await expect(page).toHaveURL(/\/dashboard$/);
    }

    try {
      await test.step("Organisation A registers with a consumer-domain email and verifies", async () => {
        await signUpAndVerify(alicePage, {
          email: aliceEmail,
          name: "Alice Alpha",
          orgName: orgAName,
        });

        const orgsRes = await aliceContext.request.get("/api/organizations");
        expect(orgsRes.status()).toBe(200);
        const orgsJson = (await orgsRes.json()) as {
          activeOrganizationId: string;
          organizations: { id: string; name: string; role: string }[];
        };
        expect(orgsJson.organizations).toHaveLength(1);
        expect(orgsJson.organizations[0]?.name).toBe(orgAName);
        expect(orgsJson.organizations[0]?.role).toBe("owner");
        orgAId = orgsJson.activeOrganizationId;
      });

      await test.step("Organisation B registers with an unrelated email domain and verifies", async () => {
        const rateDb = new pg.Client({ connectionString: e2eDatabaseUrl });
        await rateDb.connect();
        try {
          await startSignInWindowAfresh(rateDb);
        } finally {
          await rateDb.end();
        }

        await signUpAndVerify(bobPage, {
          email: bobEmail,
          name: "Bob Beta",
          orgName: orgBName,
        });

        const orgsRes = await bobContext.request.get("/api/organizations");
        expect(orgsRes.status()).toBe(200);
        const orgsJson = (await orgsRes.json()) as {
          activeOrganizationId: string;
          organizations: { id: string; name: string; role: string }[];
        };
        expect(orgsJson.organizations).toHaveLength(1);
        expect(orgsJson.organizations[0]?.name).toBe(orgBName);
        expect(orgsJson.organizations[0]?.role).toBe("owner");
        orgBId = orgsJson.activeOrganizationId;
        expect(orgBId).not.toBe(orgAId);
      });

      await test.step("Organisation A configures branding, creates a team, API key, and sends an envelope", async () => {
        const settingsRes = await aliceContext.request.put(
          "/api/admin/settings",
          {
            data: {
              brandColor: "#0b7a53",
              organizationName: orgAName,
              signupMode: "closed",
              supportAddress: `support+${runId}@alpha-legal.test`,
            },
            headers: { origin: baseURL! },
          },
        );
        expect(settingsRes.status()).toBe(200);

        const teamRes = await aliceContext.request.post("/api/admin/teams", {
          data: { name: "Alpha Corporate Team" },
          headers: { origin: baseURL! },
        });
        expect([200, 201]).toContain(teamRes.status());

        const keyRes = await aliceContext.request.post("/api/admin/api-keys", {
          data: { name: "Alpha CI Key", scope: "write" },
          headers: { origin: baseURL! },
        });
        expect(keyRes.status()).toBe(201);

        // Create a draft envelope directly via multipart POST /api/envelopes
        const samplePdfPath = testInfo.outputPath("alpha-contract.pdf");
        await writeSamplePdf(samplePdfPath);
        const pdfBytes = await readFile(samplePdfPath);

        const createEnvRes = await aliceContext.request.post("/api/envelopes", {
          headers: { origin: baseURL! },
          multipart: {
            file: {
              buffer: pdfBytes,
              mimeType: "application/pdf",
              name: "alpha-contract.pdf",
            },
            title: orgAEnvelopeTitle,
          },
        });
        expect(createEnvRes.status()).toBe(201);
        const createEnvJson = (await createEnvRes.json()) as {
          envelopeId: string;
        };
        orgAEnvelopeId = createEnvJson.envelopeId;

        const signersRes = await aliceContext.request.put(
          `/api/envelopes/${orgAEnvelopeId}/signers`,
          {
            data: {
              signers: [
                {
                  email: signerEmail,
                  name: "Sam External Signer",
                  role: "signer",
                  signOrder: 1,
                },
              ],
            },
            headers: { origin: baseURL! },
          },
        );
        expect(signersRes.status()).toBe(200);
        const signersJson = (await signersRes.json()) as {
          signers: { id: string }[];
        };
        const signerId = signersJson.signers[0]!.id;

        const fieldsRes = await aliceContext.request.put(
          `/api/envelopes/${orgAEnvelopeId}/fields`,
          {
            data: {
              fields: [
                {
                  height: 0.08,
                  label: "Signature",
                  page: 1,
                  required: true,
                  signerId,
                  type: "signature",
                  width: 0.25,
                  x: 0.1,
                  y: 0.7,
                },
              ],
            },
            headers: { origin: baseURL! },
          },
        );
        expect(fieldsRes.status()).toBe(200);

        const sendRes = await aliceContext.request.post(
          `/api/envelopes/${orgAEnvelopeId}/send`,
          {
            data: { permittedUseConfirmed: true },
            headers: { origin: baseURL! },
          },
        );
        expect(sendRes.status()).toBe(200);

        const signingEmail = await waitForEmail({
          template: "signing_invitation",
          to: signerEmail,
        });
        expect(signingEmail.text).toContain(orgAName);
        expect(signingEmail.text).not.toContain(orgBName);
        expect(signingEmail.text).not.toContain("Inner House Media");
        orgASigningLink = extractLink(signingEmail.text, "/sign/");
      });

      await test.step("Organisation B cannot access any of Organisation A's resources or platform admin endpoints", async () => {
        const req: APIRequestContext = bobContext.request;

        // Dashboard shows zero of Org A's envelopes
        await bobPage.goto("/dashboard");
        await expect(bobPage.locator("body")).not.toContainText(
          orgAEnvelopeTitle,
        );

        // Direct IDOR checks on Org A's envelope document, audit & delete
        const getDoc = await req.get(`/api/envelopes/${orgAEnvelopeId}/document`);
        expect([403, 404]).toContain(getDoc.status());

        const getAudit = await req.get(`/api/envelopes/${orgAEnvelopeId}/audit`);
        expect([403, 404]).toContain(getAudit.status());

        const delEnv = await req.delete(`/api/envelopes/${orgAEnvelopeId}`, {
          headers: { origin: baseURL! },
        });
        expect([403, 404]).toContain(delEnv.status());

        // People, teams, API keys, tenant export
        const peopleRes = await req.get("/api/admin/people");
        expect(peopleRes.status()).toBe(200);
        expect(await peopleRes.text()).not.toContain(aliceEmail);

        const teamsRes = await req.get("/api/admin/teams");
        expect(teamsRes.status()).toBe(200);
        expect(await teamsRes.text()).not.toContain("Alpha Corporate Team");

        const keysRes = await req.get("/api/admin/api-keys");
        expect(keysRes.status()).toBe(200);
        expect(await keysRes.text()).not.toContain("Alpha CI Key");

        const exportRes = await req.get("/api/organizations/export");
        expect(exportRes.status()).toBe(200);
        const exportText = await exportRes.text();
        expect(exportText).toContain(orgBName);
        expect(exportText).not.toContain(orgAName);
        expect(exportText).not.toContain(orgAEnvelopeId);
        expect(exportText).not.toContain(aliceEmail);

        // Org B API key cannot read Org A's envelope via /api/v1
        const bobKeyRes = await req.post("/api/admin/api-keys", {
          data: { name: "Beta CI Key", scope: "read" },
          headers: { origin: baseURL! },
        });
        expect(bobKeyRes.status()).toBe(201);
        const bobKeyJson = (await bobKeyRes.json()) as { key: string };
        const v1CrossTenant = await req.get(
          `/api/v1/envelopes/${orgAEnvelopeId}`,
          { headers: { authorization: `Bearer ${bobKeyJson.key}` } },
        );
        expect(v1CrossTenant.status()).toBe(404);

        // Unauthorized org switch must be refused with 403
        const switchRes = await req.post("/api/organizations/switch", {
          data: { organizationId: orgAId },
          headers: { origin: baseURL! },
        });
        expect(switchRes.status()).toBe(403);

        // Org owners must NEVER have platform-wide admin access
        const updatesRes = await req.post("/api/admin/updates", {
          headers: { origin: baseURL! },
        });
        expect(updatesRes.status()).toBe(403);

        // Direct browser navigation to Org A's envelope must not leak its title
        await bobPage.goto(`/envelopes/${orgAEnvelopeId}`);
        await expect(bobPage.locator("body")).not.toContainText(
          orgAEnvelopeTitle,
        );
      });

      await test.step("Org A invites Bob as a member; Bob accepts and switches orgs with role-scoped permissions", async () => {
        const inviteRes = await aliceContext.request.post(
          "/api/workspace/invitations",
          {
            data: { email: bobEmail, role: "member" },
            headers: { origin: baseURL! },
          },
        );
        expect(inviteRes.status()).toBe(201);

        const inviteEmail = await waitForEmail({
          template: "workspace_invitation",
          to: bobEmail,
        });
        const inviteLink = extractLink(inviteEmail.text, "/invite/");

        await bobPage.goto(inviteLink);
        await expect(
          bobPage.getByRole("button", { name: /accept/i }),
        ).toBeVisible();
        await bobPage.getByRole("button", { name: /accept/i }).click();
        await expect(bobPage).toHaveURL(/\/dashboard$/);

        // Bob is now active in Org A as a member: he cannot access Org A's admin routes
        const orgAAdminPeople = await bobContext.request.get(
          "/api/admin/people",
        );
        expect(orgAAdminPeople.status()).toBe(403);

        // Open account menu and switch back to Org B via the UI org switcher
        await bobPage.getByRole("button", { name: /account menu/i }).click();
        await expect(
          bobPage.getByRole("menuitem", { name: new RegExp(orgBName) }),
        ).toBeVisible();
        await bobPage
          .getByRole("menuitem", { name: new RegExp(orgBName) })
          .click();
        await expect(bobPage).toHaveURL(/\/dashboard$/);

        // Back in Org B as owner: admin routes succeed and return only Org B
        const orgBAdminPeople = await bobContext.request.get(
          "/api/admin/people",
        );
        expect(orgBAdminPeople.status()).toBe(200);
        expect(await orgBAdminPeople.text()).toContain(bobEmail);
        expect(await orgBAdminPeople.text()).not.toContain(aliceEmail);
      });

      await test.step("External recipient completes signing without an account with Organisation A branding", async () => {
        const signerPage = await signerContext.newPage();
        await signerPage.goto(orgASigningLink);

        await expect(signerPage.locator("body")).toContainText(orgAName);
        await expect(signerPage.locator("body")).not.toContainText(orgBName);
        await expect(signerPage.locator("body")).not.toContainText(
          "Inner House Media",
        );

        const consent = signerPage.getByRole("dialog", {
          name: "Before you sign",
        });
        await consent
          .getByRole("checkbox", {
            name: "I agree to use electronic records and signatures",
          })
          .check();
        await consent
          .getByRole("button", { name: "Agree and continue" })
          .click();
        await expect(consent).toBeHidden();

        await signerPage
          .getByRole("button", { exact: true, name: "Signature" })
          .click();
        await signerPage
          .getByRole("dialog", { name: "Add your signature" })
          .getByRole("button", { name: "Apply signature" })
          .click();

        await signerPage.getByRole("button", { name: "Finish" }).click();
        await signerPage
          .getByRole("dialog", { name: "Finish signing?" })
          .getByRole("button", { name: "Finish signing" })
          .click();
        await expect(signerPage).toHaveURL(/\/sign\/[^/]+\/done/);
      });
    } finally {
      await aliceContext.close();
      await bobContext.close();
      await signerContext.close();
    }
  });
});
