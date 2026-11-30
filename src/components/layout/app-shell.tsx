"use client";

import { CheckIcon, PlusIcon } from "lucide-react";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import {
  useState,
  type ComponentProps,
  type FormEvent,
  type ReactNode,
} from "react";

import { Brand } from "@/components/layout/brand";
import {
  primaryNavItems,
  type ShellNavItem,
} from "@/components/layout/nav-items";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { authClient } from "@/lib/auth/client";
import { cn } from "@/lib/cn";
import { getInitials } from "@/lib/initials";
import type { OrganizationRole } from "@/lib/organizations";

export type AppShellOrganization = {
  id: string;
  name: string;
  role: OrganizationRole;
  slug?: string;
};

type AppShellProps = {
  activeOrganization?: AppShellOrganization | null;
  children: ReactNode;
  organizations?: AppShellOrganization[];
  /** Shown to the administrator until email can reach signers. */
  showEmailSetupNotice?: boolean;
  user: {
    email: string;
    name: string;
  };
};

type ShellSection =
  | "agreements"
  | "builder"
  | "documents"
  | "new-envelope"
  | "settings"
  | "templates"
  | "workspace";

function formatOrganizationRole(role: OrganizationRole): string {
  switch (role) {
    case "owner":
      return "Owner";
    case "admin":
      return "Admin";
    case "member":
      return "Member";
  }
}

export function AppShell({
  activeOrganization = null,
  children,
  organizations = [],
  showEmailSetupNotice = false,
  user,
}: AppShellProps) {
  const pathname = usePathname() ?? "/dashboard";
  const router = useRouter();
  const [isSigningOut, setIsSigningOut] = useState(false);
  const [switchingOrgId, setSwitchingOrgId] = useState<string | null>(null);
  const [createDialogOpen, setCreateDialogOpen] = useState(false);
  const [newOrgName, setNewOrgName] = useState("");
  const [createError, setCreateError] = useState<string | null>(null);
  const [isCreatingOrg, setIsCreatingOrg] = useState(false);
  const currentSection = resolveSection(pathname);
  const initials = getInitials(user.name, { max: 2 }) || "SU";

  async function handleSignOut() {
    if (isSigningOut) {
      return;
    }

    setIsSigningOut(true);

    const result = await authClient.signOut({
      fetchOptions: {
        onSuccess: () => {
          router.replace("/login");
        },
      },
    });

    if (result.error) {
      setIsSigningOut(false);
    }
  }

  async function handleSwitchOrganization(organizationId: string) {
    if (switchingOrgId || organizationId === activeOrganization?.id) {
      return;
    }

    setSwitchingOrgId(organizationId);

    try {
      const response = await fetch("/api/organizations/switch", {
        body: JSON.stringify({ organizationId }),
        headers: { "content-type": "application/json" },
        method: "POST",
      });

      if (response.ok) {
        router.refresh();
        window.location.assign("/dashboard");
        return;
      }
    } catch {
      // Fall through to reset state.
    }

    setSwitchingOrgId(null);
  }

  async function handleCreateOrganization(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();

    if (isCreatingOrg) {
      return;
    }

    const trimmed = newOrgName.trim();

    if (trimmed.length === 0) {
      setCreateError("Enter an organisation name.");
      return;
    }

    if (trimmed.length > 120) {
      setCreateError("Organisation name must be 120 characters or fewer.");
      return;
    }

    setIsCreatingOrg(true);
    setCreateError(null);

    try {
      const response = await fetch("/api/organizations", {
        body: JSON.stringify({ name: trimmed }),
        headers: { "content-type": "application/json" },
        method: "POST",
      });
      const payload = (await response.json().catch(() => null)) as {
        error?: string;
        message?: string;
      } | null;

      if (!response.ok) {
        setCreateError(
          payload?.error ??
            payload?.message ??
            "Could not create organisation. Please try again.",
        );
        setIsCreatingOrg(false);
        return;
      }

      setCreateDialogOpen(false);
      setNewOrgName("");
      router.refresh();
      window.location.assign("/dashboard");
    } catch {
      setCreateError("Could not create organisation. Please try again.");
      setIsCreatingOrg(false);
    }
  }

  return (
    <div className="flex min-h-screen flex-col">
      <header className="sticky top-0 z-30 bg-[rgba(243,244,248,0.86)] backdrop-blur-md">
        <div className="page-width flex flex-wrap items-center justify-between gap-x-6 gap-y-2 py-3 sm:py-4">
          <div className="flex min-w-0 items-center gap-7">
            <Brand href="/" />
            <nav
              aria-label="Workspace"
              className="hidden items-center gap-1 lg:flex"
            >
              {primaryNavItems.map((item) => (
                <AppNavLink
                  currentSection={currentSection}
                  item={item}
                  key={item.href}
                />
              ))}
            </nav>
          </div>

          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <button
                aria-label={`Account menu for ${user.name}`}
                className="inline-flex size-10 shrink-0 items-center justify-center rounded-full bg-[#ffd9c2] text-[0.8125rem] font-bold text-[#7a3412] transition hover:ring-4 hover:ring-[rgba(28,29,43,0.06)]"
                type="button"
              >
                {initials}
              </button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="w-72">
              <DropdownMenuLabel className="px-3 py-2">
                <p className="truncate text-sm font-bold text-(--fg)">
                  {user.name}
                </p>
                <p className="mt-0.5 truncate text-xs font-normal text-(--tertiary)">
                  {user.email}
                </p>
                {activeOrganization ? (
                  <div className="mt-2 flex items-center justify-between gap-2 rounded-lg bg-(--surface) px-2.5 py-1.5">
                    <span className="truncate text-xs font-semibold text-(--fg)">
                      {activeOrganization.name}
                    </span>
                    <span className="shrink-0 rounded-full bg-(--surface-strong) px-2 py-0.5 text-[0.6875rem] font-bold text-(--secondary)">
                      {formatOrganizationRole(activeOrganization.role)}
                    </span>
                  </div>
                ) : null}
              </DropdownMenuLabel>

              {organizations.length > 0 ? (
                <>
                  <DropdownMenuSeparator />
                  <DropdownMenuLabel className="px-3 py-1.5 text-[0.6875rem] font-bold tracking-[0.06em] text-(--tertiary) uppercase">
                    Switch organisation
                  </DropdownMenuLabel>
                  {organizations.map((org) => {
                    const isCurrent = org.id === activeOrganization?.id;
                    const isBusy = switchingOrgId === org.id;

                    return (
                      <DropdownMenuItem
                        disabled={isCurrent || switchingOrgId !== null}
                        key={org.id}
                        onSelect={(
                          event: ComponentProps<
                            typeof DropdownMenuItem
                          >["onSelect"] extends
                            | ((event: infer T) => void)
                            | undefined
                            ? T
                            : never,
                        ) => {
                          event.preventDefault();
                          void handleSwitchOrganization(org.id);
                        }}
                      >
                        <span className="flex min-w-0 flex-1 items-center justify-between gap-2">
                          <span className="truncate font-semibold">
                            {isBusy ? `Switching to ${org.name}…` : org.name}
                          </span>
                          <span className="flex shrink-0 items-center gap-1.5 text-xs text-(--tertiary)">
                            <span>{formatOrganizationRole(org.role)}</span>
                            {isCurrent ? (
                              <CheckIcon className="size-3.5 text-(--accent-ink)" />
                            ) : null}
                          </span>
                        </span>
                      </DropdownMenuItem>
                    );
                  })}
                  <DropdownMenuItem
                    onSelect={(
                      event: ComponentProps<
                        typeof DropdownMenuItem
                      >["onSelect"] extends ((event: infer T) => void) | undefined
                        ? T
                        : never,
                    ) => {
                      event.preventDefault();
                      setCreateError(null);
                      setNewOrgName("");
                      setCreateDialogOpen(true);
                    }}
                  >
                    <PlusIcon className="size-4 text-(--secondary)" />
                    <span>Create organisation</span>
                  </DropdownMenuItem>
                </>
              ) : null}

              <DropdownMenuSeparator />
              <DropdownMenuItem asChild>
                <Link href="/settings">Settings</Link>
              </DropdownMenuItem>
              <DropdownMenuItem
                disabled={isSigningOut}
                onSelect={(
                  event: ComponentProps<
                    typeof DropdownMenuItem
                  >["onSelect"] extends ((event: infer T) => void) | undefined
                    ? T
                    : never,
                ) => {
                  event.preventDefault();
                  void handleSignOut();
                }}
                variant="destructive"
              >
                {isSigningOut ? "Signing out..." : "Sign out"}
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>

          <nav
            aria-label="Workspace"
            className="-mx-1 flex w-full items-center gap-1 overflow-x-auto px-1 pb-1 lg:hidden"
          >
            {primaryNavItems.map((item) => (
              <AppNavLink
                currentSection={currentSection}
                item={item}
                key={item.href}
              />
            ))}
          </nav>
        </div>
      </header>

      <Dialog onOpenChange={setCreateDialogOpen} open={createDialogOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Create organisation</DialogTitle>
            <DialogDescription>
              Create a separate workspace with its own documents, templates,
              branding, and team members.
            </DialogDescription>
          </DialogHeader>
          <form className="space-y-4" onSubmit={handleCreateOrganization}>
            <div className="grid gap-2">
              <Label htmlFor="create-organization-name">
                Organisation name
              </Label>
              <Input
                autoComplete="organization"
                autoFocus
                disabled={isCreatingOrg}
                id="create-organization-name"
                maxLength={120}
                name="name"
                onChange={(event) => {
                  setNewOrgName(event.target.value);
                  setCreateError(null);
                }}
                placeholder="e.g. Acme Ltd"
                value={newOrgName}
              />
              {createError ? (
                <p
                  className="text-[0.8125rem] font-semibold text-(--danger)"
                  role="alert"
                >
                  {createError}
                </p>
              ) : null}
            </div>
            <DialogFooter>
              <Button
                disabled={isCreatingOrg}
                onClick={() => setCreateDialogOpen(false)}
                type="button"
                variant="outline"
              >
                Cancel
              </Button>
              <Button disabled={isCreatingOrg} type="submit">
                {isCreatingOrg ? "Creating…" : "Create organisation"}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      <main className="flex-1 pb-14 pt-2 sm:pt-4">
        <div className="page-width">
          {showEmailSetupNotice && currentSection !== "settings" ? (
            <div
              className="mb-5 flex flex-col gap-3 rounded-2xl bg-(--warning-soft) px-5 py-4 sm:flex-row sm:items-center sm:justify-between"
              role="status"
            >
              <p className="text-sm leading-6 text-(--fg)">
                <span className="font-bold">No mailbox is connected yet.</span>{" "}
                Documents can still be prepared and sent: copy each
                signer&apos;s link from the envelope until a mailbox is
                connected.
              </p>
              <Link
                className="shrink-0 text-sm font-bold text-(--warning) underline underline-offset-4"
                href="/settings/email#providers"
              >
                Connect a mailbox
              </Link>
            </div>
          ) : null}
          {children}
        </div>
      </main>
    </div>
  );
}

function AppNavLink({
  currentSection,
  item,
}: {
  currentSection: ShellSection;
  item: ShellNavItem;
}) {
  const isActive = currentSection === resolveSection(item.href);

  return (
    <Link
      aria-current={isActive ? "page" : undefined}
      className={cn(
        "inline-flex min-h-9 shrink-0 items-center rounded-[0.625rem] px-3.5 text-sm transition",
        isActive
          ? "bg-white font-bold text-(--fg) shadow-(--shadow-xs)"
          : "font-semibold text-(--secondary) hover:bg-[rgba(255,255,255,0.6)] hover:text-(--fg)",
      )}
      href={item.href}
    >
      {item.label}
    </Link>
  );
}

function resolveSection(pathname: string): ShellSection {
  if (pathname === "/settings" || pathname.startsWith("/settings/")) {
    return "settings";
  }

  if (
    pathname === "/envelopes/new" ||
    pathname.startsWith("/envelopes/new/") ||
    /^\/envelopes\/[^/]+\/(review|signers)$/.test(pathname)
  ) {
    return "new-envelope";
  }

  if (pathname === "/dashboard" || /^\/envelopes\/[^/]+$/.test(pathname)) {
    return "documents";
  }

  if (pathname === "/templates" || pathname.startsWith("/templates/")) {
    return "templates";
  }

  if (pathname === "/builder" || pathname.startsWith("/builder/")) {
    return "builder";
  }

  if (pathname === "/agreements" || pathname.startsWith("/agreements/")) {
    return "agreements";
  }

  return "workspace";
}
