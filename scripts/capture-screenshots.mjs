// Captures desktop and mobile screenshots of PACTORA's principal workflows
// against a running instance, for release review.
//
//   BASE_URL=http://localhost:3000 OUT_DIR=docs/pactora/screenshots \
//     node scripts/capture-screenshots.mjs
//
// It signs up the first owner on a fresh database (token-free, as local
// development allows), so point it at a disposable install. With
// OUTBOX_DIR (the server's EMAIL_CAPTURE_DIR, EMAIL_DRIVER=capture) it also
// sends an envelope and captures the recipient's signing page.

import { mkdir, readdir, readFile } from "node:fs/promises";
import path from "node:path";

import { PDFDocument, StandardFonts } from "pdf-lib";
import { chromium, devices } from "playwright";

const baseURL = process.env.BASE_URL ?? "http://localhost:3000";
const outDir = path.resolve(process.env.OUT_DIR ?? "docs/pactora/screenshots");
const email = process.env.SHOT_EMAIL ?? `owner+${Date.now()}@northwind.test`;
const password = "correct horse battery staple 42";

const pages = [
  ["dashboard", "/dashboard"],
  ["builder", "/builder"],
  ["new-envelope", "/envelopes/new"],
  ["agreements", "/agreements"],
  ["templates", "/templates"],
  ["settings-profile", "/settings/profile"],
  ["settings-workspace", "/settings/workspace"],
  ["settings-team", "/settings/team"],
  ["settings-email", "/settings/email"],
  ["settings-notifications", "/settings/notifications"],
  ["settings-security", "/settings/security"],
  ["settings-data", "/settings/data"],
  ["settings-advanced", "/settings/advanced"],
];

async function shoot(page, name) {
  await page.waitForLoadState("networkidle").catch(() => undefined);
  await page.waitForTimeout(400);
  await page.screenshot({
    fullPage: true,
    path: path.join(outDir, `${name}.png`),
  });
  console.log(`captured ${name}`);
}

await mkdir(outDir, { recursive: true });

const browser = await chromium.launch();
const desktop = await browser.newContext({
  baseURL,
  deviceScaleFactor: 1,
  viewport: { height: 900, width: 1440 },
});
const page = await desktop.newPage();

await page.goto("/signup");
await shoot(page, "desktop-signup");
await page.waitForLoadState("networkidle");

if (process.env.SHOT_EMAIL) {
  // An install that already has its owner: sign in as them.
  await page.goto("/login");
  await page.waitForLoadState("networkidle");
  await page.getByLabel("Email address").fill(email);
  await page.getByLabel("Password", { exact: true }).fill(password);
  await page.getByRole("button", { name: "Sign in" }).click();
} else {
  await page.getByLabel("Full name").fill("Ada Owner");
  await page.getByLabel("Email address").fill(email);
  await page.getByLabel("Password", { exact: true }).fill(password);
  await page.getByRole("button", { name: "Create account" }).click();
}

await page.waitForURL(/\/dashboard/);

for (const [name, url] of pages) {
  await page.goto(url);
  await shoot(page, `desktop-${name}`);
}

// The connect dialog for a provider, as a person sees it.
await page.goto("/settings/email");
await page.waitForLoadState("networkidle");
await page.getByRole("button", { name: /Zoho Mail/ }).click();
await shoot(page, "desktop-settings-email-connect-zoho");
await page.keyboard.press("Escape");
await page.getByRole("button", { name: /^Gmail/ }).click();
await shoot(page, "desktop-settings-email-connect-gmail");

const cookies = await desktop.cookies();
const mobile = await browser.newContext({ ...devices["iPhone 13"], baseURL });

await mobile.addCookies(cookies);

const phone = await mobile.newPage();

for (const [name, url] of [
  ["dashboard", "/dashboard"],
  ["settings-email", "/settings/email"],
  ["settings-team", "/settings/team"],
  ["builder", "/builder"],
  ["new-envelope", "/envelopes/new"],
]) {
  await phone.goto(url);
  await shoot(phone, `mobile-${name}`);
}

const anonymous = await browser.newContext({
  ...devices["iPhone 13"],
  baseURL,
});
const anonymousPage = await anonymous.newPage();

for (const [name, url] of [
  ["login", "/login"],
  ["signup", "/signup"],
  ["forgot-password", "/forgot-password"],
  ["verify", "/verify"],
]) {
  await anonymousPage.goto(url);
  await shoot(anonymousPage, `mobile-${name}`);
}

const anonymousDesktop = await browser.newContext({
  baseURL,
  viewport: { height: 900, width: 1440 },
});
const loginPage = await anonymousDesktop.newPage();

await loginPage.goto("/login");
await shoot(loginPage, "desktop-login");
await loginPage.goto("/forgot-password");
await shoot(loginPage, "desktop-forgot-password");

// Tablet layouts.
const tablet = await browser.newContext({
  ...devices["iPad (gen 7)"],
  baseURL,
});

await tablet.addCookies(cookies);

const tabletPage = await tablet.newPage();

for (const [name, url] of [
  ["dashboard", "/dashboard"],
  ["agreements", "/agreements"],
  ["builder", "/builder"],
]) {
  await tabletPage.goto(url);
  await shoot(tabletPage, `tablet-${name}`);
}

// The recipient's signing experience, from a real invitation.
if (process.env.OUTBOX_DIR) {
  const origin = { origin: new URL(baseURL).origin };
  const keyResponse = await page.request.post("/api/admin/api-keys", {
    data: { expiresInDays: 30, name: "Screenshots", scope: "write" },
    headers: origin,
  });
  const { key } = await keyResponse.json();
  const pdf = await PDFDocument.create();
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  const sheet = pdf.addPage([612, 792]);

  sheet.drawText("Master Services Agreement", {
    font,
    size: 24,
    x: 72,
    y: 700,
  });
  sheet.drawText(
    "Northwind Traders and Casey Client agree to the terms below.",
    {
      font,
      size: 12,
      x: 72,
      y: 660,
    },
  );

  const sent = await page.request.post("/api/v1/envelopes", {
    headers: { authorization: `Bearer ${key}` },
    multipart: {
      data: JSON.stringify({
        fields: [
          {
            height: 0.06,
            page: 1,
            signer: "client",
            type: "signature",
            width: 0.3,
            x: 0.1,
            y: 0.75,
          },
          {
            height: 0.03,
            page: 1,
            signer: "client",
            type: "date",
            width: 0.2,
            x: 0.55,
            y: 0.78,
          },
        ],
        send: { expiresInDays: 14, permittedUseConfirmed: true },
        signers: [
          {
            email: "casey@northwind.test",
            name: "Casey Client",
            ref: "client",
          },
        ],
        title: "Master Services Agreement",
      }),
      file: {
        buffer: Buffer.from(await pdf.save()),
        mimeType: "application/pdf",
        name: "msa.pdf",
      },
    },
  });

  if (!sent.ok()) {
    throw new Error(`Sending failed: ${sent.status()} ${await sent.text()}`);
  }

  let link = null;

  for (let attempt = 0; attempt < 40 && !link; attempt += 1) {
    for (const file of await readdir(process.env.OUTBOX_DIR).catch(() => [])) {
      const text = await readFile(
        path.join(process.env.OUTBOX_DIR, file),
        "utf8",
      );
      const match = text.match(/https?:\/\/[^\s"<>]*\/sign\/[^\s"<>\\]*/);

      if (match && text.includes("casey@northwind.test")) link = match[0];
    }

    if (!link) await new Promise((resolve) => setTimeout(resolve, 250));
  }

  if (!link) throw new Error("No signing invitation arrived in the outbox.");

  for (const [name, context] of [
    ["desktop", anonymousDesktop],
    ["mobile", anonymous],
  ]) {
    const signer = await context.newPage();

    await signer.goto(link);
    await shoot(signer, `${name}-signing`);
  }
}

await browser.close();
