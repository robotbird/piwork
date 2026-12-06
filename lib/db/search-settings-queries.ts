import "server-only";

import { and, asc, eq, inArray, lt, sql } from "drizzle-orm";
import { encryptPluginCredentials } from "../model-plugins/credentials";
import { getDb } from "./client";
import {
  type ModelProviderPluginRecord,
  modelProviderPlugin,
  type SearchAdapterType,
  type SearchChannelRecord,
  searchCallRecord,
  searchChannel,
  searchSettings,
} from "./schema";

const SETTINGS_ID = "default";
const CALL_RECORD_RETENTION_DAYS = 30;
const CALL_RECORD_PURGE_INTERVAL_MS = 60 * 60_000;

/** Raised when the saved revision no longer matches; the caller keeps its local draft. */
export class SearchSettingsConflictError extends Error {
  constructor(options?: ErrorOptions) {
    super("search-settings:revision-conflict", options);
    this.name = "SearchSettingsConflictError";
  }
}

export type SearchPolicySnapshot = {
  channels: SearchChannelRecord[];
  settings: {
    enabled: boolean;
    fallbackChannelId: string | null;
    fallbackEnabled: boolean;
    primaryChannelId: string | null;
    revision: number;
  } | null;
};

/** Database errors propagate: callers must treat a failed read as "search unavailable". */
export async function loadSearchPolicySnapshot(): Promise<SearchPolicySnapshot> {
  const db = getDb();
  const [settings] = await db
    .select({
      enabled: searchSettings.enabled,
      fallbackChannelId: searchSettings.fallbackChannelId,
      fallbackEnabled: searchSettings.fallbackEnabled,
      primaryChannelId: searchSettings.primaryChannelId,
      revision: searchSettings.revision,
    })
    .from(searchSettings)
    .where(eq(searchSettings.id, SETTINGS_ID))
    .limit(1);
  const channels = await db
    .select()
    .from(searchChannel)
    .orderBy(asc(searchChannel.id));
  return { channels, settings: settings ?? null };
}

/** Model plugin installations referenced by `model-plugin` credential sources. */
export async function loadSearchCredentialRefs(
  ids: readonly string[]
): Promise<ModelProviderPluginRecord[]> {
  if (ids.length === 0) {
    return [];
  }
  const rows = await getDb()
    .select()
    .from(modelProviderPlugin)
    .where(inArray(modelProviderPlugin.id, [...ids]));
  return rows;
}

export type SearchChannelCredentialSave =
  | { action: "clear" }
  | { action: "keep" }
  | { action: "replace"; apiKey: string };

export type SearchChannelSave = {
  credential: SearchChannelCredentialSave;
  credentialRef: string | null;
  credentialSource: "dedicated" | "model-plugin";
  enabled: boolean;
  id: SearchAdapterType;
  publicConfig: Record<string, unknown>;
};

export type SearchPolicySave = {
  channels: SearchChannelSave[];
  expectedRevision: number;
  settings: {
    enabled: boolean;
    fallbackChannelId: SearchAdapterType | null;
    fallbackEnabled: boolean;
    primaryChannelId: SearchAdapterType | null;
  };
  userId: string;
};

/**
 * Atomically replaces the policy and the listed channels. Validation of the
 * resulting configuration belongs to the caller; this only enforces the
 * revision check, credential handling and per-channel revision bookkeeping.
 */
export async function saveSearchPolicy(
  input: SearchPolicySave
): Promise<{ revision: number }> {
  const db = getDb();
  try {
    return await db.transaction(async (tx) => {
      const [current] = await tx
        .select({ revision: searchSettings.revision })
        .from(searchSettings)
        .where(eq(searchSettings.id, SETTINGS_ID))
        .for("update");
      const currentRevision = current?.revision ?? 0;
      if (currentRevision !== input.expectedRevision) {
        throw new SearchSettingsConflictError();
      }
      const existing = await tx.select().from(searchChannel);
      for (const draft of input.channels) {
        const prior = existing.find((row) => row.id === draft.id);
        const credentialChanged = draft.credential.action !== "keep";
        const next = {
          credentialRef: draft.credentialRef,
          credentialSource: draft.credentialSource,
          credentialVersion:
            (prior?.credentialVersion ?? 0) + (credentialChanged ? 1 : 0),
          enabled: draft.enabled,
          encryptedCredentials:
            draft.credential.action === "keep"
              ? (prior?.encryptedCredentials ?? null)
              : draft.credential.action === "clear"
                ? null
                : encryptPluginCredentials({ apiKey: draft.credential.apiKey }),
          id: draft.id,
          publicConfig: draft.publicConfig,
        };
        const configChanged =
          !prior ||
          credentialChanged ||
          prior.enabled !== next.enabled ||
          prior.credentialSource !== next.credentialSource ||
          prior.credentialRef !== next.credentialRef ||
          JSON.stringify(prior.publicConfig) !==
            JSON.stringify(next.publicConfig);
        const revision = (prior?.revision ?? 0) + (configChanged ? 1 : 0);
        // biome-ignore lint/performance/noAwaitInLoops: channel upserts share one transaction and must stay ordered
        await tx
          .insert(searchChannel)
          .values({ ...next, revision })
          .onConflictDoUpdate({
            set: { ...next, revision },
            target: searchChannel.id,
          });
      }
      const revision = currentRevision + 1;
      await tx
        .insert(searchSettings)
        .values({
          ...input.settings,
          id: SETTINGS_ID,
          revision,
          updatedBy: input.userId,
        })
        .onConflictDoUpdate({
          set: {
            ...input.settings,
            revision,
            updatedAt: sql`now()`,
            updatedBy: input.userId,
          },
          target: searchSettings.id,
        });
      return { revision };
    });
  } catch (error) {
    // Two concurrent first saves both observe revision 0; the losing insert is a conflict too.
    if (isUniqueViolation(error)) {
      // biome-ignore lint/style/useErrorCause: the original error is attached by the class constructor
      throw new SearchSettingsConflictError({ cause: error });
    }
    throw error;
  }
}

function isUniqueViolation(error: unknown): boolean {
  return (error as { code?: string } | undefined)?.code === "23505";
}

/**
 * Records a diagnostic only when the channel row still has the configuration
 * revision and the credential version it had when the test started; a result
 * that arrives after a save is discarded rather than attached to the newer
 * configuration. Returns false when the result is stale.
 *
 * `credentialVersion` is stored as the version of the credential that was
 * tested. For a dedicated credential it equals the row's version; for a
 * referenced model plugin it is derived from the installation, so a rotated
 * plugin key marks the diagnostic as outdated without a channel save.
 */
export async function recordSearchChannelTest(
  channelId: SearchAdapterType,
  tested: {
    /** The row's `credentialVersion` when the test started; guards the update. */
    channelCredentialVersion: number;
    /** Null when the diagnostic stopped before any credential was resolved. */
    credentialVersion: number | null;
    revision: number;
  },
  result: {
    durationMs: number;
    errorCode: string | null;
    status: "failed" | "passed";
  },
  testedAt = new Date()
): Promise<boolean> {
  const rows = await getDb()
    .update(searchChannel)
    .set({
      testDurationMs: result.durationMs,
      testErrorCode: result.errorCode,
      testedAt,
      testedCredentialVersion: tested.credentialVersion,
      testedRevision: tested.revision,
      testStatus: result.status,
    })
    .where(
      and(
        eq(searchChannel.id, channelId),
        eq(searchChannel.revision, tested.revision),
        eq(searchChannel.credentialVersion, tested.channelCredentialVersion)
      )
    )
    .returning({ id: searchChannel.id });
  return rows.length > 0;
}

/** When the policy was last saved; null before the first save. */
export async function loadSearchSettingsStamp(): Promise<{
  updatedAt: Date;
  updatedBy: string | null;
} | null> {
  const [row] = await getDb()
    .select({
      updatedAt: searchSettings.updatedAt,
      updatedBy: searchSettings.updatedBy,
    })
    .from(searchSettings)
    .where(eq(searchSettings.id, SETTINGS_ID))
    .limit(1);
  return row ?? null;
}

/** What an admin may see of an installation that can lend its credential. */
export type SearchCredentialRefOption = Pick<
  ModelProviderPluginRecord,
  | "credentialsConfigured"
  | "displayName"
  | "enabled"
  | "id"
  | "providerKey"
  | "updatedAt"
>;

/** Installations of one provider, the only ones a channel may reference. */
export function loadSearchCredentialRefOptions(
  providerKey: string
): Promise<SearchCredentialRefOption[]> {
  return getDb()
    .select({
      credentialsConfigured: modelProviderPlugin.credentialsConfigured,
      displayName: modelProviderPlugin.displayName,
      enabled: modelProviderPlugin.enabled,
      id: modelProviderPlugin.id,
      providerKey: modelProviderPlugin.providerKey,
      updatedAt: modelProviderPlugin.updatedAt,
    })
    .from(modelProviderPlugin)
    .where(eq(modelProviderPlugin.providerKey, providerKey))
    .orderBy(asc(modelProviderPlugin.displayName));
}

export type NewSearchCallRecord = typeof searchCallRecord.$inferInsert;

/** Best-effort call metadata. Purges expired records at most once per hour per process. */
export async function recordSearchCalls(
  records: NewSearchCallRecord[]
): Promise<void> {
  if (records.length === 0) {
    return;
  }
  const db = getDb();
  await db.insert(searchCallRecord).values(records);
  const shared = globalThis as typeof globalThis & {
    piworkSearchCallPurgeAt?: number;
  };
  const now = Date.now();
  if (
    now - (shared.piworkSearchCallPurgeAt ?? 0) <
    CALL_RECORD_PURGE_INTERVAL_MS
  ) {
    return;
  }
  shared.piworkSearchCallPurgeAt = now;
  const cutoff = new Date(now - CALL_RECORD_RETENTION_DAYS * 24 * 60 * 60_000);
  await db
    .delete(searchCallRecord)
    .where(lt(searchCallRecord.createdAt, cutoff));
}
