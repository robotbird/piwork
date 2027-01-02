/**
 * PPTX 隔离渲染入口（运行在 public/artifact-viewers/pptx/index.html 内，
 * 由 scripts/build-artifact-viewers.mts 用 esbuild 打成 renderer.js）。
 *
 * 文档运行在 sandbox="allow-scripts" 的 iframe（opaque origin）：拿不到
 * piwork 的 cookie / 存储 / 父页面 DOM。宿主经 parent.postMessage 下发当前
 * 文件的 ArrayBuffer（structured clone），本页只回传有限消息。
 *
 * 布局参考 ChatGPT 的演示文稿查看器：左侧缩略图栏（可折叠、当前页高亮、
 * 懒渲染）+ 右侧当前页大图（适应窗口 / 实际大小 / 比例）+ 演示模式 + 键盘翻页。
 *
 * 消息协议：
 *   宿主 → 本页：{ type: "load", bytes, width, height }
 *            { type: "goto", index }
 *            { type: "present", on: boolean }
 *            { type: "fit", mode: "fit" | "actual" | number }
 *            { type: "setThumbs", collapsed: boolean }
 *   本页 → 宿主：{ type: "bootstrapped" }
 *            { type: "ready", slides, width, height }
 *            { type: "slide", index }
 *            { type: "thumbs", collapsed: boolean }
 *            { type: "presenting", on: boolean }
 *            { type: "error", message }
 */
import { init } from "pptx-preview";

type PPTXPreviewer = ReturnType<typeof init>;

type FitMode = "actual" | "fit" | number;

type HostMessage =
  | { bytes: ArrayBuffer; collapsed: boolean; type: "setThumbs" }
  | { bytes: ArrayBuffer; height: number; type: "load"; width: number }
  | { fit: FitMode; type: "fit" }
  | { index: number; type: "goto" }
  | { on: boolean; type: "present" };

type HostEvent =
  | { message: string; type: "error" }
  | { index: number; type: "slide" }
  | { on: boolean; type: "presenting" }
  | { slides: number; type: "ready"; width: number; height: number }
  | { collapsed: boolean; type: "thumbs" }
  | { type: "bootstrapped" };

// ---------- DOM 骨架（index.html 只提供 #root） ----------
const root = document.getElementById("root") ?? document.body;
root.innerHTML = `
  <div id="app">
    <aside id="thumbs" aria-label="slides">
      <div id="thumb-list"></div>
    </aside>
    <button id="thumbs-toggle" type="button" aria-label="toggle thumbnails"></button>
    <main id="stage-wrap">
      <div id="stage-box"><div id="stage"></div></div>
    </main>
  </div>
`;
const $ = <T extends HTMLElement>(id: string): T => {
  const el = document.getElementById(id);
  if (!el) {
    throw new Error(`pptx renderer: #${id} missing`);
  }
  return el as T;
};
const app = $("app");
const thumbs = $("thumbs");
const thumbList = $("thumb-list");
const thumbsToggle = $("thumbs-toggle");
const stageWrap = $("stage-wrap");
const stageBox = $("stage-box");
const stage = $("stage");

// 样式随脚本注入（CSP 允许内联 style）
const style = document.createElement("style");
style.textContent = `
  :root { color-scheme: light; }
  html, body { margin: 0; height: 100%; background: transparent; overflow: hidden; font: 12px/1.4 system-ui, sans-serif; }
  #root { height: 100%; width: 100%; }
  #app { display: flex; height: 100%; width: 100%; }
  #thumbs { flex: 0 0 auto; width: 168px; overflow: hidden auto; padding: 8px 0 8px 8px; transition: width .2s ease, padding .2s ease; background: rgba(127,127,127,.08); }
  #app.thumbs-collapsed #thumbs { width: 0; padding: 0; }
  #thumb-list { display: flex; flex-direction: column; gap: 8px; width: 160px; }
  .thumb { position: relative; display: flex; align-items: center; gap: 6px; cursor: pointer; border: 2px solid transparent; border-radius: 8px; padding: 2px; background: transparent; }
  .thumb.active { border-color: #2563eb; }
  .thumb .num { width: 18px; text-align: right; color: #666; font-variant-numeric: tabular-nums; flex: 0 0 auto; }
  .thumb .frame { position: relative; width: 120px; aspect-ratio: var(--ratio, 16/9); overflow: hidden; border-radius: 4px; background: #fff; box-shadow: 0 0 0 1px rgba(0,0,0,.12); flex: 0 0 auto; }
  .thumb .frame .scale { position: absolute; left: 0; top: 0; transform-origin: left top; pointer-events: none; }
  .thumb .frame .placeholder { position: absolute; inset: 0; background: linear-gradient(90deg, #eee 25%, #f5f5f5 50%, #eee 75%); background-size: 200% 100%; animation: shimmer 1.2s infinite; }
  @keyframes shimmer { from { background-position: 200% 0 } to { background-position: -200% 0 } }
  #thumbs-toggle { position: absolute; left: 0; top: 8px; z-index: 2; width: 24px; height: 24px; border: 1px solid rgba(0,0,0,.15); border-radius: 6px; background: #fff; cursor: pointer; padding: 0; display: grid; place-items: center; color: #444; transition: left .2s ease; }
  #thumbs-toggle svg { width: 14px; height: 14px; }
  #app.thumbs-collapsed #thumbs-toggle { left: 8px; }
  #app:not(.thumbs-collapsed) #thumbs-toggle { left: 150px; }
  #stage-wrap { position: relative; flex: 1 1 auto; min-width: 0; overflow: auto; display: grid; place-items: center; }
  #stage-wrap.fit { overflow: hidden; }
  /* stage-box 承担缩放后的真实占位（让 grid 居中按可见尺寸计算）；
     stage 保持逻辑尺寸、以左上角为原点缩放，内容不会被推出容器 */
  #stage-box { position: relative; flex: 0 0 auto; overflow: visible; }
  #stage { position: absolute; left: 0; top: 0; transform-origin: left top; background: #fff; box-shadow: 0 1px 3px rgba(0,0,0,.25); }
  #stage .pptx-preview-wrapper { background: #fff !important; margin: 0 !important; }
  #stage .pptx-preview-slide-wrapper { margin: 0 !important; }
  /* 库自带的翻页按钮与页码：宿主工具栏 + 缩略图栏承担，且会在每次翻页后重建，
     用 CSS 隐藏而不是依赖移除时机 */
  #stage .pptx-preview-wrapper-next,
  #stage .pptx-preview-wrapper-pre,
  #stage .pptx-preview-wrapper-pagination { display: none !important; }
  .sr-only { position: absolute; width: 1px; height: 1px; overflow: hidden; clip: rect(0 0 0 0); }
  #app.presenting #thumbs, #app.presenting #thumbs-toggle { display: none; }
  #app.presenting #stage-wrap { background: #000; }
  #app.presenting #stage { box-shadow: none; }
`;
document.head.append(style);

const notify = (event: HostEvent) => window.parent.postMessage(event, "*");

// ---------- 状态 ----------
let previewer: PPTXPreviewer | null = null;
let logical = { height: 540, width: 960 };
let slideCount = 0;
let current = 0;
let fitMode: FitMode = "fit";
let thumbsCollapsed = false;
let presenting = false;
let loadSeq = 0;

// 缩略图懒渲染：每个缩略图只在接近可视区时才真正渲染
const thumbRendered = new Set<number>();
const observer = new IntersectionObserver(
  (entries) => {
    for (const entry of entries) {
      if (!entry.isIntersecting) {
        continue;
      }
      const { index } = (entry.target as HTMLElement).dataset;
      renderThumb(Number(index));
    }
  },
  { root: thumbs, rootMargin: "400px 0px" }
);

// ---------- 缩略图 ----------
function buildThumbs() {
  thumbList.replaceChildren();
  thumbRendered.clear();
  const ratio = `${logical.width} / ${logical.height}`;
  for (let i = 0; i < slideCount; i += 1) {
    const button = document.createElement("button");
    button.type = "button";
    button.className = "thumb";
    button.dataset.index = String(i);
    button.setAttribute("role", "tab");
    button.setAttribute("aria-label", `Slide ${i + 1}`);
    const num = document.createElement("span");
    num.className = "num";
    num.textContent = String(i + 1);
    const frame = document.createElement("span");
    frame.className = "frame";
    frame.style.setProperty("--ratio", ratio);
    const placeholder = document.createElement("span");
    placeholder.className = "placeholder";
    frame.append(placeholder);
    button.append(num, frame);
    button.addEventListener("click", () => goTo(i));
    thumbList.append(button);
    observer.observe(button);
  }
  syncActive();
}

/**
 * 缩略图 = 同一渲染器的小尺寸输出（库是 HTML+SVG 渲染，无 canvas 可截图）。
 * 复用已解析的 previewer：临时把第 index 页渲染到主 stage，克隆生成的 DOM
 * 放进缩略图，再恢复当前页。不重复解析文件；只在缩略图接近可视区时触发。
 */
function renderThumb(index: number) {
  if (thumbRendered.has(index) || !previewer) {
    return;
  }
  thumbRendered.add(index);
  const frame = (
    thumbList.children[index] as HTMLElement | undefined
  )?.querySelector<HTMLElement>(".frame");
  if (!frame) {
    return;
  }

  const thumbWidth = 120;
  const holder = document.createElement("div");
  holder.style.position = "absolute";
  holder.style.left = "0";
  holder.style.top = "0";
  holder.style.width = `${thumbWidth}px`;
  holder.style.height = `${(thumbWidth * logical.height) / logical.width}px`;
  holder.style.overflow = "hidden";
  const scaled = document.createElement("div");
  scaled.className = "scale";
  scaled.style.width = `${logical.width}px`;
  scaled.style.height = `${logical.height}px`;
  scaled.style.transform = `scale(${thumbWidth / logical.width})`;
  holder.append(scaled);

  try {
    previewer.renderSingleSlide(index);
    const node = stage.querySelector(`.pptx-preview-slide-wrapper-${index}`);
    if (node) {
      // cloneNode 保留库内联到元素上的 style 与 SVG；事件监听不复制（缩略图不需要）
      const clone = node.cloneNode(true) as HTMLElement;
      clone.style.position = "relative";
      clone.style.top = "0";
      clone.style.margin = "0";
      scaled.append(clone);
    }
  } catch (error) {
    // 单页缩略图渲染失败不致命：保留占位，不影响其他页与大图
    console.warn("pptx renderer: thumbnail failed", index, error);
  }
  frame.replaceChildren(holder);
  // 恢复当前页（renderSingleSlide 会移除上一页）
  try {
    if (index !== current) {
      previewer.renderSingleSlide(current);
    }
  } catch {
    // 当前页渲染失败由大图路径自行报告
  }
}

// ---------- 大图 ----------
function applyFit() {
  if (!previewer) {
    return;
  }
  // 样式刚注入 / 布局未完成时读到 0：跳过，等 ResizeObserver 或下一帧再算
  if (stageWrap.clientWidth <= 0 || stageWrap.clientHeight <= 0) {
    return;
  }
  const pad = presenting ? 0 : 32;
  const availW = stageWrap.clientWidth - pad;
  const availH = stageWrap.clientHeight - pad;
  // 允许最多放大到 2 倍：大屏下填满窗口（1280 逻辑宽在 1800+ 面板里否则只占 2/3）
  const fitScale = Math.min(availW / logical.width, availH / logical.height, 2);
  const scale = presenting
    ? Math.max(fitScale, 0.01)
    : fitMode === "fit"
      ? fitScale
      : fitMode === "actual"
        ? 1
        : fitMode;
  stage.style.width = `${logical.width}px`;
  stage.style.height = `${logical.height}px`;
  stage.style.transform = `scale(${scale})`;
  // 布局占位 = 缩放后的可见尺寸（向下取整，避免舍入后溢出触发滚动条）：
  // 居中与滚动都按它计算，幻灯片不会再被推到角落
  stageBox.style.width = `${Math.floor(logical.width * scale)}px`;
  stageBox.style.height = `${Math.floor(logical.height * scale)}px`;
  stageWrap.classList.toggle("fit", presenting || fitMode === "fit");
}

function syncActive() {
  for (const child of Array.from(thumbList.children)) {
    const el = child as HTMLElement;
    const active = Number(el.dataset.index) === current;
    el.classList.toggle("active", active);
    el.setAttribute("aria-selected", String(active));
    if (active) {
      el.scrollIntoView({ block: "nearest" });
    }
  }
}

function goTo(index: number) {
  if (!previewer || slideCount === 0) {
    return;
  }
  const target = Math.min(Math.max(index, 0), slideCount - 1);
  current = target;
  previewer.renderSingleSlide(target);
  syncActive();
  notify({ index: target, type: "slide" });
}

function setThumbs(collapsed: boolean) {
  thumbsCollapsed = collapsed;
  app.classList.toggle("thumbs-collapsed", collapsed);
  thumbsToggle.setAttribute("aria-expanded", String(!collapsed));
  notify({ collapsed, type: "thumbs" });
  requestAnimationFrame(applyFit);
}

function setPresenting(on: boolean) {
  presenting = on;
  app.classList.toggle("presenting", on);
  notify({ on, type: "presenting" });
  requestAnimationFrame(applyFit);
}

// ---------- 控件图标 ----------
thumbsToggle.innerHTML = `<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" aria-hidden="true"><rect x="1.5" y="2.5" width="13" height="11" rx="1.5"/><path d="M5.5 2.5v11"/></svg>`;
thumbsToggle.setAttribute("aria-expanded", "true");
thumbsToggle.title = "Toggle thumbnails";
thumbsToggle.addEventListener("click", () => setThumbs(!thumbsCollapsed));

// ---------- 键盘 ----------
window.addEventListener("keydown", (event) => {
  if (slideCount === 0) {
    return;
  }
  switch (event.key) {
    case "ArrowRight":
    case "ArrowDown":
    case "PageDown":
    case " ":
      event.preventDefault();
      goTo(current + 1);
      break;
    case "ArrowLeft":
    case "ArrowUp":
    case "PageUp":
      event.preventDefault();
      goTo(current - 1);
      break;
    case "Home":
      event.preventDefault();
      goTo(0);
      break;
    case "End":
      event.preventDefault();
      goTo(slideCount - 1);
      break;
    default:
      return;
  }
});

window.addEventListener("resize", applyFit);
// 缩略图栏折叠/展开有 0.2s 过渡，clientWidth 在过渡中是中间态：
// 用 ResizeObserver 等布局稳定后重新适配，避免按旧宽度算出溢出的占位
const fitObserver = new ResizeObserver(() => applyFit());
fitObserver.observe(stageWrap);
fitObserver.observe(app);

// ---------- 宿主消息 ----------
window.addEventListener("message", (event: MessageEvent<HostMessage>) => {
  if (event.source !== window.parent) {
    return;
  }
  const { data } = event;
  if (!data || typeof data !== "object") {
    return;
  }
  const { type } = data;

  if (type === "load") {
    (async () => {
      loadSeq += 1;
      const seq = loadSeq;
      try {
        previewer?.destroy();
        previewer = null;
        stage.replaceChildren();
        const { height, width } = data;
        logical = {
          height: clamp(height, 240, 2160),
          width: clamp(width, 320, 3840),
        };
        previewer = init(stage, {
          height: logical.height,
          mode: "slide",
          width: logical.width,
        });
        await previewer.preview(data.bytes);
        if (seq !== loadSeq) {
          return;
        }
        // 去掉库自带的翻页按钮与页码（宿主与缩略图栏承担）
        for (const sel of [
          ".pptx-preview-wrapper-next",
          ".pptx-preview-wrapper-pre",
          ".pptx-preview-wrapper-pagination",
        ]) {
          stage.querySelector(sel)?.remove();
        }
        slideCount = previewer.slideCount ?? 0;
        current = 0;
        buildThumbs();
        applyFit();
        // 样式注入后首帧布局尚未稳定：再等两帧以 ResizeObserver 之前的稳定尺寸重算
        requestAnimationFrame(() => requestAnimationFrame(applyFit));
        if (slideCount > 0) {
          previewer.renderSingleSlide(0);
        }
        notify({
          height: logical.height,
          slides: slideCount,
          type: "ready",
          width: logical.width,
        });
      } catch (error) {
        if (seq !== loadSeq) {
          return;
        }
        notify({
          message: error instanceof Error ? error.message : String(error),
          type: "error",
        });
      }
    })().catch((error: unknown) => {
      notify({
        message: error instanceof Error ? error.message : String(error),
        type: "error",
      });
    });
    return;
  }
  if (data.type === "goto") {
    goTo(data.index);
  } else if (data.type === "fit") {
    fitMode = data.fit;
    applyFit();
  } else if (data.type === "setThumbs") {
    setThumbs(data.collapsed);
  } else if (data.type === "present") {
    setPresenting(data.on);
  }
});

function clamp(value: number, min: number, max: number) {
  return Math.min(Math.max(Number.isFinite(value) ? value : min, min), max);
}

notify({ type: "bootstrapped" });
