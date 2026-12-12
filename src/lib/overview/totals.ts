import type { InstagramTotals, MetricTotal } from "@/lib/providers/instagram/analytics";
import type { LinkedInPreviewSummary } from "@/lib/providers/linkedin/preview";
import type { TikTokPeriodTotals } from "@/lib/providers/tiktok/analytics";
import type { PlatformId } from "@/lib/providers/types";
import type { XPeriodTotals } from "@/lib/providers/x/analytics";
import type { AnalyticsSummary } from "@/lib/providers/youtube/analytics";

export type MetricSource = "live" | "preview";

export type SliceFlags = {
  connected: boolean;
  /** False when a platform is hidden. This app has no hide setting, so live loads pass true. */
  visible: boolean;
  source: MetricSource;
};

export type PlatformSlice = SliceFlags & {
  platform: PlatformId;
  views: number | null;
  reach: number | null;
  likes: number | null;
  comments: number | null;
  /** Shares, saves, reposts, quotes, bookmarks. Never views, reach, likes, or comments. */
  interactions: number | null;
};

export type CombinedTotals = {
  views: number | null;
  reach: number | null;
  likes: number | null;
  comments: number | null;
  interactions: number | null;
};

export const EMPTY_TOTALS: CombinedTotals = {
  views: null,
  reach: null,
  likes: null,
  comments: null,
  interactions: null,
};

const LIVE: SliceFlags = { connected: true, visible: true, source: "live" };

export function combineTotals(slices: PlatformSlice[]): CombinedTotals {
  const included = slices.filter((slice) => slice.connected && slice.visible && slice.source === "live");
  return {
    views: sumKnown(included.map((slice) => slice.views)),
    reach: sumKnown(included.map((slice) => slice.reach)),
    likes: sumKnown(included.map((slice) => slice.likes)),
    comments: sumKnown(included.map((slice) => slice.comments)),
    interactions: sumKnown(included.map((slice) => slice.interactions)),
  };
}

export function youtubeSlice(summary: AnalyticsSummary | null, flags: SliceFlags = LIVE): PlatformSlice {
  return slice("youtube", flags, {
    views: finite(summary?.views),
    reach: null,
    likes: finite(summary?.likes),
    comments: finite(summary?.comments),
    interactions: finite(summary?.shares),
  });
}

export function tiktokSlice(totals: TikTokPeriodTotals | null, flags: SliceFlags = LIVE): PlatformSlice {
  return slice("tiktok", flags, {
    views: finite(totals?.views),
    reach: null,
    likes: finite(totals?.likes),
    comments: finite(totals?.comments),
    interactions: finite(totals?.shares),
  });
}

/** `shares` is already reposts + quotes. Bookmarks are separate. Impressions stay in views. */
export function xSlice(totals: XPeriodTotals | null, flags: SliceFlags = LIVE): PlatformSlice {
  return slice("x", flags, {
    views: finite(totals?.views),
    reach: null,
    likes: finite(totals?.likes),
    comments: finite(totals?.comments),
    interactions: sumKnown([finite(totals?.shares), finite(totals?.bookmarks)]),
  });
}

/**
 * Instagram `total_interactions` already includes likes, comments, shares, and saves.
 * `accounts_engaged` counts accounts, not events. Neither is added here.
 */
export function instagramSlice(totals: InstagramTotals | null, flags: SliceFlags = LIVE): PlatformSlice {
  return slice("instagram", flags, {
    views: metric(totals?.views),
    reach: metric(totals?.reach),
    likes: metric(totals?.likes),
    comments: metric(totals?.comments),
    interactions: sumKnown([metric(totals?.shares), metric(totals?.saves)]),
  });
}

/** Sample LinkedIn cards are preview-only. OpenID login does not return these counts. */
export function linkedInPreviewSlice(
  summary: LinkedInPreviewSummary,
  flags: Omit<SliceFlags, "source"> = { connected: true, visible: true },
): PlatformSlice {
  return slice("linkedin", { ...flags, source: "preview" }, {
    views: finite(summary.totals.impressions),
    reach: null,
    likes: finite(summary.totals.reactions),
    comments: finite(summary.totals.comments),
    interactions: finite(summary.totals.reshares),
  });
}

function slice(
  platform: PlatformId,
  flags: SliceFlags,
  metrics: Omit<PlatformSlice, "platform" | keyof SliceFlags>,
): PlatformSlice {
  return { platform, ...flags, ...metrics };
}

function metric(total: MetricTotal | null | undefined): number | null {
  return finite(total?.value);
}

function finite(value: number | null | undefined): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

function sumKnown(values: Array<number | null>): number | null {
  let total = 0;
  let seen = false;
  for (const value of values) {
    if (value === null) continue;
    total += value;
    seen = true;
  }
  return seen ? total : null;
}
