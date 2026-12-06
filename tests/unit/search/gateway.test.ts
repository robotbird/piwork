// biome-ignore-all lint/suspicious/useAwait: Test doubles implement the gateway's async contracts without awaiting.
// biome-ignore-all lint/performance/noAwaitInLoops: Every case is one logical call whose budgets and records must be observed in order.
import assert from "node:assert/strict";
import test from "node:test";
import type { SearchAdapterResult } from "../../../lib/search/adapters/types";
import {
  isFallbackEligible,
  isSearchError,
  SEARCH_ERROR_CODES,
  SearchError,
} from "../../../lib/search/errors";
import {
  createSearchGateway,
  type SearchExecutor,
} from "../../../lib/search/gateway";
import {
  reserveSearchAdmission,
  resetSearchLimitsForTests,
} from "../../../lib/search/limits";
import {
  createSearchHarness,
  defaultAdapters,
  type FakeAdapter,
  fakeAdapter,
  type SearchHarness,
  searchChannel,
  searchSettings,
} from "../../support/search-fixtures";

const DEEPSEEK_EMPTY = {
  externalRequests: 1,
  provider: "deepseek",
  recency: "none" as const,
  results: [],
};
const TAVILY_EMPTY = { ...DEEPSEEK_EMPTY, provider: "tavily" };

function setup(
  options: {
    adapters?: Record<string, FakeAdapter>;
    policy?: SearchHarness["policy"];
  } = {}
) {
  resetSearchLimitsForTests();
  const harness = createSearchHarness({
    adapters: defaultAdapters(),
    ...options,
  });
  const scope = {
    lane: "sandbox" as const,
    runId: crypto.randomUUID(),
    userId: crypto.randomUUID(),
  };
  const state = { authorizations: 0, authorized: true };
  /** A gateway closure of the given run, as a bound tool would create. */
  const bind = (runId: string): SearchExecutor =>
    createSearchGateway({
      authorize: async () => {
        state.authorizations += 1;
        if (!state.authorized) {
          throw new Error("ownership");
        }
      },
      deps: harness.deps,
      ...scope,
      runId,
    });
  const gateway = () => bind(scope.runId);
  return { bind, gateway, harness, scope, state };
}

function withFallback(harness: SearchHarness, primaryValid = true) {
  harness.policy = {
    channels: [searchChannel(), searchChannel({ id: "tavily" })],
    settings: searchSettings({
      fallbackChannelId: "tavily",
      fallbackEnabled: true,
    }),
  };
  harness.credentials.add("tavily");
  if (!primaryValid) {
    harness.credentials.delete("deepseek");
  }
}

function callsOf(harness: SearchHarness, id: string): number {
  return (harness.adapters.get(id) as FakeAdapter).calls.length;
}

/** Runs a call that must fail and returns its classified error. */
async function rejection(run: () => Promise<unknown>): Promise<SearchError> {
  try {
    await run();
  } catch (error) {
    assert.ok(error instanceof SearchError, String(error));
    return error;
  }
  throw new Error("expected the call to be rejected");
}

test("no policy, a disabled switch or a failed read stop the call before authorization and admission", async () => {
  const { gateway, harness, state } = setup();
  harness.policy = { channels: harness.policy.channels, settings: null };
  assert.equal(
    (await rejection(() => gateway()({ query: "news" }))).code,
    "search_disabled"
  );
  harness.policy = {
    channels: harness.policy.channels,
    settings: searchSettings({ enabled: false }),
  };
  assert.equal(
    (await rejection(() => gateway()({ query: "news" }))).code,
    "search_disabled"
  );
  harness.deps.loadPolicy = async () => {
    throw new Error("relation SearchSettings does not exist");
  };
  const failed = await rejection(() => gateway()({ query: "news" }));
  assert.equal(failed.code, "settings_unavailable");
  assert.doesNotMatch(failed.message, /relation|SearchSettings/);
  assert.equal(isSearchError(failed), true);

  assert.equal(callsOf(harness, "deepseek"), 0, "no provider is contacted");
  assert.equal(state.authorizations, 0);
  assert.deepEqual(harness.records, []);
});

test("authorization failures never reach an adapter or a fallback", async () => {
  const { gateway, harness, state } = setup();
  withFallback(harness);
  state.authorized = false;
  const error = await rejection(() => gateway()({ query: "news" }));
  assert.equal(error.code, "search_unauthorized");
  assert.doesNotMatch(error.message, /ownership/);
  assert.equal(callsOf(harness, "deepseek") + callsOf(harness, "tavily"), 0);
});

test("the primary serves, the model cannot pick a provider, and one metadata record is written", async () => {
  const { gateway, harness, scope } = setup();
  harness.adapters.set(
    "deepseek",
    fakeAdapter({
      externalRequests: 1,
      provider: "deepseek",
      recency: "approximate",
      results: [
        {
          publishedAt: null,
          snippet: "s",
          title: "t",
          url: "https://news.example.org/a",
        },
        {
          publishedAt: null,
          snippet: "s2",
          title: "t2",
          url: "https://news.example.org/b",
        },
      ],
    })
  );
  const result = await gateway()({ query: "  news  " }, undefined, {
    toolCallId: "call-1",
  });
  assert.equal(result.channel, "deepseek");
  assert.equal(result.provider, "deepseek");
  assert.equal(result.recency, "approximate");
  assert.deepEqual(
    result.results.map((item) => item.url),
    ["https://news.example.org/a", "https://news.example.org/b"]
  );
  const [request] = (harness.adapters.get("deepseek") as FakeAdapter).calls;
  // The identity, the credential and the provider come from the host policy.
  assert.equal(request?.apiKey, "key-deepseek");
  assert.equal(request?.limit, 5);
  assert.equal(request?.query, "news");
  assert.deepEqual(harness.records, [
    {
      actualProvider: "deepseek",
      attempt: 1,
      channelId: "deepseek",
      durationMs: 0,
      errorCode: null,
      externalRequests: 1,
      lane: "sandbox",
      policyRevision: 3,
      resultCount: 2,
      runId: scope.runId,
      status: "passed",
      toolCallId: "call-1",
    },
  ]);
});

test("a locally invalid primary is one failed attempt without a request; the fallback then serves", async () => {
  const { gateway, harness } = setup();
  withFallback(harness, false);
  const result = await gateway()({ query: "news" });
  assert.equal(result.channel, "tavily");
  assert.equal(callsOf(harness, "deepseek"), 0);
  assert.equal(callsOf(harness, "tavily"), 1);
  assert.equal(
    harness.policyReads,
    2,
    "the policy is re-read before the fallback"
  );
  assert.deepEqual(
    harness.records.map((record) => [
      record.attempt,
      record.channelId,
      record.status,
      record.errorCode,
      record.externalRequests,
      record.durationMs,
    ]),
    [
      [1, "deepseek", "failed", "credential_unavailable", 0, 0],
      [2, "tavily", "passed", null, 1, 0],
    ]
  );
});

test("when nothing can serve, the primary's reason is returned without admission or records", async () => {
  const { bind, gateway, harness } = setup();
  harness.policy = {
    channels: [
      searchChannel({ enabled: false }),
      searchChannel({ id: "tavily" }),
    ],
    settings: searchSettings({ fallbackChannelId: "tavily" }),
  };
  assert.equal(
    (await rejection(() => gateway()({ query: "news" }))).code,
    "channel_disabled"
  );
  harness.policy = {
    channels: [searchChannel({ enabled: false })],
    settings: searchSettings({
      fallbackChannelId: "tavily",
      fallbackEnabled: true,
    }),
  };
  assert.equal(
    (await rejection(() => gateway()({ query: "news" }))).code,
    "channel_disabled",
    "an enabled but invalid fallback does not help"
  );
  harness.policy = {
    channels: [],
    settings: searchSettings({ primaryChannelId: null }),
  };
  assert.equal(
    (await rejection(() => gateway()({ query: "news" }))).code,
    "search_unconfigured"
  );
  harness.accessReady.delete("pi-web-access-mcp");
  harness.policy = {
    channels: [
      searchChannel({
        id: "pi-web-access-mcp",
        publicConfig: { provider: "tavily" },
      }),
    ],
    settings: searchSettings({ primaryChannelId: "pi-web-access-mcp" }),
  };
  assert.equal(
    (await rejection(() => gateway()({ query: "news" }))).code,
    "search_unconfigured",
    "plugin access not ready is a configuration gap"
  );
  assert.equal(callsOf(harness, "pi-web-access-mcp"), 0);
  assert.deepEqual(harness.records, []);

  // None of the rejected calls consumed the user's per-minute budget: twenty
  // more calls fit, each on its own run budget.
  harness.policy = { channels: [searchChannel()], settings: searchSettings() };
  for (let call = 0; call < 20; call += 1) {
    await bind(crypto.randomUUID())({ query: "news" });
  }
  assert.equal(
    (await rejection(() => bind(crypto.randomUUID())({ query: "news" }))).code,
    "search_rate_limited"
  );
});

test("each failure class decides the fallback exactly as the design table says", async () => {
  for (const code of SEARCH_ERROR_CODES) {
    for (const fallbackEnabled of [false, true]) {
      const { gateway, harness } = setup({
        adapters: {
          deepseek: fakeAdapter(new SearchError(code)),
          tavily: fakeAdapter(TAVILY_EMPTY),
        },
        policy: {
          channels: [searchChannel(), searchChannel({ id: "tavily" })],
          settings: searchSettings({
            fallbackChannelId: fallbackEnabled ? "tavily" : null,
            fallbackEnabled,
          }),
        },
      });
      const run = gateway()({ query: "news" });
      if (fallbackEnabled && isFallbackEligible(code)) {
        assert.equal(
          (await run).channel,
          "tavily",
          `${code} switches to the fallback`
        );
        assert.equal(callsOf(harness, "tavily"), 1);
        assert.deepEqual(
          harness.records.map((record) => [
            record.channelId,
            record.status,
            record.errorCode,
          ]),
          [
            ["deepseek", "failed", code],
            ["tavily", "passed", null],
          ]
        );
      } else {
        assert.equal(
          (await rejection(() => run)).code,
          code,
          `${code} is final`
        );
        assert.equal(callsOf(harness, "tavily"), 0, code);
        assert.equal(harness.records.length, 1, code);
      }
      assert.equal(callsOf(harness, "deepseek"), 1);
    }
  }
});

test("an adapter's own errors are classified and their details are dropped", async () => {
  const { gateway, harness } = setup({
    adapters: {
      deepseek: fakeAdapter(async () => {
        throw new TypeError("fetch failed: ECONNREFUSED 10.0.0.5 key-deepseek");
      }),
    },
  });
  const error = await rejection(() => gateway()({ query: "news" }));
  assert.equal(error.code, "provider_unavailable");
  assert.equal(
    harness.records[0]?.externalRequests,
    1,
    "recorded as the declared bound"
  );
  assert.doesNotMatch(
    `${error.message} ${String(error.cause ?? "")} ${JSON.stringify(harness.records)}`,
    /10\.0\.0\.5|key-deepseek|ECONNREFUSED/
  );
  assert.deepEqual(error.params, {});
});

test("the fallback is re-checked before it starts", async () => {
  const stoppedBy = async (
    during: (harness: SearchHarness) => void,
    what: string
  ) => {
    const { gateway, harness } = setup();
    withFallback(harness);
    harness.adapters.set(
      "deepseek",
      fakeAdapter(async () => {
        during(harness);
        throw new SearchError("provider_unavailable");
      })
    );
    const error = await rejection(() => gateway()({ query: "news" }));
    assert.equal(
      error.code,
      "provider_unavailable",
      `${what}: the primary's failure is kept`
    );
    assert.equal(
      callsOf(harness, "tavily"),
      0,
      `${what}: the fallback is not attempted`
    );
    assert.deepEqual(
      harness.records.map((record) => record.channelId),
      ["deepseek"],
      `${what}: no fallback attempt is recorded`
    );
  };
  await stoppedBy((harness) => {
    harness.policy.settings = searchSettings({ enabled: false });
  }, "switch turned off");
  await stoppedBy((harness) => {
    harness.policy.settings = searchSettings({
      fallbackChannelId: "tavily",
      fallbackEnabled: false,
    });
  }, "fallback turned off");
  await stoppedBy((harness) => {
    harness.policy.settings = searchSettings({
      fallbackChannelId: "deepseek",
      fallbackEnabled: true,
    });
  }, "fallback no longer this channel");
  await stoppedBy((harness) => {
    harness.credentials.delete("tavily");
  }, "fallback lost its credential");
  await stoppedBy((harness) => {
    harness.policy.channels = harness.policy.channels.map((channel) =>
      channel.id === "tavily" ? { ...channel, enabled: false } : channel
    );
  }, "fallback channel disabled");
});

test("the fallback attempt is recorded against the policy revision it was checked with", async () => {
  const { gateway, harness } = setup();
  withFallback(harness);
  harness.adapters.set(
    "deepseek",
    fakeAdapter(async () => {
      harness.policy.settings = {
        ...searchSettings({
          fallbackChannelId: "tavily",
          fallbackEnabled: true,
        }),
        revision: 7,
      };
      throw new SearchError("search_timeout");
    })
  );
  await gateway()({ query: "news" });
  assert.deepEqual(
    harness.records.map((record) => [record.channelId, record.policyRevision]),
    [
      ["deepseek", 3],
      ["tavily", 7],
    ]
  );
});

test("input errors are final: no request, no record, no fallback", async () => {
  const { gateway, harness } = setup();
  for (const input of [
    { query: " " },
    { limit: 9, query: "x" },
    { provider: "tavily", query: "x" },
    { query: "x", recency: "forever" },
    "x",
  ]) {
    harness.policyReads = 0;
    assert.equal(
      (await rejection(() => gateway()(input as never))).code,
      "search_invalid_input"
    );
    assert.equal(harness.policyReads, 0, "rejected before anything is read");
  }

  // Pi Web Access would expand an array-shaped query into many requests.
  const plugin = setup({
    policy: {
      channels: [
        searchChannel({
          id: "pi-web-access-mcp",
          publicConfig: { provider: "tavily" },
        }),
        searchChannel({ id: "tavily" }),
      ],
      settings: searchSettings({
        fallbackChannelId: "tavily",
        fallbackEnabled: true,
        primaryChannelId: "pi-web-access-mcp",
      }),
    },
  });
  const bracketed = await rejection(() =>
    plugin.gateway()({ query: ' ["a", "b"] ' })
  );
  assert.equal(bracketed.code, "search_invalid_input");
  assert.equal(callsOf(plugin.harness, "pi-web-access-mcp"), 0);
  assert.equal(callsOf(plugin.harness, "tavily"), 0);
  assert.deepEqual(plugin.harness.records, []);

  // Beyond the adapter's declared limit, also before any request.
  const long = setup();
  withFallback(long.harness);
  const tooLong = await rejection(() =>
    long.gateway()({ query: "字".repeat(129) })
  );
  assert.equal(tooLong.code, "search_query_too_long");
  assert.deepEqual(tooLong.params, { limit: 128 });
  assert.match(tooLong.message, /128/);
  assert.equal(
    callsOf(long.harness, "deepseek") + callsOf(long.harness, "tavily"),
    0
  );
  assert.deepEqual(long.harness.records, []);
});

test("the run budget is shared by every closure of the run; a fallback attempt is not a second unit", async () => {
  const harness = createSearchHarness({ adapters: defaultAdapters() });
  resetSearchLimitsForTests();
  withFallback(harness, false);
  const runId = crypto.randomUUID();
  // Every call creates a new gateway closure, as a bound tool would.
  const run = (lane: "lightweight" | "in-process", id = runId) =>
    createSearchGateway({
      authorize: async () => undefined,
      deps: harness.deps,
      lane,
      runId: id,
      userId: crypto.randomUUID(),
    });
  for (let call = 0; call < 6; call += 1) {
    assert.equal(
      (await run("lightweight")({ query: "news" })).channel,
      "tavily"
    );
  }
  const seventh = await rejection(() => run("lightweight")({ query: "news" }));
  assert.equal(seventh.code, "search_run_limit");
  assert.deepEqual(seventh.params, { limit: 6 });
  assert.equal(callsOf(harness, "tavily"), 6);

  // A run of an execution shape gets the larger budget.
  const executionRun = crypto.randomUUID();
  for (let call = 0; call < 20; call += 1) {
    assert.equal(
      (await run("in-process", executionRun)({ query: "news" })).channel,
      "tavily"
    );
  }
  const twentyFirst = await rejection(() =>
    run("in-process", executionRun)({ query: "news" })
  );
  assert.deepEqual(twentyFirst.params, { limit: 20 });
  // The lightweight run is still exhausted; a fresh run is not.
  assert.equal(
    (await rejection(() => run("lightweight")({ query: "news" }))).code,
    "search_run_limit"
  );
  assert.equal(
    (await run("lightweight", crypto.randomUUID())({ query: "news" })).channel,
    "tavily"
  );
});

test("admission is taken once per logical call and released exactly once", async () => {
  const { gateway, harness, scope } = setup();
  withFallback(harness, false);
  // A completed call that used the fallback.
  await gateway()({ query: "news" });
  let open!: () => void;
  const gate = new Promise<void>((resolve) => {
    open = resolve;
  });
  harness.adapters.set(
    "tavily",
    fakeAdapter(async () => {
      await gate;
      return TAVILY_EMPTY;
    })
  );
  // A double release would leave the user's concurrency counter below zero
  // and let a third call in.
  const running = [gateway()({ query: "a" }), gateway()({ query: "b" })];
  await new Promise((resolve) => setImmediate(resolve));
  const third = await rejection(() => gateway()({ query: "c" }));
  assert.equal(third.code, "search_rate_limited");
  open();
  await Promise.all(running);

  // After everything settled the user can hold exactly two slots again.
  const held = [
    reserveSearchAdmission(scope.userId),
    reserveSearchAdmission(scope.userId),
  ];
  assert.throws(() => reserveSearchAdmission(scope.userId), SearchError);
  for (const release of held) {
    release();
  }
});

test("cancellation ends the call at once, also between primary and fallback", async () => {
  const { gateway, harness } = setup();
  withFallback(harness);
  harness.adapters.set(
    "deepseek",
    fakeAdapter(
      (request) =>
        new Promise<SearchAdapterResult>((_resolve, reject) => {
          request.signal.addEventListener(
            "abort",
            () => reject(new DOMException("aborted", "AbortError")),
            { once: true }
          );
        })
    )
  );
  const controller = new AbortController();
  const run = gateway()({ query: "news" }, controller.signal);
  await new Promise((resolve) => setImmediate(resolve));
  controller.abort(new Error("user stopped"));
  await assert.rejects(run, /user stopped/);
  assert.equal(callsOf(harness, "tavily"), 0);
  assert.deepEqual(
    harness.records,
    [],
    "an interrupted attempt is not a provider result"
  );
  // The admission was released.
  harness.adapters.set("deepseek", fakeAdapter(DEEPSEEK_EMPTY));
  assert.equal((await gateway()({ query: "news" })).channel, "deepseek");
});

test("a failed fallback is final and both attempts are recorded", async () => {
  const { gateway, harness } = setup({
    adapters: {
      deepseek: fakeAdapter(new SearchError("provider_auth_rejected")),
      tavily: fakeAdapter(new SearchError("provider_rate_limited")),
    },
  });
  withFallback(harness);
  const error = await rejection(() => gateway()({ query: "news" }));
  assert.equal(error.code, "provider_rate_limited");
  assert.deepEqual(
    harness.records.map((record) => [
      record.attempt,
      record.channelId,
      record.errorCode,
      record.externalRequests,
    ]),
    [
      [1, "deepseek", "provider_auth_rejected", 1],
      [2, "tavily", "provider_rate_limited", 1],
    ]
  );
});

test("call records are best effort: losing them never affects the result", async () => {
  const { gateway, harness } = setup();
  harness.recordFailures = true;
  const warnings: unknown[] = [];
  const original = console.warn;
  console.warn = (...args: unknown[]) => {
    warnings.push(args);
  };
  try {
    assert.equal((await gateway()({ query: "news" })).channel, "deepseek");
  } finally {
    console.warn = original;
  }
  assert.equal(warnings.length, 1);
  assert.doesNotMatch(JSON.stringify(warnings), /database down/);
});

test("an inconsistent policy never tries one channel twice, and a missing adapter is a local failure", async () => {
  const same = setup({
    adapters: {
      deepseek: fakeAdapter(new SearchError("provider_unavailable")),
    },
  });
  same.harness.policy = {
    channels: [searchChannel()],
    settings: searchSettings({
      fallbackChannelId: "deepseek",
      fallbackEnabled: true,
    }),
  };
  assert.equal(
    (await rejection(() => same.gateway()({ query: "news" }))).code,
    "provider_unavailable"
  );
  assert.equal(callsOf(same.harness, "deepseek"), 1);

  const missing = setup({
    adapters: { tavily: fakeAdapter(TAVILY_EMPTY) },
  });
  withFallback(missing.harness);
  assert.equal((await missing.gateway()({ query: "news" })).channel, "tavily");
  assert.deepEqual(
    missing.harness.records.map((record) => [
      record.channelId,
      record.errorCode,
      record.externalRequests,
    ]),
    [
      ["deepseek", "search_unconfigured", 0],
      ["tavily", null, 1],
    ]
  );
});

test("without a selected primary the enabled fallback serves and the missing primary is recorded", async () => {
  const { gateway, harness } = setup();
  withFallback(harness);
  harness.policy.settings = searchSettings({
    fallbackChannelId: "tavily",
    fallbackEnabled: true,
    primaryChannelId: null,
  });
  const result = await gateway()({ query: "news" });
  assert.equal(result.channel, "tavily");
  assert.deepEqual(
    harness.records.map((record) => [
      record.attempt,
      record.channelId,
      record.status,
      record.errorCode,
    ]),
    [
      [1, null, "failed", "search_unconfigured"],
      [2, "tavily", "passed", null],
    ]
  );
});
