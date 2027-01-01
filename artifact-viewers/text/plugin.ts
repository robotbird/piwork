import { defineArtifactViewer } from "@piwork/artifact-viewer-sdk";

/**
 * text 查看器声明：纯数据，不在顶层执行校验（见 SDK 注释）。
 * 新增一种文件呈现形式 = 新建 artifact-viewers/<id>/ + 在 registry 登记一行。
 */
export default defineArtifactViewer({
  id: "text",
  input: "text",
  load: () => import("./viewer"),
  match: {
    extensions: [
      "c",
      "conf",
      "cfg",
      "css",
      "env",
      "go",
      "gradle",
      "h",
      "java",
      "js",
      "jsx",
      "kt",
      "log",
      "mjs",
      "php",
      "properties",
      "py",
      "rb",
      "rs",
      "sh",
      "sql",
      "toml",
      "ts",
      "tsx",
      "txt",
      "xml",
      "yaml",
      "yml",
    ],
    mediaTypes: [
      "application/json",
      "application/xml",
      "application/yaml",
      "text/*",
    ],
  },
  maxBytes: 5_242_880,
  priority: 0,
  schemaVersion: 1,
  titleKey: "text",
});
