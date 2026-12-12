import Link from "next/link";
import { AccountBar } from "@/components/account-bar";
import { RefreshButton } from "@/components/refresh-button";
import { formatCount, formatUpdated } from "@/lib/format";
import type { CombinedTotals } from "@/lib/overview/totals";
import { ANALYTICS_PERIODS, type AnalyticsPeriod } from "@/lib/providers/youtube/analytics";

const CARDS: { key: keyof CombinedTotals; label: string }[] = [
  { key: "views", label: "إجمالي المشاهدات" },
  { key: "reach", label: "إجمالي الوصول" },
  { key: "likes", label: "إجمالي اللايكات" },
  { key: "comments", label: "إجمالي التعليقات" },
  { key: "interactions", label: "إجمالي التفاعل" },
];

export function OverviewView({
  period,
  totals,
  fetchedAt,
  signedIn,
}: {
  period: AnalyticsPeriod;
  totals: CombinedTotals;
  fetchedAt: number | null;
  signedIn: boolean;
}) {
  return (
    <div className="space-y-10">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div className="space-y-1">
          <h1 className="text-3xl font-semibold tracking-tight">المجموع</h1>
          {fetchedAt ? <p className="text-xs text-muted-foreground">آخر تحديث {formatUpdated(fetchedAt)}</p> : null}
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <PeriodSwitch period={period} />
          {signedIn ? <RefreshButton /> : null}
        </div>
      </div>

      {signedIn ? null : <AccountBar displayName={null} highlight />}

      <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-5">
        {CARDS.map((card) => (
          <article
            key={card.key}
            data-metric={card.key}
            className="rounded-2xl bg-card px-5 py-7 shadow-sm ring-1 ring-foreground/10 sm:px-6 sm:py-8"
          >
            <p className="text-sm text-muted-foreground">{card.label}</p>
            <p className="mt-5 text-4xl font-semibold tracking-tight sm:text-5xl">{formatCount(totals[card.key])}</p>
          </article>
        ))}
      </div>
    </div>
  );
}

function PeriodSwitch({ period }: { period: AnalyticsPeriod }) {
  return (
    <div className="flex rounded-xl bg-muted p-1" role="group" aria-label="الفترة">
      {ANALYTICS_PERIODS.map((item) => {
        const active = item.id === period;
        return (
          <Link
            key={item.id}
            href={`/overview?period=${item.id}`}
            className={`rounded-lg px-3 py-1.5 text-sm ${active ? "bg-card font-medium shadow-sm" : "text-muted-foreground"}`}
            aria-current={active ? "page" : undefined}
          >
            {item.label}
          </Link>
        );
      })}
    </div>
  );
}
