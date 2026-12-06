import type { AppliedRecency, SearchRecency, SearchResult } from "../protocol";

/**
 * A search adapter owns one provider implementation: request shape,
 * authentication and result parsing stay inside it. The gateway only sees
 * the capability declaration and one standard search call.
 */

export type SearchAdapterCapabilities = {
  /** True when the underlying implementation splits a bracketed query into several requests. */
  expandsBracketedQuery: boolean;
  /** False when result dates are unavailable and `publishedAt` is always null. */
  hasPublishedDates: boolean;
  /** Retries the provider implementation performs inside one adapter call. */
  internalRetry: "none" | "rate_limited_once";
  /** Upper bound of external requests one adapter call can cause. */
  maxExternalRequests: number;
  /** Longest query the provider accepts, in Unicode characters. */
  maxQueryLength: number;
  /** How a requested recency is honored. */
  recency: "strict" | "approximate" | "unsupported";
  /** Time budget of one adapter call. */
  timeoutMs: number;
};

export type SearchAdapterRequest = {
  apiKey: string;
  limit: number;
  query: string;
  recency?: SearchRecency;
  /** Aborts on the attempt timeout, the overall deadline or user cancellation. */
  signal: AbortSignal;
};

export type SearchAdapterResult = {
  /** Requests actually made, or the declared upper bound when the adapter cannot observe them. */
  externalRequests: number;
  /** Provider that served the call, as far as the adapter can confirm it. */
  provider: string;
  /** Recency semantics applied to this call. */
  recency: AppliedRecency;
  results: SearchResult[];
};

export type SearchAdapter = {
  capabilities: SearchAdapterCapabilities;
  search: (request: SearchAdapterRequest) => Promise<SearchAdapterResult>;
};
