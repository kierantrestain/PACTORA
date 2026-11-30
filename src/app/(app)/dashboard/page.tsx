import { DashboardShell } from "@/components/dashboard/dashboard-shell";
import { GettingStarted } from "@/components/dashboard/getting-started";
import {
  parseDashboardView,
  type DashboardView,
} from "@/components/dashboard/dashboard-documents-surface";
import { getTenantSession } from "@/lib/auth/tenant";
import { getDb } from "@/lib/db/connection";
import {
  listAllEnvelopesForAdmin,
  listEnvelopesForUser,
  listTeamEnvelopesForUser,
  type DashboardEnvelopePage,
} from "@/lib/envelopes";
import { getOnboardingState } from "@/lib/onboarding";
import { listTeamsForUser } from "@/lib/teams";

/** Envelopes on one page of the dashboard. */
const DASHBOARD_PAGE_SIZE = 48;

type DashboardPageProps = {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
};

function firstValue(value: string | string[] | undefined): string {
  return (Array.isArray(value) ? value[0] : value) ?? "";
}

function buildDashboardHref({
  page,
  search,
  view,
}: {
  page: number;
  search: string;
  view: DashboardView;
}): string {
  const params = new URLSearchParams();

  if (view !== "mine") {
    params.set("view", view);
  }

  if (search) {
    params.set("q", search);
  }

  if (page > 1) {
    params.set("page", String(page));
  }

  const query = params.toString();

  return query ? `/dashboard?${query}` : "/dashboard";
}

export default async function DashboardPage({
  searchParams,
}: DashboardPageProps) {
  const tenant = await getTenantSession();
  const database = getDb();
  const params = await searchParams;
  const requestedView = parseDashboardView(firstValue(params.view));
  const search = firstValue(params.q).trim().slice(0, 160);
  const requestedPage = Number.parseInt(firstValue(params.page), 10);
  const page =
    Number.isSafeInteger(requestedPage) && requestedPage > 1
      ? requestedPage
      : 1;
  let result: DashboardEnvelopePage | undefined;
  let initialState: "default" | "empty" | "error" = "error";
  // Whose envelopes can be shown: one's own, one's teams' too when one is
  // on a team, and every sent one for an organisation administrator.
  let views: DashboardView[] = ["mine"];
  let view: DashboardView = "mine";

  try {
    if (tenant) {
      const teams = await listTeamsForUser(
        tenant.user.id,
        database,
        tenant.organizationId,
      );

      views = [
        "mine",
        ...(teams.length > 0 ? (["team"] as const) : []),
        ...(tenant.isOrgAdmin ? (["all"] as const) : []),
      ];
      view = views.includes(requestedView) ? requestedView : "mine";
    }

    const filters = {
      limit: DASHBOARD_PAGE_SIZE,
      page,
      ...(search ? { search } : {}),
    };

    result = !tenant
      ? { envelopes: [], hasMore: false }
      : view === "all"
        ? await listAllEnvelopesForAdmin(
            tenant.user.id,
            filters,
            database,
            tenant.organizationId,
          )
        : view === "team"
          ? await listTeamEnvelopesForUser(
              tenant.user.id,
              filters,
              database,
              tenant.organizationId,
            )
          : await listEnvelopesForUser(
              tenant.user.id,
              filters,
              database,
              tenant.organizationId,
            );
    // Nothing at all yet, as opposed to nothing that matches or nothing
    // on this page.
    initialState =
      result.envelopes.length === 0 && !search && page === 1
        ? "empty"
        : "default";
  } catch {
    initialState = "error";
  }

  const onboarding = tenant
    ? await getOnboardingState(tenant.user.id, {
        database,
        organizationId: tenant.organizationId,
      }).catch(() => null)
    : null;

  return (
    <>
      {onboarding && !onboarding.dismissed ? (
        <GettingStarted isAdmin={onboarding.isAdmin} steps={onboarding.steps} />
      ) : null}
      <DashboardShell
        // A new search or view starts the shell afresh, with its own search box.
        key={`${view}:${search}`}
        envelopes={result?.envelopes}
        initialSearch={search}
        initialState={initialState}
        pagination={{
          newerHref:
            page > 1
              ? buildDashboardHref({ page: page - 1, search, view })
              : undefined,
          olderHref: result?.hasMore
            ? buildDashboardHref({ page: page + 1, search, view })
            : undefined,
        }}
        view={views.length > 1 ? view : undefined}
        views={views}
      />
    </>
  );
}
