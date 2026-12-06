// biome-ignore-all lint/suspicious/useAwait: Test doubles implement the admin service's async contracts without awaiting.
// biome-ignore-all lint/performance/noAwaitInLoops: Quota and failure cases are separate diagnostics and must run in order.
import "../../support/runtime-env";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { build } from "esbuild";
import {
  getSearchSettingsView,
  isSearchSettingsConflict,
  resetSearchDiagnosticsForTests,
  SEARCH_DIAGNOSTICS_PER_MINUTE,
  SearchChannelNotFoundError,
  type SearchSettingsAdminDeps,
  SearchSettingsRateLimitedError,
  SearchSettingsValidationError,
  saveSearchSettings,
  testSearchChannel,
} from "@/lib/admin/search-settings";
import {
  type SearchSettingsPatch,
  searchChannelIdSchema,
  searchChannelTestBodySchema,
  searchSettingsPatchSchema,
} from "@/lib/admin/search-settings-schema";
import {
  searchChannelTestResultSchema,
  searchSettingsViewSchema,
} from "@/lib/admin/search-settings-view";
import type { SearchChannelRecord } from "@/lib/db/schema";
import {
  type SearchChannelSave,
  type SearchCredentialRefOption,
  type SearchPolicySave,
  SearchSettingsConflictError,
} from "@/lib/db/search-settings-queries";
import { SearchError } from "@/lib/search/errors";
import { defaultSearchChannel } from "@/lib/search/policy";
import {
  createSearchHarness,
  defaultAdapters,
  EMPTY_RESULT,
  type FakeAdapter,
  fakeAdapter,
  pluginInstallation,
  type SearchHarness,
  searchChannel,
  searchSettings,
} from "../../support/search-fixtures";

/**
 * Admin domain of the managed web search (design doc §4, §7.2). The policy,
 * adapters, plugin access, credential status and the store are injected, so
 * nothing here reaches a database, a plugin or a provider.
 */

const ADMIN = "00000000-0000-4000-8000-0000000000aa";
const OTHER_ADMIN = "00000000-0000-4000-8000-0000000000ab";
const SECRET = "sk-test-not-for-the-view";
const TESTED_AT = new Date("2026-12-01T00:00:00Z");

function patch(
  overrides: Partial<SearchSettingsPatch> = {}
): SearchSettingsPatch {
  return {
    channels: [],
    expectedRevision: 0,
    settings: {
      enabled: false,
      fallbackChannelId: null,
      fallbackEnabled: false,
      primaryChannelId: null,
    },
    ...overrides,
  };
}

function channelPatch(
  overrides: Partial<SearchSettingsPatch["channels"][number]> = {}
): SearchSettingsPatch["channels"][number] {
  return {
    credential: { action: "keep" },
    credentialRef: null,
    credentialSource: "dedicated",
    enabled: true,
    id: "deepseek",
    publicConfig: {},
    ...overrides,
  };
}

type AdminHarness = {
  deps: SearchSettingsAdminDeps;
  harness: SearchHarness;
  refOptions: SearchCredentialRefOption[];
  saved: SearchPolicySave[];
};

/** The gateway harness plus an in-memory store for the admin-only operations. */
function adminHarness(
  options: Parameters<typeof createSearchHarness>[0] = {}
): AdminHarness {
  const harness = createSearchHarness(options);
  const refOptions: SearchCredentialRefOption[] = [];
  const saved: SearchPolicySave[] = [];
  let stamp: { updatedAt: Date; updatedBy: string | null } | null = null;
  // A saved secret is a credential of that channel, never text kept in a row.
  const applySave = (
    prior: SearchChannelRecord,
    draft: SearchChannelSave
  ): SearchChannelRecord => {
    const { action } = draft.credential;
    if (action === "replace") {
      harness.credentials.add(draft.id);
    }
    if (action === "clear") {
      harness.credentials.delete(draft.id);
    }
    return {
      ...prior,
      credentialRef: draft.credentialRef,
      credentialSource: draft.credentialSource,
      credentialVersion: prior.credentialVersion + (action === "keep" ? 0 : 1),
      enabled: draft.enabled,
      encryptedCredentials: null,
      publicConfig: draft.publicConfig,
      revision: prior.revision + 1,
    };
  };
  const deps: SearchSettingsAdminDeps = {
    ...harness.deps,
    credentialStatus: (channel) =>
      channel.credentialSource === "model-plugin"
        ? channel.credentialRef === null
          ? "missing"
          : harness.credentials.has(channel.id)
            ? "configured"
            : "reference_invalid"
        : harness.credentials.has(channel.id)
          ? "configured"
          : "missing",
    loadCredentialRefOptions: async () => refOptions,
    loadStamp: async () => (stamp ? { ...stamp } : null),
    recordTest: async (channelId, tested, result) => {
      const row = harness.policy.channels.find(
        (channel) => channel.id === channelId
      );
      if (
        !row ||
        row.revision !== tested.revision ||
        row.credentialVersion !== tested.channelCredentialVersion
      ) {
        return false;
      }
      Object.assign(row, {
        testDurationMs: result.durationMs,
        testErrorCode: result.errorCode,
        testedAt: new Date(harness.clock),
        testedCredentialVersion: tested.credentialVersion,
        testedRevision: tested.revision,
        testStatus: result.status,
      });
      return true;
    },
    // Like the real resolver, a dedicated credential carries the row's version.
    resolveCredential: (channel, plugin) => {
      const credential = harness.deps.resolveCredential(channel, plugin);
      return credential && channel.credentialSource === "dedicated"
        ? { ...credential, version: channel.credentialVersion }
        : credential;
    },
    savePolicy: async (input) => {
      const current = harness.policy.settings?.revision ?? 0;
      if (current !== input.expectedRevision) {
        throw new SearchSettingsConflictError();
      }
      saved.push(input);
      const channels = harness.policy.channels.map((prior) => {
        const draft = input.channels.find((row) => row.id === prior.id);
        return draft ? applySave(prior, draft) : prior;
      });
      for (const draft of input.channels) {
        if (!channels.some((row) => row.id === draft.id)) {
          channels.push(applySave(defaultSearchChannel(draft.id), draft));
        }
      }
      harness.policy = {
        channels,
        settings: { ...input.settings, revision: current + 1 },
      };
      stamp = {
        updatedAt: new Date(harness.clock),
        updatedBy: input.userId,
      };
      return { revision: current + 1 };
    },
  };
  return { deps, harness, refOptions, saved };
}

const channelOf =
  (view: Awaited<ReturnType<typeof getSearchSettingsView>>) => (id: string) => {
    const channel = view.channels.find((row) => row.id === id);
    assert.ok(channel, id);
    return channel;
  };

const externalCalls = (harness: SearchHarness) =>
  [...harness.adapters.values()].reduce(
    (total, adapter) => total + adapter.calls.length,
    0
  );

test("the patch accepts explicit credential operations and nothing a secret could hide in", () => {
  const valid = patch({
    channels: [
      channelPatch({
        credential: { action: "replace", apiKey: `  ${SECRET}  ` },
      }),
      channelPatch({
        id: "pi-web-access-mcp",
        publicConfig: { provider: "brave" },
      }),
    ],
  });
  const parsed = searchSettingsPatchSchema.parse(valid);
  // The key is trimmed once, here, and nothing else is normalized.
  assert.equal(
    parsed.channels[0]?.credential.action === "replace" &&
      parsed.channels[0].credential.apiKey,
    SECRET
  );
  assert.equal(parsed.settings.enabled, false);

  const plugin = (publicConfig: Record<string, unknown>) =>
    channelPatch({ id: "pi-web-access-mcp", publicConfig });
  for (const invalid of [
    null,
    {},
    { ...valid, expectedRevision: -1 },
    { ...valid, expectedRevision: "0" },
    { ...valid, userId: "forged" },
    { ...valid, settings: { enabled: false } },
    { ...valid, settings: { ...valid.settings, primaryChannelId: "brave" } },
    { ...valid, channels: [channelPatch(), channelPatch()] },
    {
      ...valid,
      channels: [
        channelPatch({ credential: { action: "replace", apiKey: "   " } }),
      ],
    },
    {
      ...valid,
      channels: [
        channelPatch({
          credential: { action: "replace", apiKey: "sk with spaces" },
        }),
      ],
    },
    {
      ...valid,
      channels: [
        channelPatch({
          credential: { action: "replace", apiKey: "x".repeat(513) },
        }),
      ],
    },
    {
      ...valid,
      channels: [
        { ...channelPatch(), credential: { action: "keep", apiKey: SECRET } },
      ],
    },
    {
      ...valid,
      channels: [channelPatch({ publicConfig: { apiKey: SECRET } })],
    },
    { ...valid, channels: [plugin({ provider: "brave", proxy: "http://x" })] },
    { ...valid, channels: [plugin({ provider: "bing" })] },
    { ...valid, channels: [plugin({ package: "../etc/passwd" })] },
    {
      ...valid,
      channels: [
        channelPatch({
          credential: { action: "replace", apiKey: SECRET },
          credentialSource: "model-plugin",
        }),
      ],
    },
    {
      ...valid,
      channels: [
        channelPatch({
          credentialRef: crypto.randomUUID(),
          credentialSource: "dedicated",
        }),
      ],
    },
  ]) {
    assert.equal(searchSettingsPatchSchema.safeParse(invalid).success, false);
  }
  // The diagnostic takes the channel from the path and only a revision from the body.
  assert.equal(searchChannelIdSchema.safeParse("deepseek").success, true);
  assert.equal(searchChannelIdSchema.safeParse("brave").success, false);
  assert.deepEqual(searchChannelTestBodySchema.parse({ expectedRevision: 3 }), {
    expectedRevision: 3,
  });
  for (const invalid of [
    null,
    {},
    { expectedRevision: "3" },
    { channelId: "tavily", expectedRevision: 3 },
  ]) {
    assert.equal(searchChannelTestBodySchema.safeParse(invalid).success, false);
  }
});

test("before the first save the view lists every channel with defaults and nothing secret", async () => {
  const { deps } = adminHarness({ policy: { channels: [], settings: null } });
  const view = await getSearchSettingsView(deps);
  assert.equal(view.revision, 0);
  assert.equal(view.policy, null);
  assert.equal(view.status, "disabled");
  assert.equal(view.updatedAt, null);
  assert.deepEqual(view.credentialRefs, []);
  assert.deepEqual(
    view.channels.map((channel) => [channel.id, channel.access]),
    [
      ["deepseek", "ready"],
      ["tavily", "ready"],
      ["pi-web-access-mcp", "incomplete"],
    ]
  );
  for (const channel of view.channels) {
    assert.equal(channel.enabled, false);
    assert.equal(channel.revision, 0);
    assert.equal(channel.valid, false);
    assert.equal(channel.reason, "channel_disabled");
    assert.deepEqual(channel.credential, {
      ref: null,
      source: "dedicated",
      status: "missing",
    });
    assert.deepEqual(channel.diagnostic, {
      durationMs: null,
      errorCode: null,
      status: "untested",
      testedAt: null,
    });
  }
});

test("the summary follows the switch and the channel that can serve", async () => {
  const { deps, harness } = adminHarness();
  assert.equal((await getSearchSettingsView(deps)).status, "ready");

  // The primary is switched off and the fallback serves: attention is needed,
  // while search itself stays available through the fallback.
  harness.policy = {
    channels: [
      searchChannel({ enabled: false }),
      searchChannel({ id: "tavily" }),
    ],
    settings: searchSettings({
      fallbackChannelId: "tavily",
      fallbackEnabled: true,
    }),
  };
  harness.credentials.add("tavily");
  assert.equal((await getSearchSettingsView(deps)).status, "needs_attention");
  assert.equal(
    channelOf(await getSearchSettingsView(deps))("tavily").valid,
    true
  );

  // Nothing can serve.
  harness.credentials.delete("tavily");
  const idle = await getSearchSettingsView(deps);
  assert.equal(idle.status, "needs_attention");
  assert.equal(channelOf(idle)("tavily").reason, "credential_unavailable");

  harness.policy = {
    ...harness.policy,
    settings: searchSettings({ enabled: false }),
  };
  assert.equal((await getSearchSettingsView(deps)).status, "disabled");
});

test("credentials, access and diagnostics are three separate dimensions of a channel", async () => {
  const { deps, harness } = adminHarness({
    policy: {
      channels: [
        searchChannel({
          testDurationMs: 12,
          testErrorCode: null,
          testedAt: TESTED_AT,
          testedCredentialVersion: 0,
          testedRevision: 0,
          testStatus: "passed",
        }),
        searchChannel({
          id: "tavily",
          testDurationMs: 30,
          testErrorCode: "provider_auth_rejected",
          testedAt: TESTED_AT,
          testedCredentialVersion: 0,
          testedRevision: 0,
          testStatus: "failed",
        }),
        searchChannel({
          id: "pi-web-access-mcp",
          publicConfig: { package: "pi-web-access", provider: "brave" },
          revision: 2,
          testDurationMs: 30,
          testErrorCode: null,
          testedAt: TESTED_AT,
          testedCredentialVersion: 0,
          testedRevision: 1,
          testStatus: "passed",
        }),
      ],
      settings: searchSettings(),
    },
  });
  harness.credentials.add("tavily");
  harness.credentials.add("pi-web-access-mcp");
  let view = await getSearchSettingsView(deps);
  const deepseek = channelOf(view)("deepseek");
  // Dates cross the wire as ISO strings.
  assert.deepEqual(deepseek.diagnostic, {
    durationMs: 12,
    errorCode: null,
    status: "passed",
    testedAt: "2026-12-01T00:00:00.000Z",
  });
  assert.equal(deepseek.credential.status, "configured");
  // A failed diagnostic says why, as a class, and does not make the channel invalid.
  assert.deepEqual(channelOf(view)("tavily").diagnostic, {
    durationMs: 30,
    errorCode: "provider_auth_rejected",
    status: "failed",
    testedAt: "2026-12-01T00:00:00.000Z",
  });
  assert.equal(channelOf(view)("tavily").valid, true);
  // Tested on revision 1, saved again since: the result is outdated.
  const plugin = channelOf(view)("pi-web-access-mcp");
  assert.equal(plugin.diagnostic.status, "changed");
  assert.equal(plugin.access, "ready");
  assert.deepEqual(plugin.publicConfig, {
    package: "pi-web-access",
    provider: "brave",
  });
  assert.equal(plugin.valid, true);

  // The adapter's limits are read-only facts of the channel.
  assert.equal(deepseek.capabilities.maxQueryLength, 128);
  assert.equal(deepseek.capabilities.recency, "approximate");
  assert.equal(plugin.capabilities.hasPublishedDates, false);
  assert.equal(plugin.capabilities.internalRetry, "rate_limited_once");

  // A rotated key makes the earlier diagnostic outdated as well.
  harness.policy.channels[0] = {
    ...harness.policy.channels[0],
    credentialVersion: 1,
  };
  assert.equal(
    channelOf(await getSearchSettingsView(deps))("deepseek").diagnostic.status,
    "changed"
  );

  // Access and credential problems are reported where they belong.
  harness.accessReady.delete("pi-web-access-mcp");
  harness.credentials.delete("tavily");
  view = await getSearchSettingsView(deps);
  assert.equal(channelOf(view)("pi-web-access-mcp").access, "not_installed");
  assert.equal(
    channelOf(view)("pi-web-access-mcp").reason,
    "search_unconfigured"
  );
  assert.equal(channelOf(view)("tavily").credential.status, "missing");
  assert.equal(channelOf(view)("tavily").reason, "credential_unavailable");
});

test("the view and the diagnostic result satisfy the contract the admin page parses", async () => {
  const rich = adminHarness({
    adapters: defaultAdapters(),
    policy: {
      channels: [
        searchChannel({
          testDurationMs: 12,
          testErrorCode: null,
          testedAt: TESTED_AT,
          testedCredentialVersion: 0,
          testedRevision: 0,
          testStatus: "passed",
        }),
        searchChannel({
          id: "pi-web-access-mcp",
          publicConfig: { provider: "brave" },
          testDurationMs: 30,
          testErrorCode: "provider_auth_rejected",
          testedAt: TESTED_AT,
          testedCredentialVersion: 0,
          testedRevision: 0,
          testStatus: "failed",
        }),
      ],
      settings: searchSettings({
        fallbackChannelId: "pi-web-access-mcp",
        fallbackEnabled: true,
      }),
    },
  });
  // A failed parse on the page would leave the administrator without a form.
  searchSettingsViewSchema.parse(await getSearchSettingsView(rich.deps));
  searchSettingsViewSchema.parse(
    await getSearchSettingsView(
      adminHarness({ policy: { channels: [], settings: null } }).deps
    )
  );
  resetSearchDiagnosticsForTests();
  searchChannelTestResultSchema.parse(
    await testSearchChannel(
      "deepseek",
      { expectedRevision: 0 },
      ADMIN,
      rich.deps
    )
  );
});

test("a stale revision is a conflict and nothing is written", async () => {
  const { deps, saved } = adminHarness();
  await assert.rejects(
    saveSearchSettings(patch({ expectedRevision: 2 }), ADMIN, deps),
    isSearchSettingsConflict
  );
  assert.equal(saved.length, 0);
});

test("policy rules reject a selection that cannot serve and name the reasons", async () => {
  const cases: Array<{
    arrange?: (harness: SearchHarness) => void;
    draft: Partial<SearchSettingsPatch>;
    expected: string[];
    name: string;
    policy?: SearchHarness["policy"];
  }> = [
    {
      draft: {
        settings: {
          enabled: true,
          fallbackChannelId: null,
          fallbackEnabled: false,
          primaryChannelId: null,
        },
      },
      expected: ["primary_unavailable"],
      name: "the switch needs a primary",
    },
    {
      draft: {
        settings: {
          enabled: true,
          fallbackChannelId: null,
          fallbackEnabled: false,
          primaryChannelId: "deepseek",
        },
      },
      expected: ["channel_in_use"],
      name: "a selected channel may not stay switched off",
      policy: {
        channels: [searchChannel({ enabled: false })],
        settings: searchSettings({ enabled: false }),
      },
    },
    {
      draft: {
        settings: {
          enabled: true,
          fallbackChannelId: "deepseek",
          fallbackEnabled: true,
          primaryChannelId: "deepseek",
        },
      },
      expected: ["fallback_same_channel"],
      name: "the fallback is another channel",
      policy: {
        channels: [searchChannel(), searchChannel({ id: "tavily" })],
        settings: searchSettings({ enabled: false }),
      },
    },
    {
      draft: {
        settings: {
          enabled: true,
          fallbackChannelId: null,
          fallbackEnabled: true,
          primaryChannelId: "deepseek",
        },
      },
      expected: ["fallback_unavailable"],
      name: "an enabled fallback must be selected",
    },
    {
      // The fallback has no usable credential.
      arrange: (harness) => harness.credentials.delete("tavily"),
      draft: {
        settings: {
          enabled: true,
          fallbackChannelId: "tavily",
          fallbackEnabled: true,
          primaryChannelId: "deepseek",
        },
      },
      expected: ["fallback_unavailable"],
      name: "the fallback must be able to serve",
      policy: {
        channels: [searchChannel(), searchChannel({ id: "tavily" })],
        settings: searchSettings({ enabled: false }),
      },
    },
  ];
  for (const testCase of cases) {
    const { deps, harness, saved } = adminHarness(
      testCase.policy ? { policy: structuredClone(testCase.policy) } : {}
    );
    testCase.arrange?.(harness);
    await assert.rejects(
      saveSearchSettings(
        patch({
          expectedRevision: harness.policy.settings?.revision ?? 0,
          ...testCase.draft,
        }),
        ADMIN,
        deps
      ),
      (error: unknown) => {
        assert.ok(
          error instanceof SearchSettingsValidationError,
          testCase.name
        );
        assert.deepEqual(
          error.issues.map((issue) => issue.code),
          testCase.expected,
          testCase.name
        );
        return true;
      }
    );
    assert.equal(saved.length, 0, testCase.name);
  }
});

test("an incomplete configuration may be saved while nothing uses it", async () => {
  const { deps, saved } = adminHarness({
    policy: { channels: [], settings: null },
  });
  const view = await saveSearchSettings(
    patch({
      channels: [
        channelPatch({ credential: { action: "clear" }, enabled: false }),
        channelPatch({ enabled: false, id: "pi-web-access-mcp" }),
      ],
    }),
    ADMIN,
    deps
  );
  assert.equal(saved.length, 1);
  assert.equal(view.revision, 1);
  assert.equal(view.status, "disabled");
  assert.equal(channelOf(view)("pi-web-access-mcp").access, "incomplete");
  assert.equal(channelOf(view)("deepseek").credential.status, "missing");
  assert.equal(view.updatedAt, "1970-01-01T00:16:40.000Z");
});

test("a valid draft becomes explicit channel operations and the answer carries no secret", async () => {
  const { deps, saved } = adminHarness({
    policy: { channels: [], settings: null },
  });
  const view = await saveSearchSettings(
    patch({
      channels: [
        channelPatch({ credential: { action: "replace", apiKey: SECRET } }),
        channelPatch({
          credential: { action: "replace", apiKey: "sk-plugin-channel" },
          id: "pi-web-access-mcp",
          publicConfig: { package: "pi-web-access", provider: "tavily" },
        }),
      ],
      settings: {
        enabled: true,
        fallbackChannelId: "pi-web-access-mcp",
        fallbackEnabled: true,
        primaryChannelId: "deepseek",
      },
    }),
    ADMIN,
    deps
  );
  assert.equal(saved.length, 1);
  const [save] = saved;
  assert.ok(save);
  // Omitted channels are not part of the save at all.
  assert.deepEqual(
    save.channels.map((channel) => channel.id),
    ["deepseek", "pi-web-access-mcp"]
  );
  assert.equal(save.expectedRevision, 0);
  assert.equal(save.userId, ADMIN);
  assert.deepEqual(save.channels[0]?.credential, {
    action: "replace",
    apiKey: SECRET,
  });
  assert.equal(view.revision, 1);
  assert.equal(view.status, "ready");
  assert.deepEqual(view.policy, {
    enabled: true,
    fallbackChannelId: "pi-web-access-mcp",
    fallbackEnabled: true,
    primaryChannelId: "deepseek",
  });
  assert.equal(channelOf(view)("deepseek").credential.status, "configured");
  assert.equal(channelOf(view)("tavily").enabled, false);
  assert.equal(JSON.stringify(view).includes(SECRET), false);
  assert.equal(JSON.stringify(view).includes("sk-plugin"), false);
});

test("clearing a credential and dropping a reference are explicit and take effect at once", async () => {
  const pluginId = crypto.randomUUID();
  const { deps, harness, refOptions } = adminHarness({
    policy: {
      channels: [
        searchChannel({
          credentialRef: pluginId,
          credentialSource: "model-plugin",
        }),
      ],
      settings: searchSettings(),
    },
  });
  harness.plugins = [pluginInstallation({ id: pluginId })];
  refOptions.push({
    credentialsConfigured: true,
    displayName: "DeepSeek",
    enabled: true,
    id: pluginId,
    providerKey: "deepseek",
    updatedAt: new Date("2026-12-02T00:00:00Z"),
  });
  const before = await getSearchSettingsView(deps);
  assert.equal(channelOf(before)("deepseek").credential.status, "configured");
  assert.deepEqual(before.credentialRefs, [
    {
      credentialsConfigured: true,
      displayName: "DeepSeek",
      enabled: true,
      id: pluginId,
    },
  ]);

  // Keeping the reference while switching the switch on is allowed: it is valid.
  const kept = await saveSearchSettings(
    patch({
      expectedRevision: 3,
      settings: {
        enabled: true,
        fallbackChannelId: null,
        fallbackEnabled: false,
        primaryChannelId: "deepseek",
      },
    }),
    ADMIN,
    deps
  );
  assert.equal(kept.status, "ready");

  // Dropping the reference leaves the channel without a credential, which is
  // only accepted because the switch goes off in the same save.
  const dropped = await saveSearchSettings(
    patch({
      channels: [
        channelPatch({
          credentialRef: null,
          credentialSource: "model-plugin",
          enabled: false,
        }),
      ],
      expectedRevision: 4,
    }),
    ADMIN,
    deps
  );
  assert.equal(channelOf(dropped)("deepseek").credential.status, "missing");
  assert.equal(channelOf(dropped)("deepseek").credential.ref, null);
});

test("a reference must point at an installation of the DeepSeek provider", async () => {
  const pluginId = crypto.randomUUID();
  const { deps, refOptions } = adminHarness({
    policy: {
      channels: [searchChannel({ enabled: false })],
      settings: searchSettings({ enabled: false }),
    },
  });
  const referencing = patch({
    channels: [
      channelPatch({
        credentialRef: pluginId,
        credentialSource: "model-plugin",
        enabled: false,
      }),
    ],
    expectedRevision: 3,
  });
  await assert.rejects(
    saveSearchSettings(referencing, ADMIN, deps),
    (error: unknown) => {
      assert.ok(error instanceof SearchSettingsValidationError);
      assert.deepEqual(error.issues, [
        { channelId: "deepseek", code: "credential_ref_not_allowed" },
      ]);
      return true;
    }
  );
  refOptions.push({
    credentialsConfigured: true,
    displayName: "DeepSeek",
    enabled: true,
    id: pluginId,
    providerKey: "deepseek",
    updatedAt: new Date("2026-12-02T00:00:00Z"),
  });
  assert.equal(
    (await saveSearchSettings(referencing, ADMIN, deps)).revision,
    4
  );
});

test("a diagnostic is one fixed query on the saved channel, recorded for the version tested", async () => {
  const { deps, harness } = adminHarness({ adapters: defaultAdapters() });
  resetSearchDiagnosticsForTests();
  const result = await testSearchChannel(
    "deepseek",
    { expectedRevision: 0 },
    ADMIN,
    deps
  );
  assert.deepEqual(result, {
    applied: true,
    channelRevision: 0,
    durationMs: 0,
    errorCode: null,
    provider: "deepseek",
    status: "passed",
  });
  const [call, ...rest] = harness.adapters.get("deepseek")?.calls ?? [];
  assert.equal(rest.length, 0);
  // The key of the saved channel, one public query and the smallest page.
  assert.deepEqual(
    {
      apiKey: call?.apiKey,
      limit: call?.limit,
      query: call?.query,
      recency: call?.recency,
    },
    {
      apiKey: "key-deepseek",
      limit: 1,
      query: "technology news",
      recency: undefined,
    }
  );
  const [row] = harness.policy.channels;
  // Diagnostics never count as configuration changes.
  assert.equal(row?.revision, 0);
  assert.equal(row?.testStatus, "passed");
  assert.equal(row?.testedRevision, 0);
  assert.equal(row?.testedCredentialVersion, 0);
  assert.equal(
    channelOf(await getSearchSettingsView(deps))("deepseek").diagnostic.status,
    "passed"
  );
  // A diagnostic is not a business call: no call record is written.
  assert.deepEqual(harness.records, []);
});

test("the diagnostic never falls back and reports the channel's own failure class", async () => {
  const { deps, harness } = adminHarness({
    adapters: {
      ...defaultAdapters(),
      deepseek: fakeAdapter(new SearchError("provider_auth_rejected"), {
        maxQueryLength: 128,
        recency: "approximate",
      }),
    },
    policy: {
      channels: [searchChannel(), searchChannel({ id: "tavily" })],
      settings: searchSettings({
        fallbackChannelId: "tavily",
        fallbackEnabled: true,
      }),
    },
  });
  harness.credentials.add("tavily");
  resetSearchDiagnosticsForTests();
  const result = await testSearchChannel(
    "deepseek",
    { expectedRevision: 0 },
    ADMIN,
    deps
  );
  assert.equal(result.status, "failed");
  assert.equal(result.errorCode, "provider_auth_rejected");
  assert.equal(result.provider, null);
  assert.equal(result.applied, true);
  // A failure the business path would hand to the fallback stays with the channel.
  assert.equal(harness.adapters.get("tavily")?.calls.length, 0);
  assert.equal(
    harness.policy.channels[0]?.testErrorCode,
    "provider_auth_rejected"
  );
});

test("local failures are recorded with their class and make no external request", async () => {
  const cases: Array<{
    adapters?: Record<string, FakeAdapter>;
    arrange: (harness: SearchHarness) => void;
    expected: string;
    name: string;
    policy: SearchHarness["policy"];
  }> = [
    {
      arrange: () => undefined,
      expected: "search_unconfigured",
      name: "the plugin channel has no provider pinned",
      policy: {
        channels: [searchChannel({ id: "pi-web-access-mcp" })],
        settings: searchSettings({ primaryChannelId: "pi-web-access-mcp" }),
      },
    },
    {
      arrange: (harness) => harness.accessReady.clear(),
      expected: "search_unconfigured",
      name: "the plugin is not installed",
      policy: {
        channels: [
          searchChannel({
            id: "pi-web-access-mcp",
            publicConfig: { provider: "tavily" },
          }),
        ],
        settings: searchSettings({ primaryChannelId: "pi-web-access-mcp" }),
      },
    },
    {
      arrange: (harness) => harness.credentials.clear(),
      expected: "credential_unavailable",
      name: "no credential is saved",
      policy: { channels: [searchChannel()], settings: searchSettings() },
    },
    {
      adapters: {},
      arrange: () => undefined,
      expected: "search_unconfigured",
      name: "the channel has no implementation",
      policy: { channels: [searchChannel()], settings: searchSettings() },
    },
  ];
  for (const testCase of cases) {
    resetSearchDiagnosticsForTests();
    const { deps, harness } = adminHarness({
      adapters: testCase.adapters ?? defaultAdapters(),
      policy: structuredClone(testCase.policy),
    });
    testCase.arrange(harness);
    const channelId = harness.policy.channels[0]?.id;
    assert.ok(channelId);
    const result = await testSearchChannel(
      channelId,
      { expectedRevision: 0 },
      ADMIN,
      deps
    );
    assert.equal(result.status, "failed", testCase.name);
    assert.equal(result.errorCode, testCase.expected, testCase.name);
    assert.equal(result.applied, true, testCase.name);
    assert.equal(externalCalls(harness), 0, testCase.name);
    const [row] = harness.policy.channels;
    assert.equal(row?.testStatus, "failed", testCase.name);
    assert.equal(row?.testErrorCode, testCase.expected, testCase.name);
    assert.equal(row?.testedCredentialVersion, null, testCase.name);
  }
});

test("the switches do not block the diagnostic; an unsaved channel cannot be tested", async () => {
  const { deps } = adminHarness({
    adapters: defaultAdapters(),
    policy: {
      channels: [searchChannel({ enabled: false })],
      settings: searchSettings({ enabled: false }),
    },
  });
  resetSearchDiagnosticsForTests();
  const result = await testSearchChannel(
    "deepseek",
    { expectedRevision: 0 },
    ADMIN,
    deps
  );
  assert.equal(result.status, "passed");
  await assert.rejects(
    testSearchChannel("tavily", { expectedRevision: 0 }, ADMIN, deps),
    SearchChannelNotFoundError
  );
});

test("the channel revision the administrator sees must be the saved one", async () => {
  const { deps, harness } = adminHarness({ adapters: defaultAdapters() });
  resetSearchDiagnosticsForTests();
  await assert.rejects(
    testSearchChannel("deepseek", { expectedRevision: 1 }, ADMIN, deps),
    isSearchSettingsConflict
  );
  assert.equal(externalCalls(harness), 0);
  assert.equal(harness.policy.channels[0]?.testStatus, null);
});

test("a result that arrives after the channel changed is not attached to the new configuration", async () => {
  const { deps, harness } = adminHarness({ adapters: defaultAdapters() });
  resetSearchDiagnosticsForTests();
  harness.adapters.set(
    "deepseek",
    fakeAdapter(async () => {
      const [row] = harness.policy.channels;
      assert.ok(row);
      // Another administrator saves while the provider answers.
      harness.policy.channels[0] = {
        ...row,
        credentialVersion: 1,
        revision: 1,
      };
      return { ...EMPTY_RESULT, provider: "deepseek" };
    })
  );
  const result = await testSearchChannel(
    "deepseek",
    { expectedRevision: 0 },
    ADMIN,
    deps
  );
  assert.equal(result.status, "passed");
  assert.equal(result.channelRevision, 0);
  assert.equal(result.applied, false);
  assert.equal(harness.policy.channels[0]?.testStatus, null);
});

test("one diagnostic at a time per administrator and channel, three a minute", async () => {
  const { deps, harness } = adminHarness({
    adapters: defaultAdapters(),
    policy: {
      channels: [searchChannel(), searchChannel({ id: "tavily" })],
      settings: searchSettings({ primaryChannelId: "deepseek" }),
    },
  });
  harness.credentials.add("tavily");
  resetSearchDiagnosticsForTests();
  let finish: () => void = () => undefined;
  const gate = new Promise<void>((resolve) => {
    finish = resolve;
  });
  harness.adapters.set(
    "deepseek",
    fakeAdapter(async () => {
      await gate;
      return { ...EMPTY_RESULT, provider: "deepseek" };
    })
  );
  const first = testSearchChannel(
    "deepseek",
    { expectedRevision: 0 },
    ADMIN,
    deps
  );
  await assert.rejects(
    testSearchChannel("deepseek", { expectedRevision: 0 }, ADMIN, deps),
    SearchSettingsRateLimitedError,
    "the same administrator cannot run two at once"
  );
  // Another administrator and another channel are independent.
  await testSearchChannel("tavily", { expectedRevision: 0 }, ADMIN, deps);
  finish();
  assert.equal((await first).status, "passed");

  // The window holds three starts in total, the first one included.
  const { deepseek } = defaultAdapters();
  assert.ok(deepseek);
  harness.adapters.set("deepseek", deepseek);
  for (let attempt = 1; attempt < SEARCH_DIAGNOSTICS_PER_MINUTE; attempt += 1) {
    await testSearchChannel("deepseek", { expectedRevision: 0 }, ADMIN, deps);
  }
  await assert.rejects(
    testSearchChannel("deepseek", { expectedRevision: 0 }, ADMIN, deps),
    SearchSettingsRateLimitedError,
    `${SEARCH_DIAGNOSTICS_PER_MINUTE} a minute`
  );
  await testSearchChannel(
    "deepseek",
    { expectedRevision: 0 },
    OTHER_ADMIN,
    deps
  );
  harness.clock += 60_000;
  assert.equal(
    (await testSearchChannel("deepseek", { expectedRevision: 0 }, ADMIN, deps))
      .status,
    "passed"
  );
});

test("a failing diagnostic releases its slot and is still counted", async () => {
  const { deps, harness } = adminHarness({
    adapters: { deepseek: fakeAdapter(new SearchError("search_timeout")) },
  });
  resetSearchDiagnosticsForTests();
  for (let attempt = 0; attempt < SEARCH_DIAGNOSTICS_PER_MINUTE; attempt += 1) {
    const result = await testSearchChannel(
      "deepseek",
      { expectedRevision: 0 },
      ADMIN,
      deps
    );
    assert.equal(result.errorCode, "search_timeout");
  }
  await assert.rejects(
    testSearchChannel("deepseek", { expectedRevision: 0 }, ADMIN, deps),
    SearchSettingsRateLimitedError
  );
  assert.equal(externalCalls(harness), SEARCH_DIAGNOSTICS_PER_MINUTE);
});

test("settings HTTP boundary denies before any dependency, validates input and reports conflicts and failures safely", async () => {
  const dir = await mkdtemp(path.join(tmpdir(), "search-settings-route-"));
  const state = {
    admin: false,
    calls: [] as string[],
    conflict: false,
    fail: false,
    invalid: false,
  };
  const scope = globalThis as typeof globalThis & {
    searchSettingsTestState?: typeof state;
  };
  scope.searchSettingsTestState = state;
  try {
    const outfile = path.join(dir, "route.mjs");
    await build({
      bundle: true,
      entryPoints: ["app/(admin)/api/admin/search-settings/route.ts"],
      format: "esm",
      outfile,
      platform: "node",
      plugins: [
        {
          name: "search-settings-fixtures",
          setup(builder) {
            builder.onResolve(
              {
                filter:
                  /^@\/lib\/(admin\/(access|search-settings)|errors|search\/policy)$/,
              },
              (args) => ({ namespace: "fixture", path: args.path })
            );
            builder.onLoad({ filter: /.*/, namespace: "fixture" }, (args) => {
              let contents = "";
              if (args.path.endsWith("/access")) {
                contents =
                  "export async function requireAdminRole() { return globalThis.searchSettingsTestState.admin ? {userId:'trusted-admin'} : null; }";
              } else if (args.path.endsWith("/errors")) {
                contents =
                  "export class ChatbotError { toResponse(){return Response.json({error:'unauthorized'}, {status:401});} }";
              } else if (args.path.endsWith("/search/policy")) {
                contents =
                  'export const PI_WEB_ACCESS_PROVIDERS = ["brave", "deepseek", "exa", "tavily"];';
              } else {
                contents = `
                  const state = () => globalThis.searchSettingsTestState;
                  export class SearchSettingsValidationError extends Error { issues = [{ code: "primary_unavailable" }]; }
                  export class SearchChannelNotFoundError extends Error {}
                  export class SearchSettingsRateLimitedError extends Error {}
                  export function isSearchSettingsConflict(error) { return error?.name === "Conflict"; }
                  function fail() { if (state().conflict) { const error = new Error("credential-secret"); error.name = "Conflict"; throw error; }
                    if (state().invalid) throw new SearchSettingsValidationError();
                    if (state().fail) throw Error("credential-secret"); }
                  export async function getSearchSettingsView() { state().calls.push("view"); fail(); return { revision: 4, status: "ready" }; }
                  export async function saveSearchSettings(body, userId) { state().calls.push("save:" + body.expectedRevision + ":" + userId); fail(); return { revision: body.expectedRevision + 1, status: "ready" }; }
                  export async function testSearchChannel(channelId, input, userId) { state().calls.push("test:" + channelId + ":" + input.expectedRevision + ":" + userId); fail();
                    if (state().rateLimited) throw new SearchSettingsRateLimitedError();
                    if (state().notFound) throw new SearchChannelNotFoundError();
                    return { applied: true, channelRevision: input.expectedRevision, durationMs: 3, errorCode: null, provider: channelId, status: "passed" }; }
                `;
              }
              return { contents, loader: "js" };
            });
          },
        },
      ],
    });
    const { GET, PATCH } = await import(outfile);
    const sendPatch = (body: string) =>
      PATCH(
        new Request("http://localhost/api/admin/search-settings", {
          body,
          method: "PATCH",
        })
      );
    const valid = JSON.stringify({
      channels: [
        {
          credential: { action: "keep" },
          credentialRef: null,
          credentialSource: "dedicated",
          enabled: true,
          id: "deepseek",
          publicConfig: {},
        },
      ],
      expectedRevision: 4,
      settings: {
        enabled: true,
        fallbackChannelId: null,
        fallbackEnabled: false,
        primaryChannelId: "deepseek",
      },
    });

    // Authorization comes first: nothing is read or written for a stranger.
    assert.equal((await GET()).status, 401);
    assert.equal((await sendPatch(valid)).status, 401);
    assert.deepEqual(state.calls, []);

    state.admin = true;
    for (const body of [
      "{",
      "null",
      "{}",
      JSON.stringify({ ...JSON.parse(valid), userId: "forged" }),
    ]) {
      const response = await sendPatch(body);
      assert.equal(response.status, 400, body);
      assert.equal(response.headers.get("cache-control"), "no-store");
      assert.deepEqual(await response.json(), {
        error: "search-settings:invalid-input",
      });
    }
    assert.deepEqual(state.calls, []);

    const saved = await sendPatch(valid);
    assert.equal(saved.status, 200);
    assert.equal(saved.headers.get("cache-control"), "no-store");
    assert.deepEqual(await saved.json(), { revision: 5, status: "ready" });
    assert.deepEqual(state.calls, ["save:4:trusted-admin"]);

    const loaded = await GET();
    assert.equal(loaded.status, 200);
    assert.equal(loaded.headers.get("cache-control"), "no-store");
    assert.deepEqual(state.calls.at(-1), "view");

    state.conflict = true;
    const conflict = await sendPatch(valid);
    assert.equal(conflict.status, 409);
    assert.deepEqual(await conflict.json(), {
      error: "search-settings:revision-conflict",
    });

    state.conflict = false;
    state.invalid = true;
    const rejected = await sendPatch(valid);
    assert.equal(rejected.status, 400);
    assert.deepEqual(await rejected.json(), {
      error: "search-settings:invalid-policy",
      issues: [{ code: "primary_unavailable" }],
    });

    state.invalid = false;
    state.fail = true;
    for (const failure of [await GET(), await sendPatch(valid)]) {
      assert.equal(failure.status, 503);
      assert.equal((await failure.text()).includes("credential-secret"), false);
    }
  } finally {
    scope.searchSettingsTestState = undefined;
    await rm(dir, { force: true, recursive: true });
  }
});

test("the diagnostic endpoint maps every outcome to its own status and leaks no cause", async () => {
  const dir = await mkdtemp(path.join(tmpdir(), "search-settings-test-route-"));
  const state = {
    admin: false,
    calls: [] as string[],
    conflict: false,
    fail: false,
    notFound: false,
    rateLimited: false,
  };
  const scope = globalThis as typeof globalThis & {
    searchSettingsTestState?: typeof state;
  };
  scope.searchSettingsTestState = state;
  try {
    const outfile = path.join(dir, "route.mjs");
    await build({
      bundle: true,
      entryPoints: [
        "app/(admin)/api/admin/search-settings/channels/[id]/test/route.ts",
      ],
      format: "esm",
      outfile,
      platform: "node",
      plugins: [
        {
          name: "search-settings-fixtures",
          setup(builder) {
            builder.onResolve(
              {
                filter:
                  /^@\/lib\/(admin\/(access|search-settings)|errors|search\/policy)$/,
              },
              (args) => ({ namespace: "fixture", path: args.path })
            );
            builder.onLoad({ filter: /.*/, namespace: "fixture" }, (args) => {
              let contents = "";
              if (args.path.endsWith("/access")) {
                contents =
                  "export async function requireAdminRole() { return globalThis.searchSettingsTestState.admin ? {userId:'trusted-admin'} : null; }";
              } else if (args.path.endsWith("/errors")) {
                contents =
                  "export class ChatbotError { toResponse(){return Response.json({error:'unauthorized'}, {status:401});} }";
              } else if (args.path.endsWith("/search/policy")) {
                contents =
                  'export const PI_WEB_ACCESS_PROVIDERS = ["brave", "deepseek", "exa", "tavily"];';
              } else {
                contents = `
                  const state = () => globalThis.searchSettingsTestState;
                  export class SearchChannelNotFoundError extends Error {}
                  export class SearchSettingsRateLimitedError extends Error {}
                  export function isSearchSettingsConflict(error) { return error?.name === "Conflict"; }
                  export async function testSearchChannel(channelId, input, userId) {
                    state().calls.push("test:" + channelId + ":" + input.expectedRevision + ":" + userId);
                    if (state().conflict) { const error = new Error("credential-secret"); error.name = "Conflict"; throw error; }
                    if (state().fail) throw Error("credential-secret");
                    if (state().rateLimited) throw new SearchSettingsRateLimitedError();
                    if (state().notFound) throw new SearchChannelNotFoundError();
                    return { applied: true, channelRevision: input.expectedRevision, durationMs: 3, errorCode: null, provider: channelId, status: "passed" };
                  }
                `;
              }
              return { contents, loader: "js" };
            });
          },
        },
      ],
    });
    const { POST } = await import(outfile);
    const post = (id: string, body: string) =>
      POST(
        new Request(
          `http://localhost/api/admin/search-settings/channels/${id}/test`,
          { body, method: "POST" }
        ),
        {
          params: Promise.resolve({ id }),
        }
      );

    assert.equal(
      (await post("deepseek", '{"expectedRevision":2}')).status,
      401
    );
    assert.deepEqual(state.calls, []);

    state.admin = true;
    for (const [id, body] of [
      ["brave", '{"expectedRevision":2}'],
      ["deepseek", "{"],
      ["deepseek", "{}"],
      ["deepseek", '{"expectedRevision":"2"}'],
      // The channel comes from the path; the body cannot name another one.
      ["deepseek", '{"expectedRevision":2,"channelId":"tavily"}'],
    ]) {
      const response = await post(id, body);
      assert.equal(response.status, 400, `${id} ${body}`);
      assert.equal(response.headers.get("cache-control"), "no-store");
      assert.deepEqual(await response.json(), {
        error: "search-settings:invalid-input",
      });
    }
    assert.deepEqual(state.calls, []);

    const passed = await post("pi-web-access-mcp", '{"expectedRevision":2}');
    assert.equal(passed.status, 200);
    assert.equal(passed.headers.get("cache-control"), "no-store");
    assert.deepEqual(await passed.json(), {
      applied: true,
      channelRevision: 2,
      durationMs: 3,
      errorCode: null,
      provider: "pi-web-access-mcp",
      status: "passed",
    });
    assert.deepEqual(state.calls, ["test:pi-web-access-mcp:2:trusted-admin"]);

    const outcomes: [
      "conflict" | "fail" | "notFound" | "rateLimited",
      number,
      string,
    ][] = [
      ["conflict", 409, "search-settings:revision-conflict"],
      ["rateLimited", 429, "search-settings:rate-limited"],
      ["notFound", 404, "search-settings:channel-not-found"],
      ["fail", 503, "search-settings:unavailable"],
    ];
    for (const [flag, status, error] of outcomes) {
      state[flag] = true;
      const response = await post("deepseek", '{"expectedRevision":2}');
      state[flag] = false;
      assert.equal(response.status, status, flag);
      const text = await response.text();
      assert.equal(text.includes("credential-secret"), false, flag);
      assert.deepEqual(JSON.parse(text), { error }, flag);
    }
  } finally {
    scope.searchSettingsTestState = undefined;
    await rm(dir, { force: true, recursive: true });
  }
});
