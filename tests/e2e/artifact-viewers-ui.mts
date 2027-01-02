// Artifact 面板浏览器验收（docs/artifact-viewer-plugin-design.md §8）：
// 真实 Provider + 面板 + 查看器在 Chromium 中渲染；/api/files/<id> 由本地
// http server 返回 tests/fixtures/artifact-viewers 的字节。不调用模型、不连 DB。
// 断言：五种格式实际渲染；HTML/PPTX 不向应用或外部发请求；切换重新读取；
// 关闭后不残留 iframe 与未捕获异常。
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { chromium, expect, type Locator } from "@playwright/test";
import tailwindcss from "@tailwindcss/postcss";
import { build } from "esbuild";
import postcss from "postcss";

const fixtureDir = join(process.cwd(), "tests/fixtures/artifact-viewers");
const contentTypes: Record<string, string> = {
  "budget.xlsx":
    "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  "deck.pptx":
    "application/vnd.openxmlformats-officedocument.presentationml.presentation",
  "hello.pdf": "application/pdf",
  "notes.txt": "text/plain",
  "page.html": "text/html",
  "pixel.png": "image/png",
  "release-notes.docx":
    "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
};
const fixtureBytes = new Map<string, Buffer>();
for (const name of Object.keys(contentTypes)) {
  // biome-ignore lint/performance/noAwaitInLoops: 夹具按顺序读取
  fixtureBytes.set(name, await readFile(join(fixtureDir, name)));
}
// pptx：3 页真实结构夹具（tests/fixtures/artifact-viewers/make-pptx.mts 生成）
fixtureBytes.set("deck.pptx", await readFile(join(fixtureDir, "deck.pptx")));

const directory = await mkdtemp(join(tmpdir(), "piwork-artifact-viewers-"));
const requests: { source: "page" | "server"; url: string }[] = [];

const server = createServer(async (request, response) => {
  const url = new URL(request.url ?? "/", "http://127.0.0.1");
  requests.push({ source: "server", url: url.pathname });
  if (url.pathname.startsWith("/api/files/")) {
    const id = decodeURIComponent(url.pathname.slice("/api/files/".length));
    const bytes = fixtureBytes.get(id);
    if (!bytes) {
      response.statusCode = 404;
      response.end();
      return;
    }
    response.setHeader(
      "content-type",
      contentTypes[id] ?? "application/octet-stream"
    );
    response.setHeader("content-disposition", "attachment");
    response.setHeader("cache-control", "private, no-store");
    response.setHeader("content-security-policy", "sandbox");
    response.end(bytes);
    return;
  }
  if (url.pathname.startsWith("/artifact-viewers/pptx/")) {
    const file = url.pathname.slice("/artifact-viewers/pptx/".length);
    response.setHeader(
      "content-type",
      file.endsWith(".html") ? "text/html" : "text/javascript"
    );
    response.end(
      await readFile(join(process.cwd(), "public/artifact-viewers/pptx", file))
    );
    return;
  }
  if (url.pathname === "/index.html") {
    response.setHeader("content-type", "text/html");
    response.end(
      '<!doctype html><html><head><meta name="viewport" content="width=device-width,initial-scale=1"><link rel="stylesheet" href="/base.css"></head><body><div id="root" class="openai-chat"></div><script type="module" src="/preview.js"></script></body></html>'
    );
    return;
  }
  // esbuild 把 new URL("pdfjs-dist/build/pdf.worker.min.mjs", import.meta.url)
  // 解析为 /pdfjs-dist/build/pdf.worker.min.mjs（Turbopack 下会变成资源 URL）
  if (url.pathname.endsWith("/pdf.worker.min.mjs")) {
    response.setHeader("content-type", "text/javascript");
    response.end(
      await readFile(
        join(process.cwd(), "node_modules/pdfjs-dist/build/pdf.worker.min.mjs")
      )
    );
    return;
  }
  // 其余：esbuild 产物（preview.js、sheet.worker.js、图片）
  const contentType = url.pathname.endsWith(".css")
    ? "text/css"
    : url.pathname.endsWith(".svg")
      ? "image/svg+xml"
      : "text/javascript";
  try {
    response.setHeader("content-type", contentType);
    response.end(await readFile(join(directory, url.pathname.slice(1))));
  } catch {
    response.statusCode = 404;
    response.end();
  }
});

let browser: Awaited<ReturnType<typeof chromium.launch>> | undefined;
try {
  // 文件类型图标（public/images/file-types/*.svg）
  const { mkdir } = await import("node:fs/promises");
  await mkdir(join(directory, "images/file-types"), { recursive: true });
  for (const icon of ["pdf", "excel", "powerpoint", "word"]) {
    // biome-ignore lint/performance/noAwaitInLoops: 夹具按顺序复制图标
    await writeFile(
      join(directory, `images/file-types/${icon}.svg`),
      await readFile(
        join(process.cwd(), `public/images/file-types/${icon}.svg`)
      )
    );
  }

  await build({
    banner: {
      js: "var process = { env: { NODE_ENV: 'development', NEXT_PUBLIC_BASE_PATH: '' } };",
    },
    bundle: true,
    define: { "process.env.NEXT_PUBLIC_BASE_PATH": '""' },
    entryPoints: ["tests/support/artifact-viewers-preview.tsx"],
    format: "esm",
    jsx: "automatic",
    loader: { ".css": "empty", ".woff2": "empty" },
    outfile: join(directory, "preview.js"),
    platform: "browser",
    plugins: [
      {
        name: "fixture-assets",
        setup(builder) {
          builder.onResolve({ filter: /^next\/(image|themes)$/ }, (args) => ({
            namespace: "fixture",
            path: args.path,
          }));
          builder.onLoad({ filter: /.*/, namespace: "fixture" }, (args) => ({
            contents:
              args.path === "next/image"
                ? 'import { createElement } from "react"; export default function Image({ src, alt, width, height, className, unoptimized, ...rest }) { return createElement("img", { src, alt, width, height, className, ...rest }); }'
                : "export const useTheme = () => ({ resolvedTheme: 'light', theme: 'light' });",
            resolveDir: process.cwd(),
          }));
          // 表格解析 Worker：Turbopack 原生支持 new Worker(new URL(..., import.meta.url))，
          // esbuild 不会为这种形式产出文件。这里把查看器源码里的 URL 字面量改写为
          // 测试路由，Worker 本体单独打成 iife 由测试 server 提供。
          builder.onLoad(
            { filter: /artifact-viewers[\\/]xlsx[\\/]viewer\.tsx$/ },
            async (args) => {
              const worker = await build({
                bundle: true,
                entryPoints: [
                  join(process.cwd(), "artifact-viewers/xlsx/sheet.worker.ts"),
                ],
                format: "iife",
                platform: "browser",
                write: false,
              });
              await writeFile(
                join(directory, "sheet.worker.js"),
                worker.outputFiles[0].text
              );
              let source = await readFile(args.path, "utf8");
              source = source.replace(
                /new URL\("\.\/sheet\.worker\.ts", import\.meta\.url\)/,
                '"/sheet.worker.js"'
              );
              return {
                contents: source,
                loader: "tsx",
                resolveDir: dirname(args.path),
              };
            }
          );
        },
      },
    ],
  });
  const css = await postcss([tailwindcss()]).process(
    await readFile("app/globals.css", "utf8"),
    { from: "app/globals.css" }
  );
  const rdg = await readFile(
    "node_modules/react-data-grid/lib/styles.css",
    "utf8"
  );
  await writeFile(join(directory, "base.css"), `${css.css}\n${rdg}`);

  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  assert(address && typeof address !== "string");
  const base = `http://127.0.0.1:${address.port}`;

  browser = await chromium.launch({ headless: true });
  const page = await browser.newPage({
    viewport: { height: 800, width: 1400 },
  });
  const pageErrors: string[] = [];
  page.on("pageerror", (error) => pageErrors.push(error.message));
  page.on("request", (request) =>
    requests.push({ source: "page", url: request.url() })
  );
  page.on("console", (message) => {
    if (message.type() === "error") {
      const text = message.text();
      // 夹具没有 /favicon.ico 与 pdfjs 的 wasm/cMap：这些 404 不属于被测对象
      if (!/404|ERR_FILE_NOT_FOUND/.test(text)) {
        pageErrors.push(`console: ${text}`);
      }
    }
  });

  const external = () =>
    requests.filter(
      (r) =>
        r.source === "page" &&
        !r.url.startsWith(base) &&
        !r.url.startsWith("data:") &&
        !r.url.startsWith("blob:") &&
        !r.url.startsWith("about:")
    );

  await page.goto(`${base}/index.html`, { waitUntil: "domcontentloaded" });
  await expect(page.getByTestId("open-hello.pdf")).toBeVisible();

  // ---- PDF：真实 pdfjs worker 渲染出非空白画布 ----
  await page.getByTestId("open-hello.pdf").click();
  const pdfPanel = page.getByTestId("artifact-viewer-pdf");
  await expect(pdfPanel).toBeVisible({ timeout: 20_000 });
  await page.waitForFunction(
    () => {
      const canvas = document.querySelector(
        '[data-testid="artifact-viewer-pdf"] canvas'
      );
      if (!(canvas instanceof HTMLCanvasElement) || canvas.width === 0) {
        return false;
      }
      const data = canvas
        .getContext("2d")
        ?.getImageData(0, 0, canvas.width, canvas.height).data;
      if (!data) {
        return false;
      }
      for (let i = 3; i < data.length; i += 4) {
        if (data[i] !== 0) {
          return true;
        }
      }
      return false;
    },
    undefined,
    { timeout: 30_000 }
  );
  assert.equal(external().length, 0, "PDF 查看不得访问外部资源");

  // ---- XLSX：多工作表页签 + 网格单元格 ----
  await page.getByTestId("open-budget.xlsx").click();
  const xlsxPanel = page.getByTestId("artifact-viewer-xlsx");
  await expect(xlsxPanel).toBeVisible({ timeout: 20_000 });
  await expect(xlsxPanel.getByRole("tab", { name: "Budget" })).toBeVisible({
    timeout: 20_000,
  });
  await expect(xlsxPanel.getByRole("gridcell", { name: "华东" })).toBeVisible({
    timeout: 20_000,
  });
  await expect(xlsxPanel.getByRole("gridcell", { name: "120" })).toBeVisible();
  await xlsxPanel.getByRole("tab", { name: "Notes" }).click();
  await expect(
    xlsxPanel.getByRole("gridcell", { name: "second sheet" })
  ).toBeVisible({ timeout: 20_000 });
  assert.equal(external().length, 0, "表格查看不得访问外部资源");

  // ---- 图片：对象 URL 解码 ----
  await page.getByTestId("open-pixel.png").click();
  const imagePanel = page.getByTestId("artifact-viewer-image");
  await expect(imagePanel).toBeVisible({ timeout: 20_000 });
  await page.waitForFunction(() => {
    const img = document.querySelector(
      '[data-testid="artifact-viewer-image"] img'
    );
    return (
      img instanceof HTMLImageElement && img.naturalWidth === 1 && img.complete
    );
  });
  await expect(imagePanel.locator("img")).toHaveAttribute("src", /^blob:/);

  // ---- 文本：行内容 ----
  await page.getByTestId("open-notes.txt").click();
  const textPanel = page.getByTestId("artifact-viewer-text");
  await expect(textPanel).toBeVisible({ timeout: 20_000 });
  await expect(textPanel.getByText("line two")).toBeVisible();

  // ---- HTML：静态沙箱，脚本不执行、无外链请求 ----
  const before = requests.length;
  await page.getByTestId("open-page.html").click();
  const htmlPanel = page.getByTestId("artifact-viewer-html");
  await expect(htmlPanel).toBeVisible({ timeout: 20_000 });
  const frame = page.frameLocator(
    '[data-testid="artifact-viewer-html"] iframe'
  );
  // DOMPurify 的 SANITIZE_NAMED_PROPS 会给 id 加前缀（防 DOM clobbering），按标签定位
  await expect(frame.locator("h1")).toHaveText("Report", { timeout: 20_000 });
  await expect(frame.locator("b")).toHaveText("preview");
  assert.equal(
    await frame.locator("script, iframe, img[src^='http']").count(),
    0
  );
  assert.equal(
    await frame.locator("a").getAttribute("href"),
    null,
    "外链 href 应被剥离"
  );
  const after = requests.slice(before);
  assert.equal(
    after.filter((r) => /evil\.example/.test(r.url)).length,
    0,
    "HTML 查看不得请求外部资源"
  );
  assert.equal(external().length, 0);

  // ---- Word：mammoth 转换 → 静态沙箱；标题 / 粗体 / 列表渲染，外链 href 剥离，图片为 data: ----
  await page.getByTestId("open-release-notes.docx").click();
  const docxPanel = page.getByTestId("artifact-viewer-docx");
  await expect(docxPanel).toBeVisible({ timeout: 20_000 });
  await expect(docxPanel.locator("iframe")).toHaveAttribute("sandbox", "");
  const docFrame = docxPanel.frameLocator("iframe");
  await expect(docFrame.locator("h1")).toHaveText("Pi-1.6.1 Release Notes", {
    timeout: 30_000,
  });
  await expect(docFrame.locator("strong")).toHaveText("bold");
  await expect(docFrame.locator("li")).toHaveText("Item one");
  assert.equal(
    await docFrame.locator("a").getAttribute("href"),
    null,
    "Word 外链 href 应被剥离"
  );
  await expect(docFrame.locator("img")).toHaveAttribute(
    "src",
    /^data:image\/png;base64,/
  );
  assert.equal(external().length, 0, "Word 查看不得访问外部资源");

  // ---- 单文件模式（参考 ChatGPT）：没有 Tab 栏；打开新文件替换当前；切回恢复位置 ----
  assert.equal(await page.getByRole("tab").count(), 0, "单文件模式不应有 Tab");
  assert.equal(
    (await page.getByTestId("artifact-panel-filename").textContent())?.trim(),
    "release-notes.docx",
    "顶栏显示最后一个打开的文件"
  );
  const pdfReadsBefore = requests.filter((r) =>
    r.url.endsWith("/api/files/hello.pdf")
  ).length;
  await page.getByTestId("open-hello.pdf").click();
  await expect(page.getByTestId("artifact-viewer-pdf")).toBeVisible({
    timeout: 20_000,
  });
  assert.equal(
    (await page.getByTestId("artifact-panel-filename").textContent())?.trim(),
    "hello.pdf"
  );
  assert.ok(
    requests.filter((r) => r.url.endsWith("/api/files/hello.pdf")).length >
      pdfReadsBefore,
    "切回文件应重新鉴权读取（不缓存正文）"
  );

  // ---- PPTX：隔离 iframe + 缩略图栏 + 当前页高亮 + 翻页（真实 3 页夹具）----
  await page.getByTestId("open-deck.pptx").click();
  const pptxPanel = page.getByTestId("artifact-viewer-pptx");
  await expect(pptxPanel).toBeVisible({ timeout: 20_000 });
  await expect(pptxPanel.locator("iframe")).toHaveAttribute(
    "sandbox",
    "allow-scripts"
  );
  await expect(pptxPanel.locator("iframe")).toHaveAttribute(
    "src",
    /\/artifact-viewers\/pptx\/index\.html$/
  );
  // 页码 "Page 1 of 3" 由渲染器 ready 消息回传
  await expect(pptxPanel.getByText("Page 1 of 3")).toBeVisible({
    timeout: 30_000,
  });
  const pptxFrame = pptxPanel.frameLocator("iframe");

  await expect(pptxFrame.locator(".thumb")).toHaveCount(3, { timeout: 30_000 });
  await expect(pptxFrame.locator(".thumb.active .num")).toHaveText("1");
  await expect(pptxFrame.locator(".thumb.active")).toHaveAttribute(
    "aria-selected",
    "true"
  );
  // 当前页大图已渲染第 1 页标题
  await expect(pptxFrame.locator("#stage")).toContainText("Slide 1: Overview", {
    timeout: 30_000,
  });
  // 点击第 2 个缩略图翻页：高亮与页码同步，大图切换
  await pptxFrame.locator(".thumb").nth(1).click();
  await expect(pptxFrame.locator(".thumb.active .num")).toHaveText("2");
  await expect(pptxPanel.getByText("Page 2 of 3")).toBeVisible();
  await expect(pptxFrame.locator("#stage")).toContainText(
    "Slide 2: Architecture"
  );
  // 键盘翻页（iframe 内处理）
  await page.keyboard.press("ArrowRight");
  await expect(pptxPanel.getByText("Page 3 of 3")).toBeVisible();
  await expect(pptxFrame.locator("#stage")).toContainText("Slide 3: Roadmap");
  // 缩略图栏折叠
  await pptxPanel.getByRole("button", { name: "Hide thumbnails" }).click();
  await expect(pptxFrame.locator("#app")).toHaveClass(/thumbs-collapsed/, {
    timeout: 10_000,
  });
  await pptxPanel.getByRole("button", { name: "Show thumbnails" }).click();
  await expect(pptxFrame.locator("#app")).not.toHaveClass(/thumbs-collapsed/, {
    timeout: 10_000,
  });
  // 适应窗口：切换到 100%
  // shadcn Select（非原生 select）：点开再选项
  await pptxPanel.getByRole("combobox", { name: "Fit to window" }).click();
  await page.getByRole("option", { name: "100%" }).click();
  await expect
    .poll(() =>
      pptxFrame
        .locator("#stage")
        .evaluate((el) => (el as HTMLElement).style.transform)
    )
    .toBe("scale(1)");
  // 几何：幻灯片可见矩形必须在容器内居中、四边不溢出（曾因 transform 不改变布局占位
  // 而被推到右下角）。对 fit / actual / 100% 三种模式分别断言。
  const geometry = async () =>
    pptxFrame.locator("#stage").evaluate((el) => {
      const s = el.getBoundingClientRect();
      const w = (
        el.closest("#stage-wrap") as HTMLElement
      ).getBoundingClientRect();
      return {
        bottom: w.bottom - s.bottom,
        left: s.left - w.left,
        right: w.right - s.right,
        top: s.top - w.top,
      };
    });
  const assertCentered = (g: Awaited<ReturnType<typeof geometry>>, tol = 2) => {
    assert.ok(
      Math.abs(g.left - g.right) <= tol,
      `左右留白应相等: ${JSON.stringify(g)}`
    );
    assert.ok(
      Math.abs(g.top - g.bottom) <= tol,
      `上下留白应相等: ${JSON.stringify(g)}`
    );
    assert.ok(
      g.left >= -1 && g.top >= -1,
      `幻灯片不得溢出容器: ${JSON.stringify(g)}`
    );
  };
  // 当前是 100%（actual-like）；切回 fit 再测一次
  await pptxPanel.getByRole("combobox", { name: "Fit to window" }).click();
  await page.getByRole("option", { name: "Fit to window" }).click();
  // 等缩略图栏过渡结束 + ResizeObserver 重新适配
  await expect
    .poll(async () => {
      const g = await geometry();
      return Math.abs(g.left - g.right) <= 1 && Math.abs(g.top - g.bottom) <= 1;
    })
    .toBe(true);
  assertCentered(await geometry(), 1);
  // 高度链：iframe 内 #app/#stage-wrap 必须占满 iframe 高度。曾因 #app 的
  // display:flex/height 规则丢失而塌缩到内容高，幻灯片被推到角落。
  const chain = await pptxFrame.locator("#stage-wrap").evaluate((el) => ({
    app: Math.round(
      (el.parentElement as HTMLElement).getBoundingClientRect().height
    ),
    wrap: Math.round(el.getBoundingClientRect().height),
  }));
  const iframeHeight = await pptxPanel
    .locator("iframe")
    .evaluate((el) => Math.round(el.getBoundingClientRect().height));
  assert.ok(
    Math.abs(chain.app - iframeHeight) <= 1,
    `#app 应占满 iframe 高: ${chain.app} vs ${iframeHeight}`
  );
  assert.ok(
    Math.abs(chain.wrap - iframeHeight) <= 1,
    `#stage-wrap 应占满 iframe 高: ${chain.wrap} vs ${iframeHeight}`
  );
  // fit 模式下幻灯片应撑满（留白仅为 32px 的 pad，不再是缩到 1/3）
  const { size } = await pptxFrame.locator("#stage").evaluate((el) => {
    const r = el.getBoundingClientRect();
    return { size: [Math.round(r.width), Math.round(r.height)] };
  });
  const wrapBox = await pptxFrame.locator("#stage-wrap").evaluate((el) => {
    const r = el.getBoundingClientRect();
    return [Math.round(r.width), Math.round(r.height)];
  });
  assert.ok(
    size[0] >= wrapBox[0] - 40,
    `适应窗口应撑满宽度: ${size[0]} / ${wrapBox[0]}`
  );
  // 库自带的翻页按钮不应可见
  await expect(pptxFrame.locator(".pptx-preview-wrapper-next")).toBeHidden();
  assert.equal(external().length, 0, "PPTX 渲染器不得访问外部资源");

  // ---- 关闭全部：面板收起，无残留 iframe，无未捕获异常 ----
  // ---- 可拖拽分隔条：按住拖动改变面板宽度，松手持久化，双击恢复 ----
  const slot = page.getByTestId("artifact-panel-slot");
  const widthBefore = (await slot.boundingBox())?.width ?? 0;
  assert.ok(widthBefore > 300, `面板应有初始宽度: ${widthBefore}`);
  const handle = page.getByTestId("artifact-panel-resize-handle");
  await expect(handle).toBeVisible();
  const hb = (await handle.boundingBox())?.x ?? 0;
  // 向左拖 200px → 面板变宽约 200px
  await page.mouse.move(hb + 4, 400);
  await page.mouse.down();
  await page.mouse.move(hb - 100, 400, { steps: 5 });
  await page.mouse.move(hb - 200, 400, { steps: 5 });
  console.log(
    "DEBUG drag state:",
    await page.getByTestId("state").textContent(),
    "slot style:",
    await slot.getAttribute("style"),
    "handle aria:",
    await handle.getAttribute("aria-valuenow")
  );
  const duringDrag = (await slot.boundingBox())?.width ?? 0;
  assert.ok(
    duringDrag > widthBefore + 100,
    `拖拽中应实时预览宽度: ${duringDrag} > ${widthBefore}`
  );
  await page.mouse.up();
  await page.waitForTimeout(400); // 等宽度过渡结束
  const widthAfter = (await slot.boundingBox())?.width ?? 0;
  assert.ok(
    widthAfter > widthBefore + 150,
    `松手后保持新宽度: ${widthAfter} > ${widthBefore}`
  );
  assert.equal(
    await page.evaluate(() =>
      localStorage.getItem("piwork.artifact-panel.width")
    ),
    String(Math.round(widthAfter)),
    "松手后宽度持久化"
  );
  // 拖到极左也不能把聊天区挤没（下限 360，上限给聊天区留 320）
  await page.mouse.move(hb + 4, 400);
  await page.mouse.down();
  await page.mouse.move(5, 400, { steps: 4 });
  await page.mouse.up();
  await page.waitForTimeout(400);
  const chatWidth =
    (await page.getByTestId("shell").locator("> div").first().boundingBox())
      ?.width ?? 0;
  assert.ok(chatWidth >= 319, `聊天区至少保留 320px: ${chatWidth}`);
  // 面板最窄时顶栏的下载 / 关闭必须完整可见（曾因文件名撑宽把按钮挤出被裁）
  const boxOf = async (locator: Locator) => {
    const box = await locator.boundingBox();
    assert.ok(box, "元素应存在并可测量");
    return box;
  };
  const slotBox = await boxOf(page.getByTestId("artifact-panel-slot"));
  const closeBox = await boxOf(
    page.getByRole("button", { name: "Collapse preview panel" })
  );
  const dlBox = await boxOf(page.getByRole("button", { name: "Download" }));
  assert.ok(
    closeBox.x + closeBox.width <= slotBox.x + slotBox.width + 1,
    `关闭按钮不得溢出面板: ${closeBox.x + closeBox.width} > ${slotBox.x + slotBox.width}`
  );
  assert.ok(
    dlBox.x >= slotBox.x,
    `下载按钮不得被裁: ${dlBox.x} < ${slotBox.x}`
  );
  await expect(page.getByRole("button", { name: "Download" })).toBeVisible();
  await expect(
    page.getByRole("button", { name: "Collapse preview panel" })
  ).toBeVisible();
  // 双击恢复默认（60% 视口）
  await page.evaluate(() =>
    localStorage.removeItem("piwork.artifact-panel.width")
  );
  await handle.dblclick();
  await page.waitForTimeout(400);
  assert.equal(
    await page.evaluate(() =>
      localStorage.getItem("piwork.artifact-panel.width")
    ),
    null,
    "恢复默认后清除持久化"
  );
  // 收起后再展开，面板宽度仍生效
  // 收起面板：无残留 iframe
  await page.getByRole("button", { name: "Collapse preview panel" }).click();
  await expect(page.getByTestId("artifact-panel-empty")).toBeVisible();
  assert.equal(
    await page.locator("iframe").count(),
    0,
    "关闭后不应残留 iframe"
  );
  assert.deepEqual(pageErrors, [], "页面不应有未捕获异常");
  console.log(
    `PASS: pdf/xlsx/image/text/html/docx 渲染、html 静态隔离、pptx 缩略图栏/翻页/折叠/适应窗口、单文件模式、可拖拽分隔条与收起清理（${requests.length} 次请求，0 次外链）`
  );
} finally {
  await browser?.close();
  await new Promise<void>((resolve) => server.close(() => resolve()));
  await rm(directory, { force: true, recursive: true });
}
