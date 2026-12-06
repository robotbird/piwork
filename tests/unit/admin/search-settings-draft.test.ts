import assert from "node:assert/strict";
import test from "node:test";
import {
  buildSearchSettingsPatch,
  draftFromView,
  isSearchChannelDirty,
  type SearchChannelDraft,
  type SearchSettingsDraft,
} from "@/lib/admin/search-settings-draft";
import { searchSettingsPatchSchema } from "@/lib/admin/search-settings-schema";
import {
  type SearchChannelView,
  type SearchSettingsView,
  searchSettingsViewSchema,
} from "@/lib/admin/search-settings-view";

/**
 * The draft of the admin form (design doc §4.3): what the browser holds
 * before "save", and the one request that saves it.
 */

const PLUGIN_ID = "00000000-0000-4000-8000-0000000000b1";
const CAPABILITIES = {
  expandsBracketedQuery: false,
  hasPublishedDates: true,
  internalRetry: "none",
  maxExternalRequests: 1,
  maxQueryLength: 500,
  recency: "strict",
  timeoutMs: 12_000,
} as const;

type ChannelId = keyof SearchSettingsDraft["channels"];

function channel(overrides: Partial<SearchChannelView>): SearchChannelView {
  return {
    access: "ready",
    capabilities: CAPABILITIES,
    credential: { ref: null, source: "dedicated", status: "missing" },
    diagnostic: {
      durationMs: null,
      errorCode: null,
      status: "untested",
      testedAt: null,
    },
    enabled: false,
    id: "tavily",
    providers: [],
    publicConfig: {},
    reason: "channel_disabled",
    revision: 0,
    valid: false,
    ...overrides,
  };
}

const VIEW: SearchSettingsView = {
  channels: [
    channel({
      credential: { ref: null, source: "dedicated", status: "configured" },
      enabled: true,
      id: "deepseek",
      reason: null,
      revision: 2,
      valid: true,
    }),
    channel({ id: "tavily" }),
    channel({
      access: "incomplete",
      id: "pi-web-access-mcp",
      providers: ["brave", "deepseek", "exa", "tavily"],
    }),
  ],
  credentialRefs: [
    {
      credentialsConfigured: true,
      displayName: "DeepSeek",
      enabled: true,
      id: PLUGIN_ID,
    },
  ],
  policy: {
    enabled: true,
    fallbackChannelId: null,
    fallbackEnabled: false,
    primaryChannelId: "deepseek",
  },
  revision: 3,
  status: "ready",
  updatedAt: "2026-12-01T00:00:00.000Z",
};

function withChannel(
  draft: SearchSettingsDraft,
  id: ChannelId,
  change: Partial<SearchChannelDraft>
): SearchSettingsDraft {
  return {
    ...draft,
    channels: { ...draft.channels, [id]: { ...draft.channels[id], ...change } },
  };
}

/** The request of a changed draft, checked against the contract the API parses. */
function patchOf(draft: SearchSettingsDraft, base: SearchSettingsView = VIEW) {
  const patch = buildSearchSettingsPatch(base, draft);
  assert.ok(patch, "the draft changes something");
  return searchSettingsPatchSchema.parse(patch);
}

test("the fixture is a view the admin page would accept", () => {
  assert.equal(searchSettingsViewSchema.safeParse(VIEW).success, true);
});

test("a draft starts from the saved view and asks for nothing until something changes", () => {
  const draft = draftFromView(VIEW);
  assert.equal(draft.enabled, true);
  assert.equal(draft.primaryChannelId, "deepseek");
  assert.equal(draft.fallbackEnabled, false);
  assert.equal(draft.fallbackChannelId, "");
  assert.deepEqual(Object.keys(draft.channels).sort(), [
    "deepseek",
    "pi-web-access-mcp",
    "tavily",
  ]);
  assert.equal(draft.channels.deepseek.enabled, true);
  assert.equal(draft.channels.deepseek.credentialSource, "dedicated");
  // A key is never sent back to the browser, so a draft never starts with one.
  for (const entry of Object.values(draft.channels)) {
    assert.equal(entry.replacement, "");
    assert.equal(entry.clearCredential, false);
  }
  assert.equal(buildSearchSettingsPatch(VIEW, draft), null);
});

test("editing the policy is one request with every channel and the revision it started from", () => {
  const draft = draftFromView(VIEW);
  const patch = patchOf({
    ...draft,
    fallbackChannelId: "tavily",
    fallbackEnabled: true,
  });
  assert.deepEqual(patch.settings, {
    enabled: true,
    fallbackChannelId: "tavily",
    fallbackEnabled: true,
    primaryChannelId: "deepseek",
  });
  assert.equal(patch.expectedRevision, 3);
  // Every channel travels with every save, so a channel nobody touched gets
  // its row with the first one and can be tested.
  assert.deepEqual(
    patch.channels.map((saved) => [saved.id, saved.credential.action]),
    [
      ["deepseek", "keep"],
      ["tavily", "keep"],
      ["pi-web-access-mcp", "keep"],
    ]
  );
  // An unchanged channel repeats exactly what is saved.
  assert.deepEqual(patch.channels[1], {
    credential: { action: "keep" },
    credentialRef: null,
    credentialSource: "dedicated",
    enabled: false,
    id: "tavily",
    publicConfig: {},
  });
});

test("an edit to one channel travels with it; the others stay as saved and are not dirty", () => {
  const draft = withChannel(draftFromView(VIEW), "tavily", { enabled: true });
  const patch = patchOf(draft);
  assert.deepEqual(
    patch.channels.map((saved) => saved.enabled),
    [true, true, false]
  );
  const [deepseek, tavily] = VIEW.channels;
  assert.ok(deepseek && tavily);
  assert.equal(isSearchChannelDirty(tavily, draft.channels.tavily), true);
  assert.equal(isSearchChannelDirty(deepseek, draft.channels.deepseek), false);
  // Saving a channel unchanged leaves its revision alone on the server.
  assert.equal(
    isSearchChannelDirty(deepseek, draftFromView(VIEW).channels.deepseek),
    false
  );
});

test("credential intents are explicit: an empty box keeps, text replaces, only the flag clears", () => {
  const base = draftFromView(VIEW);
  // An empty key box is not a change, whether or not a key is saved.
  assert.equal(
    buildSearchSettingsPatch(
      VIEW,
      withChannel(
        withChannel(base, "tavily", { replacement: "" }),
        "deepseek",
        {
          replacement: "",
        }
      )
    ),
    null
  );

  const replaced = patchOf(
    withChannel(base, "tavily", { replacement: "tvly-new" })
  );
  assert.deepEqual(replaced.channels[1]?.credential, {
    action: "replace",
    apiKey: "tvly-new",
  });

  const cleared = patchOf(
    withChannel(base, "deepseek", { clearCredential: true })
  );
  assert.deepEqual(cleared.channels[0]?.credential, { action: "clear" });

  // Typed text is the stronger intent if a clear was still pending.
  const both = patchOf(
    withChannel(base, "deepseek", {
      clearCredential: true,
      replacement: "sk-new",
    })
  );
  assert.deepEqual(both.channels[0]?.credential, {
    action: "replace",
    apiKey: "sk-new",
  });
});

test("the source decides what is sent: a reference belongs to a reused model credential only", () => {
  const base = draftFromView(VIEW);
  const reused = patchOf(
    withChannel(base, "deepseek", {
      credentialRef: PLUGIN_ID,
      credentialSource: "model-plugin",
    })
  );
  assert.equal(reused.channels[0]?.credentialRef, PLUGIN_ID);
  assert.equal(reused.channels[0]?.credentialSource, "model-plugin");

  // A dedicated source never carries a reference, whatever the draft holds.
  const dedicated = patchOf(
    withChannel(base, "deepseek", {
      credentialRef: PLUGIN_ID,
      credentialSource: "dedicated",
      replacement: "sk-dedicated",
    })
  );
  assert.equal(dedicated.channels[0]?.credentialRef, null);

  // A referenced installation lends its own key: nothing is replaced or cleared.
  const borrowed = patchOf(
    withChannel(base, "deepseek", {
      clearCredential: true,
      credentialRef: PLUGIN_ID,
      credentialSource: "model-plugin",
      replacement: "sk-ignored",
    })
  );
  assert.deepEqual(borrowed.channels[0]?.credential, { action: "keep" });
});

test("the plugin channel sends only a pinned provider and a package, never empty values", () => {
  const base = draftFromView(VIEW);
  const pinned = patchOf(
    withChannel(base, "pi-web-access-mcp", { provider: "brave" })
  );
  assert.deepEqual(pinned.channels[2]?.publicConfig, { provider: "brave" });

  const both = patchOf(
    withChannel(base, "pi-web-access-mcp", {
      packageName: "pi-web-access",
      provider: "tavily",
    })
  );
  assert.deepEqual(both.channels[2]?.publicConfig, {
    package: "pi-web-access",
    provider: "tavily",
  });

  // Key order is irrelevant: the same saved configuration is not a change.
  const saved: SearchSettingsView = {
    ...VIEW,
    channels: [
      VIEW.channels[0] as SearchChannelView,
      VIEW.channels[1] as SearchChannelView,
      channel({
        id: "pi-web-access-mcp",
        providers: ["brave", "deepseek", "exa", "tavily"],
        publicConfig: { package: "pi-web-access", provider: "tavily" },
      }),
    ],
  };
  const draft = draftFromView(saved);
  assert.equal(
    isSearchChannelDirty(
      saved.channels[2] as SearchChannelView,
      draft.channels["pi-web-access-mcp"]
    ),
    false
  );
  assert.equal(buildSearchSettingsPatch(saved, draft), null);
});

test("a never-saved view yields the first save: revision 0 and a policy built from defaults", () => {
  const empty: SearchSettingsView = {
    ...VIEW,
    channels: VIEW.channels.map((row) =>
      channel({
        ...row,
        credential: { ref: null, source: "dedicated", status: "missing" },
        enabled: false,
        reason: "channel_disabled",
        revision: 0,
        valid: false,
      })
    ),
    policy: null,
    revision: 0,
    status: "disabled",
    updatedAt: null,
  };
  const draft = draftFromView(empty);
  assert.equal(draft.enabled, false);
  assert.equal(draft.primaryChannelId, "");
  // A form that was never saved is not dirty just because no policy exists.
  assert.equal(buildSearchSettingsPatch(empty, draft), null);
  const patch = patchOf(
    withChannel(
      { ...draft, enabled: true, primaryChannelId: "deepseek" },
      "deepseek",
      { enabled: true, replacement: "sk-first" }
    ),
    empty
  );
  assert.equal(patch.expectedRevision, 0);
  assert.deepEqual(patch.settings, {
    enabled: true,
    fallbackChannelId: null,
    fallbackEnabled: false,
    primaryChannelId: "deepseek",
  });
  assert.deepEqual(patch.channels[0]?.credential, {
    action: "replace",
    apiKey: "sk-first",
  });
});

test("the request expects the revision of the view the draft started from", () => {
  const draft = draftFromView(VIEW);
  const movedOn: SearchSettingsView = { ...VIEW, revision: 4 };
  // The page may have refreshed its view; the draft still speaks for revision
  // 3, so the server reports a conflict instead of being overwritten.
  assert.equal(buildSearchSettingsPatch(VIEW, draft), null);
  assert.equal(patchOf({ ...draft, enabled: false }, VIEW).expectedRevision, 3);
  assert.equal(
    patchOf({ ...draft, enabled: false }, movedOn).expectedRevision,
    4
  );
});
