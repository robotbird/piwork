"use client";

import { useTranslations } from "next-intl";
import { useCallback, useEffect, useRef, useState } from "react";
import { PANEL_WIDTH } from "@/lib/artifact-viewers/panel-state";
import { cn } from "@/lib/utils";

/**
 * 聊天区与预览面板之间的拖拽把手：按住左右拖动改变面板宽度（像素）。
 *
 * - Pointer Events + setPointerCapture：移出元素仍能跟踪，松手必触发。
 * - onPreview 在拖拽中以 rAF 节流实时上报（shell 直接应用）；onCommit 只在
 *   松手时触发一次，负责持久化。
 * - 拖拽期间给 <html> 加 col-resize / 禁选中文本，并禁用页面上 iframe 的
 *   指针事件（否则鼠标进入预览内容会丢失拖拽）。
 * - 双击或 Enter 恢复默认宽度；左右方向键微调（Shift 步长更大）。
 * - 无障碍：separator 角色 + aria-valuenow，键盘可操作。
 */
export function PanelResizeHandle({
  onCommit,
  onPreview,
  onReset,
  onResizeEnd,
  onResizeStart,
  panelWidth,
  viewportWidth,
}: {
  /** 松手时提交最终宽度（持久化） */
  onCommit: (width: number) => void;
  /** 拖拽中实时预览宽度（不持久化） */
  onPreview: (width: number) => void;
  /** 恢复默认宽度 */
  onReset: () => void;
  /** 拖拽开始 / 结束（禁用 / 恢复面板宽度过渡） */
  onResizeEnd: () => void;
  onResizeStart: () => void;
  /** 当前面板宽度（px），键盘微调的起点 */
  panelWidth: number;
  /** 视口宽度（px），用于夹取上限 */
  viewportWidth: number;
}) {
  const t = useTranslations("artifact");
  const [dragging, setDragging] = useState(false);
  const frame = useRef<number | null>(null);
  const latest = useRef(panelWidth);

  const clamp = useCallback(
    (width: number) => {
      // 给聊天区至少留 320px；面板夹在 [min, min(max, 视口-320)]
      const maxByViewport = Math.max(viewportWidth - 320, PANEL_WIDTH.min);
      return Math.min(
        Math.max(width, PANEL_WIDTH.min),
        Math.min(PANEL_WIDTH.max, maxByViewport)
      );
    },
    [viewportWidth]
  );

  const onPointerDown = useCallback(
    (event: React.PointerEvent<HTMLDivElement>) => {
      if (event.button !== 0) {
        return;
      }
      event.preventDefault();
      event.currentTarget.setPointerCapture(event.pointerId);
      latest.current = panelWidth;
      setDragging(true);
      onResizeStart();
    },
    [onResizeStart, panelWidth]
  );

  const onPointerMove = useCallback(
    (event: React.PointerEvent<HTMLDivElement>) => {
      if (!dragging) {
        return;
      }
      const { clientX } = event;
      if (frame.current !== null) {
        return;
      }
      frame.current = requestAnimationFrame(() => {
        frame.current = null;
        latest.current = clamp(viewportWidth - clientX);
        onPreview(latest.current);
      });
    },
    [clamp, dragging, onPreview, viewportWidth]
  );

  const endDrag = useCallback(
    (event: React.PointerEvent<HTMLDivElement>) => {
      if (!dragging) {
        return;
      }
      if (event.currentTarget.hasPointerCapture(event.pointerId)) {
        event.currentTarget.releasePointerCapture(event.pointerId);
      }
      if (frame.current !== null) {
        cancelAnimationFrame(frame.current);
        frame.current = null;
      }
      setDragging(false);
      onResizeEnd();
      onCommit(latest.current);
    },
    [dragging, onCommit, onResizeEnd]
  );

  useEffect(() => {
    if (!dragging) {
      return;
    }
    const root = document.documentElement;
    const frames = Array.from(document.querySelectorAll("iframe"));
    const previous = frames.map((f) => f.style.pointerEvents);
    root.style.cursor = "col-resize";
    root.style.userSelect = "none";
    root.style.touchAction = "none";
    for (const f of frames) {
      f.style.pointerEvents = "none";
    }
    return () => {
      root.style.cursor = "";
      root.style.userSelect = "";
      root.style.touchAction = "";
      frames.forEach((f, i) => {
        f.style.pointerEvents = previous[i] ?? "";
      });
    };
  }, [dragging]);

  const onKeyDown = useCallback(
    (event: React.KeyboardEvent<HTMLDivElement>) => {
      const step = event.shiftKey ? 64 : 16;
      let next = latest.current;
      switch (event.key) {
        case "ArrowLeft":
          next = clamp(latest.current + step);
          break;
        case "ArrowRight":
          next = clamp(latest.current - step);
          break;
        case "Enter":
        case " ":
          event.preventDefault();
          onReset();
          return;
        default:
          return;
      }
      event.preventDefault();
      latest.current = next;
      onCommit(next);
    },
    [clamp, onCommit, onReset]
  );

  return (
    // biome-ignore lint/a11y/useSemanticElements: 可拖拽分隔条按 ARIA window-splitter 模式使用 div[role=separator]（<hr> 不支持指针交互与 aria-valuenow）
    <div
      aria-label={t("resizePanel")}
      aria-orientation="vertical"
      aria-valuemax={PANEL_WIDTH.max}
      aria-valuemin={PANEL_WIDTH.min}
      aria-valuenow={panelWidth}
      className={cn(
        "group relative z-10 w-2 shrink-0 cursor-col-resize touch-none select-none outline-none",
        // 命中区域 8px；视觉线 2px 居中，hover / 拖拽 / 聚焦时高亮
        "before:absolute before:inset-y-0 before:left-1/2 before:w-0.5 before:-translate-x-1/2 before:bg-border/70 before:transition-colors before:content-['']",
        "hover:before:bg-primary/60 focus-visible:before:bg-primary",
        dragging && "before:bg-primary"
      )}
      data-testid="artifact-panel-resize-handle"
      onDoubleClick={onReset}
      onKeyDown={onKeyDown}
      onPointerCancel={endDrag}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={endDrag}
      role="separator"
      tabIndex={0}
    />
  );
}
