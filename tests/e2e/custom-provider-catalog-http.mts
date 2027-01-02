// biome-ignore-all lint/performance/noAwaitInLoops: scenarios build on each other and must run in order
import "../support/db-env";
import assert from "node:assert/strict";
import { once } from "node:events";
import { createServer } from "node:http";
import { encode } from "next-auth/jwt";
import postgres from "postgres";
import {
  buildCustomProviderDefinition,
  CUSTOM_MODEL_PACKAGE,
} from "../../lib/admin/custom-models";
import { encryptPluginCredentials } from "../../lib/model-plugins/credentials";

/**
 * Custom provider catalog over HTTP against a running server and database.
 * A local OpenAI-compatible mock serves as the upstream so model probes are
 * real requests without touching any paid provider. Only disposable rows.
 */
const base =
  process.env.MODEL_CONFIGURATION_TEST_URL ?? "http://localhost:3000";
const sql = postgres(process.env.POSTGRES_URL ?? "", { max: 1 });
assert.ok(process.env.AUTH_SECRET, "AUTH_SECRET is required");
assert.ok(process.env.POSTGRES_URL, "POSTGRES_URL is required");

const requests: string[] = [];
const upstream = createServer(async (req, res) => {
  let text = "";
  for await (const chunk of req) {
    text += chunk;
  }
  const { model } = JSON.parse(text) as { model: string };
  requests.push(model);
  if (model === "missing") {
    res.writeHead(404).end('{"error":{"message":"model not found"}}');
    return;
  }
  res.writeHead(200, { "Content-Type": "text/event-stream" });
  res.end(
    'data: {"id":"test","choices":[{"index":0,"delta":{"content":"OK"},"finish_reason":null}]}\n\ndata: {"id":"test","choices":[{"index":0,"delta":{},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n'
  );
});
upstream.listen(0, "127.0.0.1");
await once(upstream, "listening");
const address = upstream.address();
assert.ok(address && typeof address !== "string");
const endpoint = `http://127.0.0.1:${address.port}/v1`;

const admin = crypto.randomUUID();
const installationId = crypto.randomUUID();
const createdIds: string[] = [];
const providerKey = `custom-${installationId}`;
const texts = {
  apiDescription: { en: "Chat Completions" },
  endpointLabel: { en: "API endpoint" },
};
const entry = (modelId: string) => ({
  contextWindow: 128_000,
  label: "",
  maxTokens: 8192,
  modelId,
  reasoning: false,
  toolCall: true,
  vision: false,
});
const definition = buildCustomProviderDefinition(
  {
    api: "openai-completions",
    apiKey: "test-secret",
    displayName: "Mock gateway",
    endpoint,
    models: [entry("first")],
    name: "Mock gateway",
  },
  providerKey,
  texts
);
const token = await encode({
  salt: "authjs.session-token",
  secret: process.env.AUTH_SECRET,
  token: {
    email: `${admin}@test.local`,
    id: admin,
    sub: admin,
    type: "regular",
  },
});
const headers = { "Content-Type": "application/json" };
const cookie = { Cookie: `authjs.session-token=${token}` };
const patch = (body: Record<string, unknown>) =>
  fetch(`${base}/api/admin/model-plugins/${installationId}`, {
    body: JSON.stringify(body),
    headers: { ...headers, ...cookie },
    method: "PATCH",
  });
const record = async () => {
  const [row] = await sql`
    select "displayName", definition, "enabledModels", "defaultModelId"
    from "ModelProviderPlugin" where id = ${installationId}`;
  return row as {
    defaultModelId: string | null;
    definition: {
      contextWindowOverrides?: Record<string, number>;
      models: { modelId: string }[];
      name: { en: string };
    };
    displayName: string;
    enabledModels: string[];
  };
};

try {
  await sql`insert into "User" (id, email) values (${admin}, ${`${admin}@test.local`})`;
  await sql`insert into "Member" ("userId", role, status) values (${admin}, 'admin', 'enabled')`;
  await sql`insert into "ModelProviderPlugin" (id, "packageId", "providerKey", "displayName", version, definition, "encryptedCredentials", "buildHash", sha256, enabled, "credentialsConfigured", "defaultModelId", "enabledModels") values (${installationId}, ${CUSTOM_MODEL_PACKAGE}, ${providerKey}, 'Mock gateway', '1.0.0', ${sql.json(JSON.parse(JSON.stringify(definition)))}, ${encryptPluginCredentials({ api_key: "test-secret", endpoint_url: endpoint })}, 'custom', 'custom', true, true, 'first', ${sql.json(["first"])})`;

  // Adding a model probes only the addition.
  requests.length = 0;
  let response = await patch({ models: [entry("first"), entry("second")] });
  assert.equal(response.status, 200, await response.text());
  assert.deepEqual(
    [...requests].sort((a, b) => a.localeCompare(b)),
    ["second"]
  );
  let current = await record();
  assert.deepEqual(
    current.definition.models.map((model) => model.modelId),
    ["first", "second"]
  );
  assert.deepEqual(current.enabledModels, ["first"]);

  // A failing addition rejects the whole request and leaves the record untouched.
  response = await patch({
    defaultModelId: "second",
    enabledModels: ["first", "second"],
    models: [entry("first"), entry("second"), entry("missing")],
  });
  assert.equal(response.status, 400);
  const error = (await response.json()) as {
    error: string;
    params?: { models?: string };
  };
  assert.equal(error.error, "modelPlugins.customModelsFailed");
  assert.equal(error.params?.models, "missing");
  current = await record();
  assert.deepEqual(
    current.definition.models.map((model) => model.modelId),
    ["first", "second"]
  );
  assert.equal(current.defaultModelId, "first");

  // Removing a model clears its enabled flag, default and context override.
  response = await patch({
    contextWindows: { first: 64_000 },
    defaultModelId: "first",
    enabledModels: ["first", "second"],
  });
  assert.equal(response.status, 200, await response.text());
  response = await patch({
    defaultModelId: "second",
    displayName: "Renamed gateway",
    enabledModels: ["second"],
    models: [entry("second")],
  });
  assert.equal(response.status, 200, await response.text());
  current = await record();
  assert.deepEqual(
    current.definition.models.map((model) => model.modelId),
    ["second"]
  );
  assert.deepEqual(current.enabledModels, ["second"]);
  assert.deepEqual(current.definition.contextWindowOverrides, {});
  assert.equal(current.displayName, "Renamed gateway");
  assert.equal(current.definition.name.en, "Renamed gateway");

  // Removing the default without naming a new one clears it.
  await sql`update "ModelProviderPlugin" set "defaultModelId" = 'second' where id = ${installationId}`;
  response = await patch({ models: [entry("first")] });
  assert.equal(response.status, 200, await response.text());
  current = await record();
  assert.equal(current.defaultModelId, null);
  assert.deepEqual(current.enabledModels, []);

  // Legacy single-model creation still works and is named after its model.
  requests.length = 0;
  response = await fetch(`${base}/api/admin/model-plugins/custom`, {
    body: JSON.stringify({
      api: "openai-completions",
      apiKey: "test-secret",
      endpoint,
      modelId: "legacy-model",
    }),
    headers: { ...headers, ...cookie },
    method: "POST",
  });
  const created = (await response.json()) as { id?: string };
  if (created.id) {
    createdIds.push(created.id);
  }
  assert.equal(response.status, 201, JSON.stringify(created));
  const [legacy] = await sql`
    select "displayName", definition from "ModelProviderPlugin"
    where id = ${created.id}`;
  assert.equal(legacy.displayName, "legacy-model");
  assert.deepEqual(
    (legacy.definition as { models: { modelId: string }[] }).models.map(
      (model) => model.modelId
    ),
    ["legacy-model"]
  );
  assert.deepEqual(requests, ["legacy-model"]);

  // Multi-model creation verifies every model in parallel.
  requests.length = 0;
  response = await fetch(`${base}/api/admin/model-plugins/custom`, {
    body: JSON.stringify({
      api: "openai-completions",
      apiKey: "test-secret",
      endpoint,
      models: [entry("a"), entry("b"), entry("missing")],
      name: "Bulk",
    }),
    headers: { ...headers, ...cookie },
    method: "POST",
  });
  assert.equal(response.status, 400);
  assert.equal(
    ((await response.json()) as { params?: { models?: string } }).params
      ?.models,
    "missing"
  );
  assert.deepEqual(
    [...requests].sort((a, b) => a.localeCompare(b)),
    ["a", "b", "missing"]
  );
  console.log("custom provider catalog: ok");
} finally {
  await sql`
    delete from "ModelProviderPlugin"
    where id in ${sql([installationId, ...createdIds])}`.catch(() => undefined);
  await sql`delete from "Member" where "userId" = ${admin}`.catch(
    () => undefined
  );
  await sql`delete from "User" where id = ${admin}`.catch(() => undefined);
  upstream.closeAllConnections();
  await new Promise<void>((resolve) => upstream.close(() => resolve()));
  await sql.end();
}
