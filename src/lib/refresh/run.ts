import { loadInstagramAccount, loadInstagramPeriodSummary } from "@/lib/providers/instagram/session";
import { loadLinkedInProfile } from "@/lib/providers/linkedin/session";
import { loadTikTokAccount, loadTikTokPeriodSummary } from "@/lib/providers/tiktok/session";
import { loadXAccount, loadXPeriodSummary } from "@/lib/providers/x/session";
import { loadYouTubeAccount, loadYouTubeAnalytics } from "@/lib/providers/youtube/session";
import type { AnalyticsPeriod } from "@/lib/providers/youtube/analytics";
import { listStoredTokens } from "@/lib/store";
import { claimRefreshSlot } from "@/lib/refresh/lock";
import { refreshIntervalMs } from "@/lib/refresh/interval";
import { refreshConnection } from "@/lib/refresh/tokens";

const PERIODS: AnalyticsPeriod[] = ["month", "quarter", "year", "lifetime"];

export async function runAnalyticsRefresh(options?: {
  fetchImpl?: typeof fetch;
  refreshPlatform?: (userId: string, platform: string, fetchImpl: typeof fetch) => Promise<void>;
}): Promise<{ ok: number; failed: number }> {
  const fetchImpl = options?.fetchImpl ?? fetch;
  const refresh = options?.refreshPlatform ?? refreshOnePlatform;
  let ok = 0;
  let failed = 0;
  for (const row of listStoredTokens()) {
    try {
      await refresh(row.userId, row.platform, fetchImpl);
      ok += 1;
    } catch (error) {
      failed += 1;
      console.error(`[analytics-refresh] ${row.platform} failed`, error instanceof Error ? error.message : error);
    }
  }
  return { ok, failed };
}

export async function runScheduledRefresh(options?: {
  now?: number;
  intervalMs?: number;
  run?: () => Promise<void>;
}): Promise<"ran" | "skipped" | "failed"> {
  try {
    const now = options?.now ?? Date.now();
    const interval = options?.intervalMs ?? refreshIntervalMs();
    if (!claimRefreshSlot(now, interval)) return "skipped";
    await (options?.run ?? (() => runAnalyticsRefresh()))();
    return "ran";
  } catch (error) {
    console.error("[analytics-refresh]", error instanceof Error ? error.message : error);
    return "failed";
  }
}

async function refreshOnePlatform(userId: string, platform: string, fetchImpl: typeof fetch): Promise<void> {
  await refreshConnection({ userId, platform, fetchImpl });
  if (platform === "youtube") {
    const account = await loadYouTubeAccount({ userId, fetchImpl });
    for (const period of PERIODS) {
      const result = await loadYouTubeAnalytics({
        userId,
        period,
        publishedAt: account.publishedAt,
        fetchImpl,
        bypassCache: true,
      });
      if (result.status === "error") console.error(`[analytics-refresh] youtube ${period} ${result.error.code}`);
    }
    return;
  }
  if (platform === "tiktok") {
    const account = await loadTikTokAccount({ userId, fetchImpl });
    const result = await loadTikTokPeriodSummary({
      userId,
      openId: account.openId,
      followerCount: account.followerCount,
      period: "lifetime",
      fetchImpl,
      bypassCache: true,
    });
    if (result.status === "error") console.error(`[analytics-refresh] tiktok ${result.error.code}`);
    return;
  }
  if (platform === "x") {
    const account = await loadXAccount({ userId, fetchImpl });
    const result = await loadXPeriodSummary({
      userId,
      xUserId: account.id,
      followerCount: account.followersCount,
      period: "lifetime",
      accountCreatedAt: account.createdAt,
      fetchImpl,
      bypassCache: true,
    });
    if (result.status === "error") console.error(`[analytics-refresh] x ${result.error.code}`);
    return;
  }
  if (platform === "instagram") {
    const account = await loadInstagramAccount({ userId, fetchImpl });
    for (const period of PERIODS) {
      const result = await loadInstagramPeriodSummary({ userId, account, period, fetchImpl, bypassCache: true });
      if (result.status === "error") console.error(`[analytics-refresh] instagram ${period} ${result.error.code}`);
    }
    return;
  }
  if (platform === "linkedin") {
    await loadLinkedInProfile({ userId, fetchImpl });
  }
}
