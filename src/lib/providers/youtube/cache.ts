import { decodeStoredJson, encodeStoredJson } from "@/lib/crypto/payload";
import { getDb } from "@/lib/db";
import { analyticsCacheTtlMs } from "@/lib/refresh/interval";
import type {
  AnalyticsDay,
  AnalyticsSummary,
  ChartGranularity,
  Coverage,
  PeriodRange,
} from "@/lib/providers/youtube/analytics";

export type YouTubeAnalyticsCache = {
  range: PeriodRange;
  days: AnalyticsDay[];
  summary: AnalyticsSummary;
  coverage: Coverage | null;
  granularity: ChartGranularity;
};

type CacheRow = { payload: string; fetched_at: number };

export function readYouTubeAnalyticsCache(
  userId: string,
  period: string,
  nowMs: number,
): { value: YouTubeAnalyticsCache; fetchedAt: number } | null {
  return readYouTubeAnalyticsCacheRow(userId, period, nowMs, analyticsCacheTtlMs());
}

/** Last saved report, including one older than the refresh interval. */
export function readSavedYouTubeAnalyticsCache(
  userId: string,
  period: string,
): { value: YouTubeAnalyticsCache; fetchedAt: number } | null {
  return readYouTubeAnalyticsCacheRow(userId, period, 0, Number.POSITIVE_INFINITY);
}

function readYouTubeAnalyticsCacheRow(
  userId: string,
  period: string,
  nowMs: number,
  maxAgeMs: number,
): { value: YouTubeAnalyticsCache; fetchedAt: number } | null {
  if (!userId || !period) return null;
  const row = getDb()
    .prepare("SELECT payload, fetched_at FROM youtube_analytics_cache WHERE user_id = ? AND period = ?")
    .get(userId, period) as CacheRow | undefined;
  if (!row || nowMs - row.fetched_at >= maxAgeMs) return null;
  const value = parseCache(row.payload);
  if (!value) return null;
  return { value, fetchedAt: row.fetched_at };
}

export function writeYouTubeAnalyticsCache(
  userId: string,
  period: string,
  value: YouTubeAnalyticsCache,
  nowMs: number,
): void {
  if (!userId || !period) return;
  getDb()
    .prepare(
      `INSERT INTO youtube_analytics_cache (user_id, period, payload, fetched_at)
       VALUES (?, ?, ?, ?)
       ON CONFLICT(user_id, period) DO UPDATE SET payload = excluded.payload, fetched_at = excluded.fetched_at`,
    )
    .run(userId, period, encodeStoredJson(value), nowMs);
}

function parseCache(payload: string): YouTubeAnalyticsCache | null {
  try {
    const parsed = decodeStoredJson(payload) as Partial<YouTubeAnalyticsCache> | null;
    if (!parsed || !Array.isArray(parsed.days) || !parsed.summary || !parsed.range) return null;
    if (parsed.granularity !== "day" && parsed.granularity !== "month") return null;
    return parsed as YouTubeAnalyticsCache;
  } catch {
    return null;
  }
}
