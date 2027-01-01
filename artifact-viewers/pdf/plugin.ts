import { defineArtifactViewer } from "@piwork/artifact-viewer-sdk";

/**
 * pdf 查看器声明：纯数据，不在顶层执行校验（见 SDK 注释）。
 * 新增一种文件呈现形式 = 新建 artifact-viewers/<id>/ + 在 registry 登记一行。
 */
export default defineArtifactViewer({
  id: "pdf",
  input: "bytes",
  load: () => import("./viewer"),
  match: {
    extensions: ["pdf"],
    mediaTypes: ["application/pdf"],
  },
  maxBytes: 52_428_800,
  priority: 100,
  schemaVersion: 1,
  titleKey: "pdf",
});
