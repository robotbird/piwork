import { SearchError } from "../errors";
import type { SearchRecency, SearchResult } from "../protocol";
import { publicSourceUrl } from "../protocol";
import { postJson } from "./http";
import type { SearchAdapter } from "./types";

export const DEEPSEEK_SEARCH_URL = "https://api.deepseek.com/v1/tools/search";
/** Official limit of `query`, counted in Unicode characters. */
export const DEEPSEEK_MAX_QUERY_LENGTH = 128;
/** Official upper bound of `count`. */
const DEEPSEEK_MAX_COUNT = 50;
/**
 * The API has no date parameter. A recency is approximated with the `after:`
 * query operator, using the same day counts as the plugin implementation.
 */
const RECENCY_DAYS = { day: 1, month: 30, week: 7, year: 365 } as const;
const MAX_RESULTS_TO_NORMALIZE = 32;
const MAX_SNIPPET_CHARS = 1200;
const MAX_TITLE_CHARS = 250;

function tooLong(): SearchError {
  return new SearchError("search_query_too_long", {
    limit: DEEPSEEK_MAX_QUERY_LENGTH,
  });
}

/** Rejects before any request when the operators push the query past the limit. */
export function buildDeepSeekQuery(
  query: string,
  recency: SearchRecency | undefined,
  now = Date.now()
): string {
  if (!recency) {
    return query;
  }
  const after = new Date(now - RECENCY_DAYS[recency] * 86_400_000)
    .toISOString()
    .slice(0, 10);
  const built = `${query} after:${after}`;
  if ([...built].length > DEEPSEEK_MAX_QUERY_LENGTH) {
    throw tooLong();
  }
  return built;
}

function normalize(data: unknown, limit: number): SearchResult[] {
  if (
    !data ||
    typeof data !== "object" ||
    !Array.isArray((data as { results?: unknown }).results)
  ) {
    throw new SearchError("provider_unavailable");
  }
  const seen = new Set<string>();
  return (data as { results: unknown[] }).results
    .slice(0, MAX_RESULTS_TO_NORMALIZE)
    .flatMap((value) => {
      if (!value || typeof value !== "object") {
        return [];
      }
      const item = value as Record<string, unknown>;
      const url = publicSourceUrl(item.url);
      if (!url || seen.has(url) || typeof item.title !== "string") {
        return [];
      }
      seen.add(url);
      // The long `summary` matches the body semantics of the other adapters;
      // fall back to the short `snippet` when it is empty.
      const body =
        typeof item.summary === "string" && item.summary.trim()
          ? item.summary
          : typeof item.snippet === "string"
            ? item.snippet
            : "";
      // Preserve only an explicit provider date; it is null when unknown.
      const publishedAt =
        typeof item.date === "string" && Number.isFinite(Date.parse(item.date))
          ? item.date.slice(0, 80)
          : null;
      return [
        {
          publishedAt,
          snippet: body.slice(0, MAX_SNIPPET_CHARS),
          title: item.title.slice(0, MAX_TITLE_CHARS),
          url,
        },
      ];
    })
    .slice(0, limit);
}

/** DeepSeek Search API: one POST, recency is approximate (`after:` operator). */
export function createDeepSeekAdapter(
  fetchImpl: typeof fetch = fetch
): SearchAdapter {
  return {
    capabilities: {
      expandsBracketedQuery: false,
      hasPublishedDates: true,
      internalRetry: "none",
      maxExternalRequests: 1,
      maxQueryLength: DEEPSEEK_MAX_QUERY_LENGTH,
      recency: "approximate",
      timeoutMs: 12_000,
    },
    async search({ apiKey, limit, query, recency, signal }) {
      const builtQuery = buildDeepSeekQuery(query, recency);
      const data = await postJson(
        {
          body: {
            count: Math.min(limit, DEEPSEEK_MAX_COUNT),
            // Helps the provider read the intent; carries no user identity.
            ori_question: query,
            query: builtQuery,
          },
          headers: { Authorization: `Bearer ${apiKey}` },
          signal,
          url: DEEPSEEK_SEARCH_URL,
        },
        fetchImpl
      );
      return {
        externalRequests: 1,
        provider: "deepseek",
        recency: recency ? "approximate" : "none",
        results: normalize(data, limit),
      };
    },
  };
}

export const deepseekAdapter: SearchAdapter = createDeepSeekAdapter();
