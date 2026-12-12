import { describe, expect, it } from "vitest";
import { previewInstagramSummary, type InstagramTotals, type MetricTotal } from "@/lib/providers/instagram/analytics";
import { previewLinkedInSummary } from "@/lib/providers/linkedin/preview";
import { previewTikTokSummary } from "@/lib/providers/tiktok/analytics";
import { previewXSummary } from "@/lib/providers/x/analytics";
import { previewAnalyticsForPeriod, summarizeDays, type AnalyticsSummary } from "@/lib/providers/youtube/analytics";
import { loadOverview } from "@/lib/overview/load";
import {
  combineTotals,
  instagramSlice,
  linkedInPreviewSlice,
  tiktokSlice,
  xSlice,
  youtubeSlice,
  type PlatformSlice,
} from "@/lib/overview/totals";

const now = new Date("2026-06-15T12:00:00.000Z");

describe("combined totals", () => {
  it("sums views, reach, likes, comments, and other interactions across live platforms", () => {
    const totals = combineTotals([
      youtubeSlice(youtubeSummary({ views: 10, likes: 1, comments: 2, shares: 3, subscribersGained: 500, subscribersLost: 40 })),
      tiktokSlice({ views: 20, likes: 4, comments: 5, shares: 6, videoCount: 9 }),
      xSlice({ views: 7, likes: 8, comments: 9, shares: 1, bookmarks: 2, postCount: 11 }),
      instagramSlice(
        ig({
          views: 100,
          reach: 50,
          likes: 3,
          comments: 4,
          shares: 5,
          saves: 6,
          interactions: 999,
          engaged: 888,
        }),
      ),
    ]);

    expect(totals).toEqual({
      views: 137,
      reach: 50,
      likes: 16,
      comments: 20,
      interactions: 23,
    });
  });

  it("keeps views, reach, likes, and comments out of إجمالي التفاعل", () => {
    const youtube = youtubeSlice(
      youtubeSummary({ views: 1000, likes: 1000, comments: 1000, shares: 3, subscribersGained: 400, subscribersLost: 50 }),
    );
    const tiktok = tiktokSlice({ views: 1000, likes: 1000, comments: 1000, shares: 4, videoCount: 80 });
    const x = xSlice({ views: 1000, likes: 1000, comments: 1000, shares: 5, bookmarks: 6, postCount: 70 });
    const instagram = instagramSlice(
      ig({
        views: 1000,
        reach: 1000,
        likes: 1000,
        comments: 1000,
        shares: 2,
        saves: 1,
        interactions: 4000,
        engaged: 300,
      }),
    );

    expect(youtube.interactions).toBe(3);
    expect(tiktok.interactions).toBe(4);
    expect(x.interactions).toBe(11);
    expect(instagram.interactions).toBe(3);
    expect(combineTotals([youtube, tiktok, x, instagram]).interactions).toBe(21);
    expect(combineTotals([youtube, tiktok, x, instagram]).views).toBe(4000);
    expect(combineTotals([youtube, tiktok, x, instagram]).reach).toBe(1000);
  });

  it("skips metrics a platform does not report instead of treating them as zero", () => {
    const partial = combineTotals([
      youtubeSlice(youtubeSummary({ views: 8, likes: 1, comments: 1, shares: 1 })),
      tiktokSlice({ views: 2, likes: 1, comments: 0, shares: 0, videoCount: 1 }),
      xSlice({ views: 4, likes: 0, comments: 1, shares: 0, bookmarks: 0, postCount: 1 }),
      instagramSlice(ig({ likes: 5, comments: null, views: null, reach: null, shares: null, saves: null, interactions: 40 })),
    ]);
    expect(partial.views).toBe(14);
    expect(partial.reach).toBeNull();
    expect(partial.likes).toBe(7);
    expect(partial.comments).toBe(2);
    expect(partial.interactions).toBe(1);

    const withReach = combineTotals([
      ...[youtubeSlice(youtubeSummary({ views: 1, likes: 0, comments: 0, shares: 0 }))],
      instagramSlice(ig({ reach: 12, shares: null, saves: 4 })),
    ]);
    expect(withReach.reach).toBe(12);
    expect(withReach.interactions).toBe(4);
  });

  it("counts a reported zero and ignores non-finite values", () => {
    expect(
      combineTotals([
        youtubeSlice(youtubeSummary({ views: 0, likes: 0, comments: 0, shares: 0 })),
        tiktokSlice({ views: Number.NaN, likes: Number.POSITIVE_INFINITY, comments: 2, shares: 0, videoCount: 0 }),
      ]),
    ).toEqual({
      views: 0,
      reach: null,
      likes: 0,
      comments: 2,
      interactions: 0,
    });
  });

  it("drops disconnected, hidden, and preview or mock slices", () => {
    const live = youtubeSlice(youtubeSummary({ views: 15, likes: 2, comments: 1, shares: 4 }));
    const disconnected = youtubeSlice(youtubeSummary({ views: 900, likes: 80, comments: 70, shares: 60 }), {
      connected: false,
      visible: true,
      source: "live",
    });
    const hidden = tiktokSlice(
      { views: 400, likes: 40, comments: 30, shares: 20, videoCount: 3 },
      { connected: true, visible: false, source: "live" },
    );
    const linkedin = linkedInPreviewSlice(previewLinkedInSummary(now, "month"));
    const youtubePreview = youtubeSlice(summarizeDays(previewAnalyticsForPeriod(now, "month")), {
      connected: true,
      visible: true,
      source: "preview",
    });
    const tiktokPreview = tiktokSlice(previewTikTokSummary(now, "quarter").totals, {
      connected: true,
      visible: true,
      source: "preview",
    });
    const xPreview = xSlice(previewXSummary(now, "year").totals, {
      connected: true,
      visible: true,
      source: "preview",
    });
    const instagramPreview = instagramSlice(previewInstagramSummary(now, "lifetime").totals, {
      connected: true,
      visible: true,
      source: "preview",
    });

    expect(linkedin.source).toBe("preview");
    expect(linkedin.views).toBeGreaterThan(0);
    expect(youtubePreview.views).toBeGreaterThan(0);
    expect(tiktokPreview.views).toBeGreaterThan(0);
    expect(xPreview.views).toBeGreaterThan(0);
    expect(instagramPreview.views).toBeGreaterThan(0);

    expect(
      combineTotals([live, disconnected, hidden, linkedin, youtubePreview, tiktokPreview, xPreview, instagramPreview]),
    ).toEqual({
      views: 15,
      reach: null,
      likes: 2,
      comments: 1,
      interactions: 4,
    });
  });

  it("does not invent totals when nobody is signed in", async () => {
    await expect(loadOverview({ userId: null, period: "lifetime", bypassCache: true })).resolves.toEqual({
      totals: { views: null, reach: null, likes: null, comments: null, interactions: null },
      fetchedAt: null,
    });
  });

  it("returns nulls when every slice is excluded", () => {
    const mock: PlatformSlice = {
      platform: "linkedin",
      connected: true,
      visible: true,
      source: "preview",
      views: 10,
      reach: 10,
      likes: 10,
      comments: 10,
      interactions: 10,
    };
    expect(combineTotals([mock, { ...mock, connected: false, source: "live" }, { ...mock, visible: false, source: "live" }])).toEqual({
      views: null,
      reach: null,
      likes: null,
      comments: null,
      interactions: null,
    });
  });
});

function youtubeSummary(partial: Partial<AnalyticsSummary> & Pick<AnalyticsSummary, "views" | "likes" | "comments" | "shares">): AnalyticsSummary {
  return {
    subscribersGained: 0,
    subscribersLost: 0,
    subscribersNet: 0,
    ...partial,
  };
}

function ig(partial: Partial<Record<keyof InstagramTotals, number | null>>): InstagramTotals {
  const metricOf = (value: number | null | undefined): MetricTotal =>
    typeof value === "number" ? { value, source: "account" } : null;
  return {
    views: metricOf(partial.views),
    reach: metricOf(partial.reach),
    likes: metricOf(partial.likes),
    comments: metricOf(partial.comments),
    shares: metricOf(partial.shares),
    saves: metricOf(partial.saves),
    interactions: metricOf(partial.interactions),
    engaged: metricOf(partial.engaged),
  };
}
