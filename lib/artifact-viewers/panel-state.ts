import type { ViewerViewState } from "@piwork/artifact-viewer-sdk";
import { type FileRef, fileRefKey } from "./source";

/**
 * 文件预览面板的纯状态机（设计文档 §3.1）。
 *
 * 单文件模式（参考 ChatGPT）：同一时刻只展示一个文件，没有 Tab 栏；打开另一个
 * 文件直接替换。会话内以 `views` 保存每个文件上次离开的阅读位置（小型标量
 * 快照），同一会话再次打开时恢复。
 *
 * - 一次只允许一个活动加载：requestId；只有 (key, requestId) 仍匹配的操作
 *   可以提交结果，覆盖 A→B→A 竞态。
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

/** 面板宽度（px）。默认 60% 视口，用户拖拽后记住；夹在 [MIN, MAX] 之间 */
export const PANEL_WIDTH = {
  default: 960,
  max: 1600,
  min: 360,
} as const;

export type ArtifactPanelState = {
  chatId: string | null;
  /** 当前展示的文件；null = 面板为空 */
  current: ArtifactTab | null;
  /** 本会话内其他文件上次离开的阅读位置（不含 current） */
  views: Record<string, ViewerViewState>;
  collapsed: boolean;
  /** 面板宽度（px）；null = 未拖拽过，由 shell 按视口比例决定 */
  panelWidth: number | null;
  /** 正在拖拽分隔条：禁用面板宽度过渡，让宽度即时跟随鼠标 */
  resizing: boolean;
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
  | { type: "collapse" }
  | { type: "expand" }
  | { type: "close" }
  | { type: "resizeEnd" }
  | { type: "resizeStart" }
  | { persist: boolean; width: number | null; type: "resize" }
  | { view: ViewerViewState; type: "setView" }
  | {
      viewerId: string | undefined;
      unsupported?: "no-viewer" | "too-large";
      type: "resolved";
    }
  | { requestId: number; type: "loadStart" }
  | { requestId: number; status: "error"; code: string; type: "loadEnd" }
  | { requestId: number; status: "loaded"; type: "loadEnd" }
  | { type: "reset" };

const WIDTH_STORAGE_KEY = "piwork.artifact-panel.width";

/** 读取用户上次拖拽的宽度；非法/缺失返回 null（不抛错：隐私模式下 localStorage 可能不可用） */
export function loadStoredPanelWidth(): number | null {
  try {
    const raw = globalThis.localStorage?.getItem(WIDTH_STORAGE_KEY);
    const n = raw === null ? Number.NaN : Number(raw);
    return Number.isFinite(n) && n >= PANEL_WIDTH.min && n <= PANEL_WIDTH.max
      ? n
      : null;
  } catch {
    return null;
  }
}

function storePanelWidth(width: number | null) {
  try {
    if (width === null) {
      globalThis.localStorage?.removeItem(WIDTH_STORAGE_KEY);
    } else {
      globalThis.localStorage?.setItem(WIDTH_STORAGE_KEY, String(width));
    }
  } catch {
    // 存储不可用时仅本次会话生效
  }
}

export const initialArtifactPanelState: ArtifactPanelState = {
  chatId: null,
  collapsed: false,
  current: null,
  load: { status: "idle" },
  panelWidth: null,
  requestId: 0,
  resizing: false,
  views: {},
};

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
      // 保存正在展示的文件的位置；同文件重复打开只激活，不重置位置
      const views =
        state.current && state.current.key !== key
          ? { ...state.views, [state.current.key]: state.current.view }
          : state.views;
      if (state.current?.key === key) {
        return { ...state, collapsed: false };
      }
      const tab: ArtifactTab = {
        contentType: action.contentType,
        downloadUrl: action.downloadUrl,
        filename: action.filename,
        key,
        messageId: action.messageId,
        ref: action.ref,
        size: action.size,
        view: views[key] ?? {},
      };
      const { [key]: _restored, ...others } = views;
      return {
        ...state,
        collapsed: false,
        current: tab,
        load: { status: "idle" },
        views: others,
      };
    }
    case "collapse":
      return { ...state, collapsed: true };
    case "expand":
      return state.current ? { ...state, collapsed: false } : state;
    case "close": {
      if (!state.current) {
        return state;
      }
      return { ...initialArtifactPanelState, chatId: state.chatId };
    }
    case "setView": {
      if (!state.current) {
        return state;
      }
      return {
        ...state,
        current: { ...state.current, view: action.view },
      };
    }
    case "resolved": {
      if (!state.current) {
        return state;
      }
      return {
        ...state,
        current: { ...state.current, viewerId: action.viewerId },
        unsupported: action.unsupported,
      };
    }
    case "loadStart":
      return {
        ...state,
        load: { status: "loading" },
        requestId: action.requestId,
      };
    case "loadEnd": {
      // 迟到的（requestId 不匹配的）结果一律丢弃
      if (state.requestId !== action.requestId) {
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
    case "resizeStart":
      return { ...state, resizing: true };
    case "resizeEnd":
      return { ...state, resizing: false };
    case "resize": {
      const width =
        action.width === null
          ? null
          : Math.min(Math.max(action.width, PANEL_WIDTH.min), PANEL_WIDTH.max);
      // 拖拽中 persist=false 只更新内存；松手 / 重置时才写存储
      if (action.persist) {
        storePanelWidth(width);
      }
      return { ...state, panelWidth: width };
    }
    default:
      return state;
  }
}
