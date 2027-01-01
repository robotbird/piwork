import assert from "node:assert/strict";
import test from "node:test";
import {
  type ArtifactPanelState,
  artifactPanelReducer,
  initialArtifactPanelState,
} from "../../../lib/artifact-viewers/panel-state";

const fileA = { id: "a-pdf", kind: "file" } as const;
const fileB = { id: "b-xlsx", kind: "file" } as const;

function opened(): ArtifactPanelState {
  return artifactPanelReducer(
    { ...initialArtifactPanelState, chatId: "chat-1" },
    {
      contentType: "application/pdf",
      filename: "周报.pptx",
      ref: fileA,
      type: "open",
    }
  );
}

test("opening the same file twice activates the existing tab instead of duplicating it", () => {
  const once = opened();
  const twice = artifactPanelReducer(once, {
    contentType: "application/pdf",
    filename: "周报.pptx",
    ref: fileA,
    type: "open",
  });
  assert.equal(twice.tabs.length, 1);
  assert.equal(twice.activeKey, once.activeKey);
});

test("closing the active tab picks the right neighbour, then the left; the last tab closes the panel", () => {
  const two = artifactPanelReducer(opened(), {
    contentType: "application/vnd.sheet",
    filename: "预算.xlsx",
    ref: fileB,
    type: "open",
  });
  assert.equal(two.activeKey, "file:b-xlsx");
  const closedB = artifactPanelReducer(two, {
    key: "file:b-xlsx",
    type: "closeTab",
  });
  // 右邻不存在 → 回到左邻 A
  assert.equal(closedB.activeKey, "file:a-pdf");
  const closedA = artifactPanelReducer(closedB, {
    key: "file:a-pdf",
    type: "closeTab",
  });
  assert.equal(closedA.tabs.length, 0);
  assert.equal(closedA.activeKey, null);
});

test("stale load results are dropped: A → B → A keeps only the latest A request", () => {
  const state = artifactPanelReducer(
    { ...initialArtifactPanelState, chatId: "c" },
    { contentType: "text/plain", filename: "a.txt", ref: fileA, type: "open" }
  );
  const start1 = artifactPanelReducer(state, {
    key: "file:a-pdf",
    requestId: 1,
    type: "loadStart",
  });
  assert.deepEqual(start1.load, { status: "loading" });
  // 迟到的旧结果（requestId 不匹配）被丢弃
  const stale = artifactPanelReducer(start1, {
    code: "http",
    key: "file:a-pdf",
    requestId: 0,
    status: "error",
    type: "loadEnd",
  });
  assert.deepEqual(stale.load, { status: "loading" });
  const fresh = artifactPanelReducer(start1, {
    key: "file:a-pdf",
    requestId: 1,
    status: "loaded",
    type: "loadEnd",
  });
  assert.deepEqual(fresh.load, { status: "loaded" });
});

test("switching chat invalidates the previous session's tabs", () => {
  const state = opened();
  const switched = artifactPanelReducer(state, {
    chatId: "chat-2",
    type: "enter",
  });
  assert.equal(switched.chatId, "chat-2");
  assert.equal(switched.tabs.length, 0);
  assert.equal(switched.activeKey, null);
  // 同一会话重复 enter 不清空
  assert.equal(
    artifactPanelReducer(state, { chatId: "chat-1", type: "enter" }),
    state
  );
});

test("view snapshots are per tab and collapse keeps tabs", () => {
  const state = opened();
  const withView = artifactPanelReducer(state, {
    key: "file:a-pdf",
    type: "setView",
    view: { page: 6, zoom: 1.5 },
  });
  assert.deepEqual(withView.tabs[0].view, { page: 6, zoom: 1.5 });
  const collapsed = artifactPanelReducer(withView, { type: "collapse" });
  assert.equal(collapsed.collapsed, true);
  assert.equal(collapsed.tabs.length, 1);
  assert.equal(
    artifactPanelReducer(collapsed, { type: "expand" }).collapsed,
    false
  );
});
