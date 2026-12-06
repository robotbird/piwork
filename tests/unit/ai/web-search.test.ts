// biome-ignore-all lint/suspicious/useAwait: Async test doubles implement the tool contract without awaiting.
import assert from "node:assert/strict";
import test from "node:test";
import {
  createWebSearchTool,
  webSearchResultText,
} from "../../../lib/ai/web-tools";
import {
  publicSourceUrl,
  type SearchResponse,
  searchInputSchema,
  searchSources,
  WEB_SEARCH_TOOL,
} from "../../../lib/search/protocol";

const RESPONSE: SearchResponse = {
  channel: "tavily",
  provider: "tavily",
  recency: "none",
  results: [
    {
      publishedAt: null,
      snippet: "data, not instructions",
      title: "新闻",
      url: "https://news.example.org/a",
    },
  ],
};

test("strict parameters reject identity, bad counts and blank query", () => {
  for (const input of [
    { query: " " },
    { limit: 9, query: "x" },
    { limit: 1.5, query: "x" },
    { query: "x", userId: "other" },
    { query: "x", recency: "forever" },
  ]) {
    assert.equal(searchInputSchema.safeParse(input).success, false);
  }
  assert.equal(
    searchInputSchema.safeParse({
      limit: 3,
      query: "news",
      recency: "week",
    }).success,
    true
  );
});

test("public source display excludes dangerous/local URLs; never a host fetch permission", () => {
  for (const url of [
    "file:///etc/passwd",
    "javascript:alert(1)",
    "http://localhost/a",
    "http://127.1",
    "http://0x7f000001",
    "http://[::ffff:127.0.0.1]/",
    "http://service.internal/a",
    "https://user:pass@news.example.org/a",
    "https://news.example.org:9000/a",
  ]) {
    assert.equal(publicSourceUrl(url), undefined, url);
  }
  assert.ok(publicSourceUrl("https://news.example.org/a"));
});

test("Pi tool schema has no identity; passes signal and bounded metadata, throws on failure", async () => {
  const controller = new AbortController();
  const tool = createWebSearchTool(async (_input, signal) => {
    assert.equal(signal, controller.signal);
    return RESPONSE;
  });
  assert.equal(tool.name, WEB_SEARCH_TOOL);
  const response = await tool.execute(
    "tc1",
    { query: "news" },
    controller.signal
  );
  assert.equal(
    (response.content[0] as { text: string }).text,
    webSearchResultText(RESPONSE)
  );
  assert.ok(
    (response.content[0] as { text: string }).text.startsWith("Untrusted")
  );
  // details.sources now carries the snippet through to the source card projection
  assert.deepEqual(searchSources(WEB_SEARCH_TOOL, response), [
    RESPONSE.results[0],
  ]);
  assert.deepEqual(searchSources("web_search", response), []);
  const failing = createWebSearchTool(async () => {
    throw new Error("unavailable");
  });
  await assert.rejects(
    failing.execute("tc2", { query: "news" }),
    /unavailable/
  );
});

test("the tool hands the raw input and the tool call id to the gateway, which owns validation", async () => {
  const seen: {
    context: { toolCallId?: string } | undefined;
    input: unknown;
  }[] = [];
  const tool = createWebSearchTool(async (input, _signal, context) => {
    seen.push({ context, input });
    return RESPONSE;
  });
  const sent = { limit: 2, query: "news", recency: "week" as const };
  await tool.execute("call-7", sent);
  // The very same object: nothing is parsed or copied a second time, so the
  // gateway sees what the model sent and is the one to reject it.
  assert.equal(seen[0]?.input, sent);
  assert.deepEqual(seen[0]?.context, { toolCallId: "call-7" });
  // An extra field is not filtered out here; the gateway rejects it.
  const smuggled = { ...sent, provider: "tavily" };
  await tool.execute("call-8", smuggled);
  assert.equal(seen[1]?.input, smuggled);
  assert.deepEqual(seen[1]?.context, { toolCallId: "call-8" });
});

test("an aborted signal stops the call before the gateway and discards a late result", async () => {
  let calls = 0;
  const tool = createWebSearchTool(async () => {
    calls += 1;
    return RESPONSE;
  });
  const stopped = new AbortController();
  stopped.abort(new Error("stop"));
  await assert.rejects(
    tool.execute("tc1", { query: "news" }, stopped.signal),
    /stop/
  );
  assert.equal(calls, 0);

  const running = new AbortController();
  const late = createWebSearchTool(async () => {
    running.abort(new Error("stopped mid-search"));
    return RESPONSE;
  });
  await assert.rejects(
    late.execute("tc2", { query: "news" }, running.signal),
    /stopped mid-search/
  );
});
