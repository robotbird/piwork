"use client";

import type { ArtifactViewerProps } from "@piwork/artifact-viewer-sdk";
import {
  ChevronLeft,
  ChevronRight,
  Columns2,
  Minimize,
  Play,
} from "lucide-react";
import { useTranslations } from "next-intl";
import { useCallback, useEffect, useRef, useState } from "react";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  ViewerIconButton,
  ViewerNotice,
  ViewerToolbar,
} from "../_shared/viewer-ui";

/** 逻辑渲染尺寸（4:3 / 16:9 都按此宽渲染，iframe 内 CSS 缩放到视口） */
const RENDER_WIDTH = 1280;
const RENDER_HEIGHT = 720;

type FitMode = "actual" | "fit" | number;
type FitChoice = "actual" | "fit" | "0.5" | "0.75" | "1" | "1.25" | "1.5";

type RendererMessage =
  | { collapsed: boolean; type: "thumbs" }
  | { index: number; type: "slide" }
  | { message: string; type: "error" }
  | { on: boolean; type: "presenting" }
  | { slides: number; type: "ready" }
  | { type: "bootstrapped" };

type HostMessage =
  | { bytes: ArrayBuffer; height: number; type: "load"; width: number }
  | { collapsed: boolean; type: "setThumbs" }
  | { fit: FitMode; type: "fit" }
  | { index: number; type: "goto" }
  | { on: boolean; type: "present" };

type LoadState =
  | { kind: "error"; message: string }
  | { kind: "loading" }
  | { kind: "ready"; slides: number };

/**
 * PPTX 查看器：pptx-preview 运行在隔离的 sandbox iframe 里（设计文档 §6）。
 *
 * 布局参考 ChatGPT 的演示文稿查看器：左侧缩略图栏（可折叠、懒渲染、当前页
 * 高亮）+ 右侧当前页大图（适应窗口 / 实际大小 / 比例）+ 演示模式 + 键盘翻页。
 * 这些都在 iframe 内实现；宿主只提供工具栏并转发有限消息。
 *
 * - iframe 只给 allow-scripts（无 allow-same-origin）：文档处于 opaque origin，
 *   拿不到 piwork 的 cookie / 存储 / 父页面 DOM。
 * - 字节经 postMessage 结构化克隆下发；只接受有限消息，且必须同时满足
 *   event.source === iframe.contentWindow 与 origin === "null"。
 * - 关闭 / 切换时直接卸载 iframe，渲染器随之销毁。
 * 位置快照：{ slide, fit, thumbsCollapsed }。
 */
export default function PptxViewer({
  content,
  initialView,
  onViewChange,
  onStatus,
}: ArtifactViewerProps) {
  const t = useTranslations("artifact.viewer");
  const [state, setState] = useState<LoadState>({ kind: "loading" });
  const [slide, setSlide] = useState(
    typeof initialView.slide === "number" ? Math.max(0, initialView.slide) : 0
  );
  const [bootstrapped, setBootstrapped] = useState(false);
  const [presenting, setPresenting] = useState(false);
  const [thumbsCollapsed, setThumbsCollapsed] = useState(
    initialView.thumbsCollapsed === true
  );
  const [fitChoice, setFitChoice] = useState<FitChoice>(
    typeof initialView.fit === "string" &&
      ["actual", "fit", "0.5", "0.75", "1", "1.25", "1.5"].includes(
        initialView.fit
      )
      ? (initialView.fit as FitChoice)
      : "fit"
  );
  const iframeRef = useRef<HTMLIFrameElement>(null);
  const bytesRef = useRef<ArrayBuffer | null>(null);
  const sentFor = useRef<string | null>(null);

  const rendererSrc = `${process.env.NEXT_PUBLIC_BASE_PATH ?? ""}/artifact-viewers/pptx/index.html`;

  const post = useCallback((message: HostMessage) => {
    iframeRef.current?.contentWindow?.postMessage(message, "*");
  }, []);

  // 预先取出字节（宿主已限额），bootstrapped 后一次性下发
  useEffect(() => {
    if (content.kind !== "bytes") {
      return;
    }
    let cancelled = false;
    content.blob
      .arrayBuffer()
      .then((buffer) => {
        if (!cancelled) {
          bytesRef.current = buffer;
        }
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [content]);

  useEffect(() => {
    if (!bootstrapped || sentFor.current !== null) {
      return;
    }
    const bytes = bytesRef.current;
    if (!bytes) {
      return;
    }
    sentFor.current = "sent";
    post({
      bytes,
      height: RENDER_HEIGHT,
      type: "load",
      width: RENDER_WIDTH,
    });
    // 恢复上次的缩略图折叠状态
    if (thumbsCollapsed) {
      post({ collapsed: true, type: "setThumbs" });
    }
  }, [bootstrapped, post, thumbsCollapsed]);

  const onMessage = useCallback(
    (event: MessageEvent<RendererMessage>) => {
      const frame = iframeRef.current;
      if (!frame || event.source !== frame.contentWindow) {
        return;
      }
      // sandbox iframe 的 origin 为 "null"；不匹配则忽略
      if (event.origin !== "null") {
        return;
      }
      const { data } = event;
      if (!data || typeof data !== "object") {
        return;
      }
      switch (data.type) {
        case "bootstrapped":
          setBootstrapped(true);
          return;
        case "ready":
          setState({ kind: "ready", slides: data.slides });
          onStatus("ready");
          return;
        case "slide":
          setSlide(data.index);
          return;
        case "thumbs":
          setThumbsCollapsed(data.collapsed);
          return;
        case "presenting":
          setPresenting(data.on);
          return;
        case "error":
          setState({ kind: "error", message: data.message });
          onStatus("invalid", data.message);
          return;
        default:
          return;
      }
    },
    [onStatus]
  );

  useEffect(() => {
    window.addEventListener("message", onMessage);
    return () => window.removeEventListener("message", onMessage);
  }, [onMessage]);

  // 回报阅读位置（仅标量）
  useEffect(() => {
    onViewChange({ fit: fitChoice, slide, thumbsCollapsed });
  }, [fitChoice, onViewChange, slide, thumbsCollapsed]);

  const goTo = useCallback(
    (index: number) => {
      if (state.kind !== "ready") {
        return;
      }
      const target = Math.min(
        Math.max(0, index),
        Math.max(state.slides - 1, 0)
      );
      post({ index: target, type: "goto" });
    },
    [post, state]
  );

  const goPrev = useCallback(() => goTo(slide - 1), [goTo, slide]);
  const goNext = useCallback(() => goTo(slide + 1), [goTo, slide]);
  // 初始位置：ready 后跳到上次离开的页
  // biome-ignore lint/correctness/useExhaustiveDependencies: 只在 ready 时执行一次
  useEffect(() => {
    if (state.kind === "ready" && slide > 0 && slide < state.slides) {
      post({ index: slide, type: "goto" });
    }
  }, [state.kind]);

  const togglePresent = useCallback(() => {
    const frame = iframeRef.current;
    const next = !presenting;
    // 演示模式优先用 iframe 自身的全屏（浏览器原生 Esc 退出）
    if (next && frame?.requestFullscreen) {
      frame
        .requestFullscreen()
        .catch(() => post({ on: true, type: "present" }));
    } else if (!next && document.fullscreenElement) {
      document
        .exitFullscreen()
        .catch(() => post({ on: false, type: "present" }));
    } else {
      post({ on: next, type: "present" });
    }
  }, [post, presenting]);

  // 全屏状态变化（Esc）同步回渲染器
  useEffect(() => {
    const onChange = () => {
      const isFullscreen = document.fullscreenElement === iframeRef.current;
      post({ on: isFullscreen, type: "present" });
    };
    document.addEventListener("fullscreenchange", onChange);
    return () => document.removeEventListener("fullscreenchange", onChange);
  }, [post]);

  const toggleThumbs = useCallback(() => {
    post({ collapsed: !thumbsCollapsed, type: "setThumbs" });
  }, [post, thumbsCollapsed]);

  const selectFit = useCallback(
    (choice: FitChoice) => {
      setFitChoice(choice);
      const fit: FitMode =
        choice === "fit" || choice === "actual" ? choice : Number(choice);
      post({ fit, type: "fit" });
    },
    [post]
  );

  const onFitChange = useCallback(
    (value: string) => selectFit(value as FitChoice),
    [selectFit]
  );

  if (content.kind !== "bytes") {
    return null;
  }

  const total = state.kind === "ready" ? state.slides : 0;

  return (
    <div className="flex h-full flex-col" data-testid="artifact-viewer-pptx">
      <ViewerToolbar
        end={
          total > 0 ? (
            <span className="tabular-nums">
              {t("pageOf", { page: slide + 1, total })}
            </span>
          ) : undefined
        }
      >
        <ViewerIconButton
          active={thumbsCollapsed}
          label={thumbsCollapsed ? t("showThumbnails") : t("hideThumbnails")}
          onClick={toggleThumbs}
        >
          <Columns2 className="size-4" />
        </ViewerIconButton>
        <ViewerIconButton
          disabled={state.kind !== "ready" || slide <= 0}
          label={t("prev")}
          onClick={goPrev}
        >
          <ChevronLeft className="size-4" />
        </ViewerIconButton>
        <ViewerIconButton
          disabled={state.kind !== "ready" || slide >= total - 1}
          label={t("next")}
          onClick={goNext}
        >
          <ChevronRight className="size-4" />
        </ViewerIconButton>
        <Select onValueChange={onFitChange} value={fitChoice}>
          <SelectTrigger
            aria-label={t("fitToWindow")}
            className="h-7 gap-1 rounded-full border-border bg-background px-3 text-xs font-medium shadow-none"
            size="sm"
          >
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="fit">{t("fitToWindow")}</SelectItem>
            <SelectItem value="actual">{t("actualSize")}</SelectItem>
            <SelectItem value="0.5">50%</SelectItem>
            <SelectItem value="0.75">75%</SelectItem>
            <SelectItem value="1">100%</SelectItem>
            <SelectItem value="1.25">125%</SelectItem>
            <SelectItem value="1.5">150%</SelectItem>
          </SelectContent>
        </Select>
        <ViewerIconButton
          active={presenting}
          label={presenting ? t("exitPresentation") : t("present")}
          onClick={togglePresent}
        >
          {presenting ? (
            <Minimize className="size-4" />
          ) : (
            <Play className="size-4" />
          )}
        </ViewerIconButton>
      </ViewerToolbar>
      <div className="relative flex-1 overflow-hidden bg-muted/40">
        <iframe
          allow="fullscreen"
          className="absolute inset-0 size-full border-0"
          data-testid="artifact-viewer-pptx-frame"
          ref={iframeRef}
          referrerPolicy="no-referrer"
          sandbox="allow-scripts"
          src={rendererSrc}
          title="PPTX"
        />
        {state.kind === "loading" ? (
          <div className="absolute inset-0 flex items-center justify-center bg-background/80">
            <div className="flex items-center gap-2 text-sm text-muted-foreground">
              <span className="size-3 animate-spin rounded-full border-2 border-muted-foreground/40 border-t-foreground" />
              {t("loading")}
            </div>
          </div>
        ) : null}
        {state.kind === "error" ? (
          <div className="absolute inset-0 flex items-center justify-center bg-background">
            <div className="text-sm text-destructive">{t("parseFailed")}</div>
          </div>
        ) : null}
      </div>
      <ViewerNotice>{t("fidelityNotice")}</ViewerNotice>
    </div>
  );
}
