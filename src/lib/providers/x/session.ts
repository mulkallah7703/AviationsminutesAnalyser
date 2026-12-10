import { readCredentials, readTokens, saveTokens } from "@/lib/store";
import type { UserFacingError } from "@/lib/providers/types";
import type { AnalyticsPeriod } from "@/lib/providers/youtube/analytics";
import { fetchXAccount, XApiError, type XAccount } from "@/lib/providers/x/api";
import {
  buildXPeriodSummary,
  collectPosts,
  recentPosts,
  utcDayStamp,
  X_TIMELINE_PAGE_CAP,
  X_TWEET_PAGE_CAP,
  yearStartTime,
  type XPeriodSummary,
  type YearPostFetch,
} from "@/lib/providers/x/analytics";
import {
  listFollowerSnapshots,
  readPostCacheAt,
  readPostCacheEntry,
  recordFollowerSnapshot,
  writePostCache,
} from "@/lib/providers/x/cache";
import { isoToUtcDay } from "@/lib/providers/youtube/analytics";
import { explainXError } from "@/lib/providers/x/errors";
import { ensureFreshToken, OAuthError, refreshAccessToken } from "@/lib/providers/x/oauth";

export async function loadXAccount(options: {
  userId: string;
  fetchImpl?: typeof fetch;
  now?: number;
}): Promise<XAccount> {
  const fetchImpl = options.fetchImpl ?? fetch;
  const now = options.now ?? Date.now();
  const accessToken = await freshAccessToken({ userId: options.userId, fetchImpl, now });
  try {
    return await fetchXAccount(accessToken, fetchImpl);
  } catch (error) {
    if (error instanceof XApiError && error.status === 401) {
      const retried = await refreshAfterUnauthorized({ userId: options.userId, fetchImpl, now });
      if (retried) return fetchXAccount(retried, fetchImpl);
    }
    throw error;
  }
}

export async function loadXPeriodSummary(options: {
  userId: string;
  xUserId: string;
  followerCount: number | null;
  period: AnalyticsPeriod;
  accountCreatedAt?: string | null;
  bypassCache?: boolean;
  fetchImpl?: typeof fetch;
  now?: Date;
}): Promise<{ status: "ok"; summary: XPeriodSummary } | { status: "error"; error: UserFacingError }> {
  const fetchImpl = options.fetchImpl ?? fetch;
  const now = options.now ?? new Date();
  try {
    if (options.xUserId && typeof options.followerCount === "number") {
      recordFollowerSnapshot(options.userId, options.xUserId, utcDayStamp(now), options.followerCount);
    }
    const cached = options.bypassCache ? null : readPostCacheEntry(options.userId, options.xUserId, now.getTime());
    const fresh = cached && cacheServes(cached.value, options.period) ? cached : null;
    let fetched = fresh?.value ?? null;
    let rateLimited = false;
    if (!fetched) {
      try {
        const accessToken = await freshAccessToken({ userId: options.userId, fetchImpl, now: now.getTime() });
        fetched = await collectForPeriod(accessToken, { ...options, fetchImpl }, now);
        writePostCache(options.userId, options.xUserId, fetched, now.getTime());
      } catch (error) {
        if (error instanceof XApiError && error.status === 429) {
          const stale = readPostCacheAt(options.userId, options.xUserId, now.getTime(), Number.MAX_SAFE_INTEGER);
          if (stale && cacheServes(stale, options.period)) {
            fetched = stale;
            rateLimited = true;
          } else {
            throw error;
          }
        } else if (error instanceof XApiError && error.status === 401) {
          const retried = await refreshAfterUnauthorized({ userId: options.userId, fetchImpl, now: now.getTime() });
          if (!retried) throw error;
          fetched = await collectForPeriod(retried, { ...options, fetchImpl }, now);
          writePostCache(options.userId, options.xUserId, fetched, now.getTime());
        } else {
          throw error;
        }
      }
    }
    if (!fetched) throw new OAuthError("unknown");
    return {
      status: "ok",
      summary: buildXPeriodSummary({
        posts: fetched.posts,
        snapshots: listFollowerSnapshots(options.userId, options.xUserId),
        period: options.period,
        now,
        currentFollowers: options.followerCount,
        incomplete: fetched.incomplete,
        oldest: fetched.oldest,
        accountCreatedAt: options.accountCreatedAt,
        rateLimited,
        fetchedAt: fresh?.fetchedAt ?? now.getTime(),
      }),
    };
  } catch (error) {
    return { status: "error", error: explainXError(error) };
  }
}

function cacheServes(cached: YearPostFetch, period: AnalyticsPeriod): boolean {
  if (period === "lifetime") return cached.span === "lifetime";
  return true;
}

function collectForPeriod(
  accessToken: string,
  options: { xUserId: string; period: AnalyticsPeriod; accountCreatedAt?: string | null; fetchImpl: typeof fetch },
  now: Date,
) {
  const lifetime = options.period === "lifetime";
  const created = isoToUtcDay(options.accountCreatedAt);
  return collectPosts({
    accessToken,
    userId: options.xUserId,
    startTime: lifetime ? (created ? `${created}T00:00:00.000Z` : undefined) : yearStartTime(now),
    pageCap: lifetime ? X_TIMELINE_PAGE_CAP : X_TWEET_PAGE_CAP,
    span: lifetime ? "lifetime" : "year",
    fetchImpl: options.fetchImpl,
  });
}

export function postsForAccount(summary: XPeriodSummary): XAccount["tweets"] {
  return recentPosts(summary.posts);
}

async function freshAccessToken(options: { userId: string; fetchImpl: typeof fetch; now: number }): Promise<string> {
  const credentials = readCredentials("x");
  if (!credentials?.clientId || !credentials.clientSecret) throw new OAuthError("needs_credentials");
  const stored = readTokens(options.userId, "x");
  if (!stored?.accessToken) throw new OAuthError("not_connected");
  const fresh = await ensureFreshToken({
    credentials,
    tokens: stored,
    fetchImpl: options.fetchImpl,
    now: options.now,
  });
  if (fresh.refreshed) saveTokens(options.userId, "x", fresh.tokens);
  return fresh.tokens.accessToken;
}

async function refreshAfterUnauthorized(options: {
  userId: string;
  fetchImpl: typeof fetch;
  now: number;
}): Promise<string | null> {
  const credentials = readCredentials("x");
  const stored = readTokens(options.userId, "x");
  if (!credentials?.clientId || !credentials.clientSecret || !stored?.refreshToken) return null;
  const refreshed = await refreshAccessToken({
    credentials,
    tokens: stored,
    fetchImpl: options.fetchImpl,
    now: options.now,
  });
  saveTokens(options.userId, "x", refreshed);
  return refreshed.accessToken;
}
