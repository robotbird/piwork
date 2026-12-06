// biome-ignore-all lint/suspicious/useAwait: In-memory test doubles implement the gateway's async contracts without awaiting.
import type {
  ModelProviderPluginRecord,
  SearchAdapterType,
  SearchChannelRecord,
} from "../../lib/db/schema";
import type { NewSearchCallRecord } from "../../lib/db/search-settings-queries";
import type {
  SearchAdapter,
  SearchAdapterCapabilities,
  SearchAdapterRequest,
  SearchAdapterResult,
} from "../../lib/search/adapters/types";
import { SearchError } from "../../lib/search/errors";
import type { SearchGatewayDeps } from "../../lib/search/gateway";

/**
 * In-memory fixtures of the search policy and a harness that stands in for
 * the database, the adapters and the call-record store. Nothing here touches
 * the network.
 */

export function searchChannel(
  overrides: Partial<SearchChannelRecord> = {}
): SearchChannelRecord {
  return {
    credentialRef: null,
    credentialSource: "dedicated",
    credentialVersion: 0,
    enabled: true,
    encryptedCredentials: null,
    id: "deepseek",
    publicConfig: {},
    revision: 0,
    testDurationMs: null,
    testErrorCode: null,
    testedAt: null,
    testedCredentialVersion: null,
    testedRevision: null,
    testStatus: null,
    ...overrides,
  };
}

export function pluginInstallation(
  overrides: Partial<ModelProviderPluginRecord> = {}
): ModelProviderPluginRecord {
  return {
    buildHash: "hash",
    createdAt: new Date("2026-12-01T00:00:00Z"),
    createdBy: null,
    credentialSummary: { api_key: "sk-••••test" },
    credentialsConfigured: true,
    defaultModelId: null,
    definition: {},
    description: null,
    displayName: "DeepSeek",
    enabled: true,
    enabledModels: [],
    encryptedCredentials: "",
    healthStatus: "healthy",
    id: crypto.randomUUID(),
    packageId: "piwork-llm-deepseek",
    providerKey: "deepseek",
    sha256: "sha",
    updatedAt: new Date("2026-12-02T00:00:00Z"),
    version: "1.0.0",
    ...overrides,
  };
}

export type SearchSettingsFixture = {
  enabled: boolean;
  fallbackChannelId: SearchAdapterType | null;
  fallbackEnabled: boolean;
  primaryChannelId: SearchAdapterType | null;
  revision: number;
};

export function searchSettings(
  overrides: Partial<SearchSettingsFixture> = {}
): SearchSettingsFixture {
  return {
    enabled: true,
    fallbackChannelId: null,
    fallbackEnabled: false,
    primaryChannelId: "deepseek",
    revision: 3,
    ...overrides,
  };
}

export const DIRECT_CAPABILITIES: SearchAdapterCapabilities = {
  expandsBracketedQuery: false,
  hasPublishedDates: true,
  internalRetry: "none",
  maxExternalRequests: 1,
  maxQueryLength: 500,
  recency: "strict",
  timeoutMs: 12_000,
};

export const EMPTY_RESULT: SearchAdapterResult = {
  externalRequests: 1,
  provider: "test",
  recency: "none",
  results: [],
};

export type FakeAdapter = SearchAdapter & {
  calls: SearchAdapterRequest[];
};

export type AdapterScript =
  | SearchAdapterResult
  | SearchError
  | ((request: SearchAdapterRequest) => Promise<SearchAdapterResult>);

/** An adapter whose behavior is scripted per test; every request is recorded. */
export function fakeAdapter(
  script: AdapterScript = EMPTY_RESULT,
  capabilities: Partial<SearchAdapterCapabilities> = {}
): FakeAdapter {
  const adapter: FakeAdapter = {
    calls: [],
    capabilities: { ...DIRECT_CAPABILITIES, ...capabilities },
    async search(request) {
      adapter.calls.push(request);
      if (script instanceof SearchError) {
        throw script;
      }
      if (typeof script === "function") {
        return script(request);
      }
      return structuredClone(script);
    },
  };
  return adapter;
}

export type SearchHarness = {
  accessReady: Set<string>;
  adapters: Map<string, FakeAdapter>;
  clock: number;
  /** Channel ids that resolve to a usable credential. */
  credentials: Set<string>;
  deps: SearchGatewayDeps;
  plugins: ModelProviderPluginRecord[];
  policy: {
    channels: SearchChannelRecord[];
    settings: SearchSettingsFixture | null;
  };
  policyReads: number;
  records: NewSearchCallRecord[];
  recordFailures: boolean;
};

export function createSearchHarness(
  options: {
    adapters?: Record<string, FakeAdapter>;
    policy?: SearchHarness["policy"];
  } = {}
): SearchHarness {
  const adapters = new Map(Object.entries(options.adapters ?? {}));
  const policy = options.policy ?? {
    channels: [searchChannel()],
    settings: searchSettings(),
  };
  const harness: SearchHarness = {
    accessReady: new Set(["pi-web-access-mcp"]),
    adapters,
    clock: 1_000_000,
    credentials: new Set(policy.channels.map((channel) => channel.id)),
    deps: {
      accessReady: async (channel) => harness.accessReady.has(channel.id),
      adapterFor: (channel) => adapters.get(channel.id) ?? null,
      loadPluginRefs: async (ids) =>
        harness.plugins.filter((plugin) => ids.includes(plugin.id)),
      loadPolicy: async () => {
        harness.policyReads += 1;
        return structuredClone(harness.policy);
      },
      now: () => harness.clock,
      record: async (rows) => {
        if (harness.recordFailures) {
          throw new Error("database down");
        }
        harness.records.push(...rows);
      },
      resolveCredential: (channel) =>
        harness.credentials.has(channel.id)
          ? { apiKey: `key-${channel.id}`, version: 1 }
          : null,
    },
    plugins: [],
    policy,
    policyReads: 0,
    recordFailures: false,
    records: [],
  };
  return harness;
}

/** Fakes that mirror the capability declarations of the real adapters. */
export function defaultAdapters(): Record<string, FakeAdapter> {
  return {
    deepseek: fakeAdapter(
      { ...EMPTY_RESULT, provider: "deepseek" },
      { maxQueryLength: 128, recency: "approximate" }
    ),
    "pi-web-access-mcp": fakeAdapter(
      { ...EMPTY_RESULT, provider: "tavily" },
      {
        expandsBracketedQuery: true,
        hasPublishedDates: false,
        maxQueryLength: 500,
        recency: "strict",
        timeoutMs: 30_000,
      }
    ),
    tavily: fakeAdapter({ ...EMPTY_RESULT, provider: "tavily" }),
  };
}
