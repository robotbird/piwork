import { defineArtifactViewer } from "@piwork/artifact-viewer-sdk";

/**
 * xlsx 查看器声明：只读多工作表预览（.xlsx / .csv）。不编辑、不重算、不写回。
 * 纯数据，不在顶层执行校验（见 SDK 注释）。
 */
export default defineArtifactViewer({
  id: "xlsx",
  input: "bytes",
  load: () => import("./viewer"),
  match: {
    extensions: ["csv", "tsv", "xlsx"],
    mediaTypes: [
      "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
      "text/csv",
      "text/tab-separated-values",
    ],
  },
  maxBytes: 15 * 1024 * 1024,
  priority: 100,
  schemaVersion: 1,
  titleKey: "xlsx",
});
