import { describe, expect, it } from "vitest";
import {
  ANALYTICS_METRICS,
  bucketByMonth,
  fetchYouTubeAnalytics,
  parseAnalyticsReport,
  periodRange,
  summarizeDays,
} from "@/lib/providers/youtube/analytics";
import { YouTubeApiError } from "@/lib/providers/youtube/api";

const METRIC_HEADERS = ANALYTICS_METRICS.map((name) => ({ name }));

describe("YouTube lifetime analytics", () => {
  const now = new Date("2026-12-22T12:00:00.000Z");

  it("queries daily rows from the channel creation day through today", async () => {
    const calls: string[] = [];
    const report = await fetchYouTubeAnalytics({
      accessToken: "token",
      period: "lifetime",
      publishedAt: "2021-05-17T08:00:00.000Z",
      now,
      fetchImpl: async (input) => {
        calls.push(String(input));
        return json(dailyReport([["2021-05-17", 4, 1, 0, 0, 1, 0]]));
      },
    });

    expect(calls).toHaveLength(1);
    const url = new URL(calls[0] ?? "");
    expect(url.origin + url.pathname).toBe("https://youtubeanalytics.googleapis.com/v2/reports");
    expect(url.searchParams.get("ids")).toBe("channel==MINE");
    expect(url.searchParams.get("startDate")).toBe("2021-05-17");
    expect(url.searchParams.get("endDate")).toBe("2026-12-22");
    expect(url.searchParams.get("dimensions")).toBe("day");
    expect(url.searchParams.get("sort")).toBe("day");
    expect(url.searchParams.get("metrics")).toBe(ANALYTICS_METRICS.join(","));
    expect(report.range).toEqual({ startDate: "2021-05-17", endDate: "2026-12-22" });
    expect(report.granularity).toBe("month");
  });

  it("keeps the year period on daily rows", async () => {
    const calls: string[] = [];
    const report = await fetchYouTubeAnalytics({
      accessToken: "token",
      period: "year",
      now,
      fetchImpl: async (input) => {
        calls.push(String(input));
        return json(
          dailyReport([
            ["2025-12-22", 10, 2, 1, 1, 3, 1],
            ["2026-12-22", 7, 1, 0, 0, 1, 0],
          ]),
        );
      },
    });

    const url = new URL(calls[0] ?? "");
    expect(url.searchParams.get("dimensions")).toBe("day");
    expect(url.searchParams.get("startDate")).toBe(periodRange("year", now).startDate);
    expect(url.searchParams.get("endDate")).toBe("2026-12-22");
    expect(report.granularity).toBe("day");
    expect(report.days.map((day) => day.day)).toEqual(["2025-12-22", "2026-12-22"]);
    expect(report.summary.views).toBe(17);
  });

  it("buckets mid-month creation and the current partial month", async () => {
    const report = await fetchYouTubeAnalytics({
      accessToken: "token",
      period: "lifetime",
      publishedAt: "2021-05-17",
      now,
      fetchImpl: async () =>
        json(
          dailyReport([
            ["2021-05-17", 5, 1, 1, 0, 2, 0],
            ["2021-05-31", 7, 2, 0, 1, 1, 1],
            ["2021-06-01", 3, 0, 0, 0, 0, 0],
            ["2026-12-01", 11, 3, 2, 1, 4, 1],
            ["2026-12-20", 9, 1, 1, 0, 1, 0],
          ]),
        ),
    });

    expect(report.days).toEqual([
      day("2021-05", 12, 3, 1, 1, 3, 1),
      day("2021-06", 3, 0, 0, 0, 0, 0),
      day("2026-12", 20, 4, 3, 1, 5, 1),
    ]);
    expect(report.summary).toEqual({
      views: 35,
      likes: 7,
      comments: 4,
      shares: 2,
      subscribersGained: 8,
      subscribersLost: 2,
      subscribersNet: 6,
    });
    expect(report.coverage).toEqual({
      earliest: "2021-05",
      textAr: "منذ إنشاء القناة في 2021-05-17. الرسم شهري لأن المدى طويل.",
    });
  });

  it("covers a multi-year channel without dropping interior months", async () => {
    const rows: Array<[string, number, number, number, number, number, number]> = [];
    let views = 0;
    for (let year = 2012; year <= 2026; year += 1) {
      for (let month = 1; month <= 12; month += 1) {
        if (year === 2012 && month === 1) {
          rows.push(["2012-01-20", 2, 1, 0, 0, 1, 0]);
          views += 2;
          continue;
        }
        if (year === 2026 && month === 12) {
          rows.push(["2026-12-22", 4, 1, 1, 0, 1, 0]);
          views += 4;
          continue;
        }
        const stamp = `${year}-${String(month).padStart(2, "0")}-15`;
        rows.push([stamp, 1, 0, 0, 0, 0, 0]);
        views += 1;
      }
    }

    const report = await fetchYouTubeAnalytics({
      accessToken: "token",
      period: "lifetime",
      publishedAt: "2012-01-20T00:00:00.000Z",
      now,
      fetchImpl: async (input) => {
        const url = new URL(String(input));
        expect(url.searchParams.get("startDate")).toBe("2012-01-20");
        expect(url.searchParams.get("endDate")).toBe("2026-12-22");
        expect(url.searchParams.get("dimensions")).toBe("day");
        return json(dailyReport(rows));
      },
    });

    expect(report.days).toHaveLength(12 * 14 + 12);
    expect(report.days[0]).toEqual(day("2012-01", 2, 1, 0, 0, 1, 0));
    expect(report.days.at(-1)).toEqual(day("2026-12", 4, 1, 1, 0, 1, 0));
    expect(report.summary.views).toBe(views);
    expect(report.range).toEqual({ startDate: "2012-01-20", endDate: "2026-12-22" });
    expect(report.granularity).toBe("month");
  });

  it("returns one monthly point for a channel created this month", async () => {
    const report = await fetchYouTubeAnalytics({
      accessToken: "token",
      period: "lifetime",
      publishedAt: "2026-12-10T15:00:00.000Z",
      now,
      fetchImpl: async (input) => {
        const url = new URL(String(input));
        expect(url.searchParams.get("startDate")).toBe("2026-12-10");
        expect(url.searchParams.get("endDate")).toBe("2026-12-22");
        expect(url.searchParams.get("dimensions")).toBe("day");
        return json(
          dailyReport([
            ["2026-12-10", 6, 2, 1, 0, 3, 0],
            ["2026-12-22", 8, 1, 0, 1, 1, 1],
          ]),
        );
      },
    });

    expect(report.days).toEqual([day("2026-12", 14, 3, 1, 1, 4, 1)]);
    expect(report.summary.views).toBe(14);
    expect(report.summary.subscribersNet).toBe(3);
    expect(report.coverage?.earliest).toBe("2026-12");
    expect(report.range).toEqual({ startDate: "2026-12-10", endDate: "2026-12-22" });
  });

  it("parses daily reports and monthly reports, then sums the same totals", () => {
    const daily = parseAnalyticsReport(
      dailyReport([
        ["2024-01-02", 2, 1, 0, 0, 1, 0],
        ["2024-01-20", 3, 1, 1, 0, 0, 1],
        ["2024-02-01", 5, 0, 0, 1, 2, 0],
      ]),
    );
    const monthly = bucketByMonth(daily, [
      "views",
      "likes",
      "comments",
      "shares",
      "subscribersGained",
      "subscribersLost",
    ]);
    const range = { startDate: "2024-01-02", endDate: "2024-02-01" };
    expect(monthly.map((row) => row.day)).toEqual(["2024-01", "2024-02"]);
    expect(summarizeDays(daily, range)).toEqual(summarizeDays(monthly, range));
    expect(summarizeDays(monthly, range).views).toBe(10);
  });

  it("still parses a month-dimension payload", () => {
    const days = parseAnalyticsReport({
      columnHeaders: [{ name: "month" }, { name: "views" }, { name: "likes" }],
      rows: [
        ["2012-02", 10, 1],
        ["2012-01", 4, 0],
      ],
    });
    expect(days.map((row) => row.day)).toEqual(["2012-01", "2012-02"]);
  });

  it("rejects lifetime when the channel creation date is missing", async () => {
    await expect(
      fetchYouTubeAnalytics({
        accessToken: "token",
        period: "lifetime",
        publishedAt: null,
        now,
        fetchImpl: async () => json(dailyReport([])),
      }),
    ).rejects.toMatchObject({ status: 0, reason: "channel_created_unknown" });
  });

  it("surfaces an Analytics API rejection", async () => {
    await expect(
      fetchYouTubeAnalytics({
        accessToken: "token",
        period: "lifetime",
        publishedAt: "2021-05-17",
        now,
        fetchImpl: async () =>
          json(
            {
              error: {
                code: 400,
                message: "The query is not supported.",
                errors: [{ reason: "badRequest" }],
              },
            },
            400,
          ),
      }),
    ).rejects.toBeInstanceOf(YouTubeApiError);
  });
});

function dailyReport(rows: Array<[string, number, number, number, number, number, number]>) {
  return {
    columnHeaders: [{ name: "day" }, ...METRIC_HEADERS],
    rows,
  };
}

function day(
  stamp: string,
  views: number,
  likes: number,
  comments: number,
  shares: number,
  subscribersGained: number,
  subscribersLost: number,
) {
  return { day: stamp, views, likes, comments, shares, subscribersGained, subscribersLost };
}

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
}
