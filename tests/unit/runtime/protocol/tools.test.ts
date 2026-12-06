import assert from "node:assert/strict";
import test from "node:test";
import type { AgentTool } from "@earendil-works/pi-agent-core";
import { obj, str } from "@earendil-works/pi-schema";
import {
  bindRuntimeTools,
  isRunBoundTool,
  type RunBoundTool,
  type RuntimeTool,
} from "../../../../lib/runtime/protocol";

function plainTool(name: string): AgentTool {
  return {
    description: "Plain tool",
    execute: async (_toolCallId, params) => ({
      content: [{ text: (params as { text: string }).text, type: "text" }],
      details: undefined,
    }),
    label: name,
    name,
    parameters: obj({ text: str() }),
  };
}

/** Records every binding and exposes the run id it was bound to. */
function runBoundTool(name: string): RunBoundTool & {
  bindings: string[];
} {
  const bindings: string[] = [];
  return {
    bind: ({ runId }) => {
      bindings.push(runId);
      return {
        ...plainTool(name),
        execute: async () => ({
          content: [{ text: `bound to ${runId}`, type: "text" }],
          details: undefined,
        }),
      };
    },
    bindings,
    name,
  };
}

test("a tool is run-bound only when it declares a bind function", () => {
  const plain = plainTool("plain");
  const bound = runBoundTool("bound");
  const tools: RuntimeTool[] = [plain, bound];
  assert.equal(isRunBoundTool(plain), false);
  assert.equal(isRunBoundTool(bound), true);
  assert.deepEqual(
    tools.filter(isRunBoundTool).map((tool) => tool.name),
    ["bound"]
  );
});

test("plain tools pass through unchanged and run-bound tools are bound to the given run", async () => {
  const plain = plainTool("plain");
  const bound = runBoundTool("platform_web_search");
  const tools = bindRuntimeTools([plain, bound], "run-42");
  assert.equal(tools.length, 2);
  assert.equal(tools[0], plain, "the very same object, not a copy");
  assert.deepEqual(bound.bindings, ["run-42"]);
  assert.equal(tools[1]?.name, "platform_web_search");
  assert.equal(isRunBoundTool(tools[1] as RuntimeTool), false);
  const result = await tools[1]?.execute("tc1", {});
  assert.deepEqual(result.content, [{ text: "bound to run-42", type: "text" }]);
});

test("each run gets its own closure, so no run can spend another run's budget", async () => {
  const bound = runBoundTool("platform_web_search");
  const [first] = bindRuntimeTools([bound], "run-1");
  const [second] = bindRuntimeTools([bound], "run-2");
  assert.notEqual(first, second);
  assert.deepEqual(bound.bindings, ["run-1", "run-2"]);
  const text = async (tool: AgentTool | undefined) =>
    ((await tool?.execute("tc", {}))?.content[0] as { text: string }).text;
  assert.equal(await text(first), "bound to run-1");
  assert.equal(await text(second), "bound to run-2");
});
