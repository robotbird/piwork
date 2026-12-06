import assert from "node:assert/strict";
import path from "node:path";
import test from "node:test";
import {
  type LoadExtensionsResult,
  SettingsManager,
} from "@earendil-works/pi-coding-agent";
import { MANAGED_AGENT_DIR } from "../../../lib/pi-packages/agent-dir";
import {
  disableKnownSearchPackageExtensions,
  excludeSearchPackageExtensions,
  governSearchPackageSettingsOf,
  knownSearchPackageDirs,
} from "../../../lib/pi-packages/search-package-governance";

const SEARCH_SOURCE = "npm:pi-web-access@0.47.0";

function extensionsResult(paths: string[]): LoadExtensionsResult {
  return {
    errors: [{ error: "boom", path: "/broken/extension.ts" }],
    extensions: paths.map((file) => ({ path: file, resolvedPath: file })),
  } as unknown as LoadExtensionsResult;
}

test("settings entries of known search packages keep their identity and lose their extensions", () => {
  const untouched = [
    "npm:other-package",
    "npm:pi-web-access-plus@1.0.0",
    {
      extensions: ["./extra.ts"],
      source: "npm:flexible-package",
    },
  ];
  const governed = disableKnownSearchPackageExtensions([
    SEARCH_SOURCE,
    ...untouched,
    { extensions: [], source: SEARCH_SOURCE },
    {
      extensions: ["./dist/index.js"],
      skills: ["./skills/search"],
      source: "/repo/tests/fixtures/pi-web-access",
    },
  ]);
  assert.equal(governed.changed, true);
  assert.deepEqual(governed.packages, [
    // Pi matches entries by source, so the object form stays installable and removable.
    { extensions: [], source: SEARCH_SOURCE },
    ...untouched,
    { extensions: [], source: SEARCH_SOURCE },
    {
      extensions: [],
      skills: ["./skills/search"],
      source: "/repo/tests/fixtures/pi-web-access",
    },
  ]);
  assert.equal(
    disableKnownSearchPackageExtensions(governed.packages).changed,
    false,
    "idempotent"
  );
  assert.deepEqual(untouched[2], {
    extensions: ["./extra.ts"],
    source: "npm:flexible-package",
  });
});

test("the settings layer goes through Pi's own SettingsManager and writes only when needed", async () => {
  const settings = SettingsManager.inMemory({
    packages: [
      SEARCH_SOURCE,
      { extensions: ["./x.ts"], source: "npm:another-package" },
    ],
  });
  assert.equal(await governSearchPackageSettingsOf(settings), true);
  assert.deepEqual(settings.getPackages(), [
    { extensions: [], source: SEARCH_SOURCE },
    { extensions: ["./x.ts"], source: "npm:another-package" },
  ]);
  assert.equal(
    await governSearchPackageSettingsOf(settings),
    false,
    "nothing to write the second time"
  );
  const clean = SettingsManager.inMemory({ packages: ["npm:other-package"] });
  assert.equal(await governSearchPackageSettingsOf(clean), false);
});

test("the loader layer drops extensions from known search package directories and nothing else", () => {
  const dirs = knownSearchPackageDirs();
  assert.deepEqual(dirs, [
    path.join(MANAGED_AGENT_DIR, "npm", "node_modules", "pi-web-access"),
  ]);
  assert.deepEqual(knownSearchPackageDirs("/tmp/agent"), [
    path.join("/tmp/agent", "npm", "node_modules", "pi-web-access"),
  ]);

  const search = path.join(dirs[0] ?? "", "dist", "index.js");
  const neighbour = path.join(
    MANAGED_AGENT_DIR,
    "npm",
    "node_modules",
    "pi-web-access-plus",
    "index.ts"
  );
  const other = path.join(
    MANAGED_AGENT_DIR,
    "npm",
    "node_modules",
    "some-package",
    "index.ts"
  );
  const project = path.join(MANAGED_AGENT_DIR, "extensions", "custom.ts");
  const base = extensionsResult([search, neighbour, other, project]);
  const filtered = excludeSearchPackageExtensions(base, dirs);
  assert.deepEqual(
    filtered.extensions.map((extension) => extension.path),
    [neighbour, other, project]
  );
  assert.deepEqual(filtered.errors, base.errors, "load errors are not touched");
  assert.equal(
    excludeSearchPackageExtensions(extensionsResult([other]), dirs).extensions
      .length,
    1
  );

  // The same directory reached through a relative or unnormalized path.
  const unnormalized = extensionsResult([
    `${dirs[0] ?? ""}/../pi-web-access/dist/index.js`,
  ]);
  assert.equal(
    excludeSearchPackageExtensions(unnormalized, dirs).extensions.length,
    0
  );
  const byResolvedPath = {
    errors: [],
    extensions: [{ path: "index.js", resolvedPath: search }],
  } as unknown as LoadExtensionsResult;
  assert.equal(
    excludeSearchPackageExtensions(byResolvedPath, dirs).extensions.length,
    0
  );
});
