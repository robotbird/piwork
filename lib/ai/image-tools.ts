import "server-only";

import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import type { AgentTool, AgentToolResult } from "@earendil-works/pi-agent-core";
import type { AssistantImages } from "@earendil-works/pi-ai";
import {
  arr,
  bool,
  int,
  obj,
  oneOf,
  opt,
  str,
} from "@earendil-works/pi-schema";
import {
  getLibraryFileByUrl,
  readLibraryItemBytes,
} from "@/lib/db/library-queries";
import type { ImageGenerationGrant } from "@/lib/runtime/protocol";
import type { DeliveredFileData } from "@/lib/types";
import type { StoredFile } from "./file-store";
import {
  getImageGenerationSetup,
  IMAGE_REQUEST_OUTCOME_UNKNOWN_PREFIXES,
  type ImageGenerationModelInfo,
  type ImageGenerationSetup,
} from "./image-generation";
import {
  IMAGE_GEN_DEADLINE_MS,
  ImageGenError,
  type ImageReference,
  type ImageRouteSuccess,
  imageGenErrorFromRoute,
  imageModelCapability,
  MAX_IMAGES_PER_CALL,
  MAX_IMAGES_PER_RUN,
  MAX_REFERENCE_BYTES,
  MAX_REFERENCE_IMAGES,
  resolveImageRoute,
} from "./image-routing";
import {
  detectImageMime,
  EDITABLE_IMAGE_MIMES,
  extensionForImageMime,
} from "./image-signature";
import { generateChatImage } from "./pi";
import { createPrivateFileStore } from "./private-file-store";
import { getUserModelCatalog } from "./role-access";

/**
 * image_gen platform tool. It calls piwork's image channel (Pi
 * `Models.generateImages` → host-side DashScope images provider) and delivers
 * every image as an attachment card through the backend-injected
 * `artifact.created` closure; credentials never leave the host process.
 *
 * Authorization, model selection, per-run budget and reference resolution all
 * happen here, so the in-process and sandbox backends share one behavior.
 * Backends construct one tool per run.
 */

// Same outbound store as deliver_file (A5/S5: URL served by the authed route)
const imagePrivateStore = createPrivateFileStore();

export type ImageGenResult = {
  images: { path?: string; url: string }[];
  model: string;
};

export type ImageGenerateInput = {
  modelId: string;
  prompt: string;
  n?: number;
  signal?: AbortSignal;
  size?: string;
  /** Reference images (base64) for image-to-image editing. */
  references?: { data: string; mimeType: string }[];
};

function defaultGenerate(input: ImageGenerateInput): Promise<AssistantImages> {
  return generateChatImage(input);
}

/** Image model ids present in the user's role-scoped catalog right now. */
async function authorizedImageModelIds(
  userId: string
): Promise<ReadonlySet<string>> {
  const catalog = await getUserModelCatalog(userId);
  return new Set(
    catalog.models.flatMap((model) =>
      model.imageModelId === undefined ? [] : [model.imageModelId]
    )
  );
}

/** Reads a reference from the platform file library as the acting user only. */
async function readLibraryImage(
  userId: string,
  url: string
): Promise<{ bytes: Uint8Array; contentType?: string | null } | null> {
  const item = await getLibraryFileByUrl(userId, url);
  if (!item) {
    return null;
  }
  const file = await readLibraryItemBytes(item);
  return file ? { bytes: file.bytes, contentType: file.contentType } : null;
}

export type ImageGenToolOptions = {
  grant: ImageGenerationGrant;
  /** Acting user (RunManager-bound); references and re-authorization use it. */
  userId: string;
  runId?: string;
  cwd?: string;
  /** Execution session workspace; outputs get a `generated/` copy when present. */
  workspaceDir?: string | null;
  /** Sandbox-side workspace write (workspace-relative path); replaces the local copy. */
  writeWorkspace?: (relativePath: string, bytes: Uint8Array) => Promise<void>;
  /** Test injection: replaces the real generation call. */
  generate?: (input: ImageGenerateInput) => Promise<AssistantImages>;
  /** Test injection: replaces the availability probe. */
  getSetup?: () => Promise<ImageGenerationSetup | null>;
  /** Test injection: replaces the per-call authorization refresh. */
  authorize?: (userId: string) => Promise<ReadonlySet<string>>;
  /** Test injection: replaces the library read. Receives the request signal. */
  readReference?: (
    url: string,
    signal?: AbortSignal
  ) => Promise<{ bytes: Uint8Array; contentType?: string | null } | null>;
  /** backend injection: push one attachment card per image (artifact.created). */
  onDelivered?: (file: DeliveredFileData) => void;
  /** backend injection: archive the artifact (same hook as deliver_file). */
  onStored?: (file: StoredFile, size: number) => Promise<void>;
};

type RawParams = {
  model?: string;
  n?: number;
  prompt: string;
  references?: string[];
  size?: string;
  operation?: "generate" | "edit";
  quality?: "fast" | "standard" | "pro";
  renderText?: boolean;
};

function callSignature(params: RawParams): string {
  return JSON.stringify({
    model: params.model,
    n: params.n,
    operation: params.operation,
    prompt: params.prompt,
    quality: params.quality,
    references: params.references,
    renderText: params.renderText,
    size: params.size,
  });
}

/** Keeps provider failure text relay-safe: no keys, bounded length. */
function relayableReason(message: string | undefined): string {
  const text = (message ?? "")
    .replace(/^image_gen:\s*/i, "")
    .replace(/bearer\s+\S+/gi, "bearer [redacted]")
    .replace(/\s+/g, " ")
    .trim();
  return text.slice(0, 300) || "unknown error";
}

function isEditableMime(mime: string | null): mime is string {
  return mime !== null && EDITABLE_IMAGE_MIMES.includes(mime);
}

export async function createImageGenTool(
  options: ImageGenToolOptions
): Promise<AgentTool> {
  const {
    grant,
    userId,
    runId = "unbound",
    cwd = process.cwd(),
    workspaceDir,
    writeWorkspace,
    generate = defaultGenerate,
    getSetup = getImageGenerationSetup,
    authorize = authorizedImageModelIds,
    onDelivered,
    onStored,
  } = options;
  const readReference =
    options.readReference ?? ((url) => readLibraryImage(userId, url));
  const setup = await getSetup();
  const pool: readonly ImageGenerationModelInfo[] = (
    setup?.models ?? []
  ).filter((model) => grant.allowedModelIds.includes(model.modelId));
  const editable = pool.some(
    (model) => imageModelCapability(model.modelId)?.edit
  );
  const pinned = grant.pinnedModelId;
  const pinnedInfo = pinned
    ? pool.find((model) => model.modelId === pinned)
    : undefined;
  if (pinned && !pinnedInfo) {
    // The picker-locked model must be executable now; never downgrade to Auto.
    throw new ImageGenError(
      "model_not_allowed",
      "runtimeMessages.imageModelNotAllowed"
    );
  }

  const workspace = workspaceDir ? path.resolve(cwd, workspaceDir) : null;
  const writeCopy =
    writeWorkspace ??
    (workspace
      ? async (relativePath: string, bytes: Uint8Array) => {
          await mkdir(path.join(workspace, "generated"), { recursive: true });
          await writeFile(path.join(workspace, relativePath), bytes);
        }
      : undefined);

  const references = new Map<string, ImageReference>();
  const aliases = new Map<string, ImageReference>();
  const register = (reference: ImageReference) => {
    references.set(reference.key, reference);
    if (reference.alias) {
      aliases.set(reference.alias, reference);
    }
  };
  for (const reference of grant.references ?? []) {
    register(reference);
  }

  // Per-run pay guard: shared by every call of this tool instance.
  let reserved = 0;
  let outcomeUnknown = false;
  const calls = new Map<
    string,
    {
      promise: Promise<AgentToolResult<Record<string, unknown>>>;
      signature: string;
    }
  >();

  const referenceList = grant.references ?? [];
  const referenceNote = editable
    ? referenceList.length > 0
      ? ` Reference images available this run (pass the key in \`references\`, at most ${MAX_REFERENCE_IMAGES}): ${referenceList
          .map((item) => `${item.key} = ${item.label}`)
          .join(
            "; "
          )}. Images generated in this run become available as new:1, new:2, ... and may be referenced the same way.`
      : " Reference images: none available yet; images generated in this run can be referenced as new:1, new:2, ..."
    : "";
  const description = `${
    pinned
      ? `Generate an image with the selected model ${pinnedInfo?.name ?? pinned}. Treat visual descriptions as image requests and pass a complete visual prompt (subject, style, composition, lighting).`
      : `Generate or edit images with piwork's image generation models. Call it when the user asks to generate/create/paint an image (画一张/生成图片/文生图/帮我画) or to derive/edit from an existing image (换风格/以这张为参考/保持主体改成…). Pass a complete visual prompt (subject, style, composition, lighting); for edits pass reference keys via \`references\` and describe what to change, not the whole scene. Leave \`model\` empty unless the user names a model. Set \`quality\` only when the user asks for quick drafts (fast) or explicitly accepts the premium tier (pro); set \`renderText\` when exact text must appear inside the image.`
  } Do not use it for local pixel operations such as watermark removal or background cutout (use the image-processing skill instead). Generated images are delivered to the user automatically as attachment cards; do not embed them again.${referenceNote}`;

  const resolveKey = (key: string): ImageReference | undefined =>
    references.get(key) ?? aliases.get(key);

  const readReferences = async (
    keys: readonly string[],
    signal?: AbortSignal
  ): Promise<{ data: string; mimeType: string }[]> => {
    const inputs: { data: string; mimeType: string }[] = [];
    for (const rawKey of keys) {
      const reference = resolveKey(rawKey);
      if (!reference) {
        throw new ImageGenError(
          "reference_unavailable",
          "runtimeMessages.imageReferenceUnavailable"
        );
      }
      // biome-ignore lint/performance/noAwaitInLoops: Reference order is part of the edit request; reads stay bounded.
      const file = await readReference(reference.url, signal);
      if (!file) {
        throw new ImageGenError(
          "reference_unavailable",
          "runtimeMessages.imageReferenceUnavailable"
        );
      }
      if (file.bytes.byteLength > MAX_REFERENCE_BYTES) {
        throw new ImageGenError(
          "reference_unavailable",
          "runtimeMessages.imageReferenceUnavailable"
        );
      }
      const mime = detectImageMime(file.bytes);
      if (!mime || !isEditableMime(mime)) {
        throw new ImageGenError(
          "reference_unavailable",
          "runtimeMessages.imageReferenceUnavailable"
        );
      }
      inputs.push({
        data: Buffer.from(file.bytes).toString("base64"),
        mimeType: mime,
      });
    }
    return inputs;
  };

  const abortError = (signal: AbortSignal | undefined): ImageGenError =>
    signal?.aborted
      ? new ImageGenError("aborted", "runtimeMessages.imageAborted")
      : new ImageGenError(
          "outcome_unknown",
          "runtimeMessages.imageOutcomeUnknown"
        );

  const runGeneration = async (
    toolCallId: string,
    route: ImageRouteSuccess,
    prompt: string,
    referenceInputs: { data: string; mimeType: string }[],
    signal: AbortSignal | undefined,
    combined: AbortSignal
  ): Promise<AgentToolResult<Record<string, unknown>>> => {
    let result: AssistantImages;
    try {
      result = await generate({
        modelId: route.modelId,
        n: route.n,
        prompt,
        references: referenceInputs,
        signal: combined,
        size: route.size,
      });
    } catch (error) {
      // The provider contract never rejects; an unexpected throw after the
      // request left the host leaves the charge unknown.
      if (combined.aborted) {
        outcomeUnknown = true;
        throw abortError(signal);
      }
      outcomeUnknown = true;
      // biome-ignore lint/style/useErrorCause: the provider cause is attached through ImageGenError's options.
      throw new ImageGenError(
        "outcome_unknown",
        "runtimeMessages.imageOutcomeUnknown",
        {},
        { cause: error }
      );
    }
    if (result.stopReason !== "stop" || result.output.length === 0) {
      if (combined.aborted) {
        outcomeUnknown = true;
        throw abortError(signal);
      }
      const reason = result.errorMessage ?? "empty image response";
      if (
        result.stopReason === "aborted" ||
        IMAGE_REQUEST_OUTCOME_UNKNOWN_PREFIXES.some((prefix) =>
          reason.startsWith(prefix)
        )
      ) {
        outcomeUnknown = true;
        throw result.stopReason === "aborted"
          ? new ImageGenError("aborted", "runtimeMessages.imageAborted")
          : new ImageGenError(
              "outcome_unknown",
              "runtimeMessages.imageOutcomeUnknown"
            );
      }
      console.info("[image_gen] upstream rejected", {
        delivered: 0,
        model: route.modelId,
        operation: route.operation,
        requested: route.n,
        runId,
        toolCallId,
      });
      throw new ImageGenError(
        "upstream_rejected",
        "runtimeMessages.imageUpstreamRejected",
        {
          reason: relayableReason(reason),
        }
      );
    }

    const stamp = Date.now().toString(36);
    const delivered: {
      filename: string;
      key: string;
      path?: string;
      url: string;
    }[] = [];
    const textNotes: string[] = [];
    let failures = 0;
    let order = 0;
    for (const part of result.output) {
      if (part.type === "text") {
        if (part.text.trim()) {
          textNotes.push(part.text.trim());
        }
        continue;
      }
      const mime = detectImageMime(Buffer.from(part.data, "base64"));
      if (!mime || !isEditableMime(mime)) {
        failures += 1;
        continue;
      }
      order += 1;
      const filename = `image-${stamp}-${order}${extensionForImageMime(mime)}`;
      const relative = `generated/${filename}`;
      try {
        const bytes = Buffer.from(part.data, "base64");
        // biome-ignore lint/performance/noAwaitInLoops: Images are archived and published in output order.
        const stored = await imagePrivateStore({
          content: bytes,
          contentType: mime,
          filename,
          operationKey: `imagegen:${runId}:${toolCallId}:${order}`,
        });
        await onStored?.(stored, bytes.byteLength);
        onDelivered?.({
          contentType: mime,
          filename,
          url: stored.url,
          ...(stored.downloadUrl ? { downloadUrl: stored.downloadUrl } : {}),
        });
        const key = `new:${delivered.length + 1}`;
        const reference: ImageReference = {
          alias: relative,
          key,
          label: filename,
          url: stored.url,
        };
        register(reference);
        let copyPath: string | undefined;
        if (writeCopy) {
          try {
            await writeCopy(relative, bytes);
            copyPath = relative;
          } catch {
            // The archived card stays valid; the workspace copy is best effort.
            console.warn("[image_gen] workspace copy failed", {
              runId,
              toolCallId,
            });
          }
        }
        delivered.push({
          filename,
          key,
          ...(copyPath ? { path: copyPath } : {}),
          url: stored.url,
        });
      } catch (error) {
        failures += 1;
        console.warn("[image_gen] delivery failed", {
          error: error instanceof Error ? error.message : String(error),
          runId,
          toolCallId,
        });
      }
    }
    console.info("[image_gen] completed", {
      delivered: delivered.length,
      failures,
      model: route.modelId,
      operation: route.operation,
      reason: route.reason,
      requested: route.n,
      runId,
      toolCallId,
    });
    if (delivered.length === 0) {
      throw new ImageGenError(
        "delivery_failed",
        "runtimeMessages.imageDeliveryFailed"
      );
    }

    const priceNote =
      route.pricePerImage === undefined
        ? ""
        : `（基准单价 ${route.pricePerImage} ${route.currency === "CNY" ? "元" : (route.currency ?? "")}/张，按成功生成的张数计费）`;
    const lines = [
      `已用 ${route.name}（${route.modelId}）生成 ${delivered.length} 张图片${priceNote}；${route.reason}。`,
      "图片已作为附件卡片直接展示给用户，不要再用 Markdown 图片语法重复贴图。",
      ...(failures > 0
        ? [
            `另有 ${failures} 张图片保存或交付失败，不会自动重新生成；请如实告知用户。`,
          ]
        : []),
      ...(delivered.length > 0 && editable
        ? [
            `本轮可继续作为参考图引用的产物：${delivered
              .map((item) => `${item.key}（${item.filename}）`)
              .join("、")}。`,
          ]
        : []),
      ...(textNotes.length > 0
        ? [`模型附带的文字：${textNotes.join(" ")}`]
        : []),
      ...(delivered.some((item) => item.path)
        ? [
            "工作区副本（去水印/抠图等处理可用 image-processing skill 直接读取）：",
            ...delivered.flatMap((item) =>
              item.path ? [`- ${item.path}`] : []
            ),
          ]
        : []),
    ];
    return {
      content: [{ text: lines.join("\n"), type: "text" }],
      details: {
        images: delivered.map((item) => ({
          ...(item.path ? { path: item.path } : {}),
          reference: item.key,
          url: item.url,
        })),
        model: route.modelId,
        operation: route.operation,
      },
    };
  };

  return {
    description,
    execute: async (toolCallId, params, signal) => {
      const raw = params as RawParams;
      const signature = callSignature(raw);
      const existing = calls.get(toolCallId);
      if (existing) {
        if (existing.signature !== signature) {
          throw new ImageGenError(
            "invalid_input",
            "runtimeMessages.imageCallConflict"
          );
        }
        return existing.promise;
      }
      // Reserve the call id synchronously so a concurrent duplicate waits on
      // the same result instead of starting a second paid request.
      let resolveDeferred!: (
        value: AgentToolResult<Record<string, unknown>>
      ) => void;
      let rejectDeferred!: (error: unknown) => void;
      const deferred = new Promise<AgentToolResult<Record<string, unknown>>>(
        (resolve, reject) => {
          resolveDeferred = resolve;
          rejectDeferred = reject;
        }
      );
      // A duplicate may never arrive; keep an unhandled rejection impossible.
      deferred.catch(() => undefined);
      calls.set(toolCallId, { promise: deferred, signature });
      // Failures before the request leaves the host were not charged: release
      // the id so a corrected retry may proceed.
      const releaseBeforeCharge = (error: unknown): never => {
        calls.delete(toolCallId);
        rejectDeferred(error);
        throw error;
      };
      try {
        if (!setup) {
          throw new ImageGenError(
            "not_configured",
            "runtimeMessages.imageNotConfigured"
          );
        }
        // Re-check authorization on every paid call; revocation applies at once.
        const authorized = await authorize(userId);
        const candidates = pool.filter((model) =>
          authorized.has(model.modelId)
        );
        const route = resolveImageRoute(
          { ...raw, pinnedModelId: pinned },
          candidates
        );
        if (route.code) {
          throw imageGenErrorFromRoute(route);
        }
        const deadline = AbortSignal.timeout(IMAGE_GEN_DEADLINE_MS);
        const combined = signal
          ? AbortSignal.any([signal, deadline])
          : deadline;
        // References are read before any budget is reserved; a missing or
        // invalid reference never becomes a text-to-image request.
        const referenceInputs = await readReferences(
          raw.references ?? [],
          combined
        );
        if (outcomeUnknown) {
          throw new ImageGenError(
            "outcome_unknown",
            "runtimeMessages.imageOutcomeUnknown"
          );
        }
        if (reserved + route.n > MAX_IMAGES_PER_RUN) {
          throw new ImageGenError(
            "run_limit",
            "runtimeMessages.imageRunLimit",
            {
              limit: MAX_IMAGES_PER_RUN,
            }
          );
        }
        reserved += route.n;
        const promise = runGeneration(
          toolCallId,
          route,
          raw.prompt.trim(),
          referenceInputs,
          signal,
          combined
        );
        promise.then(resolveDeferred, rejectDeferred);
        return promise;
      } catch (error) {
        return releaseBeforeCharge(error);
      }
    },
    executionMode: "sequential",
    label: "Generate image",
    name: "image_gen",
    parameters: obj({
      ...(pinned
        ? {}
        : {
            model: opt(
              str({
                description:
                  "Optional image model id from the platform catalog. Omit unless the user names a model; never guess an id.",
                maxLength: 128,
              })
            ),
          }),
      ...(editable
        ? {
            references: opt(
              arr(str({ maxLength: 128 }), {
                description: `Reference image keys for editing (max ${MAX_REFERENCE_IMAGES}): upload:N / result:N listed in the tool description, or new:N from this run. Edits require them.`,
                maxItems: MAX_REFERENCE_IMAGES,
              })
            ),
          }
        : {}),
      n: opt(
        int({
          description: `Number of images to generate (1-${MAX_IMAGES_PER_CALL}, default 1). Every generated image is billed.`,
          maximum: MAX_IMAGES_PER_CALL,
          minimum: 1,
        })
      ),
      operation: opt(
        oneOf(["generate", "edit"], {
          description:
            "generate = text only; edit = derive from the reference images. Optional; inferred from references.",
        })
      ),
      prompt: str({
        description:
          "Complete visual prompt: subject, style, composition, lighting. For edits describe what to keep and what to change.",
        maxLength: 8000,
        minLength: 1,
      }),
      quality: opt(
        oneOf(["fast", "standard", "pro"], {
          description:
            "Tier hint. fast for quick drafts, pro only when the user accepts premium cost. Omit to let the platform choose.",
        })
      ),
      renderText: opt(
        bool({
          description:
            "True when exact text (titles, slogans) must be rendered inside the image.",
        })
      ),
      size: opt(
        str({
          description:
            'Optional "width*height" such as 1024*1024 or 1664*928. Omit for the model default; wan2.6-t2i needs about 1280*1280.',
          maxLength: 16,
        })
      ),
    }),
  };
}
