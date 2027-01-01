import type { ViewerViewState } from "@piwork/artifact-viewer-sdk";
import { type FileRef, fileRefKey } from "./source";

/**
 * 文件预览面板的纯状态机（设计文档 §3.1）。
 *
 * - tabs[] 以规范化文件引用去重；每个 Tab 保存小型阅读快照（view）。
 * - activeKey 指向其中一个 Tab；collapsed 只控制可见性，不销毁 Tab。
 * - 一次只允许一个活动加载：requestId；只有 (key, requestId) 仍匹配的
 *   操作可以提交结果，覆盖 A→B→A 竞态。
 * - 切换会话同步失效旧状态；不持久化。
 *
 * 不依赖 React，便于在 node:test 中验证竞态与关闭规则。
 */

export type ArtifactTab = {
  key: string;
  ref: FileRef;
  filename: string;
  contentType: string;
  size?: number;
  downloadUrl?: string;
  messageId?: string;
  viewerId?: string;
  /** 阅读位置快照（仅标量字段） */
  view: ViewerViewState;
};

export type ArtifactLoadState =
  | { status: "error"; code: string }
  | { status: "idle" }
  | { status: "loaded" }
  | { status: "loading" };

export type ArtifactPanelState = {
  chatId: string | null;
  tabs: ArtifactTab[];
  activeKey: string | null;
  collapsed: boolean;
  load: ArtifactLoadState;
  /** 当前活动加载的 requestId；提交结果时必须匹配 */
  requestId: number;
  /** 宿主兜底：无查看器 / 超限 */
  unsupported?: "no-viewer" | "too-large";
};

export type ArtifactPanelAction =
  | { chatId: string; type: "enter" }
  | {
      ref: FileRef;
      filename: string;
      contentType: string;
      size?: number;
      downloadUrl?: string;
      messageId?: string;
      type: "open";
    }
  | { key: string; type: "select" }
  | { type: "collapse" }
  | { type: "expand" }
  | { type: "closeAll" }
  | { key: string; type: "closeTab" }
  | { key: string; view: ViewerViewState; type: "setView" }
  | {
      key: string;
      viewerId: string | undefined;
      unsupported?: "no-viewer" | "too-large";
      type: "resolved";
    }
  | { requestId: number; key: string; type: "loadStart" }
  | {
      requestId: number;
      key: string;
      status: "error";
      code: string;
      type: "loadEnd";
    }
  | { requestId: number; key: string; status: "loaded"; type: "loadEnd" }
  | { keys: string[]; type: "prune" }
  | { type: "reset" };

export const initialArtifactPanelState: ArtifactPanelState = {
  activeKey: null,
  chatId: null,
  collapsed: false,
  load: { status: "idle" },
  requestId: 0,
  tabs: [],
};

function neighborKey(tabs: ArtifactTab[], key: string) {
  const index = tabs.findIndex((tab) => tab.key === key);
  const next = tabs[index + 1] ?? tabs[index - 1];
  return next?.key ?? null;
}

export function artifactPanelReducer(
  state: ArtifactPanelState,
  action: ArtifactPanelAction
): ArtifactPanelState {
  switch (action.type) {
    case "enter":
      // 切换会话：同步丢弃上一会话的全部状态
      return state.chatId === action.chatId
        ? state
        : { ...initialArtifactPanelState, chatId: action.chatId };
    case "reset":
      return { ...initialArtifactPanelState, chatId: state.chatId };
    case "open": {
      const key = fileRefKey(action.ref);
      if (key === "") {
        return state;
      }
      const existing = state.tabs.find((tab) => tab.key === key);
      if (existing) {
        // 同一文件再次打开：只激活，不重置阅读位置
        return {
          ...state,
          activeKey: key,
          collapsed: false,
          load: state.activeKey === key ? state.load : { status: "idle" },
        };
      }
      const tab: ArtifactTab = {
        contentType: action.contentType,
        downloadUrl: action.downloadUrl,
        filename: action.filename,
        key,
        messageId: action.messageId,
        ref: action.ref,
        size: action.size,
        view: {},
      };
      return {
        ...state,
        activeKey: key,
        collapsed: false,
        load: { status: "idle" },
        tabs: [...state.tabs, tab],
      };
    }
    case "select":
      if (!state.tabs.some((tab) => tab.key === action.key)) {
        return state;
      }
      return {
        ...state,
        activeKey: action.key,
        load: state.activeKey === action.key ? state.load : { status: "idle" },
      };
    case "collapse":
      return { ...state, collapsed: true };
    case "expand":
      return state.activeKey ? { ...state, collapsed: false } : state;
    case "closeAll":
      return { ...initialArtifactPanelState, chatId: state.chatId };
    case "closeTab": {
      const index = state.tabs.findIndex((tab) => tab.key === action.key);
      if (index < 0) {
        return state;
      }
      const tabs = state.tabs.filter((tab) => tab.key !== action.key);
      if (tabs.length === 0) {
        return { ...initialArtifactPanelState, chatId: state.chatId };
      }
      const wasActive = state.activeKey === action.key;
      return {
        ...state,
        activeKey: wasActive
          ? neighborKey(state.tabs, action.key)
          : state.activeKey,
        collapsed: false,
        load: wasActive ? { status: "idle" } : state.load,
        tabs,
      };
    }
    case "setView": {
      const tab = state.tabs.find((item) => item.key === action.key);
      if (!tab) {
        return state;
      }
      return {
        ...state,
        tabs: state.tabs.map((item) =>
          item.key === action.key ? { ...item, view: action.view } : item
        ),
      };
    }
    case "resolved": {
      if (!state.tabs.some((tab) => tab.key === action.key)) {
        return state;
      }
      return {
        ...state,
        tabs: state.tabs.map((tab) =>
          tab.key === action.key ? { ...tab, viewerId: action.viewerId } : tab
        ),
        unsupported:
          state.activeKey === action.key
            ? action.unsupported
            : state.unsupported,
      };
    }
    case "loadStart":
      if (state.activeKey !== action.key) {
        return state;
      }
      return {
        ...state,
        load: { status: "loading" },
        requestId: action.requestId,
      };
    case "loadEnd": {
      // 迟到的（requestId / key 不匹配的）结果一律丢弃
      if (
        state.activeKey !== action.key ||
        state.requestId !== action.requestId
      ) {
        return state;
      }
      return {
        ...state,
        load:
          action.status === "loaded"
            ? { status: "loaded" }
            : { code: action.code, status: "error" },
      };
    }
    case "prune": {
      const dead = new Set(action.keys);
      if (!state.tabs.some((tab) => dead.has(tab.key))) {
        return state;
      }
      const tabs = state.tabs.filter((tab) => !dead.has(tab.key));
      const activeKey =
        state.activeKey && tabs.some((tab) => tab.key === state.activeKey)
          ? state.activeKey
          : (tabs[0]?.key ?? null);
      return {
        ...state,
        activeKey,
        load: activeKey === state.activeKey ? state.load : { status: "idle" },
        tabs,
      };
    }
    default:
      return state;
  }
}
