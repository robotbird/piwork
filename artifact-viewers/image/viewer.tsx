"use client";

import type { ArtifactViewerProps } from "@piwork/artifact-viewer-sdk";
import { Copy, RotateCw, Scan, ZoomIn, ZoomOut } from "lucide-react";
import { useTranslations } from "next-intl";
import { useCallback, useEffect, useRef, useState } from "react";
import {
  ViewerIconButton,
  ViewerState,
  ViewerToolbar,
} from "../_shared/viewer-ui";

const MIN_ZOOM = 0.1;
const MAX_ZOOM = 10;
const ZOOM_STEP = 1.25;

type NaturalSize = { height: number; width: number };

/**
 * 图片查看器：适应窗口 / 原始尺寸、缩放、旋转、复制。
 * 内容来自宿主受限读取的 Blob → 对象 URL（卸载即撤销），不直接请求 URL。
 * 位置快照：{ zoom, rotation, fit }。
 */
export default function ImageViewer({
  content,
  file,
  initialView,
  onViewChange,
}: ArtifactViewerProps) {
  const t = useTranslations("artifact.viewer");
  const zoom0 = typeof initialView.zoom === "number" ? initialView.zoom : 1;
  const rotation0 =
    typeof initialView.rotation === "number" ? initialView.rotation : 0;
  const fit0 = initialView.fit !== false;

  const [natural, setNatural] = useState<NaturalSize | null>(null);
  const [failed, setFailed] = useState(false);
  const [zoom, setZoom] = useState(zoom0);
  const [rotation, setRotation] = useState(rotation0);
  const [fitMode, setFitMode] = useState(fit0);
  const [viewport, setViewport] = useState({ height: 0, width: 0 });
  const scrollRef = useRef<HTMLDivElement>(null);

  // 宿主已把 Blob 限额读取完成；这里只创建对象 URL
  const objectUrl = useRef<string | null>(null);
  if (objectUrl.current === null && content.kind === "bytes") {
    objectUrl.current = URL.createObjectURL(content.blob);
  }
  useEffect(() => {
    const url = objectUrl.current;
    return () => {
      if (url) {
        URL.revokeObjectURL(url);
        objectUrl.current = null;
      }
    };
  }, []);

  useEffect(() => {
    const element = scrollRef.current;
    if (!element) {
      return;
    }
    const observer = new ResizeObserver(([entry]) => {
      if (!entry) {
        return;
      }
      setViewport({
        height: entry.contentRect.height,
        width: entry.contentRect.width,
      });
    });
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  // 回报阅读位置（仅标量）
  useEffect(() => {
    onViewChange({ fit: fitMode, rotation, zoom });
  }, [fitMode, onViewChange, rotation, zoom]);

  const fitScale =
    natural && viewport.width > 0 && viewport.height > 0
      ? Math.min(
          (viewport.width - 32) / natural.width,
          (viewport.height - 32) / natural.height,
          1
        )
      : 1;
  const scale = Math.max(fitMode ? fitScale * zoom : zoom, MIN_ZOOM);

  const zoomBy = useCallback((factor: number) => {
    setZoom((current) =>
      Math.min(Math.max(current * factor, MIN_ZOOM), MAX_ZOOM)
    );
  }, []);

  const zoomOut = useCallback(() => zoomBy(1 / ZOOM_STEP), [zoomBy]);
  const zoomIn = useCallback(() => zoomBy(ZOOM_STEP), [zoomBy]);
  const markFailed = useCallback(() => setFailed(true), []);
  const handleLoad = useCallback(
    (event: React.SyntheticEvent<HTMLImageElement>) =>
      setNatural({
        height: event.currentTarget.naturalHeight,
        width: event.currentTarget.naturalWidth,
      }),
    []
  );

  const handleFit = useCallback(() => {
    setFitMode(true);
    setZoom(1);
  }, []);

  const handleActualSize = useCallback(() => {
    setFitMode(false);
    setZoom(1);
  }, []);

  const handleRotate = useCallback(() => {
    setRotation((current) => (current + 90) % 360);
  }, []);

  const handleCopy = useCallback(async () => {
    if (content.kind !== "bytes") {
      return;
    }
    try {
      await navigator.clipboard.write([
        new ClipboardItem({ [content.blob.type]: content.blob }),
      ]);
    } catch {
      // 剪贴板不支持该图片格式属于增强功能失败，不影响查看
    }
  }, [content]);

  if (content.kind !== "bytes") {
    return null;
  }

  const rotated = rotation % 180 !== 0;
  const boxWidth = natural
    ? (rotated ? natural.height : natural.width) * scale
    : undefined;
  const boxHeight = natural
    ? (rotated ? natural.width : natural.height) * scale
    : undefined;

  return (
    <div className="flex h-full flex-col" data-testid="artifact-viewer-image">
      <ViewerToolbar
        end={
          natural && natural.width > 0
            ? `${natural.width} × ${natural.height}`
            : undefined
        }
      >
        <ViewerIconButton
          disabled={scale <= MIN_ZOOM}
          label={t("zoomOut")}
          onClick={zoomOut}
        >
          <ZoomOut className="size-4" />
        </ViewerIconButton>
        <span className="min-w-12 text-center text-xs tabular-nums text-muted-foreground">
          {Math.round(scale * 100)}%
        </span>
        <ViewerIconButton
          disabled={scale >= MAX_ZOOM}
          label={t("zoomIn")}
          onClick={zoomIn}
        >
          <ZoomIn className="size-4" />
        </ViewerIconButton>
        <ViewerIconButton
          active={fitMode}
          label={t("fitToWindow")}
          onClick={handleFit}
        >
          <Scan className="size-4" />
        </ViewerIconButton>
        <ViewerIconButton
          active={!fitMode}
          label={t("actualSize")}
          onClick={handleActualSize}
        >
          <span className="text-[10px] font-medium">1:1</span>
        </ViewerIconButton>
        <ViewerIconButton label={t("rotate")} onClick={handleRotate}>
          <RotateCw className="size-4" />
        </ViewerIconButton>
        <ViewerIconButton label={t("copy")} onClick={handleCopy}>
          <Copy className="size-4" />
        </ViewerIconButton>
      </ViewerToolbar>
      <div
        className="flex flex-1 overflow-auto [align-items:safe_center] [justify-content:safe_center]"
        data-slot="artifact-viewer-image-viewport"
        ref={scrollRef}
      >
        {failed ? (
          <ViewerState kind="error">{t("imageLoadFailed")}</ViewerState>
        ) : (
          // biome-ignore lint/performance/noImgElement: 源是宿主限额后的 Blob 对象 URL，next/image 优化器无法读取
          // biome-ignore lint/performance/noImgElement: 源是宿主限额后的 Blob 对象 URL，next/image 优化器无法读取
          <img
            alt={file.name}
            className="max-w-none select-none shadow-sm transition-opacity"
            draggable={false}
            height={boxHeight}
            onError={markFailed}
            onLoad={handleLoad}
            src={objectUrl.current ?? undefined}
            style={{
              height: boxHeight,
              opacity: natural ? 1 : 0,
              transform: `rotate(${rotation}deg)`,
              transformOrigin: "center",
              width: boxWidth,
            }}
            width={boxWidth}
          />
        )}
      </div>
    </div>
  );
}
