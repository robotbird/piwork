import assert from "node:assert/strict";
import test from "node:test";

import {
  isKnownSearchPackageSource,
  isWebSearchPackage,
  KNOWN_WEB_SEARCH_PACKAGES,
  searchPackageName,
} from "../../../lib/pi-packages/runtime-flag.ts";

test("package identity comes from the source or the record name, never from a name prefix", () => {
  assert.equal(searchPackageName("npm:pi-web-access"), "pi-web-access");
  assert.equal(searchPackageName("npm:pi-web-access@0.47.0"), "pi-web-access");
  assert.equal(
    searchPackageName("git:github.com/nicobailon/pi-web-access"),
    "pi-web-access"
  );
  assert.equal(
    searchPackageName("/repo/tests/fixtures/pi-web-access"),
    "pi-web-access"
  );
  assert.equal(searchPackageName("npm:@scope/pkg@1.0.0"), "@scope/pkg");
  assert.equal(searchPackageName(""), null);

  assert.equal(isKnownSearchPackageSource("npm:pi-web-access@0.47.0"), true);
  // 前缀相似但不同的包名不得命中
  assert.equal(
    isKnownSearchPackageSource("npm:pi-web-access-plus@1.0.0"),
    false
  );
  assert.equal(isKnownSearchPackageSource("npm:pi-web-access-helper"), false);
  assert.equal(isKnownSearchPackageSource("npm:other-package"), false);

  assert.equal(
    isWebSearchPackage({ name: "pi-web-access", source: "npm:pi-web-access" }),
    true
  );
  assert.equal(
    isWebSearchPackage({
      name: "pi-web-access",
      source: "/repo/tests/fixtures/pkg",
    }),
    true,
    "a local-path installation is recognized by its record name"
  );
  assert.equal(
    isWebSearchPackage({
      name: "pi-web-access-plus",
      source: "npm:pi-web-access-plus",
    }),
    false
  );
  assert.equal(
    isWebSearchPackage({
      name: "other-package",
      source: "npm:other-package@1.0.0",
    }),
    false
  );
  assert.deepEqual(KNOWN_WEB_SEARCH_PACKAGES, ["pi-web-access"]);
});

test("PIWORK_WEB_SEARCH_PACKAGES is no longer read", () => {
  process.env.PIWORK_WEB_SEARCH_PACKAGES = "custom-search,another";
  try {
    assert.equal(
      isWebSearchPackage({
        name: "custom-search",
        source: "npm:custom-search@1.0.0",
      }),
      false,
      "a custom name has no managed adapter and is no longer a search package"
    );
    assert.equal(
      isWebSearchPackage({
        name: "pi-web-access",
        source: "npm:pi-web-access",
      }),
      true,
      "the built-in list does not depend on the environment"
    );
  } finally {
    delete process.env.PIWORK_WEB_SEARCH_PACKAGES;
  }
});
