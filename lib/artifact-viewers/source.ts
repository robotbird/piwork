import type { ViewerContent, ViewerFile } from "@piwork/artifact-viewer-sdk";
import { getChatFileId, isChatFileUrl } from "@/lib/ai/attachment-types";

/**
 * 文件型 artifact 的引用归一化与受限读取。
 *
 * 安全不变量：
 * - 只接受三类引用：`file:<chat-file-id>`（经 `/api/files/<id>` 鉴权）、
 *   `library:<uuid>`（经 `/api/library/<id>` 鉴权）、`document:<uuid>`
 *   （历史 Document 的只读兼容 GET）。其他一律拒绝，不请求。
 * - URL 由宿主根据 ID 重新拼装，只加一次 NEXT_PUBLIC_BASE_PATH；不接受
 *   调用方传入的任意 URL，也不做任意 URL 代理。
 * - 读取时按实际累计字节限额（不能先 arrayBuffer 再判大小），可取消。
 */

export type FileRef =
  | { id: string; kind: "document" }
  | { id: string; kind: "file" }
  | { id: string; kind: "library" };

export type OpenFileInput = {
  ref: FileRef;
  filename: string;
  contentType: string;
  size?: number;
  downloadUrl?: string;
  messageId?: string;
};

const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function fileRefKey(ref: FileRef) {
  return `${ref.kind}:${ref.id}`;
}

export function parseFileRefKey(key: string): FileRef | null {
  const separator = key.indexOf(":");
  if (separator <= 0) {
    return null;
  }
  const kind = key.slice(0, separator);
  const id = key.slice(separator + 1);
  if (kind === "file") {
    // 复用附件层的全量 ID 校验（禁止路径分隔符、. 与 ..）
    return getChatFileId(`/api/files/${id}`) ? { id, kind: "file" } : null;
  }
  if ((kind === "library" || kind === "document") && UUID_PATTERN.test(id)) {
    return { id, kind };
  }
  return null;
}

/**
 * 从消息里的交付文件卡片（`data-delivered-file`）或已发送附件（`file`）
 * 构造引用。本地存储 URL → file 引用；历史公开 Blob → null（见下方
 * historicalBlobRef）。
 */
export function fileRefFromUrl(url: string): FileRef | null {
  if (isChatFileUrl(url)) {
    const id = getChatFileId(url);
    return id ? { id, kind: "file" } : null;
  }
  return null;
}

/** 历史 tool-createDocument 部件 → 只读兼容引用 */
export function documentRefFromLegacyToolPart(id: unknown): FileRef | null {
  return typeof id === "string" && UUID_PATTERN.test(id)
    ? { id, kind: "document" }
    : null;
}

export function fileExtension(filename: string | undefined) {
  if (!filename) {
    return "";
  }
  const index = filename.lastIndexOf(".");
  if (index <= 0 || index === filename.length - 1) {
    return "";
  }
  return filename.slice(index + 1).toLowerCase();
}

export function normalizeMediaType(contentType: string | undefined) {
  return (contentType ?? "").split(";")[0].trim().toLowerCase();
}

export function formatBytes(bytes: number) {
  if (bytes < 1024) {
    return `${bytes} B`;
  }
  if (bytes < 1024 * 1024) {
    return `${(bytes / 1024).toFixed(1)} KB`;
  }
  if (bytes < 1024 * 1024 * 1024) {
    return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
  }
  return `${(bytes / 1024 / 1024 / 1024).toFixed(2)} GB`;
}

function basePath() {
  return process.env.NEXT_PUBLIC_BASE_PATH ?? "";
}

const previewPath: Record<FileRef["kind"], (id: string) => string> = {
  document: (id) => `/api/document?id=${encodeURIComponent(id)}`,
  file: (id) => `/api/files/${encodeURIComponent(id)}`,
  library: (id) => `/api/library/${encodeURIComponent(id)}`,
};

/** 预览读取地址（同源、带 cookie） */
export function previewReadUrl(ref: FileRef) {
  return `${basePath()}${previewPath[ref.kind](ref.id)}`;
}

const downloadPath: Record<
  FileRef["kind"],
  (id: string, fallback?: string) => string
> = {
  // 历史文档：有文档库条目时用 library 下载，否则走兼容 GET
  document: (id, fallback) =>
    fallback ?? `/api/document?id=${encodeURIComponent(id)}`,
  file: (id) => `/api/files/${encodeURIComponent(id)}?download=1`,
  library: (id) => `/api/library/${encodeURIComponent(id)}`,
};

/** 下载地址（浏览器直接导航；由原路由重新鉴权） */
export function downloadUrlFor(ref: FileRef, fallback?: string) {
  return `${basePath()}${downloadPath[ref.kind](ref.id, fallback)}`;
}

export function triggerDownload(
  ref: FileRef,
  filename: string,
  fallback?: string
) {
  const anchor = document.createElement("a");
  anchor.href = downloadUrlFor(ref, fallback);
  anchor.download = filename;
  anchor.rel = "noopener";
  anchor.click();
}

export type FileReadErrorCode =
  | "aborted"
  | "forbidden"
  | "http"
  | "invalid-ref"
  | "too-large"
  | "unauthorized";

export class FileReadError extends Error {
  readonly code: FileReadErrorCode;

  constructor(
    code: FileReadErrorCode,
    message?: string,
    options?: ErrorOptions
  ) {
    super(message ?? code, options);
    this.name = "FileReadError";
    this.code = code;
  }
}

/** 宿主总上限：任何查看器的 maxBytes 都不能超过它 */
export const HOST_MAX_PREVIEW_BYTES = 100 * 1024 * 1024;

/**
 * 受限读取：校验引用 → 带同源凭据请求 → 检查状态与 Content-Length →
 * 按实际字节流式计数 → 产出 ViewerContent。signal 中止时抛 aborted。
 */
export async function readViewerContent(
  ref: FileRef,
  options: {
    input: "bytes" | "text";
    maxBytes: number;
    signal: AbortSignal;
    fetchImpl?: typeof fetch;
  }
): Promise<ViewerContent> {
  const parsed = parseFileRefKey(fileRefKey(ref));
  if (!parsed) {
    throw new FileReadError("invalid-ref");
  }
  const limit = Math.min(options.maxBytes, HOST_MAX_PREVIEW_BYTES);
  const doFetch = options.fetchImpl ?? fetch;

  let response: Response;
  try {
    response = await doFetch(previewReadUrl(parsed), {
      cache: "no-store",
      credentials: "same-origin",
      redirect: "error",
      signal: options.signal,
    });
  } catch (error) {
    if (options.signal.aborted) {
      // biome-ignore lint/style/useErrorCause: cause 已作为第三参数传入 Error 子类，biome 只识别直接 new Error 形式
      throw new FileReadError("aborted", undefined, { cause: error });
    }
    // biome-ignore lint/style/useErrorCause: 同上
    throw new FileReadError("http", undefined, { cause: error });
  }

  if (response.status === 401) {
    throw new FileReadError("unauthorized", undefined, {
      cause: new Error(`HTTP ${response.status}`),
    });
  }
  if (response.status === 403 || response.status === 404) {
    throw new FileReadError("forbidden");
  }
  if (!response.ok) {
    throw new FileReadError("http", `HTTP ${response.status}`);
  }

  const declared = Number(response.headers.get("content-length"));
  if (Number.isFinite(declared) && declared > limit) {
    response.body?.cancel().catch(() => undefined);
    throw new FileReadError("too-large");
  }

  if (!response.body) {
    // 无流（极少见）：退回一次性读取，但仍按长度判断
    const blob = await response.blob();
    if (blob.size > limit) {
      throw new FileReadError("too-large");
    }
    return options.input === "text"
      ? { kind: "text", text: await blob.text() }
      : { blob, kind: "bytes" };
  }

  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let received = 0;
  for (;;) {
    // biome-ignore lint/performance/noAwaitInLoops: 流式读取必须按序消费
    const { done, value } = await reader.read();
    if (done) {
      break;
    }
    received += value.byteLength;
    if (received > limit) {
      await reader.cancel().catch(() => undefined);
      throw new FileReadError("too-large");
    }
    chunks.push(value);
  }

  const blob = new Blob(chunks as BlobPart[], {
    type: response.headers.get("content-type") ?? "application/octet-stream",
  });
  return options.input === "text"
    ? { kind: "text", text: await blob.text() }
    : { blob, kind: "bytes" };
}

/** 查看器拿到的元信息 */
export function viewerFileOf(
  filename: string,
  contentType: string | undefined,
  size: number
): ViewerFile {
  return {
    mediaType: normalizeMediaType(contentType) || "application/octet-stream",
    name: filename,
    size,
  };
}
