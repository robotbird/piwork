"use client";

import type { ArtifactViewerProps } from "@piwork/artifact-viewer-sdk";
import { Code, Eye } from "lucide-react";
import { useTranslations } from "next-intl";
import { useCallback, useMemo, useState } from "react";
import { buildStaticDocument } from "../_shared/static-document";
import {
  ViewerIconButton,
  ViewerNotice,
  ViewerToolbar,
} from "../_shared/viewer-ui";

/**
 * HTML 查看器：默认静态预览（不执行脚本、不加载外部资源），可切换只读源码。
 * 净化与 CSP 文档组装见 _shared/static-document.ts（与 Word 查看器共用）。
 */
export default function HtmlViewer({
  content,
  initialView,
}: ArtifactViewerProps) {
  const t = useTranslations("artifact.viewer");
  const showRendered = useCallback(() => setMode("rendered"), []);
  const showSource = useCallback(() => setMode("source"), []);
  const [mode, setMode] = useState<"rendered" | "source">(
    initialView.mode === "source" ? "source" : "rendered"
  );

  const document = useMemo(
    () =>
      content.kind === "text" && mode === "rendered"
        ? buildStaticDocument(content.text)
        : null,
    [content, mode]
  );

  if (content.kind !== "text") {
    return null;
  }

  return (
    <div className="flex h-full flex-col" data-testid="artifact-viewer-html">
      <ViewerToolbar>
        <ViewerIconButton
          active={mode === "rendered"}
          label={t("rendered")}
          onClick={showRendered}
        >
          <Eye className="size-4" />
        </ViewerIconButton>
        <ViewerIconButton
          active={mode === "source"}
          label={t("source")}
          onClick={showSource}
        >
          <Code className="size-4" />
        </ViewerIconButton>
      </ViewerToolbar>
      {mode === "rendered" ? (
        <>
          <iframe
            className="flex-1 border-0 bg-background"
            referrerPolicy="no-referrer"
            sandbox=""
            srcDoc={document ?? undefined}
            title={content.text.slice(0, 80)}
          />
          <ViewerNotice>{t("sandboxNotice")}</ViewerNotice>
        </>
      ) : (
        <pre
          className="flex-1 overflow-auto bg-background px-4 py-3 font-mono text-xs leading-5 whitespace-pre-wrap break-all text-foreground"
          data-testid="artifact-viewer-html-source"
        >
          {content.text}
        </pre>
      )}
    </div>
  );
}
