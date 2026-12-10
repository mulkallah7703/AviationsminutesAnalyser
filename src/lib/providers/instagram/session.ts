import { readCredentials, readTokens, saveTokens } from "@/lib/store";
import type { TokenSet, UserFacingError } from "@/lib/providers/types";
import { periodRange, type AnalyticsPeriod } from "@/lib/providers/youtube/analytics";
import { analyticsCacheTtlMs } from "@/lib/refresh/interval";
import { fetchInstagramAccount, InstagramApiError, type GraphContext, type InstagramAccount } from "@/lib/providers/instagram/api";
import {
  buildInstagramPeriodSummary,
  classifyInsightError,
  collectMedia,
  fetchAccountInsights,
  instagramInsightsStart,
  MEDIA_LIFETIME_PAGE_CAP,
  MEDIA_PAGE_CAP,
  utcDay,
  type AccountInsightsFetch,
  type InsightIssue,
  type InstagramPeriodSummary,
  type MediaFetch,
} from "@/lib/providers/instagram/analytics";
import {
  listInstagramFollowers,
  readInstagramCacheEntry,
  recordInstagramFollowers,
  writeInstagramCache,
} from "@/lib/providers/instagram/cache";
import { INSTAGRAM_INSIGHTS_SCOPE, UNIFIED_INSIGHTS_SCOPE } from "@/lib/providers/instagram/config";
import { explainInstagramError } from "@/lib/providers/instagram/errors";
import { ensureFreshToken, isUnifiedToken, OAuthError } from "@/lib/providers/instagram/oauth";

async function freshContext(options: { userId: string; fetchImpl: typeof fetch; now: number }): Promise<{
  tokens: TokenSet;
  ctx: GraphContext;
}> {
  const credentials = readCredentials("instagram");
  if (!credentials?.clientId || !credentials.clientSecret) throw new OAuthError("needs_credentials");
  const stored = readTokens(options.userId, "instagram");
  if (!stored?.accessToken) throw new OAuthError("not_connected");
  const fresh = await ensureFreshToken({
    credentials,
    tokens: stored,
    fetchImpl: options.fetchImpl,
    now: options.now,
  });
  if (fresh.refreshed) saveTokens(options.userId, "instagram", fresh.tokens);
  const unified = isUnifiedToken(fresh.tokens);
  if (unified && !fresh.tokens.openId) throw new OAuthError("no_instagram_account");
  return {
    tokens: fresh.tokens,
    ctx: {
      accessToken: fresh.tokens.accessToken,
      unified,
      igUserId: fresh.tokens.openId,
      appSecret: unified ? credentials.clientSecret : undefined,
    },
  };
}

export function hasInsightsScope(scope: string | null | undefined): boolean {
  const granted = (scope ?? "").split(/[\s,]+/);
  return granted.includes(INSTAGRAM_INSIGHTS_SCOPE) || granted.includes(UNIFIED_INSIGHTS_SCOPE);
}

export async function loadInstagramAccount(options: {
  userId: string;
  fetchImpl?: typeof fetch;
  now?: number;
}): Promise<InstagramAccount> {
  const fetchImpl = options.fetchImpl ?? fetch;
  const now = options.now ?? Date.now();
  const { ctx } = await freshContext({ userId: options.userId, fetchImpl, now });
  try {
    return await fetchInstagramAccount(ctx, fetchImpl);
  } catch (error) {
    if (error instanceof InstagramApiError && error.tokenInvalid) throw new OAuthError("token_invalid", error.message);
    throw error;
  }
}

export async function loadInstagramPeriodSummary(options: {
  userId: string;
  account: InstagramAccount;
  period: AnalyticsPeriod;
  bypassCache?: boolean;
  fetchImpl?: typeof fetch;
  now?: Date;
}): Promise<{ status: "ok"; summary: InstagramPeriodSummary } | { status: "error"; error: UserFacingError }> {
  const fetchImpl = options.fetchImpl ?? fetch;
  const now = options.now ?? new Date();
  const igUserId = options.account.userId || options.account.id;
  try {
    if (typeof options.account.followersCount === "number") {
      recordInstagramFollowers(options.userId, igUserId, utcDay(now), options.account.followersCount);
    }
    const { tokens, ctx } = await freshContext({ userId: options.userId, fetchImpl, now: now.getTime() });
    const scopeKnown = Boolean(tokens.scope);
    const insightsGranted = !scopeKnown || hasInsightsScope(tokens.scope);
    const lifetime = options.period === "lifetime";
    const mediaKind = lifetime ? "media:lifetime" : "media";

    let mediaFetchedAt = now.getTime();
    const mediaEntry = readInstagramCacheEntry<MediaFetch>(options.userId, igUserId, mediaKind, now.getTime());
    const mediaAge = mediaEntry ? now.getTime() - mediaEntry.fetchedAt : Number.POSITIVE_INFINITY;
    const mediaFresh = mediaAge < (options.bypassCache ? 2 * 60 * 1000 : analyticsCacheTtlMs());
    let media = mediaEntry && mediaFresh && cacheMediaServes(mediaEntry.value, options.period) ? mediaEntry.value : null;
    if (mediaEntry && media) mediaFetchedAt = mediaEntry.fetchedAt;
    if (!media) {
      media = await collectMedia({
        ctx,
        cutoff: lifetime ? null : periodRange("year", now).startDate,
        pageCap: lifetime ? MEDIA_LIFETIME_PAGE_CAP : MEDIA_PAGE_CAP,
        span: lifetime ? "lifetime" : "year",
        fetchImpl,
      });
      writeInstagramCache(options.userId, igUserId, mediaKind, media, now.getTime());
      mediaFetchedAt = now.getTime();
    }

    let account: AccountInsightsFetch | null = null;
    let accountIssue: InsightIssue | null = insightsGranted ? null : "permission";
    let accountFetchedAt: number | null = null;
    if (insightsGranted) {
      const kind = `account:${options.period}`;
      const accountEntry = options.bypassCache
        ? null
        : readInstagramCacheEntry<AccountInsightsFetch>(options.userId, igUserId, kind, now.getTime());
      account = accountEntry?.value ?? null;
      accountFetchedAt = accountEntry?.fetchedAt ?? null;
      if (!account) {
        try {
          account = await fetchAccountInsights({
            ctx,
            igUserId,
            range: lifetime
              ? { startDate: instagramInsightsStart(now), endDate: utcDay(now) }
              : periodRange(options.period, now),
            now,
            fetchImpl,
          });
          writeInstagramCache(options.userId, igUserId, kind, account, now.getTime());
          accountFetchedAt = now.getTime();
        } catch (error) {
          if (error instanceof InstagramApiError && error.rateLimited) {
            accountIssue = classifyInsightError(error);
          } else {
            throw error;
          }
        }
      }
    }

    const fetchedAt = accountFetchedAt === null ? mediaFetchedAt : Math.min(mediaFetchedAt, accountFetchedAt);
    return {
      status: "ok",
      summary: buildInstagramPeriodSummary({
        period: options.period,
        now,
        account,
        accountIssue,
        media,
        currentFollowers: options.account.followersCount,
        snapshots: listInstagramFollowers(options.userId, igUserId),
        fetchedAt,
      }),
    };
  } catch (error) {
    return { status: "error", error: explainInstagramError(error) };
  }
}

function cacheMediaServes(media: MediaFetch, period: AnalyticsPeriod): boolean {
  if (period === "lifetime") return media.span === "lifetime";
  return media.span !== "lifetime";
}
