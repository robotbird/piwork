import assert from "node:assert/strict";
import test from "node:test";
import { SearchError } from "../../../lib/search/errors";
import {
  classifyPluginError,
  parseWebSearchText,
} from "../../../lib/web-access/mcp-result";

/** Text as the plugin's standalone MCP entry returns it for one query. */
const SAMPLE = `**Provider:** tavily

OpenAI announced GPT-5 on stage.
Source: OpenAI releases GPT-5 (https://openai.com/blog/gpt5)

Anthropic announced the update.
Source: Anthropic Claude update (https://www.anthropic.com/news/claude)

---

**Sources:**
1. OpenAI releases GPT-5
   https://openai.com/blog/gpt5

2. Anthropic Claude update
   https://www.anthropic.com/news/claude
`;

test("provider, titles, links and snippets are read from the two text regions", () => {
  const parsed = parseWebSearchText(SAMPLE);
  assert.equal(parsed.provider, "tavily");
  assert.deepEqual(parsed.results, [
    {
      publishedAt: null,
      snippet: "OpenAI announced GPT-5 on stage.",
      title: "OpenAI releases GPT-5",
      url: "https://openai.com/blog/gpt5",
    },
    {
      publishedAt: null,
      snippet: "Anthropic announced the update.",
      title: "Anthropic Claude update",
      url: "https://www.anthropic.com/news/claude",
    },
  ]);
});

test("results without snippets, metadata lines, empty answers and missing listings are handled", () => {
  const noAnswer = parseWebSearchText(
    [
      "**Sources:**",
      "1. Exa result",
      "   https://www.exa.ai/docs",
      "",
      "2. Second",
      "   https://www.exa.ai/blog",
    ].join("\n")
  );
  assert.equal(noAnswer.provider, null);
  assert.deepEqual(
    noAnswer.results.map((item) => [item.title, item.snippet]),
    [
      ["Exa result", ""],
      ["Second", ""],
    ]
  );

  // Metadata lines may follow the source line; the title may contain brackets.
  const metadata = parseWebSearchText(
    [
      "**Provider:** exa",
      "",
      "A snippet.",
      "Source: OpenAI (the company) post (https://openai.com/blog/gpt5)",
      "Published: 2026-10-04 | Authors: Someone",
      "",
      "---",
      "",
      "**Sources:**",
      "1. OpenAI (the company) post",
      "   https://openai.com/blog/gpt5",
    ].join("\n")
  );
  assert.deepEqual(metadata.results, [
    {
      publishedAt: null,
      snippet: "A snippet.",
      title: "OpenAI (the company) post",
      url: "https://openai.com/blog/gpt5",
    },
  ]);

  assert.deepEqual(parseWebSearchText("No results found."), {
    provider: null,
    results: [],
  });
  assert.deepEqual(
    parseWebSearchText(
      "An answer without links.\n\n---\n\n**Sources:**\nNo sources returned."
    ),
    { provider: null, results: [] }
  );
  assert.deepEqual(parseWebSearchText(""), { provider: null, results: [] });

  // A listing that was cut off still leaves every result that had a snippet.
  const listingCut = parseWebSearchText(
    SAMPLE.replace("**Sources:**", "**Sources (cut):**")
  );
  assert.equal(listingCut.results.length, 2);
  assert.equal(listingCut.provider, "tavily");
});

test("only valid public sources are kept, once each, within bounds", () => {
  const long = "x".repeat(5000);
  const parsed = parseWebSearchText(
    [
      "**Provider:** brave",
      "",
      "Local result.",
      "Source: Local (http://169.254.169.254/latest)",
      "",
      "Script result.",
      "Source: Script (javascript:alert(1))",
      "",
      "First.",
      `Source: ${"Long".repeat(200)} (https://news.example.org/a)`,
      "",
      "Duplicate of the first URL.",
      "Source: Duplicate (https://news.example.org/a)",
      "",
      "Bounded.",
      "Source: Bounded (https://news.example.org/b)",
      "",
      "---",
      "",
      "**Sources:**",
      `1. ${"Long".repeat(200)}`,
      "   https://news.example.org/a",
      "",
      "2. Bounded",
      "   https://news.example.org/b",
    ].join("\n")
  );
  assert.deepEqual(
    parsed.results.map((item) => [item.title.length, item.url]),
    [
      [250, "https://news.example.org/a"],
      [7, "https://news.example.org/b"],
    ]
  );
  const bounded = parseWebSearchText(
    "Source: Big (https://news.example.org/big)\n\n---\n\n**Sources:**\n1. Big\n   https://news.example.org/big".replace(
      "Source:",
      `${long}\nSource:`
    )
  );
  assert.equal(bounded.results[0]?.snippet.length, 1200);
});

test("plugin error text is classified and never passed on", () => {
  const cases: [string, string][] = [
    [
      "Tavily error 429: rate limit exceeded for key sk-live",
      "provider_rate_limited",
    ],
    ["DeepSeek error 401: invalid api key sk-live", "provider_auth_rejected"],
    ["Brave error 403: forbidden", "provider_auth_rejected"],
    ["Tavily error 400: bad request", "provider_rejected"],
    ["DeepSeek error 402: insufficient balance", "provider_rejected"],
    ["Exa error 404: not found", "provider_rejected"],
    ["Tavily error 432: plan limit", "provider_rejected"],
    ["Brave error 500: internal", "provider_unavailable"],
    ["Brave error 502: bad gateway", "provider_unavailable"],
    ["Brave request timed out after 30s", "search_timeout"],
    [
      "Tavily API key not found. Either: create web-search.json",
      "credential_unavailable",
    ],
    [
      "DeepSeek invalid request: the query is 130 characters with domain and date filters; DeepSeek accepts at most 128",
      "search_query_too_long",
    ],
    [
      "Something unexpected happened on the provider side",
      "provider_unavailable",
    ],
  ];
  for (const [text, code] of cases) {
    const error = classifyPluginError(text);
    assert.equal(error.code, code, text);
    assert.ok(error instanceof SearchError);
    assert.doesNotMatch(
      `${error.message} ${JSON.stringify(error.params)} ${String(error.cause ?? "")}`,
      /sk-live|rate limit exceeded|insufficient balance/,
      "the plugin text is dropped"
    );
  }
  assert.throws(
    () =>
      parseWebSearchText(
        "**Provider:** tavily\n\nError: Tavily error 429: slow down\n\n"
      ),
    (error: unknown) =>
      error instanceof SearchError && error.code === "provider_rate_limited"
  );
  assert.deepEqual(classifyPluginError("DeepSeek accepts at most 128").params, {
    limit: 128,
  });
});
