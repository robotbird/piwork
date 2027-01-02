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
      filename: "周报.pdf",
      ref: fileA,
      type: "open",
    }
  );
}

test("single-file mode: opening another file replaces the current one; reopening the same file keeps its position", () => {
  const a = artifactPanelReducer(opened(), {
    type: "setView",
    view: { page: 6 },
  });
  assert.equal(a.current?.key, "file:a-pdf");
  const again = artifactPanelReducer(a, {
    contentType: "application/pdf",
    filename: "周报.pdf",
    ref: fileA,
    type: "open",
  });
  assert.equal(again.current?.view.page, 6, "同文件重复打开不重置位置");
  const b = artifactPanelReducer(again, {
    contentType: "application/vnd.sheet",
    filename: "预算.xlsx",
    ref: fileB,
    type: "open",
  });
  assert.equal(b.current?.key, "file:b-xlsx", "新文件替换当前文件");
  assert.deepEqual(
    b.views["file:a-pdf"],
    { page: 6 },
    "被替换文件的位置已保存"
  );
  // 切回 A：恢复上次位置
  const backToA = artifactPanelReducer(b, {
    contentType: "application/pdf",
    filename: "周报.pdf",
    ref: fileA,
    type: "open",
  });
  assert.deepEqual(backToA.current?.view, { page: 6 });
  assert.equal("file:a-pdf" in backToA.views, false);
});

test("close clears the panel; collapse keeps the current file", () => {
  const state = opened();
  const collapsed = artifactPanelReducer(state, { type: "collapse" });
  assert.equal(collapsed.collapsed, true);
  assert.equal(collapsed.current?.key, "file:a-pdf");
  assert.equal(
    artifactPanelReducer(collapsed, { type: "expand" }).collapsed,
    false
  );
  const closed = artifactPanelReducer(collapsed, { type: "close" });
  assert.equal(closed.current, null);
});

test("stale load results are dropped: only the latest requestId may commit", () => {
  const state = opened();
  const start1 = artifactPanelReducer(state, {
    requestId: 1,
    type: "loadStart",
  });
  assert.deepEqual(start1.load, { status: "loading" });
  const stale = artifactPanelReducer(start1, {
    code: "http",
    requestId: 0,
    status: "error",
    type: "loadEnd",
  });
  assert.deepEqual(stale.load, { status: "loading" });
  const fresh = artifactPanelReducer(start1, {
    requestId: 1,
    status: "loaded",
    type: "loadEnd",
  });
  assert.deepEqual(fresh.load, { status: "loaded" });
});

test("switching chat invalidates the previous session", () => {
  const state = opened();
  const switched = artifactPanelReducer(state, {
    chatId: "chat-2",
    type: "enter",
  });
  assert.equal(switched.chatId, "chat-2");
  assert.equal(switched.current, null);
  assert.deepEqual(switched.views, {});
  assert.equal(
    artifactPanelReducer(state, { chatId: "chat-1", type: "enter" }),
    state
  );
});
