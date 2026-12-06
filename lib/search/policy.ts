import {
  SEARCH_ADAPTER_TYPES,
  type SearchAdapterType,
  type SearchChannelRecord,
} from "@/lib/db/schema";
import type { SearchErrorCode } from "./errors";

/**
 * Pure policy rules of the unified search gateway (design doc §4.3, §5.1).
 * Nothing here reads the database or contacts a provider: callers pass the
 * committed policy together with the results of the local checks.
 */

/** Logical searches one run may make, by session shape (design doc §5.6). */
export const SEARCH_RUN_LIMITS = {
  /** Workspace without a sandbox, in-process. */
  "in-process": 20,
  /** No workspace, in-process. */
  lightweight: 6,
  sandbox: 20,
} as const;

/** Session shapes that can call the gateway; recorded on every call record. */
export type SearchLane = keyof typeof SEARCH_RUN_LIMITS;

export type SearchSettingsPolicy = {
  enabled: boolean;
  fallbackChannelId: string | null;
  fallbackEnabled: boolean;
  primaryChannelId: string | null;
  revision: number;
};

export type SearchPolicy = {
  channels: SearchChannelRecord[];
  settings: SearchSettingsPolicy | null;
};

/** Result of the local "currently valid" check of one channel. */
export type SearchChannelState = {
  /** First failing check in evaluation order; null when the channel is valid. */
  reason: SearchErrorCode | null;
  valid: boolean;
};

export function validSearchChannel(): SearchChannelState {
  return { reason: null, valid: true };
}

/**
 * The channel row as it looks before any save. The table only holds channels
 * an admin has saved, while the admin view and the save merge need all three.
 */
export function defaultSearchChannel(
  id: SearchAdapterType
): SearchChannelRecord {
  return {
    credentialRef: null,
    credentialSource: "dedicated",
    credentialVersion: 0,
    enabled: false,
    encryptedCredentials: null,
    id,
    publicConfig: {},
    revision: 0,
    testDurationMs: null,
    testErrorCode: null,
    testedAt: null,
    testedCredentialVersion: null,
    testedRevision: null,
    testStatus: null,
  };
}

/** The Pi Web Access channel must pin exactly one provider from this list. */
export const PI_WEB_ACCESS_PROVIDERS = [
  "brave",
  "deepseek",
  "exa",
  "tavily",
] as const;

export type PiWebAccessProvider = (typeof PI_WEB_ACCESS_PROVIDERS)[number];

export function isPiWebAccessProvider(
  value: unknown
): value is PiWebAccessProvider {
  return (
    typeof value === "string" &&
    (PI_WEB_ACCESS_PROVIDERS as readonly string[]).includes(value)
  );
}

export function piWebAccessProvider(
  channel: Pick<SearchChannelRecord, "publicConfig">
): PiWebAccessProvider | null {
  const { provider } = channel.publicConfig;
  return isPiWebAccessProvider(provider) ? provider : null;
}

/** Only the model-plugin credential source is restricted to DeepSeek. */
export const MODEL_PLUGIN_CREDENTIAL_PROVIDER_KEY = "deepseek";

/**
 * Static configuration completeness: everything an admin configures, before
 * credentials and plugin access are taken into account. A disabled or unused
 * channel may be incomplete; it simply cannot be used while it is.
 */
export function hasCompleteStaticConfig(
  channel: Pick<
    SearchChannelRecord,
    "credentialRef" | "credentialSource" | "id" | "publicConfig"
  >
): boolean {
  switch (channel.id) {
    case "deepseek":
      return (
        channel.credentialSource === "dedicated" ||
        (channel.credentialSource === "model-plugin" &&
          channel.credentialRef !== null)
      );
    case "tavily":
      return channel.credentialSource === "dedicated";
    case "pi-web-access-mcp":
      return piWebAccessProvider(channel) !== null;
    default:
      return false;
  }
}

/**
 * Local "currently valid" check: enabled, static configuration complete,
 * access ready, credential available. No provider is contacted.
 */
export function evaluateSearchChannel(
  channel: SearchChannelRecord | undefined,
  checks: { accessReady: boolean; credentialAvailable: boolean }
): SearchChannelState {
  if (!channel) {
    return { reason: "search_unconfigured", valid: false };
  }
  if (!channel.enabled) {
    return { reason: "channel_disabled", valid: false };
  }
  if (!hasCompleteStaticConfig(channel)) {
    return { reason: "search_unconfigured", valid: false };
  }
  if (!checks.accessReady) {
    return { reason: "search_unconfigured", valid: false };
  }
  if (!checks.credentialAvailable) {
    return { reason: "credential_unavailable", valid: false };
  }
  return validSearchChannel();
}

export function isSearchAdapterType(
  value: unknown
): value is SearchAdapterType {
  return (
    typeof value === "string" &&
    (SEARCH_ADAPTER_TYPES as readonly string[]).includes(value)
  );
}

export type SearchCapability =
  | { capable: false; reason: "disabled" | "unconfigured" }
  | {
      capable: true;
      /** Channel that serves the next call. */
      channel: SearchAdapterType;
      /** False when the fallback serves because the primary is not valid. */
      primaryValid: boolean;
    };

/**
 * Runtime rule for tool assembly (design doc §5.1): the switch is on and the
 * primary is valid, or the fallback is enabled and valid.
 */
export function evaluateSearchCapability(
  settings: SearchSettingsPolicy | null,
  states: Partial<Record<string, SearchChannelState>>
): SearchCapability {
  if (!settings?.enabled) {
    return { capable: false, reason: "disabled" };
  }
  const primaryId = settings.primaryChannelId;
  if (primaryId && states[primaryId]?.valid) {
    return {
      capable: true,
      channel: primaryId as SearchAdapterType,
      primaryValid: true,
    };
  }
  const fallbackId = settings.fallbackEnabled
    ? settings.fallbackChannelId
    : null;
  if (fallbackId && states[fallbackId]?.valid) {
    return {
      capable: true,
      channel: fallbackId as SearchAdapterType,
      primaryValid: false,
    };
  }
  return { capable: false, reason: "unconfigured" };
}

export type SearchPolicyIssue =
  | { channelId: SearchAdapterType; code: "channel_in_use" }
  | { channelId: SearchAdapterType; code: "credential_ref_not_allowed" }
  | { channelId: SearchAdapterType; code: "credential_source_not_allowed" }
  | { code: "fallback_same_channel" }
  | { code: "fallback_unavailable" }
  | { code: "primary_unavailable" };

/** The policy as it will look after the save, with live checks already done. */
export type SearchPolicyDraft = {
  channels: SearchChannelRecord[];
  /** Installations the draft's `model-plugin` references point at, by id. */
  credentialRefs: Record<string, { providerKey: string } | undefined>;
  settings: {
    enabled: boolean;
    fallbackChannelId: SearchAdapterType | null;
    fallbackEnabled: boolean;
    primaryChannelId: SearchAdapterType | null;
  };
  states: Partial<Record<SearchAdapterType, SearchChannelState>>;
};

/**
 * Save-time validation (design doc §4.3). Incomplete configuration may be
 * saved while the switch is off or the channel is unused; what is rejected is
 * a selection that cannot serve, and references the rules forbid.
 */
export function validateSearchPolicyDraft(
  draft: SearchPolicyDraft
): SearchPolicyIssue[] {
  const { settings, states } = draft;
  // The primary only serves while the switch is on; an enabled fallback must
  // always be able to take over.
  const primary = settings.enabled ? settings.primaryChannelId : null;
  const fallback = settings.fallbackEnabled ? settings.fallbackChannelId : null;

  const issues: SearchPolicyIssue[] = [];
  const disabled = new Set<SearchAdapterType>();
  for (const channelId of new Set([primary, fallback])) {
    if (channelId === null) {
      continue;
    }
    const channel = draft.channels.find((row) => row.id === channelId);
    if (channel && !channel.enabled) {
      disabled.add(channelId);
      issues.push({ channelId, code: "channel_in_use" });
    }
  }
  // A selection that is missing or not valid now cannot serve.
  if (primary === null) {
    if (settings.enabled) {
      issues.push({ code: "primary_unavailable" });
    }
  } else if (!states[primary]?.valid && !disabled.has(primary)) {
    issues.push({ code: "primary_unavailable" });
  }
  if (fallback === null) {
    if (settings.fallbackEnabled) {
      issues.push({ code: "fallback_unavailable" });
    }
  } else if (fallback === primary) {
    issues.push({ code: "fallback_same_channel" });
  } else if (!states[fallback]?.valid && !disabled.has(fallback)) {
    issues.push({ code: "fallback_unavailable" });
  }
  for (const channel of draft.channels) {
    if (
      channel.credentialSource === "model-plugin" &&
      channel.id !== "deepseek"
    ) {
      issues.push({
        channelId: channel.id,
        code: "credential_source_not_allowed",
      });
    }
    if (channel.credentialRef !== null) {
      const allowed =
        channel.credentialSource === "model-plugin" &&
        draft.credentialRefs[channel.credentialRef]?.providerKey ===
          MODEL_PLUGIN_CREDENTIAL_PROVIDER_KEY;
      if (!allowed) {
        issues.push({
          channelId: channel.id,
          code: "credential_ref_not_allowed",
        });
      }
    }
  }
  return issues;
}
