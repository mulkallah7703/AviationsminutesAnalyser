import { afterEach, describe, expect, it } from "vitest";
import { getDb } from "@/lib/db";
import { freshRequested, refreshIntervalMs } from "@/lib/refresh/interval";
import { claimRefreshSlot } from "@/lib/refresh/lock";
import { runAnalyticsRefresh, runScheduledRefresh } from "@/lib/refresh/run";
import { resetSchedulerForTests, startAnalyticsScheduler } from "@/lib/refresh/scheduler";
import { refreshConnection } from "@/lib/refresh/tokens";
import { readVideoCache, writeVideoCache } from "@/lib/providers/tiktok/cache";
import { youtubeMeta, YOUTUBE_SCOPES } from "@/lib/providers/youtube/config";
import { readTokens, saveTokens, upsertCredentials } from "@/lib/store";
import { useTempDataDir } from "@/test/temp-data";

describe("refresh interval", () => {
  const saved = process.env.ANALYTICS_REFRESH_INTERVAL_MS;

  afterEach(() => {
    if (saved === undefined) delete process.env.ANALYTICS_REFRESH_INTERVAL_MS;
    else process.env.ANALYTICS_REFRESH_INTERVAL_MS = saved;
  });

  it("defaults to 6 hours and ignores a too-small value", () => {
    delete process.env.ANALYTICS_REFRESH_INTERVAL_MS;
    expect(refreshIntervalMs()).toBe(6 * 60 * 60 * 1000);
    process.env.ANALYTICS_REFRESH_INTERVAL_MS = "1000";
    expect(refreshIntervalMs()).toBe(6 * 60 * 60 * 1000);
    process.env.ANALYTICS_REFRESH_INTERVAL_MS = "120000";
    expect(refreshIntervalMs()).toBe(120_000);
    const now = 1_000_000;
    expect(freshRequested(String(now - 1_000), now)).toBe(true);
    expect(freshRequested(String(now - 10 * 60_000), now)).toBe(false);
  });
});

describe("background refresh", () => {
  useTempDataDir();

  afterEach(() => {
    resetSchedulerForTests();
  });

  it("leases a single run per interval", () => {
    const now = 1_700_000_000_000;
    const interval = 6 * 60 * 60 * 1000;
    expect(claimRefreshSlot(now, interval)).toBe(true);
    expect(claimRefreshSlot(now + 1_000, interval)).toBe(false);
    expect(claimRefreshSlot(now + interval, interval)).toBe(true);
  });

  it("refreshes every connected account and keeps going when one fails", async () => {
    saveTokens("user-a", "youtube", token());
    saveTokens("user-a", "tiktok", token());
    const seen: string[] = [];
    const result = await runAnalyticsRefresh({
      refreshPlatform: async (_userId, platform) => {
        seen.push(platform);
        if (platform === "youtube") throw new Error("youtube down");
      },
    });
    expect(seen.sort()).toEqual(["tiktok", "youtube"]);
    expect(result).toEqual({ ok: 1, failed: 1 });
  });

  it("does not throw when the refresh itself fails", async () => {
    const status = await runScheduledRefresh({
      now: 10,
      intervalMs: 60_000,
      run: async () => {
        throw new Error("boom");
      },
    });
    expect(status).toBe("failed");
    expect(await runScheduledRefresh({ now: 11, intervalMs: 60_000, run: async () => undefined })).toBe("skipped");
  });

  it("starts only one timer in the process", async () => {
    let runs = 0;
    process.env.ANALYTICS_REFRESH_INTERVAL_MS = String(60 * 60 * 1000);
    startAnalyticsScheduler({ delayMs: 15, run: async () => { runs += 1; } });
    startAnalyticsScheduler({ delayMs: 15, run: async () => { runs += 1; } });
    await new Promise((resolve) => setTimeout(resolve, 40));
    expect(runs).toBe(1);
  });

  it("persists a rotated Google refresh token", async () => {
    const saved = upsertCredentials(
      "youtube",
      { clientId: "google-client", clientSecret: "google-secret" },
      youtubeMeta.credentialFields,
    );
    expect(saved.ok).toBe(true);
    saveTokens("user-a", "youtube", { ...token(), refreshToken: "refresh-old", expiresAt: Date.now() - 5_000 });
    await refreshConnection({
      userId: "user-a",
      platform: "youtube",
      fetchImpl: async () =>
        json({
          access_token: "access-new",
          refresh_token: "refresh-new",
          expires_in: 3600,
          scope: YOUTUBE_SCOPES,
          token_type: "Bearer",
        }),
    });
    const stored = readTokens("user-a", "youtube");
    expect(stored?.accessToken).toBe("access-new");
    expect(stored?.refreshToken).toBe("refresh-new");
  });

  it("reads legacy plaintext caches and writes encrypted payloads", () => {
    getDb()
      .prepare(
        `INSERT INTO tiktok_video_cache (user_id, open_id, payload, fetched_at) VALUES (?, ?, ?, ?)`,
      )
      .run("user-a", "open-1", JSON.stringify({ videos: [{ id: "v", createTime: "2020-01-02T00:00:00.000Z", viewCount: 1, likeCount: 0, commentCount: 0, shareCount: 0 }], incomplete: false }), Date.now());
    expect(readVideoCache("user-a", "open-1", Date.now())?.videos[0]?.id).toBe("v");

    writeVideoCache(
      "user-a",
      "open-1",
      { videos: [], incomplete: false, span: "lifetime", oldest: null },
      Date.now(),
    );
    const row = getDb()
      .prepare("SELECT payload FROM tiktok_video_cache WHERE user_id = ? AND open_id = ?")
      .get("user-a", "open-1") as { payload: string };
    expect(row.payload.startsWith("{")).toBe(false);
    expect(readVideoCache("user-a", "open-1", Date.now())?.span).toBe("lifetime");
  });
});

function token() {
  return {
    accessToken: "access",
    refreshToken: "refresh",
    expiresAt: Date.now() + 60 * 60 * 1000,
    scope: YOUTUBE_SCOPES,
    tokenType: "Bearer",
  };
}

function json(body: unknown) {
  return new Response(JSON.stringify(body), { status: 200, headers: { "Content-Type": "application/json" } });
}
