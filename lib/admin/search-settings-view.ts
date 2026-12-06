import { z } from "zod";
import { SEARCH_ADAPTER_TYPES } from "@/lib/search/adapter-types";

/**
 * Response contracts of the search settings API: the service produces them
 * and the admin page parses them, so both share this file. It is a leaf next
 * to zod on purpose; it must load in the browser without the database schema
 * or any server module.
 */

const adapterTypeSchema = z.enum(SEARCH_ADAPTER_TYPES);

export type SearchChannelTestResult = z.infer<
  typeof searchChannelTestResultSchema
>;

/** Response of one diagnostic; the result body of the search never leaves the server. */
export const searchChannelTestResultSchema = z.object({
  /** False when the channel changed during the test, so the result was not recorded. */
  applied: z.boolean(),
  /** Revision of the channel row that was tested. */
  channelRevision: z.number().int().min(0),
  durationMs: z.number().int().min(0),
  /** Classified error code; never a provider body. */
  errorCode: z.string().nullable(),
  /** Provider that served the diagnostic, as far as the adapter can confirm. */
  provider: z.string().nullable(),
  status: z.enum(["failed", "passed"]),
});

const capabilitiesSchema = z.object({
  expandsBracketedQuery: z.boolean(),
  hasPublishedDates: z.boolean(),
  internalRetry: z.enum(["none", "rate_limited_once"]),
  maxExternalRequests: z.number().int().positive(),
  maxQueryLength: z.number().int().positive(),
  recency: z.enum(["approximate", "strict", "unsupported"]),
  timeoutMs: z.number().int().positive(),
});

export type SearchChannelView = z.infer<typeof searchChannelViewSchema>;

/** One channel of the admin view: three status dimensions, kept apart (design doc §4.4). */
export const searchChannelViewSchema = z.object({
  /** Availability of the channel's implementation. */
  access: z.enum(["incomplete", "not_installed", "ready"]),
  /** Read-only limits of the adapter; they do not change with a diagnostic. */
  capabilities: capabilitiesSchema,
  credential: z.object({
    /** Installation that lends its credential, for a `model-plugin` source. */
    ref: z.string().nullable(),
    source: z.enum(["dedicated", "model-plugin"]),
    status: z.enum([
      "configured",
      "missing",
      "reference_invalid",
      "undecryptable",
    ]),
  }),
  diagnostic: z.object({
    durationMs: z.number().int().min(0).nullable(),
    /** Classified error code of the latest diagnostic; never a provider body. */
    errorCode: z.string().nullable(),
    /** `changed`: the configuration or the credential changed since the test. */
    status: z.enum(["changed", "failed", "passed", "untested"]),
    testedAt: z.string().nullable(),
  }),
  enabled: z.boolean(),
  id: adapterTypeSchema,
  /** Values the pinned provider may take; empty for the direct channels. */
  providers: z.array(z.string()),
  /** The pinned provider and package of the plugin channel; nothing else. */
  publicConfig: z.object({
    package: z.string().optional(),
    provider: z.string().optional(),
  }),
  /** First failing check of the local "currently valid" rule; null when valid. */
  reason: z.string().nullable(),
  revision: z.number().int().min(0),
  valid: z.boolean(),
});

const policySchema = z.object({
  enabled: z.boolean(),
  fallbackChannelId: adapterTypeSchema.nullable(),
  fallbackEnabled: z.boolean(),
  primaryChannelId: adapterTypeSchema.nullable(),
});

export type SearchSettingsView = z.infer<typeof searchSettingsViewSchema>;

/** The admin view: no key, no ciphertext, no provider response. */
export const searchSettingsViewSchema = z.object({
  /** One row per adapter type, whether or not it was ever saved. */
  channels: z
    .array(searchChannelViewSchema)
    .length(SEARCH_ADAPTER_TYPES.length),
  /** Installations an admin may reference for a channel credential. */
  credentialRefs: z.array(
    z.object({
      credentialsConfigured: z.boolean(),
      displayName: z.string(),
      enabled: z.boolean(),
      id: z.string(),
    })
  ),
  /** Null until the first save. */
  policy: policySchema.nullable(),
  revision: z.number().int().min(0),
  /** `needs_attention`: switched on but the primary is not valid. */
  status: z.enum(["disabled", "needs_attention", "ready"]),
  updatedAt: z.string().nullable(),
});
