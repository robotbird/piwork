"use client";

import type { ArtifactViewerProps } from "@piwork/artifact-viewer-sdk";
import { Copy, WrapText } from "lucide-react";
import { useTranslations } from "next-intl";
import { useCallback, useEffect, useRef, useState } from "react";
import { cn } from "@/lib/utils";
import { ViewerIconButton, ViewerToolbar } from "../_shared/viewer-ui";

const INITIAL_LINE_CAP = 5000;
const LINE_BATCH = 5000;

/**
 * 纯文本 / 源码查看器：行号、自动换行、复制；大文件分批渲染行。
 * 位置快照：{ wrap, scrollTop }。
 */
export default function TextViewer({
  content,
  initialView,
  onViewChange,
}: ArtifactViewerProps) {
  const t = useTranslations("artifact.viewer");
  const [wrap, setWrap] = useState(initialView.wrap === true);
  const [visibleLines, setVisibleLines] = useState(INITIAL_LINE_CAP);
  const [lines, setLines] = useState<string[]>([]);
  const scrollRef = useRef<HTMLDivElement>(null);

  const text = content.kind === "text" ? content.text : "";
  const { scrollTop } = initialView;
  useEffect(() => {
    setLines(splitLines(text));
    setVisibleLines(INITIAL_LINE_CAP);
  }, [text]);

  useEffect(() => {
    setWrap(initialView.wrap === true);
  }, [initialView.wrap]);

  // 恢复滚动位置：内容变化或首次挂载后，等一帧让行渲染完成
  useEffect(() => {
    const element = scrollRef.current;
    if (element && lines.length > 0 && typeof scrollTop === "number") {
      requestAnimationFrame(() => {
        element.scrollTo({ top: scrollTop });
      });
    }
  }, [lines.length, scrollTop]);
  const handleScroll = useCallback(() => {
    const element = scrollRef.current;
    if (!element) {
      return;
    }
    onViewChange({ scrollTop: Math.round(element.scrollTop) });
  }, [onViewChange]);

  const toggleWrap = useCallback(() => setWrap((current) => !current), []);
  const showMore = useCallback(
    () => setVisibleLines((current) => current + LINE_BATCH),
    []
  );

  const handleCopy = useCallback(async () => {
    try {
      await navigator.clipboard.writeText(lines.join("\n"));
    } catch {
      // 剪贴板不可用不影响查看
    }
  }, [lines]);

  if (content.kind !== "text") {
    return null;
  }

  return (
    <div className="flex h-full flex-col" data-testid="artifact-viewer-text">
      <ViewerToolbar end={t("lineCount", { count: lines.length })}>
        <ViewerIconButton
          active={wrap}
          label={t("wrapLines")}
          onClick={toggleWrap}
        >
          <WrapText className="size-4" />
        </ViewerIconButton>
        <ViewerIconButton
          disabled={lines.length === 0}
          label={t("copy")}
          onClick={handleCopy}
        >
          <Copy className="size-4" />
        </ViewerIconButton>
      </ViewerToolbar>
      <div
        className="flex-1 overflow-auto bg-background"
        data-slot="artifact-viewer-text-body"
        onScroll={handleScroll}
        ref={scrollRef}
      >
        <table className="border-collapse font-mono text-xs leading-5">
          <tbody>
            {lines.slice(0, visibleLines).map((line, index) => (
              // 行列表只追加、不重排，index 作为 key 是安全的
              // biome-ignore lint/suspicious/noArrayIndexKey: append-only line list
              <tr key={index}>
                <td className="sticky left-0 select-none border-r border-border/40 bg-sidebar px-3 text-right text-muted-foreground/70 tabular-nums">
                  {index + 1}
                </td>
                <td
                  className={cn(
                    "px-4 text-foreground",
                    wrap ? "whitespace-pre-wrap break-all" : "whitespace-pre"
                  )}
                >
                  {line.length > 0 ? line : " "}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        {lines.length > visibleLines ? (
          <div className="flex justify-center py-4">
            <button
              className="rounded-md border border-border bg-background px-3 py-1.5 text-xs text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
              onClick={showMore}
              type="button"
            >
              {t("showMoreLines", {
                count: Math.min(LINE_BATCH, lines.length - visibleLines),
              })}
            </button>
          </div>
        ) : null}
      </div>
    </div>
  );
}

function splitLines(text: string) {
  const lines = text.split("\n");
  if (lines.length > 1 && lines.at(-1) === "") {
    lines.pop();
  }
  return lines;
}
