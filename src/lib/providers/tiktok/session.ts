import { readCredentials, readTokens, saveTokens } from "@/lib/store";
import type { UserFacingError } from "@/lib/providers/types";
import type { AnalyticsPeriod } from "@/lib/providers/youtube/analytics";
import { fetchTikTokAccount, TikTokApiError, type TikTokAccount } from "@/lib/providers/tiktok/api";
import {
  buildTikTokPeriodSummary,
  collectVideoStats,
  TIKTOK_LIFETIME_PAGE_CAP,
  TIKTOK_VIDEO_PAGE_CAP,
  utcDayStamp,
  type TikTokPeriodSummary,
  type YearVideoFetch,
} from "@/lib/providers/tiktok/analytics";
import { listFollowerSnapshots, readVideoCacheEntry, recordFollowerSnapshot, writeVideoCache } from "@/lib/providers/tiktok/cache";
import { periodRange } from "@/lib/providers/youtube/analytics";
import { explainTikTokError } from "@/lib/providers/tiktok/errors";
import { ensureFreshToken, OAuthError, refreshAccessToken } from "@/lib/providers/tiktok/oauth";

export async function loadTikTokAccount(options: {
  userId: string;
  fetchImpl?: typeof fetch;
  now?: number;
}): Promise<TikTokAccount> {
  const fetchImpl = options.fetchImpl ?? fetch;
  const now = options.now ?? Date.now();
  const credentials = readCredentials("tiktok");
  if (!credentials?.clientKey || !credentials.clientSecret) {
    throw new OAuthError("needs_credentials");
  }
  const stored = readTokens(options.userId, "tiktok");
  if (!stored?.accessToken) throw new OAuthError("not_connected");

  const fresh = await ensureFreshToken({ credentials, tokens: stored, fetchImpl, now });
  if (fresh.refreshed) saveTokens(options.userId, "tiktok", fresh.tokens);

  try {
    return await fetchTikTokAccount(fresh.tokens.accessToken, fetchImpl);
  } catch (error) {
    if (
      error instanceof TikTokApiError &&
      error.status === 401 &&
      !fresh.refreshed &&
      fresh.tokens.refreshToken
    ) {
      const refreshed = await refreshAccessToken({ credentials, tokens: fresh.tokens, fetchImpl, now });
      saveTokens(options.userId, "tiktok", refreshed);
      return fetchTikTokAccount(refreshed.accessToken, fetchImpl);
    }
    throw error;
  }
}

export async function loadTikTokPeriodSummary(options: {
  userId: string;
  openId: string;
  followerCount: number | null;
  period: AnalyticsPeriod;
  bypassCache?: boolean;
  fetchImpl?: typeof fetch;
  now?: Date;
}): Promise<{ status: "ok"; summary: TikTokPeriodSummary } | { status: "error"; error: UserFacingError }> {
  const fetchImpl = options.fetchImpl ?? fetch;
  const now = options.now ?? new Date();
  try {
    if (options.openId && typeof options.followerCount === "number") {
      recordFollowerSnapshot(options.userId, options.openId, utcDayStamp(now), options.followerCount);
    }
    const cached = options.bypassCache ? null : readVideoCacheEntry(options.userId, options.openId, now.getTime());
    const fresh = cached && cacheServes(cached.value, options.period) ? cached : null;
    const fetched =
      fresh?.value ??
      (await fetchVideos({
        userId: options.userId,
        openId: options.openId,
        period: options.period,
        fetchImpl,
        now,
      }));
    return {
      status: "ok",
      summary: buildTikTokPeriodSummary({
        videos: fetched.videos,
        snapshots: listFollowerSnapshots(options.userId, options.openId),
        period: options.period,
        now,
        currentFollowers: options.followerCount,
        incomplete: fetched.incomplete,
        oldest: fetched.oldest,
        fetchedAt: fresh?.fetchedAt ?? now.getTime(),
      }),
    };
  } catch (error) {
    return { status: "error", error: explainTikTokError(error) };
  }
}

function cacheServes(cached: YearVideoFetch, period: AnalyticsPeriod): boolean {
  if (period === "lifetime") return cached.span === "lifetime";
  return true;
}

async function fetchVideos(options: {
  userId: string;
  openId: string;
  period: AnalyticsPeriod;
  fetchImpl: typeof fetch;
  now: Date;
}) {
  const credentials = readCredentials("tiktok");
  if (!credentials?.clientKey || !credentials.clientSecret) throw new OAuthError("needs_credentials");
  const stored = readTokens(options.userId, "tiktok");
  if (!stored?.accessToken) throw new OAuthError("not_connected");
  const fresh = await ensureFreshToken({
    credentials,
    tokens: stored,
    fetchImpl: options.fetchImpl,
    now: options.now.getTime(),
  });
  if (fresh.refreshed) saveTokens(options.userId, "tiktok", fresh.tokens);
  try {
    const fetched = await collectForPeriod(fresh.tokens.accessToken, options);
    writeVideoCache(options.userId, options.openId, fetched, options.now.getTime());
    return fetched;
  } catch (error) {
    if (
      error instanceof TikTokApiError &&
      error.status === 401 &&
      !fresh.refreshed &&
      fresh.tokens.refreshToken
    ) {
      const refreshed = await refreshAccessToken({
        credentials,
        tokens: fresh.tokens,
        fetchImpl: options.fetchImpl,
        now: options.now.getTime(),
      });
      saveTokens(options.userId, "tiktok", refreshed);
      const fetched = await collectForPeriod(refreshed.accessToken, options);
      writeVideoCache(options.userId, options.openId, fetched, options.now.getTime());
      return fetched;
    }
    throw error;
  }
}

function collectForPeriod(
  accessToken: string,
  options: { period: AnalyticsPeriod; fetchImpl: typeof fetch; now: Date },
) {
  const lifetime = options.period === "lifetime";
  return collectVideoStats({
    accessToken,
    cutoff: lifetime ? null : periodRange("year", options.now).startDate,
    pageCap: lifetime ? TIKTOK_LIFETIME_PAGE_CAP : TIKTOK_VIDEO_PAGE_CAP,
    span: lifetime ? "lifetime" : "year",
    fetchImpl: options.fetchImpl,
  });
}
