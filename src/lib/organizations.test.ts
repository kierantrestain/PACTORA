import assert from "node:assert/strict";
import { test } from "node:test";

import {
  deriveDefaultOrganizationName,
  isOrgAdminRole,
  isOrgOwnerRole,
  isValidOrganizationId,
  normalizeOrganizationName,
  normalizeOrganizationRole,
  OrganizationError,
  slugifyOrganizationName,
} from "./organizations.ts";
import {
  isMultiTenantHosted,
  resolveDeploymentModel,
} from "./utils/env.ts";

test("deployment model explicitly distinguishes hosted and self-hosted", () => {
  assert.equal(
    resolveDeploymentModel({ PACTORA_DEPLOYMENT_MODE: "hosted" }),
    "hosted",
  );
  assert.equal(
    resolveDeploymentModel({ PACTORA_DEPLOYMENT_MODE: "self-hosted" }),
    "self-hosted",
  );
  assert.equal(
    resolveDeploymentModel({
      PACTORA_DEPLOYMENT_MODE: "self-hosted",
      VERCEL: "1",
    }),
    "self-hosted",
  );
  assert.equal(resolveDeploymentModel({ HOSTED_MODE: "1" }), "hosted");
  assert.equal(resolveDeploymentModel({ VERCEL: "1" }), "hosted");
  assert.equal(
    resolveDeploymentModel({ PACTORA_ACCESS_PROTECTED: "1", VERCEL: "1" }),
    "self-hosted",
  );
  assert.equal(resolveDeploymentModel({}), "self-hosted");

  assert.equal(isMultiTenantHosted({ PACTORA_DEPLOYMENT_MODE: "hosted" }), true);
  assert.equal(
    isMultiTenantHosted({ PACTORA_DEPLOYMENT_MODE: "self-hosted" }),
    false,
  );
});

test("organisation role, slug, id and name helpers enforce strict validation", () => {
  assert.equal(isOrgOwnerRole("owner"), true);
  assert.equal(isOrgOwnerRole("admin"), false);
  assert.equal(isOrgOwnerRole("member"), false);

  assert.equal(isOrgAdminRole("owner"), true);
  assert.equal(isOrgAdminRole("admin"), true);
  assert.equal(isOrgAdminRole("member"), false);

  assert.equal(normalizeOrganizationRole("user"), "member");
  assert.equal(normalizeOrganizationRole("owner"), "owner");
  assert.equal(normalizeOrganizationRole("admin"), "admin");
  assert.equal(normalizeOrganizationRole("superadmin"), null);

  assert.equal(isValidOrganizationId("org_default"), true);
  assert.equal(isValidOrganizationId("org_abc123"), true);
  assert.equal(isValidOrganizationId("../etc/passwd"), false);
  assert.equal(isValidOrganizationId(""), false);

  assert.equal(slugifyOrganizationName("Acme & Co. Ltd!"), "acme-co-ltd");
  assert.equal(
    deriveDefaultOrganizationName("Alice Smith", "alice@gmail.com"),
    "Alice Smith's Workspace",
  );
  assert.equal(
    deriveDefaultOrganizationName("James", "james@outlook.com"),
    "James' Workspace",
  );

  assert.equal(normalizeOrganizationName("  Acme   Ltd  "), "Acme Ltd");
  assert.throws(
    () => normalizeOrganizationName("   "),
    (err: unknown) => err instanceof OrganizationError && err.statusCode === 400,
  );
});
