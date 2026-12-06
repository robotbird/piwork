import "server-only";

import type { SearchChannelRecord } from "@/lib/db/schema";
import {
  loadSearchCredentialRefs,
  loadSearchPolicySnapshot,
  recordSearchCalls,
} from "@/lib/db/search-settings-queries";
import { getWebAccessService } from "@/lib/web-access/mcp-host";
import { deepseekAdapter } from "./adapters/deepseek";
import { tavilyAdapter } from "./adapters/tavily";
import type { SearchAdapter } from "./adapters/types";
import { resolveSearchCredential } from "./credentials";
import {
  createSearchGateway,
  type SearchExecutor,
  type SearchGatewayDeps,
} from "./gateway";
import type { SearchLane } from "./policy";

/**
 * Production wiring of the search gateway: the committed database policy,
 * the real adapters and the call-record store. `gateway.ts` itself knows
 * nothing about where policy and credentials come from.
 */

function resolveSearchAdapter(
  channel: SearchChannelRecord
): SearchAdapter | null {
  switch (channel.id) {
    case "deepseek":
      return deepseekAdapter;
    case "tavily":
      return tavilyAdapter;
    default:
      return null;
  }
}

export function productionSearchDeps(): SearchGatewayDeps {
  return {
    accessReady: async () => getWebAccessService().available(),
    adapterFor: resolveSearchAdapter,
    loadPluginRefs: loadSearchCredentialRefs,
    loadPolicy: loadSearchPolicySnapshot,
    now: Date.now,
    record: recordSearchCalls,
    resolveCredential: resolveSearchCredential,
  };
}

/** Gateway of one run; `runId` must be the real run id, never a stand-in. */
export function createManagedSearchGateway(options: {
  authorize: () => Promise<void>;
  lane: SearchLane;
  runId: string;
  userId: string;
}): SearchExecutor {
  return createSearchGateway({ ...options, deps: productionSearchDeps() });
}
