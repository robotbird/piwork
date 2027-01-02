import { getLocale, getTranslations } from "next-intl/server";
import { requireAdminRole } from "@/lib/admin/access";
import {
  CUSTOM_MODEL_PACKAGE,
  type CustomModelEntry,
  customCatalogSchema,
  customDisplayNameSchema,
  customModelApiSchema,
  normalizeCustomEndpoint,
  reconcileCustomCatalog,
  syncCustomEndpoint,
} from "@/lib/admin/custom-models";
import {
  applyModelContextWindows,
  asProviderDefinition,
  mergeCredentialUpdate,
  modelContextWindowsSchema,
  prepareModelPluginUpgrade,
} from "@/lib/admin/model-plugins";
import {
  deletePluginInstallation,
  getPluginInstallation,
  updatePluginInstallation,
} from "@/lib/db/model-plugin-queries";
import { ChatbotError } from "@/lib/errors";
import { getBuiltinPluginPackage } from "@/lib/model-plugins/builtin-catalog";
import {
  decryptPluginCredentials,
  encryptPluginCredentials,
  summarizeCredentials,
} from "@/lib/model-plugins/credentials";
import { validateCustomModels } from "@/lib/model-plugins/custom-provider";
import { ProviderPluginManager } from "@/lib/model-plugins/manager";
import {
  pickLocalizedText,
  resetPluginRegistry,
} from "@/lib/model-plugins/registry";

function unauthorized() {
  return new ChatbotError("unauthorized:chat").toResponse();
}

/** `error` is an i18n key; `params` feeds its ICU arguments on the client. */
async function errorResponse(
  error: unknown,
  status = 400,
  params?: Record<string, string>
) {
  const t = await getTranslations("adminApi");
  return Response.json(
    {
      error: error instanceof Error ? error.message : t("operationFailed"),
      ...(params ? { params } : {}),
    },
    { status }
  );
}

export async function PATCH(
  request: Request,
  { params }: { params: Promise<{ installationId: string }> }
) {
  const t = await getTranslations("adminApi");
  const locale = await getLocale();
  const session = await requireAdminRole();
  if (!session) {
    return unauthorized();
  }
  try {
    const { installationId } = await params;
    const record = await getPluginInstallation(installationId);
    if (!record) {
      return errorResponse(new Error(t("pluginInstallationNotFound")), 404);
    }
    const body = (await request.json()) as {
      api?: unknown;
      contextWindows?: unknown;
      credentials?: Record<string, unknown>;
      defaultModelId?: string | null;
      displayName?: unknown;
      enabled?: boolean;
      enabledModels?: string[];
      models?: unknown;
      upgrade?: boolean;
    };
    if (body.upgrade === true) {
      const pluginPackage = await getBuiltinPluginPackage(record.packageId);
      if (!pluginPackage || pluginPackage.providerKey !== record.providerKey) {
        return errorResponse(new Error(t("pluginPackageNotFound")), 404);
      }
      const manager = new ProviderPluginManager();
      const installation = await manager.install(
        pluginPackage.fileName,
        pluginPackage.zipBytes
      );
      const upgraded = prepareModelPluginUpgrade(
        {
          defaultModelId: record.defaultModelId,
          definition: asProviderDefinition(record.definition),
          enabledModels: record.enabledModels,
        },
        pluginPackage.definition
      );
      await updatePluginInstallation(installationId, {
        ...upgraded,
        buildHash: installation.artifact.buildHash,
        definition: upgraded.definition as Record<string, unknown>,
        sha256: installation.inspection.sha256,
        version: pluginPackage.version,
      });
      resetPluginRegistry();
      return Response.json({ updated: true });
    }
    const isCustom = record.packageId === CUSTOM_MODEL_PACKAGE;
    const update: Parameters<typeof updatePluginInstallation>[1] = {};
    if (typeof body.enabled === "boolean") {
      update.enabled = body.enabled;
      if (!body.enabled) {
        update.defaultModelId = null;
      }
    }
    // The matching packaged definition is the fresh catalog source (model entries
    // can ship under the same version); fall back to the saved snapshot only for
    // installations whose package is gone. Refresh the stored snapshot when the
    // catalog changed so every consumer sees the same model list.
    const pluginPackage = await getBuiltinPluginPackage(record.packageId);
    const packagedDefinition =
      pluginPackage && pluginPackage.version === record.version
        ? pluginPackage.definition
        : null;
    const savedDefinition = asProviderDefinition(record.definition);
    let definition: ReturnType<typeof asProviderDefinition> = {
      ...(packagedDefinition ?? savedDefinition),
      contextWindowOverrides: savedDefinition.contextWindowOverrides,
    };
    let definitionChanged = false;
    if (
      packagedDefinition &&
      JSON.stringify(packagedDefinition.models) !==
        JSON.stringify(record.definition.models)
    ) {
      update.definition = packagedDefinition as Record<string, unknown>;
    }
    if (body.api !== undefined) {
      const parsedApi = customModelApiSchema.safeParse(body.api);
      if (!isCustom || !parsedApi.success) {
        return errorResponse(new Error("modelPlugins.customInvalid"));
      }
      definition.api = parsedApi.data;
      definitionChanged = true;
    }
    if (body.displayName !== undefined) {
      const parsedName = customDisplayNameSchema.safeParse(body.displayName);
      if (!isCustom || !parsedName.success) {
        return errorResponse(new Error("modelPlugins.customInvalid"));
      }
      update.displayName = parsedName.data;
      definition = {
        ...definition,
        name: { ...definition.name, en: parsedName.data },
      };
      definitionChanged = true;
    }
    let incomingCatalog: CustomModelEntry[] | null = null;
    if (body.models !== undefined) {
      const parsedCatalog = customCatalogSchema.safeParse(body.models);
      if (!isCustom || !parsedCatalog.success) {
        return errorResponse(new Error("modelPlugins.customInvalid"));
      }
      incomingCatalog = parsedCatalog.data;
    }
    // Credentials are needed whenever they are rotated or when new catalog
    // entries must be probed against the saved connection.
    const credentialsSubmitted =
      Boolean(body.credentials) || body.api !== undefined;
    let nextCredentials: Record<string, unknown> | null = null;
    let currentCredentials: Record<string, unknown> | null = null;
    if (credentialsSubmitted || incomingCatalog) {
      if (!pluginPackage && !isCustom) {
        return errorResponse(new Error(t("pluginPackageNotFound")), 404);
      }
      try {
        currentCredentials = decryptPluginCredentials(
          record.encryptedCredentials
        );
      } catch {
        currentCredentials = null;
      }
      nextCredentials = mergeCredentialUpdate(
        currentCredentials,
        body.credentials ?? {},
        definition.credentialFields
      );
      if (!nextCredentials) {
        return errorResponse(new Error(t("credentialRecoveryRequired")));
      }
      for (const field of definition.credentialFields) {
        if (
          field.required &&
          (typeof nextCredentials[field.variable] !== "string" ||
            !String(nextCredentials[field.variable]).trim())
        ) {
          return errorResponse(
            new Error(
              t("credentialFieldRequired", {
                field:
                  field.label[locale === "zh" ? "zh-CN" : "en"] ??
                  pickLocalizedText(field.label),
              })
            )
          );
        }
      }
    }
    let endpoint: string | null = null;
    let addedModelIds: string[] = [];
    if (isCustom && nextCredentials) {
      const api = customModelApiSchema.parse(
        definition.api ?? "openai-completions"
      );
      endpoint = normalizeCustomEndpoint(
        String(nextCredentials.endpoint_url ?? definition.defaultBaseUrl ?? ""),
        api
      );
      let url: URL;
      try {
        url = new URL(endpoint);
      } catch {
        return errorResponse(new Error("modelPlugins.customInvalid"));
      }
      if (
        !["http:", "https:"].includes(url.protocol) ||
        url.username ||
        url.password ||
        url.search ||
        url.hash
      ) {
        return errorResponse(new Error("modelPlugins.customInvalid"));
      }
      if (incomingCatalog) {
        const { added, definition: reconciled } = reconcileCustomCatalog(
          definition,
          incomingCatalog,
          endpoint
        );
        definition = reconciled;
        addedModelIds = added;
        definitionChanged = true;
      }
    }
    if (body.contextWindows !== undefined) {
      const parsed = modelContextWindowsSchema.safeParse(body.contextWindows);
      if (
        !parsed.success ||
        Object.keys(parsed.data).some(
          (id) =>
            !definition.models.some(
              (model) => model.modelId === id && model.modelType === "llm"
            )
        )
      ) {
        return errorResponse(new Error("modelPlugins.invalidContextWindow"));
      }
      definition.contextWindowOverrides = {
        ...definition.contextWindowOverrides,
        ...parsed.data,
      };
      definitionChanged = true;
    }
    definition = applyModelContextWindows(definition);
    if (definitionChanged) {
      update.definition = definition as Record<string, unknown>;
    }
    if (nextCredentials) {
      if (isCustom && endpoint) {
        // Rotating credentials re-probes the whole catalog; catalog-only edits
        // only probe the additions. Any failure rejects the request.
        const probeIds = credentialsSubmitted
          ? definition.models.flatMap((model) =>
              model.modelType === "llm" ? [model.modelId] : []
            )
          : addedModelIds;
        const failed = await validateCustomModels(
          definition,
          nextCredentials,
          probeIds
        );
        if (failed.length > 0) {
          return errorResponse(
            new Error("modelPlugins.customModelsFailed"),
            400,
            { models: failed.join(", ") }
          );
        }
        if (
          credentialsSubmitted &&
          endpoint !== String(currentCredentials?.endpoint_url ?? "")
        ) {
          update.definition = syncCustomEndpoint(
            definition,
            endpoint
          ) as Record<string, unknown>;
        }
      } else if (pluginPackage) {
        const manager = new ProviderPluginManager();
        const installation = await manager.install(
          pluginPackage.fileName,
          pluginPackage.zipBytes
        );
        await manager.validateCredentials(installation, nextCredentials);
      }
      if (credentialsSubmitted) {
        update.encryptedCredentials = encryptPluginCredentials(nextCredentials);
        update.credentialSummary = summarizeCredentials(nextCredentials);
        update.credentialsConfigured = true;
        update.healthStatus = "healthy";
      }
    }
    const knownIds = new Set(definition.models.map((model) => model.modelId));
    if (body.enabledModels) {
      if (
        body.enabledModels.length > 0 &&
        !record.credentialsConfigured &&
        !body.credentials
      ) {
        return errorResponse(new Error(t("configureApiKeyFirst")));
      }
      if (body.enabledModels.some((id) => !knownIds.has(id))) {
        return errorResponse(new Error(t("unknownModelInCatalog")));
      }
      update.enabledModels = body.enabledModels;
      if (
        record.defaultModelId &&
        !body.enabledModels.includes(record.defaultModelId) &&
        body.defaultModelId === undefined
      ) {
        update.defaultModelId = null;
      }
    } else if (incomingCatalog && update.enabledModels === undefined) {
      // Removed models must not linger in the enabled list.
      const pruned = record.enabledModels.filter((id) => knownIds.has(id));
      if (pruned.length !== record.enabledModels.length) {
        update.enabledModels = pruned;
      }
    }
    if (body.defaultModelId !== undefined) {
      if (body.defaultModelId && !knownIds.has(body.defaultModelId)) {
        return errorResponse(new Error(t("defaultModelNotFound")));
      }
      const enabledModels = update.enabledModels ?? record.enabledModels;
      if (body.defaultModelId && !enabledModels.includes(body.defaultModelId)) {
        return errorResponse(new Error(t("defaultModelMustBeEnabled")));
      }
      update.defaultModelId = body.defaultModelId;
    } else if (
      incomingCatalog &&
      record.defaultModelId &&
      !knownIds.has(record.defaultModelId)
    ) {
      update.defaultModelId = null;
    }
    await updatePluginInstallation(installationId, update);
    resetPluginRegistry();
    return Response.json({ updated: true });
  } catch (error) {
    return errorResponse(error);
  }
}

export async function DELETE(
  _request: Request,
  { params }: { params: Promise<{ installationId: string }> }
) {
  const t = await getTranslations("adminApi");
  const session = await requireAdminRole();
  if (!session) {
    return unauthorized();
  }
  try {
    const { installationId } = await params;
    if (!(await getPluginInstallation(installationId))) {
      return errorResponse(new Error(t("pluginInstallationNotFound")), 404);
    }
    await deletePluginInstallation(installationId);
    resetPluginRegistry();
    return Response.json({ deleted: true });
  } catch (error) {
    return errorResponse(error, 500);
  }
}
