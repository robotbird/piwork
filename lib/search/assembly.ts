import "server-only";

import { webSearchPrompt } from "../ai/web-tools";
import type { RuntimeTool } from "../runtime/protocol";
import {
  createWebSearchBridgeTool,
  webAccessPrompt,
} from "../web-access/host-tool";
import type { SearchCapabilityView } from "./capability";
import { createRunBoundWebSearchTool } from "./chat";
import type { SearchLane } from "./policy";

/**
 * The single place that decides how a run gets `platform_web_search`
 * (design doc §5.1, §6.1). The chat route and the scheduler both call it with
 * the unified capability view, so every session shape follows one rule. The
 * transport follows where the run executes, not the workspace: a deployment
 * may route every run to the sandbox.
 *
 * | session shape            | transport      | lane        |
 * | ------------------------ | -------------- | ----------- |
 * | sandbox-routed run       | sandbox bridge | sandbox     |
 * | no workspace, in-process | host closure   | lightweight |
 * | workspace, in-process    | host closure   | in-process  |
 *
 * Nothing is assembled when search is not capable: no tool and no prompt.
 */

export type WebSearchAssembly = {
  lane: SearchLane;
  /** System prompt section that tells the model the tool exists. */
  prompt: string;
  /** `bridge`: executed by the host through the run token; `closure`: runs in-process. */
  transport: "bridge" | "closure";
  tool: RuntimeTool;
};

export function assembleWebSearch(input: {
  capability: SearchCapabilityView;
  chatId: string;
  model: { id: string; provider: string };
  /** Whether a run with this workspace goes to the sandbox. */
  sandbox: boolean;
  userId: string;
  workspaceDir: string | null;
}): WebSearchAssembly | null {
  if (!input.capability.capable) {
    return null;
  }
  if (input.sandbox) {
    return {
      lane: "sandbox",
      prompt: webAccessPrompt,
      tool: createWebSearchBridgeTool(),
      transport: "bridge",
    };
  }
  const lane = input.workspaceDir === null ? "lightweight" : "in-process";
  return {
    lane,
    prompt: webSearchPrompt,
    tool: createRunBoundWebSearchTool({
      chatId: input.chatId,
      lane,
      model: input.model,
      userId: input.userId,
    }),
    transport: "closure",
  };
}
