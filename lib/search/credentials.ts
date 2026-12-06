import "server-only";

import { createHash } from "node:crypto";
import type {
  ModelProviderPluginRecord,
  SearchChannelRecord,
} from "@/lib/db/schema";
import { decryptPluginCredentials } from "@/lib/model-plugins/credentials";

/**
 * Channel credential resolution. Policy and credentials are never cached
 * (design doc §5.5): every call reads the row and decrypts, so a rotated key
 * is used by the next call. Resolved keys are returned to the gateway only;
 * they never reach tool results, call records or logs.
 */

export type SearchCredential = {
  apiKey: string;
  /** Changes whenever the underlying secret changes. */
  version: number;
};

export type SearchCredentialStatus =
  | "configured"
  | "missing"
  | "reference_invalid"
  | "undecryptable";

/**
 * The channel row does not change when the referenced installation rotates
 * its key, so the version is derived from the installation identity and its
 * update time. Stored diagnostics then show "配置已变更" after a rotation.
 */
function pluginCredentialVersion(plugin: ModelProviderPluginRecord): number {
  const digest = createHash("sha256")
    .update(`${plugin.id}:${plugin.updatedAt.getTime()}`)
    .digest();
  return digest.readInt32LE(0) & 0x7f_ff_ff_ff;
}

function nonEmpty(value: unknown): string | null {
  return typeof value === "string" && value.trim() ? value.trim() : null;
}

/**
 * Only an enabled DeepSeek installation can lend its credential, and only to
 * the channel that names it explicitly. Nothing is matched by credential
 * shape and no other installation is picked up.
 */
function referencedPluginApiKey(
  channel: SearchChannelRecord,
  plugin: ModelProviderPluginRecord | undefined
): string | null {
  if (
    channel.id !== "deepseek" ||
    channel.credentialRef === null ||
    plugin?.id !== channel.credentialRef ||
    plugin.providerKey !== "deepseek" ||
    !plugin.enabled ||
    !plugin.credentialsConfigured
  ) {
    return null;
  }
  try {
    return nonEmpty(
      decryptPluginCredentials(plugin.encryptedCredentials).api_key
    );
  } catch {
    return null;
  }
}

function dedicatedApiKey(channel: SearchChannelRecord): {
  apiKey: string | null;
  decryptable: boolean;
} {
  if (channel.encryptedCredentials === null) {
    return { apiKey: null, decryptable: true };
  }
  try {
    return {
      apiKey: nonEmpty(
        decryptPluginCredentials(channel.encryptedCredentials).apiKey
      ),
      decryptable: true,
    };
  } catch {
    return { apiKey: null, decryptable: false };
  }
}

/** The channel's key, or null when no usable credential exists locally. */
export function resolveSearchCredential(
  channel: SearchChannelRecord,
  plugin?: ModelProviderPluginRecord
): SearchCredential | null {
  if (channel.credentialSource === "model-plugin") {
    const apiKey = referencedPluginApiKey(channel, plugin);
    return apiKey && plugin
      ? { apiKey, version: pluginCredentialVersion(plugin) }
      : null;
  }
  const { apiKey } = dedicatedApiKey(channel);
  return apiKey ? { apiKey, version: channel.credentialVersion } : null;
}

/** Credential dimension of the admin status view; never includes the key. */
export function searchCredentialStatus(
  channel: SearchChannelRecord,
  plugin?: ModelProviderPluginRecord
): SearchCredentialStatus {
  if (channel.credentialSource === "model-plugin") {
    if (channel.credentialRef === null) {
      return "missing";
    }
    return referencedPluginApiKey(channel, plugin)
      ? "configured"
      : "reference_invalid";
  }
  const { apiKey, decryptable } = dedicatedApiKey(channel);
  if (apiKey) {
    return "configured";
  }
  return decryptable ? "missing" : "undecryptable";
}
