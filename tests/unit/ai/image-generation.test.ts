import "../../support/runtime-env";
import assert from "node:assert/strict";
import { mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import type {
  Api,
  AssistantImages,
  ImageModel,
  Model,
} from "@earendil-works/pi-ai";
import type { ModelRouteRequest } from "@earendil-works/pi-coding-agent";
import type {
  ImageGenerationModelInfo,
  ImageGenerationSetup,
} from "../../../lib/ai/image-generation.ts";
import {
  createDashScopeImagesFunction,
  DASHSCOPE_IMAGES_API,
  IMAGE_GENERATION_PROVIDER_ID,
  imageGenVirtualCatalogModel,
  imageGenVirtualModelDefinition,
  toImageModel,
} from "../../../lib/ai/image-generation.ts";
import {
  ImageGenError,
  MAX_REFERENCE_BYTES,
} from "../../../lib/ai/image-routing.ts";
import {
  createImageGenTool,
  type ImageGenToolOptions,
} from "../../../lib/ai/image-tools.ts";
import type { ImageGenerationGrant } from "../../../lib/runtime/protocol/index.ts";
import type { DeliveredFileData } from "../../../lib/types.ts";

const MODEL: ImageModel<typeof DASHSCOPE_IMAGES_API> = {
  api: DASHSCOPE_IMAGES_API,
  baseUrl: "https://dashscope.example/v1",
  cost: { cacheRead: 0, cacheWrite: 0, input: 0, output: 0 },
  id: "qwen-image-test",
  input: ["text"],
  name: "Qwen Image Test",
  output: ["image"],
  provider: IMAGE_GENERATION_PROVIDER_ID,
  type: "image",
};
const SELECTION = { id: `image-gen/${MODEL.id}`, name: MODEL.name };

function jsonResponse(payload: unknown, status = 200): Response {
  return new Response(JSON.stringify(payload), {
    headers: { "Content-Type": "application/json" },
    status,
  });
}

function routeRequest(
  overrides: Partial<ModelRouteRequest> = {}
): ModelRouteRequest {
  return {
    messages: [],
    model: imageGenVirtualCatalogModel(SELECTION),
    reason: "user",
    thinkingLevel: "off",
    ...overrides,
  } as ModelRouteRequest;
}

const ORCHESTRATOR: Model<Api> = {
  api: "openai-completions",
  baseUrl: "https://example",
  contextWindow: 128_000,
  cost: { cacheRead: 0, cacheWrite: 0, input: 0, output: 0 },
  id: "orchestrator",
  input: ["text"],
  maxTokens: 8192,
  name: "Orchestrator",
  provider: "installation:test",
  reasoning: false,
};

test("dashscope images function maps a native synchronous response", async () => {
  const generateImages = createDashScopeImagesFunction({
    apiKey: "key",
    baseUrl: "https://dashscope.example/compatible-mode/v1",
    // biome-ignore lint/suspicious/useAwait: fetch-compatible stub answers synchronously.
    fetchImpl: async (input, init) => {
      const url = String(input);
      if (url.includes("multimodal-generation")) {
        const body = JSON.parse(String(init?.body)) as {
          input: { messages: unknown[] };
        };
        assert.ok(body.input.messages.length > 0, "native messages shape");
        return jsonResponse({
          output: {
            choices: [
              {
                finish_reason: "stop",
                message: {
                  content: [
                    { image: "https://img.example/a.png", type: "image" },
                  ],
                  role: "assistant",
                },
              },
            ],
          },
        });
      }
      return new Response(Buffer.from("hello"), { status: 200 });
    },
  });
  const result = await generateImages.generateImages(MODEL, {
    input: [{ text: "a cat", type: "text" }],
  });
  assert.equal(result.stopReason, "stop");
  assert.equal(result.output.length, 1);
  assert.equal(result.output[0]?.type, "image");
  if (result.output[0]?.type === "image") {
    assert.equal(
      result.output[0].data,
      Buffer.from("hello").toString("base64")
    );
  }
});

test("dashscope images function surfaces http errors verbatim", async () => {
  const generateImages = createDashScopeImagesFunction({
    apiKey: "key",
    baseUrl: "https://dashscope.example/compatible-mode/v1",
    fetchImpl: async () =>
      jsonResponse({ code: "InvalidApiKey", message: "InvalidApiKey" }, 401),
  });
  const result = await generateImages.generateImages(MODEL, {
    input: [{ text: "a cat", type: "text" }],
  });
  assert.equal(result.stopReason, "error");
  assert.match(result.errorMessage ?? "", /401/);
  assert.match(result.errorMessage ?? "", /InvalidApiKey/);
});

test("dashscope images function rejects async task models with a sync hint", async () => {
  const generateImages = createDashScopeImagesFunction({
    apiKey: "key",
    baseUrl: "https://dashscope.example/compatible-mode/v1",
    fetchImpl: async () =>
      jsonResponse({ output: { task_id: "t-1", task_status: "PENDING" } }),
  });
  const result = await generateImages.generateImages(MODEL, {
    input: [{ text: "a cat", type: "text" }],
  });
  assert.equal(result.stopReason, "error");
  assert.match(result.errorMessage ?? "", /qwen-image-3\.0/);
});

test("dashscope images function maps reference images into the content array", async () => {
  const generateImages = createDashScopeImagesFunction({
    apiKey: "key",
    baseUrl: "https://dashscope.example/compatible-mode/v1",
    // biome-ignore lint/suspicious/useAwait: fetch-compatible stub answers synchronously.
    fetchImpl: async (input, init) => {
      const url = String(input);
      if (url.includes("multimodal-generation")) {
        const body = JSON.parse(String(init?.body)) as {
          input: {
            messages: Array<{
              content: Array<{ image?: string; text?: string }>;
            }>;
          };
        };
        capturedContent = body.input.messages[0]?.content ?? [];
        return jsonResponse({
          output: {
            choices: [
              {
                message: {
                  content: [{ image: "https://img.example/edited.png" }],
                },
              },
            ],
          },
        });
      }
      return new Response(Buffer.from("edited-bytes"), { status: 200 });
    },
  });
  let capturedContent: Array<{ image?: string; text?: string }> = [];
  const result = await generateImages.generateImages(MODEL, {
    input: [
      { data: "eA==", mimeType: "image/png", type: "image" },
      { text: "keep subject, change style to oil painting", type: "text" },
    ],
  });
  assert.equal(result.stopReason, "stop");
  assert.equal(capturedContent.length, 2);
  assert.match(
    capturedContent[0]?.image ?? "",
    /^data:image\/png;base64,eA==$/
  );
  assert.equal(
    capturedContent[1]?.text,
    "keep subject, change style to oil painting"
  );
});

test("virtual model route: user message goes to the orchestrator", async () => {
  const definition = imageGenVirtualModelDefinition(
    () => ORCHESTRATOR,
    SELECTION
  );
  const route = await definition.route(routeRequest({ reason: "user" }));
  assert.equal(route.model.id, "orchestrator");
});

test("virtual model route: continuation sticks to the previous physical model", async () => {
  const previous = { ...ORCHESTRATOR, id: "first-physical" };
  const definition = imageGenVirtualModelDefinition(
    () => ORCHESTRATOR,
    SELECTION
  );
  const route = await definition.route(
    routeRequest({
      previous: { model: previous, thinkingLevel: "off" },
      reason: "continuation",
    })
  );
  assert.equal(route.model.id, "first-physical");
});

test("virtual model route: retry prefers the failed model to preserve caches", async () => {
  const failed = { ...ORCHESTRATOR, id: "failed-physical" };
  const definition = imageGenVirtualModelDefinition(
    () => ORCHESTRATOR,
    SELECTION
  );
  const route = await definition.route(
    routeRequest({
      failed: {
        message: { role: "assistant" } as never,
        model: failed,
      },
      reason: "retry",
    })
  );
  assert.equal(route.model.id, "failed-physical");
});

test("virtual model route: throws without an orchestrator on user requests", async () => {
  const definition = imageGenVirtualModelDefinition(() => undefined, SELECTION);
  await assert.rejects(async () => {
    await definition.route(routeRequest({ reason: "user" }));
  });
});

test("virtual catalog entry uses the pi-virtual api id", () => {
  const entry = imageGenVirtualCatalogModel(SELECTION);
  assert.equal(entry.api, "pi-virtual");
  assert.equal(entry.provider, "piwork");
  assert.equal(entry.id, SELECTION.id);
});

test("individual image selections keep their Pi virtual model identity", async () => {
  const selection = {
    id: "image-gen/kling/kling-v3-image-generation",
    name: "Kling V3 Image",
  };
  const model = imageGenVirtualCatalogModel(selection);
  const definition = imageGenVirtualModelDefinition(() => ORCHESTRATOR, model);
  assert.equal(model.id, selection.id);
  assert.equal(model.name, selection.name);
  assert.equal(definition.id, selection.id);
  assert.equal(
    (await definition.route(routeRequest({ model }))).model.id,
    ORCHESTRATOR.id
  );
});

test("toImageModel keeps catalog ids and zeroes token cost", () => {
  const model = toImageModel(
    "piwork-images",
    {
      features: { vision: false },
      label: { en: "Wan", "zh-CN": "万相" },
      modelId: "wan2.6-t2i",
      modelType: "image",
      pricing: { currency: "CNY", output: 0.2 },
    },
    "https://dashscope.example/v1"
  );
  assert.equal(model.id, "wan2.6-t2i");
  assert.equal(model.type, "image");
  assert.deepEqual(model.cost, {
    cacheRead: 0,
    cacheWrite: 0,
    input: 0,
    output: 0,
  });
});

// ---------------------------------------------------------------------------
// image_gen tool: authorization, routing, per-run guard, references, delivery
// ---------------------------------------------------------------------------

type ToolCall = Awaited<ReturnType<typeof createImageGenTool>>;

const PNG = Buffer.concat([
  Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
  Buffer.from("png-body"),
]);
const JPEG = Buffer.concat([
  Buffer.from([0xff, 0xd8, 0xff]),
  Buffer.from("jpeg-body"),
]);
const WEBP = Buffer.concat([
  Buffer.from("RIFF"),
  Buffer.from([0, 0, 0, 0]),
  Buffer.from("WEBP"),
  Buffer.from("webp-body"),
]);
const GIF = Buffer.concat([Buffer.from("GIF89a"), Buffer.from("gif-body")]);

const FULL_CATALOG: ImageGenerationModelInfo[] = [
  {
    currency: "CNY",
    modelId: "qwen-image-3.0",
    name: "千问图像 3.0",
    pricePerImage: 0.18,
    vision: true,
  },
  {
    currency: "CNY",
    modelId: "wan2.6-t2i",
    name: "万相文生图 2.6",
    pricePerImage: 0.2,
    vision: false,
  },
  {
    currency: "CNY",
    modelId: "z-image-turbo",
    name: "Z-Image Turbo",
    pricePerImage: 0.1,
    vision: false,
  },
  {
    currency: "CNY",
    modelId: "qwen-image-3.0-pro",
    name: "千问图像 3.0 Pro",
    pricePerImage: 0.25,
    vision: true,
  },
  {
    currency: "CNY",
    modelId: "wan2.7-image-pro",
    name: "万相图像 2.7 Pro",
    pricePerImage: 0.5,
    vision: true,
  },
];

function setupWith(
  models: ImageGenerationModelInfo[] = FULL_CATALOG
): ImageGenerationSetup {
  return {
    apiKey: "key",
    baseUrl: "https://dashscope.example/v1",
    defaultModelId: "qwen-image-3.0",
    imageModels: [],
    models,
    providerKey: "tongyi",
    providerName: "通义",
  };
}

type GenerateCall = {
  modelId: string;
  n?: number;
  references?: { data: string; mimeType: string }[];
  size?: string;
};

function imageResult(modelId: string, bytes = PNG, count = 1) {
  return {
    api: DASHSCOPE_IMAGES_API,
    model: modelId,
    output: Array.from({ length: count }, () => ({
      data: bytes.toString("base64"),
      mimeType: "image/png",
      type: "image" as const,
    })),
    provider: IMAGE_GENERATION_PROVIDER_ID,
    stopReason: "stop" as const,
    timestamp: Date.now(),
  };
}

type Harness = {
  calls: GenerateCall[];
  cards: DeliveredFileData[];
  tool: ToolCall;
  readUrls: string[];
  stored: number;
};

let harnessSequence = 0;

async function harness(
  options: {
    allowedModelIds?: string[];
    catalog?: ImageGenerationModelInfo[];
    generate?: (input: GenerateCall) => Promise<AssistantImages>;
    grant?: Partial<ImageGenerationGrant>;
    readReference?: ImageGenToolOptions["readReference"];
    onStored?: ImageGenToolOptions["onStored"];
    workspaceDir?: string | null;
    writeWorkspace?: ImageGenToolOptions["writeWorkspace"];
    authorize?: ImageGenToolOptions["authorize"];
  } = {}
): Promise<Harness> {
  const calls: GenerateCall[] = [];
  const cards: DeliveredFileData[] = [];
  const readUrls: string[] = [];
  const state = { stored: 0 };
  // Private storage keys on runId + call id + content; keep each harness unique.
  harnessSequence += 1;
  const catalog: ImageGenerationModelInfo[] = options.catalog ?? FULL_CATALOG;
  const allowedModelIds =
    options.allowedModelIds ?? catalog.map((m) => m.modelId);
  const tool = await createImageGenTool({
    authorize: () => Promise.resolve(new Set(allowedModelIds)),
    generate: (input) => {
      calls.push(input);
      return options.generate
        ? options.generate(input)
        : Promise.resolve(imageResult(input.modelId));
    },
    getSetup: () => Promise.resolve(setupWith(catalog)),
    grant: { allowedModelIds, ...options.grant },
    onDelivered: (file) => {
      cards.push(file);
    },
    onStored:
      options.onStored ??
      (() => {
        state.stored += 1;
        return Promise.resolve();
      }),
    readReference: (url) => {
      readUrls.push(url);
      return Promise.resolve(
        options.readReference ? options.readReference(url) : { bytes: PNG }
      );
    },
    runId: `run-${harnessSequence}`,
    userId: "user-1",
    ...(options.workspaceDir === undefined
      ? { workspaceDir: null }
      : { workspaceDir: options.workspaceDir }),
    ...(options.writeWorkspace
      ? { writeWorkspace: options.writeWorkspace }
      : {}),
  });
  return { calls, cards, readUrls, stored: state.stored, tool };
}

const properties = (tool: ToolCall): Record<string, unknown> =>
  (tool.parameters as { properties: Record<string, unknown> }).properties;

async function rejection(promise: Promise<unknown>): Promise<ImageGenError> {
  try {
    await promise;
  } catch (error) {
    assert.ok(
      error instanceof ImageGenError,
      `expected ImageGenError, got ${String(error)}`
    );
    return error;
  }
  return assert.fail("expected the call to reject");
}

test("image_gen tool writes workspace files, delivers cards, returns urls", async (t) => {
  const cwd = await mkdtemp(join(tmpdir(), "piwork-imagegen-"));
  t.after(() => rm(cwd, { force: true, recursive: true }));
  const h = await harness({ workspaceDir: cwd });
  const result = await h.tool.execute("call-1", {
    prompt: "一只在雪地里的红狐",
  });
  const [{ text }] = result.content as { text: string }[];
  assert.match(text, /千问图像 3\.0/);
  assert.match(text, /new:1/);
  assert.doesNotMatch(text, /generated\/.*undefined/);
  assert.equal(h.calls.length, 1);
  assert.equal(h.calls[0]?.modelId, "qwen-image-3.0");
  assert.equal(h.calls[0]?.size, "1024*1024");
  assert.equal(h.cards.length, 1);
  assert.equal(h.cards[0]?.contentType, "image/png");
  const { images } = result.details as {
    images: { path?: string; reference: string }[];
  };
  const { path: firstPath = "", reference } = images[0] ?? {};
  assert.ok(firstPath, "workspace path recorded");
  assert.equal(reference, "new:1");
  const written = await readFile(join(cwd, firstPath), null);
  assert.equal(written.byteLength, PNG.byteLength);
  // A run without a workspace delivers the card only.
  const bare = await harness();
  const bareResult = await bare.tool.execute("call-1", { prompt: "x" });
  assert.equal(bare.cards.length, 1);
  assert.equal(
    (bareResult.details as { images: { path?: string }[] }).images[0]?.path,
    undefined
  );
});

test("A2: reference edits never reach a text-to-image model, whichever way the model is chosen", async () => {
  const catalog = FULL_CATALOG.filter((m) => m.modelId === "z-image-turbo");
  const auto = await harness({
    catalog,
    readReference: async () => ({ bytes: PNG }),
  });
  const pinned = await harness({
    catalog,
    grant: { pinnedModelId: "z-image-turbo" },
    readReference: async () => ({ bytes: PNG }),
  });
  const named = await harness({
    catalog,
    readReference: async () => ({ bytes: PNG }),
  });
  const errors = await Promise.all([
    rejection(
      auto.tool.execute("a", {
        prompt: "改成油画风格",
        references: ["upload:1"],
      })
    ),
    rejection(
      pinned.tool.execute("p", {
        prompt: "改成油画风格",
        references: ["upload:1"],
      })
    ),
    rejection(
      named.tool.execute("n", {
        model: "z-image-turbo",
        prompt: "改成油画风格",
        references: ["upload:1"],
      })
    ),
  ]);
  for (const error of errors) {
    assert.equal(error.code, "no_compatible_model", error.message);
  }
  assert.equal(auto.calls.length + pinned.calls.length + named.calls.length, 0);
  // Without the editable model the references parameter is not even advertised.
  assert.equal("references" in properties(pinned.tool), false);
  assert.equal("references" in properties(auto.tool), false);
  // An edit-capable pool advertises references even with no material yet (new:N).
  const editable = await harness();
  assert.ok("references" in properties(editable.tool));
  assert.match(editable.tool.description, /new:1/);
});

test("A4: explicit hints choose the tier; prompt wording never does", async () => {
  const pickIn = (target: Harness) => {
    const pick = (params: Record<string, unknown>) =>
      target.tool
        .execute(`call-${target.calls.length}`, params)
        .then(() => target.calls.at(-1)?.modelId);
    return pick;
  };
  // Four single-image calls fit one run (the per-run cap is four).
  const h = await harness({ readReference: async () => ({ bytes: PNG }) });
  const pick = pickIn(h);
  assert.equal(
    await pick({ prompt: "国风水彩海报，高质量商业插画" }),
    "qwen-image-3.0"
  );
  assert.equal(await pick({ prompt: "快速画个头像草稿" }), "qwen-image-3.0");
  assert.equal(await pick({ prompt: "x", quality: "fast" }), "z-image-turbo");
  assert.equal(
    await pick({ prompt: "x", quality: "pro" }),
    "qwen-image-3.0-pro"
  );
  const e = await harness({
    grant: {
      references: [{ key: "upload:1", label: "a.png", url: "/api/files/a" }],
    },
    readReference: async () => ({ bytes: PNG }),
  });
  const pickEdit = pickIn(e);
  assert.equal(
    await pickEdit({ prompt: "x", quality: "pro", renderText: true }),
    "wan2.7-image-pro"
  );
  assert.equal(
    await pickEdit({
      prompt: "保持包装，标题为春茶",
      quality: "pro",
      references: ["upload:1"],
      renderText: true,
    }),
    "qwen-image-3.0-pro"
  );
  // Editing without a tier stays on the standard editing model.
  assert.equal(
    await pickEdit({ prompt: "保持主体，改成油画", references: ["upload:1"] }),
    "qwen-image-3.0"
  );
  assert.equal(e.calls.at(-1)?.references?.[0]?.data, PNG.toString("base64"));
  assert.equal(e.calls.at(-1)?.references?.[0]?.mimeType, "image/png");
  // wan2.6-t2i resolves its own default size.
  const wan = await harness({ allowedModelIds: ["wan2.6-t2i"] });
  await wan.tool.execute("w", { prompt: "x" });
  assert.equal(wan.calls[0]?.size, "1280*1280");
  await assert.rejects(
    wan.tool.execute("w2", { prompt: "x", size: "1024*1024" }),
    /没有满足|No available/
  );
  assert.equal(wan.calls.length, 1);
});

test("A5: the picker pin wins, incompatible requests are rejected, never downgraded", async () => {
  const pinned = await harness({
    grant: { pinnedModelId: "qwen-image-3.0" },
    readReference: async () => ({ bytes: PNG }),
  });
  assert.equal("model" in properties(pinned.tool), false);
  // Hints never override the pin; a different model argument is a conflict.
  await pinned.tool.execute("a", {
    prompt: "x",
    quality: "pro",
    renderText: true,
  });
  assert.equal(pinned.calls[0]?.modelId, "qwen-image-3.0");
  await pinned.tool.execute("a2", { model: "qwen-image-3.0", prompt: "x" });
  assert.equal(pinned.calls[1]?.modelId, "qwen-image-3.0");
  const conflict = await rejection(
    pinned.tool.execute("b", { model: "wan2.6-t2i", prompt: "x" })
  );
  assert.equal(conflict.code, "model_conflict");
  assert.equal(pinned.calls.length, 2);
  const named = await harness();
  const notAllowed = await rejection(
    named.tool.execute("c", {
      model: "kling/kling-v3-image-generation",
      prompt: "x",
    })
  );
  assert.equal(notAllowed.code, "model_not_allowed");
  const noEdit = await rejection(
    named.tool.execute("d", {
      model: "wan2.6-t2i",
      prompt: "x",
      references: ["upload:1"],
    })
  );
  assert.equal(noEdit.code, "no_compatible_model");
  const missingRefs = await rejection(
    named.tool.execute("e", { operation: "edit", prompt: "x" })
  );
  assert.equal(missingRefs.code, "invalid_input");
  const tooMany = await rejection(
    named.tool.execute("f", { n: 5, prompt: "x" })
  );
  assert.equal(tooMany.code, "invalid_input");
  const singleOnly = await rejection(
    named.tool.execute("g", { model: "z-image-turbo", n: 2, prompt: "x" })
  );
  assert.equal(singleOnly.code, "no_compatible_model");
  assert.equal(named.calls.length, 0);
  await assert.rejects(
    createImageGenTool({
      getSetup: async () => setupWith(),
      grant: {
        allowedModelIds: ["qwen-image-3.0"],
        pinnedModelId: "wan2.6-t2i",
      },
      userId: "u",
    }),
    (error: unknown) =>
      error instanceof ImageGenError && error.code === "model_not_allowed"
  );
});

test("A6: one run reserves at most four images and never repeats a paid call", async () => {
  let inFlight = 0;
  const h = await harness({
    generate: async (input) => {
      inFlight += 1;
      await new Promise((resolve) => setTimeout(resolve, 20));
      inFlight -= 1;
      return imageResult(input.modelId, PNG, input.n ?? 1);
    },
  });
  const [first, second] = await Promise.all([
    h.tool.execute("same", { n: 2, prompt: "x" }),
    h.tool.execute("same", { n: 2, prompt: "x" }),
  ]);
  assert.equal(h.calls.length, 1, "the same call id generates once");
  assert.equal(inFlight, 0);
  assert.equal(h.cards.length, 2, "each image is delivered once");
  assert.deepEqual(first.details, second.details);
  const conflict = await rejection(
    h.tool.execute("same", { n: 2, prompt: "y" })
  );
  assert.equal(conflict.code, "invalid_input");
  // 2 reserved + 3 requested > 4: rejected before reaching the provider.
  const limited = await rejection(
    h.tool.execute("next", { n: 3, prompt: "x" })
  );
  assert.equal(limited.code, "run_limit");
  assert.equal(h.calls.length, 1);
  // Two distinct calls asking three each: only one batch passes.
  const run = await harness({
    generate: async (input) => imageResult(input.modelId, PNG, input.n ?? 1),
  });
  await run.tool.execute("one", { n: 3, prompt: "x" });
  const second3 = await rejection(
    run.tool.execute("two", { n: 3, prompt: "y" })
  );
  assert.equal(second3.code, "run_limit");
  assert.equal(run.calls.length, 1);
  assert.equal(run.cards.length, 3);
});

test("A6: an unknown outcome (timeout or abort) stops further paid calls in the run", async () => {
  const aborted = await harness({
    generate: async (input) => ({
      ...imageResult(input.modelId),
      output: [],
      stopReason: "aborted" as const,
    }),
  });
  const first = await rejection(aborted.tool.execute("a", { prompt: "x" }));
  assert.equal(first.code, "aborted");
  const blocked = await rejection(aborted.tool.execute("b", { prompt: "x" }));
  assert.equal(blocked.code, "outcome_unknown");
  assert.equal(aborted.calls.length, 1);
  const transport = await harness({
    generate: async (input) => ({
      ...imageResult(input.modelId),
      errorMessage: "image_gen: request failed: fetch failed",
      output: [],
      stopReason: "error" as const,
    }),
  });
  await rejection(transport.tool.execute("a", { prompt: "x" }));
  const unknown = await rejection(transport.tool.execute("b", { prompt: "x" }));
  assert.equal(unknown.code, "outcome_unknown");
  assert.equal(transport.calls.length, 1);
  // A clear upstream rejection is a known failure: no retry by the tool, no lock.
  const rejected = await harness({
    generate: async (input) => ({
      ...imageResult(input.modelId),
      errorMessage:
        'image_gen: DashScope 400: {"code":"InvalidParameter","message":"size invalid"}',
      output: [],
      stopReason: "error" as const,
    }),
  });
  const clear = await rejection(
    rejected.tool.execute("a", { prompt: "x", size: "1664*928" })
  );
  assert.equal(clear.code, "upstream_rejected");
  assert.match(clear.message, /InvalidParameter/);
  await rejection(rejected.tool.execute("b", { prompt: "x" }));
  assert.equal(rejected.calls.length, 2);
});

test("A1: authorization is re-read before every paid call; revocation applies at once", async () => {
  let allowed = new Set(["qwen-image-3.0"]);
  let reads = 0;
  const tool = await createImageGenTool({
    authorize: () => {
      reads += 1;
      return Promise.resolve(allowed);
    },
    generate: async () => assert.fail("must not generate"),
    getSetup: async () => setupWith(),
    grant: { allowedModelIds: ["qwen-image-3.0", "z-image-turbo"] },
    userId: "u",
  });
  allowed = new Set(["z-image-turbo"]);
  const error = await rejection(
    tool.execute("a", { model: "qwen-image-3.0", prompt: "x" })
  );
  assert.equal(error.code, "model_not_allowed");
  assert.equal(reads, 1);
  assert.doesNotMatch(error.message, /z-image-turbo|wan2/);
  // Every granted id revoked: nothing is callable, including Auto.
  allowed = new Set();
  const none = await rejection(tool.execute("b", { prompt: "x" }));
  assert.equal(none.code, "no_compatible_model");
  assert.equal(reads, 2);
});

test("B2/B3: references resolve through short keys and aliases, read from the library as the user", async () => {
  const h = await harness({
    grant: {
      references: [
        {
          alias: "photo.jpg",
          key: "upload:1",
          label: "photo.jpg",
          url: "/api/files/photo",
        },
        {
          alias: "generated/anchor.png",
          key: "result:1",
          label: "anchor.png",
          url: "/api/files/anchor",
        },
      ],
    },
    readReference: (url) => {
      if (url === "/api/files/photo") {
        return Promise.resolve({ bytes: JPEG, contentType: "image/jpeg" });
      }
      if (url === "/api/files/anchor") {
        return Promise.resolve({ bytes: WEBP, contentType: "image/webp" });
      }
      // Images delivered earlier in this run live under the same private store.
      return Promise.resolve({ bytes: PNG });
    },
  });
  await h.tool.execute("a", {
    prompt: "x",
    references: ["upload:1", "generated/anchor.png"],
  });
  assert.deepEqual(h.readUrls, ["/api/files/photo", "/api/files/anchor"]);
  assert.deepEqual(
    h.calls[0]?.references?.map((item) => item.mimeType),
    ["image/jpeg", "image/webp"]
  );
  // new:N chains within the run: the delivered image becomes a reference.
  await h.tool.execute("b", {
    operation: "edit",
    prompt: "y",
    references: ["new:1"],
  });
  assert.equal(h.readUrls.at(-1), h.cards[0]?.url);
  // Unknown keys, raw paths and URLs are rejected before any paid request.
  for (const bad of [
    "upload:9",
    "result:2",
    "/etc/passwd",
    "/api/files/photo",
    "generated/nope.png",
    "https://evil.example/x.png",
  ]) {
    // biome-ignore lint/performance/noAwaitInLoops: each rejection is asserted on its own.
    const error = await rejection(
      h.tool.execute(`bad-${bad}`, { prompt: "x", references: [bad] })
    );
    assert.equal(error.code, "reference_unavailable", bad);
  }
  // Unreadable, oversized, non-image or unsupported references fail closed;
  // the real bytes decide the MIME type, not the declared one.
  const broken = await harness({
    grant: {
      references: [
        { key: "upload:1", label: "a.png", url: "/api/files/a" },
        { key: "upload:2", label: "big.png", url: "/api/files/big" },
        { key: "upload:3", label: "text.png", url: "/api/files/text" },
        { key: "upload:4", label: "anim.gif", url: "/api/files/gif" },
        { key: "upload:5", label: "gone.png", url: "/api/files/gone" },
      ],
    },
    readReference: async (url) =>
      url === "/api/files/a"
        ? { bytes: WEBP, contentType: "image/png" }
        : url === "/api/files/big"
          ? { bytes: new Uint8Array(MAX_REFERENCE_BYTES + 1) }
          : url === "/api/files/text"
            ? { bytes: new TextEncoder().encode("not an image") }
            : url === "/api/files/gif"
              ? { bytes: GIF }
              : null,
  });
  for (const key of ["upload:2", "upload:3", "upload:4", "upload:5"]) {
    // biome-ignore lint/performance/noAwaitInLoops: each rejection is asserted on its own.
    const error = await rejection(
      broken.tool.execute(key, { prompt: "x", references: [key] })
    );
    assert.equal(error.code, "reference_unavailable", key);
  }
  assert.equal(broken.calls.length, 0);
  await broken.tool.execute("ok", { prompt: "x", references: ["upload:1"] });
  assert.equal(broken.calls[0]?.references?.[0]?.mimeType, "image/webp");
});

test("B3/B4: outputs are typed by their bytes; delivery failures never regenerate or double-deliver", async () => {
  let stored = 0;
  const jpeg = await harness({
    generate: async (input) => imageResult(input.modelId, JPEG),
    onStored: () => {
      stored += 1;
      return Promise.resolve();
    },
  });
  const result = await jpeg.tool.execute("j", { prompt: "x" });
  assert.equal(jpeg.cards[0]?.contentType, "image/jpeg");
  assert.match(jpeg.cards[0]?.filename ?? "", /\.jpg$/);
  assert.equal(
    (result.details as { images: { reference: string }[] }).images[0]
      ?.reference,
    "new:1"
  );
  assert.equal(stored, 1);

  const unknown = await harness({
    generate: async (input) =>
      imageResult(input.modelId, Buffer.from("not an image")),
  });
  const failed = await rejection(unknown.tool.execute("u", { prompt: "x" }));
  assert.equal(failed.code, "delivery_failed");
  assert.equal(unknown.cards.length, 0);
  // Retrying the same call id does not hit the provider again.
  await rejection(unknown.tool.execute("u", { prompt: "x" }));
  assert.equal(unknown.calls.length, 1);

  const archiveDown = await harness({
    onStored: async () => Promise.reject(new Error("db down")),
  });
  const archiveError = await rejection(
    archiveDown.tool.execute("a", { prompt: "x" })
  );
  assert.equal(archiveError.code, "delivery_failed");
  assert.equal(archiveDown.cards.length, 0);

  const copy: string[] = [];
  const workspace = await harness({
    workspaceDir: null,
    writeWorkspace: (relativePath) => {
      copy.push(relativePath);
      return Promise.reject(new Error("sandbox write failed"));
    },
  });
  const wsResult = await workspace.tool.execute("w", { prompt: "x" });
  assert.equal(
    workspace.cards.length,
    1,
    "the archived card survives a failed workspace copy"
  );
  assert.equal(copy.length, 1);
  assert.equal(
    (wsResult.details as { images: { path?: string }[] }).images[0]?.path,
    undefined
  );
  assert.doesNotMatch(
    (wsResult.content[0] as { text: string }).text,
    /工作区副本/
  );
});

test("image_gen tool rejects missing setup", async () => {
  const tool = await createImageGenTool({
    generate: () => Promise.reject(new Error("should not be called")),
    getSetup: async () => null,
    grant: { allowedModelIds: ["qwen-image-3.0"] },
    userId: "u",
  });
  const error = await rejection(tool.execute("call-2", { prompt: "x" }));
  assert.equal(error.code, "not_configured");
});

test("B2: a later run references an earlier image through the library, not the old workspace", async (t) => {
  const firstWorkspace = await mkdtemp(join(tmpdir(), "piwork-imagegen-run1-"));
  const secondWorkspace = await mkdtemp(
    join(tmpdir(), "piwork-imagegen-run2-")
  );
  t.after(() =>
    Promise.all([
      rm(firstWorkspace, { force: true, recursive: true }),
      rm(secondWorkspace, { force: true, recursive: true }),
    ])
  );
  // Run 1: a plain generation in one workspace; the library keeps the bytes.
  const library = new Map<string, Uint8Array>();
  const first = await harness({
    onStored: (file) => {
      library.set(file.url, PNG);
      return Promise.resolve();
    },
    workspaceDir: firstWorkspace,
  });
  const firstResult = await first.tool.execute("call-1", { prompt: "锚点" });
  const { images } = firstResult.details as { images: { url: string }[] };
  assert.ok(images[0]?.url);
  // Run 2: a fresh run with another (empty) workspace, like a new sandbox.
  // Only the persisted card of the chat history points at the anchor.
  const second = await harness({
    grant: {
      references: [
        {
          alias: `generated/${first.cards[0]?.filename ?? ""}`,
          key: "result:1",
          label: first.cards[0]?.filename ?? "",
          url: images[0].url,
        },
      ],
    },
    readReference: (url) => {
      const bytes = library.get(url);
      return Promise.resolve(bytes ? { bytes } : null);
    },
    workspaceDir: secondWorkspace,
  });
  await second.tool.execute("call-2", {
    operation: "edit",
    prompt: "保持主体不变，改成水彩",
    references: ["result:1"],
  });
  assert.equal(second.calls[0]?.modelId, "qwen-image-3.0");
  assert.equal(second.calls[0]?.references?.[0]?.data, PNG.toString("base64"));
  // The old alias resolves to the same library object.
  await second.tool.execute("call-3", {
    operation: "edit",
    prompt: "换成夜景",
    references: [`generated/${first.cards[0]?.filename ?? ""}`],
  });
  assert.equal(second.calls[1]?.references?.[0]?.data, PNG.toString("base64"));
  // The second workspace only received this run's own outputs; the anchor
  // came from the library, never from the first run's directory.
  assert.deepEqual(await readdir(secondWorkspace), ["generated"]);
});
