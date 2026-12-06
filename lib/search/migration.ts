import type { SearchSettingsPatch } from "@/lib/admin/search-settings-schema";
import { KNOWN_WEB_SEARCH_PACKAGES } from "@/lib/pi-packages/runtime-flag";
import type { SearchAdapterType } from "@/lib/search/adapter-types";
import {
  isCompatiblePiWebAccessVersion,
  PI_WEB_ACCESS_PROVIDER_SPECS,
} from "@/lib/web-access/providers";
import { PI_WEB_ACCESS_PROVIDERS, type PiWebAccessProvider } from "./policy";

/**
 * Migration of the configuration the platform used before the unified
 * gateway (design doc §8). This is a pure plan: what was read goes in, what
 * to save and what needs an administrator comes out. Nothing is imported at
 * application start, nothing is chosen when the old state cannot be decided,
 * and the plan keeps availability as it was, never more.
 */

const PLUGIN_CHANNEL: SearchAdapterType = "pi-web-access-mcp";

/** Environment variable of each direct channel's dedicated credential. */
const NATIVE_CREDENTIAL_ENV = {
  deepseek: "DEEPSEEK_API_KEY",
  tavily: "TAVILY_API_KEY",
} as const;

type NativeProvider = keyof typeof NATIVE_CREDENTIAL_ENV;

/** The order the old gateway tried providers in when none was selected. */
const LEGACY_PROVIDER_ORDER: readonly NativeProvider[] = ["tavily", "deepseek"];

/** Keys of `web-search.json` that hold a provider's credential. */
const CONFIG_CREDENTIAL_KEY = {
  brave: "braveApiKey",
  deepseek: "deepseekApiKey",
  exa: "exaApiKey",
  tavily: "tavilyApiKey",
} as const satisfies Record<PiWebAccessProvider, string>;

/** The plugin's `$NAME` and `${NAME}` reference to an environment variable. */
const ENV_REFERENCE =
  /^\$(?:([A-Za-z_][A-Za-z0-9_]*)|\{([A-Za-z_][A-Za-z0-9_]*)\})$/;

/**
 * A value that stands where a key belongs but is not one: the examples of
 * `.env.example` (`tvly-your-api-key`, `your-deepseek-api-key`,
 * `replace-with-server-api-key`), angle-bracket templates, masks and anything
 * with whitespace.
 */
function isPlaceholder(value: string): boolean {
  const trimmed = value.trim();
  return (
    trimmed.length === 0 ||
    /\s/.test(trimmed) ||
    /your[-_ ]/i.test(trimmed) ||
    /^(?:replace|change|placeholder|example|dummy)[-_ ]/i.test(trimmed) ||
    /^(?:x{3,}|\*{3,}|\.{3,})$/i.test(trimmed) ||
    /^<[^>]*>$/.test(trimmed)
  );
}

/** A key as it will be stored, or null when there is none worth importing. */
function importableKey(value: string | undefined): string | null {
  return value !== undefined && !isPlaceholder(value) ? value.trim() : null;
}

/** A name that is safe to print. A key does not have the shape of a name. */
function printableName(value: unknown): string | undefined {
  return typeof value === "string" && /^[a-z0-9@/._:[\]-]{1,80}$/i.test(value)
    ? value
    : undefined;
}

export type LegacySearchEnvironment = {
  /** `PIWORK_WEB_SEARCH_ENABLED` was `1`. */
  enabled: boolean;
  /** The process environment, read for credentials and referenced variables. */
  env: Record<string, string | undefined>;
  /** `web-search.json` of the installed plugin; null when there is none. */
  pluginConfig: Record<string, unknown> | null;
  /** `PIWORK_WEB_SEARCH_PACKAGES`, split and trimmed; absent when unset. */
  packages: string[] | undefined;
  /** `PIWORK_WEB_ACCESS_PASS_ENV`, the variables the old bridge forwarded; absent when unset. */
  passEnv: string[] | undefined;
  /** `PIWORK_SEARCH_PROVIDER`, verbatim; absent when unset. */
  provider: string | undefined;
  /** The DeepSeek model plugin installation the old path reused automatically. */
  deepseekInstallation: {
    credentialsConfigured: boolean;
    enabled: boolean;
    id: string;
  } | null;
  /** Installed search packages of the built-in list, in record order. */
  searchPackages: Array<{ name: string; version: string }>;
};

export type MigrationIssueCode =
  /** A package named by `PIWORK_WEB_SEARCH_PACKAGES` has no managed adapter. */
  | "custom_package_not_managed"
  /** The DeepSeek installation cannot lend its credential. */
  | "deepseek_reference_invalid"
  /** Both channels were imported; the fallback is left for the administrator. */
  | "fallback_left_to_admin"
  /** The switch was on, but the selected channel has no importable credential. */
  | "native_credential_missing"
  /** `PIWORK_SEARCH_PROVIDER` names no direct channel. */
  | "native_provider_invalid"
  /** Something was found, but no channel can serve; search stays off. */
  | "nothing_importable"
  /** The old configuration had nothing to migrate. */
  | "nothing_to_migrate"
  /** A forwarded variable has no place in the managed channel. */
  | "pass_env_not_carried"
  /** The plugin does not pin exactly one provider the adapter supports. */
  | "plugin_config_incomplete"
  /** The pinned provider has no credential to import. */
  | "plugin_credential_missing"
  /** The credential is produced by a command or a malformed source. */
  | "plugin_credential_not_importable"
  /** A custom API endpoint was configured; the adapter uses the official one. */
  | "plugin_custom_endpoint"
  /** The search package is not installed. */
  | "plugin_not_installed"
  /** `web-search.json` switched the plugin's search off. */
  | "plugin_search_disabled"
  /** More than one search package of the built-in list is installed. */
  | "plugin_source_conflict"
  /** The installed version is outside the range the adapter was verified for. */
  | "plugin_version_unsupported";

/** `detail` is a package name, a variable name, a provider or a version; never a key. */
export type MigrationIssue = {
  channel: SearchAdapterType | null;
  code: MigrationIssueCode;
  detail?: string;
};

/**
 * Issues that only inform; every other one needs an administrator. A plugin
 * that is not installed explains an absent channel, it is not a problem.
 */
const INFORMATIONAL: readonly MigrationIssueCode[] = [
  "fallback_left_to_admin",
  "pass_env_not_carried",
  "plugin_not_installed",
];

export type SearchMigrationPlan = {
  /** What `--apply` saves. It holds the imported keys, so it is never printed. */
  candidate: Omit<SearchSettingsPatch, "expectedRevision">;
  /** Issues in the order they were found. */
  issues: MigrationIssue[];
  /** At least one issue needs an administrator before search works as before. */
  needsAttention: boolean;
  /** The plan as it may be printed: credentials by presence only. */
  summary: {
    channels: Array<{
      credential: "dedicated" | "model-plugin" | "none";
      enabled: boolean;
      id: SearchAdapterType;
      provider?: string;
    }>;
    enabled: boolean;
    fallbackEnabled: boolean;
    primaryChannelId: SearchAdapterType | null;
  };
};

type ChannelPatch = SearchSettingsPatch["channels"][number];
type PinnedProvider =
  | { pinned: PiWebAccessProvider; problem: null }
  | {
      pinned: null;
      problem: "auto" | "multiple" | "unset" | "unsupported";
    };

/**
 * The provider the plugin was configured to use. Only one named provider of
 * the adapter's list is a pin; `auto`, `all`, a list or another provider
 * leaves the channel incomplete.
 */
function pinnedProvider(config: Record<string, unknown>): PinnedProvider {
  const value = config.searchProvider ?? config.provider;
  if (value === undefined || value === null) {
    return { pinned: null, problem: "unset" };
  }
  const names = Array.isArray(value)
    ? value.map((entry) => String(entry).trim().toLowerCase())
    : typeof value === "string"
      ? value
          .toLowerCase()
          .split(",")
          .map((entry) => entry.trim())
          .filter(Boolean)
      : [];
  if (names.length !== 1) {
    return { pinned: null, problem: names.length === 0 ? "unset" : "multiple" };
  }
  const [name] = names;
  if (name === "auto" || name === "all") {
    return { pinned: null, problem: "auto" };
  }
  return (PI_WEB_ACCESS_PROVIDERS as readonly string[]).includes(name)
    ? { pinned: name as PiWebAccessProvider, problem: null }
    : { pinned: null, problem: "unsupported" };
}

type PluginCredential =
  | { key: string; problem: null }
  | { key: null; problem: MigrationIssueCode | null };

/**
 * The plugin's credential of one provider, resolved the way the plugin does
 * it (0.47): an escaped `$$` value is a literal, `!` runs a command, `$NAME`
 * names an environment variable, and a bare value is the fallback behind the
 * provider's own environment variable. Commands and malformed sources stay
 * behind: the managed channel stores a key, never a way to obtain one.
 */
function pluginCredential(
  config: Record<string, unknown>,
  provider: PiWebAccessProvider,
  env: Record<string, string | undefined>
): PluginCredential {
  const { credentialEnv } = PI_WEB_ACCESS_PROVIDER_SPECS[provider];
  const fromEnv = importableKey(env[credentialEnv]);
  const configured = config[CONFIG_CREDENTIAL_KEY[provider]];
  const source = typeof configured === "string" ? configured.trim() : "";
  if (!source) {
    return { key: fromEnv, problem: null };
  }
  if (source.startsWith("$$") || source.startsWith("$!")) {
    return { key: importableKey(source.slice(1)) ?? fromEnv, problem: null };
  }
  if (source.startsWith("!")) {
    return { key: null, problem: "plugin_credential_not_importable" };
  }
  const reference = ENV_REFERENCE.exec(source);
  if (reference) {
    return {
      key: importableKey(env[reference[1] ?? reference[2] ?? ""]),
      problem: null,
    };
  }
  if (source.startsWith("$")) {
    return { key: null, problem: "plugin_credential_not_importable" };
  }
  return { key: fromEnv ?? importableKey(source), problem: null };
}

export function planSearchMigration(
  legacy: LegacySearchEnvironment
): SearchMigrationPlan {
  const issues: MigrationIssue[] = [];
  const add = (
    channel: SearchAdapterType | null,
    code: MigrationIssueCode,
    detail?: string
  ) => {
    issues.push({ channel, code, ...(detail ? { detail } : {}) });
  };
  const channels: ChannelPatch[] = [];

  // ---- The direct channels, as the old platform gateway used them.
  const dedicated: Record<NativeProvider, string | null> = {
    deepseek: importableKey(legacy.env[NATIVE_CREDENTIAL_ENV.deepseek]),
    tavily: importableKey(legacy.env[NATIVE_CREDENTIAL_ENV.tavily]),
  };
  // The old paths reused the DeepSeek model credential when no dedicated key
  // existed. That becomes an explicit reference, or nothing.
  const installation = legacy.deepseekInstallation;
  const reference =
    !dedicated.deepseek &&
    installation?.enabled &&
    installation.credentialsConfigured
      ? installation
      : null;
  if (!dedicated.deepseek && installation && !reference) {
    add("deepseek", "deepseek_reference_invalid");
  }
  const nativeUsable = (name: NativeProvider) =>
    name === "deepseek"
      ? dedicated.deepseek !== null || reference !== null
      : dedicated[name] !== null;

  const { provider: declaredProvider } = legacy;
  let provider: NativeProvider | null = null;
  if (declaredProvider !== undefined) {
    const normalized = declaredProvider.trim().toLowerCase();
    if (normalized === "tavily" || normalized === "deepseek") {
      provider = normalized;
    } else {
      add(null, "native_provider_invalid", printableName(declaredProvider));
    }
  }
  // No valid choice: the old order decides, and the result becomes explicit.
  provider ??= LEGACY_PROVIDER_ORDER.find(nativeUsable) ?? null;
  // A selected channel only imports when its credential imports with it.
  const nativeImportable =
    legacy.enabled && provider !== null && nativeUsable(provider);
  if (legacy.enabled && !nativeImportable) {
    add(provider, "native_credential_missing");
  }

  for (const id of ["deepseek", "tavily"] as const) {
    const key = dedicated[id];
    const viaReference =
      id === "deepseek" && key === null && reference !== null;
    if (key === null && !viaReference) {
      continue;
    }
    channels.push({
      credential:
        key === null ? { action: "keep" } : { action: "replace", apiKey: key },
      credentialRef: viaReference ? (reference?.id ?? null) : null,
      credentialSource: viaReference ? "model-plugin" : "dedicated",
      // Only the channel the old gateway selected was in use.
      enabled: nativeImportable && provider === id,
      id,
      publicConfig: {},
    });
  }

  // ---- The plugin channel: Pi Web Access as a managed channel.
  const declared = (legacy.packages ?? [])
    .map((name) => name.trim())
    .filter(Boolean);
  for (const name of declared) {
    if (!KNOWN_WEB_SEARCH_PACKAGES.includes(name)) {
      add(PLUGIN_CHANNEL, "custom_package_not_managed", printableName(name));
    }
  }
  const packageName =
    declared.find((name) => KNOWN_WEB_SEARCH_PACKAGES.includes(name)) ??
    KNOWN_WEB_SEARCH_PACKAGES[0] ??
    "pi-web-access";
  const installed = legacy.searchPackages;
  if (new Set(installed.map((entry) => entry.name)).size > 1) {
    add(PLUGIN_CHANNEL, "plugin_source_conflict");
  }
  // The installation record says what is there; it never counts as ready.
  const plugin =
    installed.find((entry) => entry.name === packageName) ?? installed[0];
  if (!plugin) {
    add(PLUGIN_CHANNEL, "plugin_not_installed", packageName);
  }
  const { version } = plugin ?? { version: "" };
  const compatible = plugin ? isCompatiblePiWebAccessVersion(version) : false;
  // Everything below only matters once the plugin is there.
  const config = legacy.pluginConfig ?? {};
  const { webSearch } = config;
  const searchEnabled =
    !plugin ||
    !(typeof webSearch === "object" && webSearch !== null) ||
    (webSearch as { enabled?: unknown }).enabled !== false;
  const { pinned, problem } = plugin
    ? pinnedProvider(config)
    : { pinned: null, problem: "unset" as const };
  // The adapter calls the provider's official endpoint; a custom one is not carried over.
  const customEndpoint = plugin
    ? Object.keys(config).some((key) => /^[a-z]+BaseUrl$/i.test(key))
    : false;
  const credential =
    plugin && pinned
      ? pluginCredential(config, pinned, legacy.env)
      : { key: null, problem: null };
  if (plugin && !compatible) {
    add(
      PLUGIN_CHANNEL,
      "plugin_version_unsupported",
      printableName(version) ?? "unknown"
    );
  }
  if (plugin && !searchEnabled) {
    add(PLUGIN_CHANNEL, "plugin_search_disabled");
  }
  if (plugin && !pinned) {
    add(
      PLUGIN_CHANNEL,
      "plugin_config_incomplete",
      problem === "unset" ? undefined : problem
    );
  }
  if (customEndpoint) {
    add(PLUGIN_CHANNEL, "plugin_custom_endpoint");
  }
  if (plugin && pinned && credential.problem) {
    add(PLUGIN_CHANNEL, credential.problem);
  }
  if (plugin && pinned && !credential.problem && credential.key === null) {
    add(PLUGIN_CHANNEL, "plugin_credential_missing", pinned);
  }
  const pluginValid =
    searchEnabled &&
    pinned !== null &&
    plugin !== undefined &&
    compatible &&
    !customEndpoint &&
    credential.key !== null;
  if (pinned) {
    channels.push({
      credential:
        credential.key === null
          ? { action: "keep" }
          : { action: "replace", apiKey: credential.key },
      credentialRef: null,
      credentialSource: "dedicated",
      enabled: pluginValid,
      id: PLUGIN_CHANNEL,
      publicConfig: { package: packageName, provider: pinned },
    });
  }
  // The old bridge forwarded the listed variables as they were. Only the
  // pinned provider's own variable has a place now; the others stay behind.
  for (const name of legacy.passEnv ?? []) {
    if (
      pinned === null ||
      name.trim() !== PI_WEB_ACCESS_PROVIDER_SPECS[pinned].credentialEnv
    ) {
      add(PLUGIN_CHANNEL, "pass_env_not_carried", printableName(name));
    }
  }

  // ---- The combination (design doc §8.2): each channel judged on its own.
  const off = {
    enabled: false,
    fallbackChannelId: null,
    fallbackEnabled: false,
    primaryChannelId: null,
  } as const;
  let settings: SearchMigrationPlan["candidate"]["settings"];
  if (nativeImportable && pluginValid) {
    // The plugin came first in a sandbox before the migration; that order stays.
    settings = { ...off, enabled: true, primaryChannelId: PLUGIN_CHANNEL };
    add(null, "fallback_left_to_admin");
  } else if (nativeImportable && provider) {
    settings = { ...off, enabled: true, primaryChannelId: provider };
  } else if (pluginValid) {
    settings = { ...off, enabled: true, primaryChannelId: PLUGIN_CHANNEL };
  } else {
    settings = { ...off };
    // Something was configured but none of it could be imported, or the old
    // configuration simply had no search at all.
    const declaredSomething =
      legacy.enabled ||
      declaredProvider !== undefined ||
      declared.length > 0 ||
      installed.length > 0 ||
      legacy.pluginConfig !== null ||
      dedicated.deepseek !== null ||
      dedicated.tavily !== null;
    add(null, declaredSomething ? "nothing_importable" : "nothing_to_migrate");
  }

  const ids = (["deepseek", "tavily", PLUGIN_CHANNEL] as const).filter((id) =>
    channels.some((channel) => channel.id === id)
  );
  return {
    candidate: { channels, settings },
    issues,
    needsAttention: issues.some((issue) => !INFORMATIONAL.includes(issue.code)),
    summary: {
      channels: ids.map((id) => {
        const channel = channels.find((entry) => entry.id === id);
        return {
          credential:
            channel?.credential.action === "replace"
              ? "dedicated"
              : channel?.credentialSource === "model-plugin"
                ? "model-plugin"
                : "none",
          enabled: channel?.enabled ?? false,
          id,
          ...(id === PLUGIN_CHANNEL && pinned ? { provider: pinned } : {}),
        };
      }),
      enabled: settings.enabled,
      fallbackEnabled: settings.fallbackEnabled,
      primaryChannelId: settings.primaryChannelId,
    },
  };
}
