import assert from "node:assert/strict";
import test from "node:test";
import {
  decryptPluginCredentials,
  encryptPluginCredentials,
} from "../../../lib/model-plugins/credentials";
import {
  resolveSearchCredential,
  searchCredentialStatus,
} from "../../../lib/search/credentials";
import {
  pluginInstallation,
  searchChannel,
} from "../../support/search-fixtures";

process.env.AUTH_SECRET ??= "test-search-credential-secret-0123456789";

const SECRET = "sk-search-secret-value";

function sealed(value: Record<string, unknown> = { apiKey: SECRET }) {
  return encryptPluginCredentials(value);
}

function referenced(pluginId: string) {
  return searchChannel({
    credentialRef: pluginId,
    credentialSource: "model-plugin",
  });
}

test("a dedicated credential is decrypted on every call and versioned by the channel", () => {
  assert.equal(
    resolveSearchCredential(searchChannel({ encryptedCredentials: null })),
    null,
    "missing"
  );
  assert.equal(
    resolveSearchCredential(
      searchChannel({ encryptedCredentials: sealed({ apiKey: "   " }) })
    ),
    null,
    "blank keys are not credentials"
  );
  assert.equal(
    resolveSearchCredential(
      searchChannel({ encryptedCredentials: "v0.corrupt" })
    ),
    null,
    "undecryptable"
  );
  const channel = searchChannel({
    credentialVersion: 4,
    encryptedCredentials: sealed(),
  });
  assert.deepEqual(resolveSearchCredential(channel), {
    apiKey: SECRET,
    version: 4,
  });
  // Rotation is visible to the next call: nothing is cached.
  const rotated = { ...channel, credentialVersion: 5 };
  assert.deepEqual(resolveSearchCredential(rotated), {
    apiKey: SECRET,
    version: 5,
  });
});

test("a model credential is borrowed only from the named, enabled DeepSeek installation", () => {
  const plugin = pluginInstallation({
    encryptedCredentials: encryptPluginCredentials({ api_key: SECRET }),
  });
  const good = referenced(plugin.id);
  assert.equal(resolveSearchCredential(good, plugin)?.apiKey, SECRET);
  assert.equal(
    resolveSearchCredential(good),
    null,
    "the installation must be loaded; nothing is looked up by shape"
  );
  assert.equal(
    resolveSearchCredential(good, pluginInstallation()),
    null,
    "another installation is never substituted"
  );
  for (const unusable of [
    pluginInstallation({ ...plugin, enabled: false }),
    pluginInstallation({ ...plugin, credentialsConfigured: false }),
    pluginInstallation({ ...plugin, providerKey: "zhipuai" }),
    pluginInstallation({ ...plugin, encryptedCredentials: "v0.corrupt" }),
    pluginInstallation({
      ...plugin,
      encryptedCredentials: encryptPluginCredentials({}),
    }),
  ]) {
    assert.equal(resolveSearchCredential(good, unusable), null);
  }
  assert.equal(resolveSearchCredential(referenced("missing-id"), plugin), null);
  assert.equal(
    resolveSearchCredential(
      searchChannel({ credentialSource: "model-plugin" })
    ),
    null,
    "no reference selected"
  );
  assert.equal(
    resolveSearchCredential({ ...good, id: "tavily" }, plugin),
    null,
    "other adapters cannot borrow a model credential"
  );
  // A plugin reference without a stored dedicated key still resolves.
  assert.equal(good.encryptedCredentials, null);
});

test("the borrowed credential version follows the installation, so rotation invalidates diagnostics", () => {
  const plugin = pluginInstallation({
    encryptedCredentials: encryptPluginCredentials({ api_key: SECRET }),
  });
  const channel = referenced(plugin.id);
  const first = resolveSearchCredential(channel, plugin)?.version;
  assert.equal(typeof first, "number");
  assert.equal(
    resolveSearchCredential(channel, { ...plugin, displayName: "Renamed" })
      ?.version,
    first,
    "same credential state, same version"
  );
  const rotated = resolveSearchCredential(
    channel,
    pluginInstallation({
      ...plugin,
      encryptedCredentials: encryptPluginCredentials({
        api_key: `${SECRET}-2`,
      }),
      updatedAt: new Date("2026-12-03T00:00:00Z"),
    })
  );
  assert.equal(rotated?.apiKey, `${SECRET}-2`);
  assert.notEqual(rotated?.version, first);
  assert.ok(
    rotated?.version !== undefined &&
      rotated.version >= 0 &&
      rotated.version <= 0x7f_ff_ff_ff,
    "fits the integer column"
  );
});

test("the admin credential status never reports a key and distinguishes the failure kinds", () => {
  assert.equal(searchCredentialStatus(searchChannel()), "missing");
  assert.equal(
    searchCredentialStatus(searchChannel({ encryptedCredentials: sealed() })),
    "configured"
  );
  assert.equal(
    searchCredentialStatus(
      searchChannel({ encryptedCredentials: "v0.corrupt" })
    ),
    "undecryptable"
  );
  assert.equal(
    searchCredentialStatus(
      searchChannel({ encryptedCredentials: sealed({ other: "x" }) })
    ),
    "missing"
  );
  assert.equal(
    searchCredentialStatus(searchChannel({ credentialSource: "model-plugin" })),
    "missing"
  );
  const plugin = pluginInstallation({
    encryptedCredentials: encryptPluginCredentials({ api_key: SECRET }),
  });
  assert.equal(
    searchCredentialStatus(referenced(plugin.id), plugin),
    "configured"
  );
  assert.equal(
    searchCredentialStatus(referenced(plugin.id)),
    "reference_invalid"
  );
  assert.equal(
    searchCredentialStatus(
      referenced(plugin.id),
      pluginInstallation({ ...plugin, enabled: false })
    ),
    "reference_invalid"
  );
  assert.equal(
    searchCredentialStatus(referenced(plugin.id), pluginInstallation()),
    "reference_invalid"
  );
  assert.equal(
    decryptPluginCredentials(sealed()).apiKey,
    SECRET,
    "dedicated keys use the platform's own payload shape"
  );
});
