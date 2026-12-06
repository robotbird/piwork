import "server-only";

import type { SearchChannelRecord } from "@/lib/db/schema";
import {
  loadSearchCredentialRefs,
  loadSearchPolicySnapshot,
  recordSearchCalls,
} from "@/lib/db/search-settings-queries";
import {
  getWebAccessService,
  type WebAccessService,
} from "@/lib/web-access/mcp-host";
import { deepseekAdapter } from "./adapters/deepseek";
import {
  createPiWebAccessAdapter,
  piWebAccessPackageName,
} from "./adapters/pi-web-access";
import { tavilyAdapter } from "./adapters/tavily";
import type { SearchAdapter } from "./adapters/types";
import { resolveSearchCredential, type SearchCredential } from "./credentials";
import {
  createSearchGateway,
  type SearchExecutor,
  type SearchGatewayDeps,
} from "./gateway";
import { piWebAccessProvider, type SearchLane } from "./policy";

/**
 * Production wiring of the search gateway: the committed database policy,
 * the real adapters and the call-record store. `gateway.ts` itself knows
 * nothing about where policy and credentials come from.
 */

export function productionSearchDeps(
  service: WebAccessService = getWebAccessService()
): SearchGatewayDeps {
  const adapterFor = (
    channel: SearchChannelRecord,
    credential: SearchCredential
  ): SearchAdapter | null => {
    switch (channel.id) {
      case "deepseek":
        return deepseekAdapter;
      case "tavily":
        return tavilyAdapter;
      case "pi-web-access-mcp": {
        // Only a pinned, verified provider makes the channel usable.
        const provider = piWebAccessProvider(channel);
        return provider
          ? createPiWebAccessAdapter({
              credential,
              packageName: piWebAccessPackageName(channel),
              provider,
              service,
            })
          : null;
      }
      default:
        return null;
    }
  };
  return {
    // Only the plugin-backed channel depends on an installation.
    accessReady: async (channel) =>
      channel.id === "pi-web-access-mcp" &&
      service.available({ name: piWebAccessPackageName(channel) }),
    adapterFor,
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
  return createSearchGateway({
    ...options,
    deps: productionSearchDeps(),
  });
}
