// biome-ignore-all lint/suspicious/useAwait: Test doubles implement the bridge's async contracts without awaiting.
// biome-ignore-all lint/performance/noAwaitInLoops: Budget cases are one logical call each and must run in order.
import "../../support/runtime-env";
import assert from "node:assert/strict";
import test from "node:test";
import { createWebSearchTool, webSearchResultText } from "@/lib/ai/web-tools";
import { HostToolsError } from "@/lib/runtime/inference-proxy/host-tools";
import { SEARCH_ERROR_CODES, SearchError } from "@/lib/search/errors";
import { createSearchGateway } from "@/lib/search/gateway";
import { resetSearchLimitsForTests } from "@/lib/search/limits";
import {
  type SearchResponse,
  type SearchSource,
  WEB_SEARCH_TOOL,
} from "@/lib/search/protocol";
import {
  createWebSearchBridgeTool,
  createWebSearchExecutor,
  createWebSearchHostTool,
  WEB_SEARCH_HOST_TOOL_NAME,
  type WebSearchExecutor,
} from "@/lib/web-access/host-tool";
import {
  type AdapterScript,
  createSearchHarness,
  fakeAdapter,
  type SearchHarness,
} from "../../support/search-fixtures";

/**
 * platform_web_search over the sandbox host tools bridge, executed by the
 * unified gateway: identity comes from the token grant, input is strict,
 * failures become relayable messages and budgets use the real run id.
 */

const CHAT = "00000000-0000-0000-0000-0000000000cc";
const USER = "00000000-0000-4000-8000-0000000000aa";
const MODEL = { id: "deepseek-flash", provider: "deepseek" };
const SOURCE: SearchSource = {
  publishedAt: "2026-02-03T00:00:00Z",
  snippet: "new release",
  title: "AI news",
  url: "https://news.example.org/a",
};
const ADAPTER_RESULT = {
  externalRequests: 1,
  provider: "deepseek",
  recency: "approximate" as const,
  results: [SOURCE],
};
const RESPONSE: SearchResponse = {
  channel: "deepseek",
  provider: "deepseek",
  recency: "approximate",
  results: [SOURCE],
};
const GRANT = {
  hostTools: {
    idempotencyKey: "message-1",
    tools: ["platform_web_search"],
    userId: USER,
  },
  runId: "run-bridge-1",
};
const { hostTools } = GRANT;
const CALL = {
  chatId: CHAT,
  input: { query: "ai news" } as unknown,
  model: MODEL,
  runId: "run-1",
  signal: new AbortController().signal,
  userId: USER,
};

function harnessWith(script: AdapterScript = ADAPTER_RESULT) {
  resetSearchLimitsForTests();
  return createSearchHarness({ adapters: { deepseek: fakeAdapter(script) } });
}

/** The real executor with the real gateway; only policy, adapters and records are faked. */
function executorWith(
  harness: SearchHarness,
  authorize: (identity: {
    chatId: string;
    model: { id: string; provider: string };
    userId: string;
  }) => Promise<void> = async () => undefined
): WebSearchExecutor {
  return createWebSearchExecutor({
    authorize,
    createGateway: (options) =>
      createSearchGateway({ ...options, deps: harness.deps, lane: "sandbox" }),
  });
}

function callsOf(harness: SearchHarness): number {
  return harness.adapters.get("deepseek")?.calls.length ?? 0;
}

test("a bridged call is one run of the unified gateway; identity comes from the grant", async () => {
  const harness = harnessWith();
  const seen: unknown[] = [];
  const execute = executorWith(harness, async (identity) => {
    seen.push(identity);
  });
  const result = await execute({
    ...CALL,
    input: { limit: 2, query: "ai news" },
  });
  assert.equal(result.content[0]?.type, "text");
  // Both tool paths say the same thing about the same result, limits included.
  assert.equal(result.content[0]?.text, webSearchResultText(RESPONSE));
  assert.match(
    result.content[0]?.text ?? "",
    /Note: The requested time filter was applied approximately/
  );
  assert.deepEqual(result.sources, [SOURCE]);
  assert.deepEqual(seen, [{ chatId: CHAT, model: MODEL, userId: USER }]);
  assert.deepEqual(
    harness.records.map((record) => [
      record.runId,
      record.lane,
      record.channelId,
    ]),
    [["run-1", "sandbox", "deepseek"]],
    "budgets and records are keyed by the real run id"
  );
});

test("the tool text states the limits of the channel that served the call", () => {
  const results: SearchResponse["results"] = [];
  const plugin = {
    channel: "pi-web-access-mcp" as const,
    provider: "tavily",
    results,
  };
  assert.match(
    webSearchResultText({ ...plugin, recency: "strict" }),
    /Note: Publication dates are not available from this search channel/
  );
  assert.doesNotMatch(
    webSearchResultText({ ...plugin, recency: "strict" }),
    /time filter/
  );
  assert.match(
    webSearchResultText({
      ...plugin,
      channel: "tavily",
      recency: "unsupported",
    }),
    /Note: This search channel does not support time filtering/
  );
  assert.equal(
    /Note:/.test(
      webSearchResultText({ ...plugin, channel: "tavily", recency: "none" })
    ),
    false,
    "no limit to report, no note"
  );
});

test("extra fields are rejected before anything is read; identity cannot be injected", async () => {
  let authorized = 0;
  const harness = harnessWith();
  const execute = executorWith(harness, async () => {
    authorized += 1;
  });
  for (const input of [
    { query: "x", userId: "evil" },
    { limit: 9, query: "x" },
    { provider: "tavily", query: "x" },
    "x",
  ]) {
    await assert.rejects(
      execute({ ...CALL, input }),
      (error: unknown) =>
        error instanceof HostToolsError && error.code === "invalid_input"
    );
  }
  assert.equal(authorized, 0);
  assert.equal(harness.policyReads, 0);
  assert.equal(callsOf(harness), 0);
});

test("authorization failures become one relayable message without details", async () => {
  const harness = harnessWith();
  const execute = executorWith(harness, async () => {
    throw new Error("ownership 10.0.0.5");
  });
  await assert.rejects(execute(CALL), (error: unknown) => {
    assert.ok(error instanceof HostToolsError);
    assert.equal(error.code, "task_failed");
    assert.match(error.message, /授权失败/);
    assert.doesNotMatch(error.message, /ownership|10\.0\.0\.5/);
    return true;
  });
  assert.equal(callsOf(harness), 0);
});

test("every search failure class maps to a bridge error carrying the localized text only", async () => {
  for (const code of SEARCH_ERROR_CODES) {
    const harness = harnessWith(new SearchError(code));
    await assert.rejects(executorWith(harness)(CALL), (error: unknown) => {
      assert.ok(error instanceof HostToolsError, code);
      assert.equal(
        error.code,
        code === "search_invalid_input" || code === "search_query_too_long"
          ? "invalid_input"
          : "task_failed",
        code
      );
      assert.ok(error.message.length > 0, code);
      return true;
    });
  }
  // A transport error that is not a search error still becomes the generic text.
  const harness = harnessWith(async () => {
    throw new TypeError("ECONNREFUSED 10.0.0.5");
  });
  await assert.rejects(executorWith(harness)(CALL), (error: unknown) => {
    assert.ok(error instanceof HostToolsError);
    assert.equal(error.code, "task_failed");
    assert.match(error.message, /尚未获得搜索结果/);
    assert.doesNotMatch(error.message, /ECONNREFUSED|10\.0\.0\.5/);
    return true;
  });
});

test("cancellation is passed through as cancellation, not as a search failure", async () => {
  const harness = harnessWith();
  const controller = new AbortController();
  const run = executorWith(harness)({ ...CALL, signal: controller.signal });
  controller.abort(new Error("user stopped"));
  await assert.rejects(run, /user stopped/);
});

test("the per-run budget follows the run id of the grant", async () => {
  const harness = harnessWith();
  const execute = executorWith(harness);
  // Two users alternate so the per-minute admission of neither runs out.
  const budgeted = (call: number) => ({
    ...CALL,
    input: { query: `q${call}` },
    runId: "run-budget",
    userId: `${USER.slice(0, -1)}${call % 2}`,
  });
  for (let call = 0; call < 20; call += 1) {
    await execute(budgeted(call));
  }
  await assert.rejects(
    execute(budgeted(20)),
    (error: unknown) =>
      error instanceof HostToolsError &&
      error.code === "task_failed" &&
      /20/.test(error.message)
  );
  // The same user on another run is unaffected.
  await execute({ ...budgeted(20), runId: "run-other" });
  assert.equal(callsOf(harness), 21);
});

test("HostTool adapter: identity is taken from the token grant; sources go to details.sources", async () => {
  const calls: Parameters<WebSearchExecutor>[0][] = [];
  const execute: WebSearchExecutor = async (input) => {
    calls.push(input);
    return {
      content: [{ text: "result", type: "text" }],
      sources: [SOURCE],
    };
  };
  const tool = createWebSearchHostTool(execute);
  const { signal } = new AbortController();
  const result = await tool({
    grant: {
      chatId: CHAT,
      grants: [{ model: MODEL.id, provider: MODEL.provider }],
      ...GRANT,
    },
    hostTools,
    input: { query: "ai news" },
    signal,
  });
  assert.deepEqual(calls, [
    {
      chatId: CHAT,
      input: { query: "ai news" },
      model: MODEL,
      runId: "run-bridge-1",
      signal,
      userId: USER,
    },
  ]);
  assert.deepEqual(result.details, { sources: [SOURCE] });

  // Without a model grant nothing is executed.
  await assert.rejects(
    tool({
      grant: { chatId: CHAT, grants: [], ...GRANT },
      hostTools,
      input: { query: "x" },
      signal,
    }),
    (error: unknown) =>
      error instanceof HostToolsError && error.code === "task_failed"
  );
  assert.equal(calls.length, 1);
});

test("the bridge declaration keeps the platform tool contract and never searches by itself", async () => {
  const tool = createWebSearchBridgeTool();
  assert.equal(tool.name, WEB_SEARCH_HOST_TOOL_NAME);
  assert.equal(tool.name, WEB_SEARCH_TOOL);
  // One contract for the model whichever side executes the call.
  const local = createWebSearchTool(async () => RESPONSE);
  assert.equal(tool.label, local.label);
  const shape = (value: unknown) =>
    JSON.parse(JSON.stringify(value)) as Record<string, unknown>;
  assert.deepEqual(shape(tool.parameters), shape(local.parameters));
  assert.equal(shape(tool.parameters).additionalProperties, false);
  // Only the host executes a bridged call: SandboxRpc maps the tool by name,
  // so a run that reaches this closure is on a transport that cannot search.
  // No run id is invented for it and no gateway is involved.
  await assert.rejects(
    tool.execute("tc1", { query: "news" }),
    (error: unknown) =>
      error instanceof HostToolsError &&
      error.code === "task_failed" &&
      /当前会话环境不支持联网搜索/.test(error.message)
  );
});
