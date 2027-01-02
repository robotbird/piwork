import { defineArtifactViewer } from "@piwork/artifact-viewer-sdk";

/**
 * Word 查看器声明：.docx 由 mammoth 转成 HTML 后复用静态沙箱渲染（与 HTML
 * 查看器同一净化 + CSP 策略）。纯数据，不在顶层执行校验（见 SDK 注释）。
 * 不支持旧二进制 .doc（当前不在聊天上传白名单，且无纯前端解析器）。
 */
export default defineArtifactViewer({
  id: "docx",
  input: "bytes",
  load: () => import("./viewer"),
  match: {
    extensions: ["docx"],
    mediaTypes: [
      "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    ],
  },
  maxBytes: 20 * 1024 * 1024,
  priority: 100,
  schemaVersion: 1,
  titleKey: "docx",
});
