// biome-ignore-all lint/suspicious/useAwait: Fetch doubles implement the fetch contract without awaiting.
// biome-ignore-all lint/performance/noAwaitInLoops: Every failure case is a separate adapter call that must be observed on its own.
import assert from "node:assert/strict";
import test from "node:test";
import {
  buildDeepSeekQuery,
  createDeepSeekAdapter,
  DEEPSEEK_MAX_QUERY_LENGTH,
  DEEPSEEK_SEARCH_URL,
} from "../../../lib/search/adapters/deepseek";
import {
  createTavilyAdapter,
  TAVILY_SEARCH_URL,
} from "../../../lib/search/adapters/tavily";
import { SearchError } from "../../../lib/search/errors";

const KEY = "sk-test-secret-not-for-model";
const REQUEST = {
  apiKey: KEY,
  limit: 5,
  query: "AI news",
  signal: new AbortController().signal,
};
const json = (value: unknown) => Response.json(value);
const NOW = Date.parse("2026-12-06T00:00:00Z");

type Captured = {
  body: Record<string, unknown>;
  headers: Headers;
  init: RequestInit;
  url: string;
};

/** A fetch double that records requests and answers with `respond`. */
function capture(respond: () => Response) {
  const calls: Captured[] = [];
  const fetchImpl: typeof fetch = async (input, init) => {
    calls.push({
      body: JSON.parse(String(init?.body)),
      headers: new Headers(init?.headers),
      init: init ?? {},
      url: String(input),
    });
    return respond();
  };
  return { calls, fetchImpl };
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

test("Tavily: one fixed POST with a strict time range and bounded public sources", async () => {
  const { calls, fetchImpl } = capture(() =>
    json({
      answer: "discarded",
      api_key: "never pass through",
      results: [
        { content: "摘要", title: "新闻", url: "https://news.example.org/a" },
        { content: "x", title: "duplicate", url: "https://news.example.org/a" },
        { content: "x", title: "Bad", url: "javascript:alert(1)" },
        { content: "x", title: "local", url: "http://169.254.169.254/latest" },
        {
          content: "x".repeat(5000),
          published_date: "2026-10-04",
          title: "Long".repeat(200),
          url: "https://news.example.org/b",
        },
        {
          content: "x",
          published_date: "Yesterday maybe",
          title: "date",
          url: "https://news.example.org/c",
        },
        { content: "x", title: "no url" },
      ],
    })
  );
  const adapter = createTavilyAdapter(fetchImpl);
  const result = await adapter.search({
    ...REQUEST,
    limit: 8,
    recency: "week",
  });
  assert.equal(calls.length, 1);
  const [call] = calls;
  assert.equal(call?.url, TAVILY_SEARCH_URL);
  assert.equal(call?.init.redirect, "error");
  assert.equal(call?.init.cache, "no-store");
  assert.equal(call?.headers.get("Authorization"), `Bearer ${KEY}`);
  assert.deepEqual(call?.body, {
    include_answer: false,
    include_images: false,
    include_published_date: true,
    include_raw_content: false,
    max_results: 8,
    query: "AI news",
    search_depth: "basic",
    time_range: "week",
  });
  assert.deepEqual(
    {
      externalRequests: result.externalRequests,
      provider: result.provider,
      recency: result.recency,
    },
    { externalRequests: 1, provider: "tavily", recency: "strict" }
  );
  assert.deepEqual(
    result.results.map((item) => [item.title, item.publishedAt]),
    [
      ["新闻", null],
      ["Long".repeat(200).slice(0, 250), "2026-10-04"],
      ["date", null],
    ]
  );
  assert.equal(result.results[1]?.snippet.length, 1200);
  assert.ok(!JSON.stringify(result).includes("never pass through"));
  assert.equal(adapter.capabilities.recency, "strict");
  assert.equal(adapter.capabilities.internalRetry, "none");

  // Without recency no time filter is sent, and the result says so.
  const plain = await adapter.search(REQUEST);
  assert.equal("time_range" in (calls[1]?.body ?? {}), false);
  assert.equal(plain.recency, "none");
});

test("DeepSeek: one POST; a recency becomes an approximate after: operator", async () => {
  const { calls, fetchImpl } = capture(() =>
    json({
      results: [
        {
          date: "2026-02-03T00:00:00Z",
          snippet: "short",
          summary: "long summary body",
          title: "DeepSeek result",
          url: "https://news.example.org/b",
        },
        {
          date: null,
          snippet: "x",
          title: "Local",
          url: "http://localhost/secret",
        },
        {
          date: "not a date",
          snippet: "only snippet",
          title: "Snippet only",
          url: "https://news.example.org/c",
        },
      ],
    })
  );
  const adapter = createDeepSeekAdapter(fetchImpl);
  assert.equal(adapter.capabilities.maxQueryLength, DEEPSEEK_MAX_QUERY_LENGTH);
  assert.equal(adapter.capabilities.recency, "approximate");
  const result = await adapter.search({ ...REQUEST, limit: 3, recency: "day" });
  assert.equal(calls.length, 1);
  assert.equal(calls[0]?.url, DEEPSEEK_SEARCH_URL);
  assert.equal(calls[0]?.init.redirect, "error");
  assert.equal(calls[0]?.init.cache, "no-store");
  assert.equal(calls[0]?.headers.get("Authorization"), `Bearer ${KEY}`);
  const body = calls[0]?.body ?? {};
  assert.equal(body.count, 3);
  assert.equal(body.ori_question, "AI news");
  assert.match(String(body.query), /^AI news after:\d{4}-\d{2}-\d{2}$/);
  assert.deepEqual(
    {
      externalRequests: result.externalRequests,
      provider: result.provider,
      recency: result.recency,
    },
    { externalRequests: 1, provider: "deepseek", recency: "approximate" }
  );
  assert.deepEqual(
    result.results.map((item) => [item.title, item.snippet, item.publishedAt]),
    [
      ["DeepSeek result", "long summary body", "2026-02-03T00:00:00Z"],
      ["Snippet only", "only snippet", null],
    ],
    "the long summary wins, local hosts are dropped, unknown dates stay null"
  );

  // Without recency the query is sent unchanged and `count` stays in range.
  const plain = await adapter.search({ ...REQUEST, limit: 60 });
  assert.equal(calls[1]?.body.query, "AI news");
  assert.equal(calls[1]?.body.count, 50);
  assert.equal(plain.recency, "none");
});

test("DeepSeek: the date operator uses the same day counts as the plugin and counts characters", () => {
  assert.equal(buildDeepSeekQuery("比亚迪 三季报", undefined), "比亚迪 三季报");
  assert.equal(buildDeepSeekQuery("news", "day", NOW), "news after:2026-12-05");
  assert.equal(
    buildDeepSeekQuery("news", "week", NOW),
    "news after:2026-11-29"
  );
  assert.equal(
    buildDeepSeekQuery("news", "month", NOW),
    "news after:2026-11-06"
  );
  assert.equal(
    buildDeepSeekQuery("news", "year", NOW),
    "news after:2025-12-06"
  );
  // 110 emoji are 110 characters (220 UTF-16 units); the built query fits.
  const emoji = "😀".repeat(110);
  const built = buildDeepSeekQuery(emoji, "year", NOW);
  assert.equal([...built].length, 127);
  assert.equal(built.length, 237);
});

test("DeepSeek: a query the date operator pushes past 128 characters is rejected before any request", async () => {
  const { calls, fetchImpl } = capture(() => json({ results: [] }));
  const adapter = createDeepSeekAdapter(fetchImpl);
  const exactly128 = "字".repeat(DEEPSEEK_MAX_QUERY_LENGTH);
  const tooLong = await failure(() =>
    adapter.search({ ...REQUEST, query: exactly128, recency: "week" })
  );
  assert.equal(tooLong.code, "search_query_too_long");
  assert.deepEqual(tooLong.params, { limit: 128 });
  assert.equal(calls.length, 0);
  // Without the operator the full length is usable; an empty result is a success.
  const result = await adapter.search({ ...REQUEST, query: exactly128 });
  assert.equal(calls.length, 1);
  assert.deepEqual(result.results, []);
});

test("provider failures are classified without leaking bodies, keys or addresses; nothing is retried", async () => {
  const cases: [() => Response | Error, string][] = [
    [
      () => new Response("test-secret-not-for-model", { status: 429 }),
      "provider_rate_limited",
    ],
    [() => new Response(KEY, { status: 401 }), "provider_auth_rejected"],
    [
      () => new Response("forbidden", { status: 403 }),
      "provider_auth_rejected",
    ],
    [() => new Response("bad request", { status: 400 }), "provider_rejected"],
    [
      () => new Response("insufficient balance", { status: 402 }),
      "provider_rejected",
    ],
    [() => new Response("not found", { status: 404 }), "provider_rejected"],
    [() => new Response("unprocessable", { status: 422 }), "provider_rejected"],
    [() => new Response("boom", { status: 500 }), "provider_unavailable"],
    [() => new Response("gateway", { status: 502 }), "provider_unavailable"],
    [() => new Response("gateway", { status: 504 }), "provider_unavailable"],
    [
      () =>
        new Response("<html>provider failure</html>", {
          headers: { "Content-Type": "text/html" },
        }),
      "provider_unavailable",
    ],
    [
      () =>
        new Response("{bad-json", {
          headers: { "Content-Type": "application/json" },
        }),
      "provider_unavailable",
    ],
    [() => json({ results: "invalid" }), "provider_unavailable"],
    [
      () => json({ ignored: "x".repeat(270_000), results: [] }),
      "provider_unavailable",
    ],
    [
      () => new TypeError("fetch failed: ECONNREFUSED 10.0.0.5"),
      "provider_unavailable",
    ],
  ];
  for (const createAdapter of [createTavilyAdapter, createDeepSeekAdapter]) {
    for (const [index, [respond, code]] of cases.entries()) {
      const { calls, fetchImpl } = capture(() => {
        const outcome = respond();
        if (outcome instanceof Error) {
          throw outcome;
        }
        return outcome;
      });
      const error = await failure(() =>
        createAdapter(fetchImpl).search({ ...REQUEST, query: `case-${index}` })
      );
      assert.equal(error.code, code, `${createAdapter.name} case ${index}`);
      assert.equal(calls.length, 1, "no retry");
      const text = `${error.message} ${JSON.stringify(error.params)} ${String(error.cause ?? "")}`;
      for (const secret of [
        "test-secret",
        KEY,
        "10.0.0.5",
        "insufficient balance",
      ]) {
        assert.ok(!text.includes(secret), `${code} leaked ${secret}`);
      }
    }
  }
});

test("an aborted attempt is reported as a timeout", async () => {
  let observed: AbortSignal | null | undefined;
  const fetchImpl: typeof fetch = (_input, init) =>
    new Promise((_resolve, reject) => {
      const signal = init?.signal;
      observed = signal;
      const aborted = () => reject(new DOMException("aborted", "AbortError"));
      if (signal?.aborted) {
        aborted();
        return;
      }
      signal?.addEventListener("abort", aborted, { once: true });
    });
  const controller = new AbortController();
  controller.abort();
  const error = await failure(() =>
    createDeepSeekAdapter(fetchImpl).search({
      ...REQUEST,
      signal: controller.signal,
    })
  );
  assert.equal(error.code, "search_timeout");
  assert.equal(observed?.aborted, true);
});
