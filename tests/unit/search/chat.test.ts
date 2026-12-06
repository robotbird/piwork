// biome-ignore-all lint/suspicious/useAwait: Test doubles implement the gateway's async contracts without awaiting.
import "../../support/runtime-env";
import assert from "node:assert/strict";
import test from "node:test";
import { webSearchResultText } from "@/lib/ai/web-tools";
import { createRunBoundWebSearchTool } from "@/lib/search/chat";
import { SearchError } from "@/lib/search/errors";
import { type SearchResponse, WEB_SEARCH_TOOL } from "@/lib/search/protocol";

/**
 * platform_web_search for sessions that run in-process. The entry point only
 * declares the tool; the backend binds it to the real run id, and every call
 * of that run goes through one gateway keyed by that id. Policy, adapters,
 * records and the database-backed authorization are injected here.
 */

const USER = "00000000-0000-4000-8000-0000000000aa";
const MODEL = { id: "deepseek-flash", provider: "deepseek" };
const RESPONSE: SearchResponse = {
  channel: "deepseek",
  provider: "deepseek",
  recency: "approximate",
  results: [
    {
      publishedAt: null,
      snippet: "new release",
      title: "AI news",
      url: "https://news.example.org/a",
    },
  ],
};

type GatewayOptions = {
  authorize: () => Promise<void>;
  lane: string;
  runId: string;
  userId: string;
};

/** Records every gateway the bound tool creates and stands in for its execution. */
function gatewayLog() {
  const created: GatewayOptions[] = [];
  const calls: {
    context: { toolCallId?: string } | undefined;
    input: unknown;
    signal: AbortSignal | undefined;
  }[] = [];
  let respond: () => Promise<SearchResponse> = async () => RESPONSE;
  const createGateway = (options: GatewayOptions) => {
    created.push(options);
    return async (
      input: unknown,
      signal?: AbortSignal,
      context?: { toolCallId?: string }
    ) => {
      // The real gateway authorizes after it has validated the input.
      await options.authorize();
      calls.push({ context, input, signal });
      return respond();
    };
  };
  return {
    calls,
    created,
    createGateway,
    respondWith(run: () => Promise<SearchResponse>) {
      respond = run;
    },
  };
}

type Log = ReturnType<typeof gatewayLog>;

/** Every dependency is injected: these tests never reach the database. */
function boundTool(
  lane: "in-process" | "lightweight",
  log: Log,
  authorize: () => Promise<void> = async () => undefined
) {
  return createRunBoundWebSearchTool(
    {
      chatId: "00000000-0000-0000-0000-0000000000cc",
      lane,
      model: MODEL,
      userId: USER,
    },
    { authorize, createGateway: log.createGateway }
  );
}

test("no gateway exists until a run binds the tool; each run gets its own, keyed by its real run id", async () => {
  const log = gatewayLog();
  const tool = boundTool("lightweight", log);
  assert.equal(tool.name, WEB_SEARCH_TOOL);
  assert.deepEqual(log.created, [], "declaring the tool opens nothing");

  const first = tool.bind({ runId: "run-1" });
  const second = tool.bind({ runId: "run-2" });
  assert.notEqual(first, second);
  assert.equal(first.name, WEB_SEARCH_TOOL);
  assert.deepEqual(
    log.created.map(({ lane, runId, userId }) => ({ lane, runId, userId })),
    [
      { lane: "lightweight", runId: "run-1", userId: USER },
      { lane: "lightweight", runId: "run-2", userId: USER },
    ]
  );

  const { signal } = new AbortController();
  const input = { limit: 3, query: "news" };
  const result = await first.execute("tc-9", input, signal);
  // The gateway receives the very input the model sent, the signal and the
  // tool call id; nothing is parsed or copied on the way.
  assert.deepEqual(log.calls, [
    { context: { toolCallId: "tc-9" }, input, signal },
  ]);
  assert.equal(
    (result.content[0] as { text: string }).text,
    webSearchResultText(RESPONSE)
  );
  assert.deepEqual(result.details, {
    sources: [
      {
        publishedAt: null,
        snippet: "new release",
        title: "AI news",
        url: "https://news.example.org/a",
      },
    ],
  });
  // The other run's gateway was never executed.
  assert.equal(log.calls.length, 1);
});

test("the session shape decides the lane: a lightweight run and an execution run differ", () => {
  const log = gatewayLog();
  boundTool("lightweight", log).bind({ runId: "run-light" });
  boundTool("in-process", log).bind({ runId: "run-exec" });
  assert.deepEqual(
    log.created.map(({ lane, runId }) => ({ lane, runId })),
    [
      { lane: "lightweight", runId: "run-light" },
      { lane: "in-process", runId: "run-exec" },
    ]
  );
});

test("authorization is the host's closure and is consulted on every call before any search", async () => {
  const log = gatewayLog();
  let allowed = true;
  let checks = 0;
  const tool = boundTool("in-process", log, async () => {
    checks += 1;
    if (!allowed) {
      throw new Error("ownership");
    }
  });
  const bound = tool.bind({ runId: "run-1" });
  await bound.execute("tc-1", { query: "news" });
  assert.equal(checks, 1);
  assert.equal(log.calls.length, 1);

  // Access revoked between two calls of the same run: the second one stops.
  allowed = false;
  await assert.rejects(bound.execute("tc-2", { query: "news" }), /ownership/);
  assert.equal(checks, 2);
  assert.equal(log.calls.length, 1);
});

test("search failures reach the model exactly as the gateway reported them", async () => {
  const log = gatewayLog();
  const bound = boundTool("in-process", log).bind({ runId: "run-1" });
  log.respondWith(async () => {
    throw new SearchError("search_run_limit", { limit: 20 });
  });
  await assert.rejects(
    bound.execute("tc-1", { query: "news" }),
    (error: unknown) => {
      assert.ok(error instanceof SearchError);
      assert.equal(error.code, "search_run_limit");
      return true;
    }
  );
});
