import { StorageError } from "@/lib/crypto/seal";
import { getDb } from "@/lib/db";
import {
  combineTotals,
  instagramSlice,
  tiktokSlice,
  xSlice,
  youtubeSlice,
  type CombinedTotals,
  type PlatformSlice,
} from "@/lib/overview/totals";
import {
  buildInstagramPeriodSummary,
  type AccountInsightsFetch,
  type MediaFetch,
} from "@/lib/providers/instagram/analytics";
import { instagramMeta } from "@/lib/providers/instagram/config";
import {
  latestInstagramUserId,
  listInstagramFollowers,
  readSavedInstagramCacheEntry,
} from "@/lib/providers/instagram/cache";
import { hasInsightsScope } from "@/lib/providers/instagram/session";
import { buildTikTokPeriodSummary } from "@/lib/providers/tiktok/analytics";
import { latestTikTokOpenId, listFollowerSnapshots as listTikTokFollowers, readSavedVideoCacheEntry } from "@/lib/providers/tiktok/cache";
import { tiktokMeta } from "@/lib/providers/tiktok/config";
import { buildXPeriodSummary } from "@/lib/providers/x/analytics";
import { latestXUserId, listFollowerSnapshots as listXFollowers, readSavedPostCacheEntry } from "@/lib/providers/x/cache";
import { xMeta } from "@/lib/providers/x/config";
import { hasAnalyticsScope, type AnalyticsPeriod } from "@/lib/providers/youtube/analytics";
import { readSavedYouTubeAnalyticsCache } from "@/lib/providers/youtube/cache";
import { youtubeMeta } from "@/lib/providers/youtube/config";
import type { CredentialField } from "@/lib/providers/types";
import { describeCredentials, hasTokens, readTokens } from "@/lib/store";

export const PUBLIC_OVERVIEW_USERNAME = "Aviationsminute";

export type PublicOverview = {
  period: AnalyticsPeriod;
  views: number | null;
  reach: number | null;
  likes: number | null;
  comments: number | null;
  interactions: number | null;
  fetchedAt: string;
};

const LIVE = { connected: true, visible: true, source: "live" as const };

export function parsePublicOverviewPeriod(value: string | null | undefined): AnalyticsPeriod {
  if (value === "quarter" || value === "year" || value === "month" || value === "lifetime") return value;
  return "lifetime";
}

/**
 * Combined totals for the public owner account, from the same SQLite caches the
 * overview page and the 6-hour refresh use. Never calls platform APIs.
 */
export function loadPublicOverview(period: AnalyticsPeriod, now = new Date()): PublicOverview | null {
  const userId = resolvePublicOverviewUserId();
  if (!userId) return null;
  try {
    const loaded = [loadYouTube(userId, period), loadTikTok(userId, period, now), loadX(userId, period, now), loadInstagram(userId, period, now)];
    const slices = loaded.flatMap((item) => (item ? [item.slice] : []));
    if (slices.length === 0) return null;
    const times = loaded.flatMap((item) => (item && item.fetchedAt !== null ? [item.fetchedAt] : []));
    const totals = combineTotals(slices);
    if (!hasAnyTotal(totals) || times.length === 0) return null;
    return {
      period,
      views: totals.views,
      reach: totals.reach,
      likes: totals.likes,
      comments: totals.comments,
      interactions: totals.interactions,
      fetchedAt: new Date(Math.max(...times)).toISOString(),
    };
  } catch (error) {
    if (error instanceof StorageError) return null;
    throw error;
  }
}

export function resolvePublicOverviewUserId(env: NodeJS.ProcessEnv = process.env): string | null {
  const override = env.PUBLIC_OVERVIEW_USER_ID?.trim();
  if (override) {
    const row = getDb().prepare("SELECT id FROM users WHERE id = ?").get(override) as { id: string } | undefined;
    return row?.id ?? null;
  }
  const row = getDb()
    .prepare("SELECT id FROM users WHERE display_name = ?")
    .get(PUBLIC_OVERVIEW_USERNAME) as { id: string } | undefined;
  return row?.id ?? null;
}

type Loaded = { slice: PlatformSlice; fetchedAt: number | null };

function loadYouTube(userId: string, period: AnalyticsPeriod): Loaded | null {
  return guard("youtube", () => {
    if (!platformReady(userId, "youtube", youtubeMeta.credentialFields)) return null;
    const stored = readTokens(userId, "youtube");
    if (!stored?.accessToken || !hasAnalyticsScope(stored.scope)) return null;
    const cached = readSavedYouTubeAnalyticsCache(userId, period);
    if (!cached) return null;
    return { slice: youtubeSlice(cached.value.summary, LIVE), fetchedAt: cached.fetchedAt };
  });
}

function loadTikTok(userId: string, period: AnalyticsPeriod, now: Date): Loaded | null {
  return guard("tiktok", () => {
    if (!platformReady(userId, "tiktok", tiktokMeta.credentialFields)) return null;
    const tokenOpenId = readTokens(userId, "tiktok")?.openId;
    const openId = (tokenOpenId && readSavedVideoCacheEntry(userId, tokenOpenId) ? tokenOpenId : null) || latestTikTokOpenId(userId);
    if (!openId) return null;
    const cached = readSavedVideoCacheEntry(userId, openId);
    if (!cached || !tiktokCacheServes(cached.value.span, period)) return null;
    const summary = buildTikTokPeriodSummary({
      videos: cached.value.videos,
      snapshots: listTikTokFollowers(userId, openId),
      period,
      now,
      currentFollowers: null,
      incomplete: cached.value.incomplete,
      oldest: cached.value.oldest,
      fetchedAt: cached.fetchedAt,
    });
    return { slice: tiktokSlice(summary.totals, LIVE), fetchedAt: summary.fetchedAt };
  });
}

function loadX(userId: string, period: AnalyticsPeriod, now: Date): Loaded | null {
  return guard("x", () => {
    if (!platformReady(userId, "x", xMeta.credentialFields)) return null;
    const xUserId = latestXUserId(userId);
    if (!xUserId) return null;
    const cached = readSavedPostCacheEntry(userId, xUserId);
    if (!cached || !xCacheServes(cached.value.span, period)) return null;
    const summary = buildXPeriodSummary({
      posts: cached.value.posts,
      snapshots: listXFollowers(userId, xUserId),
      period,
      now,
      currentFollowers: null,
      incomplete: cached.value.incomplete,
      oldest: cached.value.oldest,
      fetchedAt: cached.fetchedAt,
    });
    return { slice: xSlice(summary.totals, LIVE), fetchedAt: summary.fetchedAt };
  });
}

function loadInstagram(userId: string, period: AnalyticsPeriod, now: Date): Loaded | null {
  return guard("instagram", () => {
    if (!platformReady(userId, "instagram", instagramMeta.credentialFields)) return null;
    const stored = readTokens(userId, "instagram");
    const lifetime = period === "lifetime";
    const mediaKind = lifetime ? "media:lifetime" : "media";
    const tokenIgUserId = stored?.openId;
    const igUserId =
      (tokenIgUserId && readSavedInstagramCacheEntry<MediaFetch>(userId, tokenIgUserId, mediaKind) ? tokenIgUserId : null) ||
      latestInstagramUserId(userId);
    if (!igUserId) return null;
    const mediaEntry = readSavedInstagramCacheEntry<MediaFetch>(userId, igUserId, mediaKind);
    if (!mediaEntry || !instagramMediaServes(mediaEntry.value, period)) return null;
    const scopeKnown = Boolean(stored?.scope);
    const insightsGranted = !scopeKnown || hasInsightsScope(stored?.scope);
    let account: AccountInsightsFetch | null = null;
    let accountFetchedAt: number | null = null;
    if (insightsGranted) {
      const accountEntry = readSavedInstagramCacheEntry<AccountInsightsFetch>(userId, igUserId, `account:${period}`);
      account = accountEntry?.value ?? null;
      accountFetchedAt = accountEntry?.fetchedAt ?? null;
    }
    const fetchedAt = accountFetchedAt === null ? mediaEntry.fetchedAt : Math.min(mediaEntry.fetchedAt, accountFetchedAt);
    const summary = buildInstagramPeriodSummary({
      period,
      now,
      account,
      media: mediaEntry.value,
      currentFollowers: null,
      snapshots: listInstagramFollowers(userId, igUserId),
      fetchedAt,
    });
    return { slice: instagramSlice(summary.totals, LIVE), fetchedAt: summary.fetchedAt };
  });
}

function platformReady(userId: string, platform: string, fields: CredentialField[]): boolean {
  return describeCredentials(platform, fields).configured && hasTokens(userId, platform);
}

function tiktokCacheServes(span: "year" | "lifetime" | undefined, period: AnalyticsPeriod): boolean {
  if (period === "lifetime") return span === "lifetime";
  return true;
}

function xCacheServes(span: "year" | "lifetime" | undefined, period: AnalyticsPeriod): boolean {
  if (period === "lifetime") return span === "lifetime";
  return true;
}

function instagramMediaServes(media: MediaFetch, period: AnalyticsPeriod): boolean {
  if (!media || !Array.isArray(media.posts)) return false;
  if (period === "lifetime") return media.span === "lifetime";
  return media.span !== "lifetime";
}

function hasAnyTotal(totals: CombinedTotals): boolean {
  return totals.views !== null || totals.reach !== null || totals.likes !== null || totals.comments !== null || totals.interactions !== null;
}

function guard(platform: string, load: () => Loaded | null): Loaded | null {
  try {
    return load();
  } catch (error) {
    if (error instanceof StorageError) throw error;
    console.error(`[public-overview] ${platform} skipped`, error instanceof Error ? error.message : error);
    return null;
  }
}
