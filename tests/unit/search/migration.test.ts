import assert from "node:assert/strict";
import test from "node:test";
import { searchSettingsPatchSchema } from "@/lib/admin/search-settings-schema";
import {
  type LegacySearchEnvironment,
  type MigrationIssueCode,
  planSearchMigration,
} from "@/lib/search/migration";

/**
 * The migration plan (design doc §8.2): what the old configuration becomes,
 * row by row of its table, and what is left for an administrator to decide.
 */

const TAVILY_KEY = "tvly-real-key-not-for-reports";
const DEEPSEEK_KEY = "sk-real-key-not-for-reports";
const PLUGIN_KEY = "bsk-real-key-not-for-reports";
const INSTALLATION_ID = "00000000-0000-4000-8000-0000000000d5";
const INSTALLED = [{ name: "pi-web-access", version: "0.47.0" }];

function legacy(
  overrides: Partial<LegacySearchEnvironment> = {}
): LegacySearchEnvironment {
  return {
    deepseekInstallation: null,
    enabled: false,
    env: {},
    packages: undefined,
    passEnv: undefined,
    pluginConfig: null,
    provider: undefined,
    searchPackages: [],
    ...overrides,
  };
}

/** A plugin that is installed, compatible and pinned to Brave with a key. */
const validPlugin = {
  env: { BRAVE_API_KEY: PLUGIN_KEY },
  pluginConfig: { searchProvider: "brave" } as Record<string, unknown>,
  searchPackages: INSTALLED,
};

const codesOf = (issues: Array<{ code: MigrationIssueCode }>) =>
  issues.map((issue) => issue.code);

const PLUGIN = "pi-web-access-mcp";

test("a plan of nothing: search stays off and the administrator is told", () => {
  const plan = planSearchMigration(legacy());
  assert.equal(plan.candidate.settings.enabled, false);
  assert.deepEqual(plan.candidate.channels, []);
  // The absent plugin is mentioned for completeness; it is not a problem.
  assert.deepEqual(plan.issues, [
    {
      channel: "pi-web-access-mcp",
      code: "plugin_not_installed",
      detail: "pi-web-access",
    },
    { channel: null, code: "nothing_to_migrate" },
  ]);
  assert.equal(plan.needsAttention, true);
});

test("row 1: the native channel imports, no plugin; on, native primary, no fallback", () => {
  const plan = planSearchMigration(
    legacy({
      enabled: true,
      env: { TAVILY_API_KEY: TAVILY_KEY },
      provider: "tavily",
    })
  );
  assert.deepEqual(plan.candidate.settings, {
    enabled: true,
    fallbackChannelId: null,
    fallbackEnabled: false,
    primaryChannelId: "tavily",
  });
  assert.deepEqual(plan.candidate.channels, [
    {
      credential: { action: "replace", apiKey: TAVILY_KEY },
      credentialRef: null,
      credentialSource: "dedicated",
      enabled: true,
      id: "tavily",
      publicConfig: {},
    },
  ]);
  // A plugin that was never installed is not a problem to solve.
  assert.deepEqual(codesOf(plan.issues), ["plugin_not_installed"]);
  assert.equal(plan.needsAttention, false);
  assert.deepEqual(plan.summary, {
    channels: [{ credential: "dedicated", enabled: true, id: "tavily" }],
    enabled: true,
    fallbackEnabled: false,
    primaryChannelId: "tavily",
  });
});

test("row 2: the native channel imports while the plugin fails its checks", () => {
  const plan = planSearchMigration(
    legacy({
      enabled: true,
      env: { TAVILY_API_KEY: TAVILY_KEY },
      pluginConfig: { searchProvider: "brave" },
      searchPackages: [{ name: "pi-web-access", version: "0.46.0" }],
    })
  );
  assert.equal(plan.candidate.settings.primaryChannelId, "tavily");
  assert.equal(plan.candidate.settings.enabled, true);
  assert.equal(
    plan.candidate.channels.find((channel) => channel.id === PLUGIN)?.enabled,
    false
  );
  assert.equal(plan.needsAttention, true);
  assert.deepEqual(codesOf(plan.issues), [
    "plugin_version_unsupported",
    "plugin_credential_missing",
  ]);
});

test("row 3: both import; the plugin stays first as it was in the sandbox, and the fallback is left to the administrator", () => {
  const plan = planSearchMigration(
    legacy({
      ...validPlugin,
      enabled: true,
      env: { BRAVE_API_KEY: PLUGIN_KEY, TAVILY_API_KEY: TAVILY_KEY },
    })
  );
  assert.equal(plan.candidate.settings.enabled, true);
  assert.equal(plan.candidate.settings.primaryChannelId, PLUGIN);
  assert.equal(plan.candidate.settings.fallbackEnabled, false);
  // The native channel is registered, switched on and not made the fallback.
  assert.deepEqual(
    plan.candidate.channels.map((channel) => [channel.id, channel.enabled]),
    [
      ["tavily", true],
      [PLUGIN, true],
    ]
  );
  assert.deepEqual(codesOf(plan.issues), ["fallback_left_to_admin"]);
  assert.equal(plan.needsAttention, false);
});

test("row 4: the switch was off; a valid plugin switches search on with itself as primary", () => {
  const plan = planSearchMigration(legacy({ ...validPlugin, enabled: false }));
  assert.deepEqual(plan.candidate.settings, {
    enabled: true,
    fallbackChannelId: null,
    fallbackEnabled: false,
    primaryChannelId: PLUGIN,
  });
  assert.deepEqual(plan.candidate.channels, [
    {
      credential: { action: "replace", apiKey: PLUGIN_KEY },
      credentialRef: null,
      credentialSource: "dedicated",
      enabled: true,
      id: PLUGIN,
      publicConfig: { package: "pi-web-access", provider: "brave" },
    },
  ]);
  assert.deepEqual(plan.issues, []);
  assert.equal(plan.needsAttention, false);
});

test("row 5: the switch was on but the key is a placeholder; the plugin serves and the native channel is pending", () => {
  const plan = planSearchMigration(
    legacy({
      ...validPlugin,
      enabled: true,
      env: { BRAVE_API_KEY: PLUGIN_KEY, TAVILY_API_KEY: "tvly-your-api-key" },
      provider: "tavily",
    })
  );
  assert.equal(plan.candidate.settings.primaryChannelId, PLUGIN);
  assert.equal(plan.candidate.settings.enabled, true);
  assert.deepEqual(plan.issues, [
    { channel: "tavily", code: "native_credential_missing" },
  ]);
  assert.equal(plan.needsAttention, true);
});

test("row 6: nothing imports; search stays off and it is pending", () => {
  const plan = planSearchMigration(
    legacy({ enabled: true, env: { TAVILY_API_KEY: "  " }, provider: "tavily" })
  );
  assert.equal(plan.candidate.settings.enabled, false);
  assert.deepEqual(codesOf(plan.issues), [
    "native_credential_missing",
    "plugin_not_installed",
    "nothing_importable",
  ]);
  assert.equal(plan.needsAttention, true);
});

test("without a chosen provider the old order decides and becomes an explicit choice", () => {
  const both = planSearchMigration(
    legacy({
      enabled: true,
      env: { DEEPSEEK_API_KEY: DEEPSEEK_KEY, TAVILY_API_KEY: TAVILY_KEY },
    })
  );
  assert.equal(both.candidate.settings.primaryChannelId, "tavily");
  // Both keys are imported; only the channel in use is switched on.
  assert.deepEqual(
    both.candidate.channels.map((channel) => [
      channel.id,
      channel.enabled,
      channel.credential,
    ]),
    [
      ["deepseek", false, { action: "replace", apiKey: DEEPSEEK_KEY }],
      ["tavily", true, { action: "replace", apiKey: TAVILY_KEY }],
    ]
  );

  const onlyDeepSeek = planSearchMigration(
    legacy({ enabled: true, env: { DEEPSEEK_API_KEY: DEEPSEEK_KEY } })
  );
  assert.equal(onlyDeepSeek.candidate.settings.primaryChannelId, "deepseek");
});

test("an unknown provider is reported and does not become a channel", () => {
  const plan = planSearchMigration(
    legacy({
      enabled: true,
      env: { TAVILY_API_KEY: TAVILY_KEY },
      provider: "brave",
    })
  );
  assert.deepEqual(plan.issues[0], {
    channel: null,
    code: "native_provider_invalid",
    detail: "brave",
  });
  // The old order still finds Tavily.
  assert.equal(plan.candidate.settings.primaryChannelId, "tavily");
  // A value with another shape is reported without being echoed.
  const odd = planSearchMigration(
    legacy({ enabled: false, provider: "not a provider" })
  );
  assert.deepEqual(odd.issues[0], {
    channel: null,
    code: "native_provider_invalid",
  });
});

test("the reused DeepSeek model credential becomes an explicit reference, or nothing", () => {
  const reused = planSearchMigration(
    legacy({
      deepseekInstallation: {
        credentialsConfigured: true,
        enabled: true,
        id: INSTALLATION_ID,
      },
      enabled: true,
      provider: "deepseek",
    })
  );
  assert.deepEqual(reused.candidate.channels, [
    {
      credential: { action: "keep" },
      credentialRef: INSTALLATION_ID,
      credentialSource: "model-plugin",
      enabled: true,
      id: "deepseek",
      publicConfig: {},
    },
  ]);
  assert.equal(reused.candidate.settings.primaryChannelId, "deepseek");
  assert.deepEqual(reused.summary.channels, [
    { credential: "model-plugin", enabled: true, id: "deepseek" },
  ]);

  // A disabled installation cannot lend a key: nothing is chosen instead.
  const invalid = planSearchMigration(
    legacy({
      deepseekInstallation: {
        credentialsConfigured: true,
        enabled: false,
        id: INSTALLATION_ID,
      },
      enabled: true,
      provider: "deepseek",
    })
  );
  assert.deepEqual(invalid.candidate.channels, []);
  assert.equal(invalid.candidate.settings.enabled, false);
  assert.deepEqual(codesOf(invalid.issues), [
    "deepseek_reference_invalid",
    "native_credential_missing",
    "plugin_not_installed",
    "nothing_importable",
  ]);

  // A dedicated key, when there is one, is preferred over the reference.
  const dedicated = planSearchMigration(
    legacy({
      deepseekInstallation: {
        credentialsConfigured: true,
        enabled: true,
        id: INSTALLATION_ID,
      },
      enabled: true,
      env: { DEEPSEEK_API_KEY: DEEPSEEK_KEY },
      provider: "deepseek",
    })
  );
  assert.deepEqual(dedicated.candidate.channels[0]?.credential, {
    action: "replace",
    apiKey: DEEPSEEK_KEY,
  });
  assert.equal(dedicated.candidate.channels[0]?.credentialSource, "dedicated");
});

test("the plugin's credential follows the plugin's own resolution rules", () => {
  const plan = (
    pluginConfig: Record<string, unknown>,
    env: LegacySearchEnvironment["env"] = {}
  ) =>
    planSearchMigration(
      legacy({ env, pluginConfig, searchPackages: INSTALLED })
    );
  const brave = (planResult: ReturnType<typeof planSearchMigration>) =>
    planResult.candidate.channels.find((channel) => channel.id === PLUGIN);

  // A literal in the file.
  assert.deepEqual(
    brave(plan({ braveApiKey: "bsk-from-file", searchProvider: "brave" }))
      ?.credential,
    { action: "replace", apiKey: "bsk-from-file" }
  );
  // The environment variable wins over a bare value, as in the plugin.
  assert.deepEqual(
    brave(
      plan(
        { braveApiKey: "bsk-from-file", searchProvider: "brave" },
        {
          BRAVE_API_KEY: "bsk-from-env",
        }
      )
    )?.credential,
    { action: "replace", apiKey: "bsk-from-env" }
  );
  // A `$NAME` reference is followed into the environment.
  assert.deepEqual(
    brave(
      plan(
        {
          // Assembled piece by piece: the linter mistakes a literal `$ {` for a template.
          braveApiKey: ["$", "{MY_BRAVE_KEY}"].join(""),
          searchProvider: "brave",
        },
        {
          MY_BRAVE_KEY: "bsk-referenced",
        }
      )
    )?.credential,
    { action: "replace", apiKey: "bsk-referenced" }
  );
  // `$$` escapes a key that happens to start with a dollar sign.
  assert.deepEqual(
    brave(plan({ braveApiKey: "$$bsk-literal", searchProvider: "brave" }))
      ?.credential,
    { action: "replace", apiKey: "$bsk-literal" }
  );
  // A command cannot be migrated: the channel stores keys, not ways to get one.
  const command = plan({
    braveApiKey: "!op read vault",
    searchProvider: "brave",
  });
  assert.equal(brave(command)?.credential.action, "keep");
  assert.equal(brave(command)?.enabled, false);
  assert.ok(
    codesOf(command.issues).includes("plugin_credential_not_importable")
  );
  assert.equal(
    JSON.stringify(command.issues).includes("op read vault"),
    false,
    "the command itself is never reported"
  );
});

test("a plugin that is not pinned to one supported provider is incomplete", () => {
  for (const config of [
    {},
    { searchProvider: "auto" },
    { searchProvider: "all" },
    { searchProvider: ["brave", "tavily"] },
    { searchProvider: "brave,tavily" },
    { searchProvider: "duckduckgo" },
  ]) {
    const plan = planSearchMigration(
      legacy({
        env: validPlugin.env,
        pluginConfig: config,
        searchPackages: INSTALLED,
      })
    );
    assert.equal(
      plan.candidate.settings.enabled,
      false,
      JSON.stringify(config)
    );
    assert.deepEqual(plan.candidate.channels, [], JSON.stringify(config));
    const issue = plan.issues.find(
      (entry) => entry.code === "plugin_config_incomplete"
    );
    assert.ok(issue, JSON.stringify(config));
    assert.equal(plan.needsAttention, true);
  }
});

test("a plugin that was switched off, given a custom endpoint or an old version does not serve", () => {
  const disabled = planSearchMigration(
    legacy({
      ...validPlugin,
      pluginConfig: { searchProvider: "brave", webSearch: { enabled: false } },
    })
  );
  assert.equal(disabled.candidate.settings.enabled, false);
  assert.ok(codesOf(disabled.issues).includes("plugin_search_disabled"));

  const endpoint = planSearchMigration(
    legacy({
      ...validPlugin,
      pluginConfig: {
        braveBaseUrl: "https://search.internal",
        searchProvider: "brave",
      },
    })
  );
  assert.equal(endpoint.candidate.settings.enabled, false);
  assert.ok(codesOf(endpoint.issues).includes("plugin_custom_endpoint"));
});

test("package names: the built-in one becomes the channel identity, others are reported", () => {
  const plan = planSearchMigration(
    legacy({
      ...validPlugin,
      packages: ["pi-web-access", "custom-search"],
    })
  );
  assert.deepEqual(plan.candidate.channels[0]?.publicConfig, {
    package: "pi-web-access",
    provider: "brave",
  });
  assert.deepEqual(
    plan.issues.find((issue) => issue.code === "custom_package_not_managed"),
    {
      channel: PLUGIN,
      code: "custom_package_not_managed",
      detail: "custom-search",
    }
  );

  // Two packages of the built-in list installed at once is a conflict.
  const conflict = planSearchMigration(
    legacy({
      ...validPlugin,
      searchPackages: [
        { name: "pi-web-access", version: "0.47.0" },
        { name: "pi-web-access-plus", version: "0.47.0" },
      ],
    })
  );
  assert.ok(codesOf(conflict.issues).includes("plugin_source_conflict"));
});

test("forwarded variables without a place in the managed channel are listed, not carried", () => {
  const plan = planSearchMigration(
    legacy({ ...validPlugin, passEnv: ["BRAVE_API_KEY", "OPENAI_API_KEY"] })
  );
  assert.deepEqual(
    plan.issues.filter((issue) => issue.code === "pass_env_not_carried"),
    [
      {
        channel: PLUGIN,
        code: "pass_env_not_carried",
        detail: "OPENAI_API_KEY",
      },
    ]
  );
  assert.equal(plan.needsAttention, false);
});

test("the printed part of a plan never carries a key, while the candidate does", () => {
  const plan = planSearchMigration(
    legacy({
      ...validPlugin,
      enabled: true,
      env: {
        BRAVE_API_KEY: PLUGIN_KEY,
        DEEPSEEK_API_KEY: DEEPSEEK_KEY,
        TAVILY_API_KEY: TAVILY_KEY,
      },
    })
  );
  const printed = JSON.stringify({
    issues: plan.issues,
    summary: plan.summary,
  });
  for (const key of [PLUGIN_KEY, DEEPSEEK_KEY, TAVILY_KEY]) {
    assert.equal(printed.includes(key), false, key);
    assert.equal(JSON.stringify(plan.candidate).includes(key), true, key);
  }
  // The candidate is exactly what the settings API accepts as a first save.
  assert.equal(
    searchSettingsPatchSchema.safeParse({
      ...plan.candidate,
      expectedRevision: 0,
    }).success,
    true
  );
});
