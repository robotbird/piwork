import {
  createModels,
  createProvider,
  type Model,
  type ProviderStreams,
  type TranscriptContext,
} from "@earendil-works/pi-ai";
import { anthropicMessagesApi } from "@earendil-works/pi-ai/api/anthropic-messages.lazy";
import { openAICompletionsApi } from "@earendil-works/pi-ai/api/openai-completions.lazy";
import { openAIResponsesApi } from "@earendil-works/pi-ai/api/openai-responses.lazy";
import type { ProviderDefinition } from "@piwork/model-provider-sdk";
import {
  type CustomModelApi,
  customModelApiSchema,
  effectiveCustomModelMaxTokens,
  normalizeCustomEndpoint,
} from "@/lib/admin/custom-models";

export function createCustomProvider(
  definition: ProviderDefinition,
  credentials: Record<string, unknown>,
  id: string
) {
  const protocol = customModelApiSchema.parse(
    definition.api ?? "openai-completions"
  );
  const baseUrl = normalizeCustomEndpoint(
    String(credentials.endpoint_url ?? definition.defaultBaseUrl),
    protocol
  );
  const apiKey = String(credentials.api_key ?? "");
  const chatModels = definition.models.filter(
    (entry) => entry.modelType === "llm"
  );
  // Tool support is a per-model capability: a catalog mixing tool-capable and
  // tool-less models must not inherit the strongest model's setting.
  const toolCallById = new Map(
    chatModels.map((entry) => [entry.modelId, entry.features.toolCall] as const)
  );
  const models: Model<CustomModelApi>[] = chatModels.map((entry) => ({
    api: protocol,
    baseUrl,
    contextWindow: entry.properties.contextSize,
    cost: { cacheRead: 0, cacheWrite: 0, input: 0, output: 0 },
    id: entry.modelId,
    input: entry.features.vision ? ["text", "image"] : ["text"],
    maxTokens: effectiveCustomModelMaxTokens(
      protocol,
      baseUrl,
      entry.modelId,
      entry.properties.defaultMaxTokens
    ),
    name: entry.label.en ?? entry.modelId,
    provider: id,
    reasoning: entry.features.reasoning,
  }));
  const implementations: Record<CustomModelApi, () => ProviderStreams> = {
    "anthropic-messages": anthropicMessagesApi,
    "openai-completions": openAICompletionsApi,
    "openai-responses": openAIResponsesApi,
  };
  const api = implementations[protocol]();
  const prepare = (
    model: { id: string },
    context: TranscriptContext
  ): TranscriptContext =>
    toolCallById.get(model.id) === false
      ? {
          ...context,
          messages: context.messages.map((message) =>
            message.role === "system"
              ? { ...message, toolsAdded: undefined, toolsRemoved: undefined }
              : message
          ),
        }
      : context;
  return createProvider({
    api: {
      stream: (model, context, options) =>
        api.stream(model, prepare(model, context), options),
      streamSimple: (model, context, options) =>
        api.streamSimple(model, prepare(model, context), options),
    },
    auth: {
      apiKey: {
        name: "API Key",
        resolve: async () => ({ auth: { apiKey }, source: "piwork-custom" }),
      },
    },
    baseUrl,
    id,
    models,
    name: definition.name.en,
  });
}

/**
 * Runs one real completion against the provider. Without `modelId` the first
 * catalog model is probed, which keeps legacy single-model callers unchanged.
 */
export async function validateCustomCredentials(
  definition: ProviderDefinition,
  credentials: Record<string, unknown>,
  modelId?: string
) {
  const provider = createCustomProvider(
    definition,
    credentials,
    "custom-connection-test"
  );
  const model =
    provider.getModels().find((entry) => entry.id === modelId) ??
    provider.getModels()[0];
  if (!model) {
    throw new Error("modelPlugins.customConnectionFailed");
  }
  const models = createModels();
  models.setProvider(provider);
  const result = await models.completeSimple(
    model,
    {
      messages: [
        { content: "Reply with OK.", role: "user", timestamp: Date.now() },
      ],
    },
    { signal: AbortSignal.timeout(20_000) }
  );
  if (result.stopReason === "error" || result.stopReason === "aborted") {
    throw new Error("modelPlugins.customConnectionFailed");
  }
}

/** Verifies every model concurrently and returns the IDs that failed. */
export async function validateCustomModels(
  definition: ProviderDefinition,
  credentials: Record<string, unknown>,
  modelIds: readonly string[]
): Promise<string[]> {
  const results = await Promise.allSettled(
    modelIds.map((modelId) =>
      validateCustomCredentials(definition, credentials, modelId)
    )
  );
  return modelIds.filter((_, index) => results[index].status === "rejected");
}
