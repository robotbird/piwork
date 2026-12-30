import "../../support/runtime-env";
import assert from "node:assert/strict";
import test from "node:test";
import type { ActiveModelCatalog } from "../../../lib/ai/active-models.ts";
import {
  buildImageGenerationGrant,
  collectImageReferences,
  IMAGE_MODEL_CAPABILITIES,
  imageModelCapability,
  isExecutableImageModel,
  MAX_REFERENCE_IMAGES,
  preferredImageModelId,
  resolveImageRoute,
  validateImageRouteRequest,
} from "../../../lib/ai/image-routing.ts";
import {
  detectImageMime,
  extensionForImageMime,
} from "../../../lib/ai/image-signature.ts";
import { applyModelAccess } from "../../../lib/ai/role-access.ts";

const CATALOG = IMAGE_MODEL_CAPABILITIES.map((capability) => ({
  modelId: capability.modelId,
  name: capability.modelId,
  vision:
    capability.modelId !== "wan2.6-t2i" &&
    capability.modelId !== "z-image-turbo",
}));

type Route = ReturnType<typeof resolveImageRoute>;

function modelOf(route: Route): string {
  assert.equal(
    route.code,
    undefined,
    "message" in route ? route.message : "routing failed"
  );
  return route.modelId;
}

function codeOf(route: Route): string {
  assert.ok(route.code, `expected a rejection, got ${JSON.stringify(route)}`);
  return route.code;
}

test("the compatibility table lists only verified synchronous models", () => {
  assert.deepEqual(
    IMAGE_MODEL_CAPABILITIES.map((capability) => capability.modelId),
    [
      "qwen-image-3.0",
      "wan2.6-t2i",
      "z-image-turbo",
      "qwen-image-3.0-pro",
      "wan2.7-image-pro",
    ]
  );
  for (const capability of IMAGE_MODEL_CAPABILITIES) {
    assert.equal(capability.edit, capability.maxReferences > 0);
    assert.ok(capability.maxImages >= 1);
  }
  assert.equal(
    isExecutableImageModel("kling/kling-v3-image-generation"),
    false
  );
  assert.equal(isExecutableImageModel("qwen-image-2.0-pro"), false);
  assert.equal(isExecutableImageModel("wanx2.0-t2i-turbo"), false);
  assert.equal(imageModelCapability("z-image-turbo")?.maxImages, 1);
  assert.equal(imageModelCapability("wan2.6-t2i")?.size.default, "1280*1280");
});

test("preferredImageModelId prefers the platform default, then table order", () => {
  assert.equal(
    preferredImageModelId(["z-image-turbo", "qwen-image-3.0"]),
    "qwen-image-3.0"
  );
  assert.equal(
    preferredImageModelId(["wan2.7-image-pro", "z-image-turbo"]),
    "z-image-turbo"
  );
  assert.equal(preferredImageModelId([]), undefined);
});

test("request validation rejects malformed input before any model is chosen", () => {
  const invalid = (request: Record<string, unknown>) =>
    codeOf(resolveImageRoute(request as never, CATALOG));
  assert.equal(invalid({ prompt: "   " }), "invalid_input");
  assert.equal(invalid({ n: 0, prompt: "x" }), "invalid_input");
  assert.equal(invalid({ n: 2.5, prompt: "x" }), "invalid_input");
  assert.equal(invalid({ n: 5, prompt: "x" }), "invalid_input");
  assert.equal(invalid({ prompt: "x", size: "1024x1024" }), "invalid_input");
  assert.equal(invalid({ prompt: "x", references: [] }), "invalid_input");
  assert.equal(
    invalid({ prompt: "x", references: ["a", "", "b"] }),
    "invalid_input"
  );
  assert.equal(
    invalid({
      prompt: "x",
      references: Array.from(
        { length: MAX_REFERENCE_IMAGES + 1 },
        (_, i) => `r${i}`
      ),
    }),
    "invalid_input"
  );
  assert.equal(invalid({ operation: "edit", prompt: "x" }), "invalid_input");
  assert.equal(
    invalid({ operation: "generate", prompt: "x", references: ["r"] }),
    "invalid_input"
  );
  assert.equal(invalid({ prompt: "x", quality: "ultra" }), "invalid_input");
  assert.equal(invalid({ prompt: "x", renderText: "yes" }), "invalid_input");
  assert.equal(invalid({ model: 7, prompt: "x" }), "invalid_input");
  // Defaults: count 1, operation inferred from references, size per model.
  const normalized = validateImageRouteRequest({
    prompt: " hi ",
    references: ["r"],
  });
  assert.ok(!("code" in normalized));
  assert.equal(normalized.operation, "edit");
  assert.equal(normalized.n, 1);
  assert.equal(normalized.prompt, "hi");
});

test("A2/A5: hard requirements filter first; nothing falls back to a lesser model", () => {
  const textOnly = CATALOG.filter((item) => item.modelId === "z-image-turbo");
  assert.equal(
    codeOf(resolveImageRoute({ prompt: "x", references: ["r"] }, textOnly)),
    "no_compatible_model"
  );
  assert.equal(
    codeOf(
      resolveImageRoute(
        { model: "z-image-turbo", prompt: "x", references: ["r"] },
        textOnly
      )
    ),
    "no_compatible_model"
  );
  // Plugin vision flag is a hard requirement for editing.
  const noVision = CATALOG.map((item) => ({ ...item, vision: false }));
  assert.equal(
    codeOf(resolveImageRoute({ prompt: "x", references: ["r"] }, noVision)),
    "no_compatible_model"
  );
  // Counts and sizes are checked against the chosen model.
  assert.equal(
    codeOf(
      resolveImageRoute({ model: "z-image-turbo", n: 2, prompt: "x" }, CATALOG)
    ),
    "no_compatible_model"
  );
  assert.equal(
    codeOf(
      resolveImageRoute(
        { model: "wan2.6-t2i", prompt: "x", size: "1024*1024" },
        CATALOG
      )
    ),
    "no_compatible_model"
  );
  assert.equal(
    modelOf(
      resolveImageRoute(
        { model: "wan2.6-t2i", prompt: "x", size: "1280*1280" },
        CATALOG
      )
    ),
    "wan2.6-t2i"
  );
  // Unknown or unverified ids are rejected even when named explicitly.
  assert.equal(
    codeOf(
      resolveImageRoute({ model: "qwen-mt-image-2.0", prompt: "x" }, CATALOG)
    ),
    "model_not_allowed"
  );
  assert.equal(
    codeOf(
      resolveImageRoute({ model: "wanx2.0-t2i-turbo", prompt: "x" }, CATALOG)
    ),
    "model_not_allowed"
  );
  assert.equal(
    codeOf(resolveImageRoute({ model: "qwen-image-3.0", prompt: "x" }, [])),
    "model_not_allowed"
  );
});

test("A4: Auto picks standard, then fast; hints only narrow or re-rank", () => {
  assert.equal(
    modelOf(
      resolveImageRoute({ prompt: "国风水彩海报，高质量商业插画" }, CATALOG)
    ),
    "qwen-image-3.0"
  );
  assert.equal(
    modelOf(resolveImageRoute({ prompt: "快速画个头像草稿" }, CATALOG)),
    "qwen-image-3.0"
  );
  assert.equal(
    modelOf(resolveImageRoute({ prompt: "x", quality: "fast" }, CATALOG)),
    "z-image-turbo"
  );
  assert.equal(
    modelOf(resolveImageRoute({ prompt: "x", quality: "standard" }, CATALOG)),
    "qwen-image-3.0"
  );
  assert.equal(
    modelOf(resolveImageRoute({ prompt: "x", quality: "pro" }, CATALOG)),
    "qwen-image-3.0-pro"
  );
  assert.equal(
    modelOf(
      resolveImageRoute(
        { prompt: "x", quality: "pro", renderText: true },
        CATALOG
      )
    ),
    "wan2.7-image-pro"
  );
  assert.equal(
    modelOf(
      resolveImageRoute(
        { prompt: "x", quality: "pro", references: ["r"], renderText: true },
        CATALOG
      )
    ),
    "qwen-image-3.0-pro"
  );
  // renderText alone never upgrades the tier.
  assert.equal(
    modelOf(resolveImageRoute({ prompt: "x", renderText: true }, CATALOG)),
    "qwen-image-3.0"
  );
  // A tier with no candidate asks the user to change tier instead of falling back.
  const noFast = CATALOG.filter((item) => item.modelId !== "z-image-turbo");
  assert.equal(
    codeOf(resolveImageRoute({ prompt: "x", quality: "fast" }, noFast)),
    "quality_unavailable"
  );
  // Only pro left: never auto-upgrade.
  const proOnly = CATALOG.filter((item) => item.modelId.endsWith("-pro"));
  assert.equal(
    codeOf(resolveImageRoute({ prompt: "x" }, proOnly)),
    "pro_confirmation_required"
  );
  assert.equal(
    modelOf(resolveImageRoute({ prompt: "x", quality: "pro" }, proOnly)),
    "qwen-image-3.0-pro"
  );
  assert.equal(
    codeOf(resolveImageRoute({ prompt: "x" }, [])),
    "no_compatible_model"
  );
  // Sizes resolve to each model's verified default.
  const routed = resolveImageRoute(
    { model: "wan2.6-t2i", prompt: "x", quality: "standard" },
    CATALOG
  );
  assert.ok(routed.code === undefined && routed.size === "1280*1280");
});

test("A5: the picker pin wins over the tool model argument and hints", () => {
  const pinned = resolveImageRoute(
    {
      model: "wan2.6-t2i",
      pinnedModelId: "qwen-image-3.0",
      prompt: "x",
      quality: "pro",
      renderText: true,
    },
    CATALOG
  );
  assert.equal(codeOf(pinned), "model_conflict");
  assert.equal(
    modelOf(
      resolveImageRoute(
        { pinnedModelId: "qwen-image-3.0", prompt: "x", quality: "pro" },
        CATALOG
      )
    ),
    "qwen-image-3.0"
  );
  assert.equal(
    modelOf(
      resolveImageRoute(
        {
          model: "qwen-image-3.0",
          pinnedModelId: "qwen-image-3.0",
          prompt: "x",
        },
        CATALOG
      )
    ),
    "qwen-image-3.0"
  );
  // A pinned model that cannot serve the request is an error, not Auto.
  assert.equal(
    codeOf(
      resolveImageRoute(
        { pinnedModelId: "wan2.6-t2i", prompt: "x", references: ["r"] },
        CATALOG
      )
    ),
    "no_compatible_model"
  );
});

test("collectImageReferences keys the latest uploads and the latest delivered images", () => {
  const messages = [
    {
      parts: [
        {
          filename: "old.png",
          mediaType: "image/png",
          type: "file",
          url: "/api/files/old",
        },
      ],
      role: "user",
    },
    {
      parts: [
        {
          data: {
            contentType: "image/png",
            filename: "old-card.png",
            url: "/api/files/oc",
          },
          type: "data-delivered-file",
        },
      ],
      role: "assistant",
    },
    { parts: [{ text: "就这样，再来一张", type: "text" }], role: "user" },
    {
      parts: [
        {
          data: {
            contentType: "application/pdf",
            filename: "doc.pdf",
            url: "/api/files/doc",
          },
          type: "data-delivered-file",
        },
        {
          data: {
            contentType: "image/jpeg",
            filename: "a.jpg",
            url: "/api/files/a",
          },
          type: "data-delivered-file",
        },
        {
          data: {
            contentType: "image/png",
            filename: "b.png",
            url: "/api/files/b",
          },
          type: "data-delivered-file",
        },
      ],
      role: "assistant",
    },
    { parts: [], role: "user" },
  ];
  assert.deepEqual(collectImageReferences(messages), [
    // A confirmation turn without attachments still reaches the previous upload.
    { key: "upload:1", label: "old.png", url: "/api/files/old" },
    {
      alias: "generated/a.jpg",
      key: "result:1",
      label: "a.jpg",
      url: "/api/files/a",
    },
    {
      alias: "generated/b.png",
      key: "result:2",
      label: "b.png",
      url: "/api/files/b",
    },
  ]);
  // The current message's materialized attachment names become aliases.
  const current = [
    ...messages.slice(0, 4),
    {
      parts: [
        { text: "用这两张", type: "text" },
        {
          filename: "产品 1.png",
          mediaType: "image/png",
          type: "file",
          url: "/api/files/p1",
        },
        {
          filename: "p2.jpg",
          mediaType: "image/jpeg",
          type: "file",
          url: "/api/files/p2",
        },
        {
          filename: "v.mp4",
          mediaType: "video/mp4",
          type: "file",
          url: "/api/files/v.mp4",
        },
      ],
      role: "user",
    },
  ];
  const refs = collectImageReferences(current, [
    "产品-1.png",
    "p2.jpg",
    "v.mp4",
  ]);
  assert.deepEqual(
    refs.map((ref) => [ref.key, ref.alias]),
    [
      ["upload:1", "产品-1.png"],
      ["upload:2", "p2.jpg"],
      ["result:1", "generated/a.jpg"],
      ["result:2", "generated/b.png"],
    ]
  );
  // Body text, client-provided history and non-image parts never become references.
  assert.deepEqual(
    collectImageReferences([
      {
        parts: [{ text: "/api/files/x.png", type: "text" }],
        role: "assistant",
      },
    ]),
    []
  );
  assert.deepEqual(
    collectImageReferences([
      {
        parts: [
          {
            filename: "g.gif",
            mediaType: "image/gif",
            type: "file",
            url: "/api/files/g",
          },
        ],
        role: "user",
      },
    ]),
    []
  );
});

test("buildImageGenerationGrant needs an image entry, a tool-capable orchestrator and an authorized pin", () => {
  const catalog = [
    { id: "piwork/auto" },
    { id: "piwork/image-gen/qwen-image-3.0", imageModelId: "qwen-image-3.0" },
    { id: "piwork/image-gen/z-image-turbo", imageModelId: "z-image-turbo" },
  ];
  const messages = [
    {
      parts: [
        {
          filename: "u.png",
          mediaType: "image/png",
          type: "file",
          url: "/api/files/u",
        },
      ],
      role: "user",
    },
  ];
  const grant = buildImageGenerationGrant({
    attachmentNames: ["u.png"],
    catalog,
    messages,
    orchestratorSupportsTools: true,
  });
  assert.deepEqual(grant, {
    allowedModelIds: ["qwen-image-3.0", "z-image-turbo"],
    references: [
      { alias: "u.png", key: "upload:1", label: "u.png", url: "/api/files/u" },
    ],
  });
  assert.equal(
    buildImageGenerationGrant({
      catalog,
      messages,
      orchestratorSupportsTools: false,
    }),
    undefined
  );
  assert.equal(
    buildImageGenerationGrant({
      catalog: [{ id: "p/m" }],
      messages,
      orchestratorSupportsTools: true,
    }),
    undefined
  );
  assert.equal(
    buildImageGenerationGrant({
      catalog,
      messages,
      orchestratorSupportsTools: true,
      pinnedImageModelId: "wan2.6-t2i",
    }),
    undefined
  );
  assert.equal(
    buildImageGenerationGrant({
      catalog,
      messages,
      orchestratorSupportsTools: true,
      pinnedImageModelId: "z-image-turbo",
    })?.pinnedModelId,
    "z-image-turbo"
  );
});

test("A1: role access narrows image entries like chat models and recomputes the default", () => {
  const base: ActiveModelCatalog = {
    defaultImageModelId: "piwork/image-gen/qwen-image-3.0",
    defaultModelId: "installation:t/deepseek-flash",
    models: [
      {
        capabilities: { reasoning: false, tools: true, vision: false },
        description: "",
        id: "piwork/auto",
        name: "Auto",
        provider: "piwork",
      },
      {
        capabilities: { reasoning: false, tools: true, vision: false },
        description: "",
        id: "piwork/image-gen/qwen-image-3.0",
        imageModelId: "qwen-image-3.0",
        name: "千问图像 3.0",
        provider: "piwork",
      },
      {
        capabilities: { reasoning: false, tools: true, vision: false },
        description: "",
        id: "piwork/image-gen/wan2.7-image-pro",
        imageModelId: "wan2.7-image-pro",
        name: "万相 2.7 Pro",
        provider: "piwork",
      },
      {
        capabilities: { reasoning: true, tools: true, vision: false },
        description: "",
        id: "installation:t/deepseek-flash",
        name: "Flash",
        provider: "installation:t",
      },
      {
        capabilities: { reasoning: true, tools: false, vision: false },
        description: "",
        id: "installation:t/no-tools",
        name: "NoTools",
        provider: "installation:t",
      },
    ],
  };
  const ids = (catalog: ActiveModelCatalog) =>
    catalog.models.map((model) => model.id);
  // No policy: the platform set, default recomputed (qwen first).
  const open = applyModelAccess(base, { modelIds: ids(base) });
  assert.deepEqual(ids(open), ids(base));
  assert.equal(open.defaultImageModelId, "piwork/image-gen/qwen-image-3.0");
  // Restricted role: only the granted image entry remains; default follows.
  const restricted = applyModelAccess(base, {
    modelIds: [
      "piwork/image-gen/wan2.7-image-pro",
      "installation:t/deepseek-flash",
    ],
  });
  assert.deepEqual(ids(restricted), [
    "piwork/auto",
    "piwork/image-gen/wan2.7-image-pro",
    "installation:t/deepseek-flash",
  ]);
  assert.equal(
    restricted.defaultImageModelId,
    "piwork/image-gen/wan2.7-image-pro"
  );
  // Legacy policies that never listed image ids grant nothing.
  const legacy = applyModelAccess(base, {
    modelIds: ["installation:t/deepseek-flash"],
  });
  assert.deepEqual(ids(legacy), [
    "piwork/auto",
    "installation:t/deepseek-flash",
  ]);
  assert.equal(legacy.defaultImageModelId, undefined);
  // No tool-capable chat model: image entries stay hidden.
  const noTools = applyModelAccess(base, {
    modelIds: ["piwork/image-gen/qwen-image-3.0", "installation:t/no-tools"],
  });
  assert.deepEqual(ids(noTools), ["piwork/auto", "installation:t/no-tools"]);
});

test("image signatures are read from bytes and map to file extensions", () => {
  const png = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10, 0, 0]);
  const jpeg = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 0]);
  const webp = Buffer.concat([
    Buffer.from("RIFF"),
    Buffer.from([0, 0, 0, 0]),
    Buffer.from("WEBP"),
  ]);
  const gif = Buffer.from("GIF89a....");
  assert.equal(detectImageMime(png), "image/png");
  assert.equal(detectImageMime(jpeg), "image/jpeg");
  assert.equal(detectImageMime(webp), "image/webp");
  assert.equal(detectImageMime(gif), "image/gif");
  assert.equal(
    detectImageMime(Buffer.from("<svg xmlns='http://www.w3.org/2000/svg'/>")),
    null
  );
  assert.equal(detectImageMime(new Uint8Array(0)), null);
  assert.equal(extensionForImageMime("image/jpeg"), ".jpg");
  assert.equal(extensionForImageMime("image/png"), ".png");
});
