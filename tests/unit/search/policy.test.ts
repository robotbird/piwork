import assert from "node:assert/strict";
import test from "node:test";
import {
  evaluateSearchCapability,
  evaluateSearchChannel,
  hasCompleteStaticConfig,
  PI_WEB_ACCESS_PROVIDERS,
  SEARCH_RUN_LIMITS,
  type SearchChannelState,
  type SearchPolicyDraft,
  validateSearchPolicyDraft,
  validSearchChannel,
} from "../../../lib/search/policy";
import {
  pluginInstallation,
  searchChannel,
  searchSettings,
} from "../../support/search-fixtures";

const READY = { accessReady: true, credentialAvailable: true };

test("static configuration is complete only for the shapes the rules allow", () => {
  assert.equal(hasCompleteStaticConfig(searchChannel()), true);
  const ref = crypto.randomUUID();
  assert.equal(
    hasCompleteStaticConfig(
      searchChannel({ credentialRef: ref, credentialSource: "model-plugin" })
    ),
    true
  );
  assert.equal(
    hasCompleteStaticConfig(
      searchChannel({ credentialSource: "model-plugin" })
    ),
    false,
    "a plugin reference must name an installation"
  );
  assert.equal(hasCompleteStaticConfig(searchChannel({ id: "tavily" })), true);
  assert.equal(
    hasCompleteStaticConfig(
      searchChannel({
        credentialRef: ref,
        credentialSource: "model-plugin",
        id: "tavily",
      })
    ),
    false,
    "only DeepSeek may borrow a model credential"
  );
  for (const provider of PI_WEB_ACCESS_PROVIDERS) {
    assert.equal(
      hasCompleteStaticConfig(
        searchChannel({ id: "pi-web-access-mcp", publicConfig: { provider } })
      ),
      true,
      provider
    );
  }
  for (const publicConfig of [
    {},
    { provider: "auto" },
    { provider: "kimi" },
    { provider: ["tavily", "brave"] },
  ]) {
    assert.equal(
      hasCompleteStaticConfig(
        searchChannel({ id: "pi-web-access-mcp", publicConfig })
      ),
      false,
      JSON.stringify(publicConfig)
    );
  }
});

test("the local validity check reports the first failing step in policy order", () => {
  assert.deepEqual(evaluateSearchChannel(undefined, READY), {
    reason: "search_unconfigured",
    valid: false,
  });
  assert.deepEqual(
    evaluateSearchChannel(searchChannel({ enabled: false }), READY),
    { reason: "channel_disabled", valid: false },
    "a disabled channel is reported as disabled even when incomplete"
  );
  assert.deepEqual(
    evaluateSearchChannel(
      searchChannel({ credentialSource: "model-plugin" }),
      READY
    ),
    { reason: "search_unconfigured", valid: false }
  );
  assert.deepEqual(
    evaluateSearchChannel(searchChannel(), {
      accessReady: false,
      credentialAvailable: true,
    }),
    { reason: "search_unconfigured", valid: false },
    "plugin access not ready is a configuration gap"
  );
  assert.deepEqual(
    evaluateSearchChannel(searchChannel(), {
      accessReady: true,
      credentialAvailable: false,
    }),
    { reason: "credential_unavailable", valid: false }
  );
  assert.deepEqual(
    evaluateSearchChannel(searchChannel(), READY),
    validSearchChannel()
  );
});

test("tool assembly follows the runtime rule: switch on and primary valid, or fallback enabled and valid", () => {
  const states: Partial<Record<string, SearchChannelState>> = {
    deepseek: validSearchChannel(),
    tavily: { reason: "credential_unavailable", valid: false },
  };
  // The primary lost its credential; only the fallback could serve.
  const primaryDown: Partial<Record<string, SearchChannelState>> = {
    deepseek: { reason: "credential_unavailable", valid: false },
    tavily: validSearchChannel(),
  };
  assert.deepEqual(evaluateSearchCapability(null, states), {
    capable: false,
    reason: "disabled",
  });
  assert.deepEqual(
    evaluateSearchCapability(searchSettings({ enabled: false }), states),
    { capable: false, reason: "disabled" }
  );
  assert.deepEqual(evaluateSearchCapability(searchSettings(), states), {
    capable: true,
    channel: "deepseek",
    primaryValid: true,
  });
  // A valid fallback never replaces a valid primary.
  assert.deepEqual(
    evaluateSearchCapability(
      searchSettings({
        fallbackChannelId: "tavily",
        fallbackEnabled: true,
      }),
      { ...states, tavily: validSearchChannel() }
    ),
    { capable: true, channel: "deepseek", primaryValid: true }
  );
  // Primary invalid: the fallback serves only when it is enabled and valid.
  const degraded = searchSettings({
    fallbackChannelId: "tavily",
    fallbackEnabled: true,
  });
  assert.deepEqual(evaluateSearchCapability(degraded, primaryDown), {
    capable: true,
    channel: "tavily",
    primaryValid: false,
  });
  assert.deepEqual(
    evaluateSearchCapability(
      { ...degraded, fallbackEnabled: false },
      primaryDown
    ),
    { capable: false, reason: "unconfigured" }
  );
  // Both invalid: tools are not assembled.
  const bothDown: Partial<Record<string, SearchChannelState>> = {
    deepseek: { reason: "credential_unavailable", valid: false },
    tavily: { reason: "credential_unavailable", valid: false },
  };
  assert.deepEqual(evaluateSearchCapability(degraded, bothDown), {
    capable: false,
    reason: "unconfigured",
  });
  assert.deepEqual(evaluateSearchCapability(searchSettings(), {}), {
    capable: false,
    reason: "unconfigured",
  });
  // No primary selected at all: an enabled, valid fallback still serves.
  assert.deepEqual(
    evaluateSearchCapability(
      searchSettings({ ...degraded, primaryChannelId: null }),
      primaryDown
    ),
    { capable: true, channel: "tavily", primaryValid: false }
  );
});

function draft(overrides: Partial<SearchPolicyDraft> = {}): SearchPolicyDraft {
  return {
    channels: [searchChannel()],
    credentialRefs: {},
    settings: searchSettings(),
    states: { deepseek: validSearchChannel() },
    ...overrides,
  };
}

const codes = (issues: ReturnType<typeof validateSearchPolicyDraft>) =>
  issues.map((issue) => issue.code);

test("saving accepts a serving policy and incomplete configuration while switched off", () => {
  assert.deepEqual(validateSearchPolicyDraft(draft()), []);
  assert.deepEqual(
    validateSearchPolicyDraft(
      draft({
        channels: [searchChannel({ enabled: false, publicConfig: {} })],
        settings: searchSettings({ enabled: false, primaryChannelId: null }),
        states: {},
      })
    ),
    [],
    "switched off: disabled, incomplete and unselected channels may be saved"
  );
});

test("saving rejects a switch or fallback that cannot serve, with one issue per problem", () => {
  assert.deepEqual(
    codes(
      validateSearchPolicyDraft(
        draft({
          states: {
            deepseek: { reason: "credential_unavailable", valid: false },
          },
        })
      )
    ),
    ["primary_unavailable"]
  );
  assert.deepEqual(
    codes(
      validateSearchPolicyDraft(
        draft({ settings: searchSettings({ primaryChannelId: null }) })
      )
    ),
    ["primary_unavailable"],
    "the switch requires a selected primary"
  );
  assert.deepEqual(
    codes(
      validateSearchPolicyDraft(
        draft({
          settings: searchSettings({
            fallbackChannelId: null,
            fallbackEnabled: true,
          }),
        })
      )
    ),
    ["fallback_unavailable"],
    "an enabled fallback requires a selected channel"
  );
  assert.deepEqual(
    codes(
      validateSearchPolicyDraft(
        draft({
          channels: [searchChannel({ enabled: false })],
          states: { deepseek: { reason: "channel_disabled", valid: false } },
        })
      )
    ),
    ["channel_in_use"],
    "the primary cannot be switched off on its own while it serves"
  );
  const withFallback = {
    fallbackChannelId: "tavily" as const,
    fallbackEnabled: true,
  };
  assert.deepEqual(
    codes(
      validateSearchPolicyDraft(
        draft({
          settings: searchSettings(withFallback),
          states: { deepseek: validSearchChannel() },
        })
      )
    ),
    ["fallback_unavailable"]
  );
  assert.deepEqual(
    codes(
      validateSearchPolicyDraft(
        draft({
          channels: [searchChannel({ enabled: false, id: "tavily" })],
          settings: searchSettings({
            ...withFallback,
            primaryChannelId: "deepseek",
          }),
          states: { deepseek: validSearchChannel() },
        })
      )
    ),
    ["channel_in_use"],
    "an enabled fallback cannot be switched off on its own"
  );
  assert.deepEqual(
    codes(
      validateSearchPolicyDraft(
        draft({
          settings: searchSettings({
            ...withFallback,
            fallbackChannelId: "deepseek",
          }),
        })
      )
    ),
    ["fallback_same_channel"],
    "the fallback must be another adapter type"
  );
  assert.deepEqual(
    validateSearchPolicyDraft(
      draft({
        settings: searchSettings({ enabled: false, primaryChannelId: null }),
      })
    ),
    [],
    "with the switch off nothing serves, so nothing is required"
  );
});

test("saving rejects credential references the rules forbid and accepts an explicit DeepSeek reference", () => {
  const deepseek = pluginInstallation();
  const other = pluginInstallation({ providerKey: "zhipuai" });
  const reference = (
    providerKey: string,
    channelId: "deepseek" | "tavily" = "deepseek"
  ) =>
    draft({
      channels: [
        searchChannel({
          credentialRef: deepseek.id,
          credentialSource: "model-plugin",
          id: channelId,
        }),
      ],
      credentialRefs: { [deepseek.id]: { providerKey } },
    });
  assert.deepEqual(codes(validateSearchPolicyDraft(reference("deepseek"))), []);
  assert.deepEqual(codes(validateSearchPolicyDraft(reference("zhipuai"))), [
    "credential_ref_not_allowed",
  ]);
  assert.deepEqual(
    codes(validateSearchPolicyDraft(reference("deepseek", "tavily"))),
    ["credential_source_not_allowed"]
  );
  assert.deepEqual(
    codes(
      validateSearchPolicyDraft(
        draft({
          channels: [searchChannel({ credentialRef: other.id })],
          credentialRefs: { [other.id]: { providerKey: "zhipuai" } },
        })
      )
    ),
    ["credential_ref_not_allowed"],
    "a reference is only meaningful for the model-plugin source"
  );
  assert.deepEqual(
    codes(
      validateSearchPolicyDraft(
        draft({
          channels: [
            searchChannel({
              credentialRef: crypto.randomUUID(),
              credentialSource: "model-plugin",
            }),
          ],
          credentialRefs: {},
        })
      )
    ),
    ["credential_ref_not_allowed"],
    "a deleted or unknown installation cannot be referenced"
  );
});

test("per-run limits keep the current values per session shape", () => {
  assert.deepEqual(SEARCH_RUN_LIMITS, {
    "in-process": 20,
    lightweight: 6,
    sandbox: 20,
  });
});
