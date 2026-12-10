import { refreshIntervalMs } from "@/lib/refresh/interval";
import { runScheduledRefresh } from "@/lib/refresh/run";

const GUARD = Symbol.for("diwan.analyticsRefresh");

type TimerState = {
  timeout?: ReturnType<typeof setTimeout>;
  interval?: ReturnType<typeof setInterval>;
};

const timers: TimerState = {};

/**
 * One interval per Node process. A SQLite lease in `runScheduledRefresh` stops a second
 * process (another PM2 worker, or a duplicate `register()`) from refreshing in the same window.
 */
export function startAnalyticsScheduler(options?: {
  env?: NodeJS.ProcessEnv;
  delayMs?: number;
  run?: () => Promise<void>;
}): void {
  const env = options?.env ?? process.env;
  if (env.NEXT_RUNTIME && env.NEXT_RUNTIME !== "nodejs") return;
  if (env.NEXT_PHASE === "phase-production-build") return;
  if (env.npm_lifecycle_event === "build") return;
  const g = globalThis as typeof globalThis & { [GUARD]?: boolean };
  if (g[GUARD]) return;
  g[GUARD] = true;

  const interval = refreshIntervalMs(env);
  const run = options?.run ?? (() => runScheduledRefresh());
  const delay = options?.delayMs ?? 15_000;
  const invoke = () => {
    void run().catch((error) => {
      console.error("[analytics-refresh]", error instanceof Error ? error.message : error);
    });
  };
  timers.timeout = setTimeout(invoke, delay);
  timers.interval = setInterval(invoke, interval);
  timers.timeout.unref?.();
  timers.interval.unref?.();
}

export function resetSchedulerForTests(): void {
  if (timers.timeout) clearTimeout(timers.timeout);
  if (timers.interval) clearInterval(timers.interval);
  timers.timeout = undefined;
  timers.interval = undefined;
  const g = globalThis as typeof globalThis & { [GUARD]?: boolean };
  delete g[GUARD];
}
