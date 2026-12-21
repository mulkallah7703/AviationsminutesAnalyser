import { decodeStoredJson, encodeStoredJson } from "@/lib/crypto/payload";
import { getDb } from "@/lib/db";
import { analyticsCacheTtlMs } from "@/lib/refresh/interval";
import type { FollowerSnapshot, TikTokVideoStat, YearVideoFetch } from "@/lib/providers/tiktok/analytics";

type CacheRow = { payload: string; fetched_at: number };
type SnapshotRow = { day: string; followers: number };

export function readVideoCache(userId: string, openId: string, nowMs: number): YearVideoFetch | null {
  return readVideoCacheEntry(userId, openId, nowMs)?.value ?? null;
}

export function readVideoCacheEntry(
  userId: string,
  openId: string,
  nowMs: number,
): { value: YearVideoFetch; fetchedAt: number } | null {
  return readVideoCacheRow(userId, openId, nowMs, analyticsCacheTtlMs());
}

/** Last saved video list, including one older than the refresh interval. */
export function readSavedVideoCacheEntry(
  userId: string,
  openId: string,
): { value: YearVideoFetch; fetchedAt: number } | null {
  return readVideoCacheRow(userId, openId, 0, Number.POSITIVE_INFINITY);
}

export function latestTikTokOpenId(userId: string): string | null {
  if (!userId) return null;
  const row = getDb()
    .prepare("SELECT open_id FROM tiktok_video_cache WHERE user_id = ? ORDER BY fetched_at DESC LIMIT 1")
    .get(userId) as { open_id: string } | undefined;
  return row?.open_id || null;
}

function readVideoCacheRow(
  userId: string,
  openId: string,
  nowMs: number,
  maxAgeMs: number,
): { value: YearVideoFetch; fetchedAt: number } | null {
  if (!userId || !openId) return null;
  const row = getDb()
    .prepare("SELECT payload, fetched_at FROM tiktok_video_cache WHERE user_id = ? AND open_id = ?")
    .get(userId, openId) as CacheRow | undefined;
  if (!row) return null;
  if (nowMs - row.fetched_at >= maxAgeMs) return null;
  const value = parseCache(row.payload);
  if (!value) return null;
  return { value, fetchedAt: row.fetched_at };
}

export function writeVideoCache(userId: string, openId: string, fetchResult: YearVideoFetch, nowMs: number): void {
  if (!userId || !openId) return;
  getDb()
    .prepare(
      `INSERT INTO tiktok_video_cache (user_id, open_id, payload, fetched_at)
       VALUES (?, ?, ?, ?)
       ON CONFLICT(user_id, open_id) DO UPDATE SET payload = excluded.payload, fetched_at = excluded.fetched_at`,
    )
    .run(userId, openId, encodeStoredJson(fetchResult), nowMs);
}

export function recordFollowerSnapshot(userId: string, openId: string, day: string, followers: number): void {
  if (!userId || !openId || !/^\d{4}-\d{2}-\d{2}$/.test(day) || !Number.isFinite(followers)) return;
  getDb()
    .prepare(
      `INSERT OR IGNORE INTO tiktok_follower_snapshots (user_id, open_id, day, followers)
       VALUES (?, ?, ?, ?)`,
    )
    .run(userId, openId, day, Math.trunc(followers));
}

export function listFollowerSnapshots(userId: string, openId: string): FollowerSnapshot[] {
  if (!userId || !openId) return [];
  const rows = getDb()
    .prepare(
      `SELECT day, followers FROM tiktok_follower_snapshots
       WHERE user_id = ? AND open_id = ?
       ORDER BY day ASC`,
    )
    .all(userId, openId) as SnapshotRow[];
  return rows.map((row) => ({ day: row.day, followers: row.followers }));
}

function parseCache(payload: string): YearVideoFetch | null {
  try {
    const parsed = decodeStoredJson(payload) as { videos?: unknown; incomplete?: unknown; span?: unknown; oldest?: unknown };
    if (!Array.isArray(parsed.videos)) return null;
    const videos: TikTokVideoStat[] = [];
    for (const row of parsed.videos) {
      if (!row || typeof row !== "object") return null;
      const video = row as Record<string, unknown>;
      if (typeof video.id !== "string" || !video.id) return null;
      videos.push({
        id: video.id,
        createTime: typeof video.createTime === "string" ? video.createTime : null,
        viewCount: finiteOrNull(video.viewCount),
        likeCount: finiteOrNull(video.likeCount),
        commentCount: finiteOrNull(video.commentCount),
        shareCount: finiteOrNull(video.shareCount),
      });
    }
    const oldest =
      typeof parsed.oldest === "string" && /^\d{4}-\d{2}-\d{2}$/.test(parsed.oldest)
        ? parsed.oldest
        : oldestVideoDay(videos);
    return {
      videos,
      incomplete: parsed.incomplete === true,
      span: parsed.span === "lifetime" ? "lifetime" : "year",
      oldest,
    };
  } catch {
    return null;
  }
}

function oldestVideoDay(videos: TikTokVideoStat[]): string | null {
  let oldest: string | null = null;
  for (const video of videos) {
    if (!video.createTime) continue;
    const day = video.createTime.slice(0, 10);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) continue;
    if (!oldest || day < oldest) oldest = day;
  }
  return oldest;
}

function finiteOrNull(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}
