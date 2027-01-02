import createDOMPurify from "dompurify";

/**
 * 静态安全文档：把不可信的 HTML 片段净化后组装成带限制性 CSP 的独立文档，
 * 供 `<iframe sandbox="" srcDoc>` 使用。HTML 与 Word（docx → HTML）查看器共用。
 *
 * 双重保障：DOMPurify 白名单剥离可执行 / 可联网构造；宿主写入的 CSP 在任何
 * 不可信内容之前生效，即使净化遗漏也不会执行脚本或联网。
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

const FORBID_TAGS = [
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
];

const FORBID_ATTR = [
  "srcset",
  "action",
  "formaction",
  "background",
  "poster",
  "ping",
  "http-equiv",
  "on*",
];

const BASE_STYLE =
  "html{color-scheme:light dark}body{margin:16px;font:14px/1.6 system-ui,sans-serif;color:CanvasText;background:Canvas}" +
  "img{max-width:100%;height:auto}pre{white-space:pre-wrap}" +
  "table{border-collapse:collapse}td,th{border:1px solid #9994;padding:4px 8px;vertical-align:top}" +
  "h1,h2,h3,h4{margin:1em 0 .4em}p{margin:.4em 0}ul,ol{padding-left:1.6em}";

export function sanitizeHtml(body: string): string {
  const purifier = createDOMPurify(window);
  purifier.setConfig({
    ALLOW_DATA_ATTR: false,
    ALLOW_UNKNOWN_PROTOCOLS: false,
    ALLOWED_ATTR,
    ALLOWED_TAGS,
    ALLOWED_URI_REGEXP,
    FORBID_ATTR,
    FORBID_TAGS,
    KEEP_CONTENT: true,
    RETURN_DOM: false,
    SANITIZE_DOM: true,
    SANITIZE_NAMED_PROPS: true,
    WHOLE_DOCUMENT: false,
  });
  // style 标签整体禁掉（CSP 只允许内联 style 属性），因此只保留 body 片段
  return purifier.sanitize(body) as string;
}

export function buildStaticDocument(body: string, extraStyle = ""): string {
  const safe = sanitizeHtml(body);
  const csp = STATIC_CSP.replaceAll('"', "&quot;");
  const head = `<!doctype html><html><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="${csp}"><meta name="referrer" content="no-referrer"><style>${BASE_STYLE}${extraStyle}</style></head><body>`;
  return `${head}${safe}</body></html>`;
}
