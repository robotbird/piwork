/**
 * PPTX 隔离渲染入口（运行在 public/artifact-viewers/pptx/index.html 内，
 * 由 scripts/build-artifact-viewers.mts 用 esbuild 打成 renderer.js）。
 *
 * 文档运行在 sandbox="allow-scripts" 的 iframe（opaque origin）：拿不到
 * piwork 的 cookie / 存储 / 父页面 DOM。宿主经 parent.postMessage 下发当前
 * 文件的 ArrayBuffer（structured clone），本页只回传有限消息。
 *
 * 消息协议：
 *   宿主 → 本页：{ type: "load", bytes, width, height } | { type: "goto", index }
 *   本页 → 宿主：{ type: "bootstrapped" } | { type: "ready", slides }
 *               | { type: "slide", index } | { type: "error", message }
 */
import { init } from "pptx-preview";

type PPTXPreviewer = ReturnType<typeof init>;

type HostMessage =
  | { bytes: ArrayBuffer; height: number; type: "load"; width: number }
  | { index: number; type: "goto" };

const stageElement = document.getElementById("stage");
if (!stageElement) {
  throw new Error("pptx renderer: #stage missing");
}
const stage: HTMLElement = stageElement;

const notify = (message: Record<string, unknown>) =>
  window.parent.postMessage(message, "*");

let previewer: PPTXPreviewer | null = null;
let logicalSize = { height: 540, width: 960 };
let loadSeq = 0;

function fit() {
  // 以逻辑尺寸渲染，CSS 缩放到视口；不重新解析文件
  const scale = Math.min(
    window.innerWidth / logicalSize.width,
    window.innerHeight / logicalSize.height,
    1
  );
  stage.style.width = `${logicalSize.width}px`;
  stage.style.height = `${logicalSize.height}px`;
  stage.style.transform = `scale(${scale})`;
}

window.addEventListener("resize", fit);

window.addEventListener("message", (event: MessageEvent<HostMessage>) => {
  if (event.source !== window.parent) {
    return;
  }
  const data = event.data;
  if (!data || typeof data !== "object") {
    return;
  }
  if (data.type === "load") {
    // biome-ignore lint/complexity/noVoid: 事件回调不等待 Promise
    void (async () => {
      loadSeq += 1;
      const seq = loadSeq;
      try {
        previewer?.destroy();
        previewer = null;
        stage.replaceChildren();
        const { height, width } = data;
    logicalSize = {
      height: clamp(height, 240, 2160),
      width: clamp(width, 320, 3840),
    };
        previewer = init(stage, {
          height: logicalSize.height,
          mode: "slide",
          renderer: "canvas",
          width: logicalSize.width,
        });
        await previewer.preview(data.bytes);
        if (seq !== loadSeq) {
          return;
        }
        fit();
        notify({ slides: previewer.slideCount, type: "ready" });
      } catch (error) {
        if (seq !== loadSeq) {
          return;
        }
        notify({
          message: error instanceof Error ? error.message : String(error),
          type: "error",
        });
      }
    })();
    return;
  }
  if (data.type === "goto" && previewer) {
    const total = previewer.slideCount;
    const target = Math.min(
      Math.max(data.index | 0, 0),
      Math.max(total - 1, 0)
    );
    while (previewer.currentIndex < target) {
      previewer.renderNextSlide();
    }
    while (previewer.currentIndex > target) {
      previewer.renderPreSlide();
    }
    notify({ index: previewer.currentIndex, type: "slide" });
  }
});

// 报告库内置翻页按钮触发的页码变化
const observer = new MutationObserver(() => {
  if (previewer) {
    notify({ index: previewer.currentIndex, type: "slide" });
  }
});
observer.observe(stage, { childList: true, subtree: true });

function clamp(value: number, min: number, max: number) {
  return Math.min(Math.max(Number.isFinite(value) ? value : min, min), max);
}

notify({ type: "bootstrapped" });
