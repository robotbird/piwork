// biome-ignore-all lint/performance/noJsxPropsBind: provider rows bind their own stable record actions

"use client";

import {
  BrainCircuitIcon,
  CheckIcon,
  ChevronDownIcon,
  KeyRoundIcon,
  MoreHorizontalIcon,
  PencilIcon,
  PlusIcon,
  SearchIcon,
  Settings2Icon,
  ShieldCheckIcon,
  Trash2Icon,
} from "lucide-react";
import Image from "next/image";
import { type ChangeEvent, useCallback, useMemo, useState } from "react";
import { toast } from "sonner";

import { usePreferences } from "@/components/preferences-provider";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@/components/ui/collapsible";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Spinner } from "@/components/ui/spinner";
import { Switch } from "@/components/ui/switch";
import {
  CUSTOM_MODEL_LIMIT,
  CUSTOM_MODEL_PACKAGE,
  type CustomModelApi,
} from "@/lib/admin/custom-models";
import {
  initialCredentialValues,
  type ModelPluginCatalogItem,
  type ModelPluginInstallationView,
  type ModelPluginsView,
} from "@/lib/admin/model-plugins";
import { cn } from "@/lib/utils";
import { CustomModelApiField } from "./custom-model-api-field";
import { CustomModelDialog } from "./custom-model-dialog";
import {
  type CustomModelEntryDraft,
  CustomModelEntryFields,
  catalogEntryFromDraft,
  customCatalogIssue,
  customEntryDraftFromCatalog,
  emptyCustomModelEntry,
  serializeCustomEntry,
} from "./custom-model-entry-fields";

type CredentialValues = Record<string, string>;

async function requestJson(url: string, init?: RequestInit) {
  try {
    const response = await fetch(url, {
      ...init,
      headers: { "Content-Type": "application/json", ...init?.headers },
    });
    const body = (await response.json().catch(() => null)) as {
      error?: string;
      params?: Record<string, string | number>;
    } | null;
    return response.ok
      ? { data: body }
      : {
          error: body?.error ?? "admin.somethingWentWrongTryAgainLater",
          params: body?.params,
        };
  } catch {
    return { error: "admin.networkErrorTryAgainLater" };
  }
}

function ProviderMark({ providerKey }: { providerKey: string }) {
  // 供应商 logo 取 public/images/model-providers/<providerKey>.svg（与
  // 深度求索的既有静态路径一致，源文件来自插件包 _assets 原始图标）；
  // 未提供 logo 文件的供应商回退通用占位图
  const [failedFor, setFailedFor] = useState<string | null>(null);
  if (providerKey.startsWith("custom-") || failedFor === providerKey) {
    return (
      <div className="flex size-11 shrink-0 items-center justify-center rounded-xl border border-border bg-muted text-foreground">
        <BrainCircuitIcon className="size-5" />
      </div>
    );
  }
  return (
    <Image
      alt={providerKey}
      className="size-11 shrink-0 rounded-xl"
      height={44}
      onError={() => setFailedFor(providerKey)}
      src={`${process.env.NEXT_PUBLIC_BASE_PATH ?? ""}/images/model-providers/${providerKey}.svg`}
      unoptimized
      width={44}
    />
  );
}

function CapabilityTags({
  models,
}: {
  models: ModelPluginCatalogItem["models"];
}) {
  const { t } = usePreferences();
  const hasImage = models.some((model) => model.modelType === "image");
  const hasVision = models.some((model) => model.features.vision);
  const hasTools = models.some(
    (model) => model.modelType === "llm" && model.features.toolCall
  );
  return (
    <div className="flex flex-wrap gap-1.5">
      <span className="rounded-md border border-border px-2 py-0.5 text-xs text-muted-foreground">
        {t("modelPlugins.llm")}
      </span>
      {hasImage ? (
        <span className="rounded-md border border-border px-2 py-0.5 text-xs text-muted-foreground">
          {t("modelPlugins.image")}
        </span>
      ) : null}
      {hasVision ? (
        <span className="rounded-md border border-border px-2 py-0.5 text-xs text-muted-foreground">
          {t("modelPlugins.vision")}
        </span>
      ) : null}
      {hasTools ? (
        <span className="rounded-md border border-border px-2 py-0.5 text-xs text-muted-foreground">
          {t("modelPlugins.tools")}
        </span>
      ) : null}
    </div>
  );
}

function formatContextWindow(value: number): string {
  if (value >= 1_000_000) {
    return `${value / 1_000_000}M`;
  }
  if (value >= 1000) {
    return `${Math.round(value / 1000)}K`;
  }
  return String(value);
}

function Tag({ label }: { label: string }) {
  return (
    <span className="rounded-md border border-border px-1.5 py-0.5 text-[11px] text-muted-foreground">
      {label}
    </span>
  );
}

function ModelTags({
  model,
}: {
  model: ModelPluginCatalogItem["models"][number];
}) {
  const { t } = usePreferences();
  if (model.modelType === "image") {
    return (
      <div className="flex flex-wrap items-center gap-1.5">
        <Tag label={t("modelPlugins.image")} />
        {model.features.vision ? (
          <Tag label={t("modelPlugins.imageInput")} />
        ) : null}
        {model.features.textOutput ? (
          <Tag label={t("modelPlugins.textOutput")} />
        ) : null}
        {model.pricing ? (
          <Tag
            label={`${model.pricing.output} ${t("modelPlugins.perImage")}`}
          />
        ) : null}
      </div>
    );
  }
  return (
    <div className="flex flex-wrap items-center gap-1.5">
      <Tag label={t("modelPlugins.llm")} />
      <Tag label={t("modelPlugins.chat")} />
      <Tag label={formatContextWindow(model.properties.contextSize)} />
      {model.features.vision ? <Tag label={t("modelPlugins.vision")} /> : null}
      {model.features.toolCall ? <Tag label={t("modelPlugins.tools")} /> : null}
      {model.features.reasoning ? (
        <Tag label={t("modelPlugins.reasoning")} />
      ) : null}
    </div>
  );
}

function CredentialFields({
  fields,
  onChange,
  values,
}: {
  fields: ModelPluginCatalogItem["credentialFields"];
  onChange: (variable: string, value: string) => void;
  values: CredentialValues;
}) {
  const { t, language } = usePreferences();
  return (
    <div className="grid gap-4">
      {fields.map((field) => {
        const label =
          field.label[language === "zh" ? "zh-CN" : "en"] ??
          field.label.en ??
          field.variable;
        const placeholder =
          field.placeholder?.[language === "zh" ? "zh-CN" : "en"] ??
          field.placeholder?.en ??
          "";
        return (
          <div className="grid gap-2" key={field.variable}>
            <Label htmlFor={`credential-${field.variable}`}>
              {label}
              {field.required ? (
                <span className="ml-1 text-destructive">*</span>
              ) : null}
            </Label>
            <Input
              autoComplete="off"
              id={`credential-${field.variable}`}
              onChange={(event) =>
                onChange(field.variable, event.currentTarget.value)
              }
              placeholder={placeholder}
              type={field.type === "secret-input" ? "password" : "text"}
              value={values[field.variable] ?? ""}
            />
            {field.help ? (
              <p className="text-xs leading-5 text-muted-foreground">
                {field.help.text[language === "zh" ? "zh-CN" : "en"] ??
                  field.help.text.en}
              </p>
            ) : null}
          </div>
        );
      })}
      <div className="flex items-start gap-2 rounded-lg bg-muted/70 px-3 py-2.5 text-xs leading-5 text-muted-foreground">
        <ShieldCheckIcon className="mt-0.5 size-4 shrink-0" />
        {t("modelPlugins.credentialsEncrypted")}
      </div>
    </div>
  );
}

function InstallDialog({
  item,
  onInstalled,
  onOpenChange,
}: {
  item: ModelPluginCatalogItem | null;
  onInstalled: () => Promise<void>;
  onOpenChange: (open: boolean) => void;
}) {
  const { t } = usePreferences();
  const [installing, setInstalling] = useState(false);
  const install = useCallback(async () => {
    if (!item || installing) {
      return;
    }
    setInstalling(true);
    const result = await requestJson("/api/admin/model-plugins", {
      body: JSON.stringify({ packageId: item.packageId }),
      method: "POST",
    });
    setInstalling(false);
    if (result.error) {
      toast.error(t(result.error, result.params));
      return;
    }
    toast.success(t("modelPlugins.providerInstalled", { name: item.name }));
    onOpenChange(false);
    await onInstalled();
  }, [installing, item, onInstalled, onOpenChange, t]);

  return (
    <Dialog onOpenChange={onOpenChange} open={item !== null}>
      <DialogContent className="max-w-[560px]">
        <DialogHeader>
          <DialogTitle>{t("modelPlugins.installProviderTitle")}</DialogTitle>
          <DialogDescription>
            {item
              ? `${item.name} ${item.version} · ${t("modelPlugins.modelCount", {
                  count: item.models.length,
                })}`
              : ""}
          </DialogDescription>
        </DialogHeader>
        {item ? (
          <div className="grid gap-5 py-2">
            <div className="flex items-start gap-3 rounded-xl border border-border bg-muted/25 p-4">
              <ProviderMark providerKey={item.providerKey} />
              <div className="min-w-0">
                <p className="font-medium text-foreground">{item.name}</p>
                <p className="mt-1 text-sm leading-5 text-muted-foreground">
                  {item.description}
                </p>
                <div className="mt-3">
                  <CapabilityTags models={item.models} />
                </div>
              </div>
            </div>
            <div className="rounded-xl border border-border bg-muted/25 px-4 py-3 text-sm leading-6 text-muted-foreground">
              {t("modelPlugins.installDescription")}
            </div>
            <p className="text-xs text-muted-foreground">
              {t("modelPlugins.networkAccess")}
              {item.networkHosts.join(", ")}
            </p>
          </div>
        ) : null}
        <DialogFooter>
          <Button
            disabled={installing}
            onClick={() => onOpenChange(false)}
            variant="outline"
          >
            {t("common.cancel")}
          </Button>
          <Button disabled={installing} onClick={install}>
            {installing ? <Spinner /> : null}
            {installing
              ? t("modelPlugins.installing")
              : t("modelPlugins.installProvider")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function ConfigureDialog({
  installation,
  onOpenChange,
  onSaved,
}: {
  installation: ModelPluginInstallationView | null;
  onOpenChange: (open: boolean) => void;
  onSaved: () => Promise<void>;
}) {
  const { t, language } = usePreferences();
  const [api, setApi] = useState<CustomModelApi>(
    installation?.api ?? "openai-completions"
  );
  const initialEndpoint =
    installation?.packageId === CUSTOM_MODEL_PACKAGE
      ? installation.credentialSummary.endpoint_url ||
        installation.defaultBaseUrl ||
        ""
      : "";
  const [credentials, setCredentials] = useState<CredentialValues>(() => ({
    ...initialCredentialValues(installation),
    ...(installation?.packageId === CUSTOM_MODEL_PACKAGE
      ? { endpoint_url: initialEndpoint }
      : {}),
  }));
  const [contextWindows, setContextWindows] = useState<Record<string, string>>(
    {}
  );
  const [editingContextId, setEditingContextId] = useState<string | null>(null);
  const focusContextInput = useCallback((input: HTMLInputElement | null) => {
    input?.focus();
    input?.select();
  }, []);
  const contextInvalid = Object.values(contextWindows).some(
    (value) =>
      !/^\d+$/.test(value) || Number(value) < 1 || Number(value) > 10_000_000
  );
  const [enabledModels, setEnabledModels] = useState<string[]>(
    installation?.enabledModels ?? []
  );
  const [defaultModelId, setDefaultModelId] = useState<string | null>(
    installation?.defaultModelId ?? null
  );
  const [saving, setSaving] = useState(false);
  const hasCredentialInput =
    installation?.credentialFields
      .filter((field) => field.required)
      .every((field) => Boolean(credentials[field.variable]?.trim())) ?? false;
  const isCustom = installation?.packageId === CUSTOM_MODEL_PACKAGE;
  const [displayName, setDisplayName] = useState(installation?.name ?? "");
  // Custom providers own their catalog: it is edited here as a draft and
  // submitted in full, while packaged catalogs are read-only.
  const [draftModels, setDraftModels] = useState<CustomModelEntryDraft[]>(() =>
    (installation?.models ?? [])
      .filter((model) => model.modelType === "llm")
      .map(customEntryDraftFromCatalog)
  );
  const [adding, setAdding] = useState(false);
  const [addDraft, setAddDraft] = useState<CustomModelEntryDraft>(
    emptyCustomModelEntry
  );
  const [removeTarget, setRemoveTarget] = useState<string | null>(null);
  const catalogModels = isCustom
    ? draftModels.map(catalogEntryFromDraft)
    : (installation?.models ?? []);
  const draftIssue = isCustom ? customCatalogIssue(draftModels) : null;
  const addDraftId = addDraft.modelId.trim();
  const addIssue =
    customCatalogIssue([addDraft]) ??
    (draftModels.some((draft) => draft.modelId.trim() === addDraftId)
      ? {
          key: "modelPlugins.customModelIdTaken",
          params: { model: addDraftId },
        }
      : null);
  const canRemove = draftModels.length > 1;

  const toggleModel = useCallback((modelId: string, enabled: boolean) => {
    setEnabledModels((current) =>
      enabled
        ? [...new Set([...current, modelId])]
        : current.filter((id) => id !== modelId)
    );
    if (!enabled) {
      setDefaultModelId((current) => (current === modelId ? null : current));
    }
  }, []);
  const removeModel = useCallback(
    (modelId: string) => {
      setDraftModels((current) =>
        current.filter((draft) => draft.modelId.trim() !== modelId)
      );
      toggleModel(modelId, false);
      setContextWindows((current) =>
        Object.fromEntries(
          Object.entries(current).filter(([id]) => id !== modelId)
        )
      );
      setEditingContextId((current) => (current === modelId ? null : current));
      setRemoveTarget(null);
    },
    [toggleModel]
  );
  const addModel = useCallback(() => {
    if (addIssue) {
      return;
    }
    const modelId = addDraftId;
    setDraftModels((current) => [
      ...current,
      { ...addDraft, label: addDraft.label.trim(), modelId },
    ]);
    toggleModel(modelId, true);
    setAddDraft(emptyCustomModelEntry());
    setAdding(false);
  }, [addDraft, addDraftId, addIssue, toggleModel]);
  const cancelAdd = useCallback(() => {
    setAddDraft(emptyCustomModelEntry());
    setAdding(false);
  }, []);
  const changeCredential = useCallback((variable: string, value: string) => {
    setCredentials((current) => ({ ...current, [variable]: value }));
  }, []);
  const save = useCallback(async () => {
    if (!installation || saving || draftIssue) {
      return;
    }
    setSaving(true);
    const credentialChanges = Object.fromEntries(
      Object.entries(credentials).filter(
        ([key, value]) =>
          value.trim() && !(key === "endpoint_url" && value === initialEndpoint)
      )
    );
    const hasCredentials = Object.keys(credentialChanges).length > 0;
    const nextDisplayName = displayName.trim();
    const result = await requestJson(
      `/api/admin/model-plugins/${installation.id}`,
      {
        body: JSON.stringify({
          ...(installation.packageId === CUSTOM_MODEL_PACKAGE &&
          api !== (installation.api ?? "openai-completions")
            ? { api }
            : {}),
          ...(isCustom &&
          nextDisplayName &&
          nextDisplayName !== installation.name
            ? { displayName: nextDisplayName }
            : {}),
          ...(hasCredentials ? { credentials: credentialChanges } : {}),
          ...(Object.keys(contextWindows).length
            ? {
                contextWindows: Object.fromEntries(
                  Object.entries(contextWindows).map(([id, value]) => [
                    id,
                    Number(value),
                  ])
                ),
              }
            : {}),
          defaultModelId,
          enabledModels,
          ...(isCustom
            ? { models: draftModels.map(serializeCustomEntry) }
            : {}),
        }),
        method: "PATCH",
      }
    );
    setSaving(false);
    if (result.error) {
      return toast.error(t(result.error, result.params));
    }
    toast.success(t("modelPlugins.providerUpdated"));
    onOpenChange(false);
    await onSaved();
  }, [
    api,
    credentials,
    contextWindows,
    displayName,
    draftIssue,
    draftModels,
    initialEndpoint,
    defaultModelId,
    enabledModels,
    installation,
    isCustom,
    onOpenChange,
    onSaved,
    saving,
    t,
  ]);

  return (
    <>
      <Dialog onOpenChange={onOpenChange} open={installation !== null}>
        <DialogContent className="flex h-[min(88dvh,800px)] max-h-[calc(100dvh-2rem)] w-[calc(100%-2rem)] max-w-[960px] flex-col gap-0 overflow-hidden p-0 sm:max-w-[960px]">
          <DialogHeader className="shrink-0 border-b border-border px-6 py-5 pr-14">
            <DialogTitle>{installation?.name ?? ""}</DialogTitle>
            <DialogDescription>
              {installation?.credentialsConfigured
                ? installation.credentialReadable === false
                  ? t("modelPlugins.credentialsUnreadableHint")
                  : isCustom
                    ? t("modelPlugins.customConfiguredDescription")
                    : t("modelPlugins.configuredDescription")
                : t("modelPlugins.unconfiguredDescription")}
            </DialogDescription>
          </DialogHeader>
          {installation ? (
            <div className="grid min-h-0 flex-1 gap-6 overflow-y-auto p-6 md:grid-cols-[minmax(0,0.9fr)_minmax(0,1.1fr)] md:overflow-hidden">
              <section className="min-w-0 md:overflow-y-auto md:pr-2">
                {isCustom ? (
                  <div className="mb-4 grid gap-2">
                    <Label htmlFor="provider-display-name">
                      {t("modelPlugins.customName")}
                    </Label>
                    <Input
                      autoComplete="off"
                      disabled={saving}
                      id="provider-display-name"
                      onChange={(event) => setDisplayName(event.target.value)}
                      placeholder={t("modelPlugins.customNamePlaceholder")}
                      value={displayName}
                    />
                  </div>
                ) : null}
                <h3 className="mb-1 text-sm font-medium">
                  {installation.credentialsConfigured
                    ? t("modelPlugins.rotateApiKey")
                    : t("modelPlugins.addApiKey")}
                </h3>
                <p className="mb-3 text-xs text-muted-foreground">
                  {installation.credentialsConfigured
                    ? t("modelPlugins.keepCurrentApiKey")
                    : t("modelPlugins.apiEndpointProvided")}
                </p>
                {installation.defaultBaseUrl &&
                installation.packageId !== CUSTOM_MODEL_PACKAGE ? (
                  <div className="mb-4 grid gap-2">
                    <Label htmlFor="plugin-default-endpoint">
                      {t("modelPlugins.defaultApiEndpoint")}
                    </Label>
                    <Input
                      id="plugin-default-endpoint"
                      readOnly
                      tabIndex={-1}
                      value={installation.defaultBaseUrl}
                    />
                    <p className="text-xs leading-5 text-muted-foreground">
                      {t("modelPlugins.defaultApiEndpointHint")}
                    </p>
                  </div>
                ) : null}
                {installation.packageId === CUSTOM_MODEL_PACKAGE ? (
                  <div className="mb-4">
                    <CustomModelApiField
                      disabled={saving}
                      onChange={setApi}
                      value={api}
                    />
                  </div>
                ) : null}
                <CredentialFields
                  fields={installation.credentialFields}
                  onChange={changeCredential}
                  values={credentials}
                />
              </section>
              {/* On small screens the catalog is capped so the credential form stays
                  reachable; the inline add form releases the cap and lets the dialog body scroll. */}
              <section
                className={cn(
                  "flex min-h-0 min-w-0 flex-col md:max-h-none",
                  !adding && "max-h-[44dvh]"
                )}
              >
                <h3 className="mb-3 shrink-0 text-sm font-medium">
                  {t("modelPlugins.modelCatalog")}
                </h3>
                {contextInvalid ? (
                  <p className="mb-3 text-xs text-destructive" role="alert">
                    {t("modelPlugins.invalidContextWindow")}
                  </p>
                ) : null}
                <section
                  aria-label={t("modelPlugins.modelCatalog")}
                  className="min-h-0 flex-1 overflow-y-auto overscroll-contain rounded-xl border border-border"
                  // biome-ignore lint/a11y/noNoninteractiveTabindex: allow keyboard scrolling even when model switches are disabled
                  tabIndex={0}
                >
                  {catalogModels.map((model) => {
                    const enabled = enabledModels.includes(model.modelId);
                    return (
                      <div
                        className="group/model-row flex items-center gap-3 border-b border-border/70 px-4 py-3 last:border-b-0"
                        key={model.modelId}
                      >
                        <Switch
                          aria-label={model.modelId}
                          checked={enabled}
                          disabled={!installation.credentialsConfigured}
                          onCheckedChange={(checked) =>
                            toggleModel(model.modelId, checked)
                          }
                        />
                        <div className="min-w-0 flex-1">
                          <p className="truncate text-sm font-medium">
                            {model.label[language === "zh" ? "zh-CN" : "en"] ??
                              model.label.en}
                          </p>
                          <p className="truncate text-xs text-muted-foreground">
                            {model.modelId}
                            {model.modelType === "llm"
                              ? ` · ${(Number(contextWindows[model.modelId] ?? model.properties.contextSize)).toLocaleString(language)} ${t("modelPlugins.context")}`
                              : model.pricing
                                ? ` · ${model.pricing.output} ${t("modelPlugins.perImage")}`
                                : ""}
                          </p>
                          {model.modelType === "llm" &&
                          editingContextId === model.modelId ? (
                            <div className="mt-3 grid gap-1.5">
                              <Label
                                className="text-xs"
                                htmlFor={`context-${model.modelId}`}
                              >
                                {t("modelPlugins.customContext")}
                              </Label>
                              <Input
                                disabled={saving}
                                id={`context-${model.modelId}`}
                                max={10_000_000}
                                min={1}
                                onBlur={() => {
                                  if (!contextInvalid) {
                                    setEditingContextId(null);
                                  }
                                }}
                                onChange={(event) => {
                                  const { value } = event.currentTarget;
                                  setContextWindows((current) => ({
                                    ...current,
                                    [model.modelId]: value,
                                  }));
                                }}
                                onKeyDown={(event) => {
                                  if (event.key === "Enter") {
                                    event.preventDefault();
                                    event.currentTarget.blur();
                                  }
                                }}
                                ref={focusContextInput}
                                type="number"
                                value={
                                  contextWindows[model.modelId] ??
                                  String(model.properties.contextSize)
                                }
                              />
                            </div>
                          ) : null}
                        </div>
                        {model.modelType === "llm" ? (
                          <Button
                            aria-label={t("modelPlugins.editContextWindow", {
                              model: model.modelId,
                            })}
                            className="shrink-0 opacity-0 transition-opacity group-hover/model-row:opacity-100 group-focus-within/model-row:opacity-100 focus-visible:opacity-100 [@media(hover:none)]:opacity-100"
                            disabled={saving}
                            onClick={() => setEditingContextId(model.modelId)}
                            size="icon"
                            title={t("modelPlugins.editContextWindow", {
                              model: model.modelId,
                            })}
                            variant="ghost"
                          >
                            <PencilIcon className="size-3.5" />
                          </Button>
                        ) : null}
                        {isCustom ? (
                          <Button
                            aria-label={t("modelPlugins.customRemoveModel")}
                            className="shrink-0 text-muted-foreground opacity-0 transition-opacity group-hover/model-row:opacity-100 group-focus-within/model-row:opacity-100 hover:text-destructive focus-visible:opacity-100 [@media(hover:none)]:opacity-100"
                            disabled={saving || !canRemove}
                            onClick={() => setRemoveTarget(model.modelId)}
                            size="icon"
                            title={t("modelPlugins.customRemoveModel")}
                            variant="ghost"
                          >
                            <Trash2Icon className="size-3.5" />
                          </Button>
                        ) : null}
                        <Button
                          disabled={
                            !installation.credentialsConfigured || !enabled
                          }
                          onClick={() => setDefaultModelId(model.modelId)}
                          size="sm"
                          variant={
                            defaultModelId === model.modelId
                              ? "secondary"
                              : "ghost"
                          }
                        >
                          {defaultModelId === model.modelId ? (
                            <CheckIcon className="size-3.5" />
                          ) : null}
                          {t("admin.defaultBadge")}
                        </Button>
                      </div>
                    );
                  })}
                </section>
                {isCustom ? (
                  <div className="mt-3 grid shrink-0 gap-2">
                    {adding ? (
                      <div className="grid gap-3">
                        <CustomModelEntryFields
                          disabled={saving}
                          onChange={setAddDraft}
                          title={t("modelPlugins.customAddModel")}
                          value={addDraft}
                        />
                        <div className="flex flex-wrap items-center justify-end gap-2">
                          {addIssue ? (
                            <p
                              className="mr-auto text-xs text-destructive"
                              role="alert"
                            >
                              {t(addIssue.key, addIssue.params)}
                            </p>
                          ) : null}
                          <Button
                            disabled={saving}
                            onClick={cancelAdd}
                            size="sm"
                            variant="outline"
                          >
                            {t("common.cancel")}
                          </Button>
                          <Button
                            disabled={saving || addIssue !== null}
                            onClick={addModel}
                            size="sm"
                          >
                            {t("modelPlugins.customAddModelAction")}
                          </Button>
                        </div>
                      </div>
                    ) : (
                      <>
                        <Button
                          className="w-full border-dashed"
                          disabled={
                            saving || draftModels.length >= CUSTOM_MODEL_LIMIT
                          }
                          onClick={() => setAdding(true)}
                          size="sm"
                          variant="outline"
                        >
                          <PlusIcon />
                          {t("modelPlugins.customAddModel")}
                        </Button>
                        {draftIssue ? (
                          <p className="text-xs text-destructive" role="alert">
                            {t(draftIssue.key, draftIssue.params)}
                          </p>
                        ) : null}
                      </>
                    )}
                  </div>
                ) : null}
              </section>
            </div>
          ) : null}
          <DialogFooter className="shrink-0 border-t border-border bg-card px-6 py-4">
            <Button
              disabled={saving}
              onClick={() => onOpenChange(false)}
              variant="outline"
            >
              {t("common.cancel")}
            </Button>
            <Button
              disabled={
                saving ||
                adding ||
                contextInvalid ||
                draftIssue !== null ||
                (!installation?.credentialsConfigured && !hasCredentialInput)
              }
              onClick={save}
            >
              {saving ? <Spinner /> : null}
              {installation?.credentialsConfigured
                ? t("modelPlugins.saveConfiguration")
                : t("modelPlugins.validateAndSaveApiKey")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
      <AlertDialog
        onOpenChange={(open) => {
          if (!open) {
            setRemoveTarget(null);
          }
        }}
        open={removeTarget !== null}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>
              {t("modelPlugins.customRemoveModelTitle")}
            </AlertDialogTitle>
            <AlertDialogDescription>
              {t("modelPlugins.customRemoveModelDescription", {
                model: removeTarget ?? "",
              })}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>{t("common.cancel")}</AlertDialogCancel>
            <AlertDialogAction
              onClick={() => {
                if (removeTarget) {
                  removeModel(removeTarget);
                }
              }}
              variant="destructive"
            >
              {t("common.delete")}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
}

export function ModelsPage({ initialData }: { initialData: ModelPluginsView }) {
  const { t, language } = usePreferences();
  const [data, setData] = useState(initialData);
  const [query, setQuery] = useState("");
  const [customOpen, setCustomOpen] = useState(false);
  const [installTarget, setInstallTarget] =
    useState<ModelPluginCatalogItem | null>(null);
  const [configureTarget, setConfigureTarget] =
    useState<ModelPluginInstallationView | null>(null);
  const [deleteTarget, setDeleteTarget] =
    useState<ModelPluginInstallationView | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);

  const refresh = useCallback(async () => {
    const response = await fetch("/api/admin/model-plugins", {
      cache: "no-store",
    });
    if (!response.ok) {
      toast.error(t("modelPlugins.failedToLoadProviders"));
      return;
    }
    setData((await response.json()) as ModelPluginsView);
  }, [t]);
  const filtered = useMemo(() => {
    const normalized = query.trim().toLocaleLowerCase();
    return data.available.filter(
      (item) =>
        !normalized ||
        `${item.name} ${item.description}`
          .toLocaleLowerCase()
          .includes(normalized)
    );
  }, [data.available, query]);
  const upgrade = useCallback(
    async (item: ModelPluginInstallationView) => {
      setBusyId(item.id);
      const result = await requestJson(`/api/admin/model-plugins/${item.id}`, {
        body: JSON.stringify({ upgrade: true }),
        method: "PATCH",
      });
      setBusyId(null);
      if (result.error) {
        toast.error(t(result.error, result.params));
        return;
      }
      toast.success(t("modelPlugins.providerUpgraded", { name: item.name }));
      await refresh();
    },
    [refresh, t]
  );
  const toggle = useCallback(
    async (item: ModelPluginInstallationView) => {
      setBusyId(item.id);
      const result = await requestJson(`/api/admin/model-plugins/${item.id}`, {
        body: JSON.stringify({ enabled: !item.enabled }),
        method: "PATCH",
      });
      setBusyId(null);
      if (result.error) {
        return toast.error(t(result.error, result.params));
      }
      await refresh();
    },
    [refresh, t]
  );
  const toggleInstalledModel = useCallback(
    async (
      item: ModelPluginInstallationView,
      modelId: string,
      enabled: boolean
    ) => {
      const nextEnabledModels = enabled
        ? [...new Set([...item.enabledModels, modelId])]
        : item.enabledModels.filter((id) => id !== modelId);
      const nextDefaultModelId =
        item.defaultModelId === modelId && !enabled
          ? null
          : (item.defaultModelId ?? (enabled ? modelId : null));
      const operationId = `${item.id}:${modelId}`;
      setBusyId(operationId);
      const result = await requestJson(`/api/admin/model-plugins/${item.id}`, {
        body: JSON.stringify({
          defaultModelId: nextDefaultModelId,
          enabledModels: nextEnabledModels,
        }),
        method: "PATCH",
      });
      setBusyId(null);
      if (result.error) {
        toast.error(t(result.error, result.params));
        return;
      }
      await refresh();
    },
    [refresh, t]
  );
  const uninstall = useCallback(async () => {
    if (!deleteTarget) {
      return;
    }
    const item = deleteTarget;
    setBusyId(item.id);
    const result = await requestJson(`/api/admin/model-plugins/${item.id}`, {
      method: "DELETE",
    });
    setBusyId(null);
    if (result.error) {
      return toast.error(t(result.error, result.params));
    }
    toast.success(t("modelPlugins.providerUninstalled", { name: item.name }));
    setDeleteTarget(null);
    await refresh();
  }, [deleteTarget, refresh, t]);

  return (
    <>
      <section className="min-w-0">
        <div className="mx-auto min-w-0 max-w-[960px]">
          <header>
            <h1 className="text-2xl font-semibold tracking-[-0.025em]">
              {t("modelPlugins.modelProviders")}
            </h1>
            <p className="mt-2 text-sm text-muted-foreground">
              {t("modelPlugins.pageDescription")}
            </p>
            <Button className="mt-4" onClick={() => setCustomOpen(true)}>
              {t("modelPlugins.customAdd")}
            </Button>
          </header>

          <section className="mt-7 overflow-hidden rounded-2xl border border-border bg-card">
            <div className="flex items-center justify-between border-b border-border px-5 py-4">
              <h2 className="text-base font-semibold">
                {t("modelPlugins.installedProviders", {
                  count: data.installed.length,
                })}
              </h2>
              <Button
                disabled={
                  !data.installed.some((item) => item.credentialsConfigured)
                }
                onClick={() =>
                  setConfigureTarget(
                    data.installed.find((item) => item.defaultModelId) ??
                      data.installed.find(
                        (item) => item.credentialsConfigured
                      ) ??
                      null
                  )
                }
                size="sm"
                variant="outline"
              >
                <Settings2Icon />
                {t("modelPlugins.defaultModel")}
              </Button>
            </div>
            {data.installed.length ? (
              <div className="divide-y divide-border">
                {data.installed.map((item) => (
                  <article key={item.id}>
                    <div className="grid gap-4 px-5 py-4 xl:grid-cols-[minmax(260px,1.4fr)_minmax(180px,.8fr)_auto] xl:items-center">
                      <div className="flex min-w-0 items-start gap-3">
                        <ProviderMark providerKey={item.providerKey} />
                        <div className="min-w-0">
                          <div className="flex flex-wrap items-center gap-2">
                            <p className="font-medium">{item.name}</p>
                            <span className="rounded-md border border-border px-1.5 py-0.5 text-[11px] text-muted-foreground">
                              v{item.version}
                            </span>
                          </div>
                          <p className="mt-0.5 truncate text-sm text-muted-foreground">
                            {item.description}
                          </p>
                        </div>
                      </div>
                      <div>
                        <CapabilityTags models={item.models} />
                        <p className="mt-2 text-xs text-muted-foreground">
                          {t("modelPlugins.enabledModelCount", {
                            enabled: item.enabledModels.length,
                            total: item.models.length,
                          })}
                        </p>
                      </div>
                      <div className="flex flex-wrap items-center gap-2 xl:justify-end">
                        {data.available.some(
                          (packaged) =>
                            packaged.packageId === item.packageId &&
                            packaged.version !== item.version
                        ) ? (
                          <Button
                            disabled={busyId === item.id}
                            onClick={() => upgrade(item)}
                            size="sm"
                            variant="outline"
                          >
                            {busyId === item.id ? <Spinner /> : null}
                            {t("modelPlugins.upgrade")}
                          </Button>
                        ) : null}
                        <div className="mr-1 text-left xl:text-right">
                          <p
                            className={cn(
                              "text-xs font-medium",
                              item.credentialsConfigured &&
                                item.credentialReadable !== false &&
                                item.enabled &&
                                item.healthStatus === "healthy"
                                ? "text-emerald-600 dark:text-emerald-400"
                                : "text-muted-foreground"
                            )}
                          >
                            {item.credentialsConfigured
                              ? item.credentialReadable === false
                                ? t("modelPlugins.credentialsUnreadable")
                                : item.enabled
                                  ? t("modelPlugins.healthy")
                                  : t("skills.disabled")
                              : t("modelPlugins.apiKeyRequired")}
                          </p>
                          {item.credentialsConfigured ? null : (
                            <p className="mt-0.5 text-[11px] text-muted-foreground">
                              {t("modelPlugins.modelsUnlockAfterSetup")}
                            </p>
                          )}
                        </div>
                        <Button
                          onClick={() => setConfigureTarget(item)}
                          size="sm"
                          variant={
                            item.credentialsConfigured ? "outline" : "default"
                          }
                        >
                          <KeyRoundIcon />
                          {item.credentialsConfigured
                            ? t("modelPlugins.configure")
                            : t("modelPlugins.addApiKey")}
                        </Button>
                        <DropdownMenu>
                          <DropdownMenuTrigger asChild>
                            <Button
                              aria-label={t("common.moreActions")}
                              disabled={busyId === item.id}
                              size="icon-sm"
                              variant="ghost"
                            >
                              {busyId === item.id ? (
                                <Spinner />
                              ) : (
                                <MoreHorizontalIcon />
                              )}
                            </Button>
                          </DropdownMenuTrigger>
                          <DropdownMenuContent align="end">
                            <DropdownMenuItem
                              disabled={!item.credentialsConfigured}
                              onClick={() => toggle(item)}
                            >
                              {item.enabled
                                ? t("common.disable")
                                : t("common.enable")}
                            </DropdownMenuItem>
                            <DropdownMenuSeparator />
                            <DropdownMenuItem
                              onClick={() => setDeleteTarget(item)}
                              variant="destructive"
                            >
                              <Trash2Icon />
                              {t("modelPlugins.uninstall")}
                            </DropdownMenuItem>
                          </DropdownMenuContent>
                        </DropdownMenu>
                      </div>
                    </div>
                    <div className="border-t border-border/70 bg-muted/15 px-5 py-3">
                      <Collapsible defaultOpen={false}>
                        <CollapsibleTrigger className="group flex w-full cursor-pointer items-center gap-1.5 rounded-md text-left text-xs font-medium text-muted-foreground transition-colors hover:text-foreground">
                          <ChevronDownIcon className="size-3.5 shrink-0 transition-transform group-data-[state=open]:rotate-180" />
                          {t("modelPlugins.pluginModels", {
                            count: item.models.length,
                          })}
                        </CollapsibleTrigger>
                        <CollapsibleContent>
                          <div className="mt-2 overflow-hidden rounded-xl border border-border bg-background">
                            {item.models.map((model) => {
                              const modelEnabled = item.enabledModels.includes(
                                model.modelId
                              );
                              const modelBusy =
                                busyId === `${item.id}:${model.modelId}`;
                              return (
                                <div
                                  className="flex flex-col gap-3 border-b border-border/70 px-4 py-3 last:border-b-0 sm:flex-row sm:items-center"
                                  key={model.modelId}
                                >
                                  <div className="min-w-0 flex-1">
                                    <div className="flex flex-wrap items-center gap-2">
                                      <p className="text-sm font-medium">
                                        {model.label[
                                          language === "zh" ? "zh-CN" : "en"
                                        ] ??
                                          model.label.en ??
                                          model.modelId}
                                      </p>
                                      {item.defaultModelId === model.modelId ? (
                                        <span className="rounded-md bg-primary/10 px-1.5 py-0.5 text-[11px] font-medium text-primary">
                                          {t("admin.defaultBadge")}
                                        </span>
                                      ) : null}
                                    </div>
                                    <div className="mt-1.5">
                                      <ModelTags model={model} />
                                    </div>
                                  </div>
                                  <Switch
                                    aria-label={t("modelPlugins.enableModel", {
                                      id: model.modelId,
                                    })}
                                    checked={modelEnabled}
                                    disabled={
                                      !item.credentialsConfigured || modelBusy
                                    }
                                    onCheckedChange={(checked) =>
                                      toggleInstalledModel(
                                        item,
                                        model.modelId,
                                        checked
                                      )
                                    }
                                  />
                                </div>
                              );
                            })}
                          </div>
                        </CollapsibleContent>
                      </Collapsible>
                    </div>
                  </article>
                ))}
              </div>
            ) : (
              <div className="px-6 py-12 text-center">
                <BrainCircuitIcon className="mx-auto size-7 text-muted-foreground" />
                <p className="mt-3 text-sm font-medium">
                  {t("modelPlugins.noProvidersInstalled")}
                </p>
                <p className="mt-1 text-xs text-muted-foreground">
                  {t("modelPlugins.installFromCatalog")}
                </p>
              </div>
            )}
          </section>

          <section className="mt-5 rounded-2xl border border-border bg-card p-5">
            <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
              <h2 className="text-base font-semibold">
                {t("modelPlugins.discoverProviders")}
              </h2>
              <div className="relative w-full sm:w-72">
                <SearchIcon className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted-foreground" />
                <Input
                  aria-label={t("admin.searchProviders")}
                  className="pl-9"
                  onChange={(event: ChangeEvent<HTMLInputElement>) =>
                    setQuery(event.currentTarget.value)
                  }
                  placeholder={t("admin.searchProviderNameOrDescription")}
                  type="search"
                  value={query}
                />
              </div>
            </div>
            <div className="mt-4 grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
              {filtered.map((item) => (
                <article
                  className="flex min-h-48 flex-col rounded-xl border border-border bg-background p-4 transition-colors hover:border-[var(--hairline-strong)]"
                  key={item.packageId}
                >
                  <div className="flex items-start gap-3">
                    <ProviderMark providerKey={item.providerKey} />
                    <div className="min-w-0">
                      <h3 className="font-medium">{item.name}</h3>
                      <p className="mt-0.5 text-xs text-muted-foreground">
                        v{item.version} ·{" "}
                        {t("modelPlugins.modelCount", {
                          count: item.models.length,
                        })}
                      </p>
                    </div>
                  </div>
                  <p className="mt-3 line-clamp-3 text-sm leading-5 text-muted-foreground">
                    {item.description}
                  </p>
                  <div className="mt-auto pt-4">
                    <Button
                      className="w-full"
                      disabled={item.installed}
                      onClick={() => setInstallTarget(item)}
                      variant="outline"
                    >
                      {item.installed ? (
                        <>
                          <CheckIcon />
                          {t("skills.installed")}
                        </>
                      ) : (
                        t("skills.install")
                      )}
                    </Button>
                  </div>
                </article>
              ))}
            </div>
          </section>
        </div>
      </section>
      <CustomModelDialog
        key={String(customOpen)}
        onOpenChange={setCustomOpen}
        onSaved={refresh}
        open={customOpen}
      />
      <InstallDialog
        item={installTarget}
        onInstalled={refresh}
        onOpenChange={(open) => {
          if (!open) {
            setInstallTarget(null);
          }
        }}
      />
      <ConfigureDialog
        installation={configureTarget}
        key={configureTarget?.id ?? "none"}
        onOpenChange={(open) => {
          if (!open) {
            setConfigureTarget(null);
          }
        }}
        onSaved={refresh}
      />
      <AlertDialog
        onOpenChange={(open) => {
          if (!open) {
            setDeleteTarget(null);
          }
        }}
        open={deleteTarget !== null}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>
              {t("modelPlugins.uninstallProviderTitle")}
            </AlertDialogTitle>
            <AlertDialogDescription>
              {t("modelPlugins.uninstallProviderDescription", {
                name: deleteTarget?.name ?? "",
              })}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>{t("common.cancel")}</AlertDialogCancel>
            <AlertDialogAction onClick={uninstall} variant="destructive">
              {busyId === deleteTarget?.id ? <Spinner /> : null}
              {t("modelPlugins.uninstall")}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
}
