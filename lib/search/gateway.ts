// biome-ignore-all lint/performance/noAwaitInLoops: the primary and fallback attempts are sequential by design
import "server-only";

import type {
  ModelProviderPluginRecord,
  SearchAdapterType,
  SearchChannelRecord,
} from "@/lib/db/schema";
import type {
  NewSearchCallRecord,
  SearchPolicySnapshot,
} from "@/lib/db/search-settings-queries";
import type { SearchAdapter, SearchAdapterResult } from "./adapters/types";
import type { SearchCredential } from "./credentials";
import {
  isFallbackEligible,
  isSearchError,
  isSearchInputError,
  SearchError,
  type SearchErrorCode,
} from "./errors";
import { reserveSearchAdmission, reserveSearchRunBudget } from "./limits";
import {
  evaluateSearchChannel,
  hasCompleteStaticConfig,
  type SearchChannelState,
  type SearchLane,
} from "./policy";
import { type SearchResponse, searchInputSchema } from "./protocol";

/**
 * Unified search gateway (design doc §5.3). Every business search of every
 * session shape goes through it; providers, credentials and fallback policy
 * are decided here from the committed database policy, never by the caller.
 */

/** Primary plus fallback must finish inside this budget. */
export const SEARCH_TOTAL_TIMEOUT_MS = 40_000;

const MAX_TOOL_CALL_ID_LENGTH = 128;

/** The channel whose implementation lives in a plugin that must be installed. */
const PLUGIN_BACKED_CHANNEL = "pi-web-access-mcp";

export type SearchGatewayDeps = {
  /** The adapter of a channel bound to its credential, or null when the implementation is unavailable. */
  adapterFor: (
    channel: SearchChannelRecord,
    credential: SearchCredential
  ) => SearchAdapter | null;
  /** Plugin access check; only called for the plugin-backed channel. */
  accessReady: (channel: SearchChannelRecord) => Promise<boolean>;
  loadPluginRefs: (ids: string[]) => Promise<ModelProviderPluginRecord[]>;
  /** Database errors propagate; the gateway reports `settings_unavailable`. */
  loadPolicy: () => Promise<SearchPolicySnapshot>;
  now: () => number;
  /** Best-effort metadata write; failures are logged, never surfaced. */
  record: (records: NewSearchCallRecord[]) => Promise<void>;
  resolveCredential: (
    channel: SearchChannelRecord,
    plugin?: ModelProviderPluginRecord
  ) => SearchCredential | null;
};

export type ParsedSearchInput = ReturnType<typeof parseSearchInput>;

/** One logical search. The input is untrusted until the gateway has parsed it. */
export type SearchExecutor = (
  input: unknown,
  signal?: AbortSignal,
  context?: { toolCallId?: string }
) => Promise<SearchResponse>;

export type ResolvedSearchChannel = SearchChannelState & {
  channel: SearchChannelRecord;
  /** Present only when the local credential check passed. */
  credential: SearchCredential | null;
};

// Failure factories live outside the catch clauses that use them: the caught
// errors can carry database, transport or credential details that must not be
// retained as a cause.
function settingsUnavailable(): SearchError {
  return new SearchError("settings_unavailable");
}

function unauthorized(): SearchError {
  return new SearchError("search_unauthorized");
}

function attemptFailure(error: unknown, attemptAborted: boolean): SearchError {
  if (isSearchError(error)) {
    return error;
  }
  return attemptAborted
    ? new SearchError("search_timeout")
    : new SearchError("provider_unavailable");
}

async function loadPolicy(
  deps: Pick<SearchGatewayDeps, "loadPolicy">
): Promise<SearchPolicySnapshot> {
  try {
    return await deps.loadPolicy();
  } catch {
    // The database is the only policy source: a failed read never falls back
    // to environment variables or a default provider.
    // biome-ignore lint/style/useErrorCause: database causes can name internal resources and are dropped on purpose
    throw settingsUnavailable();
  }
}

async function loadPluginRecords(
  deps: Pick<SearchGatewayDeps, "loadPluginRefs">,
  channels: SearchChannelRecord[]
): Promise<Map<string, ModelProviderPluginRecord>> {
  const ids = channels.flatMap((channel) =>
    channel.credentialSource === "model-plugin" && channel.credentialRef
      ? [channel.credentialRef]
      : []
  );
  if (ids.length === 0) {
    return new Map();
  }
  // A failed lookup leaves the referencing channels without a credential;
  // no other installation is substituted.
  const rows = await deps.loadPluginRefs(ids).catch(() => []);
  return new Map(rows.map((row) => [row.id, row]));
}

/**
 * Local "currently valid" check of every channel row, in policy order. Each
 * step only runs when the previous one passed, so credentials are not
 * decrypted for a channel that is already known to be unusable.
 */
export async function resolveSearchChannels(
  deps: Pick<
    SearchGatewayDeps,
    "accessReady" | "loadPluginRefs" | "resolveCredential"
  >,
  channels: SearchChannelRecord[]
): Promise<Map<string, ResolvedSearchChannel>> {
  const plugins = await loadPluginRecords(deps, channels);
  const resolved = await Promise.all(
    channels.map(async (channel) => {
      const usableSoFar = channel.enabled && hasCompleteStaticConfig(channel);
      const accessReady =
        usableSoFar &&
        (channel.id !== PLUGIN_BACKED_CHANNEL ||
          (await deps.accessReady(channel).catch(() => false)));
      const credential =
        usableSoFar && accessReady
          ? deps.resolveCredential(
              channel,
              channel.credentialRef
                ? plugins.get(channel.credentialRef)
                : undefined
            )
          : null;
      return [
        channel.id,
        {
          channel,
          credential,
          ...evaluateSearchChannel(channel, {
            accessReady,
            credentialAvailable: credential !== null,
          }),
        },
      ] as const;
    })
  );
  return new Map(resolved);
}

export function parseSearchInput(input: unknown) {
  const parsed = searchInputSchema.safeParse(input);
  if (!parsed.success) {
    throw new SearchError("search_invalid_input");
  }
  return parsed.data;
}

/**
 * Capability constraints are enforced before any external request
 * (design doc §5.2). They are input errors: the model must change the query,
 * so they never trigger the fallback.
 */
export function checkAdapterInput(
  adapter: SearchAdapter,
  args: ParsedSearchInput
): void {
  if ([...args.query].length > adapter.capabilities.maxQueryLength) {
    throw new SearchError("search_query_too_long", {
      limit: adapter.capabilities.maxQueryLength,
    });
  }
  // The plugin would expand an array-shaped query into unlimited parallel
  // queries, so the whole shape is rejected rather than parsed.
  if (
    adapter.capabilities.expandsBracketedQuery &&
    args.query.startsWith("[") &&
    args.query.endsWith("]")
  ) {
    throw new SearchError("search_invalid_input");
  }
}

/**
 * One adapter call under the attempt's own time budget. Every failure comes
 * back as a classified `SearchError`; adapter-specific errors never leave.
 */
export async function runSearchAdapter(
  adapter: SearchAdapter,
  args: ParsedSearchInput,
  credential: SearchCredential,
  deadline: AbortSignal
): Promise<SearchAdapterResult> {
  checkAdapterInput(adapter, args);
  const signal = AbortSignal.any([
    AbortSignal.timeout(adapter.capabilities.timeoutMs),
    deadline,
  ]);
  try {
    return await adapter.search({
      apiKey: credential.apiKey,
      limit: args.limit,
      query: args.query,
      recency: args.recency,
      signal,
    });
  } catch (error) {
    throw attemptFailure(error, signal.aborted);
  }
}

type CallRecordFields = {
  actualProvider?: string;
  durationMs: number;
  errorCode: string | null;
  externalRequests: number;
  resultCount: number;
  status: "failed" | "passed";
  toolCallId?: string;
};

/** A channel the gateway tries, or the placeholder of a primary that is not selected. */
type AttemptTarget =
  | ResolvedSearchChannel
  | {
      channel: null;
      credential: null;
      reason: SearchErrorCode;
      valid: false;
    };

function callRecord(
  scope: { lane: SearchLane; runId: string },
  channelId: SearchAdapterType | null,
  attempt: number,
  policyRevision: number,
  fields: CallRecordFields
): NewSearchCallRecord {
  return {
    actualProvider: fields.actualProvider ?? null,
    attempt,
    channelId,
    durationMs: fields.durationMs,
    errorCode: fields.errorCode,
    externalRequests: fields.externalRequests,
    lane: scope.lane,
    policyRevision,
    resultCount: fields.resultCount,
    runId: scope.runId,
    status: fields.status,
    toolCallId: fields.toolCallId?.slice(0, MAX_TOOL_CALL_ID_LENGTH),
  };
}

async function writeRecords(
  deps: Pick<SearchGatewayDeps, "record">,
  records: NewSearchCallRecord[]
): Promise<void> {
  if (records.length === 0) {
    return;
  }
  try {
    await deps.record(records);
  } catch {
    // Call records are metadata only; losing them never affects the search.
    console.warn("[search] failed to write call records");
  }
}

/**
 * Per-run gateway. Identity is bound by the host, never supplied by the
 * model. One logical call takes at most one attempt on the primary and one
 * on an explicitly configured, currently valid fallback.
 */
export function createSearchGateway(options: {
  authorize: () => Promise<void>;
  deps: SearchGatewayDeps;
  lane: SearchLane;
  runId: string;
  userId: string;
}): SearchExecutor {
  const { deps } = options;
  return async (input, signal, context = {}) => {
    signal?.throwIfAborted();
    const args = parseSearchInput(input);
    const { channels: policyChannels, settings } = await loadPolicy(deps);
    if (!settings?.enabled) {
      throw new SearchError("search_disabled");
    }
    signal?.throwIfAborted();
    // Authorization failures never degrade to another identity or channel.
    try {
      await options.authorize();
    } catch {
      // biome-ignore lint/style/useErrorCause: authorization causes can expose database or configuration details and are dropped on purpose
      throw unauthorized();
    }
    signal?.throwIfAborted();

    const channels = await resolveSearchChannels(deps, policyChannels);
    const primary = settings.primaryChannelId
      ? channels.get(settings.primaryChannelId)
      : undefined;
    const fallbackId = settings.fallbackEnabled
      ? settings.fallbackChannelId
      : null;
    // An enabled fallback only counts when it is another channel and valid now.
    const fallbackCandidate =
      fallbackId && fallbackId !== primary?.channel.id
        ? channels.get(fallbackId)
        : undefined;
    const fallback = fallbackCandidate?.valid ? fallbackCandidate : undefined;
    if (!primary?.valid && !fallback) {
      // Nothing can serve: report the primary's reason without taking admission.
      throw new SearchError(primary?.reason ?? "search_unconfigured");
    }

    // One logical call is one unit of the run budget and one admission. The
    // fallback attempt is part of the same call and takes neither again.
    reserveSearchRunBudget(options.runId, options.lane);
    const release = reserveSearchAdmission(options.userId);
    const startedAt = deps.now();
    const elapsed = () => Math.max(0, Math.round(deps.now() - startedAt));
    const records: NewSearchCallRecord[] = [];
    const deadline = AbortSignal.any([
      AbortSignal.timeout(SEARCH_TOTAL_TIMEOUT_MS),
      ...(signal ? [signal] : []),
    ]);
    // Attempt 1 is always the primary: when it is missing or fails its local
    // checks it is a failed attempt that makes no external request. Attempt 2
    // is the fallback.
    const attempts: AttemptTarget[] = [
      primary ?? {
        channel: null,
        credential: null,
        reason: "search_unconfigured",
        valid: false,
      },
      ...(fallback ? [fallback] : []),
    ];
    let policyRevision = settings.revision;
    let failure = new SearchError("search_unconfigured");
    try {
      for (const [index, initial] of attempts.entries()) {
        const recordFailure = (
          code: SearchErrorCode,
          fields: Pick<CallRecordFields, "durationMs" | "externalRequests">
        ) => {
          records.push(
            callRecord(
              options,
              initial.channel?.id ?? null,
              index + 1,
              policyRevision,
              {
                ...fields,
                errorCode: code,
                resultCount: 0,
                status: "failed",
                toolCallId: context.toolCallId,
              }
            )
          );
        };
        const { channel, credential } = initial;
        if (!channel || !initial.valid || !credential) {
          failure = new SearchError(initial.reason ?? "search_unconfigured");
          recordFailure(failure.code, { durationMs: 0, externalRequests: 0 });
          continue;
        }
        let active = { channel, credential };
        if (index > 0) {
          // Re-read before the fallback: a switch or fallback turned off
          // mid-call must stop it, and the fallback must still be valid.
          // Not attempted means the primary's failure is what the caller gets.
          const fresh = await loadPolicy(deps);
          const { channels: freshChannels, settings: current } = fresh;
          if (
            !current?.enabled ||
            !current.fallbackEnabled ||
            current.fallbackChannelId !== channel.id
          ) {
            throw failure;
          }
          const fallbackChannels = await resolveSearchChannels(
            deps,
            freshChannels
          );
          const revalidated = fallbackChannels.get(channel.id);
          if (
            !revalidated?.valid ||
            !revalidated.credential ||
            deadline.aborted
          ) {
            throw failure;
          }
          active = {
            channel: revalidated.channel,
            credential: revalidated.credential,
          };
          policyRevision = current.revision;
        }
        const adapter = deps.adapterFor(active.channel, active.credential);
        if (!adapter) {
          failure = new SearchError("search_unconfigured");
          recordFailure(failure.code, {
            durationMs: elapsed(),
            externalRequests: 0,
          });
          continue;
        }
        // Input errors are final and are not recorded as provider attempts.
        checkAdapterInput(adapter, args);
        try {
          const result = await runSearchAdapter(
            adapter,
            args,
            active.credential,
            deadline
          );
          records.push(
            callRecord(options, active.channel.id, index + 1, policyRevision, {
              actualProvider: result.provider,
              durationMs: elapsed(),
              errorCode: null,
              externalRequests: result.externalRequests,
              resultCount: result.results.length,
              status: "passed",
              toolCallId: context.toolCallId,
            })
          );
          return {
            channel: active.channel.id,
            provider: result.provider,
            recency: result.recency,
            results: result.results,
          };
        } catch (error) {
          // User cancellation ends the call at once.
          signal?.throwIfAborted();
          failure = attemptFailure(error, deadline.aborted);
          // A count the adapter cannot observe is recorded as its declared bound.
          recordFailure(failure.code, {
            durationMs: elapsed(),
            externalRequests: isSearchInputError(failure.code)
              ? 0
              : adapter.capabilities.maxExternalRequests,
          });
          if (!isFallbackEligible(failure.code)) {
            throw failure;
          }
        }
      }
      throw failure;
    } finally {
      release();
      await writeRecords(deps, records);
    }
  };
}
