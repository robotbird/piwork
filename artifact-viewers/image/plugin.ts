import { defineArtifactViewer } from "@piwork/artifact-viewer-sdk";

/**
 * image 查看器声明：纯数据，不在顶层执行校验（见 SDK 注释）。
 * 新增一种文件呈现形式 = 新建 artifact-viewers/<id>/ + 在 registry 登记一行。
 */
export default defineArtifactViewer({
  id: "image",
  input: "bytes",
  load: () => import("./viewer"),
  match: {
    extensions: ["gif", "jpeg", "jpg", "png", "webp"],
    mediaTypes: ["image/gif", "image/jpeg", "image/png", "image/webp"],
  },
  maxBytes: 20_971_520,
  priority: 100,
  schemaVersion: 1,
  titleKey: "image",
});
