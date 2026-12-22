import { describe, expect, it } from "vitest";
import {
  analyticsReportUrl,
  bucketByMonth,
  fillMonths,
  isoToUtcDay,
  parseAnalyticsPeriod,
  parseAnalyticsReport,
  periodRange,
  summarizeDays,
} from "@/lib/providers/youtube/analytics";
import { collectVideoStats, TIKTOK_LIFETIME_PAGE_CAP } from "@/lib/providers/tiktok/analytics";
import { fetchAccountInsights, insightWindows, instagramInsightsStart, isInsightLookbackError } from "@/lib/providers/instagram/analytics";
import { InstagramApiError } from "@/lib/providers/instagram/api";
import { collectPosts, X_TIMELINE_PAGE_CAP } from "@/lib/providers/x/analytics";

describe("all-time period", () => {
  const now = new Date("2026-06-15T12:00:00.000Z");

  it("parses منذ الإنشاء and keeps the shorter periods", () => {
    expect(parseAnalyticsPeriod("lifetime")).toBe("lifetime");
    expect(parseAnalyticsPeriod("year")).toBe("year");
    expect(parseAnalyticsPeriod(undefined)).toBe("month");
    expect(periodRange("month", now)).toEqual({ startDate: "2026-05-15", endDate: "2026-06-15" });
    expect(periodRange("quarter", now).startDate).toBe("2026-03-15");
    expect(periodRange("year", now).startDate).toBe("2025-06-15");
  });

  it("uses the real start date for lifetime and does not invent one", () => {
    expect(periodRange("lifetime", now, "2014-05-02T08:00:00.000Z")).toEqual({
      startDate: "2014-05-02",
      endDate: "2026-06-15",
    });
    expect(periodRange("lifetime", now, null)).toEqual({ startDate: "2026-06-15", endDate: "2026-06-15" });
    expect(isoToUtcDay("2019-11-03T23:30:00.000Z")).toBe("2019-11-03");
  });

  it("asks YouTube Analytics for daily rows from the channel creation day", () => {
    const range = periodRange("lifetime", now, "2012-01-20");
    const url = new URL(analyticsReportUrl(range, "day"));
    expect(url.searchParams.get("startDate")).toBe("2012-01-20");
    expect(url.searchParams.get("endDate")).toBe("2026-06-15");
    expect(url.searchParams.get("dimensions")).toBe("day");
    const days = parseAnalyticsReport({
      columnHeaders: [{ name: "day" }, { name: "views" }, { name: "likes" }],
      rows: [
        ["2012-02-01", 10, 1],
        ["2012-01-20", 4, 0],
      ],
    });
    expect(days.map((day) => day.day)).toEqual(["2012-01-20", "2012-02-01"]);
    expect(summarizeDays(days, range).views).toBe(14);
  });

  it("buckets long series by month", () => {
    const bucketed = bucketByMonth(
      [
        { day: "2024-01-02", views: 2, likes: 1 },
        { day: "2024-01-20", views: 3, likes: 1 },
        { day: "2024-02-01", views: 5, likes: 0 },
      ],
      ["views", "likes"],
    );
    const filled = fillMonths(bucketed, "2024-01-02", "2024-03-01", (month) => ({ day: month, views: 0, likes: 0 }));
    expect(filled).toEqual([
      { day: "2024-01", views: 5, likes: 2 },
      { day: "2024-02", views: 5, likes: 0 },
      { day: "2024-03", views: 0, likes: 0 },
    ]);
  });
});

describe("platform history limits", () => {
  it("pages TikTok until the list ends and records the oldest video", async () => {
    const calls: number[] = [];
    const fetched = await collectVideoStats({
      accessToken: "token",
      cutoff: null,
      pageCap: TIKTOK_LIFETIME_PAGE_CAP,
      span: "lifetime",
      fetchImpl: async (_url, init) => {
        const body = JSON.parse(String(init?.body)) as { cursor?: number };
        calls.push(body.cursor ?? 0);
        const page = body.cursor ?? 0;
        if (page === 0) {
          return json({
            data: {
              videos: [{ id: "new", create_time: 1_700_000_000, view_count: 3 }],
              cursor: 20,
              has_more: true,
            },
            error: { code: "ok" },
          });
        }
        return json({
          data: {
            videos: [{ id: "old", create_time: 1_600_000_000, view_count: 8 }],
            cursor: 40,
            has_more: false,
          },
          error: { code: "ok" },
        });
      },
    });
    expect(calls).toEqual([0, 20]);
    expect(fetched.incomplete).toBe(false);
    expect(fetched.span).toBe("lifetime");
    expect(fetched.videos).toHaveLength(2);
    expect(fetched.oldest).toBe("2020-09-13");
  });

  it("stops the X timeline at 3200 posts and marks the coverage incomplete", async () => {
    let page = 0;
    const fetched = await collectPosts({
      accessToken: "token",
      userId: "42",
      startTime: "2018-01-01T00:00:00.000Z",
      pageCap: X_TIMELINE_PAGE_CAP,
      span: "lifetime",
      fetchImpl: async (input) => {
        const url = new URL(String(input));
        expect(url.searchParams.get("start_time")).toBe("2018-01-01T00:00:00.000Z");
        page += 1;
        return json({
          data: [{ id: `t-${page}`, text: "x", created_at: `2020-01-${String(page).padStart(2, "0")}T00:00:00.000Z`, public_metrics: { impression_count: 1 } }],
          meta: { next_token: "more" },
        });
      },
    });
    expect(page).toBe(X_TIMELINE_PAGE_CAP);
    expect(fetched.incomplete).toBe(true);
    expect(fetched.posts).toHaveLength(X_TIMELINE_PAGE_CAP);
  });

  it("chunks a two-year Instagram window and skips windows Meta rejects as too old", async () => {
    const now = new Date("2026-06-15T00:00:00.000Z");
    const start = instagramInsightsStart(now);
    const windows = insightWindows({ startDate: start, endDate: "2026-06-15" }, now);
    expect(windows.length).toBeGreaterThan(20);
    for (const window of windows) expect(window.until - window.since).toBeLessThanOrEqual(29 * 86_400);

    const account = await fetchAccountInsights({
      ctx: { accessToken: "token", unified: false },
      igUserId: "17841477653344396",
      range: { startDate: start, endDate: "2026-06-15" },
      now,
      fetchImpl: async (input) => {
        const url = new URL(String(input));
        const since = Number(url.searchParams.get("since"));
        if (since < Math.floor(Date.parse("2025-06-15T00:00:00.000Z") / 1000)) {
          return json({ error: { message: "The since param is only available for the last 2 years", type: "OAuthException", code: 100 } }, 400);
        }
        const metric = url.searchParams.get("metric") ?? "views";
        if (url.searchParams.get("metric_type") === "time_series") return json({ data: [] });
        if (metric === "follows_and_unfollows") {
          return json({
            data: [{ name: metric, total_value: { value: 0, breakdowns: [] } }],
          });
        }
        return json({ data: [{ name: metric.split(",")[0], total_value: { value: 2 } }] });
      },
    });
    expect(account.lookbackLimited).toBe(true);
    expect(account.coveredStart && account.coveredStart >= "2025-06-15").toBe(true);
    expect(account.totals.views).toBeGreaterThan(0);
    expect(isInsightLookbackError(new InstagramApiError(400, 100, null, "OAuthException", "since is invalid"))).toBe(true);
  });
});

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
}
