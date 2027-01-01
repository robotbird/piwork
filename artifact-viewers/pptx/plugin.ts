import { defineArtifactViewer } from "@piwork/artifact-viewer-sdk";

/**
 * pptx 查看器声明：纯前端渲染（pptx-preview），在隔离的 sandbox iframe 中
 * 翻页。纯数据，不在顶层执行校验（见 SDK 注释）。
 */
export default defineArtifactViewer({
  id: "pptx",
  input: "bytes",
  load: () => import("./viewer"),
  match: {
    extensions: ["pptx"],
    mediaTypes: [
      "application/vnd.openxmlformats-officedocument.presentationml.presentation",
    ],
  },
  maxBytes: 30 * 1024 * 1024,
  priority: 100,
  schemaVersion: 1,
  titleKey: "pptx",
});
