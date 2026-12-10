import { fetchTikTokVideoListPage, type TikTokVideo } from "@/lib/providers/tiktok/api";
import {
  bucketByMonth,
  chartGranularity,
  fillMonths,
  periodRange,
  type AnalyticsPeriod,
  type ChartGranularity,
  type Coverage,
  type PeriodRange,
} from "@/lib/providers/youtube/analytics";

export const TIKTOK_VIDEO_PAGE_SIZE = 20;
export const TIKTOK_VIDEO_PAGE_CAP = 50;
/** Safety stop for «منذ الإنشاء». TikTok has no account-creation field; the list is cursor-paginated. */
export const TIKTOK_LIFETIME_PAGE_CAP = 100;

export type TikTokVideoStat = {
  id: string;
  createTime: string | null;
  viewCount: number | null;
  likeCount: number | null;
  commentCount: number | null;
  shareCount: number | null;
};

export type TikTokChartDay = {
  day: string;
  views: number;
  likes: number;
  comments: number;
  shares: number;
};

export type TikTokPeriodTotals = {
  views: number;
  likes: number;
  comments: number;
  shares: number;
  videoCount: number;
};

export type FollowerSnapshot = {
  day: string;
  followers: number;
};

export type FollowerReadout =
  | { covered: true; net: number }
  | { covered: false; since: string | null };

export type TikTokPeriodSummary = {
  range: PeriodRange;
  totals: TikTokPeriodTotals;
  days: TikTokChartDay[];
  followers: FollowerReadout;
  currentFollowers: number | null;
  incomplete: boolean;
  coverage: Coverage | null;
  granularity: ChartGranularity;
  fetchedAt: number | null;
};

export type YearVideoFetch = {
  videos: TikTokVideoStat[];
  incomplete: boolean;
  span?: "year" | "lifetime";
  oldest?: string | null;
};

export function utcDayStamp(date: Date): string {
  const month = String(date.getUTCMonth() + 1).padStart(2, "0");
  const day = String(date.getUTCDate()).padStart(2, "0");
  return `${date.getUTCFullYear()}-${month}-${day}`;
}

export function publishDay(createTime: string | null): string | null {
  if (!createTime) return null;
  const date = new Date(createTime);
  if (Number.isNaN(date.getTime())) return null;
  return utcDayStamp(date);
}

export function toVideoStat(video: TikTokVideo): TikTokVideoStat {
  return {
    id: video.id,
    createTime: video.createTime,
    viewCount: video.viewCount,
    likeCount: video.likeCount,
    commentCount: video.commentCount,
    shareCount: video.shareCount,
  };
}

export function aggregatePublishedVideos(
  videos: TikTokVideoStat[],
  range: PeriodRange,
): { totals: TikTokPeriodTotals; days: TikTokChartDay[] } {
  const totals: TikTokPeriodTotals = { views: 0, likes: 0, comments: 0, shares: 0, videoCount: 0 };
  const byDay = new Map<string, TikTokChartDay>();
  for (const video of videos) {
    const day = publishDay(video.createTime);
    if (!day || day < range.startDate || day > range.endDate) continue;
    totals.videoCount += 1;
    totals.views += countOrZero(video.viewCount);
    totals.likes += countOrZero(video.likeCount);
    totals.comments += countOrZero(video.commentCount);
    totals.shares += countOrZero(video.shareCount);
    const point = byDay.get(day) ?? { day, views: 0, likes: 0, comments: 0, shares: 0 };
    point.views += countOrZero(video.viewCount);
    point.likes += countOrZero(video.likeCount);
    point.comments += countOrZero(video.commentCount);
    point.shares += countOrZero(video.shareCount);
    byDay.set(day, point);
  }
  return { totals, days: [...byDay.values()].sort((a, b) => a.day.localeCompare(b.day)) };
}

export function followerReadout(snapshots: FollowerSnapshot[], range: PeriodRange): FollowerReadout {
  const sorted = snapshots
    .filter((snapshot) => /^\d{4}-\d{2}-\d{2}$/.test(snapshot.day) && Number.isFinite(snapshot.followers))
    .sort((a, b) => a.day.localeCompare(b.day));
  if (sorted.length === 0) return { covered: false, since: null };
  const since = sorted[0]?.day ?? null;
  let baseline: FollowerSnapshot | null = null;
  let latest: FollowerSnapshot | null = null;
  for (const snapshot of sorted) {
    if (snapshot.day <= range.startDate) baseline = snapshot;
    if (snapshot.day >= range.startDate && snapshot.day <= range.endDate) latest = snapshot;
  }
  if (!baseline || !latest || latest.day <= baseline.day) return { covered: false, since };
  return { covered: true, net: latest.followers - baseline.followers };
}

export function buildTikTokPeriodSummary(input: {
  videos: TikTokVideoStat[];
  snapshots: FollowerSnapshot[];
  period: AnalyticsPeriod;
  now: Date;
  currentFollowers: number | null;
  incomplete?: boolean;
  oldest?: string | null;
  fetchedAt?: number | null;
}): TikTokPeriodSummary {
  const oldest = input.oldest ?? oldestVideoDay(input.videos);
  const range =
    input.period === "lifetime"
      ? periodRange("lifetime", input.now, oldest)
      : periodRange(input.period, input.now);
  const { totals, days } = aggregatePublishedVideos(input.videos, range);
  const granularity = chartGranularity(input.period);
  const chartDays =
    granularity === "month"
      ? fillMonths(bucketByMonth(days, ["views", "likes", "comments", "shares"]), range.startDate, range.endDate, (month) => ({
          day: month,
          views: 0,
          likes: 0,
          comments: 0,
          shares: 0,
        }))
      : days;
  const incomplete =
    input.incomplete === true && (input.period === "lifetime" || !oldest || oldest > range.startDate);
  return {
    range,
    totals,
    days: chartDays,
    followers: followerReadout(input.snapshots, range),
    currentFollowers: input.currentFollowers,
    incomplete,
    coverage:
      input.period === "lifetime"
        ? { earliest: oldest, textAr: tiktokLifetimeNote(oldest, input.incomplete === true) }
        : null,
    granularity,
    fetchedAt: input.fetchedAt ?? null,
  };
}

function tiktokLifetimeNote(oldest: string | null, incomplete: boolean): string {
  const parts = ["TikTok لا يعيد تاريخ إنشاء الحساب."];
  if (oldest) parts.push(`الأرقام تجمع المقاطع التي أعادتها القائمة، وأقدم مقطع مغطى هو ${oldest}.`);
  else parts.push("لا توجد مقاطع لمعرفة بداية التغطية.");
  if (incomplete) parts.push(`توقف الجلب بعد ${TIKTOK_LIFETIME_PAGE_CAP} صفحة، وقد تكون هناك مقاطع أقدم.`);
  return parts.join(" ");
}

export function oldestVideoDay(videos: TikTokVideoStat[]): string | null {
  let oldest: string | null = null;
  for (const video of videos) {
    const day = publishDay(video.createTime);
    if (!day) continue;
    if (!oldest || day < oldest) oldest = day;
  }
  return oldest;
}

export async function collectVideoStats(input: {
  accessToken: string;
  cutoff: string | null;
  pageCap: number;
  span: "year" | "lifetime";
  fetchImpl?: typeof fetch;
}): Promise<YearVideoFetch> {
  const videos: TikTokVideoStat[] = [];
  const seen = new Set<string>();
  let cursor: number | undefined;
  for (let page = 0; page < input.pageCap; page += 1) {
    const result = await fetchTikTokVideoListPage(input.accessToken, {
      cursor,
      maxCount: TIKTOK_VIDEO_PAGE_SIZE,
      fetchImpl: input.fetchImpl,
    });
    let oldestOnPage: string | null = null;
    for (const video of result.videos) {
      if (seen.has(video.id)) continue;
      seen.add(video.id);
      const day = publishDay(video.createTime);
      if (day && (oldestOnPage === null || day < oldestOnPage)) oldestOnPage = day;
      if (!input.cutoff || !day || day >= input.cutoff) videos.push(toVideoStat(video));
    }
    const passedCutoff = input.cutoff !== null && oldestOnPage !== null && oldestOnPage < input.cutoff;
    if (!result.hasMore || passedCutoff) {
      return { videos, incomplete: false, span: input.span, oldest: oldestVideoDay(videos) };
    }
    if (result.cursor === null) {
      return { videos, incomplete: true, span: input.span, oldest: oldestVideoDay(videos) };
    }
    cursor = result.cursor;
  }
  return { videos, incomplete: true, span: input.span, oldest: oldestVideoDay(videos) };
}

export async function collectYearVideoStats(input: {
  accessToken: string;
  fetchImpl?: typeof fetch;
  now?: Date;
}): Promise<YearVideoFetch> {
  return collectVideoStats({
    accessToken: input.accessToken,
    cutoff: periodRange("year", input.now ?? new Date()).startDate,
    pageCap: TIKTOK_VIDEO_PAGE_CAP,
    span: "year",
    fetchImpl: input.fetchImpl,
  });
}

export function previewTikTokSeries(
  now: Date,
  period: AnalyticsPeriod = "year",
): { videos: TikTokVideoStat[]; snapshots: FollowerSnapshot[] } {
  const year =
    period === "lifetime"
      ? periodRange("lifetime", now, new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - 36, now.getUTCDate())).toISOString().slice(0, 10))
      : periodRange("year", now);
  const days = eachUtcDay(year);
  const current = 12840;
  const videos: TikTokVideoStat[] = [];
  const snapshots: FollowerSnapshot[] = [];
  days.forEach((day, index) => {
    const fromEnd = days.length - 1 - index;
    snapshots.push({ day, followers: current - fromEnd * 4 });
    videos.push({
      id: `preview-${day}`,
      createTime: `${day}T12:00:00.000Z`,
      viewCount: 30 + (index % 9) * 20,
      likeCount: 2 + (index % 5),
      commentCount: index % 4,
      shareCount: index % 3,
    });
  });
  return { videos, snapshots };
}

export function previewTikTokSummary(now: Date, period: AnalyticsPeriod): TikTokPeriodSummary {
  const series = previewTikTokSeries(now, period);
  const current = series.snapshots[series.snapshots.length - 1]?.followers ?? null;
  const summary = buildTikTokPeriodSummary({
    videos: series.videos,
    snapshots: series.snapshots,
    period,
    now,
    currentFollowers: current,
  });
  if (period === "lifetime" && summary.coverage) {
    summary.coverage = {
      earliest: summary.range.startDate,
      textAr: `معاينة فقط. أقدم تاريخ في العيّنة هو ${summary.range.startDate}. TikTok لا يعيد تاريخ إنشاء الحساب في الربط الحقيقي.`,
    };
  }
  return summary;
}

function countOrZero(value: number | null): number {
  return typeof value === "number" && Number.isFinite(value) ? value : 0;
}

function eachUtcDay(range: PeriodRange): string[] {
  const days: string[] = [];
  let cursor = Date.parse(`${range.startDate}T00:00:00.000Z`);
  const end = Date.parse(`${range.endDate}T00:00:00.000Z`);
  while (cursor <= end) {
    days.push(new Date(cursor).toISOString().slice(0, 10));
    cursor += 24 * 60 * 60 * 1000;
  }
  return days;
}
