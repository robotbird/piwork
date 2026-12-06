import { SearchError } from "@/lib/search/errors";
import { publicSourceUrl, type SearchResult } from "@/lib/search/protocol";

/**
 * Reads the text that the Pi Web Access standalone MCP entry returns. It has
 * no structured results, so titles, links and snippets come from two regions
 * of one shape:
 *
 * ```
 * **Provider:** <name>
 *
 * <snippet>
 * Source: <title> (<url>)
 *
 * ---
 *
 * **Sources:**
 * 1. <title>
 *    <url>
 * ```
 *
 * Publication dates are not available this way and stay null. Nothing here
 * invents a field: whatever cannot be read is left out.
 */

const MAX_TITLE_CHARS = 250;
const MAX_SNIPPET_CHARS = 1200;
const SOURCE_LINE = /^Source: (.+) \((https?:\/\/\S+)\)$/;
const NUMBERED_SOURCE = /^\d+\. (.+)\n[ \t]+(https?:\/\/\S+)$/gm;
const PROVIDER_LINE = /^\*\*Provider:\*\* (.+)$/m;

export type ParsedWebSearchText = {
  /** Provider the plugin reports as having served the call. */
  provider: string | null;
  results: SearchResult[];
};

/**
 * Maps the plugin's error text to a failure class. The text is dropped: it
 * can echo provider bodies, addresses or credential hints.
 */
export function classifyPluginError(message: string): SearchError {
  if (/timed out|timeout/i.test(message)) {
    return new SearchError("search_timeout");
  }
  const limit = /accepts at most (\d+)/.exec(message);
  if (limit) {
    return new SearchError("search_query_too_long", {
      limit: Number(limit[1]),
    });
  }
  if (/\b429\b/.test(message)) {
    return new SearchError("provider_rate_limited");
  }
  if (/\b40[13]\b/.test(message)) {
    return new SearchError("provider_auth_rejected");
  }
  if (/\b4\d\d\b/.test(message)) {
    return new SearchError("provider_rejected");
  }
  if (/\b5\d\d\b/.test(message)) {
    return new SearchError("provider_unavailable");
  }
  if (/credential|api key/i.test(message)) {
    return new SearchError("credential_unavailable");
  }
  return new SearchError("provider_unavailable");
}

export function parseWebSearchText(text: string): ParsedWebSearchText {
  const trimmed = text.trim();
  // The plugin reports failures as an "Error:" line, after the provider line
  // when a provider was selected. Any such line means nothing succeeded.
  const failure = /^Error: (.+)$/m.exec(trimmed);
  if (failure) {
    throw classifyPluginError(failure[1]);
  }
  const provider = PROVIDER_LINE.exec(trimmed)?.[1]?.trim() || null;
  const sourcesAt = trimmed.indexOf("**Sources:**");
  const answer = sourcesAt === -1 ? trimmed : trimmed.slice(0, sourcesAt);
  const listing = sourcesAt === -1 ? "" : trimmed.slice(sourcesAt);

  // Answer region: "snippet\nSource: title (url)", one result per block.
  const described = new Map<string, { snippet: string; title: string }>();
  for (const block of answer.split(/\n\s*\n/)) {
    const lines = block.trim().split("\n");
    // Metadata lines (Published:, Authors:, ...) may follow the source line.
    const index = lines.findLastIndex((line) => SOURCE_LINE.test(line));
    const source = index === -1 ? null : SOURCE_LINE.exec(lines[index] ?? "");
    if (!source) {
      continue;
    }
    const url = publicSourceUrl(source[2]);
    if (!url || described.has(url)) {
      continue;
    }
    described.set(url, {
      snippet: lines.slice(0, index).join("\n").trim(),
      title: source[1],
    });
  }

  const results: SearchResult[] = [];
  const seen = new Set<string>();
  const push = (title: string, rawUrl: string, snippet: string) => {
    const url = publicSourceUrl(rawUrl);
    if (!url || seen.has(url)) {
      return;
    }
    seen.add(url);
    results.push({
      publishedAt: null,
      snippet: snippet.slice(0, MAX_SNIPPET_CHARS),
      title: title.trim().slice(0, MAX_TITLE_CHARS),
      url,
    });
  };
  // The numbered list is the plugin's own source region; snippets join by URL.
  for (const match of listing.matchAll(NUMBERED_SOURCE)) {
    push(
      match[1],
      match[2],
      described.get(publicSourceUrl(match[2]) ?? "")?.snippet ?? ""
    );
  }
  // Without a listing (or when it is cut off) the source lines still carry
  // every result that had a snippet.
  for (const [url, item] of described) {
    push(item.title, url, item.snippet);
  }
  return { provider, results };
}
