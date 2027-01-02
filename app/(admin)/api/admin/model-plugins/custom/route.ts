import { randomUUID } from "node:crypto";
import { getTranslations } from "next-intl/server";
import { requireAdminRole } from "@/lib/admin/access";
import {
  buildCustomProviderDefinition,
  CUSTOM_MODEL_PACKAGE,
  customProviderDisplayName,
  normalizeCustomEndpoint,
  parseCustomProviderInput,
} from "@/lib/admin/custom-models";
import { createPluginInstallation } from "@/lib/db/model-plugin-queries";
import { ChatbotError } from "@/lib/errors";
import {
  encryptPluginCredentials,
  summarizeCredentials,
} from "@/lib/model-plugins/credentials";
import { validateCustomModels } from "@/lib/model-plugins/custom-provider";
import { resetPluginRegistry } from "@/lib/model-plugins/registry";

export async function POST(request: Request) {
  const session = await requireAdminRole();
  if (!session) {
    return new ChatbotError("unauthorized:chat").toResponse();
  }
  try {
    const body = await request.json();
    const parsed = parseCustomProviderInput(body);
    if (!parsed.success) {
      return Response.json(
        { error: "modelPlugins.customInvalid" },
        { status: 400 }
      );
    }
    const input = parsed.data;
    const endpoint = normalizeCustomEndpoint(input.endpoint, input.api);
    const displayName = customProviderDisplayName(input.name, endpoint);
    const providerKey = `custom-${randomUUID()}`;
    const zh = await getTranslations({
      locale: "zh",
      namespace: "modelPlugins",
    });
    const en = await getTranslations({
      locale: "en",
      namespace: "modelPlugins",
    });
    const apiLabelKey = {
      "anthropic-messages": "customApiAnthropic",
      "openai-completions": "customApiChat",
      "openai-responses": "customApiResponses",
    } as const;
    const apiDescription = {
      en: en(apiLabelKey[input.api]),
      "zh-CN": zh(apiLabelKey[input.api]),
    };
    const endpointLabel = {
      en: en("customEndpoint"),
      "zh-CN": zh("customEndpoint"),
    };
    const definition = buildCustomProviderDefinition(
      { ...input, displayName, endpoint },
      providerKey,
      { apiDescription, endpointLabel }
    );
    const credentials = { api_key: input.apiKey, endpoint_url: endpoint };
    // Every model is probed concurrently; one failure rejects the whole request.
    const failed = await validateCustomModels(
      definition,
      credentials,
      input.models.map((model) => model.modelId)
    );
    if (failed.length > 0) {
      return Response.json(
        {
          error: "modelPlugins.customModelsFailed",
          params: { models: failed.join(", ") },
        },
        { status: 400 }
      );
    }
    if (body.testOnly === true) {
      return Response.json({ tested: true });
    }
    const record = await createPluginInstallation({
      buildHash: "custom",
      createdBy: session.userId,
      credentialSummary: summarizeCredentials(credentials),
      credentialsConfigured: true,
      defaultModelId: null,
      definition,
      description: apiDescription.en,
      displayName,
      enabledModels: input.models.map((model) => model.modelId),
      encryptedCredentials: encryptPluginCredentials(credentials),
      packageId: CUSTOM_MODEL_PACKAGE,
      providerKey,
      sha256: "custom",
      version: "1.0.0",
    });
    resetPluginRegistry();
    return Response.json({ id: record.id }, { status: 201 });
  } catch {
    return Response.json(
      { error: "modelPlugins.customConnectionFailed" },
      { status: 400 }
    );
  }
}
