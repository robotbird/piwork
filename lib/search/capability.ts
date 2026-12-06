import "server-only";

import type { SearchAdapterType } from "@/lib/db/schema";
import type { SearchPolicySnapshot } from "@/lib/db/search-settings-queries";
import type { SearchGatewayDeps } from "./gateway";
import { resolveSearchChannels } from "./gateway";
import { evaluateSearchCapability, type SearchChannelState } from "./policy";
import { productionSearchDeps } from "./runtime";

/**
 * The unified capability view (design doc §5.1) shared by the chat router,
 * tool assembly and the scheduler. It is a local configuration check only:
 * no provider is contacted, so it never proves that a search will succeed.
 */

export type SearchCapabilityStatus =
  /** No policy or the switch is off. */
  | "disabled"
  /** The primary serves. */
  | "ready"
  /** The fallback serves because the primary is not valid. */
  | "degraded"
  /** Switched on but nothing can serve. */
  | "unconfigured"
  /** The policy could not be read. */
  | "unavailable";

export type SearchCapabilityView = {
  /** Assembly rule: provide `platform_web_search` only when true. */
  capable: boolean;
  channels: Partial<Record<SearchAdapterType, SearchChannelState>>;
  /** Null only when the policy could not be read. */
  policy: SearchPolicySnapshot | null;
  status: SearchCapabilityStatus;
};

type CapabilityDeps = Pick<
  SearchGatewayDeps,
  "accessReady" | "loadPluginRefs" | "loadPolicy" | "resolveCredential"
>;

function unavailableView(): SearchCapabilityView {
  return { capable: false, channels: {}, policy: null, status: "unavailable" };
}

function toView(
  policy: SearchPolicySnapshot,
  resolved: Awaited<ReturnType<typeof resolveSearchChannels>>
): SearchCapabilityView {
  const channels: Partial<Record<SearchAdapterType, SearchChannelState>> = {};
  for (const [id, channel] of resolved) {
    channels[id as SearchAdapterType] = {
      reason: channel.reason,
      valid: channel.valid,
    };
  }
  const capability = evaluateSearchCapability(policy.settings, channels);
  const status: SearchCapabilityStatus = policy.settings?.enabled
    ? capability.capable
      ? capability.primaryValid
        ? "ready"
        : "degraded"
      : "unconfigured"
    : "disabled";
  return { capable: capability.capable, channels, policy, status };
}

/**
 * Reads the policy and checks every channel locally. Throws when the policy
 * cannot be read; resolved credentials never leave this module.
 */
export async function loadSearchCapability(
  deps: CapabilityDeps = productionSearchDeps()
): Promise<SearchCapabilityView> {
  const policy = await deps.loadPolicy();
  return toView(policy, await resolveSearchChannels(deps, policy.channels));
}

/** Request-path variant: a failed read means "not capable" and never throws. */
export async function getSearchCapability(
  deps: CapabilityDeps = productionSearchDeps()
): Promise<SearchCapabilityView> {
  try {
    return await loadSearchCapability(deps);
  } catch {
    return unavailableView();
  }
}
