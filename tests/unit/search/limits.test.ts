import assert from "node:assert/strict";
import test from "node:test";
import { SearchError } from "../../../lib/search/errors";
import {
  reserveSearchAdmission,
  reserveSearchRunBudget,
  resetSearchLimitsForTests,
  SEARCH_CALLS_PER_MINUTE,
  SEARCH_PROCESS_CONCURRENCY,
  SEARCH_USER_CONCURRENCY,
} from "../../../lib/search/limits";
import { SEARCH_RUN_LIMITS } from "../../../lib/search/policy";

function admissionError(run: () => void): SearchError {
  try {
    run();
  } catch (error) {
    assert.ok(error instanceof SearchError, String(error));
    return error;
  }
  throw new Error("expected the admission to be rejected");
}

/** Moves the clock forward for the duration of `run`. */
function later<T>(ms: number, run: () => T): T {
  const realNow = Date.now;
  Date.now = () => realNow() + ms;
  try {
    return run();
  } finally {
    Date.now = realNow;
  }
}

test("each user gets 20 calls a minute and the window starts over afterwards", () => {
  resetSearchLimitsForTests();
  const user = crypto.randomUUID();
  for (let call = 0; call < SEARCH_CALLS_PER_MINUTE; call += 1) {
    reserveSearchAdmission(user)();
  }
  const rejected = admissionError(() => reserveSearchAdmission(user));
  assert.equal(rejected.code, "search_rate_limited");
  // Another user is unaffected.
  reserveSearchAdmission(crypto.randomUUID())();
  later(61_000, () => reserveSearchAdmission(user)());
});

test("a user holds at most two concurrent slots and the process eight", () => {
  resetSearchLimitsForTests();
  const user = crypto.randomUUID();
  const held = [reserveSearchAdmission(user), reserveSearchAdmission(user)];
  assert.equal(
    admissionError(() => reserveSearchAdmission(user)).code,
    "search_rate_limited"
  );
  held[1]?.();
  reserveSearchAdmission(user)();
  held[0]?.();
  held[1]?.();

  const others = Array.from(
    { length: SEARCH_PROCESS_CONCURRENCY / SEARCH_USER_CONCURRENCY },
    () => {
      const id = crypto.randomUUID();
      return [reserveSearchAdmission(id), reserveSearchAdmission(id)];
    }
  );
  assert.equal(others.flat().length, SEARCH_PROCESS_CONCURRENCY);
  assert.equal(
    admissionError(() => reserveSearchAdmission(crypto.randomUUID())).code,
    "search_rate_limited"
  );
  for (const release of others.flat()) {
    release();
  }
  // Counters are back to zero, so the process accepts a full set again.
  const again = Array.from({ length: SEARCH_PROCESS_CONCURRENCY }, () =>
    reserveSearchAdmission(crypto.randomUUID())
  );
  assert.equal(again.length, SEARCH_PROCESS_CONCURRENCY);
  for (const release of again) {
    release();
  }
});

test("releasing twice never returns more than was taken", () => {
  resetSearchLimitsForTests();
  const user = crypto.randomUUID();
  const release = reserveSearchAdmission(user);
  release();
  release();
  const held = [reserveSearchAdmission(user), reserveSearchAdmission(user)];
  assert.equal(
    admissionError(() => reserveSearchAdmission(user)).code,
    "search_rate_limited",
    "a double release must not free a third slot"
  );
  for (const done of held) {
    done();
  }
});

test("the run budget is keyed by the real run id and depends on the session shape", () => {
  resetSearchLimitsForTests();
  const run = crypto.randomUUID();
  for (let count = 0; count < SEARCH_RUN_LIMITS.lightweight; count += 1) {
    reserveSearchRunBudget(run, "lightweight");
  }
  assert.throws(
    () => reserveSearchRunBudget(run, "lightweight"),
    (error: unknown) => {
      assert.ok(error instanceof SearchError);
      assert.equal(error.code, "search_run_limit");
      assert.deepEqual(error.params, { limit: 6 });
      return true;
    }
  );
  // An execution-shaped run gets its own, larger budget.
  const executionRun = crypto.randomUUID();
  for (let count = 0; count < SEARCH_RUN_LIMITS.sandbox; count += 1) {
    reserveSearchRunBudget(executionRun, "sandbox");
  }
  assert.throws(
    () => reserveSearchRunBudget(executionRun, "sandbox"),
    (error: unknown) => {
      assert.ok(error instanceof SearchError);
      assert.deepEqual(error.params, { limit: 20 });
      return true;
    }
  );
  // Other runs are independent.
  reserveSearchRunBudget(crypto.randomUUID(), "lightweight");
  reserveSearchRunBudget(crypto.randomUUID(), "in-process");
});

test("an idle run's budget starts over after the window", () => {
  resetSearchLimitsForTests();
  const run = crypto.randomUUID();
  for (let count = 0; count < SEARCH_RUN_LIMITS.lightweight; count += 1) {
    reserveSearchRunBudget(run, "lightweight");
  }
  later(31 * 60_000, () => reserveSearchRunBudget(run, "lightweight"));
});
