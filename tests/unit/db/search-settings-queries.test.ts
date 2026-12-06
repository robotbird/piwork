import "../../support/db-env";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { sql } from "drizzle-orm";
import { getDb } from "../../../lib/db/client";
import {
  loadSearchCredentialRefOptions,
  loadSearchCredentialRefs,
  loadSearchPolicySnapshot,
  loadSearchSettingsStamp,
  recordSearchCalls,
  recordSearchChannelTest,
  type SearchChannelSave,
  SearchSettingsConflictError,
  saveSearchPolicy,
} from "../../../lib/db/search-settings-queries";

function channel(
  overrides: Partial<SearchChannelSave> = {}
): SearchChannelSave {
  return {
    credential: { action: "keep" },
    credentialRef: null,
    credentialSource: "dedicated",
    enabled: true,
    id: "tavily",
    publicConfig: {},
    ...overrides,
  };
}

const ENABLED_POLICY = {
  enabled: true,
  fallbackChannelId: null,
  fallbackEnabled: false,
  primaryChannelId: "tavily",
} as const;

test("search settings persist atomically with revision checks, credential operations and conditional diagnostics", {
  skip: !process.env.POSTGRES_URL,
}, async () => {
  process.env.AUTH_SECRET ??= "test-search-settings-secret-0123456789";
  const original = process.env.POSTGRES_URL;
  assert(original);
  const control = getDb();
  const schema = `search_settings_${crypto.randomUUID().replaceAll("-", "")}`;
  const userId = crypto.randomUUID();
  const pluginId = crypto.randomUUID();
  try {
    await control.execute(sql.raw(`CREATE SCHEMA "${schema}"`));
    await control.execute(
      sql.raw(`CREATE TABLE "${schema}"."User" (id uuid PRIMARY KEY)`)
    );
    // Stub of the real table with every column loadSearchCredentialRefs selects.
    await control.execute(
      sql.raw(
        `CREATE TABLE "${schema}"."ModelProviderPlugin" (
          "id" uuid PRIMARY KEY, "buildHash" text, "createdAt" timestamp, "createdBy" uuid,
          "credentialSummary" jsonb, "credentialsConfigured" boolean, "defaultModelId" text,
          "definition" jsonb, "description" text, "displayName" text, "enabled" boolean,
          "enabledModels" jsonb, "encryptedCredentials" text, "healthStatus" text,
          "packageId" text, "providerKey" text, "sha256" text, "updatedAt" timestamp, "version" text
        )`
      )
    );

    const url = new URL(original);
    url.searchParams.set("options", `-c search_path=${schema}`);
    process.env.POSTGRES_URL = url.toString();
    const db = getDb();
    const migration = await readFile(
      "lib/db/migrations/0030_search_settings.sql",
      "utf8"
    );
    for (const statement of migration
      .replaceAll('"public"."User"', `"${schema}"."User"`)
      .replaceAll(
        '"public"."ModelProviderPlugin"',
        `"${schema}"."ModelProviderPlugin"`
      )
      .split("--> statement-breakpoint")) {
      // biome-ignore lint/performance/noAwaitInLoops: migration statements must be sequential
      await db.execute(sql.raw(statement));
    }
    await db.execute(sql`INSERT INTO "User" (id) VALUES (${userId})`);
    await db.execute(
      sql`INSERT INTO "ModelProviderPlugin" (id) VALUES (${pluginId})`
    );

    // Fresh database: no policy and no channels.
    assert.deepEqual(await loadSearchPolicySnapshot(), {
      channels: [],
      settings: null,
    });

    const first = await saveSearchPolicy({
      channels: [
        channel({ credential: { action: "replace", apiKey: "tvly-first" } }),
      ],
      expectedRevision: 0,
      settings: ENABLED_POLICY,
      userId,
    });
    assert.deepEqual(first, { revision: 1 });
    let snapshot = await loadSearchPolicySnapshot();
    assert.equal(snapshot.settings?.revision, 1);
    assert.equal(snapshot.settings?.primaryChannelId, "tavily");
    assert.equal(snapshot.channels.length, 1);
    const [saved] = snapshot.channels;
    assert.equal(saved?.credentialVersion, 1);
    assert.equal(saved?.revision, 1);
    assert.ok(saved?.encryptedCredentials);
    const firstCipher = saved?.encryptedCredentials;
    const policyRows = await db.execute(
      sql`SELECT "updatedBy" FROM "SearchSettings"`
    );
    assert.equal(policyRows[0].updatedBy, userId);

    // The admin view reads who saved last and which installations of one
    // provider a channel may reference; other providers are never offered.
    const stamp = await loadSearchSettingsStamp();
    assert.equal(stamp?.updatedBy, userId);
    assert.ok(stamp?.updatedAt instanceof Date);
    await db.execute(
      sql`UPDATE "ModelProviderPlugin" SET "providerKey" = 'deepseek', "displayName" = 'DeepSeek' WHERE "id" = ${pluginId}`
    );
    const options = await loadSearchCredentialRefOptions("deepseek");
    assert.deepEqual(
      options.map((option) => ({
        displayName: option.displayName,
        id: option.id,
        providerKey: option.providerKey,
      })),
      [{ displayName: "DeepSeek", id: pluginId, providerKey: "deepseek" }]
    );
    assert.deepEqual(await loadSearchCredentialRefOptions("openai"), []);

    // A stale expected revision is a conflict, never a silent overwrite.
    await assert.rejects(
      saveSearchPolicy({
        channels: [],
        expectedRevision: 0,
        settings: ENABLED_POLICY,
        userId,
      }),
      SearchSettingsConflictError
    );

    // "keep" preserves the ciphertext and leaves the channel revision untouched.
    await saveSearchPolicy({
      channels: [channel()],
      expectedRevision: 1,
      settings: ENABLED_POLICY,
      userId,
    });
    snapshot = await loadSearchPolicySnapshot();
    assert.equal(snapshot.channels[0]?.revision, 1);
    assert.equal(snapshot.channels[0]?.credentialVersion, 1);
    assert.equal(snapshot.channels[0]?.encryptedCredentials, firstCipher);

    // A configuration change bumps the channel revision, not the credential version.
    await saveSearchPolicy({
      channels: [channel({ enabled: false })],
      expectedRevision: 2,
      settings: { ...ENABLED_POLICY, enabled: false },
      userId,
    });
    snapshot = await loadSearchPolicySnapshot();
    assert.equal(snapshot.channels[0]?.revision, 2);
    assert.equal(snapshot.channels[0]?.credentialVersion, 1);
    assert.equal(snapshot.channels[0]?.enabled, false);

    // Diagnostics only apply to the configuration version that was tested.
    assert.equal(
      await recordSearchChannelTest(
        "tavily",
        { channelCredentialVersion: 1, credentialVersion: 1, revision: 2 },
        { durationMs: 12, errorCode: null, status: "passed" }
      ),
      true
    );
    assert.equal(
      await recordSearchChannelTest(
        "tavily",
        { channelCredentialVersion: 1, credentialVersion: 1, revision: 1 },
        { durationMs: 1, errorCode: "stale", status: "failed" }
      ),
      false
    );
    snapshot = await loadSearchPolicySnapshot();
    assert.equal(snapshot.channels[0]?.testStatus, "passed");
    assert.equal(snapshot.channels[0]?.testErrorCode, null);
    assert.equal(snapshot.channels[0]?.testedRevision, 2);
    assert.equal(snapshot.channels[0]?.revision, 2);
    // The stored diagnostic names the credential version that was tested; the
    // row guard is the row's own version, so a plugin-derived version is kept.
    assert.equal(
      await recordSearchChannelTest(
        "tavily",
        { channelCredentialVersion: 1, credentialVersion: 7, revision: 2 },
        { durationMs: 5, errorCode: null, status: "failed" }
      ),
      true
    );
    snapshot = await loadSearchPolicySnapshot();
    assert.equal(snapshot.channels[0]?.testedCredentialVersion, 7);
    assert.equal(snapshot.channels[0]?.credentialVersion, 1);

    // "clear" removes the credential and advances its version.
    await saveSearchPolicy({
      channels: [channel({ credential: { action: "clear" }, enabled: false })],
      expectedRevision: 3,
      settings: { ...ENABLED_POLICY, enabled: false },
      userId,
    });
    snapshot = await loadSearchPolicySnapshot();
    assert.equal(snapshot.channels[0]?.encryptedCredentials, null);
    assert.equal(snapshot.channels[0]?.credentialVersion, 2);

    // A model-plugin reference is stored on the channel and resolvable afterwards.
    await saveSearchPolicy({
      channels: [
        channel({
          credentialRef: pluginId,
          credentialSource: "model-plugin",
          enabled: false,
          id: "deepseek",
        }),
      ],
      expectedRevision: 4,
      settings: { ...ENABLED_POLICY, enabled: false },
      userId,
    });
    const refs = await loadSearchCredentialRefs([pluginId]);
    assert.equal(refs.length, 1);
    assert.equal(refs[0]?.id, pluginId);
    assert.deepEqual(await loadSearchCredentialRefs([]), []);

    // Call records are metadata only; expired ones are purged opportunistically.
    const expired = new Date(Date.now() - 31 * 24 * 60 * 60_000).toISOString();
    await db.execute(
      sql`INSERT INTO "SearchCallRecord" ("attempt", "createdAt", "durationMs", "lane", "policyRevision", "resultCount", "runId", "status") VALUES (1, ${expired}::timestamp, 1, 'sandbox', 1, 0, ${crypto.randomUUID()}, 'passed')`
    );
    await recordSearchCalls([
      {
        attempt: 1,
        channelId: "tavily",
        durationMs: 5,
        errorCode: null,
        externalRequests: 1,
        lane: "lightweight",
        policyRevision: 5,
        resultCount: 3,
        runId: crypto.randomUUID(),
        status: "passed",
        toolCallId: "call-1",
      },
    ]);
    const remaining = await db.execute(
      sql`SELECT "lane", "resultCount" FROM "SearchCallRecord"`
    );
    assert.equal(remaining.length, 1);
    assert.equal(remaining[0].lane, "lightweight");
    await recordSearchCalls([]);

    // Dropped tables fail closed instead of returning defaults.
    await db.execute(sql`DROP TABLE "SearchCallRecord"`);
    await db.execute(sql`DROP TABLE "SearchChannel"`);
    await db.execute(sql`DROP TABLE "SearchSettings"`);
    await assert.rejects(loadSearchPolicySnapshot());
    await assert.rejects(
      recordSearchCalls([
        {
          attempt: 1,
          durationMs: 1,
          lane: "sandbox",
          policyRevision: 1,
          resultCount: 0,
          runId: crypto.randomUUID(),
          status: "failed",
        },
      ])
    );
  } finally {
    process.env.POSTGRES_URL = original;
    await control.execute(sql.raw(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`));
  }
});
