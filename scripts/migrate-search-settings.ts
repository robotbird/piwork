/**
 * Imports the web search configuration the platform used before the unified
 * gateway (design doc §8): environment variables, the plugin's
 * `web-search.json` and the package and model plugin installation records.
 *
 * Prints a plan by default and writes nothing. `--apply` saves it through the
 * same validation as the admin page, never over an existing configuration.
 * Keys are read and stored; they are never printed.
 *
 * Usage:
 *   pnpm search:migrate            report only
 *   pnpm search:migrate --apply    save the plan
 *
 * The react-server condition is needed to load modules marked "server-only".
 */
import "./load-dotenv";
import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import {
  isSearchSettingsConflict,
  SearchSettingsValidationError,
  saveSearchSettings,
} from "@/lib/admin/search-settings";
import { getPluginInstallationByProviderKey } from "@/lib/db/model-plugin-queries";
import { listMembers } from "@/lib/db/organization-queries";
import { listPiPackages } from "@/lib/db/pi-package-queries";
import { loadSearchPolicySnapshot } from "@/lib/db/search-settings-queries";
import { isWebSearchPackage } from "@/lib/pi-packages/runtime-flag";
import {
  type LegacySearchEnvironment,
  type MigrationIssue,
  planSearchMigration,
  type SearchMigrationPlan,
} from "@/lib/search/migration";

const LEGACY_PLUGIN_CONFIG = resolve(
  ".piwork",
  "web-access",
  "web-search.json"
);

function splitList(value: string | undefined): string[] | undefined {
  return value === undefined
    ? undefined
    : value
        .split(",")
        .map((entry) => entry.trim())
        .filter(Boolean);
}

/** The plugin's own configuration file, when the deployment had one. */
function readPluginConfig(): Record<string, unknown> | null {
  if (!existsSync(LEGACY_PLUGIN_CONFIG)) {
    return null;
  }
  try {
    const parsed: unknown = JSON.parse(
      readFileSync(LEGACY_PLUGIN_CONFIG, "utf8")
    );
    return typeof parsed === "object" && parsed !== null
      ? (parsed as Record<string, unknown>)
      : {};
  } catch {
    console.warn(
      `[warn] ${LEGACY_PLUGIN_CONFIG} is not valid JSON and was ignored.`
    );
    return null;
  }
}

async function readLegacy(): Promise<LegacySearchEnvironment> {
  const installation = await getPluginInstallationByProviderKey("deepseek");
  const packages = await listPiPackages();
  return {
    deepseekInstallation: installation
      ? {
          credentialsConfigured: installation.credentialsConfigured,
          enabled: installation.enabled,
          id: installation.id,
        }
      : null,
    enabled: process.env.PIWORK_WEB_SEARCH_ENABLED === "1",
    env: process.env,
    packages: splitList(process.env.PIWORK_WEB_SEARCH_PACKAGES),
    passEnv: splitList(process.env.PIWORK_WEB_ACCESS_PASS_ENV),
    pluginConfig: readPluginConfig(),
    provider: process.env.PIWORK_SEARCH_PROVIDER,
    searchPackages: packages
      .filter((record) => isWebSearchPackage(record))
      .map((record) => ({ name: record.name, version: record.version })),
  };
}

const ISSUE_TEXT: Record<MigrationIssue["code"], string> = {
  custom_package_not_managed:
    "a package was named as a search package but has no managed adapter; it is no longer recognized as one",
  deepseek_reference_invalid:
    "the DeepSeek model plugin installation cannot lend its credential (switched off or without a key)",
  fallback_left_to_admin:
    "both channels were imported; switch the fallback on in the admin page if you want one",
  native_credential_missing:
    "the switch was on, but the selected channel has no key worth importing (missing or a placeholder)",
  native_provider_invalid:
    "the configured provider is not a direct channel; the previous default order decided instead",
  nothing_importable:
    "no channel can serve after the migration: nothing was both switched on before and importable, and the plugin channel did not pass its checks; search stays off",
  nothing_to_migrate: "the previous configuration had no web search at all",
  pass_env_not_carried:
    "a variable forwarded to the plugin before has no place in the managed channel",
  plugin_config_incomplete:
    "the plugin does not pin exactly one provider that the managed channel supports",
  plugin_credential_missing: "the pinned provider has no key to import",
  plugin_credential_not_importable:
    "the credential comes from a command or an unreadable source; enter the key in the admin page",
  plugin_custom_endpoint:
    "a custom API endpoint was configured; the managed channel only calls the official one",
  plugin_not_installed: "the Pi Web Access package is not installed",
  plugin_search_disabled: "the plugin configuration switched its search off",
  plugin_source_conflict:
    "more than one search package of the built-in list is installed",
  plugin_version_unsupported:
    "the installed package version is outside the range the managed channel was verified for",
};

/** `needsAttention` separates what an administrator must decide from what is only noted. */
const INFORMATIONAL = new Set<MigrationIssue["code"]>([
  "fallback_left_to_admin",
  "pass_env_not_carried",
  "plugin_not_installed",
]);

function printPlan(plan: SearchMigrationPlan): void {
  const { summary } = plan;
  console.info("Web search migration plan (design doc §8.2)");
  console.info(
    `Result: search ${summary.enabled ? "ON" : "OFF"}, primary channel ${summary.primaryChannelId ?? "none"}, fallback ${summary.fallbackEnabled ? "on" : "off"}`
  );
  if (summary.channels.length === 0) {
    console.info("Channels: none");
  } else {
    console.info("Channels:");
    for (const channel of summary.channels) {
      const parts = [
        `credential ${channel.credential}`,
        channel.enabled ? "enabled" : "switched off",
        ...(channel.provider ? [`provider ${channel.provider}`] : []),
      ];
      console.info(`  - ${channel.id}: ${parts.join(", ")}`);
    }
  }
  if (plan.issues.length === 0) {
    console.info("Issues: none");
  } else {
    console.info("Issues:");
    for (const issue of plan.issues) {
      const where = issue.channel ? `${issue.channel}: ` : "";
      const detail = issue.detail ? ` [${issue.detail}]` : "";
      const level = INFORMATIONAL.has(issue.code) ? "note" : "needs attention";
      console.info(`  - (${level}) ${where}${ISSUE_TEXT[issue.code]}${detail}`);
    }
  }
  if (plan.needsAttention) {
    console.info(
      "At least one issue needs an administrator before search works as it did before."
    );
  }
}

async function apply(plan: SearchMigrationPlan): Promise<number> {
  if (plan.summary.channels.length === 0) {
    console.info("There is nothing to save; the configuration stays as it is.");
    return 1;
  }
  const existing = await loadSearchPolicySnapshot();
  if (existing.settings !== null || existing.channels.length > 0) {
    console.info(
      `Search settings already exist (revision ${existing.settings?.revision ?? 0}). Nothing was overwritten.`
    );
    return 1;
  }
  // The save is recorded under an administrator, as it would be from the page.
  const admin = (await listMembers()).find(
    (member) => member.role === "admin" && member.status === "enabled"
  );
  if (!admin) {
    console.error(
      "No enabled administrator was found to record as the author."
    );
    return 1;
  }
  try {
    const view = await saveSearchSettings(
      { ...plan.candidate, expectedRevision: 0 },
      admin.userId
    );
    console.info(
      `Saved as revision ${view.revision}, recorded for ${admin.name ?? admin.email}.`
    );
    console.info(
      "Review it under Admin > General settings > Web search, and run a connection test for each channel."
    );
    return 0;
  } catch (error) {
    if (isSearchSettingsConflict(error)) {
      console.error(
        "Search settings were saved by someone else in the meantime. Nothing was overwritten."
      );
      return 1;
    }
    if (error instanceof SearchSettingsValidationError) {
      // The validation refused the plan: nothing was written.
      console.error(
        "The plan was refused by the policy rules. Nothing was saved:"
      );
      for (const issue of error.issues) {
        const where = "channelId" in issue ? issue.channelId : "policy";
        console.error(`  - ${where}: ${issue.code}`);
      }
      return 1;
    }
    console.error(
      "Saving failed; nothing was written. Check the database connection and the encryption key."
    );
    return 1;
  }
}

async function main(): Promise<number> {
  const applyRequested = process.argv.includes("--apply");
  const plan = planSearchMigration(await readLegacy());
  printPlan(plan);
  if (!applyRequested) {
    console.info(
      "Nothing was written. Run again with --apply to save this plan."
    );
    return 0;
  }
  return apply(plan);
}

main()
  .then((code) => {
    process.exitCode = code;
  })
  .catch(() => {
    // The cause can hold a connection string; it is not printed.
    console.error(
      "The migration could not read the previous configuration. Check the database connection."
    );
    process.exitCode = 1;
  });
