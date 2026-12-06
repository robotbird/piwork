// biome-ignore-all lint/suspicious/useAwait: Async test doubles implement RuntimeBackend.open.
// biome-ignore-all lint/performance/noAwaitInLoops: Draining an event stream is sequential by design.
import "../../../support/runtime-env";
import assert from "node:assert/strict";
import test from "node:test";
import { fauxAssistantMessage, fauxToolCall } from "@earendil-works/pi-ai";
import { getPiModel, getTestFauxHandle } from "@/lib/ai/pi";
import { createWebSearchTool } from "@/lib/ai/web-tools";
import { InProcessBackend } from "../../../../lib/runtime/backends/in-process/backend";
import { LocalRpcBackend } from "../../../../lib/runtime/backends/local-rpc/backend";
import {
  RoutingRuntimeBackend,
  requiresSandbox,
  willRunSandbox,
} from "../../../../lib/runtime/backends/routing/backend";
import { HOST_TOOLS_BRIDGEABLE } from "../../../../lib/runtime/backends/sandbox-rpc/host-tools-extension";
import type {
  RunBoundTool,
  RuntimeEvent,
  RuntimeSession,
  RuntimeSpec,
} from "../../../../lib/runtime/protocol";

test("matrix routes platform search without workspace to lightweight; LocalRpc still rejects; SandboxRpc bridges", async () => {
  const spec: RuntimeSpec = {
    appendSystemPrompt: [],
    chatId: crypto.randomUUID(),
    historyMessages: [],
    model: await getPiModel("deepseek/deepseek-flash"),
    systemPrompt: "test",
    tools: [
      createWebSearchTool(async () => ({
        channel: "tavily",
        provider: "tavily",
        recency: "none",
        results: [],
      })),
    ],
    workspaceDir: null,
  };
  assert.equal(requiresSandbox(spec), false);
  let selected = "";
  const router = new RoutingRuntimeBackend({
    inProcess: {
      open: async () => {
        selected = "lightweight";
        throw new Error("marker");
      },
    },
    sandbox: {
      open: async () => {
        selected = "sandbox";
        throw new Error("marker");
      },
    },
  });
  await assert.rejects(router.open(spec), /marker/);
  assert.equal(selected, "lightweight");
  await assert.rejects(
    router.open({ ...spec, workspaceDir: "/workspace" }),
    /marker/
  );
  assert.equal(selected, "sandbox");
  await assert.rejects(new LocalRpcBackend().open(spec), /尚未接入 LocalRpc/);
  // 二期起 SandboxRpc 不再启动前拒绝 platform_web_search：按名桥接
  // （scope 铸发与全栈行为见 sandbox-rpc/host-tools-bridge.test.ts）。
  assert.equal(HOST_TOOLS_BRIDGEABLE.has("platform_web_search"), true);
  // The rejection is by name as well: a run-bound declaration is refused
  // instead of being dropped or bound to a stand-in run id.
  const [closure] = spec.tools;
  assert.ok(closure);
  const runBound: RunBoundTool = {
    bind: () => closure as Exclude<typeof closure, RunBoundTool>,
    name: "platform_web_search",
  };
  await assert.rejects(
    new LocalRpcBackend().open({ ...spec, tools: [runBound] }),
    /尚未接入 LocalRpc/
  );
});

test("willRunSandbox matches sandbox selection in matrix and all modes", () => {
  const matrix = {
    PIWORK_SANDBOX_PROVIDER: "docker",
    PIWORK_SANDBOX_ROUTING: undefined,
  };
  assert.equal(
    willRunSandbox({ workspaceDir: null }, matrix),
    false,
    "matrix + 纯对话 → in-process"
  );
  assert.equal(
    willRunSandbox({ workspaceDir: "/ws" }, matrix),
    true,
    "matrix + 执行类 → 沙箱"
  );
  const all = { ...matrix, PIWORK_SANDBOX_ROUTING: "all" };
  assert.equal(
    willRunSandbox({ workspaceDir: null }, all),
    true,
    "all 路由 → 全量沙箱"
  );
  assert.equal(
    willRunSandbox(
      { workspaceDir: "/ws" },
      { PIWORK_SANDBOX_PROVIDER: undefined, PIWORK_SANDBOX_ROUTING: undefined }
    ),
    false,
    "未装配沙箱 → in-process"
  );
});

/** Drains the stream until the run reaches a terminal state. */
async function collect(session: RuntimeSession): Promise<RuntimeEvent[]> {
  const events: RuntimeEvent[] = [];
  for await (const event of session.events()) {
    events.push(event);
    if (event.type === "run.settled" || event.type === "run.failed") {
      break;
    }
  }
  return events;
}

/** A spec whose only tool is run-bound; the model calls it once, then answers. */
async function runBoundSearchSpec(
  boundTo: string[],
  searched: { input: unknown; runId: string }[]
): Promise<RuntimeSpec> {
  const faux = getTestFauxHandle();
  assert.ok(
    faux,
    "requires the test environment: the faux provider is not registered"
  );
  faux.setResponses([
    fauxAssistantMessage(
      [fauxToolCall("platform_web_search", { query: "news" })],
      { stopReason: "toolUse" }
    ),
    () => fauxAssistantMessage("完成"),
  ]);
  const runBound: RunBoundTool = {
    bind: ({ runId }) => {
      boundTo.push(runId);
      return createWebSearchTool(async (input) => {
        searched.push({ input, runId });
        return {
          channel: "deepseek",
          provider: "deepseek",
          recency: "none",
          results: [],
        };
      });
    },
    name: "platform_web_search",
  };
  return {
    appendSystemPrompt: [],
    chatId: crypto.randomUUID(),
    historyMessages: [],
    model: await getPiModel("deepseek/deepseek-flash"),
    systemPrompt: "test",
    tools: [runBound],
    workspaceDir: null,
  };
}

function runIdOf(event: RuntimeEvent | undefined): string {
  assert.ok(
    event?.type === "run.started" ||
      event?.type === "run.settled" ||
      event?.type === "run.failed"
  );
  return event.runId;
}

test("InProcessBackend binds a run-bound tool to the run id RunManager put in the spec", {
  timeout: 60_000,
}, async () => {
  const boundTo: string[] = [];
  const searched: { input: unknown; runId: string }[] = [];
  const spec = await runBoundSearchSpec(boundTo, searched);
  const runId = crypto.randomUUID();
  const session = await new InProcessBackend().open({ ...spec, runId });
  try {
    // Bound once, while the session is opened: the agent never sees the factory.
    assert.deepEqual(boundTo, [runId]);
    await session.send({ text: "搜索新闻", type: "prompt" });
    const events = await collect(session);
    const completed = events.find(
      (event) =>
        event.type === "tool.completed" &&
        event.toolName === "platform_web_search"
    );
    assert.ok(completed, "the model's call reached the bound closure");
    assert.ok(completed.type === "tool.completed" && !completed.isError);
    assert.deepEqual(searched, [{ input: { query: "news" }, runId }]);
    assert.equal(runIdOf(events[0]), runId);
    assert.equal(runIdOf(events.at(-1)), runId);
  } finally {
    await session.close("test-done");
  }
});

test("a session opened without a spec run id is bound to the id the run itself reports", {
  timeout: 60_000,
}, async () => {
  const boundTo: string[] = [];
  const searched: { input: unknown; runId: string }[] = [];
  const session = await new InProcessBackend().open(
    await runBoundSearchSpec(boundTo, searched)
  );
  try {
    assert.equal(boundTo.length, 1);
    await session.send({ text: "搜索新闻", type: "prompt" });
    const events = await collect(session);
    assert.equal(searched.length, 1);
    // The budget key of the tool and the run id of the events are one id. It
    // is generated for this session, never derived from the chat.
    assert.equal(searched[0]?.runId, boundTo[0]);
    assert.equal(runIdOf(events[0]), boundTo[0]);
    assert.match(boundTo[0] ?? "", /^[0-9a-f-]{36}$/);
  } finally {
    await session.close("test-done");
  }
});
