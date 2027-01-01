"use client";

import type { ArtifactViewerProps } from "@piwork/artifact-viewer-sdk";
import { ChevronLeft, ChevronRight } from "lucide-react";
import { useTranslations } from "next-intl";
import { useCallback, useEffect, useRef, useState } from "react";
import {
  ViewerIconButton,
  ViewerNotice,
  ViewerState,
  ViewerToolbar,
} from "../_shared/viewer-ui";

/** 逻辑渲染尺寸（4:3 / 16:9 都按此宽渲染，iframe 内 CSS 缩放到视口） */
const RENDER_WIDTH = 1280;
const RENDER_HEIGHT = 720;

type RendererMessage =
  | { index: number; type: "slide" }
  | { message: string; type: "error" }
  | { slides: number; type: "ready" }
  | { type: "bootstrapped" };

type LoadState =
  | { kind: "error"; message: string }
  | { kind: "loading" }
  | { kind: "ready"; slides: number };

/**
 * PPTX 查看器：pptx-preview 运行在隔离的 sandbox iframe 里（设计文档 §6）。
 *
 * - iframe 只给 allow-scripts（无 allow-same-origin）：文档处于 opaque origin，
 *   拿不到 piwork 的 cookie / 存储 / 父页面 DOM。
 * - 字节经 postMessage 结构化克隆下发；只接受 ready / slide / error 有限消息，
 *   且必须同时满足 event.source === iframe.contentWindow 与 origin === "null"。
 * - 关闭 / 切换时直接卸载 iframe，渲染器随之销毁。
 * 位置快照：{ slide }。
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
  const iframeRef = useRef<HTMLIFrameElement>(null);
  const bytesRef = useRef<ArrayBuffer | null>(null);
  const sentFor = useRef<string | null>(null);

  const rendererSrc = `${process.env.NEXT_PUBLIC_BASE_PATH ?? ""}/artifact-viewers/pptx/index.html`;

  // 预先取出字节（宿主已限额）；等渲染器发来 bootstrapped 后一次性下发
  useEffect(() => {
    if (content.kind !== "bytes") {
      return;
    }
    let cancelled = false;
    void content.blob.arrayBuffer().then((buffer) => {
      if (!cancelled) {
        bytesRef.current = buffer;
      }
    });
    return () => {
      cancelled = true;
    };
  }, [content]);

  useEffect(() => {
    if (!bootstrapped || sentFor.current !== null) {
      return;
    }
    const frame = iframeRef.current;
    const bytes = bytesRef.current;
    if (!frame?.contentWindow || !bytes) {
      return;
    }
    sentFor.current = "sent";
    frame.contentWindow.postMessage(
      {
        bytes,
        height: RENDER_HEIGHT,
        type: "load",
        width: RENDER_WIDTH,
      } satisfies RendererHostMessage,
      "*"
    );
  }, [bootstrapped]);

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
      const data = event.data;
      if (!data || typeof data !== "object") {
        return;
      }
      if (data.type === "bootstrapped") {
        setBootstrapped(true);
        return;
      }
      if (data.type === "ready") {
        setState({ kind: "ready", slides: data.slides });
        onStatus("ready");
        return;
      }
      if (data.type === "slide") {
        setSlide(data.index);
        return;
      }
      if (data.type === "error") {
        setState({ kind: "error", message: data.message });
        onStatus("invalid", data.message);
      }
    },
    [onStatus]
  );

  useEffect(() => {
    window.addEventListener("message", onMessage);
    return () => window.removeEventListener("message", onMessage);
  }, [onMessage]);

  useEffect(() => {
    onViewChange({ slide });
  }, [onViewChange, slide]);

  const goTo = useCallback(
    (index: number) => {
      const frame = iframeRef.current;
      if (!frame?.contentWindow || state.kind !== "ready") {
        return;
      }
      const target = Math.min(
        Math.max(0, index),
        Math.max(state.slides - 1, 0)
      );
      frame.contentWindow.postMessage(
        { index: target, type: "goto" } satisfies RendererHostMessage,
        "*"
      );
    },
    [state]
  );

  // 初始位置：ready 后跳到上次离开的页
  useEffect(() => {
    if (state.kind === "ready" && slide > 0 && slide < state.slides) {
      goTo(slide);
    }
    // biome-ignore lint/correctness/useExhaustiveDependencies: 只在 ready 时执行一次
  }, [state.kind]);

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
          disabled={state.kind !== "ready" || slide <= 0}
          label={t("prev")}
          onClick={() => goTo(slide - 1)}
        >
          <ChevronLeft className="size-4" />
        </ViewerIconButton>
        <ViewerIconButton
          disabled={state.kind !== "ready" || slide >= total - 1}
          label={t("next")}
          onClick={() => goTo(slide + 1)}
        >
          <ChevronRight className="size-4" />
        </ViewerIconButton>
      </ViewerToolbar>
      <div className="relative flex-1 overflow-hidden bg-muted/40">
        <iframe
          allow="fullscreen 'none'"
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
            <ViewerState kind="loading">{t("loading")}</ViewerState>
          </div>
        ) : null}
        {state.kind === "error" ? (
          <div className="absolute inset-0 flex items-center justify-center bg-background">
            <ViewerState kind="error">{t("parseFailed")}</ViewerState>
          </div>
        ) : null}
      </div>
      <ViewerNotice>{t("fidelityNotice")}</ViewerNotice>
    </div>
  );
}

type RendererHostMessage =
  | { bytes: ArrayBuffer; height: number; type: "load"; width: number }
  | { index: number; type: "goto" };
