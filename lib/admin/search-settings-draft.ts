import type { SearchAdapterType } from "@/lib/search/adapter-types";
import type { SearchSettingsPatch } from "./search-settings-schema";
import type {
  SearchChannelView,
  SearchSettingsView,
} from "./search-settings-view";

/**
 * Draft of the admin form (design doc §4.3). Edits stay in the browser until
 * "save" submits the whole policy and every channel in one request. The
 * server remains the judge of the policy; nothing here decides validity.
 */

export type SearchChannelDraft = {
  /** An explicit intent to remove the saved key; an empty input never clears it. */
  clearCredential: boolean;
  credentialRef: string | null;
  credentialSource: "dedicated" | "model-plugin";
  enabled: boolean;
  /** Plugin channel: package identity, empty for the default. */
  packageName: string;
  /** Plugin channel: the pinned provider, empty while not selected. */
  provider: string;
  /** A new key; empty keeps the saved one. It is never prefilled. */
  replacement: string;
};

export type SearchSettingsDraft = {
  channels: Record<SearchAdapterType, SearchChannelDraft>;
  enabled: boolean;
  fallbackChannelId: SearchAdapterType | "";
  fallbackEnabled: boolean;
  primaryChannelId: SearchAdapterType | "";
};

type ChannelSave = SearchSettingsPatch["channels"][number];

/** The only public configuration fields: the plugin channel's provider and package. */
function publicConfigOf(
  id: SearchAdapterType,
  config: { package?: string; provider?: string }
): Record<string, unknown> {
  if (id !== "pi-web-access-mcp") {
    return {};
  }
  return {
    ...(config.provider ? { provider: config.provider } : {}),
    ...(config.package ? { package: config.package } : {}),
  };
}

export function draftFromView(view: SearchSettingsView): SearchSettingsDraft {
  const entries = view.channels.map((channel) => [
    channel.id,
    {
      clearCredential: false,
      credentialRef: channel.credential.ref,
      credentialSource: channel.credential.source,
      enabled: channel.enabled,
      packageName: channel.publicConfig.package ?? "",
      provider: channel.publicConfig.provider ?? "",
      replacement: "",
    },
  ]);
  return {
    channels: Object.fromEntries(entries) as SearchSettingsDraft["channels"],
    enabled: view.policy?.enabled ?? false,
    fallbackChannelId: view.policy?.fallbackChannelId ?? "",
    fallbackEnabled: view.policy?.fallbackEnabled ?? false,
    primaryChannelId: view.policy?.primaryChannelId ?? "",
  };
}

function channelSave(
  saved: SearchChannelView,
  edit: SearchChannelDraft
): ChannelSave {
  // Only a dedicated credential can be replaced or cleared; a referenced
  // installation lends its own key, and a dedicated source has no reference.
  const dedicated = edit.credentialSource === "dedicated";
  const credential: ChannelSave["credential"] =
    dedicated && edit.replacement
      ? { action: "replace", apiKey: edit.replacement }
      : dedicated && edit.clearCredential
        ? { action: "clear" }
        : { action: "keep" };
  return {
    credential,
    credentialRef: dedicated ? null : edit.credentialRef,
    credentialSource: edit.credentialSource,
    enabled: edit.enabled,
    id: saved.id,
    publicConfig: publicConfigOf(saved.id, {
      package: edit.packageName,
      provider: edit.provider,
    }),
  };
}

const sameJson = (left: unknown, right: unknown) =>
  JSON.stringify(left) === JSON.stringify(right);

/** Whether the draft of one channel differs from what is saved. */
export function isSearchChannelDirty(
  saved: SearchChannelView,
  edit: SearchChannelDraft
): boolean {
  const next = channelSave(saved, edit);
  return (
    next.credential.action !== "keep" ||
    next.credentialRef !== saved.credential.ref ||
    next.credentialSource !== saved.credential.source ||
    next.enabled !== saved.enabled ||
    !sameJson(next.publicConfig, publicConfigOf(saved.id, saved.publicConfig))
  );
}

/**
 * The request that saves the draft, or null when nothing changed. Every
 * channel is sent so that a channel an administrator never touched gets its
 * row with the first save; an unchanged one keeps its revision on the server.
 * `base` is the view the draft was started from, so its revision is what the
 * save expects: an edit made elsewhere in the meantime is a conflict, never
 * something this draft silently overwrites.
 */
export function buildSearchSettingsPatch(
  base: SearchSettingsView,
  draft: SearchSettingsDraft
): SearchSettingsPatch | null {
  const settings: SearchSettingsPatch["settings"] = {
    enabled: draft.enabled,
    fallbackChannelId: draft.fallbackChannelId || null,
    fallbackEnabled: draft.fallbackEnabled,
    primaryChannelId: draft.primaryChannelId || null,
  };
  // Before the first save the effective policy is the default one: switched
  // off, nothing selected. A draft that still matches it asks for nothing.
  const saved = base.policy ?? {
    enabled: false,
    fallbackChannelId: null,
    fallbackEnabled: false,
    primaryChannelId: null,
  };
  const policyChanged =
    saved.enabled !== settings.enabled ||
    saved.fallbackChannelId !== settings.fallbackChannelId ||
    saved.fallbackEnabled !== settings.fallbackEnabled ||
    saved.primaryChannelId !== settings.primaryChannelId;
  if (
    !policyChanged &&
    !base.channels.some((c) => isSearchChannelDirty(c, draft.channels[c.id]))
  ) {
    return null;
  }
  return {
    channels: base.channels.map((channel) =>
      channelSave(channel, draft.channels[channel.id])
    ),
    expectedRevision: base.revision,
    settings,
  };
}
