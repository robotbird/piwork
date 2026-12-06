import "server-only";

import {
  type ModelProviderPluginRecord,
  SEARCH_ADAPTER_TYPES,
  type SearchAdapterType,
  type SearchChannelRecord,
} from "@/lib/db/schema";
import {
  loadSearchCredentialRefOptions,
  loadSearchSettingsStamp,
  recordSearchChannelTest,
  type SearchChannelSave,
  type SearchCredentialRefOption,
  type SearchPolicySave,
  SearchSettingsConflictError,
  saveSearchPolicy,
} from "@/lib/db/search-settings-queries";
import { deepseekAdapter } from "@/lib/search/adapters/deepseek";
import { piWebAccessCapabilities } from "@/lib/search/adapters/pi-web-access";
import { tavilyAdapter } from "@/lib/search/adapters/tavily";
import type { SearchAdapterCapabilities } from "@/lib/search/adapters/types";
import {
  type SearchCredential,
  type SearchCredentialStatus,
  searchCredentialStatus,
} from "@/lib/search/credentials";
import {
  isSearchError,
  SEARCH_ERROR_CODES,
  type SearchErrorCode,
} from "@/lib/search/errors";
import {
  type ParsedSearchInput,
  runSearchAdapter,
  SEARCH_TOTAL_TIMEOUT_MS,
  type SearchGatewayDeps,
} from "@/lib/search/gateway";
import {
  defaultSearchChannel,
  evaluateSearchCapability,
  evaluateSearchChannel,
  hasCompleteStaticConfig,
  MODEL_PLUGIN_CREDENTIAL_PROVIDER_KEY,
  PI_WEB_ACCESS_PROVIDERS,
  piWebAccessProvider,
  type SearchChannelState,
  type SearchPolicyIssue,
  validateSearchPolicyDraft,
} from "@/lib/search/policy";
import { productionSearchDeps } from "@/lib/search/runtime";
import type { SearchSettingsPatch } from "./search-settings-schema";

/**
 * Admin domain of the managed web search (design doc §4, §7.2): the status
 * view, the atomic save and the connection diagnostic. Nothing here returns a
 * credential, a provider response or an internal address; failures are
 * reported as one of the classified error codes.
 */

/** True for the revision conflict raised by the admin domain or the save query. */
export function isSearchSettingsConflict(error: unknown): boolean {
  return error instanceof SearchSettingsConflictError;
}

const PLUGIN_CHANNEL = "pi-web-access-mcp";

/** The diagnostic is one fixed public query with the smallest result page. */
const DIAGNOSTIC_INPUT: ParsedSearchInput = {
  limit: 1,
  query: "technology news",
};

/** One diagnostic per administrator and channel at a time, three a minute. */
export const SEARCH_DIAGNOSTICS_PER_MINUTE = 3;
const DIAGNOSTIC_WINDOW_MS = 60_000;

/** The draft breaks a policy rule; `issues` say which ones. */
export class SearchSettingsValidationError extends Error {
  readonly issues: SearchPolicyIssue[];

  constructor(issues: SearchPolicyIssue[]) {
    super("search-settings:invalid-policy");
    this.name = "SearchSettingsValidationError";
    this.issues = issues;
  }
}

/** More diagnostics than allowed for this administrator and channel. */
export class SearchSettingsRateLimitedError extends Error {
  constructor() {
    super("search-settings:rate-limited");
    this.name = "SearchSettingsRateLimitedError";
  }
}

/** The channel was never saved, so there is nothing to diagnose. */
export class SearchChannelNotFoundError extends Error {
  constructor() {
    super("search-settings:channel-not-found");
    this.name = "SearchChannelNotFoundError";
  }
}

export type SearchChannelView = {
  /** Availability of the channel's implementation (design doc §4.4). */
  access: "incomplete" | "not_installed" | "ready";
  /** Read-only limits of the adapter; they do not change with a diagnostic. */
  capabilities: SearchAdapterCapabilities;
  credential: {
    /** Installation that lends its credential, for a `model-plugin` source. */
    ref: string | null;
    source: "dedicated" | "model-plugin";
    status: SearchCredentialStatus;
  };
  diagnostic: {
    durationMs: number | null;
    /** Classified error of the latest diagnostic; never a provider body. */
    errorCode: SearchErrorCode | null;
    /** `changed`: the configuration or the credential changed since the test. */
    status: "changed" | "failed" | "passed" | "untested";
    testedAt: Date | null;
  };
  enabled: boolean;
  id: SearchAdapterType;
  /** The pinned provider and package of the plugin channel; nothing else. */
  publicConfig: { package?: string; provider?: string };
  revision: number;
  /** First failing check of the local "currently valid" rule; null when valid. */
  reason: SearchErrorCode | null;
  valid: boolean;
};

export type SearchSettingsView = {
  /** One row per adapter type, whether or not it was ever saved. */
  channels: SearchChannelView[];
  /** Installations an admin may reference for a channel credential. */
  credentialRefs: {
    credentialsConfigured: boolean;
    displayName: string;
    enabled: boolean;
    id: string;
  }[];
  /** Null until the first save. */
  policy: {
    enabled: boolean;
    fallbackChannelId: SearchAdapterType | null;
    fallbackEnabled: boolean;
    primaryChannelId: SearchAdapterType | null;
  } | null;
  revision: number;
  /** `needs_attention`: switched on but the primary is not valid (design doc §4.4). */
  status: "disabled" | "needs_attention" | "ready";
  updatedAt: Date | null;
};

export type SearchChannelTestResult = {
  /** False when the channel changed during the test, so the result was not recorded. */
  applied: boolean;
  /** Revision of the channel row that was tested. */
  channelRevision: number;
  durationMs: number;
  /** Classified error; never a provider body. */
  errorCode: SearchErrorCode | null;
  /** Provider that served the diagnostic, as far as the adapter can confirm. */
  provider: string | null;
  status: "failed" | "passed";
};

export type SearchSettingsAdminDeps = SearchGatewayDeps & {
  /** Credential dimension of the status view; never includes the key. */
  credentialStatus: (
    channel: SearchChannelRecord,
    plugin?: ModelProviderPluginRecord
  ) => SearchCredentialStatus;
  loadCredentialRefOptions: () => Promise<SearchCredentialRefOption[]>;
  /** Time and actor of the last save; null before the first one. */
  loadStamp: () => Promise<{
    updatedAt: Date;
    updatedBy: string | null;
  } | null>;
  recordTest: (
    channelId: SearchAdapterType,
    tested: {
      channelCredentialVersion: number;
      credentialVersion: number | null;
      revision: number;
    },
    result: {
      durationMs: number;
      errorCode: string | null;
      status: "failed" | "passed";
    }
  ) => Promise<boolean>;
  savePolicy: (input: SearchPolicySave) => Promise<{ revision: number }>;
};

export function productionSearchSettingsDeps(): SearchSettingsAdminDeps {
  return {
    ...productionSearchDeps(),
    credentialStatus: searchCredentialStatus,
    loadCredentialRefOptions: () =>
      loadSearchCredentialRefOptions(MODEL_PLUGIN_CREDENTIAL_PROVIDER_KEY),
    loadStamp: loadSearchSettingsStamp,
    recordTest: recordSearchChannelTest,
    savePolicy: saveSearchPolicy,
  };
}

type ChannelChecks = {
  accessReady: boolean;
  /** Present only when the channel is statically complete and accessible. */
  credential: SearchCredential | null;
  credentialStatus: SearchCredentialStatus;
};

/** Plugin access and credential resolution of every row; no provider is contacted. */
async function inspectChannels(
  deps: Pick<
    SearchSettingsAdminDeps,
    "accessReady" | "credentialStatus" | "loadPluginRefs" | "resolveCredential"
  >,
  rows: SearchChannelRecord[]
): Promise<Map<SearchAdapterType, ChannelChecks>> {
  const pluginIds = rows.flatMap((row) =>
    row.credentialSource === "model-plugin" && row.credentialRef
      ? [row.credentialRef]
      : []
  );
  // A failed lookup leaves the referencing channel without a credential.
  const plugins = new Map(
    (pluginIds.length > 0
      ? await deps.loadPluginRefs(pluginIds).catch(() => [])
      : []
    ).map((plugin) => [plugin.id, plugin] as const)
  );
  const entries = await Promise.all(
    rows.map(async (row) => {
      const complete = hasCompleteStaticConfig(row);
      const accessReady =
        complete &&
        (row.id !== PLUGIN_CHANNEL ||
          (await deps.accessReady(row).catch(() => false)));
      const plugin = row.credentialRef
        ? plugins.get(row.credentialRef)
        : undefined;
      const credential =
        complete && accessReady ? deps.resolveCredential(row, plugin) : null;
      return [
        row.id,
        {
          accessReady,
          credential,
          credentialStatus: deps.credentialStatus(row, plugin),
        },
      ] as const;
    })
  );
  return new Map(entries);
}

function channelCapabilities(
  channel: Pick<SearchChannelRecord, "id" | "publicConfig">
): SearchAdapterCapabilities {
  // biome-ignore lint/style/useDefaultSwitchClause: the union is exhausted; keep the compiler's missing-case check
  switch (channel.id) {
    case "deepseek":
      return deepseekAdapter.capabilities;
    case "tavily":
      return tavilyAdapter.capabilities;
    case PLUGIN_CHANNEL:
      return piWebAccessCapabilities(
        piWebAccessProvider(channel) ?? PI_WEB_ACCESS_PROVIDERS[0]
      );
  }
}

function toErrorCode(value: string | null): SearchErrorCode | null {
  if (value === null) {
    return null;
  }
  return (SEARCH_ERROR_CODES as readonly string[]).includes(value)
    ? (value as SearchErrorCode)
    : "provider_unavailable";
}

function toChannelView(
  row: SearchChannelRecord,
  checks: ChannelChecks
): SearchChannelView {
  let access: SearchChannelView["access"] = "ready";
  if (row.id === PLUGIN_CHANNEL) {
    access = hasCompleteStaticConfig(row)
      ? checks.accessReady
        ? "ready"
        : "not_installed"
      : "incomplete";
  }
  const credentialVersion = checks.credential?.version ?? null;
  const tested =
    row.testStatus !== null &&
    row.testedRevision !== null &&
    row.testedAt !== null;
  const changed =
    tested &&
    (row.testedRevision !== row.revision ||
      row.testedCredentialVersion !== credentialVersion);
  const { package: packageName, provider } = row.publicConfig;
  const state = evaluateSearchChannel(row, {
    accessReady: checks.accessReady,
    credentialAvailable: checks.credential !== null,
  });
  return {
    access,
    capabilities: channelCapabilities(row),
    credential: {
      ref: row.credentialRef,
      source: row.credentialSource,
      status: checks.credentialStatus,
    },
    diagnostic: {
      durationMs: tested ? row.testDurationMs : null,
      errorCode: tested ? toErrorCode(row.testErrorCode) : null,
      status: tested
        ? changed
          ? "changed"
          : (row.testStatus as "failed" | "passed")
        : "untested",
      testedAt: tested ? row.testedAt : null,
    },
    enabled: row.enabled,
    id: row.id,
    publicConfig:
      row.id === PLUGIN_CHANNEL
        ? {
            ...(typeof packageName === "string"
              ? { package: packageName }
              : {}),
            ...(typeof provider === "string" ? { provider } : {}),
          }
        : {},
    reason: state.reason,
    revision: row.revision,
    valid: state.valid,
  };
}

/** The policy, every channel and its diagnostics, without any secret. */
export async function getSearchSettingsView(
  deps: SearchSettingsAdminDeps = productionSearchSettingsDeps()
): Promise<SearchSettingsView> {
  const [policy, stamp, refOptions] = await Promise.all([
    deps.loadPolicy(),
    deps.loadStamp(),
    deps.loadCredentialRefOptions(),
  ]);
  const rows = SEARCH_ADAPTER_TYPES.map(
    (id) =>
      policy.channels.find((row) => row.id === id) ?? defaultSearchChannel(id)
  );
  const checks = await inspectChannels(deps, rows);
  const states: Partial<Record<SearchAdapterType, SearchChannelState>> = {};
  for (const row of rows) {
    states[row.id] = evaluateSearchChannel(row, {
      accessReady: checks.get(row.id)?.accessReady ?? false,
      credentialAvailable: checks.get(row.id)?.credential !== null,
    });
  }
  const capability = evaluateSearchCapability(policy.settings, states);
  const { settings } = policy;
  return {
    channels: rows.map((row) =>
      toChannelView(
        row,
        checks.get(row.id) ?? {
          accessReady: false,
          credential: null,
          credentialStatus: "missing",
        }
      )
    ),
    credentialRefs: refOptions.map((option) => ({
      credentialsConfigured: option.credentialsConfigured,
      displayName: option.displayName,
      enabled: option.enabled,
      id: option.id,
    })),
    policy: settings
      ? {
          enabled: settings.enabled,
          fallbackChannelId:
            settings.fallbackChannelId as SearchAdapterType | null,
          fallbackEnabled: settings.fallbackEnabled,
          primaryChannelId:
            settings.primaryChannelId as SearchAdapterType | null,
        }
      : null,
    revision: settings?.revision ?? 0,
    status: settings?.enabled
      ? capability.capable && capability.primaryValid
        ? "ready"
        : "needs_attention"
      : "disabled",
    updatedAt: stamp?.updatedAt ?? null,
  };
}

/**
 * Validates and atomically saves the policy and the submitted channels.
 * The revision is compared before any work and again inside the transaction,
 * so two editors cannot overwrite each other.
 */
export async function saveSearchSettings(
  body: SearchSettingsPatch,
  userId: string,
  deps: SearchSettingsAdminDeps = productionSearchSettingsDeps()
): Promise<SearchSettingsView> {
  const policy = await deps.loadPolicy();
  if ((policy.settings?.revision ?? 0) !== body.expectedRevision) {
    throw new SearchSettingsConflictError();
  }
  const patches = new Map(
    body.channels.map((channel) => [channel.id, channel])
  );
  const rows = SEARCH_ADAPTER_TYPES.map((id) => {
    const saved = policy.channels.find((row) => row.id === id);
    return saved ?? defaultSearchChannel(id);
  });
  const refOptions = await deps.loadCredentialRefOptions();
  const credentialRefs = Object.fromEntries(
    refOptions.map((option) => [option.id, { providerKey: option.providerKey }])
  );
  // The policy as it will look after the save. A replaced credential counts
  // as available without being stored anywhere in this step.
  const next = rows.map((row) => {
    const patch = patches.get(row.id);
    return patch
      ? {
          ...row,
          credentialRef: patch.credentialRef,
          credentialSource: patch.credentialSource,
          credentialVersion:
            row.credentialVersion +
            (patch.credential.action === "keep" ? 0 : 1),
          enabled: patch.enabled,
          publicConfig: patch.publicConfig,
        }
      : row;
  });
  // Access and kept credentials are evaluated on those rows, so a changed
  // provider, package or reference counts.
  const checked = await inspectChannels(deps, next);
  const states: Partial<Record<SearchAdapterType, SearchChannelState>> = {};
  for (const row of next) {
    const action = patches.get(row.id)?.credential.action ?? "keep";
    const check = checked.get(row.id);
    states[row.id] = evaluateSearchChannel(row, {
      accessReady: check?.accessReady ?? false,
      credentialAvailable:
        action === "replace" ||
        (action === "keep" && check?.credential !== null),
    });
  }
  const issues = validateSearchPolicyDraft({
    channels: next,
    credentialRefs,
    settings: body.settings,
    states,
  });
  if (issues.length > 0) {
    throw new SearchSettingsValidationError(issues);
  }
  await deps.savePolicy({
    channels: body.channels.map(
      (channel): SearchChannelSave => ({
        credential:
          channel.credential.action === "replace"
            ? { action: "replace", apiKey: channel.credential.apiKey }
            : channel.credential,
        credentialRef: channel.credentialRef,
        credentialSource: channel.credentialSource,
        enabled: channel.enabled,
        id: channel.id,
        publicConfig: channel.publicConfig,
      })
    ),
    expectedRevision: body.expectedRevision,
    settings: body.settings,
    userId,
  });
  return getSearchSettingsView(deps);
}

/**
 * One diagnostic of a saved channel: the same adapter and constraints as a
 * business call, one fixed public query, no fallback. The master switch and
 * the channel's own switch do not block it; it is an explicit admin action.
 * The result is recorded only if the channel did not change meanwhile.
 */
export async function testSearchChannel(
  channelId: SearchAdapterType,
  input: { expectedRevision: number },
  userId: string,
  deps: SearchSettingsAdminDeps = productionSearchSettingsDeps()
): Promise<SearchChannelTestResult> {
  const release = reserveDiagnostic(userId, channelId, deps.now());
  try {
    const policy = await deps.loadPolicy();
    const channel = policy.channels.find((row) => row.id === channelId);
    if (!channel) {
      throw new SearchChannelNotFoundError();
    }
    if (channel.revision !== input.expectedRevision) {
      throw new SearchSettingsConflictError();
    }
    const startedAt = deps.now();
    const durationMs = () => Math.max(0, Math.round(deps.now() - startedAt));
    type Outcome = Pick<
      SearchChannelTestResult,
      "errorCode" | "provider" | "status"
    >;
    const localFailure = (errorCode: SearchErrorCode): Outcome => ({
      errorCode,
      provider: null,
      status: "failed",
    });
    /** Records the outcome for the version that was tested, unless it changed. */
    const finish = async (
      outcome: Outcome,
      testedCredential: number | null
    ): Promise<SearchChannelTestResult> => {
      const applied = await deps.recordTest(
        channelId,
        {
          channelCredentialVersion: channel.credentialVersion,
          credentialVersion: testedCredential,
          revision: channel.revision,
        },
        {
          durationMs: durationMs(),
          errorCode: outcome.errorCode,
          status: outcome.status,
        }
      );
      return {
        ...outcome,
        applied,
        channelRevision: channel.revision,
        durationMs: durationMs(),
      };
    };

    // Local checks in policy order; each stops before the next one runs.
    if (!hasCompleteStaticConfig(channel)) {
      return finish(localFailure("search_unconfigured"), null);
    }
    const accessReady =
      channel.id !== PLUGIN_CHANNEL ||
      (await deps.accessReady(channel).catch(() => false));
    if (!accessReady) {
      return finish(localFailure("search_unconfigured"), null);
    }
    const plugins = channel.credentialRef
      ? await deps.loadPluginRefs([channel.credentialRef]).catch(() => [])
      : [];
    const resolved = deps.resolveCredential(
      channel,
      plugins.find((plugin) => plugin.id === channel.credentialRef)
    );
    if (!resolved) {
      return finish(localFailure("credential_unavailable"), null);
    }
    const adapter = deps.adapterFor(channel, resolved);
    if (!adapter) {
      return finish(localFailure("search_unconfigured"), null);
    }
    try {
      const result = await runSearchAdapter(
        adapter,
        DIAGNOSTIC_INPUT,
        resolved,
        AbortSignal.timeout(SEARCH_TOTAL_TIMEOUT_MS)
      );
      return finish(
        { errorCode: null, provider: result.provider, status: "passed" },
        resolved.version
      );
    } catch (error) {
      return finish(
        isSearchError(error)
          ? localFailure(error.code)
          : localFailure("provider_unavailable"),
        resolved.version
      );
    }
  } finally {
    release();
  }
}

type DiagnosticSlot = { running: boolean; started: number[] };
type DiagnosticSlots = Map<string, DiagnosticSlot>;

const shared = globalThis as typeof globalThis & {
  piworkSearchDiagnosticSlots?: DiagnosticSlots;
};
const diagnosticSlots: DiagnosticSlots =
  shared.piworkSearchDiagnosticSlots ?? new Map();
shared.piworkSearchDiagnosticSlots = diagnosticSlots;

/**
 * Process-local protection of the diagnostic, which costs a real provider
 * call: one at a time per administrator and channel, three a minute.
 */
function reserveDiagnostic(
  userId: string,
  channelId: SearchAdapterType,
  now: number
): () => void {
  const key = `${userId}\u0000${channelId}`;
  const slot = diagnosticSlots.get(key);
  const started =
    slot?.started.filter((at) => now - at < DIAGNOSTIC_WINDOW_MS) ?? [];
  if (slot?.running || started.length >= SEARCH_DIAGNOSTICS_PER_MINUTE) {
    throw new SearchSettingsRateLimitedError();
  }
  diagnosticSlots.set(key, { running: true, started: [...started, now] });
  let released = false;
  return () => {
    if (released) {
      return;
    }
    released = true;
    const current = diagnosticSlots.get(key);
    if (current) {
      current.running = false;
    }
  };
}

/** Test hook: forgets every tracked diagnostic. */
export function resetSearchDiagnosticsForTests(): void {
  diagnosticSlots.clear();
}
