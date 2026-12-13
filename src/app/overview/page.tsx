import { Suspense } from "react";
import { AppShell } from "@/components/app-shell";
import { AdminSetupForm } from "@/components/admin-access";
import { OverviewView } from "@/components/overview-view";
import { Skeleton } from "@/components/ui/skeleton";
import { adminPasswordIsSet } from "@/lib/auth/accounts";
import { currentUser } from "@/lib/auth/current";
import { loadOverview } from "@/lib/overview/load";
import { freshRequested } from "@/lib/refresh/interval";
import { parseAnalyticsPeriod } from "@/lib/providers/youtube/analytics";

export const dynamic = "force-dynamic";

export const metadata = { title: "المجموع" };

export default async function OverviewPage({
  searchParams,
}: {
  searchParams: Promise<{ period?: string; fresh?: string }>;
}) {
  if (!adminPasswordIsSet()) {
    return (
      <AppShell>
        <AdminSetupForm />
      </AppShell>
    );
  }

  const query = await searchParams;
  const period = parseAnalyticsPeriod(query.period);
  const user = await currentUser();
  const overview = await loadOverview({
    userId: user?.id ?? null,
    period,
    bypassCache: freshRequested(query.fresh),
  });

  return (
    <AppShell>
      <Suspense fallback={<OverviewFallback />}>
        <OverviewView period={period} totals={overview.totals} fetchedAt={overview.fetchedAt} signedIn={Boolean(user)} />
      </Suspense>
    </AppShell>
  );
}

function OverviewFallback() {
  return (
    <div className="space-y-10">
      <Skeleton className="h-10 w-40" />
      <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-5">
        {Array.from({ length: 5 }, (_, index) => (
          <Skeleton key={index} className="h-36 rounded-2xl" />
        ))}
      </div>
    </div>
  );
}
