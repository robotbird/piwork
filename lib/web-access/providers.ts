import type { SearchAdapterCapabilities } from "@/lib/search/adapters/types";

/**
 * Providers the Pi Web Access adapter may pin, each verified against the
 * plugin source (design doc §11). A provider only enters this list once its
 * query expansion, internal retries, provider switching and credential
 * rotation are known: the adapter passes a single query and a single
 * credential, so anything that would multiply requests must be declared.
 */

export type PiWebAccessProviderSpec = {
  /** The only environment variable the adapter hands to the plugin child. */
  credentialEnv: string;
  internalRetry: SearchAdapterCapabilities["internalRetry"];
  /** Most external requests one plugin call can cause with one credential. */
  maxExternalRequests: number;
  /** How the provider honors a requested recency. */
  recency: SearchAdapterCapabilities["recency"];
};

export const PI_WEB_ACCESS_PROVIDER_SPECS = {
  brave: {
    credentialEnv: "BRAVE_API_KEY",
    // Retries once on 429 when the response carries Retry-After.
    internalRetry: "rate_limited_once",
    maxExternalRequests: 2,
    recency: "strict",
  },
  deepseek: {
    credentialEnv: "DEEPSEEK_API_KEY",
    internalRetry: "none",
    maxExternalRequests: 1,
    // Date operators inside the query, not a request parameter.
    recency: "approximate",
  },
  exa: {
    credentialEnv: "EXA_API_KEY",
    internalRetry: "none",
    maxExternalRequests: 1,
    recency: "strict",
  },
  tavily: {
    credentialEnv: "TAVILY_API_KEY",
    // A single key never rotates; the key pool needs TAVILY_API_KEY_1..20,
    // which the adapter never passes.
    internalRetry: "none",
    maxExternalRequests: 1,
    recency: "strict",
  },
} as const satisfies Record<string, PiWebAccessProviderSpec>;

/**
 * Plugin versions this adapter was verified against: 0.47.x. Another line
 * must be checked for tool toggles, provider behavior and declared resources
 * before it is allowed here.
 */
export function isCompatiblePiWebAccessVersion(version: string): boolean {
  const match = /^(\d+)\.(\d+)\.\d+\b/.exec(version.trim());
  return match !== null && match[1] === "0" && match[2] === "47";
}
