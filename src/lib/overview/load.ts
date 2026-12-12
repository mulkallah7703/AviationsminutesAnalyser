import { OAuthError } from "@/lib/auth/oauth-error";
import { StorageError } from "@/lib/crypto/seal";
import {
  combineTotals,
  EMPTY_TOTALS,
  instagramSlice,
  tiktokSlice,
  xSlice,
  youtubeSlice,
  type CombinedTotals,
  type PlatformSlice,
} from "@/lib/overview/totals";
import { instagramMeta } from "@/lib/providers/instagram/config";
import { loadInstagramAccount, loadInstagramPeriodSummary } from "@/lib/providers/instagram/session";
import { loadTikTokAccount, loadTikTokPeriodSummary } from "@/lib/providers/tiktok/session";
import { tiktokMeta } from "@/lib/providers/tiktok/config";
import { loadXAccount, loadXPeriodSummary } from "@/lib/providers/x/session";
import { xMeta } from "@/lib/providers/x/config";
import { youtubeMeta } from "@/lib/providers/youtube/config";
import { loadYouTubeAccount, loadYouTubeAnalytics } from "@/lib/providers/youtube/session";
import type { AnalyticsPeriod } from "@/lib/providers/youtube/analytics";
import type { CredentialField } from "@/lib/providers/types";
import { describeCredentials, hasTokens } from "@/lib/store";

export type OverviewSnapshot = {
  totals: CombinedTotals;
  fetchedAt: number | null;
};

const EMPTY: OverviewSnapshot = { totals: EMPTY_TOTALS, fetchedAt: null };

const LIVE = { connected: true, visible: true, source: "live" as const };

/**
 * Reads the same per-user cache the platform pages and the 6-hour refresh use.
 * Preview fixtures and LinkedIn sample cards are never loaded.
 */
export async function loadOverview(options: {
  userId: string | null;
  period: AnalyticsPeriod;
  bypassCache?: boolean;
}): Promise<OverviewSnapshot> {
  if (!options.userId) return EMPTY;
  try {
    const loaded = await Promise.all([
      loadYouTube(options.userId, options.period, options.bypassCache === true),
      loadTikTok(options.userId, options.period, options.bypassCache === true),
      loadX(options.userId, options.period, options.bypassCache === true),
      loadInstagram(options.userId, options.period, options.bypassCache === true),
    ]);
    const slices = loaded.flatMap((item) => (item ? [item.slice] : []));
    const times = loaded.flatMap((item) => (item && item.fetchedAt !== null ? [item.fetchedAt] : []));
    return {
      totals: combineTotals(slices),
      fetchedAt: times.length > 0 ? Math.max(...times) : null,
    };
  } catch (error) {
    if (error instanceof StorageError) return EMPTY;
    throw error;
  }
}

type Loaded = { slice: PlatformSlice; fetchedAt: number | null };

async function loadYouTube(userId: string, period: AnalyticsPeriod, bypassCache: boolean): Promise<Loaded | null> {
  return guard("youtube", async () => {
    if (!platformReady(userId, "youtube", youtubeMeta.credentialFields)) return null;
    const account = await loadYouTubeAccount({ userId });
    const analytics = await loadYouTubeAnalytics({ userId, period, publishedAt: account.publishedAt, bypassCache });
    if (analytics.status !== "ok") return null;
    return { slice: youtubeSlice(analytics.summary, LIVE), fetchedAt: analytics.fetchedAt };
  });
}

async function loadTikTok(userId: string, period: AnalyticsPeriod, bypassCache: boolean): Promise<Loaded | null> {
  return guard("tiktok", async () => {
    if (!platformReady(userId, "tiktok", tiktokMeta.credentialFields)) return null;
    const account = await loadTikTokAccount({ userId });
    const analytics = await loadTikTokPeriodSummary({
      userId,
      openId: account.openId,
      followerCount: account.followerCount,
      period,
      bypassCache,
    });
    if (analytics.status !== "ok") return null;
    return { slice: tiktokSlice(analytics.summary.totals, LIVE), fetchedAt: analytics.summary.fetchedAt };
  });
}

async function loadX(userId: string, period: AnalyticsPeriod, bypassCache: boolean): Promise<Loaded | null> {
  return guard("x", async () => {
    if (!platformReady(userId, "x", xMeta.credentialFields)) return null;
    const account = await loadXAccount({ userId });
    const analytics = await loadXPeriodSummary({
      userId,
      xUserId: account.id,
      followerCount: account.followersCount,
      period,
      accountCreatedAt: account.createdAt,
      bypassCache,
    });
    if (analytics.status !== "ok") return null;
    return { slice: xSlice(analytics.summary.totals, LIVE), fetchedAt: analytics.summary.fetchedAt };
  });
}

async function loadInstagram(userId: string, period: AnalyticsPeriod, bypassCache: boolean): Promise<Loaded | null> {
  return guard("instagram", async () => {
    if (!platformReady(userId, "instagram", instagramMeta.credentialFields)) return null;
    const account = await loadInstagramAccount({ userId });
    const analytics = await loadInstagramPeriodSummary({ userId, account, period, bypassCache });
    if (analytics.status !== "ok") return null;
    return { slice: instagramSlice(analytics.summary.totals, LIVE), fetchedAt: analytics.summary.fetchedAt };
  });
}

function platformReady(userId: string, platform: string, fields: CredentialField[]): boolean {
  return describeCredentials(platform, fields).configured && hasTokens(userId, platform);
}

async function guard(platform: string, load: () => Promise<Loaded | null>): Promise<Loaded | null> {
  try {
    return await load();
  } catch (error) {
    if (error instanceof OAuthError && (error.code === "not_connected" || error.code === "needs_credentials" || error.code === "no_instagram_account")) {
      return null;
    }
    console.error(`[overview] ${platform} skipped`, error instanceof Error ? error.message : error);
    return null;
  }
}
