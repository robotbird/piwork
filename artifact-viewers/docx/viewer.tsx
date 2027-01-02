"use client";

import type { ArtifactViewerProps } from "@piwork/artifact-viewer-sdk";
import { useTranslations } from "next-intl";
import { useEffect, useState } from "react";
import { buildStaticDocument } from "../_shared/static-document";
import { ViewerNotice, ViewerState, ViewerToolbar } from "../_shared/viewer-ui";

/** 解析超时（设计文档 §5）：不含网络传输 */
const PARSE_TIMEOUT_MS = 15_000;

type LoadState =
  | { document: string; kind: "ready" }
  | { kind: "loading" }
  | { kind: "timeout" }
  | { message: string; kind: "error" };

/**
 * Word 查看器：mammoth 把 docx 转为语义 HTML（标题 / 段落 / 列表 / 表格 /
 * 内嵌图片 → data: URI），再交给与 HTML 查看器相同的静态沙箱：净化 + CSP +
 * sandbox=""。因此文档里的宏、外链、嵌入对象都不会执行。
 *
 * mammoth 依赖浏览器 DOM，只能在主线程解析；用超时兜底避免异常文件卡死。
 * iframe 内部滚动受 sandbox + CSP 保护（无脚本），无法回报滚动位置：Word
 * 预览不记录阅读位置，不做无法兑现的承诺。
 */
export default function DocxViewer({
  content,
  onStatus,
  signal,
}: ArtifactViewerProps) {
  const t = useTranslations("artifact.viewer");
  const [state, setState] = useState<LoadState>({ kind: "loading" });

  // biome-ignore lint/correctness/useExhaustiveDependencies: onStatus 稳定；signal 随文件固定
  useEffect(() => {
    if (content.kind !== "bytes") {
      return;
    }
    let cancelled = false;
    const timer = setTimeout(() => {
      if (!cancelled) {
        setState({ kind: "timeout" });
        onStatus("failed", "timeout");
      }
    }, PARSE_TIMEOUT_MS);

    (async () => {
      try {
        const mammoth = await import("mammoth/mammoth.browser");
        const result = await mammoth.convertToHtml(
          { arrayBuffer: await content.blob.arrayBuffer() },
          {
            // 图片内联为 data: URI（CSP 的 img-src data: 放行）；外部关系一律不跟随
            convertImage: mammoth.images.imgElement((image) =>
              image.readAsBase64String().then((b64) => ({
                src: `data:${image.contentType};base64,${b64}`,
              }))
            ),
            ignoreEmptyParagraphs: true,
          }
        );
        if (cancelled) {
          return;
        }
        setState({
          document: buildStaticDocument(result.value),
          kind: "ready",
        });
        onStatus("ready");
      } catch (error) {
        if (cancelled || signal.aborted) {
          return;
        }
        const message = error instanceof Error ? error.message : String(error);
        setState({ kind: "error", message });
        onStatus("invalid", message);
      } finally {
        clearTimeout(timer);
      }
    })();

    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [content, signal]);

  if (content.kind !== "bytes") {
    return null;
  }

  return (
    <div className="flex h-full flex-col" data-testid="artifact-viewer-docx">
      <ViewerToolbar end={t("readOnly")} />
      {state.kind === "loading" ? (
        <ViewerState kind="loading">{t("loading")}</ViewerState>
      ) : state.kind === "timeout" ? (
        <ViewerState kind="error">{t("parseTimeout")}</ViewerState>
      ) : state.kind === "error" ? (
        <ViewerState kind="error">{t("parseFailed")}</ViewerState>
      ) : (
        <iframe
          className="flex-1 border-0 bg-background"
          referrerPolicy="no-referrer"
          sandbox=""
          srcDoc={state.document}
          title="Word"
        />
      )}
      <ViewerNotice>{t("fidelityNotice")}</ViewerNotice>
    </div>
  );
}
