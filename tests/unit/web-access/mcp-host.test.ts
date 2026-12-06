// biome-ignore-all lint/suspicious/useAwait: Test doubles implement the MCP client contract without awaiting.
// biome-ignore-all lint/performance/noAwaitInLoops: Version cases each resolve the entry on their own.
import "../../support/runtime-env";
import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import type { StdioTransport } from "@earendil-works/pi-mcp";
import type { PiPackageRecord } from "@/lib/db/schema";
import {
  type ClientBundle,
  getWebAccessService,
  MANAGED_SEARCH_MCP_DIR,
  type ManagedSearchProfile,
  WebAccessService,
  type WebAccessServiceDeps,
  WebAccessUnavailableError,
} from "@/lib/web-access/mcp-host";

/**
 * Host-side Pi Web Access MCP service (the dependency of the managed search
 * adapter): entry resolution and version gate, the exact environment and
 * arguments the plugin child receives, client reuse and rebuild on
 * credential rotation, error propagation; and a real handshake with the
 * official mcp-cli.js when the plugin is installed locally.
 */

const PROFILE: ManagedSearchProfile = {
  apiKey: "sk-managed-key",
  packageName: "pi-web-access",
  provider: "tavily",
};
const RESULT_TEXT = "**Provider:** tavily\n\nNo results found.";

type FakeClient = { calls: { args: unknown; name: string }[]; closed: number };

function fakeWorld(
  options: { error?: Error; hang?: Promise<void>; text?: string } = {}
) {
  const clients: FakeClient[] = [];
  const environments: Record<string, string>[] = [];
  const connect: NonNullable<WebAccessServiceDeps["connect"]> = async (
    cliPath,
    env
  ) => {
    assert.equal(cliPath, "/fake/cli.js");
    environments.push(env);
    const state: FakeClient = { calls: [], closed: 0 };
    clients.push(state);
    return {
      client: {
        callTool: async (name: string, args: Record<string, unknown>) => {
          state.calls.push({ args, name });
          if (options.hang && clients.indexOf(state) === 0) {
            await options.hang;
          }
          if (options.error) {
            throw options.error;
          }
          return {
            content: [{ text: options.text ?? RESULT_TEXT, type: "text" }],
            isError: false,
          };
        },
        close: async () => {
          state.closed += 1;
        },
        listTools: async () => [{ name: "web_search" }],
      },
      transport: {} as StdioTransport,
    } as unknown as ClientBundle;
  };
  return { clients, connect, environments };
}

function serviceWith(
  world: ReturnType<typeof fakeWorld>,
  deps: WebAccessServiceDeps = {}
) {
  return new WebAccessService({
    connect: world.connect,
    resolveCliPath: async () => "/fake/cli.js",
    ...deps,
  });
}

test("available: an unresolved entry means not ready; a resolved one means ready", async () => {
  assert.equal(
    await new WebAccessService({ resolveCliPath: async () => null }).available({
      name: "pi-web-access",
    }),
    false
  );
  assert.equal(
    await new WebAccessService({
      resolveCliPath: async () => "/fake/cli.js",
    }).available(),
    true
  );
});

test("the entry is taken only from a known search package at a verified version", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "piwork-search-pkg-"));
  try {
    const pkg = path.join(root, "node_modules", "pi-web-access");
    await mkdir(path.join(pkg, "dist"), { recursive: true });
    await writeFile(
      path.join(pkg, "package.json"),
      JSON.stringify({
        bin: { "pi-web-access-mcp": "dist/mcp-cli.js" },
        name: "pi-web-access",
      })
    );
    await writeFile(path.join(pkg, "dist", "mcp-cli.js"), "// mcp entry\n");
    const record = (overrides: Partial<PiPackageRecord>): PiPackageRecord =>
      ({
        installedPath: pkg,
        name: "pi-web-access",
        source: "npm:pi-web-access@0.47.1",
        version: "0.47.1",
        ...overrides,
      }) as PiPackageRecord;
    const resolve = async (
      records: PiPackageRecord[],
      identity: { name?: string; source?: string } = {}
    ) =>
      new WebAccessService({ listPackages: async () => records }).cliPath(
        identity
      );
    const entry = path.join(pkg, "dist", "mcp-cli.js");
    assert.equal(await resolve([record({})]), entry);
    assert.equal(await resolve([record({})], { name: "pi-web-access" }), entry);
    assert.equal(
      await resolve([record({})], { source: "npm:pi-web-access@0.47.1" }),
      entry
    );
    assert.equal(await resolve([record({})], { name: "other-package" }), null);
    for (const version of ["0.46.2", "0.48.0", "1.0.0", ""]) {
      assert.equal(
        await resolve([record({ version })]),
        null,
        `${version || "unknown"} was not verified for this adapter`
      );
    }
    assert.equal(
      await resolve([
        record({ name: "other-package", source: "npm:other-package" }),
      ]),
      null,
      "only a known search package can back the channel"
    );
    assert.equal(await resolve([]), null);
    assert.equal(
      await new WebAccessService({
        listPackages: async () => {
          throw new Error("database down");
        },
      }).available(),
      false,
      "a failed lookup is not ready, never an error"
    );
  } finally {
    await rm(root, { force: true, recursive: true });
  }
});

test("the child gets one query, one provider and nothing that fetches or expands", async () => {
  const world = fakeWorld();
  const service = serviceWith(world);
  assert.equal(
    await service.search(PROFILE, {
      numResults: 5,
      query: "ai news",
      recencyFilter: "day",
    }),
    RESULT_TEXT
  );
  await service.search(PROFILE, { query: "x" });
  assert.deepEqual(
    world.clients.flatMap((client) => client.calls),
    [
      {
        args: {
          numResults: 5,
          provider: "tavily",
          query: "ai news",
          recencyFilter: "day",
        },
        name: "web_search",
      },
      { args: { provider: "tavily", query: "x" }, name: "web_search" },
    ],
    "no includeContent, proxy, queries, domainFilter or category is ever passed"
  );
  assert.equal(world.clients.length, 1, "the same profile reuses its client");
});

test("the child environment is the language, the path, the config dir and one credential", async () => {
  // Host variables that must not reach the child, restored afterwards.
  const leaked: Record<string, string> = {
    DEEPSEEK_API_KEY: "must-not-leak-either",
    PIWORK_WEB_ACCESS_PASS_ENV:
      "TAVILY_API_KEY_1,TAVILY_BASE_URL,DEEPSEEK_API_KEY",
    TAVILY_API_KEY_1: "pool-key-must-not-leak",
    TAVILY_BASE_URL: "http://must-not-leak.invalid",
  };
  const originals = new Map(
    Object.keys(leaked).map((name) => [name, process.env[name]])
  );
  Object.assign(process.env, leaked);
  try {
    const world = fakeWorld();
    const service = serviceWith(world, { configDir: "/managed/config" });
    await service.search(PROFILE, { query: "x" });
    await service.search({ ...PROFILE, provider: "deepseek" }, { query: "x" });
    await service.search({ ...PROFILE, provider: "brave" }, { query: "x" });
    await service.search({ ...PROFILE, provider: "exa" }, { query: "x" });
    assert.deepEqual([...Object.keys(world.environments[0] ?? {})].sort(), [
      "LANG",
      "PATH",
      "PI_CODING_AGENT_DIR",
      "TAVILY_API_KEY",
    ]);
    for (const [index, variable] of [
      "TAVILY_API_KEY",
      "DEEPSEEK_API_KEY",
      "BRAVE_API_KEY",
      "EXA_API_KEY",
    ].entries()) {
      const env = world.environments[index] ?? {};
      assert.equal(env[variable], PROFILE.apiKey, variable);
      assert.equal(env.PI_CODING_AGENT_DIR, "/managed/config");
    }
    assert.ok(
      !JSON.stringify(world.environments).includes("must-not-leak"),
      "no key pool, base URL or pass-through variable reaches the child"
    );
    // A provider outside the verified list has no credential variable at all.
    const before = world.clients.length;
    await assert.rejects(
      service.search({ ...PROFILE, provider: "kimi" }, { query: "x" }),
      WebAccessUnavailableError
    );
    assert.equal(world.clients.length, before, "nothing is started for it");
  } finally {
    for (const [name, value] of originals) {
      if (value === undefined) {
        delete process.env[name];
      } else {
        process.env[name] = value;
      }
    }
  }
});

test("a rotated credential or a changed provider rebuilds the client; the old one closes once idle", async () => {
  const world = fakeWorld();
  const service = serviceWith(world);
  await service.search(PROFILE, { query: "a" });
  await service.search(PROFILE, { query: "b" });
  assert.equal(world.clients.length, 1);

  const rotated = { ...PROFILE, apiKey: "sk-rotated" };
  await service.search(rotated, { query: "c" });
  assert.equal(
    world.clients.length,
    2,
    "the plugin reads its configuration once, so the client is rebuilt"
  );
  assert.equal(
    world.clients[0]?.closed,
    1,
    "the idle client of the old credential is closed"
  );

  await service.search({ ...rotated, provider: "brave" }, { query: "d" });
  assert.equal(world.clients.length, 3);
  assert.equal(world.clients[1]?.closed, 1);
  // Nothing is cached: going back to an earlier credential starts a new client too.
  await service.search(PROFILE, { query: "e" });
  assert.equal(world.clients.length, 4);
  assert.equal(world.clients[2]?.closed, 1);
  assert.equal(world.clients[3]?.closed, 0);
  await service.close();
  assert.equal(world.clients[3]?.closed, 1);
});

test("a replaced client finishes the call it is serving before it is closed", {
  timeout: 10_000,
}, async () => {
  let finish!: () => void;
  const gate = new Promise<void>((resolve) => {
    finish = resolve;
  });
  const world = fakeWorld({ hang: gate });
  const service = serviceWith(world);
  const running = service.search(PROFILE, { query: "slow" });
  await new Promise((resolve) => setImmediate(resolve));
  await service.search({ ...PROFILE, apiKey: "sk-rotated" }, { query: "fast" });
  assert.equal(world.clients.length, 2);
  assert.equal(world.clients[0]?.closed, 0, "still serving the call in flight");
  finish();
  assert.equal(await running, RESULT_TEXT);
  assert.equal(world.clients[0]?.closed, 1);
});

test("transport failures propagate unchanged and a closed service refuses further calls", async () => {
  const timeout = new Error("timed out");
  timeout.name = "McpTimeoutError";
  const failing = serviceWith(fakeWorld({ error: timeout }));
  await assert.rejects(failing.search(PROFILE, { query: "x" }), timeout);

  const broken = new WebAccessService({
    connect: async () => {
      throw new Error("spawn failed");
    },
    resolveCliPath: async () => "/fake/cli.js",
  });
  await assert.rejects(broken.search(PROFILE, { query: "x" }), /spawn failed/);

  const missing = new WebAccessService({ resolveCliPath: async () => null });
  await assert.rejects(
    missing.search(PROFILE, { query: "x" }),
    WebAccessUnavailableError
  );

  const world = fakeWorld({ text: "x".repeat(100_000) });
  const service = serviceWith(world);
  const text = await service.search(PROFILE, { query: "x" });
  assert.ok(text.length < 70_000 && text.endsWith("[truncated]"));
  await service.close();
  await assert.rejects(service.search(PROFILE, { query: "x" }), /disposed/);
});

test("real child: official mcp-cli.js exposes web_search only and the config holds no secret", {
  timeout: 60_000,
}, async () => {
  const cli = path.join(
    process.cwd(),
    ".piwork/pi-agent/npm/node_modules/pi-web-access/dist/mcp-cli.js"
  );
  const installed = await readFile(cli, "utf8").then(
    () => true,
    () => false
  );
  if (!installed) {
    return;
  }
  const configDir = await mkdtemp(path.join(tmpdir(), "piwork-search-mcp-"));
  const service = new WebAccessService({
    configDir,
    resolveCliPath: async () => cli,
  });
  try {
    assert.deepEqual(await service.listTools(PROFILE), ["web_search"]);
    const config = await readFile(
      path.join(configDir, "web-search.json"),
      "utf8"
    );
    assert.deepEqual(JSON.parse(config), {
      tools: {
        fetchContent: { enabled: false },
        getSearchContent: { enabled: false },
        sourceCheck: { enabled: false },
      },
    });
    assert.ok(!config.includes(PROFILE.apiKey));
  } finally {
    await service.close();
    await rm(configDir, { force: true, recursive: true });
  }
  assert.equal(
    MANAGED_SEARCH_MCP_DIR.endsWith(path.join(".piwork", "search-mcp")),
    true
  );
});

test("getWebAccessService singleton survives module reloads", () => {
  assert.equal(getWebAccessService(), getWebAccessService());
});
