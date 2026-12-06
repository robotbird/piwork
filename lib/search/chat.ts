import "server-only";

import { authorizeRoleRun } from "../ai/role-access";
import { createWebSearchTool } from "../ai/web-tools";
import { getChatById } from "../db/queries";
import type { RunBoundTool } from "../runtime/protocol";
import { WEB_SEARCH_TOOL } from "./protocol";
import { createManagedSearchGateway } from "./runtime";

type Identity = {
  chatId: string;
  model: { id: string; provider: string };
  userId: string;
};

/**
 * platform_web_search for sessions that run in-process, lightweight and
 * execution alike. The gateway of a run is created when the backend binds the
 * tool to the real run id, so every call of that run goes through one gateway
 * and shares that run's budget. Identity is bound by the host; the model
 * cannot supply it.
 */
export function createRunBoundWebSearchTool(
  input: Identity & { lane: "in-process" | "lightweight" },
  deps: {
    /** Test injection standing in for the policy, the adapters and the records. */
    createGateway?: typeof createManagedSearchGateway;
    /** Test injection for the DB-backed authorization. */
    authorize?: () => Promise<void>;
  } = {}
): RunBoundTool {
  const createGateway = deps.createGateway ?? createManagedSearchGateway;
  const authorize =
    deps.authorize ??
    (async () => {
      // Chat ownership plus the role's model permission (the bridge's rule).
      const chat = await getChatById({ id: input.chatId });
      if (!chat || chat.userId !== input.userId) {
        throw new Error("ownership");
      }
      await authorizeRoleRun(input.userId, input.model);
    });
  return {
    bind: ({ runId }) => {
      const gateway = createGateway({
        authorize,
        lane: input.lane,
        runId,
        userId: input.userId,
      });
      return createWebSearchTool((params, signal, context) =>
        gateway(params, signal, context)
      );
    },
    name: WEB_SEARCH_TOOL,
  };
}
