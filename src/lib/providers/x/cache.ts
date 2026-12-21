import { decodeStoredJson, encodeStoredJson } from "@/lib/crypto/payload";
import { getDb } from "@/lib/db";
import { analyticsCacheTtlMs } from "@/lib/refresh/interval";
import type { FollowerSnapshot } from "@/lib/providers/tiktok/analytics";
import type { XPostStat, YearPostFetch } from "@/lib/providers/x/analytics";

type CacheRow = { payload: string; fetched_at: number };
type SnapshotRow = { day: string; followers: number };

export function readPostCache(userId: string, xUserId: string, nowMs: number): YearPostFetch | null {
  return readPostCacheEntry(userId, xUserId, nowMs)?.value ?? null;
}

export function readPostCacheEntry(
  userId: string,
  xUserId: string,
  nowMs: number,
): { value: YearPostFetch; fetchedAt: number } | null {
  const value = readPostCacheAt(userId, xUserId, nowMs, analyticsCacheTtlMs());
  if (!value) return null;
  const row = getDb()
    .prepare("SELECT fetched_at FROM x_post_cache WHERE user_id = ? AND x_user_id = ?")
    .get(userId, xUserId) as { fetched_at: number } | undefined;
  return { value, fetchedAt: row?.fetched_at ?? nowMs };
}

/** Last saved post list, including one older than the refresh interval. */
export function readSavedPostCacheEntry(
  userId: string,
  xUserId: string,
): { value: YearPostFetch; fetchedAt: number } | null {
  const value = readPostCacheAt(userId, xUserId, 0, Number.POSITIVE_INFINITY);
  if (!value) return null;
  const row = getDb()
    .prepare("SELECT fetched_at FROM x_post_cache WHERE user_id = ? AND x_user_id = ?")
    .get(userId, xUserId) as { fetched_at: number } | undefined;
  if (!row) return null;
  return { value, fetchedAt: row.fetched_at };
}

export function latestXUserId(userId: string): string | null {
  if (!userId) return null;
  const row = getDb()
    .prepare("SELECT x_user_id FROM x_post_cache WHERE user_id = ? ORDER BY fetched_at DESC LIMIT 1")
    .get(userId) as { x_user_id: string } | undefined;
  return row?.x_user_id || null;
}

export function readPostCacheAt(
  userId: string,
  xUserId: string,
  nowMs: number,
  maxAgeMs: number,
): YearPostFetch | null {
  if (!userId || !xUserId) return null;
  const row = getDb()
    .prepare("SELECT payload, fetched_at FROM x_post_cache WHERE user_id = ? AND x_user_id = ?")
    .get(userId, xUserId) as CacheRow | undefined;
  if (!row) return null;
  if (nowMs - row.fetched_at >= maxAgeMs) return null;
  return parseCache(row.payload);
}

export function writePostCache(userId: string, xUserId: string, fetchResult: YearPostFetch, nowMs: number): void {
  if (!userId || !xUserId) return;
  getDb()
    .prepare(
      `INSERT INTO x_post_cache (user_id, x_user_id, payload, fetched_at)
       VALUES (?, ?, ?, ?)
       ON CONFLICT(user_id, x_user_id) DO UPDATE SET payload = excluded.payload, fetched_at = excluded.fetched_at`,
    )
    .run(userId, xUserId, encodeStoredJson(fetchResult), nowMs);
}

export function recordFollowerSnapshot(userId: string, xUserId: string, day: string, followers: number): void {
  if (!userId || !xUserId || !/^\d{4}-\d{2}-\d{2}$/.test(day) || !Number.isFinite(followers)) return;
  getDb()
    .prepare(
      `INSERT OR IGNORE INTO x_follower_snapshots (user_id, x_user_id, day, followers)
       VALUES (?, ?, ?, ?)`,
    )
    .run(userId, xUserId, day, Math.trunc(followers));
}

export function listFollowerSnapshots(userId: string, xUserId: string): FollowerSnapshot[] {
  if (!userId || !xUserId) return [];
  const rows = getDb()
    .prepare(
      `SELECT day, followers FROM x_follower_snapshots
       WHERE user_id = ? AND x_user_id = ?
       ORDER BY day ASC`,
    )
    .all(userId, xUserId) as SnapshotRow[];
  return rows.map((row) => ({ day: row.day, followers: row.followers }));
}

function parseCache(payload: string): YearPostFetch | null {
  try {
    const parsed = decodeStoredJson(payload) as {
      posts?: unknown;
      incomplete?: unknown;
      span?: unknown;
      oldest?: unknown;
    };
    if (!Array.isArray(parsed.posts)) return null;
    const posts: XPostStat[] = [];
    for (const row of parsed.posts) {
      if (!row || typeof row !== "object") return null;
      const post = row as Record<string, unknown>;
      if (typeof post.id !== "string" || !post.id) return null;
      posts.push({
        id: post.id,
        text: typeof post.text === "string" ? post.text : "",
        createdAt: typeof post.createdAt === "string" ? post.createdAt : null,
        impressionCount: finiteOrNull(post.impressionCount),
        likeCount: finiteOrNull(post.likeCount),
        replyCount: finiteOrNull(post.replyCount),
        repostCount: finiteOrNull(post.repostCount),
        quoteCount: finiteOrNull(post.quoteCount),
        bookmarkCount: finiteOrNull(post.bookmarkCount),
      });
    }
    const storedOldest =
      typeof parsed.oldest === "string" && /^\d{4}-\d{2}-\d{2}$/.test(parsed.oldest) ? parsed.oldest : null;
    const oldest = storedOldest ?? oldestCreatedDay(posts);
    return {
      posts,
      incomplete: parsed.incomplete === true,
      span: parsed.span === "lifetime" ? "lifetime" : "year",
      oldest,
    };
  } catch {
    return null;
  }
}

function oldestCreatedDay(posts: XPostStat[]): string | null {
  let oldest: string | null = null;
  for (const post of posts) {
    if (!post.createdAt) continue;
    const day = post.createdAt.slice(0, 10);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) continue;
    if (!oldest || day < oldest) oldest = day;
  }
  return oldest;
}

function finiteOrNull(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}
