import "server-only";

import { listPiPackages } from "@/lib/db/pi-package-queries";
import type { PiPackageRecord } from "@/lib/db/schema";

/**
 * Identity of the packages whose search entry the platform manages
 * (design doc §5.1, §6.4). A known search package never exposes its search
 * tools to business sessions directly, whether or not it is registered as a
 * managed channel. The list is built in; `PIWORK_WEB_SEARCH_PACKAGES` is no
 * longer read.
 */

/** npm names, without the `npm:` prefix and version. */
export const KNOWN_WEB_SEARCH_PACKAGES = ["pi-web-access"];

/** Package name of `npm:<name>[@<version>]`, a git ref or a local path. */
export function searchPackageName(source: string): string | null {
  const trimmed = source.trim();
  if (!trimmed) {
    return null;
  }
  if (trimmed.startsWith("npm:")) {
    // An npm name may be scoped; the version follows a second "@".
    const spec = trimmed.slice("npm:".length);
    const separator = spec.startsWith("@")
      ? spec.indexOf("@", 1)
      : spec.indexOf("@");
    const name = separator === -1 ? spec : spec.slice(0, separator);
    return name || null;
  }
  const reference = trimmed.replace(/^git:/, "").split(/[\\/]/).pop() ?? "";
  if (!reference) {
    return null;
  }
  if (reference.startsWith("@")) {
    const [scope, name] = reference.slice(1).split("@");
    return name === undefined ? reference : `@${scope}`;
  }
  return reference.split("@")[0] || null;
}

export function isKnownSearchPackageSource(source: string): boolean {
  const name = searchPackageName(source);
  return name !== null && KNOWN_WEB_SEARCH_PACKAGES.includes(name);
}

/** Whether an installation record is a known search package. */
export function isWebSearchPackage(
  record: Pick<PiPackageRecord, "name" | "source">
): boolean {
  return (
    KNOWN_WEB_SEARCH_PACKAGES.includes(record.name) ||
    isKnownSearchPackageSource(record.source)
  );
}

/**
 * Legacy "a search package with extensions is installed" signal. It says
 * nothing about credentials, access or authorization and is not a capability
 * of the platform; it only remains until every entry point reads the unified
 * capability view instead.
 */
export async function pluginSearchAvailable(): Promise<boolean> {
  try {
    const records = await listPiPackages();
    return records.some(
      (record) =>
        record.resourceSummary.extensions > 0 && isWebSearchPackage(record)
    );
  } catch {
    return false;
  }
}
