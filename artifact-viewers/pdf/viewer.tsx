"use client";

import type { ArtifactViewerProps } from "@piwork/artifact-viewer-sdk";
import { ChevronLeft, ChevronRight } from "lucide-react";
import { useTranslations } from "next-intl";
import {
  GlobalWorkerOptions,
  getDocument,
  type PDFDocumentLoadingTask,
  type PDFDocumentProxy,
  type PDFPageProxy,
  type RenderTask,
} from "pdfjs-dist";
import { useCallback, useEffect, useRef, useState } from "react";
import { cn } from "@/lib/utils";
import {
  ViewerIconButton,
  ViewerState,
  ViewerToolbar,
} from "../_shared/viewer-ui";

// Worker 必须与 pdfjs-dist 同版本、同模块内设置（react-pdf README 的告警同样
// 适用于直接使用 PDF.js）。Turbopack / webpack 都会把 new URL(..., import.meta.url)
// 识别为静态资源引用。
GlobalWorkerOptions.workerSrc = new URL(
  "pdfjs-dist/build/pdf.worker.min.mjs",
  import.meta.url
).toString();

const MIN_ZOOM = 0.25;
const MAX_ZOOM = 5;
/** 单画布像素上限（设计文档 §5）：12 MP */
const MAX_CANVAS_PIXELS = 12_000_000;

type LoadState =
  | { pdf: PDFDocumentProxy; status: "ready" }
  | { status: "loading" }
  | { incorrect: boolean; status: "needs-password" }
  | { message: string; status: "error" };

/**
 * PDF 查看器：直接用 PDF.js 渲染当前页（不启用 react-pdf，避免 React 19
 * 类型依赖）。只渲染可视页；翻页取消前次 RenderTask；卸载销毁加载任务。
 * 位置快照：{ page, zoom }。
 */
export default function PdfViewer({
  content,
  initialView,
  onViewChange,
  onStatus,
  signal,
}: ArtifactViewerProps) {
  const t = useTranslations("artifact.viewer");
  const [state, setState] = useState<LoadState>({ status: "loading" });
  const [page, setPage] = useState(
    typeof initialView.page === "number" ? Math.max(1, initialView.page) : 1
  );
  const [zoom, setZoom] = useState(
    typeof initialView.zoom === "number" ? initialView.zoom : 1
  );
  const [password, setPassword] = useState("");
  const [renderError, setRenderError] = useState<string | null>(null);
  const viewportRef = useRef<HTMLDivElement>(null);
  const [viewportWidth, setViewportWidth] = useState(0);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const taskRef = useRef<PDFDocumentLoadingTask | null>(null);
  const renderRef = useRef<RenderTask | null>(null);
  const dataRef = useRef<Uint8Array | null>(null);

  // 读取字节（宿主已限额）；取消 signal 时销毁任务
  useEffect(() => {
    if (content.kind !== "bytes") {
      return;
    }
    let disposed = false;
    const controller = new AbortController();
    const abort = () => controller.abort();
    signal.addEventListener("abort", abort);

    (async () => {
      try {
        const data = new Uint8Array(await content.blob.arrayBuffer());
        if (disposed) {
          return;
        }
        dataRef.current = data;
        // 只传当前版本 DocumentInitParameters 真实存在的字段；不启用 XFA、
        // 脚本、表单交互；不依赖公网 CMap / 字体（useWorkerFetch=false）
        const task = getDocument({
          data,
          enableXfa: false,
          isImageDecoderSupported: true,
          isOffscreenCanvasSupported: true,
          useWasm: false,
          useWorkerFetch: false,
        });
        taskRef.current = task;
        task.onPassword = (
          _callback: (password: string) => void,
          reason: number
        ) => {
          if (disposed) {
            return;
          }
          if (reason === 2) {
            setPassword("");
          }
          setState({ incorrect: reason === 2, status: "needs-password" });
        };
        const pdf = await task.promise;
        if (disposed) {
          void task.destroy();
          return;
        }
        setPage((current) => Math.min(Math.max(1, current), pdf.numPages));
        setState({ pdf, status: "ready" });
        onStatus("ready");
      } catch (error) {
        if (disposed || controller.signal.aborted) {
          return;
        }
        setState({ message: describe(error), status: "error" });
        onStatus("invalid", describe(error));
      }
    })();

    return () => {
      disposed = true;
      signal.removeEventListener("abort", abort);
      renderRef.current?.cancel();
      void taskRef.current?.destroy();
      taskRef.current = null;
    };
    // content 与 signal 对每个打开的文件固定
    // biome-ignore lint/correctness/useExhaustiveDependencies: onStatus 回调稳定
  }, [content, signal]);

  // 测量视口宽度（适宽）
  useEffect(() => {
    const element = viewportRef.current;
    if (!element) {
      return;
    }
    const observer = new ResizeObserver(([entry]) => {
      if (entry) {
        setViewportWidth(entry.contentRect.width);
      }
    });
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  // 渲染当前页
  useEffect(() => {
    if (state.status !== "ready") {
      return;
    }
    const canvas = canvasRef.current;
    if (!canvas) {
      return;
    }
    let cancelled = false;
    const pdf = state.pdf;

    (async () => {
      let proxy: PDFPageProxy | null = null;
      try {
        proxy = await pdf.getPage(page);
        if (cancelled) {
          return;
        }
        const base = proxy.getViewport({ scale: 1 });
        const fit =
          viewportWidth > 0
            ? Math.min((viewportWidth - 32) / base.width, 2)
            : 1;
        const scale = Math.min(Math.max(fit * zoom, MIN_ZOOM), MAX_ZOOM);
        // 像素上限：按比例降 scale
        const pixels = base.width * base.height * scale * scale;
        const bounded =
          pixels > MAX_CANVAS_PIXELS
            ? scale * Math.sqrt(MAX_CANVAS_PIXELS / pixels)
            : scale;
        const viewport = proxy.getViewport({ scale: bounded });
        const dpr = Math.min(window.devicePixelRatio || 1, 2);
        const outputScale = Math.min(
          dpr,
          Math.sqrt(MAX_CANVAS_PIXELS / (viewport.width * viewport.height))
        );
        canvas.width = Math.floor(viewport.width * outputScale);
        canvas.height = Math.floor(viewport.height * outputScale);
        canvas.style.width = `${Math.floor(viewport.width)}px`;
        canvas.style.height = `${Math.floor(viewport.height)}px`;
        const context = canvas.getContext("2d");
        if (!context) {
          return;
        }
        context.save();
        context.scale(outputScale, outputScale);
        renderRef.current?.cancel();
        const task = proxy.render({
          annotationMode: 0,
          canvas,
          canvasContext: context,
          viewport,
        });
        renderRef.current = task;
        await task.promise;
        context.restore();
        setRenderError(null);
      } catch (error) {
        if (
          cancelled ||
          (error as { name?: string }).name === "RenderingCancelledException"
        ) {
          return;
        }
        setRenderError(describe(error));
      }
    })();
    return () => {
      cancelled = true;
      renderRef.current?.cancel();
    };
    // biome-ignore lint/correctness/useExhaustiveDependencies: page/zoom/viewportWidth/state.pdf 驱动
  }, [state, page, zoom, viewportWidth]);

  useEffect(() => {
    onViewChange({ page, zoom });
  }, [onViewChange, page, zoom]);

  const total = state.status === "ready" ? state.pdf.numPages : 0;
  const goTo = useCallback(
    (next: number) => setPage(Math.min(Math.max(1, next), Math.max(total, 1))),
    [total]
  );

  const submitPassword = useCallback(async () => {
    const data = dataRef.current;
    if (!data || !password) {
      return;
    }
    setState({ status: "loading" });
    try {
      const task = getDocument({ data, password });
      taskRef.current = task;
      const pdf = await task.promise;
      setState({ pdf, status: "ready" });
      onStatus("ready");
    } catch (error) {
      setState({ incorrect: true, status: "needs-password" });
    }
  }, [onStatus, password]);

  if (content.kind !== "bytes") {
    return null;
  }

  return (
    <div className="flex h-full flex-col" data-testid="artifact-viewer-pdf">
      <ViewerToolbar
        end={
          total > 0 ? (
            <span className="tabular-nums">{t("pageOf", { page, total })}</span>
          ) : undefined
        }
      >
        <ViewerIconButton
          disabled={page <= 1}
          label={t("prev")}
          onClick={() => goTo(page - 1)}
        >
          <ChevronLeft className="size-4" />
        </ViewerIconButton>
        <ViewerIconButton
          disabled={page >= total}
          label={t("next")}
          onClick={() => goTo(page + 1)}
        >
          <ChevronRight className="size-4" />
        </ViewerIconButton>
        <PageJump onJump={goTo} total={total} />
        <ZoomControls onZoom={setZoom} zoom={zoom} />
      </ViewerToolbar>

      {state.status === "loading" ? (
        <ViewerState kind="loading">{t("loading")}</ViewerState>
      ) : state.status === "needs-password" ? (
        <form
          className="flex flex-1 flex-col items-center justify-center gap-3 px-6 text-center text-sm text-muted-foreground"
          onSubmit={(event) => {
            event.preventDefault();
            void submitPassword();
          }}
        >
          <div>{t("passwordRequired")}</div>
          <input
            aria-label={t("password")}
            autoComplete="off"
            className="rounded-md border border-border bg-background px-3 py-1.5 text-sm text-foreground"
            onChange={(event) => setPassword(event.target.value)}
            type="password"
            value={password}
          />
          <button
            className="rounded-md bg-primary px-3 py-1.5 text-sm text-primary-foreground disabled:opacity-50"
            disabled={!password}
            type="submit"
          >
            {t("decrypt")}
          </button>
        </form>
      ) : state.status === "error" ? (
        <ViewerState kind="error">{t("parseFailed")}</ViewerState>
      ) : (
        <div
          className={cn(
            "flex flex-1 items-start justify-center overflow-auto bg-muted/40 p-4",
            "[align-items:safe_center] [justify-content:safe_center]"
          )}
          data-slot="artifact-viewer-pdf-viewport"
          ref={viewportRef}
        >
          <canvas className="bg-white shadow-sm" ref={canvasRef} />
        </div>
      )}
      {renderError ? (
        <div className="shrink-0 border-t border-border/40 px-3 py-1.5 text-xs text-destructive">
          {renderError}
        </div>
      ) : null}
    </div>
  );
}

function ZoomControls({
  onZoom,
  zoom,
}: {
  onZoom: (next: number) => void;
  zoom: number;
}) {
  const t = useTranslations("artifact.viewer");
  const clamp = (value: number) =>
    Math.min(Math.max(value, MIN_ZOOM), MAX_ZOOM);
  return (
    <>
      <ViewerIconButton
        disabled={zoom <= MIN_ZOOM}
        label={t("zoomOut")}
        onClick={() => onZoom(clamp(zoom / 1.25))}
      >
        <span className="text-[11px]">−</span>
      </ViewerIconButton>
      <span className="min-w-10 text-center text-xs tabular-nums text-muted-foreground">
        {Math.round(zoom * 100)}%
      </span>
      <ViewerIconButton
        disabled={zoom >= MAX_ZOOM}
        label={t("zoomIn")}
        onClick={() => onZoom(clamp(zoom * 1.25))}
      >
        <span className="text-[11px]">+</span>
      </ViewerIconButton>
    </>
  );
}

function PageJump({
  onJump,
  total,
}: {
  onJump: (page: number) => void;
  total: number;
}) {
  const t = useTranslations("artifact.viewer");
  const [value, setValue] = useState("");
  useEffect(() => setValue(""), [total]);
  if (total <= 1) {
    return null;
  }
  return (
    <form
      onSubmit={(event) => {
        event.preventDefault();
        const next = Number(value);
        if (Number.isFinite(next)) {
          onJump(Math.trunc(next));
        }
        setValue("");
      }}
    >
      <input
        aria-label={t("gotoPage")}
        className="h-7 w-14 rounded-md border border-border bg-background px-2 text-xs text-foreground tabular-nums"
        max={total}
        min={1}
        onChange={(event) => setValue(event.target.value)}
        placeholder={t("gotoPage")}
        type="number"
        value={value}
      />
    </form>
  );
}

function describe(error: unknown) {
  if ((error as { name?: string })?.name === "PasswordException") {
    return "password";
  }
  return error instanceof Error ? error.message : String(error);
}
