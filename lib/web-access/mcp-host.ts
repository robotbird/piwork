import "server-only";

import { createHash } from "node:crypto";
import { mkdir, readFile, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import { McpClient, StdioTransport } from "@earendil-works/pi-mcp";
import { listPiPackages } from "@/lib/db/pi-package-queries";
import type { PiPackageRecord } from "@/lib/db/schema";
import { isWebSearchPackage } from "@/lib/pi-packages/runtime-flag";
import {
  isCompatiblePiWebAccessVersion,
  PI_WEB_ACCESS_PROVIDER_SPECS,
} from "./providers";

/**
 * Host-side Pi Web Access MCP service, the dependency of the managed search
 * adapter. It spawns the plugin's standalone entry (`dist/mcp-cli.js`) and
 * drives it with the official `@earendil-works/pi-mcp` client over stdio; no
 * Pi session is involved and no Pi Package is loaded.
 *
 * The child is fully controlled by the adapter:
 * - it runs in an adapter-owned config directory whose `web-search.json`
 *   exposes `web_search` only and contains no credential;
 * - its environment is exactly the language, the path, that directory and the
 *   one credential variable of the pinned provider; no key pool (`*_API_KEY_n`)
 *   or base URL variable is ever passed;
 * - the plugin reads its configuration once at startup, so the client is
 *   rebuilt whenever the provider or the credential changes. A replaced
 *   client finishes its calls in flight and is then closed.
 *
 * The legacy admin-managed file under `.piwork/web-access` is not used or
 * modified; it is left for the migration tool to read.
 */

/** Adapter-owned config directory of the managed child. */
export const MANAGED_SEARCH_MCP_DIR = path.resolve(
  process.cwd(),
  ".piwork",
  "search-mcp"
);

export const WEB_SEARCH_MCP_TOOL = "web_search";
/** Inner timeout; the gateway's overall deadline is shorter than the sandbox bridge's. */
export const WEB_SEARCH_MCP_TIMEOUT_MS = 30_000;
const MAX_RESULT_CHARS = 64 * 1024;
const MCP_BIN_NAME = "pi-web-access-mcp";
const DEFAULT_CLI_RELATIVE = "dist/mcp-cli.js";

/** Only search is exposed; fetching, source checks and paging stay off. */
const MANAGED_CONFIG_JSON = `${JSON.stringify(
  {
    tools: {
      fetchContent: { enabled: false },
      getSearchContent: { enabled: false },
      sourceCheck: { enabled: false },
    },
  },
  null,
  2
)}\n`;

/** Package the managed entry is taken from: a name, an install source, or the built-in package. */
export type SearchPackageIdentity = {
  name?: string;
  source?: string;
};

/** Everything one call needs from the channel; the key stays inside this process tree. */
export type ManagedSearchProfile = {
  apiKey: string;
  packageName: string;
  /** The single provider every call of this profile is pinned to. */
  provider: string;
};

export type ClientBundle = {
  client: McpClient;
  transport: StdioTransport;
};

export type WebAccessServiceDeps = {
  /** Test injection for the spawned client; receives the exact child environment. */
  connect?: (
    cliPath: string,
    env: Record<string, string>
  ) => Promise<ClientBundle>;
  /** Test injection; defaults to the adapter-owned managed directory. */
  configDir?: string;
  /** Test injection; defaults to the installation records. */
  listPackages?: () => Promise<PiPackageRecord[]>;
  /** Test injection for the installed plugin entry. */
  resolveCliPath?: (identity: SearchPackageIdentity) => Promise<string | null>;
};

export class WebAccessUnavailableError extends Error {}

type ManagedBundle = ClientBundle & {
  active: number;
  key: string;
  retired: boolean;
};

function profileKey(profile: ManagedSearchProfile): string {
  // The digest identifies provider and credential without keeping the key in the bundle.
  return createHash("sha256")
    .update(`${profile.provider}\0${profile.apiKey}\0${profile.packageName}`)
    .digest("hex");
}

function credentialEnv(provider: string): string {
  const spec = (
    PI_WEB_ACCESS_PROVIDER_SPECS as Record<
      string,
      (typeof PI_WEB_ACCESS_PROVIDER_SPECS)[keyof typeof PI_WEB_ACCESS_PROVIDER_SPECS]
    >
  )[provider];
  if (!spec) {
    throw new WebAccessUnavailableError(
      "provider is not allowed for this adapter"
    );
  }
  return spec.credentialEnv;
}

/** The complete environment of the child process. */
function childEnv(
  profile: ManagedSearchProfile,
  configDir: string
): Record<string, string> {
  return {
    LANG: process.env.LANG ?? "C.UTF-8",
    PATH: process.env.PATH ?? "",
    PI_CODING_AGENT_DIR: configDir,
    [credentialEnv(profile.provider)]: profile.apiKey,
  };
}

function firstText(content: unknown): string | null {
  if (!Array.isArray(content)) {
    return null;
  }
  for (const block of content) {
    if (
      block &&
      typeof block === "object" &&
      (block as { type?: string }).type === "text" &&
      typeof (block as { text?: unknown }).text === "string"
    ) {
      return (block as { text: string }).text;
    }
  }
  return null;
}

export class WebAccessService {
  private readonly deps: WebAccessServiceDeps;
  private configReadyFor: string | undefined;
  private current: ManagedBundle | undefined;
  private disposed = false;
  private gate: Promise<unknown> = Promise.resolve();
  private readonly retiring = new Set<ManagedBundle>();

  constructor(deps: WebAccessServiceDeps = {}) {
    this.deps = deps;
  }

  /**
   * Entry of the installed plugin for a package identity. Only a known search
   * package at a verified version qualifies; installing another version is
   * "not ready", never "try anyway".
   */
  async cliPath(identity: SearchPackageIdentity = {}): Promise<string | null> {
    if (this.deps.resolveCliPath) {
      return this.deps.resolveCliPath(identity);
    }
    try {
      const records = await (this.deps.listPackages?.() ?? listPiPackages());
      const match = records.find(
        (record) =>
          isWebSearchPackage(record) &&
          (identity.name === undefined || record.name === identity.name) &&
          (identity.source === undefined || record.source === identity.source)
      );
      if (!match || !isCompatiblePiWebAccessVersion(match.version)) {
        return null;
      }
      const root = match.installedPath;
      const pkgRaw = await readFile(path.join(root, "package.json"), "utf8")
        .then((text) => JSON.parse(text) as { bin?: Record<string, string> })
        .catch(() => null);
      const relative = pkgRaw?.bin?.[MCP_BIN_NAME] ?? DEFAULT_CLI_RELATIVE;
      const cliPath = path.join(root, relative);
      return (await stat(cliPath).then(
        () => true,
        () => false
      ))
        ? cliPath
        : null;
    } catch {
      return null;
    }
  }

  /** "Access ready" check of the Pi Web Access channel. No provider is contacted. */
  async available(identity: SearchPackageIdentity = {}): Promise<boolean> {
    return (await this.cliPath(identity)) !== null;
  }

  /**
   * Runs one search: a single query against the pinned provider. Arguments
   * that would fetch pages, add queries or filter domains are never passed.
   * Failures of the transport propagate; the caller classifies them.
   */
  async search(
    profile: ManagedSearchProfile,
    input: { numResults?: number; query: string; recencyFilter?: string },
    signal?: AbortSignal
  ): Promise<string> {
    const bundle = await this.acquire(profile);
    try {
      const result = await bundle.client.callTool(
        WEB_SEARCH_MCP_TOOL,
        {
          ...(input.numResults === undefined
            ? {}
            : { numResults: input.numResults }),
          provider: profile.provider,
          query: input.query,
          ...(input.recencyFilter
            ? { recencyFilter: input.recencyFilter }
            : {}),
        },
        { ...(signal ? { signal } : {}), timeoutMs: WEB_SEARCH_MCP_TIMEOUT_MS }
      );
      const text = firstText(result.content);
      return text === null
        ? ""
        : text.length > MAX_RESULT_CHARS
          ? `${text.slice(0, MAX_RESULT_CHARS)}…[truncated]`
          : text;
    } finally {
      this.release(bundle);
    }
  }

  /** Probes the child of a profile; used for handshake verification. */
  async listTools(
    profile: ManagedSearchProfile,
    signal?: AbortSignal
  ): Promise<string[]> {
    const bundle = await this.acquire(profile);
    try {
      const tools = await bundle.client.listTools({ signal });
      return tools.map((tool) => tool.name);
    } finally {
      this.release(bundle);
    }
  }

  async close(): Promise<void> {
    this.disposed = true;
    const { current } = this;
    this.current = undefined;
    if (current) {
      current.retired = true;
      this.retiring.add(current);
    }
    await Promise.all(
      [...this.retiring].map((bundle) => this.closeRetired(bundle))
    );
  }

  /** Client acquires are serialized, so a profile change cannot race a call. */
  private acquire(profile: ManagedSearchProfile): Promise<ManagedBundle> {
    const run = this.gate.then(
      () => this.acquireLocked(profile),
      () => this.acquireLocked(profile)
    );
    this.gate = run.then(
      () => undefined,
      () => undefined
    );
    return run;
  }

  private async acquireLocked(
    profile: ManagedSearchProfile
  ): Promise<ManagedBundle> {
    if (this.disposed) {
      throw new WebAccessUnavailableError("web access service disposed");
    }
    const key = profileKey(profile);
    if (this.current?.key === key) {
      this.current.active += 1;
      return this.current;
    }
    // Start the replacement first: the previous client keeps serving until
    // the new one is connected.
    const next = await this.spawn(profile, key);
    next.active = 1;
    const previous = this.current;
    this.current = next;
    if (previous) {
      this.retire(previous);
    }
    return next;
  }

  private retire(bundle: ManagedBundle): void {
    bundle.retired = true;
    this.retiring.add(bundle);
    if (bundle.active === 0) {
      this.closeRetired(bundle).catch(() => undefined);
    }
  }

  private release(bundle: ManagedBundle): void {
    bundle.active -= 1;
    if (bundle.retired && bundle.active === 0) {
      this.closeRetired(bundle).catch(() => undefined);
    }
  }

  private async closeRetired(bundle: ManagedBundle): Promise<void> {
    if (!this.retiring.delete(bundle)) {
      return;
    }
    await bundle.client.close().catch(() => undefined);
  }

  private async spawn(
    profile: ManagedSearchProfile,
    key: string
  ): Promise<ManagedBundle> {
    const cliPath = await this.cliPath({ name: profile.packageName });
    if (!cliPath) {
      throw new WebAccessUnavailableError(
        "pi-web-access plugin is not installed or its version is not supported"
      );
    }
    if (this.disposed) {
      throw new WebAccessUnavailableError("web access service disposed");
    }
    const configDir = this.deps.configDir ?? MANAGED_SEARCH_MCP_DIR;
    if (this.deps.connect) {
      const connected = await this.deps.connect(
        cliPath,
        childEnv(profile, configDir)
      );
      return { ...connected, active: 0, key, retired: false };
    }
    const client = new McpClient({
      name: "piwork-search-gateway",
      version: "1.0.0",
    });
    const transport = new StdioTransport({
      args: [cliPath],
      command: process.execPath,
      env: childEnv(profile, await this.ensureConfig()),
      inheritEnv: false,
      onStderr: (chunk) => {
        console.warn("[search-mcp] stderr:", chunk.slice(0, 500));
      },
      stderr: "pipe",
    });
    const bundle: ManagedBundle = {
      active: 0,
      client,
      key,
      retired: false,
      transport,
    };
    client.onClose(() => {
      // A crashed child is started again by the next call.
      if (this.current === bundle) {
        this.current = undefined;
      }
    });
    await client.connect(transport);
    return bundle;
  }

  /** Writes the secret-free config once per directory. */
  private async ensureConfig(): Promise<string> {
    const dir = this.deps.configDir ?? MANAGED_SEARCH_MCP_DIR;
    const target = path.join(dir, "web-search.json");
    if (this.configReadyFor === target) {
      return dir;
    }
    await mkdir(dir, { recursive: true });
    const current = await readFile(target, "utf8").catch(() => null);
    if (current !== MANAGED_CONFIG_JSON) {
      await writeFile(target, MANAGED_CONFIG_JSON, "utf8");
    }
    this.configReadyFor = target;
    return dir;
  }
}

const WEB_ACCESS_KEY = Symbol.for("piwork.web-access");
const globalScope = globalThis as Record<symbol, WebAccessService | undefined>;

export function getWebAccessService(): WebAccessService {
  globalScope[WEB_ACCESS_KEY] ??= new WebAccessService();
  return globalScope[WEB_ACCESS_KEY];
}
