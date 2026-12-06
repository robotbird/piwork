import { SearchError } from "./errors";
import { SEARCH_RUN_LIMITS, type SearchLane } from "./policy";

/**
 * Process-local admission for every business search call, shared by the
 * in-process closure and the sandbox host-tools bridge. This is protection,
 * not a distributed quota or a billing ledger.
 */

const WINDOW_MS = 60_000;
export const SEARCH_CALLS_PER_MINUTE = 20;
export const SEARCH_USER_CONCURRENCY = 2;
export const SEARCH_PROCESS_CONCURRENCY = 8;
/** Upper bound on tracked users; beyond it new callers are told to retry. */
const MAX_TRACKED_USERS = 1000;
const MAX_TRACKED_RUNS = 10_000;
const RUN_BUDGET_WINDOW_MS = 30 * 60_000;
const RUN_BUDGET_SWEEP_INTERVAL_MS = 60_000;

type UserEntry = { active: number; calls: number; since: number };
type RunEntry = { count: number; since: number };

type SearchLimits = {
  active: number;
  runBudgets: Map<string, RunEntry>;
  runBudgetsSweptAt: number;
  users: Map<string, UserEntry>;
};

const shared = globalThis as typeof globalThis & {
  piworkSearchLimitsV2?: SearchLimits;
};
const limits: SearchLimits = shared.piworkSearchLimitsV2 ?? {
  active: 0,
  runBudgets: new Map(),
  runBudgetsSweptAt: 0,
  users: new Map(),
};
shared.piworkSearchLimitsV2 = limits;

/**
 * Takes one of the user's per-minute calls and one of the concurrency slots.
 * The returned release function is idempotent, so success, failure and
 * cancellation all release exactly once.
 */
export function reserveSearchAdmission(userId: string): () => void {
  const now = Date.now();
  for (const [id, entry] of limits.users) {
    if (!entry.active && now - entry.since >= WINDOW_MS) {
      limits.users.delete(id);
    }
  }
  let entry = limits.users.get(userId);
  if (!entry) {
    if (limits.users.size >= MAX_TRACKED_USERS) {
      throw new SearchError("search_rate_limited");
    }
    entry = { active: 0, calls: 0, since: now };
    limits.users.set(userId, entry);
  }
  if (now - entry.since >= WINDOW_MS) {
    entry.since = now;
    entry.calls = 0;
  }
  if (
    entry.calls >= SEARCH_CALLS_PER_MINUTE ||
    entry.active >= SEARCH_USER_CONCURRENCY ||
    limits.active >= SEARCH_PROCESS_CONCURRENCY
  ) {
    throw new SearchError("search_rate_limited");
  }
  entry.calls += 1;
  entry.active += 1;
  limits.active += 1;
  let released = false;
  return () => {
    if (released) {
      return;
    }
    released = true;
    entry.active -= 1;
    limits.active -= 1;
  };
}

/**
 * Counts one logical search against the real run id. Tool calls of the same
 * run share the budget however many closures were created for it; a fallback
 * attempt is part of the same logical call and is not counted again.
 */
export function reserveSearchRunBudget(runId: string, lane: SearchLane): void {
  const now = Date.now();
  if (now - limits.runBudgetsSweptAt >= RUN_BUDGET_SWEEP_INTERVAL_MS) {
    limits.runBudgetsSweptAt = now;
    for (const [id, entry] of limits.runBudgets) {
      if (now - entry.since >= RUN_BUDGET_WINDOW_MS) {
        limits.runBudgets.delete(id);
      }
    }
  }
  let entry = limits.runBudgets.get(runId);
  if (!entry) {
    if (limits.runBudgets.size >= MAX_TRACKED_RUNS) {
      // Evict the longest-idle run; the map keeps insertion order.
      limits.runBudgets.delete(limits.runBudgets.keys().next().value as string);
    }
    entry = { count: 0, since: now };
    limits.runBudgets.set(runId, entry);
  }
  if (now - entry.since >= RUN_BUDGET_WINDOW_MS) {
    entry.count = 0;
    entry.since = now;
  }
  const limit = SEARCH_RUN_LIMITS[lane];
  if (entry.count >= limit) {
    throw new SearchError("search_run_limit", { limit });
  }
  entry.count += 1;
}

/** Test hook: forgets every tracked user and run. */
export function resetSearchLimitsForTests(): void {
  limits.active = 0;
  limits.users.clear();
  limits.runBudgets.clear();
  limits.runBudgetsSweptAt = 0;
}
