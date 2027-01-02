"use client";

import type { ViewerViewState } from "@piwork/artifact-viewer-sdk";
import {
  createContext,
  createElement,
  type Dispatch,
  type ReactNode,
  useContext,
  useEffect,
  useMemo,
  useReducer,
} from "react";
import {
  type ArtifactPanelAction,
  type ArtifactPanelState,
  type ArtifactTab,
  artifactPanelReducer,
  initialArtifactPanelState,
  loadStoredPanelWidth,
} from "@/lib/artifact-viewers/panel-state";

/**
 * 会话级文件预览面板状态（设计文档 §3）。reducer 是 lib/artifact-viewers/
 * panel-state.ts 里的纯函数；这里只做 Context 封装与便捷动作。
 * 单文件模式：同一时刻只展示 current，没有 Tab。
 */

export type ArtifactPanelApi = {
  state: ArtifactPanelState;
  current: ArtifactTab | null;
  open: (
    input: Omit<Extract<ArtifactPanelAction, { type: "open" }>, "type">
  ) => void;
  close: () => void;
  collapse: () => void;
  expand: () => void;
  setView: (view: ViewerViewState) => void;
  /** 拖拽中实时预览（不持久化） */
  previewPanelWidth: (width: number) => void;
  /** 松手提交（持久化） */
  commitPanelWidth: (width: number) => void;
  /** 恢复默认宽度 */
  resetPanelWidth: () => void;
  startPanelResize: () => void;
  endPanelResize: () => void;
  dispatch: Dispatch<ArtifactPanelAction>;
};

const ArtifactPanelContext = createContext<ArtifactPanelApi | null>(null);

export function ArtifactPanelProvider({ children }: { children: ReactNode }) {
  const [state, dispatch] = useReducer(artifactPanelReducer, {
    ...initialArtifactPanelState,
    panelWidth: loadStoredPanelWidth(),
  });

  // 所有动作只依赖稳定的 dispatch：回调身份不随 state 变化，否则查看器里
  // 依赖 onViewChange 的 effect 会在每次位置回报后重跑（无限循环）。
  // biome-ignore lint/correctness/useExhaustiveDependencies: useReducer 的 dispatch 身份稳定
  const actions = useMemo(
    () => ({
      close: () => dispatch({ type: "close" }),
      collapse: () => dispatch({ type: "collapse" }),
      commitPanelWidth: (width: number) =>
        dispatch({ persist: true, type: "resize", width }),
      endPanelResize: () => dispatch({ type: "resizeEnd" }),
      expand: () => dispatch({ type: "expand" }),
      open: (
        input: Omit<Extract<ArtifactPanelAction, { type: "open" }>, "type">
      ) => dispatch({ ...input, type: "open" }),
      previewPanelWidth: (width: number) =>
        dispatch({ persist: false, type: "resize", width }),
      resetPanelWidth: () =>
        dispatch({ persist: true, type: "resize", width: null }),
      setView: (view: ViewerViewState) => dispatch({ type: "setView", view }),
      startPanelResize: () => dispatch({ type: "resizeStart" }),
    }),
    [dispatch]
  );
  const { current } = state;
  const api = useMemo<ArtifactPanelApi>(
    () => ({ ...actions, current, dispatch, state }),
    [actions, current, state]
  );

  return createElement(ArtifactPanelContext.Provider, { value: api }, children);
}

/** 由 ChatShell 在 chatId 变化时调用：进入会话 → 同步失效旧状态 */
export function useEnterArtifactChat(chatId: string) {
  const { dispatch } = useArtifactPanel();
  useEffect(() => {
    dispatch({ chatId, type: "enter" });
  }, [chatId, dispatch]);
}

export function useArtifactPanel() {
  const context = useContext(ArtifactPanelContext);
  if (!context) {
    throw new Error(
      "useArtifactPanel must be used within ArtifactPanelProvider"
    );
  }
  return context;
}

/** 面板可见性（聊天区据此收窄）；未挂载 Provider 时返回 false */
export function useArtifactPanelVisible() {
  const context = useContext(ArtifactPanelContext);
  return Boolean(context?.state.current && !context.state.collapsed);
}

export type {
  ArtifactPanelState,
  ArtifactTab,
} from "@/lib/artifact-viewers/panel-state";
