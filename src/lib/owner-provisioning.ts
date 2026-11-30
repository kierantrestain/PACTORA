import { ServiceConfigurationError } from "./services/service-config.ts";
import { getSetupState, getSettings } from "./settings.ts";
import { describeSignupPolicy } from "./signup-policy.ts";
import {
  getEnv,
  isHostedMode,
  isLocalDeployment,
  isMultiTenantHosted,
  readEnv,
  type EnvSource,
} from "./utils/env.ts";

// Who may become the owner of an empty install, and how.
//
// The owner is the first administrator. Whoever holds that role controls
// every document, signer and key on the install, so claiming it must never
// be open to whoever happens to find a public URL first.
//
// - first-owner-open: the first person to register on an empty database
//   becomes the owner, with no token. Allowed only where every request
//   already passes an access gate: local development, or a deployment whose
//   operator has put it behind one (Vercel Authentication, a VPN, an SSO
//   proxy) and says so with PACTORA_ACCESS_PROTECTED=1.
// - provisioning-required: anything else. The web cannot claim the install.
//   The operator creates the owner with `npm run owner:provision`, which
//   needs the database credentials, or with OWNER_PROVISIONING_TOKEN (the
//   older SETUP_TOKEN is still read) through the provisioning API.
//
// HOSTED_MODE is a public service by definition, so it never allows the
// open claim, whatever else is set.

export type OwnerProvisioningMode =
  | { mode: "first-owner-open"; reason: "local" | "access-protected" }
  | { mode: "provisioning-required"; tokenAccepted: boolean };

function isTruthy(value: string | undefined): boolean {
  const normalized = value?.toLowerCase();

  return normalized === "1" || normalized === "true" || normalized === "yes";
}

/** The provisioning token, under its 1.1 name or the older SETUP_TOKEN. */
export function readOwnerProvisioningToken(
  env: EnvSource = process.env,
): string | undefined {
  return readEnv(env, "OWNER_PROVISIONING_TOKEN") ?? getEnv(env).setup.token;
}

function isLocalDevelopment(env: EnvSource): boolean {
  // Never on Vercel: a Vercel deployment is reachable from the internet
  // unless its operator has protected it, which is the other branch.
  if (readEnv(env, "VERCEL") === "1") {
    return false;
  }

  if (env.NODE_ENV !== "production") {
    return true;
  }

  try {
    return isLocalDeployment(env);
  } catch {
    return false;
  }
}

export function resolveOwnerProvisioning(
  env: EnvSource = process.env,
): OwnerProvisioningMode {
  const tokenAccepted = readOwnerProvisioningToken(env) !== undefined;

  if (isHostedMode(env)) {
    return { mode: "provisioning-required", tokenAccepted };
  }

  if (isTruthy(readEnv(env, "PACTORA_ACCESS_PROTECTED"))) {
    return { mode: "first-owner-open", reason: "access-protected" };
  }

  if (isLocalDevelopment(env)) {
    return { mode: "first-owner-open", reason: "local" };
  }

  return { mode: "provisioning-required", tokenAccepted };
}

export function allowsTokenFreeFirstOwner(
  env: EnvSource = process.env,
): boolean {
  return resolveOwnerProvisioning(env).mode === "first-owner-open";
}

export type OwnerRegistrationDecision =
  | { allowed: true; setupToken: "waived"; via: "local" | "access-protected" }
  | {
      allowed: true;
      setupToken: "required-when-set";
      token: string;
      via: "token";
    }
  | { allowed: false; tokenAccepted: boolean };

/**
 * Whether a request to register the first owner from the sign-up page may
 * go ahead. Token-free where the deployment is access-protected or local;
 * on a public deployment only with the operator's provisioning token, which
 * completeSetup then checks in constant time. Without a configured token a
 * public deployment cannot be claimed from the web at all.
 */
export function decideOwnerRegistration(
  provisioning: OwnerProvisioningMode,
  providedToken: unknown,
): OwnerRegistrationDecision {
  if (provisioning.mode === "first-owner-open") {
    return { allowed: true, setupToken: "waived", via: provisioning.reason };
  }

  const token = typeof providedToken === "string" ? providedToken.trim() : "";

  if (!provisioning.tokenAccepted || token.length === 0 || token.length > 512) {
    return { allowed: false, tokenAccepted: provisioning.tokenAccepted };
  }

  return {
    allowed: true,
    setupToken: "required-when-set",
    token,
    via: "token",
  };
}

export type RegistrationView =
  | { view: "first-owner" }
  | { view: "provisioning-required"; tokenAccepted: boolean }
  | { createsOrganization?: boolean; view: "standard"; signupRule: string | null }
  | { view: "invitation-only" }
  | { view: "unavailable"; reason: "no_database" | "unmigrated" };

/** What the sign-up page should offer right now. */
export async function getRegistrationView(
  env: EnvSource = process.env,
): Promise<RegistrationView> {
  try {
    const state = await getSetupState();

    if (state.status === "unmigrated") {
      return { reason: "unmigrated", view: "unavailable" };
    }

    // In multi-tenant hosted mode, public customer registration is always open
    // for any valid email address (Gmail, Outlook, iCloud, corporate domains)
    // and creates an independent organisation — never requiring a global
    // ownership token and never exposing any other organisation's domain rules.
    if (isMultiTenantHosted(env)) {
      return {
        createsOrganization: true,
        signupRule: null,
        view: "standard",
      };
    }

    if (state.status === "fresh") {
      const provisioning = resolveOwnerProvisioning(env);

      return provisioning.mode === "first-owner-open"
        ? { view: "first-owner" }
        : {
            tokenAccepted: provisioning.tokenAccepted,
            view: "provisioning-required",
          };
    }

    const settings = await getSettings(env);

    if (settings.signupMode === "closed") {
      return { view: "invitation-only" };
    }

    return {
      createsOrganization: false,
      signupRule:
        settings.signupMode === "open" ? null : describeSignupPolicy(settings),
      view: "standard",
    };
  } catch (error) {
    if (error instanceof ServiceConfigurationError) {
      return { reason: "no_database", view: "unavailable" };
    }

    throw error;
  }
}
