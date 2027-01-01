"use client";

import type {
  ArtifactViewerComponent,
  ViewerContent,
  ViewerFile,
  ViewerViewState,
} from "@piwork/artifact-viewer-sdk";
import { useTranslations } from "next-intl";
import {
  Component,
  type ErrorInfo,
  type ReactNode,
  useCallback,
  useEffect,
  useRef,
  useState,
} from "react";
import { CrossIcon, DownloadIcon, LoaderIcon } from "@/components/chat/icons";
import { FileTypeIcon } from "@/components/documents/file-type-icon";
import { Button } from "@/components/ui/button";
import {
  type ArtifactPanelApi,
  type ArtifactTab,
  useArtifactPanel,
} from "@/hooks/use-artifact";
import { resolveArtifactViewer } from "@/lib/artifact-viewers/registry";
import {
  FileReadError,
  formatBytes,
  readViewerContent,
  triggerDownload,
  viewerFileOf,
} from "@/lib/artifact-viewers/source";
import { cn } from "@/lib/utils";

/**
 * 右侧文件预览面板（设计文档 §3）。
 *
 * 面板拥有：标签、收起/展开、活动加载（requestId + AbortController）、
 * 宿主状态页（加载中 / 错误 / 不支持 / 超限）、下载。查看器只渲染内容。
 */

export function ArtifactPanel({ isMobile }: { isMobile: boolean }) {
  const api = useArtifactPanel();
  const { activeTab, state } = api;
  const t = useTranslations("artifact");
  const visible = Boolean(activeTab) && !state.collapsed;

  if (!visible) {
    return isMobile ? null : (
      <div className="h-dvh w-full" data-testid="artifact-panel-empty" />
    );
  }

  return (
    <section
      aria-label={t("panelLabel")}
      className={cn(
        "flex h-full w-full flex-col overflow-hidden border-border/50 bg-sidebar",
        isMobile ? "fixed inset-0 z-50 border-0" : "border-l"
      )}
      data-testid="artifact-panel"
    >
      <div className="flex shrink-0 items-center gap-1 border-b border-border/50 px-2 py-1">
        <ArtifactTabList api={api} />
        {activeTab ? <DownloadButton tab={activeTab} /> : null}
        <Button
          aria-label={t("collapse")}
          className="size-7 shrink-0 text-muted-foreground hover:text-foreground"
          onClick={api.collapse}
          size="icon-sm"
          title={t("collapse")}
          type="button"
          variant="ghost"
        >
          <CrossIcon />
        </Button>
      </div>
      {activeTab ? <ArtifactTitleRow tab={activeTab} /> : null}
      <div className="relative flex min-h-0 flex-1 flex-col overflow-hidden">
        <ArtifactViewerSlot api={api} tab={activeTab} />
      </div>
    </section>
  );
}

function ArtifactTitleRow({ tab }: { tab: ArtifactTab }) {
  const t = useTranslations("artifact");
  return (
    <div className="flex shrink-0 items-center gap-2 border-b border-border/50 px-3 py-1.5 text-xs text-muted-foreground">
      <FileTypeIcon
        className="size-3.5"
        contentType={tab.contentType}
        filename={tab.filename}
      />
      <span
        className="truncate font-medium text-foreground"
        title={tab.filename}
      >
        {tab.filename}
      </span>
      {tab.viewerId ? (
        <span className="shrink-0 rounded-md bg-muted px-1.5 py-0.5 text-[10px] text-muted-foreground">
          {t(`viewers.${tab.viewerId}` as "viewers.pdf")}
        </span>
      ) : null}
      {tab.size === undefined ? null : (
        <span className="shrink-0 tabular-nums">{formatBytes(tab.size)}</span>
      )}
    </div>
  );
}

function ArtifactTabList({ api }: { api: ArtifactPanelApi }) {
  const t = useTranslations("artifact");
  const { state } = api;
  const keys = state.tabs.map((tab) => tab.key);

  const onKeyDown = useCallback(
    (event: React.KeyboardEvent<HTMLDivElement>) => {
      const index = state.activeKey ? keys.indexOf(state.activeKey) : -1;
      if (keys.length === 0) {
        return;
      }
      let nextIndex = index;
      switch (event.key) {
        case "ArrowRight":
          nextIndex = (index + 1) % keys.length;
          break;
        case "ArrowLeft":
          nextIndex = (index - 1 + keys.length) % keys.length;
          break;
        case "Home":
          nextIndex = 0;
          break;
        case "End":
          nextIndex = keys.length - 1;
          break;
        case "Delete":
        case "Backspace":
          if (state.activeKey) {
            api.closeTab(state.activeKey);
          }
          return;
        default:
          return;
      }
      event.preventDefault();
      api.select(keys[nextIndex]);
      requestAnimationFrame(() => {
        const target = event.currentTarget.querySelector<HTMLElement>(
          `[data-tab-key="${CSS.escape(keys[nextIndex])}"]`
        );
        target?.focus();
      });
    },
    [api, keys, state.activeKey]
  );

  return (
    <div
      aria-label={t("tabsLabel")}
      className="flex min-w-0 flex-1 items-center gap-1 overflow-x-auto"
      data-slot="artifact-tabs"
      onKeyDown={onKeyDown}
      role="tablist"
    >
      {state.tabs.map((tab) => (
        <ArtifactTabButton api={api} key={tab.key} tab={tab} />
      ))}
    </div>
  );
}

function ArtifactTabButton({
  api,
  tab,
}: {
  api: ArtifactPanelApi;
  tab: ArtifactTab;
}) {
  const t = useTranslations("artifact");
  const active = api.state.activeKey === tab.key;
  const select = useCallback(() => api.select(tab.key), [api, tab.key]);
  const close = useCallback(
    (event: React.MouseEvent) => {
      event.stopPropagation();
      api.closeTab(tab.key);
    },
    [api, tab.key]
  );
  const onKeyDown = useCallback(
    (event: React.KeyboardEvent) => {
      if (event.key === "Enter" || event.key === " ") {
        event.preventDefault();
        api.select(tab.key);
      }
    },
    [api, tab.key]
  );
  const scrollIntoView = useCallback(
    (element: HTMLDivElement | null) => {
      if (active) {
        element?.scrollIntoView({ block: "nearest", inline: "nearest" });
      }
    },
    [active]
  );
  return (
    <div
      aria-controls={`artifact-panel-${CSS.escape(tab.key)}`}
      aria-selected={active}
      className={cn(
        "group/tab flex h-7 max-w-44 items-center gap-1.5 rounded-md px-2 text-xs transition-colors",
        active
          ? "bg-background text-foreground"
          : "text-muted-foreground hover:bg-muted hover:text-foreground"
      )}
      data-tab-key={tab.key}
      id={`artifact-tab-${CSS.escape(tab.key)}`}
      onClick={select}
      onKeyDown={onKeyDown}
      ref={scrollIntoView}
      role="tab"
      tabIndex={active ? 0 : -1}
      title={tab.filename}
    >
      <FileTypeIcon
        className="size-3.5 shrink-0"
        contentType={tab.contentType}
        filename={tab.filename}
      />
      <span className="truncate">{tab.filename}</span>
      <button
        aria-label={t("closeTab", { name: tab.filename })}
        className={cn(
          "flex size-4 shrink-0 items-center justify-center rounded-sm text-muted-foreground/70 hover:bg-muted hover:text-foreground",
          !active && "opacity-0 group-hover/tab:opacity-100"
        )}
        onClick={close}
        type="button"
      >
        <CrossIcon size={10} />
      </button>
    </div>
  );
}

function DownloadButton({ tab }: { tab: ArtifactTab }) {
  const t = useTranslations("artifact");
  const onClick = useCallback(
    () => triggerDownload(tab.ref, tab.filename, tab.downloadUrl),
    [tab]
  );
  return (
    <Button
      aria-label={t("download")}
      className="size-7 shrink-0 text-muted-foreground hover:text-foreground"
      onClick={onClick}
      size="icon-sm"
      title={t("download")}
      type="button"
      variant="ghost"
    >
      <DownloadIcon />
    </Button>
  );
}

/** 宿主状态页的下载按钮（outline），与工具栏的图标按钮区分 */
function HostDownloadButton({ tab }: { tab: ArtifactTab }) {
  const t = useTranslations("artifact");
  const onClick = useCallback(
    () => triggerDownload(tab.ref, tab.filename, tab.downloadUrl),
    [tab]
  );
  return (
    <Button onClick={onClick} size="sm" type="button" variant="outline">
      <DownloadIcon />
      {t("download")}
    </Button>
  );
}

/** 宿主兜底状态页（不依赖任何插件成功加载） */
function HostStatus({
  action,
  detail,
  kind,
  title,
}: {
  action?: ReactNode;
  detail?: string;
  kind: "error" | "info" | "loading";
  title: string;
}) {
  const t = useTranslations("artifact");
  return (
    <div
      className={cn(
        "flex flex-1 flex-col items-center justify-center gap-3 px-6 py-12 text-center text-sm text-muted-foreground",
        kind === "error" && "text-destructive"
      )}
      data-slot="artifact-host-status"
      data-status={kind}
      role={kind === "error" ? "alert" : "status"}
    >
      {kind === "loading" ? (
        <div className="animate-spin">
          <LoaderIcon size={16} />
        </div>
      ) : kind === "info" ? (
        <FileTypeIcon className="size-10" />
      ) : null}
      <div className="max-w-md whitespace-pre-line break-words">{title}</div>
      {detail ? <div className="text-xs opacity-80">{detail}</div> : null}
      {action}
      <span className="sr-only">{t("panelLabel")}</span>
    </div>
  );
}

class ViewerErrorBoundary extends Component<
  {
    children: ReactNode;
    fallback: () => ReactNode;
  },
  { error: Error | null }
> {
  state = { error: null as Error | null };
  static getDerivedStateFromError(error: Error) {
    return { error };
  }
  componentDidCatch(error: Error, info: ErrorInfo) {
    console.error(
      "[artifact-viewers] viewer crashed",
      error,
      info.componentStack
    );
  }
  render() {
    if (this.state.error) {
      return this.props.fallback();
    }
    return this.props.children;
  }
}

type SlotState =
  | {
      component: ArtifactViewerComponent;
      content: ViewerContent;
      file: ViewerFile;
      kind: "ready";
    }
  | { code: string; kind: "failed"; message: string }
  | { kind: "loading"; token: number };

/**
 * 查看器插槽：解析 → 懒加载 → 受限读取 → 渲染。
 *
 * 只依赖稳定标识（key / ref / 文件元信息）而不依赖 tab 对象：阅读位置快照
 * 更新会生成新的 tab 对象，但不应重新读取文件。迟到的结果由 reducer 的
 * requestId 守卫与本地 cancelled 标记双重丢弃。
 */
function ArtifactViewerSlot({
  api,
  tab,
}: {
  api: ArtifactPanelApi;
  tab: ArtifactTab | null;
}) {
  const { dispatch, setView } = api;
  const t = useTranslations("artifact");
  const [state, setState] = useState<SlotState>({
    kind: "loading",
    token: 0,
  });
  const [retryToken, setRetryToken] = useState(0);
  const controllerRef = useRef<AbortController | null>(null);
  const requestSeq = useRef(0);

  const key = tab?.key ?? null;
  const ref = tab?.ref ?? null;
  const filename = tab?.filename ?? "";
  const contentType = tab?.contentType ?? "";
  const size = tab?.size;

  useEffect(() => {
    if (!key || !ref) {
      return;
    }
    const controller = new AbortController();
    controllerRef.current = controller;
    requestSeq.current += 1;
    const requestId = requestSeq.current;
    dispatch({ key, requestId, type: "loadStart" });
    setState({ kind: "loading", token: retryToken });
    let cancelled = false;

    (async () => {
      const resolution = await resolveArtifactViewer({
        contentType,
        filename,
        size,
      });
      if (cancelled) {
        return;
      }
      if (resolution.kind !== "viewer") {
        dispatch({
          key,
          type: "resolved",
          unsupported:
            resolution.kind === "unsupported" ? resolution.reason : "no-viewer",
          viewerId: undefined,
        });
        dispatch({ key, requestId, status: "loaded", type: "loadEnd" });
        return;
      }
      dispatch({ key, type: "resolved", viewerId: resolution.manifest.id });
      try {
        // 懒加载实现（不可取消；完成后核对身份）
        const module = await resolution.manifest.load();
        if (cancelled) {
          return;
        }
        const content = await readViewerContent(ref, {
          input: resolution.manifest.input,
          maxBytes: resolution.manifest.maxBytes,
          signal: controller.signal,
        });
        if (cancelled) {
          return;
        }
        setState({
          component: module.default,
          content,
          file: viewerFileOf(
            filename,
            contentType,
            content.kind === "bytes"
              ? content.blob.size
              : new TextEncoder().encode(content.text).byteLength
          ),
          kind: "ready",
        });
        dispatch({ key, requestId, status: "loaded", type: "loadEnd" });
      } catch (error) {
        if (cancelled || controller.signal.aborted) {
          return;
        }
        const code = error instanceof FileReadError ? error.code : "failed";
        dispatch({ code, key, requestId, status: "error", type: "loadEnd" });
        setState({
          code,
          kind: "failed",
          message: error instanceof Error ? error.message : String(error),
        });
      }
    })();

    return () => {
      cancelled = true;
      controller.abort();
    };
  }, [contentType, dispatch, filename, key, ref, retryToken, size]);

  const retry = useCallback(() => {
    controllerRef.current?.abort();
    setRetryToken((token) => token + 1);
  }, []);

  const handleStatus = useCallback(
    (status: "failed" | "invalid" | "ready" | "limited", detail?: string) => {
      if (status === "failed" || status === "invalid") {
        setState({ code: status, kind: "failed", message: detail ?? "" });
      }
    },
    []
  );

  const handleViewChange = useCallback(
    (view: ViewerViewState) => {
      if (key) {
        setView(key, sanitizeView(view));
      }
    },
    [key, setView]
  );

  const renderCrash = useCallback(
    () => (
      <HostStatus
        action={
          <Button onClick={retry} size="sm" type="button" variant="outline">
            {t("retry")}
          </Button>
        }
        kind="error"
        title={t("viewerCrashed")}
      />
    ),
    [retry, t]
  );

  if (!tab) {
    return null;
  }

  // 不支持 / 超限（宿主兜底）
  const { unsupported } = api.state;
  if (unsupported) {
    return (
      <HostStatus
        action={<HostDownloadButton tab={tab} />}
        detail={unsupported === "too-large" ? t("tooLargeDetail") : undefined}
        kind="info"
        title={unsupported === "too-large" ? t("tooLarge") : t("unsupported")}
      />
    );
  }

  if (state.kind === "failed") {
    const gated = state.code === "forbidden" || state.code === "unauthorized";
    return (
      <HostStatus
        action={<FailureActions gated={gated} retry={retry} tab={tab} />}
        detail={describeFailure(state.code, state.message, t)}
        kind="error"
        title={t("loadFailed")}
      />
    );
  }

  if (state.kind === "loading") {
    return <HostStatus kind="loading" title={t("loading")} />;
  }

  const Viewer = state.component;
  return (
    <ViewerErrorBoundary fallback={renderCrash}>
      <Viewer
        content={state.content}
        file={state.file}
        initialView={tab.view}
        key={`${tab.key}:${retryToken}`}
        onStatus={handleStatus}
        onViewChange={handleViewChange}
        signal={controllerRef.current?.signal ?? new AbortController().signal}
      />
    </ViewerErrorBoundary>
  );
}

function FailureActions({
  gated,
  retry,
  tab,
}: {
  /** 权限类错误不提供重试与下载（不能绕过鉴权） */
  gated: boolean;
  retry: () => void;
  tab: ArtifactTab;
}) {
  const t = useTranslations("artifact");
  if (gated) {
    return null;
  }
  return (
    <div className="flex gap-2">
      <Button onClick={retry} size="sm" type="button" variant="outline">
        {t("retry")}
      </Button>
      <HostDownloadButton tab={tab} />
    </div>
  );
}

/** 只保留标量字段的阅读位置 */
export function sanitizeView(view: ViewerViewState): ViewerViewState {
  const result: ViewerViewState = {};
  for (const [k, v] of Object.entries(view)) {
    if (
      typeof v === "number" ||
      typeof v === "string" ||
      typeof v === "boolean"
    ) {
      result[k] = v;
    }
  }
  return result;
}

function describeFailure(
  code: string,
  message: string,
  translate: (key: string) => string
) {
  switch (code) {
    case "too-large":
      return translate("tooLargeDetail");
    case "unauthorized":
      return translate("unauthorized");
    case "forbidden":
    case "invalid-ref":
      return translate("unavailable");
    default:
      return message;
  }
}
