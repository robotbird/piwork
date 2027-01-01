import { mkdir } from "node:fs/promises";
import path from "node:path";
import { build } from "esbuild";

/**
 * 把 Artifact 查看器的独立渲染入口打成静态资源：
 *   artifact-viewers/pptx/renderer.ts → public/artifact-viewers/pptx/renderer.js
 *
 * 这些入口运行在 sandbox iframe 里，不经过 Next 打包器（Next 无法为 iframe
 * 文档产出独立脚本）。产物提交到仓库，CI 用 --frozen-lockfile 构建时不依赖
 * 生成步骤；`pnpm build` / `pnpm dev` 仍会重新生成以保证同步。
 */
const outdir = path.resolve("public/artifact-viewers/pptx");
await mkdir(outdir, { recursive: true });

await build({
  banner: {
    js: "/* eslint-disable */\n// 由 scripts/build-artifact-viewers.mts 生成，请勿手改。源：artifact-viewers/pptx/renderer.ts",
  },
  bundle: true,
  define: { "process.env.NODE_ENV": '"production"' },
  entryPoints: ["artifact-viewers/pptx/renderer.ts"],
  format: "iife",
  logLevel: "info",
  minify: true,
  outfile: path.join(outdir, "renderer.js"),
  platform: "browser",
  target: ["chrome100", "safari15", "firefox100"],
});
console.log(
  "[artifact-viewers] built public/artifact-viewers/pptx/renderer.js"
);
