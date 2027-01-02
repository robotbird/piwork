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
import { chromium, expect } from "@playwright/test";
import tailwindcss from "@tailwindcss/postcss";
import { build } from "esbuild";
import postcss from "postcss";

const fixtureDir = join(process.cwd(), "tests/fixtures/artifact-viewers");
const contentTypes: Record<string, string> = {
  "budget.xlsx":
    "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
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
// pptx：最小合法 zip（store-only）——本用例只验证隔离 iframe 的启动与消息
// 协议；渲染保真度由人工验收真实文件。
fixtureBytes.set("deck.pptx", await makeMinimalPptx());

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
  await expect(page.getByRole("tab", { name: /hello\.pdf/ })).toBeVisible();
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

  // ---- 多标签：5 个 Tab；切回 PDF 激活同一标签并重新读取 ----
  await expect(page.getByRole("tab")).toHaveCount(6);
  const pdfReadsBefore = requests.filter((r) =>
    r.url.endsWith("/api/files/hello.pdf")
  ).length;
  await page.getByRole("tab", { name: /hello\.pdf/ }).click();
  await expect(page.getByTestId("artifact-viewer-pdf")).toBeVisible({
    timeout: 20_000,
  });
  const state = JSON.parse(
    (await page.getByTestId("state").textContent()) ?? "{}"
  );
  assert.equal(state.active, "file:hello.pdf");
  assert.equal(state.tabs.length, 6);
  assert.ok(
    requests.filter((r) => r.url.endsWith("/api/files/hello.pdf")).length >
      pdfReadsBefore,
    "切回标签应重新鉴权读取（不缓存正文）"
  );

  // ---- PPTX：隔离 iframe 启动，sandbox 仅 allow-scripts，渲染器就绪并回传 ----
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
  // 最小包缺少母版等结构：渲染器会解析失败并经 postMessage 回传 error，
  // 宿主显示失败态 + 重试/下载。这证明 iframe 启动、CSP 放行本地脚本、
  // 消息协议三方打通；渲染保真度由人工验收真实文件。
  await expect(page.getByRole("alert")).toBeVisible({ timeout: 30_000 });
  await expect(page.getByRole("button", { name: "Retry" })).toBeVisible();
  assert.ok(
    requests.some((r) => r.url.endsWith("/artifact-viewers/pptx/renderer.js")),
    "渲染器脚本应从本地加载"
  );
  assert.equal(external().length, 0, "PPTX 渲染器不得访问外部资源");

  // ---- 关闭全部：面板收起，无残留 iframe，无未捕获异常 ----
  for (const name of [
    "hello.pdf",
    "budget.xlsx",
    "pixel.png",
    "notes.txt",
    "release-notes.docx",
    "page.html",
    "deck.pptx",
  ]) {
    const tab = page.getByRole("tab", {
      name: new RegExp(name.replace(".", "\\.")),
    });
    // biome-ignore lint/performance/noAwaitInLoops: 逐个关闭以验证每次关闭后的状态
    if ((await tab.count()) > 0) {
      await tab.locator("button").click({ force: true });
    }
  }
  await expect(page.getByTestId("artifact-panel-empty")).toBeVisible();
  assert.equal(
    await page.locator("iframe").count(),
    0,
    "关闭后不应残留 iframe"
  );
  assert.deepEqual(pageErrors, [], "页面不应有未捕获异常");
  console.log(
    `PASS: pdf/xlsx/image/text/html/docx 渲染、html 静态隔离、pptx 隔离 iframe 协议、多标签与关闭清理（${requests.length} 次请求，0 次外链）`
  );
} finally {
  await browser?.close();
  await new Promise<void>((resolve) => server.close(() => resolve()));
  await rm(directory, { force: true, recursive: true });
}

/** 最小 store-only zip：足够让 pptx-preview 走到解析并经 postMessage 回传 */
async function makeMinimalPptx() {
  const { zipSync, strToU8 } = await import("fflate");
  return Buffer.from(
    zipSync(
      {
        "_rels/.rels": strToU8(
          '<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="ppt/presentation.xml"/></Relationships>'
        ),
        "[Content_Types].xml": strToU8(
          '<?xml version="1.0"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/ppt/presentation.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.presentation.main+xml"/></Types>'
        ),
        "ppt/presentation.xml": strToU8(
          '<?xml version="1.0"?><p:presentation xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"><p:sldIdLst/><p:sldSz cx="12192000" cy="6858000"/></p:presentation>'
        ),
      },
      { level: 0 }
    )
  );
}
