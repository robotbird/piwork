import { defineArtifactViewer } from "@piwork/artifact-viewer-sdk";

/**
 * html 查看器声明：纯数据，不在顶层执行校验（见 SDK 注释）。
 * 新增一种文件呈现形式 = 新建 artifact-viewers/<id>/ + 在 registry 登记一行。
 */
export default defineArtifactViewer({
  id: "html",
  input: "text",
  load: () => import("./viewer"),
  match: {
    extensions: ["htm", "html", "xhtml"],
    mediaTypes: ["text/html", "application/xhtml+xml"],
  },
  maxBytes: 5_242_880,
  priority: 100,
  schemaVersion: 1,
  titleKey: "html",
});
