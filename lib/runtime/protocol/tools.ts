import type { AgentTool } from "@earendil-works/pi-agent-core";

/**
 * Platform tool whose closure can only be created once the run is known.
 * Per-run budgets are keyed by the real run id, so the route hands the
 * backend a factory and the backend binds it to `spec.runId` before the
 * session starts. Backends bridge such a tool by name like any other; a
 * backend that can neither run the closure nor bridge it rejects the spec
 * instead of silently dropping the tool.
 */
export type RunBoundTool = {
  /** Stable name, identical to the name of the bound tool. */
  name: string;
  bind: (context: { runId: string }) => AgentTool;
};

export type RuntimeTool = AgentTool | RunBoundTool;

export function isRunBoundTool(tool: RuntimeTool): tool is RunBoundTool {
  return typeof (tool as RunBoundTool).bind === "function";
}

/** Binds every run-bound tool to the run; plain tools pass through unchanged. */
export function bindRuntimeTools(
  tools: readonly RuntimeTool[],
  runId: string
): AgentTool[] {
  return tools.map((tool) =>
    isRunBoundTool(tool) ? tool.bind({ runId }) : tool
  );
}
