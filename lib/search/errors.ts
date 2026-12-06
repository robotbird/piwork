import type { TranslationParams } from "@/lib/i18n";
import { LocalizedError } from "@/lib/i18n/messages";

/** Error classes of the unified search gateway (design doc §7.3). */
export const SEARCH_ERROR_CODES = [
  "search_disabled",
  "search_unconfigured",
  "channel_disabled",
  "search_unauthorized",
  "search_rate_limited",
  "search_run_limit",
  "search_invalid_input",
  "search_query_too_long",
  "credential_unavailable",
  "search_timeout",
  "provider_rate_limited",
  "provider_auth_rejected",
  "provider_rejected",
  "provider_unavailable",
  "backend_unsupported",
  "settings_unavailable",
] as const;

export type SearchErrorCode = (typeof SEARCH_ERROR_CODES)[number];

const MESSAGE_KEYS: Record<SearchErrorCode, string> = {
  backend_unsupported: "runtimeMessages.searchBackendUnsupported",
  channel_disabled: "runtimeMessages.searchChannelDisabled",
  credential_unavailable: "runtimeMessages.searchCredentialUnavailable",
  provider_auth_rejected: "runtimeMessages.searchProviderAuthRejected",
  provider_rate_limited: "runtimeMessages.searchProviderRateLimited",
  provider_rejected: "runtimeMessages.searchProviderRejected",
  provider_unavailable: "runtimeMessages.searchUnavailable",
  search_disabled: "runtimeMessages.searchDisabled",
  search_invalid_input: "runtimeMessages.searchInvalidInput",
  search_query_too_long: "runtimeMessages.searchQueryTooLong",
  search_rate_limited: "runtimeMessages.searchRateLimit",
  search_run_limit: "runtimeMessages.searchRunLimit",
  search_timeout: "runtimeMessages.searchTimeout",
  search_unauthorized: "runtimeMessages.searchUnauthorized",
  search_unconfigured: "runtimeMessages.searchUnconfigured",
  settings_unavailable: "runtimeMessages.searchSettingsUnavailable",
};

/**
 * Primary-channel failures that permit one fallback attempt when the fallback
 * is enabled, currently valid and time remains. Everything else is final.
 */
const FALLBACK_ELIGIBLE_CODES: ReadonlySet<SearchErrorCode> = new Set([
  "search_unconfigured",
  "channel_disabled",
  "credential_unavailable",
  "search_timeout",
  "provider_rate_limited",
  "provider_auth_rejected",
  "provider_unavailable",
]);

export function isFallbackEligible(code: SearchErrorCode): boolean {
  return FALLBACK_ELIGIBLE_CODES.has(code);
}

/** Rejections caused by the request itself; no external request is made for them. */
export function isSearchInputError(code: SearchErrorCode): boolean {
  return code === "search_invalid_input" || code === "search_query_too_long";
}

/**
 * Search failure with a stable class. The message is already localized for
 * tool output; the code is what admins and call records see. Provider bodies,
 * transport errors and credentials are never attached as `cause` unless the
 * caller knows the cause is safe to retain.
 */
export class SearchError extends LocalizedError {
  readonly code: SearchErrorCode;

  constructor(
    code: SearchErrorCode,
    params: TranslationParams = {},
    options?: ErrorOptions
  ) {
    super(MESSAGE_KEYS[code], params);
    this.name = "SearchError";
    this.code = code;
    if (options?.cause !== undefined) {
      this.cause = options.cause;
    }
  }
}

export function isSearchError(error: unknown): error is SearchError {
  return error instanceof SearchError;
}

/** Leaf key under `runtimeMessages` that holds a code's user-facing text. */
export function searchMessageKey(code: SearchErrorCode): string {
  return MESSAGE_KEYS[code].slice("runtimeMessages.".length);
}
