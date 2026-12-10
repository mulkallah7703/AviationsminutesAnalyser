/** Default background refresh: 6 hours. */
export const DEFAULT_REFRESH_INTERVAL_MS = 6 * 60 * 60 * 1000;

/** Floor so a bad env value cannot tight-loop the scheduler. */
export const MIN_REFRESH_INTERVAL_MS = 60 * 1000;

/**
 * `ANALYTICS_REFRESH_INTERVAL_MS` overrides the schedule. Invalid or too-small
 * values fall back to 6 hours.
 */
export function refreshIntervalMs(env: NodeJS.ProcessEnv = process.env): number {
  const raw = env.ANALYTICS_REFRESH_INTERVAL_MS?.trim();
  if (!raw) return DEFAULT_REFRESH_INTERVAL_MS;
  const value = Number(raw);
  if (!Number.isFinite(value) || value < MIN_REFRESH_INTERVAL_MS) return DEFAULT_REFRESH_INTERVAL_MS;
  return Math.floor(value);
}

/** Page reads stay on the scheduler's copy until the next interval. */
export function analyticsCacheTtlMs(env: NodeJS.ProcessEnv = process.env): number {
  return refreshIntervalMs(env);
}

/** Manual «تحديث» sets `fresh` to Date.now(). Only a recent value bypasses the cache. */
export function freshRequested(value: string | undefined, now = Date.now()): boolean {
  if (!value) return false;
  const at = Number(value);
  return Number.isFinite(at) && at > 0 && now >= at && now - at <= 2 * 60 * 1000;
}
