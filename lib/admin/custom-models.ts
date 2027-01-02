import type {
  LocalizedText,
  ProviderChatModelDefinition,
  ProviderDefinition,
} from "@piwork/model-provider-sdk";
import { z } from "zod";

// Preserve the package identity of existing custom model installations.
export const CUSTOM_MODEL_PACKAGE = "piwork-custom-openai";

/** Upper bound on the model catalog of a single custom provider. */
export const CUSTOM_MODEL_LIMIT = 50;

export const customModelApiSchema = z.enum([
  "openai-completions",
  "anthropic-messages",
  "openai-responses",
]);
export type CustomModelApi = z.infer<typeof customModelApiSchema>;

const tokenLimitSchema = z.number().int().min(1).max(10_000_000);
const modelIdSchema = z.string().trim().min(1).max(256);
export const customDisplayNameSchema = z.string().trim().min(1).max(128);
const labelSchema = z.string().trim().max(128);

function requireUniqueModelIds(
  models: readonly CustomModelEntry[],
  ctx: z.RefinementCtx
) {
  if (new Set(models.map((model) => model.modelId)).size !== models.length) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      message: "Model IDs must be unique within a provider.",
      path: ["models"],
    });
  }
}

/**
 * One chat model exposed by a custom provider. `label` is the optional display
 * name shown in model pickers; it falls back to `modelId`.
 */
export const customModelEntrySchema = z
  .object({
    contextWindow: tokenLimitSchema.default(128_000),
    label: labelSchema.optional().default(""),
    maxTokens: tokenLimitSchema.default(8192),
    modelId: modelIdSchema,
    reasoning: z.boolean().default(false),
    toolCall: z.boolean().default(true),
    vision: z.boolean().default(false),
  })
  .refine((value) => value.maxTokens <= value.contextWindow, {
    path: ["maxTokens"],
  });
export type CustomModelEntry = z.infer<typeof customModelEntrySchema>;

const endpointSchema = z
  .string()
  .trim()
  .url()
  .max(2048)
  .refine((value) => {
    const url = new URL(value);
    return (
      ["http:", "https:"].includes(url.protocol) &&
      !url.username &&
      !url.password &&
      !url.search &&
      !url.hash
    );
  });

/**
 * A custom provider is one connection (API format + endpoint + API key)
 * exposing one or more chat models that share it.
 */
export const customProviderSchema = z
  .object({
    api: customModelApiSchema.default("openai-completions"),
    apiKey: z.string().trim().min(1).max(8192),
    endpoint: endpointSchema,
    models: z.array(customModelEntrySchema).min(1).max(CUSTOM_MODEL_LIMIT),
    name: customDisplayNameSchema.optional().default(""),
  })
  .superRefine((value, ctx) => requireUniqueModelIds(value.models, ctx));
export type CustomProviderInput = z.infer<typeof customProviderSchema>;

/** The full catalog an admin submits when editing an existing custom provider. */
export const customCatalogSchema = z
  .array(customModelEntrySchema)
  .min(1)
  .max(CUSTOM_MODEL_LIMIT)
  .superRefine(requireUniqueModelIds);

/** Accept the legacy single-model body (`modelId` at the top level) alongside the catalog form. */
export function parseCustomProviderInput(body: unknown) {
  const raw = (body ?? {}) as Record<string, unknown>;
  const legacy = !Array.isArray(raw.models) && typeof raw.modelId === "string";
  return customProviderSchema.safeParse(
    legacy
      ? {
          api: raw.api,
          apiKey: raw.apiKey,
          endpoint: raw.endpoint,
          models: [
            {
              contextWindow: raw.contextWindow,
              label: "",
              maxTokens: raw.maxTokens,
              modelId: raw.modelId,
              reasoning: raw.reasoning,
              toolCall: raw.toolCall,
              vision: raw.vision,
            },
          ],
          // Legacy installations were named after their only model.
          name: raw.name ?? raw.modelId,
        }
      : raw
  );
}

export function normalizeCustomEndpoint(
  endpoint: string,
  api: CustomModelApi = "openai-completions"
): string {
  const baseUrl = endpoint.replace(/\/+$/, "");
  if (api === "anthropic-messages") {
    // The Anthropic SDK appends /v1/messages itself, including for gateway prefixes.
    return baseUrl.replace(/\/v1\/messages$/, "").replace(/\/v1$/, "");
  }
  return api === "openai-responses"
    ? baseUrl.replace(/\/responses$/, "")
    : baseUrl.replace(/\/chat\/completions$/, "");
}

const bigModelEndpoints: Record<CustomModelApi, string> = {
  "anthropic-messages": "https://open.bigmodel.cn/api/anthropic",
  "openai-completions": "https://open.bigmodel.cn/api/paas/v4",
  "openai-responses": "https://open.bigmodel.cn/api/v1",
};

export function effectiveCustomModelMaxTokens(
  api: CustomModelApi,
  baseUrl: string,
  modelId: string,
  configuredMaxTokens: number
): number {
  // GLM-5.3 supports a 1M context window but only 128K output on BigModel.
  if (modelId === "glm-5.3" && baseUrl === bigModelEndpoints[api]) {
    return Math.min(configuredMaxTokens, 131_072);
  }
  return configuredMaxTokens;
}

/** Providers without an explicit name are listed under their endpoint host. */
export function customProviderDisplayName(
  name: string,
  endpoint: string
): string {
  return name || new URL(endpoint).hostname;
}

export function customCatalogEntry(
  entry: CustomModelEntry,
  api: CustomModelApi,
  endpoint: string
): ProviderChatModelDefinition {
  return {
    features: {
      reasoning: entry.reasoning,
      streamToolCall: entry.toolCall,
      toolCall: entry.toolCall,
      vision: entry.vision,
    },
    label: { en: entry.label || entry.modelId },
    modelId: entry.modelId,
    modelType: "llm",
    parameterRules: [],
    properties: {
      contextSize: entry.contextWindow,
      defaultMaxTokens: effectiveCustomModelMaxTokens(
        api,
        endpoint,
        entry.modelId,
        entry.maxTokens
      ),
      mode: "chat",
    },
  };
}

export function buildCustomProviderDefinition(
  input: CustomProviderInput & { displayName: string; endpoint: string },
  providerKey: string,
  texts: { apiDescription: LocalizedText; endpointLabel: LocalizedText }
): ProviderDefinition {
  const { api, displayName, endpoint, models } = input;
  return {
    api,
    credentialFields: [
      {
        label: { en: "API Key" },
        required: true,
        type: "secret-input",
        variable: "api_key",
      },
      {
        default: endpoint,
        label: texts.endpointLabel,
        required: true,
        type: "text-input",
        variable: "endpoint_url",
      },
    ],
    defaultBaseUrl: endpoint,
    description: texts.apiDescription,
    help: { title: { en: "API" }, url: { en: endpoint } },
    models: models.map((entry) => customCatalogEntry(entry, api, endpoint)),
    name: { en: displayName },
    networkHosts: [new URL(endpoint).hostname],
    provider: providerKey,
  };
}

/** Catalog entries as edited in the admin UI; image entries never occur on custom providers. */
export function customEntriesFromDefinition(
  definition: ProviderDefinition
): CustomModelEntry[] {
  return definition.models.flatMap((model) =>
    model.modelType === "llm"
      ? [
          {
            contextWindow: model.properties.contextSize,
            label:
              model.label.en === model.modelId ? "" : (model.label.en ?? ""),
            maxTokens: model.properties.defaultMaxTokens,
            modelId: model.modelId,
            reasoning: model.features.reasoning,
            toolCall: model.features.toolCall,
            vision: model.features.vision,
          },
        ]
      : []
  );
}

/**
 * Replace a custom provider's catalog with the submitted entries. Returns the
 * model IDs that are new (and therefore need a connection test) and drops
 * context overrides of removed models.
 */
export function reconcileCustomCatalog(
  definition: ProviderDefinition,
  incoming: CustomModelEntry[],
  endpoint: string
): { added: string[]; definition: ProviderDefinition } {
  const api = customModelApiSchema.parse(
    definition.api ?? "openai-completions"
  );
  const previousIds = new Set(definition.models.map((model) => model.modelId));
  const incomingIds = new Set(incoming.map((entry) => entry.modelId));
  return {
    added: incoming
      .filter((entry) => !previousIds.has(entry.modelId))
      .map((entry) => entry.modelId),
    definition: {
      ...definition,
      contextWindowOverrides: Object.fromEntries(
        Object.entries(definition.contextWindowOverrides ?? {}).filter(([id]) =>
          incomingIds.has(id)
        )
      ),
      models: incoming.map((entry) => customCatalogEntry(entry, api, endpoint)),
    },
  };
}

/** Keep the public endpoint metadata coherent when a rotated credential changes it. */
export function syncCustomEndpoint(
  definition: ProviderDefinition,
  endpoint: string
): ProviderDefinition {
  return {
    ...definition,
    credentialFields: definition.credentialFields.map((field) =>
      field.variable === "endpoint_url"
        ? { ...field, default: endpoint }
        : field
    ),
    defaultBaseUrl: endpoint,
    help: { ...definition.help, url: { en: endpoint } },
    networkHosts: [new URL(endpoint).hostname],
  };
}
