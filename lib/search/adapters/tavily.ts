import { SearchError } from "../errors";
import type { SearchResult } from "../protocol";
import { publicSourceUrl } from "../protocol";
import { postJson } from "./http";
import type { SearchAdapter } from "./types";

export const TAVILY_SEARCH_URL = "https://api.tavily.com/search";

const MAX_RESULTS_TO_NORMALIZE = 32;
const MAX_SNIPPET_CHARS = 1200;
const MAX_TITLE_CHARS = 250;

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
      if (
        !url ||
        seen.has(url) ||
        typeof item.title !== "string" ||
        typeof item.content !== "string"
      ) {
        return [];
      }
      seen.add(url);
      // Preserve only an explicit parseable provider date; never infer it from retrieval time.
      const publishedAt =
        typeof item.published_date === "string" &&
        Number.isFinite(Date.parse(item.published_date))
          ? item.published_date.slice(0, 80)
          : null;
      return [
        {
          publishedAt,
          snippet: item.content.slice(0, MAX_SNIPPET_CHARS),
          title: item.title.slice(0, MAX_TITLE_CHARS),
          url,
        },
      ];
    })
    .slice(0, limit);
}

/** Tavily Search API: one POST, `time_range` filters by a strict window. */
export function createTavilyAdapter(
  fetchImpl: typeof fetch = fetch
): SearchAdapter {
  return {
    capabilities: {
      expandsBracketedQuery: false,
      hasPublishedDates: true,
      internalRetry: "none",
      maxExternalRequests: 1,
      maxQueryLength: 500,
      recency: "strict",
      timeoutMs: 12_000,
    },
    async search({ apiKey, limit, query, recency, signal }) {
      const data = await postJson(
        {
          body: {
            include_answer: false,
            include_images: false,
            include_published_date: true,
            include_raw_content: false,
            max_results: limit,
            query,
            search_depth: "basic",
            ...(recency ? { time_range: recency } : {}),
          },
          headers: { Authorization: `Bearer ${apiKey}` },
          signal,
          url: TAVILY_SEARCH_URL,
        },
        fetchImpl
      );
      return {
        externalRequests: 1,
        provider: "tavily",
        recency: recency ? "strict" : "none",
        results: normalize(data, limit),
      };
    },
  };
}

export const tavilyAdapter: SearchAdapter = createTavilyAdapter();
