import { McpAbortError, McpTimeoutError } from "@earendil-works/pi-mcp";
import type { SearchChannelRecord } from "@/lib/db/schema";
import { KNOWN_WEB_SEARCH_PACKAGES } from "@/lib/pi-packages/runtime-flag";
import {
  getWebAccessService,
  type WebAccessService,
  WebAccessUnavailableError,
} from "@/lib/web-access/mcp-host";
import { parseWebSearchText } from "@/lib/web-access/mcp-result";
import { PI_WEB_ACCESS_PROVIDER_SPECS } from "@/lib/web-access/providers";
import type { SearchCredential } from "../credentials";
import { SearchError } from "../errors";
import type { PiWebAccessProvider } from "../policy";
import { SEARCH_MAX_QUERY_LENGTH } from "../protocol";
import { buildDeepSeekQuery, DEEPSEEK_MAX_QUERY_LENGTH } from "./deepseek";
import type { SearchAdapter, SearchAdapterCapabilities } from "./types";

/**
 * Managed adapter for the installed Pi Web Access plugin. The plugin's own
 * provider switching, query expansion, page fetching and key pools are kept
 * out of reach: every call passes one query, one provider and one credential
 * through the host-side MCP service (design doc §6.4). Results exist as text
 * only, so they are weaker than those of the direct adapters: no publication
 * dates, and source cards depend on the text regions being parseable.
 */

/** Time budget of one plugin call; the plugin's own provider timeout is the same. */
export const PI_WEB_ACCESS_TIMEOUT_MS = 30_000;

/** Package identity recorded on the channel; the built-in package by default. */
export function piWebAccessPackageName(
  channel: Pick<SearchChannelRecord, "publicConfig">
): string {
  const name = channel.publicConfig.package;
  return typeof name === "string" && name.trim()
    ? name.trim()
    : (KNOWN_WEB_SEARCH_PACKAGES[0] ?? "pi-web-access");
}

/** Failure class of a transport failure; plugin result text is classified by the parser. */
function pluginFailure(error: unknown, aborted: boolean): SearchError {
  if (error instanceof SearchError) {
    return error;
  }
  if (error instanceof WebAccessUnavailableError) {
    // Entry missing or version unsupported: an access problem, not a provider failure.
    return new SearchError("search_unconfigured");
  }
  if (
    aborted ||
    error instanceof McpTimeoutError ||
    error instanceof McpAbortError
  ) {
    return new SearchError("search_timeout");
  }
  return new SearchError("provider_unavailable");
}

/** Capability declaration of the pinned provider; independent of the credential. */
export function piWebAccessCapabilities(
  provider: PiWebAccessProvider
): SearchAdapterCapabilities {
  const spec = PI_WEB_ACCESS_PROVIDER_SPECS[provider];
  return {
    // The plugin turns an array-shaped query into several concurrent searches.
    expandsBracketedQuery: true,
    hasPublishedDates: false,
    internalRetry: spec.internalRetry,
    // Not observable through MCP; recorded as the declared bound.
    maxExternalRequests: spec.maxExternalRequests,
    // DeepSeek counts the date operators it adds towards its own query limit.
    maxQueryLength:
      provider === "deepseek"
        ? DEEPSEEK_MAX_QUERY_LENGTH
        : SEARCH_MAX_QUERY_LENGTH,
    recency: spec.recency,
    timeoutMs: PI_WEB_ACCESS_TIMEOUT_MS,
  };
}

export function createPiWebAccessAdapter(options: {
  credential: SearchCredential;
  packageName?: string;
  provider: PiWebAccessProvider;
  service?: WebAccessService;
}): SearchAdapter {
  const spec = PI_WEB_ACCESS_PROVIDER_SPECS[options.provider];
  const service = options.service ?? getWebAccessService();
  const profile = {
    apiKey: options.credential.apiKey,
    packageName:
      options.packageName ?? KNOWN_WEB_SEARCH_PACKAGES[0] ?? "pi-web-access",
    provider: options.provider,
  };
  return {
    capabilities: piWebAccessCapabilities(options.provider),
    async search({ apiKey, limit, query, recency, signal }) {
      if (options.provider === "deepseek") {
        // The plugin rejects this before requesting; raise the clear class here.
        buildDeepSeekQuery(query, recency);
      }
      let text: string;
      try {
        text = await service.search(
          // The key of this call, not a cached one: rotation applies at once.
          { ...profile, apiKey },
          // One query and the pinned provider; never includeContent, proxy,
          // queries, domainFilter or category.
          {
            numResults: limit,
            query,
            ...(recency ? { recencyFilter: recency } : {}),
          },
          signal
        );
      } catch (error) {
        throw pluginFailure(error, signal.aborted);
      }
      const parsed = parseWebSearchText(text);
      return {
        externalRequests: spec.maxExternalRequests,
        provider: parsed.provider?.toLowerCase() ?? profile.provider,
        recency: recency ? spec.recency : "none",
        results: parsed.results.slice(0, limit),
      };
    },
  };
}
