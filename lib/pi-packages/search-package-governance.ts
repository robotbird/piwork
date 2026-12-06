import "server-only";

import path from "node:path";
import type {
  LoadExtensionsResult,
  PackageSource,
  SettingsManager,
} from "@earendil-works/pi-coding-agent";
import { MANAGED_AGENT_DIR } from "./agent-dir";
import {
  isKnownSearchPackageSource,
  KNOWN_WEB_SEARCH_PACKAGES,
} from "./runtime-flag";

/**
 * Keeps known search packages out of business sessions (design doc §6.4).
 * Their search, fetch and source-check tools are reached through the
 * unified search gateway or not at all; installation alone is not an
 * authorization. Two independent layers, both keyed by package identity and
 * never by tool name:
 *
 * 1. the settings entry becomes `{ source, extensions: [] }`, which makes
 *    Pi load none of the package's extensions while other resources it may
 *    declare (skills, prompts, themes) stay available;
 * 2. the resource loader drops any extension that still comes out of a known
 *    search package's install directory.
 */

/**
 * Rewrites entries of known search packages so Pi loads none of their
 * extensions. Pi matches entries by `source`, so the object form keeps the
 * package installable, updatable and removable.
 */
export function disableKnownSearchPackageExtensions(
  packages: readonly PackageSource[]
): { changed: boolean; packages: PackageSource[] } {
  const next = packages.map((entry) => {
    const source = typeof entry === "string" ? entry : entry.source;
    if (!isKnownSearchPackageSource(source)) {
      return entry;
    }
    if (
      typeof entry !== "string" &&
      Array.isArray(entry.extensions) &&
      entry.extensions.length === 0
    ) {
      return entry;
    }
    return typeof entry === "string"
      ? { extensions: [], source }
      : { ...entry, extensions: [] };
  });
  return {
    changed: next.some((entry, index) => entry !== packages[index]),
    packages: next,
  };
}

type PackageSettings = Pick<
  SettingsManager,
  "flush" | "getPackages" | "setPackages"
>;

/** Applies the settings layer to one settings manager. Returns whether it wrote. */
export async function governSearchPackageSettingsOf(
  settings: PackageSettings
): Promise<boolean> {
  const governed = disableKnownSearchPackageExtensions(settings.getPackages());
  if (!governed.changed) {
    return false;
  }
  settings.setPackages(governed.packages);
  await settings.flush();
  return true;
}

/** Directories the built-in search packages occupy inside an agent dir. */
export function knownSearchPackageDirs(
  agentDir: string = MANAGED_AGENT_DIR
): string[] {
  return KNOWN_WEB_SEARCH_PACKAGES.map((name) =>
    path.join(agentDir, "npm", "node_modules", name)
  );
}

function isInside(candidate: string, dirs: readonly string[]): boolean {
  const resolved = path.resolve(candidate);
  return dirs.some((dir) => {
    const root = path.resolve(dir);
    return resolved === root || resolved.startsWith(root + path.sep);
  });
}

/**
 * The loader layer: removes every extension that was loaded from one of the
 * given directories. It runs before Pi attaches source metadata, so only the
 * path can be used.
 */
export function excludeSearchPackageExtensions(
  base: LoadExtensionsResult,
  dirs: readonly string[]
): LoadExtensionsResult {
  const extensions = base.extensions.filter(
    (extension) =>
      !isInside(extension.path, dirs) && !isInside(extension.resolvedPath, dirs)
  );
  return extensions.length === base.extensions.length
    ? base
    : { ...base, extensions };
}
