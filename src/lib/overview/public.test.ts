import { afterEach, describe, expect, it } from "vitest";
import { GET, OPTIONS } from "@/app/api/public/overview/route";
import { getDb } from "@/lib/db";
import { writeInstagramCache } from "@/lib/providers/instagram/cache";
import { instagramMeta, INSTAGRAM_INSIGHTS_SCOPE } from "@/lib/providers/instagram/config";
import { writeVideoCache } from "@/lib/providers/tiktok/cache";
import { tiktokMeta } from "@/lib/providers/tiktok/config";
import { writePostCache } from "@/lib/providers/x/cache";
import { xMeta } from "@/lib/providers/x/config";
import { writeYouTubeAnalyticsCache } from "@/lib/providers/youtube/cache";
import { youtubeMeta, YOUTUBE_SCOPES } from "@/lib/providers/youtube/config";
import { saveTokens, upsertCredentials } from "@/lib/store";
import { useTempDataDir } from "@/test/temp-data";
import { loadPublicOverview, parsePublicOverviewPeriod, resolvePublicOverviewUserId } from "@/lib/overview/public";

const OWNER_ID = "owner-aviationsminute";
const OTHER_ID = "other-user";
const FETCHED_AT = Date.parse("2026-12-21T15:19:00.000Z");
const originalFetch = globalThis.fetch;
const savedOverride = process.env.PUBLIC_OVERVIEW_USER_ID;

describe("public overview period", () => {
  it("defaults to lifetime and accepts the overview periods", () => {
    expect(parsePublicOverviewPeriod(undefined)).toBe("lifetime");
    expect(parsePublicOverviewPeriod(null)).toBe("lifetime");
    expect(parsePublicOverviewPeriod("")).toBe("lifetime");
    expect(parsePublicOverviewPeriod("week")).toBe("lifetime");
    expect(parsePublicOverviewPeriod("lifetime")).toBe("lifetime");
    expect(parsePublicOverviewPeriod("month")).toBe("month");
    expect(parsePublicOverviewPeriod("quarter")).toBe("quarter");
    expect(parsePublicOverviewPeriod("year")).toBe("year");
  });
});

describe("public overview cache", () => {
  useTempDataDir();

  afterEach(() => {
    globalThis.fetch = originalFetch;
    if (savedOverride === undefined) delete process.env.PUBLIC_OVERVIEW_USER_ID;
    else process.env.PUBLIC_OVERVIEW_USER_ID = savedOverride;
  });

  it("resolves the owner by username and honors PUBLIC_OVERVIEW_USER_ID", () => {
    insertUser(OWNER_ID, "Aviationsminute");
    insertUser(OTHER_ID, "SomeoneElse");
    delete process.env.PUBLIC_OVERVIEW_USER_ID;
    expect(resolvePublicOverviewUserId()).toBe(OWNER_ID);
    process.env.PUBLIC_OVERVIEW_USER_ID = OTHER_ID;
    expect(resolvePublicOverviewUserId()).toBe(OTHER_ID);
    process.env.PUBLIC_OVERVIEW_USER_ID = "missing-id";
    expect(resolvePublicOverviewUserId()).toBeNull();
  });

  it("returns the same combined lifetime totals the overview page would show", async () => {
    seedOwnerCaches();
    globalThis.fetch = async () => {
      throw new Error("public overview must not call platform APIs");
    };

    const response = await GET(new Request("http://localhost/api/public/overview?period=lifetime"));
    expect(response.status).toBe(200);
    expect(response.headers.get("Access-Control-Allow-Origin")).toBe("*");
    expect(response.headers.get("Cache-Control")).toBe("public, max-age=60");
    const body = (await response.json()) as Record<string, unknown>;
    expect(Object.keys(body).sort()).toEqual(["comments", "fetchedAt", "interactions", "likes", "period", "reach", "views"]);
    expect(body).toEqual({
      period: "lifetime",
      views: 177,
      reach: 40,
      likes: 28,
      comments: 19,
      interactions: 11,
      fetchedAt: "2026-12-21T15:19:00.000Z",
    });
  });

  it("defaults a missing period to lifetime and supports month", async () => {
    seedOwnerCaches();
    writeYouTubeAnalyticsCache(
      OWNER_ID,
      "month",
      youtubeCache({ views: 9, likes: 1, comments: 1, shares: 1 }),
      FETCHED_AT,
    );

    const lifetime = await GET(new Request("http://localhost/api/public/overview"));
    expect(((await lifetime.json()) as { period: string; views: number }).period).toBe("lifetime");

    const month = await GET(new Request("http://localhost/api/public/overview?period=month"));
    const body = (await month.json()) as { period: string; views: number | null };
    expect(body.period).toBe("month");
    // TikTok and X caches only include 2020 posts, which fall outside the month window.
    expect(body.views).toBe(9 + 0 + 0 + 50);
  });

  it("returns last saved numbers after the cache interval", async () => {
    seedOwnerCaches({ fetchedAt: Date.now() - 7 * 60 * 60 * 1000 });
    const stale = loadPublicOverview("lifetime");
    expect(stale?.views).toBe(177);
    const response = await GET(new Request("http://localhost/api/public/overview?period=lifetime"));
    expect(response.status).toBe(200);
  });

  it("returns 503 instead of zeros when the owner or caches are missing", async () => {
    const missingOwner = await GET(new Request("http://localhost/api/public/overview"));
    expect(missingOwner.status).toBe(503);
    expect(await missingOwner.json()).toEqual({ error: "Overview totals are unavailable." });

    insertUser(OWNER_ID, "Aviationsminute");
    const missingCache = await GET(new Request("http://localhost/api/public/overview"));
    expect(missingCache.status).toBe(503);
    const body = (await missingCache.json()) as { views?: unknown };
    expect(body.views).toBeUndefined();
  });

  it("keeps unavailable metrics as null and ignores another account's cache", async () => {
    seedOwnerCaches({ instagram: false });
    insertUser(OTHER_ID, "SomeoneElse");
    seedPlatformCaches(OTHER_ID, FETCHED_AT, { youtubeViews: 9999 });

    const overview = loadPublicOverview("lifetime");
    expect(overview).toMatchObject({
      views: 127,
      reach: null,
      likes: 22,
      comments: 17,
      interactions: 6,
    });
  });

  it("does not require login cookies and answers CORS preflight", async () => {
    seedOwnerCaches();
    const response = await GET(
      new Request("http://localhost/api/public/overview?period=lifetime", {
        headers: { cookie: "diwan_user=not-a-session" },
      }),
    );
    expect(response.status).toBe(200);

    const preflight = await OPTIONS();
    expect(preflight.status).toBe(204);
    expect(preflight.headers.get("Access-Control-Allow-Origin")).toBe("*");
    expect(preflight.headers.get("Access-Control-Allow-Methods")).toContain("GET");
  });
});

function insertUser(id: string, displayName: string): void {
  getDb()
    .prepare("INSERT INTO users (id, display_name, password_hash, created_at) VALUES (?, ?, ?, ?)")
    .run(id, displayName, "unused", Date.now());
}

function seedOwnerCaches(options?: { fetchedAt?: number; instagram?: boolean }): void {
  insertUser(OWNER_ID, "Aviationsminute");
  seedPlatformCaches(OWNER_ID, options?.fetchedAt ?? FETCHED_AT, { instagram: options?.instagram !== false });
}

function seedPlatformCaches(
  userId: string,
  fetchedAt: number,
  options?: { instagram?: boolean; youtubeViews?: number },
): void {
  saveCredentials();
  saveTokens(userId, "youtube", token(YOUTUBE_SCOPES));
  saveTokens(userId, "tiktok", { ...token("video.list"), openId: "tt-open" });
  saveTokens(userId, "x", token("tweet.read"));
  saveTokens(userId, "instagram", { ...token(INSTAGRAM_INSIGHTS_SCOPE), openId: "ig-1" });

  writeYouTubeAnalyticsCache(
    userId,
    "lifetime",
    youtubeCache({ views: options?.youtubeViews ?? 100, likes: 10, comments: 5, shares: 2 }),
    fetchedAt,
  );
  writeVideoCache(
    userId,
    "tt-open",
    {
      videos: [
        {
          id: "v1",
          createTime: "2020-01-02T00:00:00.000Z",
          viewCount: 20,
          likeCount: 4,
          commentCount: 3,
          shareCount: 1,
        },
      ],
      incomplete: false,
      span: "lifetime",
      oldest: "2020-01-02",
    },
    fetchedAt,
  );
  writePostCache(
    userId,
    "x-1",
    {
      posts: [
        {
          id: "p1",
          text: "hello",
          createdAt: "2020-01-03T00:00:00.000Z",
          impressionCount: 7,
          likeCount: 8,
          replyCount: 9,
          repostCount: 1,
          quoteCount: 0,
          bookmarkCount: 2,
        },
      ],
      incomplete: false,
      span: "lifetime",
      oldest: "2020-01-03",
    },
    fetchedAt,
  );
  if (options?.instagram === false) return;
  writeInstagramCache(
    userId,
    "ig-1",
    "media:lifetime",
    { posts: [], incomplete: false, insightsIssue: null, span: "lifetime", oldest: "2020-01-04" },
    fetchedAt,
  );
  writeInstagramCache(
    userId,
    "ig-1",
    "media",
    { posts: [], incomplete: false, insightsIssue: null, span: "year", oldest: "2026-01-04" },
    fetchedAt,
  );
  writeInstagramCache(
    userId,
    "ig-1",
    "account:lifetime",
    {
      totals: { views: 50, reach: 40, likes: 6, comments: 2, shares: 1, saves: 4 },
      failed: {},
      reachDaily: null,
      reachIssue: null,
      follows: null,
      followsIssue: null,
      chunks: 1,
      coveredStart: "2024-12-21",
      lookbackLimited: true,
    },
    fetchedAt,
  );
  writeInstagramCache(
    userId,
    "ig-1",
    "account:month",
    {
      totals: { views: 50, reach: 40, likes: 6, comments: 2, shares: 1, saves: 4 },
      failed: {},
      reachDaily: null,
      reachIssue: null,
      follows: null,
      followsIssue: null,
      chunks: 1,
      coveredStart: "2026-11-21",
      lookbackLimited: false,
    },
    fetchedAt,
  );
}

function saveCredentials(): void {
  upsertCredentials("youtube", { clientId: "google-client", clientSecret: "google-secret" }, youtubeMeta.credentialFields);
  upsertCredentials("tiktok", { clientKey: "tiktok-key", clientSecret: "tiktok-secret" }, tiktokMeta.credentialFields);
  upsertCredentials("x", { clientId: "x-client", clientSecret: "x-secret" }, xMeta.credentialFields);
  upsertCredentials(
    "instagram",
    { clientId: "ig-client", clientSecret: "ig-secret" },
    instagramMeta.credentialFields,
  );
}

function youtubeCache(summary: { views: number; likes: number; comments: number; shares: number }) {
  return {
    range: { startDate: "2020-01-01", endDate: "2026-12-21" },
    days: [],
    summary: {
      ...summary,
      subscribersGained: 0,
      subscribersLost: 0,
      subscribersNet: 0,
    },
    coverage: null,
    granularity: "month" as const,
  };
}

function token(scope: string) {
  return {
    accessToken: "access",
    refreshToken: "refresh",
    expiresAt: Date.now() + 60 * 60 * 1000,
    scope,
    tokenType: "Bearer",
  };
}
