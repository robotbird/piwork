import { translateMessage } from "@/lib/i18n/messages";

/**
 * Pure image-generation routing: the executable model table, request
 * validation, model selection and reference-table construction. No database,
 * network, Pi session or filesystem access lives here, so every rule is
 * unit-testable and shared by the in-process and sandbox backends.
 *
 * Chat Auto picks the orchestrating chat model; image Auto picks the image
 * model. This module only decides the latter. Authorization is applied by the
 * caller: `candidates` must already be the authorized ∩ executable set.
 */

export type ImageQuality = "fast" | "standard" | "pro";
export type ImageOperation = "generate" | "edit";

/** Upper bound of images a single provider request may ask for. */
export const MAX_IMAGES_PER_CALL = 4;
/** Upper bound of images one run may request in total, across calls. */
export const MAX_IMAGES_PER_RUN = 4;
/** Reference images accepted per request. */
export const MAX_REFERENCE_IMAGES = 3;
/** Largest reference image accepted, checked on the bytes actually read. */
export const MAX_REFERENCE_BYTES = 8 * 1024 * 1024;

/** Host-side total deadline: must stay below the sandbox bridge's 180 s. */
export const IMAGE_GEN_DEADLINE_MS = 150_000;

export type ImageSizeRule = {
  /** Sent when the caller omits `size`; always inside the verified range. */
  default: string;
  minPixels: number;
  maxPixels: number;
  /** Longest allowed long-edge / short-edge ratio. */
  maxAspectRatio: number;
};

export type ImageModelCapability = {
  modelId: string;
  quality: ImageQuality;
  /** Accepts reference images for editing (image-to-image). */
  edit: boolean;
  /** Preferred within its tier for rendering exact text inside the image. */
  renderText: boolean;
  /** Images per request the synchronous endpoint accepts. */
  maxImages: number;
  /** Reference images per request; 0 when `edit` is false. */
  maxReferences: number;
  size: ImageSizeRule;
};

/**
 * Models the synchronous DashScope `multimodal-generation` endpoint serves
 * with the request shape piwork sends (`input.messages` content
 * `[image..., text]` + `parameters.n/size`). Constraints come from the
 * official Model Studio references checked on 2026-12-30:
 *
 * - qwen-image-3.0 / 3.0-pro: text-to-image and editing, 1–3 input images,
 *   `n` 1–6, total pixels 512×512 to 2048×2048, ratio ≤ 8:1, PNG output.
 * - wan2.7-image-pro: text-to-image, editing and multi-reference generation
 *   (upstream accepts 1–9 images; capped by MAX_REFERENCE_IMAGES), `n` 1–4,
 *   custom sizes 768×768 to 2048×2048 for editing, strong text rendering.
 * - z-image-turbo: text-to-image only, exactly 1 image, total pixels
 *   512×512 to 2048×2048.
 * - wan2.6-t2i: text-to-image only, `n` 1–4, total pixels between
 *   1280×1280 and 1440×1440, ratio ≤ 4:1, default 1280×1280 (1024×1024 is
 *   below its minimum).
 *
 * Table order is the tie-break inside a tier. A model that is not listed is
 * not executable, even when an admin enabled it or the user names it.
 */
const QWEN_SIZE: ImageSizeRule = {
  default: "1024*1024",
  maxAspectRatio: 8,
  maxPixels: 2048 * 2048,
  minPixels: 512 * 512,
};

export const IMAGE_MODEL_CAPABILITIES: readonly ImageModelCapability[] = [
  {
    edit: true,
    maxImages: 6,
    maxReferences: MAX_REFERENCE_IMAGES,
    modelId: "qwen-image-3.0",
    quality: "standard",
    renderText: false,
    size: QWEN_SIZE,
  },
  {
    edit: false,
    maxImages: 4,
    maxReferences: 0,
    modelId: "wan2.6-t2i",
    quality: "standard",
    renderText: false,
    size: {
      default: "1280*1280",
      maxAspectRatio: 4,
      maxPixels: 1440 * 1440,
      minPixels: 1280 * 1280,
    },
  },
  {
    edit: false,
    maxImages: 1,
    maxReferences: 0,
    modelId: "z-image-turbo",
    quality: "fast",
    renderText: false,
    size: QWEN_SIZE,
  },
  {
    edit: true,
    maxImages: 6,
    maxReferences: MAX_REFERENCE_IMAGES,
    modelId: "qwen-image-3.0-pro",
    quality: "pro",
    renderText: false,
    size: QWEN_SIZE,
  },
  {
    edit: true,
    maxImages: 4,
    maxReferences: MAX_REFERENCE_IMAGES,
    modelId: "wan2.7-image-pro",
    quality: "pro",
    renderText: true,
    size: {
      default: "1024*1024",
      maxAspectRatio: 8,
      maxPixels: 2048 * 2048,
      minPixels: 768 * 768,
    },
  },
];

/** Preferred default image model when the user enabled it. */
export const DEFAULT_IMAGE_MODEL_ID = "qwen-image-3.0";

const CAPABILITY_BY_ID = new Map(
  IMAGE_MODEL_CAPABILITIES.map((capability) => [capability.modelId, capability])
);

export function imageModelCapability(
  modelId: string
): ImageModelCapability | undefined {
  return CAPABILITY_BY_ID.get(modelId);
}

export function isExecutableImageModel(modelId: string): boolean {
  return CAPABILITY_BY_ID.has(modelId);
}

/** Tiers Auto may pick without the user asking for the premium tier. */
const AUTO_TIERS: readonly ImageQuality[] = ["standard", "fast"];
const TIER_ORDER: Record<ImageQuality, number> = {
  fast: 1,
  pro: 2,
  standard: 0,
};

/**
 * Default image model for a set of executable ids: the platform default when
 * enabled, otherwise the first one in table order.
 */
export function preferredImageModelId(
  modelIds: Iterable<string>
): string | undefined {
  const available = new Set(modelIds);
  if (available.has(DEFAULT_IMAGE_MODEL_ID)) {
    return DEFAULT_IMAGE_MODEL_ID;
  }
  return IMAGE_MODEL_CAPABILITIES.find((capability) =>
    available.has(capability.modelId)
  )?.modelId;
}

export type ImageRouteCandidate = {
  modelId: string;
  name: string;
  /** Plugin flag: the model accepts image input. Required for editing. */
  vision?: boolean;
  pricePerImage?: number;
  currency?: string;
};

export type ImageRouteHints = {
  operation?: ImageOperation;
  quality?: ImageQuality;
  renderText?: boolean;
};

/** Raw tool arguments; every field is validated before use. */
export type ImageRouteRequest = {
  prompt?: unknown;
  model?: unknown;
  references?: unknown;
  n?: unknown;
  size?: unknown;
  operation?: unknown;
  quality?: unknown;
  renderText?: unknown;
  /** Model locked by the chat model picker; wins over `model`. */
  pinnedModelId?: string;
};

export type ImageRouteErrorCode =
  | "invalid_input"
  | "model_conflict"
  | "model_not_allowed"
  | "no_compatible_model"
  | "quality_unavailable"
  | "pro_confirmation_required";

export type ImageRouteFailure = {
  code: ImageRouteErrorCode;
  message: string;
  messageKey: string;
  params: Record<string, string | number>;
};

export type ImageRouteSuccess = {
  code: undefined;
  modelId: string;
  name: string;
  operation: ImageOperation;
  n: number;
  size: string;
  referenceCount: number;
  /** Why this model was chosen; echoed to the model and the user. */
  reason: string;
  pricePerImage?: number;
  currency?: string;
};

export type ImageRouteResult = ImageRouteSuccess | ImageRouteFailure;

function fail(
  code: ImageRouteErrorCode,
  messageKey: string,
  params: Record<string, string | number> = {}
): ImageRouteFailure {
  return {
    code,
    message: translateMessage(messageKey, params),
    messageKey,
    params,
  };
}

const SIZE_PATTERN = /^(\d{2,5})\*(\d{2,5})$/;

export function parseImageSize(
  size: string
): { width: number; height: number } | null {
  const match = SIZE_PATTERN.exec(size);
  if (!match) {
    return null;
  }
  return { height: Number(match[2]), width: Number(match[1]) };
}

function sizeFits(size: string, rule: ImageSizeRule): boolean {
  const parsed = parseImageSize(size);
  if (!parsed) {
    return false;
  }
  const pixels = parsed.width * parsed.height;
  const ratio = Math.max(
    parsed.width / parsed.height,
    parsed.height / parsed.width
  );
  return (
    pixels >= rule.minPixels &&
    pixels <= rule.maxPixels &&
    ratio <= rule.maxAspectRatio
  );
}

/** Validates the shared limits; returns the normalized request or a failure. */
export function validateImageRouteRequest(request: ImageRouteRequest):
  | {
      prompt: string;
      references: string[];
      operation: ImageOperation;
      n: number;
      size?: string;
      hints: ImageRouteHints;
    }
  | ImageRouteFailure {
  const { prompt, references, n, size, operation, quality, renderText } =
    request;
  if (typeof prompt !== "string" || !prompt.trim()) {
    return fail("invalid_input", "runtimeMessages.imagePromptRequired");
  }
  if (
    references !== undefined &&
    (!Array.isArray(references) ||
      references.some((item) => typeof item !== "string" || !item.trim()))
  ) {
    return fail("invalid_input", "runtimeMessages.imageReferencesInvalid", {
      limit: MAX_REFERENCE_IMAGES,
    });
  }
  const referenceList = (references ?? []) as string[];
  if (references !== undefined && referenceList.length === 0) {
    return fail("invalid_input", "runtimeMessages.imageReferencesInvalid", {
      limit: MAX_REFERENCE_IMAGES,
    });
  }
  if (referenceList.length > MAX_REFERENCE_IMAGES) {
    return fail("invalid_input", "runtimeMessages.imageReferencesInvalid", {
      limit: MAX_REFERENCE_IMAGES,
    });
  }
  if (
    operation !== undefined &&
    operation !== "generate" &&
    operation !== "edit"
  ) {
    return fail("invalid_input", "runtimeMessages.imageInvalidInput", {
      detail: "operation",
    });
  }
  const resolvedOperation: ImageOperation =
    operation ?? (referenceList.length > 0 ? "edit" : "generate");
  if (resolvedOperation === "edit" && referenceList.length === 0) {
    return fail("invalid_input", "runtimeMessages.imageReferencesInvalid", {
      limit: MAX_REFERENCE_IMAGES,
    });
  }
  if (resolvedOperation === "generate" && referenceList.length > 0) {
    return fail("invalid_input", "runtimeMessages.imageReferencesInvalid", {
      limit: MAX_REFERENCE_IMAGES,
    });
  }
  if (
    n !== undefined &&
    (!Number.isInteger(n) ||
      (n as number) < 1 ||
      (n as number) > MAX_IMAGES_PER_CALL)
  ) {
    return fail("invalid_input", "runtimeMessages.imageCountInvalid", {
      limit: MAX_IMAGES_PER_CALL,
    });
  }
  if (
    size !== undefined &&
    (typeof size !== "string" || !parseImageSize(size))
  ) {
    return fail("invalid_input", "runtimeMessages.imageSizeInvalid");
  }
  if (
    quality !== undefined &&
    !["fast", "standard", "pro"].includes(quality as string)
  ) {
    return fail("invalid_input", "runtimeMessages.imageInvalidInput", {
      detail: "quality",
    });
  }
  if (renderText !== undefined && typeof renderText !== "boolean") {
    return fail("invalid_input", "runtimeMessages.imageInvalidInput", {
      detail: "renderText",
    });
  }
  if (
    request.model !== undefined &&
    (typeof request.model !== "string" || !request.model.trim())
  ) {
    return fail("invalid_input", "runtimeMessages.imageInvalidInput", {
      detail: "model",
    });
  }
  return {
    hints: {
      ...(quality === undefined ? {} : { quality: quality as ImageQuality }),
      ...(renderText === undefined ? {} : { renderText }),
    },
    n: (n as number | undefined) ?? 1,
    operation: resolvedOperation,
    prompt: prompt.trim(),
    references: referenceList.map((item) => item.trim()),
    size: size as string | undefined,
  };
}

/**
 * Ordered model selection. Hard requirements (operation, references, count,
 * size) filter first; explicit choices are never overridden by hints; Auto
 * never upgrades to the pro tier on its own and never falls back to a model
 * that cannot honour the request.
 */
export function resolveImageRoute(
  request: ImageRouteRequest,
  candidates: readonly ImageRouteCandidate[]
): ImageRouteResult {
  const validated = validateImageRouteRequest(request);
  if ("code" in validated) {
    return validated;
  }
  const requirements = validated;
  const tableIndex = (modelId: string) =>
    IMAGE_MODEL_CAPABILITIES.findIndex((item) => item.modelId === modelId);
  const compatible = candidates.filter((candidate) => {
    const capability = CAPABILITY_BY_ID.get(candidate.modelId);
    if (!capability) {
      return false;
    }
    if (
      requirements.operation === "edit" &&
      (!capability.edit ||
        candidate.vision === false ||
        requirements.references.length > capability.maxReferences)
    ) {
      return false;
    }
    if (requirements.n > Math.min(capability.maxImages, MAX_IMAGES_PER_CALL)) {
      return false;
    }
    return requirements.size === undefined
      ? true
      : sizeFits(requirements.size, capability.size);
  });

  if (
    request.pinnedModelId &&
    request.model !== undefined &&
    request.model !== request.pinnedModelId
  ) {
    return fail("model_conflict", "runtimeMessages.imageModelConflict");
  }
  const explicit =
    request.pinnedModelId ??
    ((request.model as string | undefined)?.trim() || undefined);
  if (explicit !== undefined) {
    const chosen = compatible.find(
      (candidate) => candidate.modelId === explicit
    );
    if (!chosen) {
      return candidates.some((candidate) => candidate.modelId === explicit)
        ? fail("no_compatible_model", "runtimeMessages.imageNoCompatibleModel")
        : fail("model_not_allowed", "runtimeMessages.imageModelNotAllowed");
    }
    return success(
      chosen,
      requirements,
      request.pinnedModelId ? "界面指定的模型" : "指定的模型"
    );
  }

  const tiers = validated.hints.quality
    ? [validated.hints.quality]
    : AUTO_TIERS;
  let tierPool = compatible
    .filter((candidate) =>
      tiers.includes(
        CAPABILITY_BY_ID.get(candidate.modelId)?.quality as ImageQuality
      )
    )
    .sort(
      (left, right) =>
        TIER_ORDER[
          CAPABILITY_BY_ID.get(left.modelId)?.quality as ImageQuality
        ] -
          TIER_ORDER[
            CAPABILITY_BY_ID.get(right.modelId)?.quality as ImageQuality
          ] || tableIndex(left.modelId) - tableIndex(right.modelId)
    );
  if (tierPool.length === 0) {
    if (validated.hints.quality) {
      return fail(
        "quality_unavailable",
        "runtimeMessages.imageQualityUnavailable",
        {
          quality: validated.hints.quality,
        }
      );
    }
    return compatible.some(
      (candidate) => CAPABILITY_BY_ID.get(candidate.modelId)?.quality === "pro"
    )
      ? fail(
          "pro_confirmation_required",
          "runtimeMessages.imageProConfirmationRequired"
        )
      : fail("no_compatible_model", "runtimeMessages.imageNoCompatibleModel");
  }
  // Exact in-image text only re-ranks text-to-image inside the tier; editing
  // keeps table order so the verified editing model stays the default.
  if (validated.hints.renderText && requirements.operation === "generate") {
    const textPool = tierPool.filter(
      (candidate) => CAPABILITY_BY_ID.get(candidate.modelId)?.renderText
    );
    if (textPool.length > 0) {
      tierPool = textPool;
    }
  }
  return success(
    tierPool[0],
    requirements,
    validated.hints.quality ? "按指定档位自动选择" : "按默认档位自动选择"
  );
}

function success(
  candidate: ImageRouteCandidate,
  requirements: {
    operation: ImageOperation;
    n: number;
    size?: string;
    references: string[];
  },
  reason: string
): ImageRouteSuccess {
  const capability = CAPABILITY_BY_ID.get(candidate.modelId);
  return {
    code: undefined,
    currency: candidate.currency,
    modelId: candidate.modelId,
    n: requirements.n,
    name: candidate.name,
    operation: requirements.operation,
    pricePerImage: candidate.pricePerImage,
    reason,
    referenceCount: requirements.references.length,
    size: requirements.size ?? capability?.size.default ?? "1024*1024",
  };
}

export type ImageReference = {
  key: string;
  url: string;
  /** Workspace-style path accepted as a legacy alias of `key`. */
  alias?: string;
  /** Display label for the tool description; never a URL or host path. */
  label: string;
};

type ReferenceMessage = {
  role: string;
  parts: Record<string, unknown>[];
};

/**
 * Short references for one run: the latest user message carrying image
 * uploads and the latest assistant message carrying delivered image cards.
 * `currentAttachmentNames` are the workspace file names of the last user
 * message's file parts, in order; they become aliases for those uploads.
 */
export function collectImageReferences(
  messages: ReferenceMessage[],
  currentAttachmentNames: string[] = []
): ImageReference[] {
  const isUploadMime = (mime: unknown) =>
    typeof mime === "string" && EDITABLE_MIMES.has(mime);
  const references: ImageReference[] = [];
  const isCurrent = (index: number) => index === messages.length - 1;
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const message = messages[index];
    if (message?.role !== "user") {
      continue;
    }
    const files = message.parts.filter(
      (part) =>
        part.type === "file" &&
        typeof part.url === "string" &&
        isUploadMime(part.mediaType)
    );
    if (files.length === 0) {
      continue;
    }
    let fileIndex = 0;
    let uploadCount = 0;
    for (const part of message.parts) {
      if (part.type !== "file") {
        continue;
      }
      const alias = isCurrent(index)
        ? currentAttachmentNames[fileIndex]
        : undefined;
      fileIndex += 1;
      if (
        typeof part.url !== "string" ||
        !isUploadMime(part.mediaType) ||
        typeof part.filename !== "string"
      ) {
        continue;
      }
      uploadCount += 1;
      references.push({
        key: `upload:${uploadCount}`,
        label: part.filename,
        ...(alias ? { alias } : {}),
        url: part.url,
      });
    }
    break;
  }
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const message = messages[index];
    if (message?.role !== "assistant") {
      continue;
    }
    const cards = message.parts.filter(
      (part) =>
        part.type === "data-delivered-file" &&
        typeof part.data === "object" &&
        part.data !== null &&
        isUploadMime((part.data as { contentType?: unknown }).contentType) &&
        typeof (part.data as { url?: unknown }).url === "string" &&
        typeof (part.data as { filename?: unknown }).filename === "string"
    );
    if (cards.length === 0) {
      continue;
    }
    let order = 0;
    for (const part of cards) {
      order += 1;
      const data = part.data as {
        filename: string;
        url: string;
      };
      references.push({
        alias: `generated/${data.filename}`,
        key: `result:${order}`,
        label: data.filename,
        url: data.url,
      });
    }
    break;
  }
  return references;
}

const EDITABLE_MIMES = new Set(["image/png", "image/jpeg", "image/webp"]);

export type ImageGenerationGrant = {
  allowedModelIds: readonly string[];
  pinnedModelId?: string;
  references?: readonly ImageReference[];
};

/**
 * Assembles the per-run image grant from the user's role-scoped catalog.
 * Undefined when the user has no image entry, the orchestrating chat model
 * cannot call tools, or the picker-pinned model is not among the entries.
 */
export function buildImageGenerationGrant(input: {
  catalog: ReadonlyArray<{ id: string; imageModelId?: string }>;
  orchestratorSupportsTools: boolean;
  pinnedImageModelId?: string;
  messages: ReferenceMessage[];
  attachmentNames?: string[];
}): ImageGenerationGrant | undefined {
  const imageModelIds = input.catalog.flatMap((model) =>
    model.imageModelId === undefined ? [] : [model.imageModelId]
  );
  if (
    imageModelIds.length === 0 ||
    !input.orchestratorSupportsTools ||
    (input.pinnedImageModelId !== undefined &&
      !imageModelIds.includes(input.pinnedImageModelId))
  ) {
    return;
  }
  return {
    allowedModelIds: imageModelIds,
    ...(input.pinnedImageModelId
      ? { pinnedModelId: input.pinnedImageModelId }
      : {}),
    references: collectImageReferences(input.messages, input.attachmentNames),
  };
}

/** Stable tool error; `code` is the contract, `message` is safe to relay. */
export class ImageGenError extends Error {
  readonly code:
    | ImageRouteErrorCode
    | "reference_unavailable"
    | "run_limit"
    | "outcome_unknown"
    | "delivery_failed"
    | "aborted"
    | "upstream_rejected"
    | "not_configured";

  constructor(
    code: ImageGenError["code"],
    messageKey: string,
    params: Record<string, string | number> = {},
    options?: { cause?: unknown }
  ) {
    super(translateMessage(messageKey, params), options);
    this.code = code;
    this.name = "ImageGenError";
  }
}

export function imageGenErrorFromRoute(
  failure: ImageRouteFailure
): ImageGenError {
  return new ImageGenError(failure.code, failure.messageKey, failure.params);
}
