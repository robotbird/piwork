import assert from "node:assert/strict";
import test from "node:test";
import en from "../../../i18n/messages/en.json";
import zh from "../../../i18n/messages/zh.json";
import { LocalizedError } from "../../../lib/i18n/messages";
import {
  isFallbackEligible,
  isSearchError,
  isSearchInputError,
  SEARCH_ERROR_CODES,
  SearchError,
  searchMessageKey,
} from "../../../lib/search/errors";

const FALLBACK_YES: readonly string[] = [
  "search_unconfigured",
  "channel_disabled",
  "credential_unavailable",
  "search_timeout",
  "provider_rate_limited",
  "provider_auth_rejected",
  "provider_unavailable",
];
const WITH_LIMIT_PARAMETER = ["search_run_limit", "search_query_too_long"];

test("the 16 error classes match the design table, including fallback eligibility", () => {
  assert.equal(SEARCH_ERROR_CODES.length, 16);
  assert.equal(new Set(SEARCH_ERROR_CODES).size, 16);
  for (const code of SEARCH_ERROR_CODES) {
    assert.equal(isFallbackEligible(code), FALLBACK_YES.includes(code), code);
  }
  assert.deepEqual(SEARCH_ERROR_CODES.filter(isSearchInputError), [
    "search_invalid_input",
    "search_query_too_long",
  ]);
});

test("every error class has its own localized text in both locales", () => {
  const chinese = zh.runtimeMessages as Record<string, string>;
  const english = en.runtimeMessages as Record<string, string>;
  const keys = SEARCH_ERROR_CODES.map(searchMessageKey);
  assert.equal(new Set(keys).size, SEARCH_ERROR_CODES.length);
  for (const [index, key] of keys.entries()) {
    const code = SEARCH_ERROR_CODES[index];
    assert.equal(typeof chinese[key], "string", `zh.${code}`);
    assert.equal(typeof english[key], "string", `en.${code}`);
    // Limits are the only parameters; nothing carries a provider or address.
    const params = [...english[key].matchAll(/\{(\w+)\}/g)].map((m) => m[1]);
    assert.deepEqual(
      params,
      WITH_LIMIT_PARAMETER.includes(code) ? ["limit"] : [],
      `${code} parameters`
    );
  }
});

test("SearchError is a localized error that keeps its class and parameters", () => {
  const error = new SearchError("search_run_limit", { limit: 6 });
  assert.ok(error instanceof LocalizedError);
  assert.ok(isSearchError(error));
  assert.equal(error.name, "SearchError");
  assert.equal(error.code, "search_run_limit");
  assert.equal(searchMessageKey(error.code), "searchRunLimit");
  assert.equal(error.messageKey, "runtimeMessages.searchRunLimit");
  assert.deepEqual(error.params, { limit: 6 });
  assert.match(error.message, /6/);
  assert.equal(isSearchError(new Error("x")), false);
  const wrapped = new SearchError("settings_unavailable", {}, { cause: error });
  assert.equal(wrapped.cause, error);
  // The default text no longer names a provider.
  assert.doesNotMatch(
    new SearchError("search_unconfigured").message,
    /Tavily/i
  );
});
