import { getDb } from "@/lib/db";

const LOCK_KEY = "analytics_refresh_started_at";

/** One process may start a refresh per interval. A second process sees the same row and skips. */
export function claimRefreshSlot(now: number, intervalMs: number): boolean {
  const db = getDb();
  db.exec("BEGIN IMMEDIATE");
  try {
    const row = db.prepare("SELECT value FROM app_meta WHERE key = ?").get(LOCK_KEY) as { value: string } | undefined;
    const last = row ? Number(row.value) : 0;
    if (Number.isFinite(last) && last > 0 && now - last < intervalMs - 5_000) {
      db.exec("ROLLBACK");
      return false;
    }
    db.prepare(
      `INSERT INTO app_meta (key, value) VALUES (?, ?)
       ON CONFLICT(key) DO UPDATE SET value = excluded.value`,
    ).run(LOCK_KEY, String(now));
    db.exec("COMMIT");
    return true;
  } catch (error) {
    try {
      db.exec("ROLLBACK");
    } catch {
      // The transaction was already closed.
    }
    throw error;
  }
}
