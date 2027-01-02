import {
  type ArtifactViewerManifest,
  artifactViewerManifestSchema,
} from "@piwork/artifact-viewer-sdk";

/** 注册表里的一个查看器 = 已类型标注、待校验的 manifest */
export type ArtifactViewerPlugin = ArtifactViewerManifest;

import docx from "@/artifact-viewers/docx/plugin";
import html from "@/artifact-viewers/html/plugin";
import image from "@/artifact-viewers/image/plugin";
import markdown from "@/artifact-viewers/markdown/plugin";
import pdf from "@/artifact-viewers/pdf/plugin";
import pptx from "@/artifact-viewers/pptx/plugin";
import text from "@/artifact-viewers/text/plugin";
import xlsx from "@/artifact-viewers/xlsx/plugin";
import { fileExtension, normalizeMediaType } from "./source";

/**
 * 查看器注册表：编译期显式登记（不扫描磁盘、不拼接模块路径），只在
 * 用户打开对应类型时才加载实现。
 *
 * 新增一种文件呈现形式：
 *   1. 新建 artifact-viewers/<id>/{plugin.ts,viewer.tsx}
 *   2. 在下方 artifactViewerPlugins 加一行
 *   3. 在 i18n 补 artifact.viewers.<id> 文案，tests/unit/artifact-viewers 补断言
 */

export const artifactViewerPlugins: readonly ArtifactViewerPlugin[] = [
  pdf,
  pptx,
  xlsx,
  image,
  docx,
  html,
  markdown,
  text,
];

export type ViewerResolution =
  | { kind: "viewer"; manifest: ArtifactViewerManifest }
  | { kind: "unsupported"; reason: "no-viewer" | "too-large" }
  | { kind: "invalid" };

export type ResolveViewerInput = {
  filename: string;
  contentType?: string;
  /** 已知字节数；缺省时跳过 too-large 判定，由读取阶段按实际字节限额 */
  size?: number;
};

/** 导入期不校验，首次使用时集中校验并缓存；无效项被跳过并报告 */
let validated: Promise<ArtifactViewerManifest[]> | undefined;

export function loadArtifactViewerRegistry(): Promise<
  ArtifactViewerManifest[]
> {
  validated ??= Promise.resolve().then(() => {
    const seen = new Set<string>();
    const result: ArtifactViewerManifest[] = [];
    for (const plugin of artifactViewerPlugins) {
      const parsed = artifactViewerManifestSchema.safeParse(plugin);
      if (parsed.success) {
        if (seen.has(parsed.data.id)) {
          console.error(
            `[artifact-viewers] duplicate viewer id: ${parsed.data.id}`
          );
          continue;
        }
        seen.add(parsed.data.id);
        result.push(parsed.data);
        continue;
      }
      console.error(
        `[artifact-viewers] invalid viewer declaration "${plugin.id}"`,
        parsed.error.issues
      );
    }
    return result;
  });
  return validated;
}

/** 测试与诊断用：同步读取声明数量 */
export function artifactViewerCount() {
  return artifactViewerPlugins.length;
}

function matchesExtension(manifest: ArtifactViewerManifest, extension: string) {
  return (
    extension.length > 0 &&
    (manifest.match.extensions?.includes(extension) ?? false)
  );
}

function matchesMediaType(manifest: ArtifactViewerManifest, mediaType: string) {
  if (!mediaType) {
    return false;
  }
  return (
    manifest.match.mediaTypes?.some(
      (pattern) =>
        pattern === mediaType ||
        (pattern.endsWith("/*") && mediaType.startsWith(pattern.slice(0, -1)))
    ) ?? false
  );
}

/**
 * 为一个文件选定查看器（纯函数，可测）。
 *
 * 排序：扩展名命中 > 精确 MIME > 通配 MIME；同级按 priority 降序、id 字典序，
 * 保证结果确定。`application/octet-stream` 只表示未知，不参与 MIME 匹配。
 * 选定后执行该查看器的 maxBytes：超限不再尝试更宽松的查看器。
 */
export function pickArtifactViewer(
  registry: readonly ArtifactViewerManifest[],
  input: ResolveViewerInput
): ViewerResolution {
  const extension = fileExtension(input.filename);
  const mediaType = normalizeMediaType(input.contentType);
  const known = mediaType !== "" && mediaType !== "application/octet-stream";

  let best: { manifest: ArtifactViewerManifest; score: number } | undefined;
  for (const manifest of registry) {
    const byExt = matchesExtension(manifest, extension);
    const byMime = known && matchesMediaType(manifest, mediaType);
    if (!byExt && !byMime) {
      continue;
    }
    const exactMime = byMime && manifest.match.mediaTypes?.includes(mediaType);
    // 3 = 扩展名；2 = 精确 MIME；1 = 通配 MIME
    const score = byExt ? 3 : exactMime ? 2 : 1;
    if (
      !best ||
      score > best.score ||
      (score === best.score && manifest.priority > best.manifest.priority) ||
      (score === best.score &&
        manifest.priority === best.manifest.priority &&
        manifest.id < best.manifest.id)
    ) {
      best = { manifest, score };
    }
  }

  if (!best) {
    return { kind: "unsupported", reason: "no-viewer" };
  }
  if (input.size !== undefined && input.size > best.manifest.maxBytes) {
    return { kind: "unsupported", reason: "too-large" };
  }
  return { kind: "viewer", manifest: best.manifest };
}

/** 便捷入口：用（已校验的）完整注册表解析 */
export async function resolveArtifactViewer(input: ResolveViewerInput) {
  return pickArtifactViewer(await loadArtifactViewerRegistry(), input);
}
