"use client";

import type { ArtifactViewerProps } from "@piwork/artifact-viewer-sdk";
import createDOMPurify from "dompurify";
import { Code, Eye } from "lucide-react";
import { useTranslations } from "next-intl";
import { useCallback, useMemo, useState } from "react";
import {
  ViewerIconButton,
  ViewerNotice,
  ViewerToolbar,
} from "../_shared/viewer-ui";

/**
 * 静态策略基线（设计文档 §6）：由宿主在**任何不可信内容之前**写入，
 * 净化与 CSP 双重保障——即使净化遗漏，浏览器也不会执行脚本或联网。
 */
const STATIC_CSP = [
  "default-src 'none'",
  "script-src 'none'",
  "style-src 'unsafe-inline'",
  "img-src data:",
  "connect-src 'none'",
  "frame-src 'none'",
  "object-src 'none'",
  "base-uri 'none'",
  "form-action 'none'",
].join("; ");

/** 只保留排版所需的标签与样式；去掉一切可执行、可导航、可联网的构造 */
const ALLOWED_TAGS = [
  "a",
  "abbr",
  "b",
  "blockquote",
  "br",
  "caption",
  "code",
  "col",
  "colgroup",
  "dd",
  "del",
  "details",
  "div",
  "dl",
  "dt",
  "em",
  "figcaption",
  "figure",
  "font",
  "h1",
  "h2",
  "h3",
  "h4",
  "h5",
  "h6",
  "hr",
  "i",
  "img",
  "ins",
  "kbd",
  "li",
  "mark",
  "ol",
  "p",
  "pre",
  "q",
  "s",
  "small",
  "span",
  "strike",
  "strong",
  "sub",
  "summary",
  "sup",
  "table",
  "tbody",
  "td",
  "tfoot",
  "th",
  "thead",
  "tr",
  "u",
  "ul",
  "svg",
  "path",
  "circle",
  "rect",
  "line",
  "polyline",
  "polygon",
  "g",
  "text",
  "title",
  "defs",
  "tspan",
  "ellipse",
];
const ALLOWED_ATTR = [
  "align",
  "alt",
  "bgcolor",
  "border",
  "cellpadding",
  "cellspacing",
  "class",
  "colspan",
  "color",
  "datetime",
  "height",
  "href",
  "id",
  "lang",
  "rowspan",
  "span",
  "src",
  "style",
  "title",
  "type",
  "valign",
  "width",
  "xmlns",
  "viewBox",
  "d",
  "fill",
  "stroke",
  "stroke-width",
  "cx",
  "cy",
  "r",
  "rx",
  "ry",
  "x",
  "x1",
  "x2",
  "y",
  "y1",
  "y2",
  "points",
  "transform",
  "opacity",
  "font-size",
  "text-anchor",
  "font-family",
  "font-weight",
];
/** 允许的协议：只允许片段锚点与 data: 栅格图；外链一律剥离 */
const ALLOWED_URI_REGEXP = /^(?:#|data:image\/(?:png|gif|jpe?g|webp);base64,)/i;

/**
 * HTML 查看器：默认静态预览（不执行脚本、不加载外部资源），可切换只读源码。
 *
 * 与原型的差别：原型直接把原文放进 allow-scripts 的 srcDoc，等于打开文件即
 * 执行其中的脚本。这里改为：净化 → 宿主生成带 CSP 的新文档 → sandbox=""
 * （无任何权限）的 iframe。需要运行脚本的交互式预览不在首版范围内。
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

  const document = useMemo(() => {
    if (content.kind !== "text" || mode !== "rendered") {
      return null;
    }
    const purifier = createDOMPurify(window);
    purifier.setConfig({
      ALLOW_DATA_ATTR: false,
      ALLOW_UNKNOWN_PROTOCOLS: false,
      ALLOWED_ATTR,
      ALLOWED_TAGS,
      ALLOWED_URI_REGEXP,
      FORBID_ATTR: [
        "srcset",
        "action",
        "formaction",
        "background",
        "poster",
        "ping",
        "http-equiv",
        "on*",
      ],
      FORBID_TAGS: [
        "script",
        "style",
        "link",
        "meta",
        "base",
        "form",
        "input",
        "button",
        "textarea",
        "select",
        "iframe",
        "object",
        "embed",
        "video",
        "audio",
        "source",
        "map",
        "area",
        "dialog",
        "template",
        "noscript",
      ],
      KEEP_CONTENT: true,
      RETURN_DOM: false,
      SANITIZE_DOM: true,
      SANITIZE_NAMED_PROPS: true,
      WHOLE_DOCUMENT: false,
    });
    // style 标签整体禁掉（CSP 只允许内联 style 属性），因此这里只保留 body 片段
    const body = purifier.sanitize(content.text) as string;
    return `<!doctype html><html><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="${STATIC_CSP.replaceAll('"', "&quot;")}"><meta name="referrer" content="no-referrer"><style>html{color-scheme:light dark}body{margin:16px;font:14px/1.6 system-ui,sans-serif;color:CanvasText;background:Canvas}img{max-width:100%}pre{white-space:pre-wrap}table{border-collapse:collapse}td,th{border:1px solid #9994;padding:2px 6px}</style></head><body>${body}</body></html>`;
  }, [content, mode]);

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
