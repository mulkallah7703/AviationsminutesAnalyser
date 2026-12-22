import { YouTubeApiError } from "@/lib/providers/youtube/api";
import { YOUTUBE_ANALYTICS_SCOPE } from "@/lib/providers/youtube/config";

export const ANALYTICS_METRICS = [
  "views",
  "likes",
  "comments",
  "shares",
  "subscribersGained",
  "subscribersLost",
] as const;

export type AnalyticsPeriod = "month" | "quarter" | "year" | "lifetime";

export type ChartGranularity = "day" | "month";

/** Honest description of the earliest date a response actually covers. */
export type Coverage = {
  earliest: string | null;
  textAr: string;
};

export const ANALYTICS_PERIODS: { id: AnalyticsPeriod; label: string }[] = [
  { id: "month", label: "شهر" },
  { id: "quarter", label: "3 أشهر" },
  { id: "year", label: "سنة" },
  { id: "lifetime", label: "منذ الإنشاء" },
];

export type AnalyticsDay = {
  day: string;
  views: number;
  likes: number;
  comments: number;
  shares: number;
  subscribersGained: number;
  subscribersLost: number;
};

export type AnalyticsSummary = {
  views: number;
  likes: number;
  comments: number;
  shares: number;
  subscribersGained: number;
  subscribersLost: number;
  subscribersNet: number;
};

export type PeriodRange = {
  startDate: string;
  endDate: string;
};

const METRIC_KEYS = new Set<string>(ANALYTICS_METRICS);

export function parseAnalyticsPeriod(value: string | undefined): AnalyticsPeriod {
  if (value === "quarter" || value === "year" || value === "month" || value === "lifetime") return value;
  return "month";
}

export function chartGranularity(period: AnalyticsPeriod): ChartGranularity {
  return period === "lifetime" ? "month" : "day";
}

export function hasAnalyticsScope(scope: string | null | undefined): boolean {
  return (scope ?? "").split(/[\s,]+/).includes(YOUTUBE_ANALYTICS_SCOPE);
}

export function periodRange(period: AnalyticsPeriod, now: Date, lifetimeStart?: string | null): PeriodRange {
  const end = utcMidnight(now);
  const endDate = formatDay(end);
  if (period === "lifetime") {
    const start = isoToUtcDay(lifetimeStart);
    return { startDate: start && start <= endDate ? start : endDate, endDate };
  }
  const months = period === "month" ? -1 : period === "quarter" ? -3 : -12;
  return { startDate: formatDay(addUtcMonths(end, months)), endDate };
}

/** Sums numeric fields into one point per `YYYY-MM`. Other fields keep the first row of that month. */
export function bucketByMonth<T extends { day: string }>(rows: T[], keys: (keyof T)[]): T[] {
  const map = new Map<string, T>();
  for (const row of rows) {
    const month = row.day.slice(0, 7);
    if (!/^\d{4}-\d{2}$/.test(month)) continue;
    const existing = map.get(month);
    if (!existing) {
      map.set(month, { ...row, day: month });
      continue;
    }
    for (const key of keys) {
      const add = row[key];
      const prev = existing[key];
      if (typeof add === "number" && typeof prev === "number") {
        existing[key] = (prev + add) as T[keyof T];
      } else if (typeof add === "number" && (prev === null || prev === undefined)) {
        existing[key] = add as T[keyof T];
      }
    }
  }
  return [...map.values()].sort((a, b) => a.day.localeCompare(b.day));
}

/** Monthly points from `startDay` through `endDay`. Missing months use `blank`. */
export function fillMonths<T extends { day: string }>(
  rows: T[],
  startDay: string,
  endDay: string,
  blank: (month: string) => T,
): T[] {
  const start = startDay.slice(0, 7);
  const end = endDay.slice(0, 7);
  if (!/^\d{4}-\d{2}$/.test(start) || !/^\d{4}-\d{2}$/.test(end) || start > end) {
    return [...rows].sort((a, b) => a.day.localeCompare(b.day));
  }
  const by = new Map(rows.map((row) => [row.day.slice(0, 7), row]));
  const out: T[] = [];
  let cursor = start;
  for (let guard = 0; guard < 600 && cursor <= end; guard += 1) {
    out.push(by.get(cursor) ?? blank(cursor));
    const [year, month] = cursor.split("-").map(Number);
    cursor = new Date(Date.UTC(year ?? 1970, month ?? 1, 1)).toISOString().slice(0, 7);
  }
  return out;
}

export function summarizeDays(days: AnalyticsDay[], range?: PeriodRange): AnalyticsSummary {
  const included = range ? days.filter((day) => pointOverlapsRange(day.day, range)) : days;
  const summary: AnalyticsSummary = {
    views: 0,
    likes: 0,
    comments: 0,
    shares: 0,
    subscribersGained: 0,
    subscribersLost: 0,
    subscribersNet: 0,
  };
  for (const day of included) {
    summary.views += day.views;
    summary.likes += day.likes;
    summary.comments += day.comments;
    summary.shares += day.shares;
    summary.subscribersGained += day.subscribersGained;
    summary.subscribersLost += day.subscribersLost;
  }
  summary.subscribersNet = summary.subscribersGained - summary.subscribersLost;
  return summary;
}

export function parseAnalyticsReport(payload: unknown): AnalyticsDay[] {
  const body = asObject(payload);
  const headers = asArray(body?.columnHeaders)
    .map((header) => asObject(header)?.name)
    .map((name) => (typeof name === "string" ? name : ""));
  const dayIndex = headers.indexOf("day");
  const monthIndex = headers.indexOf("month");
  const labelIndex = dayIndex >= 0 ? dayIndex : monthIndex;
  if (labelIndex < 0) return [];
  const metricIndex = new Map<string, number>();
  headers.forEach((name, index) => {
    if (METRIC_KEYS.has(name)) metricIndex.set(name, index);
  });

  const days: AnalyticsDay[] = [];
  for (const row of asArray(body?.rows)) {
    if (!Array.isArray(row)) continue;
    const raw = typeof row[labelIndex] === "string" ? row[labelIndex] : "";
    const day = /^\d{4}-\d{2}-\d{2}$/.test(raw) || /^\d{4}-\d{2}$/.test(raw) ? raw : "";
    if (!day) continue;
    days.push({
      day,
      views: cell(row, metricIndex.get("views")),
      likes: cell(row, metricIndex.get("likes")),
      comments: cell(row, metricIndex.get("comments")),
      shares: cell(row, metricIndex.get("shares")),
      subscribersGained: cell(row, metricIndex.get("subscribersGained")),
      subscribersLost: cell(row, metricIndex.get("subscribersLost")),
    });
  }
  days.sort((a, b) => a.day.localeCompare(b.day));
  return days;
}

export function analyticsReportUrl(range: PeriodRange, dimension: "day" | "month" = "day"): string {
  const url = new URL("https://youtubeanalytics.googleapis.com/v2/reports");
  url.searchParams.set("ids", "channel==MINE");
  url.searchParams.set("startDate", range.startDate);
  url.searchParams.set("endDate", range.endDate);
  url.searchParams.set("metrics", ANALYTICS_METRICS.join(","));
  url.searchParams.set("dimensions", dimension);
  url.searchParams.set("sort", dimension);
  return url.toString();
}

export function isoToUtcDay(value: string | null | undefined): string | null {
  if (!value) return null;
  if (/^\d{4}-\d{2}-\d{2}$/.test(value)) return value;
  const time = Date.parse(value);
  if (Number.isNaN(time)) return null;
  return new Date(time).toISOString().slice(0, 10);
}

export async function fetchYouTubeAnalytics(input: {
  accessToken: string;
  period: AnalyticsPeriod;
  /** Channel `snippet.publishedAt`. Required for `lifetime`; it is the reports.query start date. */
  publishedAt?: string | null;
  fetchImpl?: typeof fetch;
  now?: Date;
}): Promise<{
  range: PeriodRange;
  days: AnalyticsDay[];
  summary: AnalyticsSummary;
  coverage: Coverage | null;
  granularity: ChartGranularity;
}> {
  const now = input.now ?? new Date();
  const granularity = chartGranularity(input.period);
  const publishedDay = isoToUtcDay(input.publishedAt);
  if (input.period === "lifetime" && !publishedDay) {
    throw new YouTubeApiError(0, "channel_created_unknown", "Channel snippet.publishedAt is missing");
  }
  const range = periodRange(input.period, now, publishedDay);
  // Chart granularity stays monthly for lifetime, but Analytics API v2 rejects
  // dimensions=month unless startDate and endDate are both the first of a month.
  // Query daily rows for the real channel range, then bucket locally.
  const response = await (input.fetchImpl ?? fetch)(analyticsReportUrl(range, "day"), {
    headers: { Authorization: `Bearer ${input.accessToken}`, Accept: "application/json" },
  });
  const payload = (await response.json().catch(() => null)) as unknown;
  if (!response.ok) {
    const error = asObject(asObject(payload)?.error);
    const details = asArray(error?.errors);
    const reason = asObject(details[0])?.reason;
    const message = typeof error?.message === "string" ? error.message : "";
    throw new YouTubeApiError(
      response.status,
      typeof reason === "string" ? reason : "",
      message || `HTTP ${response.status}`,
    );
  }
  const reportDays = parseAnalyticsReport(payload);
  const days =
    granularity === "month"
      ? bucketByMonth(reportDays, [
          "views",
          "likes",
          "comments",
          "shares",
          "subscribersGained",
          "subscribersLost",
        ])
      : reportDays;
  const summary = summarizeDays(days, range);
  const earliest = days[0]?.day ?? null;
  const coverage =
    input.period === "lifetime"
      ? {
          earliest: earliest ?? publishedDay,
          textAr: youtubeLifetimeNote(publishedDay, earliest),
        }
      : null;
  return { range, days, summary, coverage, granularity };
}

function youtubeLifetimeNote(publishedDay: string | null, earliest: string | null): string {
  if (!publishedDay) return "تعذّر قراءة تاريخ إنشاء القناة من YouTube، لذلك لا تُعرض أرقام منذ الإنشاء.";
  if (earliest && earliest.slice(0, 7) > publishedDay.slice(0, 7)) {
    return `القناة أُنشئت في ${publishedDay}. أقدم شهر أعادته YouTube Analytics هو ${earliest}.`;
  }
  return `منذ إنشاء القناة في ${publishedDay}. الرسم شهري لأن المدى طويل.`;
}

export function previewAnalyticsForPeriod(now: Date, period: AnalyticsPeriod, lifetimeStart?: string | null): AnalyticsDay[] {
  if (period !== "lifetime") {
    const range = periodRange(period, now);
    return previewAnalyticsDays(now).filter((day) => day.day >= range.startDate && day.day <= range.endDate);
  }
  const range = periodRange("lifetime", now, lifetimeStart);
  const days: AnalyticsDay[] = [];
  let cursor = range.startDate.slice(0, 7);
  const end = range.endDate.slice(0, 7);
  let index = 0;
  while (cursor <= end && index < 600) {
    days.push({
      day: cursor,
      views: 2400 + (index % 8) * 300,
      likes: 80 + (index % 5) * 10,
      comments: index % 12,
      shares: index % 6,
      subscribersGained: 20 + (index % 4),
      subscribersLost: index % 3,
    });
    const [year, month] = cursor.split("-").map(Number);
    cursor = new Date(Date.UTC(year ?? 1970, month ?? 1, 1)).toISOString().slice(0, 7);
    index += 1;
  }
  return days;
}

export function previewAnalyticsDays(now: Date): AnalyticsDay[] {
  const year = periodRange("year", now);
  const days: AnalyticsDay[] = [];
  let cursor = parseDay(year.startDate);
  const end = parseDay(year.endDate);
  let index = 0;
  while (cursor.getTime() <= end.getTime()) {
    days.push({
      day: formatDay(cursor),
      views: 80 + (index % 13) * 25,
      likes: 4 + (index % 7),
      comments: index % 5,
      shares: index % 3,
      subscribersGained: index % 6 === 0 ? 3 : 1,
      subscribersLost: index % 9 === 0 ? 1 : 0,
    });
    cursor = new Date(cursor.getTime() + 24 * 60 * 60 * 1000);
    index += 1;
  }
  return days;
}

function pointOverlapsRange(day: string, range: PeriodRange): boolean {
  if (/^\d{4}-\d{2}$/.test(day)) {
    const start = `${day}-01`;
    const [year, month] = day.split("-").map(Number);
    const end = new Date(Date.UTC(year ?? 1970, month ?? 1, 0)).toISOString().slice(0, 10);
    return end >= range.startDate && start <= range.endDate;
  }
  return day >= range.startDate && day <= range.endDate;
}

function cell(row: unknown[], index: number | undefined): number {
  if (index === undefined) return 0;
  const value = row[index];
  return typeof value === "number" && Number.isFinite(value) ? value : 0;
}

function asObject(value: unknown): Record<string, unknown> | null {
  if (value && typeof value === "object" && !Array.isArray(value)) return value as Record<string, unknown>;
  return null;
}

function asArray(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}

function utcMidnight(date: Date): Date {
  return new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate()));
}

function addUtcMonths(date: Date, months: number): Date {
  const monthIndex = date.getUTCMonth() + months;
  const year = date.getUTCFullYear() + Math.floor(monthIndex / 12);
  const month = ((monthIndex % 12) + 12) % 12;
  const lastDay = new Date(Date.UTC(year, month + 1, 0)).getUTCDate();
  return new Date(Date.UTC(year, month, Math.min(date.getUTCDate(), lastDay)));
}

function parseDay(value: string): Date {
  const [year, month, day] = value.split("-").map(Number);
  return new Date(Date.UTC(year, (month ?? 1) - 1, day ?? 1));
}

function formatDay(date: Date): string {
  const month = String(date.getUTCMonth() + 1).padStart(2, "0");
  const day = String(date.getUTCDate()).padStart(2, "0");
  return `${date.getUTCFullYear()}-${month}-${day}`;
}
