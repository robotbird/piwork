/**
 * @piwork/artifact-viewer-sdk
 *
 * piwork 文件查看器（`artifact-viewers/<id>/`）的 contract。
 *
 * 一个查看器 = `manifest`（匹配规则与限额）+ `load()`（懒加载实现）。宿主
 * （`lib/artifact-viewers/registry.ts`）负责：校验声明、按 MIME / 扩展名选
 * 定查看器、鉴权读取并限额、取消加载、注入已受限的内容。查看器只拿到
 * 当前文件的字节或文本，拿不到 URL、cookie、聊天状态或任意 fetch 能力。
 *
 * 原则：查看器代码受代码评审信任，**查看器处理的文件不受信任**。
 * TypeScript 类型不是权限沙箱，隔离靠宿主的读取限制与各查看器自己的
 * Worker / sandbox iframe。
 *
 * 设计文档：docs/artifact-viewer-plugin-design.md §4。
 */

import type { ComponentType } from "react";
import { z } from "zod";

/** contract 版本；manifest 必须声明完全相同的版本 */
export const ARTIFACT_VIEWER_CONTRACT_VERSION = 1 as const;

/**
 * 查看器允许回报的阅读位置：少量标量字段。不得包含文件内容、选区文本、
 * URL 或任何可执行对象；宿主在切换 / 关闭标签前保存，重新打开时回填。
 */
export type ViewerViewState = Record<string, boolean | number | string>;

/** 宿主交给查看器的内容：文本按 UTF-8 解码，字节保持原样 */
export type ViewerContent =
  | { kind: "bytes"; blob: Blob }
  | { kind: "text"; text: string };

/** 当前文件的元信息（已去掉 MIME 参数、扩展名小写） */
export type ViewerFile = {
  name: string;
  mediaType: string;
  /** 实际读取到的字节数 */
  size: number;
};

export type ViewerStatus = "failed" | "invalid" | "limited" | "ready";

export type ArtifactViewerProps = {
  file: ViewerFile;
  content: ViewerContent;
  /** 宿主在切换 / 关闭 / 重试时中止；查看器应停止 Worker 与渲染 */
  signal: AbortSignal;
  /** 上次离开时保存的位置，按实际页数 / 范围校正后再用 */
  initialView: ViewerViewState;
  /** 位置变化时回报（滚动请节流）；宿主只保留标量字段 */
  onViewChange: (view: ViewerViewState) => void;
  /** 向宿主回报状态：ready 正常显示；limited 部分展示；invalid 文件无法解析；failed 其他失败 */
  onStatus: (status: ViewerStatus, detail?: string) => void;
};

export type ArtifactViewerComponent = ComponentType<ArtifactViewerProps>;

const kebabIdSchema = z
  .string()
  .regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/, "kebab-case id required");

/** 扩展名：小写字母数字，不含点；允许 `properties` 这类长后缀 */
const extensionSchema = z
  .string()
  .regex(/^[a-z0-9]{1,16}$/, "lower-case extension without dot required");

/** MIME：精确（`application/pdf`）或仅子类型通配（`text/*`） */
const mediaTypeSchema = z
  .string()
  .regex(/^[a-z0-9.+-]+\/(?:[a-z0-9.+-]+|\*)$/, "invalid media type pattern");

export const artifactViewerManifestSchema = z.object({
  /** 全局唯一 */
  id: kebabIdSchema,
  /** 查看器需要的输入形态：文本类查看器拿 text，二进制类拿 bytes */
  input: z.enum(["bytes", "text"]),
  load: z.custom<() => Promise<{ default: ArtifactViewerComponent }>>(
    (value) => typeof value === "function",
    "load must be a dynamic import thunk"
  ),
  match: z
    .object({
      extensions: z.array(extensionSchema).min(1).optional(),
      mediaTypes: z.array(mediaTypeSchema).min(1).optional(),
    })
    .refine(
      (match) =>
        (match.extensions?.length ?? 0) > 0 ||
        (match.mediaTypes?.length ?? 0) > 0,
      { message: "match needs extensions or mediaTypes" }
    ),
  /** 预览预算（字节）。超过则不加载本查看器，显示宿主的超限说明 + 下载 */
  maxBytes: z.number().int().positive(),
  /** 同一文件多个查看器命中时的排序权重，越大越优先；缺省 0 */
  priority: z.number().int().default(0),
  schemaVersion: z.literal(ARTIFACT_VIEWER_CONTRACT_VERSION),
  /** i18n 键：`artifact.viewers.<key>`，两种语言都必须提供 */
  titleKey: kebabIdSchema,
});

export type ArtifactViewerManifest = z.infer<
  typeof artifactViewerManifestSchema
>;

/**
 * 声明一个查看器。只做类型标注，**不在模块顶层执行校验**：顶层 `parse()`
 * 一旦抛错会让整组静态导入失败。校验由注册表集中执行（CI 报错、运行时
 * 用 safeParse 跳过异常项）。
 */
export function defineArtifactViewer(manifest: ArtifactViewerManifest) {
  return manifest;
}
