// biome-ignore-all lint/suspicious/useAwait: Test doubles implement the gateway's async contracts without awaiting.
import "../../support/runtime-env";
import assert from "node:assert/strict";
import test from "node:test";
import { webSearchPrompt } from "@/lib/ai/web-tools";
import { isRunBoundTool } from "@/lib/runtime/protocol";
import { assembleWebSearch } from "@/lib/search/assembly";
import {
  getSearchCapability,
  loadSearchCapability,
  type SearchCapabilityView,
} from "@/lib/search/capability";
import { WEB_SEARCH_TOOL } from "@/lib/search/protocol";
import {
  WEB_SEARCH_HOST_TOOL_NAME,
  webAccessPrompt,
} from "@/lib/web-access/host-tool";
import {
  createSearchHarness,
  type SearchHarness,
  searchChannel,
  searchSettings,
} from "../../support/search-fixtures";

/**
 * Entry points never decide for themselves how a run gets
 * `platform_web_search`: they hand the unified capability view and the
 * session shape to assembleWebSearch. These tests pin that single rule.
 */

const IDENTITY = {
  chatId: "00000000-0000-0000-0000-0000000000cc",
  model: { id: "deepseek-flash", provider: "deepseek" },
  userId: "00000000-0000-4000-8000-0000000000aa",
};

const SHAPES = [
  { name: "lightweight", sandbox: false, workspaceDir: null },
  {
    name: "in-process execution",
    sandbox: false,
    workspaceDir: "/workspace/chat",
  },
  { name: "sandbox", sandbox: true, workspaceDir: "/workspace/chat" },
  // A deployment may route every run to the sandbox, workspace or not.
  { name: "all routing", sandbox: true, workspaceDir: null },
] as const;

async function capableView(): Promise<SearchCapabilityView> {
  const harness = createSearchHarness();
  const view = await loadSearchCapability(harness.deps);
  assert.equal(view.capable, true);
  assert.equal(view.status, "ready");
  return view;
}

const shapeOf = (value: unknown) =>
  JSON.parse(JSON.stringify(value)) as Record<string, unknown>;

test("a capable policy assembles exactly one search tool in every session shape", async () => {
  const capability = await capableView();
  const expected = {
    "all routing": { lane: "sandbox", transport: "bridge" },
    "in-process execution": { lane: "in-process", transport: "closure" },
    lightweight: { lane: "lightweight", transport: "closure" },
    sandbox: { lane: "sandbox", transport: "bridge" },
  };
  for (const { name, sandbox, workspaceDir } of SHAPES) {
    const assembled = assembleWebSearch({
      capability,
      ...IDENTITY,
      sandbox,
      workspaceDir,
    });
    assert.ok(assembled, name);
    assert.equal(assembled.transport, expected[name].transport, name);
    assert.equal(assembled.lane, expected[name].lane, name);
    assert.equal(assembled.tool.name, WEB_SEARCH_TOOL, name);
    assert.equal(assembled.tool.name, WEB_SEARCH_HOST_TOOL_NAME, name);
    if (assembled.transport === "bridge") {
      assert.equal(assembled.prompt, webAccessPrompt, name);
      assert.equal(
        isRunBoundTool(assembled.tool),
        false,
        `${name}: the bridge is mapped by name, there is nothing to bind`
      );
    } else {
      assert.equal(assembled.prompt, webSearchPrompt, name);
      assert.equal(isRunBoundTool(assembled.tool), true, name);
    }
  }
});

test("the bridge and the host closure offer the model the same tool", async () => {
  const capability = await capableView();
  const bridged = assembleWebSearch({
    capability,
    ...IDENTITY,
    sandbox: true,
    workspaceDir: null,
  });
  const closure = assembleWebSearch({
    capability,
    ...IDENTITY,
    sandbox: false,
    workspaceDir: null,
  });
  assert.ok(bridged && closure && isRunBoundTool(closure.tool));
  assert.ok(!isRunBoundTool(bridged.tool));
  const declaration = bridged.tool;
  const bound = closure.tool.bind({ runId: "run-shape" });
  assert.equal(bound.label, declaration.label);
  assert.deepEqual(shapeOf(bound.parameters), shapeOf(declaration.parameters));
});

test("nothing is assembled when search is not capable, whatever the session shape", async () => {
  const policies: [string, SearchHarness["policy"]][] = [
    [
      "disabled",
      {
        channels: [searchChannel()],
        settings: searchSettings({ enabled: false }),
      },
    ],
    ["unconfigured", { channels: [], settings: searchSettings() }],
  ];
  // One harness per policy: each view is read from its own policy snapshot.
  const views = await Promise.all(
    policies.map(async ([status, policy]) => {
      const view = await loadSearchCapability(
        createSearchHarness({ policy: structuredClone(policy) }).deps
      );
      assert.equal(view.capable, false, status);
      assert.equal(view.status, status);
      return [status, view] as [string, SearchCapabilityView];
    })
  );
  const unavailable = await getSearchCapability({
    ...createSearchHarness().deps,
    loadPolicy: async () => {
      throw new Error("database down");
    },
  });
  assert.equal(unavailable.status, "unavailable");
  const notCapable: [string, SearchCapabilityView][] = [
    ...views,
    ["unavailable", unavailable],
  ];

  for (const [status, capability] of notCapable) {
    for (const { name, sandbox, workspaceDir } of SHAPES) {
      assert.equal(
        assembleWebSearch({
          capability,
          ...IDENTITY,
          sandbox,
          workspaceDir,
        }),
        null,
        `${status} / ${name}`
      );
    }
  }
});
