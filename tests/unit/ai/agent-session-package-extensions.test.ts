import "../../support/runtime-env";
import assert from "node:assert/strict";
import path from "node:path";
import test from "node:test";
import type { AgentTool } from "@earendil-works/pi-agent-core";

import { createPiworkAgentSession } from "../../../lib/ai/agent-session";
import { getPiModel } from "../../../lib/ai/pi";
import { MANAGED_AGENT_DIR } from "../../../lib/pi-packages/agent-dir";
import { knownSearchPackageDirs } from "../../../lib/pi-packages/search-package-governance";

function echoTool(): AgentTool {
  return {
    description: "Echo tool for tests",
    execute: async () => ({
      content: [{ text: "ok", type: "text" }],
      details: undefined,
    }),
    label: "Echo",
    name: "echo_tool",
    parameters: { type: "object" },
  };
}

// 扩展运行时默认开启:轻量会话不带工具白名单——平台自定义工具仍活跃、
// 内建工具仍被 noTools:"builtin" 挡住;受管 agentDir 已安装的其他包其扩展
// 照常出现。已知搜索包是例外:它的扩展不进入业务会话,搜索只经统一网关。
test("lightweight session keeps platform tools active and builtin tools off", async () => {
  const agent = await createPiworkAgentSession({
    appendSystemPrompt: [],
    cwd: MANAGED_AGENT_DIR,
    disableBuiltinTools: true,
    historyMessages: [],
    model: await getPiModel("deepseek/deepseek-flash"),
    systemPrompt: "package extensions test",
    tools: [echoTool()],
  });
  try {
    const names = agent.session.getActiveToolNames();
    assert.ok(names.includes("echo_tool"));
    assert.equal(names.includes("bash"), false);
    assert.equal(names.includes("read"), false);
    assert.deepEqual(agent.extensionsResult.errors, []);
  } finally {
    agent.dispose();
  }
});

test("known search packages never load their extensions into a business session", async () => {
  const agent = await createPiworkAgentSession({
    appendSystemPrompt: [],
    cwd: MANAGED_AGENT_DIR,
    disableBuiltinTools: true,
    historyMessages: [],
    model: await getPiModel("deepseek/deepseek-flash"),
    systemPrompt: "search package governance test",
    tools: [echoTool()],
  });
  try {
    // By package identity (install directory), not by tool name.
    const dirs = knownSearchPackageDirs();
    for (const extension of agent.extensionsResult.extensions) {
      for (const dir of dirs) {
        assert.ok(
          !extension.path.startsWith(`${dir}${path.sep}`),
          `${extension.path} comes from a known search package`
        );
      }
    }
    // And therefore the plugin's own entry points are not offered to the model.
    const names = agent.session.getActiveToolNames();
    for (const tool of [
      "web_search",
      "fetch_content",
      "source_check",
      "get_search_content",
    ]) {
      assert.equal(names.includes(tool), false, tool);
    }
  } finally {
    agent.dispose();
  }
});
