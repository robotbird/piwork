// biome-ignore-all lint/suspicious/useAwait: Test doubles implement the MCP service contract without awaiting.
import assert from "node:assert/strict";
import test from "node:test";
import { McpTimeoutError } from "@earendil-works/pi-mcp";
import {
  createPiWebAccessAdapter,
  PI_WEB_ACCESS_TIMEOUT_MS,
  piWebAccessPackageName,
} from "@/lib/search/adapters/pi-web-access";
import { SearchError } from "@/lib/search/errors";
import { createSearchGateway } from "@/lib/search/gateway";
import { resetSearchLimitsForTests } from "@/lib/search/limits";
import { productionSearchDeps } from "@/lib/search/runtime";
import {
  type ManagedSearchProfile,
  type WebAccessService,
  WebAccessUnavailableError,
} from "@/lib/web-access/mcp-host";
import {
  createSearchHarness,
  searchChannel,
  searchSettings,
} from "../../support/search-fixtures";

/**
 * The managed Pi Web Access adapter: one query, one provider, one credential
 * per call; text results are normalized without inventing fields; plugin and
 * transport failures become search error classes.
 */

const CREDENTIAL = { apiKey: "sk-managed-key", version: 2 };
const REQUEST = {
  apiKey: CREDENTIAL.apiKey,
  limit: 5,
  query: "AI news",
  signal: new AbortController().signal,
};
const TEXT = [
  "**Provider:** tavily",
  "",
  "OpenAI announced GPT-5 on stage.",
  "Source: OpenAI releases GPT-5 (https://openai.com/blog/gpt5)",
  "",
  "Second result.",
  "Source: Second (https://www.anthropic.com/news/claude)",
  "",
  "---",
  "",
  "**Sources:**",
  "1. OpenAI releases GPT-5",
  "   https://openai.com/blog/gpt5",
  "",
  "2. Second",
  "   https://www.anthropic.com/news/claude",
].join("\n");
type Provider = "brave" | "deepseek" | "exa" | "tavily";
type Call = {
  input: Record<string, unknown>;
  profile: ManagedSearchProfile;
};

/** Stands in for the plugin child; records exactly what the adapter passes. */
function fakeService(script: { error?: Error; text?: string } = {}) {
  const calls: Call[] = [];
  const service = {
    available: async () => true,
    search: async (profile: ManagedSearchProfile, input: Call["input"]) => {
      calls.push({ input, profile });
      if (script.error) {
        throw script.error;
      }
      return script.text ?? TEXT;
    },
  } as unknown as WebAccessService;
  return { calls, service };
}

function adapter(
  provider: Provider,
  script: { error?: Error; text?: string } = {}
) {
  const fake = fakeService(script);
  return {
    adapter: createPiWebAccessAdapter({
      credential: CREDENTIAL,
      provider,
      service: fake.service,
    }),
    calls: fake.calls,
  };
}

/** Runs an adapter call that must fail and returns its classified error. */
async function failure(run: () => Promise<unknown>): Promise<SearchError> {
  try {
    await run();
  } catch (error) {
    assert.ok(error instanceof SearchError, String(error));
    return error;
  }
  throw new Error("expected the call to fail");
}

test("capabilities are declared per provider, including the retry the plugin performs internally", () => {
  const tavily = adapter("tavily");
  assert.deepEqual(tavily.adapter.capabilities, {
    expandsBracketedQuery: true,
    hasPublishedDates: false,
    internalRetry: "none",
    maxExternalRequests: 1,
    maxQueryLength: 500,
    recency: "strict",
    timeoutMs: PI_WEB_ACCESS_TIMEOUT_MS,
  });
  assert.equal(
    adapter("brave").adapter.capabilities.internalRetry,
    "rate_limited_once"
  );
  assert.equal(adapter("brave").adapter.capabilities.maxExternalRequests, 2);
  assert.equal(adapter("deepseek").adapter.capabilities.recency, "approximate");
  assert.equal(adapter("deepseek").adapter.capabilities.maxQueryLength, 128);
  assert.equal(adapter("exa").adapter.capabilities.recency, "strict");
  assert.equal(
    tavily.calls.length,
    0,
    "declaring capabilities contacts nothing"
  );
});

test("each call passes one query and the pinned provider; results come from the text", async () => {
  const { adapter: managed, calls } = adapter("tavily");
  const result = await managed.search({
    ...REQUEST,
    limit: 2,
    recency: "week",
  });
  assert.deepEqual(calls, [
    {
      input: { numResults: 2, query: "AI news", recencyFilter: "week" },
      profile: {
        apiKey: "sk-managed-key",
        packageName: "pi-web-access",
        provider: "tavily",
      },
    },
  ]);
  // Not observable through MCP: the declared bound of this provider.
  assert.equal(result.externalRequests, 1);
  assert.equal(result.provider, "tavily");
  assert.equal(result.recency, "strict");
  assert.deepEqual(
    result.results.map((item) => [item.title, item.snippet, item.publishedAt]),
    [
      ["OpenAI releases GPT-5", "OpenAI announced GPT-5 on stage.", null],
      ["Second", "Second result.", null],
    ]
  );

  const plain = await managed.search(REQUEST);
  assert.equal("recencyFilter" in (calls[1]?.input ?? {}), false);
  assert.equal(plain.recency, "none");
});

test("the credential of this call reaches the plugin, so rotation applies at once", async () => {
  const { adapter: managed, calls } = adapter("deepseek", {
    text: TEXT.replace("**Provider:** tavily", "**Provider:** DeepSeek"),
  });
  const rotated = await managed.search({
    ...REQUEST,
    apiKey: "sk-rotated",
    recency: "day",
  });
  assert.equal(calls[0]?.profile.apiKey, "sk-rotated");
  assert.equal(calls[0]?.profile.provider, "deepseek");
  assert.equal(calls[0]?.profile.packageName, "pi-web-access");
  assert.equal(rotated.provider, "deepseek");
  assert.equal(
    rotated.recency,
    "approximate",
    "a date operator, not a strict filter"
  );
});

test("an empty result is a success with no results", async () => {
  const { adapter: managed } = adapter("exa", { text: "No results found." });
  assert.deepEqual(await managed.search(REQUEST), {
    externalRequests: 1,
    provider: "exa",
    recency: "none",
    results: [],
  });
});

test("plugin and transport failures become search error classes without their text", async () => {
  const limited = await failure(() =>
    adapter("brave", {
      text: "**Provider:** brave\n\nError: Brave error 429: slow down sk-live",
    }).adapter.search(REQUEST)
  );
  assert.equal(limited.code, "provider_rate_limited");
  assert.doesNotMatch(limited.message, /sk-live|slow down/);

  const timedOut = new McpTimeoutError(PI_WEB_ACCESS_TIMEOUT_MS);
  assert.equal(
    (
      await failure(() =>
        adapter("tavily", { error: timedOut }).adapter.search(REQUEST)
      )
    ).code,
    "search_timeout"
  );
  assert.equal(
    (
      await failure(() =>
        adapter("tavily", {
          error: new Error("connection closed"),
        }).adapter.search(REQUEST)
      )
    ).code,
    "provider_unavailable"
  );
  // An entry that is missing or unverified is an access problem: another channel may take over.
  assert.equal(
    (
      await failure(() =>
        adapter("tavily", {
          error: new WebAccessUnavailableError("not installed"),
        }).adapter.search(REQUEST)
      )
    ).code,
    "search_unconfigured"
  );

  const controller = new AbortController();
  controller.abort();
  assert.equal(
    (
      await failure(() =>
        adapter("exa", { error: new Error("aborted") }).adapter.search({
          ...REQUEST,
          signal: controller.signal,
        })
      )
    ).code,
    "search_timeout"
  );
});

test("DeepSeek's own query limit is enforced before the plugin is called", async () => {
  const { adapter: managed, calls } = adapter("deepseek");
  const long = "字".repeat(128);
  const rejected = await failure(() =>
    managed.search({ ...REQUEST, query: long, recency: "week" })
  );
  assert.equal(rejected.code, "search_query_too_long");
  assert.deepEqual(rejected.params, { limit: 128 });
  assert.equal(calls.length, 0);
  // Without the date operator the full length is usable.
  await managed.search({ ...REQUEST, query: long });
  assert.equal(calls.length, 1);
});

test("the package identity comes from the channel and defaults to the built-in package", () => {
  const channel = (publicConfig: Record<string, unknown>) =>
    searchChannel({ id: "pi-web-access-mcp", publicConfig });
  assert.equal(piWebAccessPackageName(channel({})), "pi-web-access");
  assert.equal(
    piWebAccessPackageName(channel({ package: " custom-name " })),
    "custom-name"
  );
});

test("production wiring: only a pinned, verified provider yields an adapter", async () => {
  const { calls, service } = fakeService();
  const deps = productionSearchDeps(service);
  const credential = { apiKey: "key-pi-web-access-mcp", version: 1 };
  const channel = (publicConfig: Record<string, unknown>) =>
    searchChannel({ id: "pi-web-access-mcp", publicConfig });
  assert.equal(
    deps.adapterFor(channel({}), credential),
    null,
    "provider not pinned"
  );
  assert.equal(
    deps.adapterFor(channel({ provider: "kimi" }), credential),
    null,
    "provider not on the verified list"
  );
  const brave = deps.adapterFor(channel({ provider: "brave" }), credential);
  assert.ok(brave);
  assert.equal(brave.capabilities.internalRetry, "rate_limited_once");
  assert.equal(await deps.accessReady(channel({ provider: "brave" })), true);
  assert.deepEqual(
    deps.adapterFor(searchChannel(), credential)?.capabilities.maxQueryLength,
    128
  );

  // The whole channel through the gateway, with the real adapter and service.
  resetSearchLimitsForTests();
  const harness = createSearchHarness();
  harness.deps.adapterFor = deps.adapterFor;
  harness.deps.accessReady = deps.accessReady;
  harness.policy = {
    channels: [channel({ provider: "tavily" })],
    settings: searchSettings({ primaryChannelId: "pi-web-access-mcp" }),
  };
  harness.credentials.add("pi-web-access-mcp");
  const result = await createSearchGateway({
    authorize: async () => undefined,
    deps: harness.deps,
    lane: "sandbox",
    runId: crypto.randomUUID(),
    userId: crypto.randomUUID(),
  })({ query: "AI news" });
  assert.equal(result.channel, "pi-web-access-mcp");
  assert.equal(result.provider, "tavily");
  assert.equal(result.results.length, 2);
  assert.equal(calls[0]?.input.query, "AI news");
  assert.equal(calls[0]?.profile.apiKey, "key-pi-web-access-mcp");
  assert.deepEqual(
    harness.records.map((record) => [
      record.channelId,
      record.externalRequests,
      record.actualProvider,
    ]),
    [["pi-web-access-mcp", 1, "tavily"]]
  );
});
