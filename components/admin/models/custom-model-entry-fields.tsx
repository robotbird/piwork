// biome-ignore-all lint/performance/noJsxPropsBind: form controls bind their local state setters

"use client";

import type { ProviderChatModelDefinition } from "@piwork/model-provider-sdk";
import { Trash2Icon } from "lucide-react";
import { useId } from "react";
import { usePreferences } from "@/components/preferences-provider";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import type { CustomModelEntry } from "@/lib/admin/custom-models";

/** String-valued form state for one catalog entry; numbers are parsed on submit. */
export type CustomModelEntryDraft = {
  contextWindow: string;
  /** Client-only list key so newly added, still nameless entries keep stable identity. */
  key: string;
  label: string;
  maxTokens: string;
  modelId: string;
  reasoning: boolean;
  toolCall: boolean;
  vision: boolean;
};

let draftKeyCounter = 0;

export function emptyCustomModelEntry(): CustomModelEntryDraft {
  draftKeyCounter += 1;
  return {
    contextWindow: "128000",
    key: `draft-${draftKeyCounter}`,
    label: "",
    maxTokens: "8192",
    modelId: "",
    reasoning: false,
    toolCall: true,
    vision: false,
  };
}

export function customEntryDraftFromCatalog(
  model: ProviderChatModelDefinition
): CustomModelEntryDraft {
  return {
    contextWindow: String(model.properties.contextSize),
    key: `catalog-${model.modelId}`,
    label: model.label.en === model.modelId ? "" : (model.label.en ?? ""),
    maxTokens: String(model.properties.defaultMaxTokens),
    modelId: model.modelId,
    reasoning: model.features.reasoning,
    toolCall: model.features.toolCall,
    vision: model.features.vision,
  };
}

/** Catalog rows rendered from drafts share the packaged-plugin row layout. */
export function catalogEntryFromDraft(
  draft: CustomModelEntryDraft
): ProviderChatModelDefinition {
  return {
    features: {
      reasoning: draft.reasoning,
      streamToolCall: draft.toolCall,
      toolCall: draft.toolCall,
      vision: draft.vision,
    },
    label: { en: draft.label.trim() || draft.modelId.trim() },
    modelId: draft.modelId.trim(),
    modelType: "llm",
    parameterRules: [],
    properties: {
      contextSize: Number(draft.contextWindow) || 128_000,
      defaultMaxTokens: Number(draft.maxTokens) || 8192,
      mode: "chat",
    },
  };
}

export function serializeCustomEntry(
  draft: CustomModelEntryDraft
): CustomModelEntry {
  return {
    contextWindow: Number(draft.contextWindow),
    label: draft.label.trim(),
    maxTokens: Number(draft.maxTokens),
    modelId: draft.modelId.trim(),
    reasoning: draft.reasoning,
    toolCall: draft.toolCall,
    vision: draft.vision,
  };
}

export type CustomEntryIssue = {
  key: string;
  params?: Record<string, string | number>;
};

function entryIssue(
  draft: CustomModelEntryDraft,
  index: number
): CustomEntryIssue | null {
  const contextWindow = Number(draft.contextWindow);
  const maxTokens = Number(draft.maxTokens);
  if (!draft.modelId.trim()) {
    return { key: "modelPlugins.customEntryMissingId", params: { index } };
  }
  if (
    !/^\d{1,8}$/.test(draft.contextWindow) ||
    !/^\d{1,8}$/.test(draft.maxTokens) ||
    contextWindow < 1 ||
    maxTokens < 1
  ) {
    return { key: "modelPlugins.invalidContextWindow" };
  }
  if (maxTokens > contextWindow) {
    return {
      key: "modelPlugins.customEntryOutputTooLarge",
      params: { model: draft.modelId.trim() },
    };
  }
  return null;
}

/** First problem in a draft catalog, or `null` when it can be submitted. */
export function customCatalogIssue(
  drafts: readonly CustomModelEntryDraft[]
): CustomEntryIssue | null {
  const seen = new Set<string>();
  for (const [index, draft] of drafts.entries()) {
    const issue = entryIssue(draft, index + 1);
    if (issue) {
      return issue;
    }
    if (seen.has(draft.modelId.trim())) {
      return {
        key: "modelPlugins.customModelIdTaken",
        params: { model: draft.modelId.trim() },
      };
    }
    seen.add(draft.modelId.trim());
  }
  return null;
}

export function CustomModelEntryFields({
  value,
  onChange,
  disabled = false,
  onRemove,
  title,
}: {
  value: CustomModelEntryDraft;
  onChange: (next: CustomModelEntryDraft) => void;
  disabled?: boolean;
  onRemove?: () => void;
  title?: string;
}) {
  const { t } = usePreferences();
  const id = useId();
  const set = <K extends keyof CustomModelEntryDraft>(
    key: K,
    fieldValue: CustomModelEntryDraft[K]
  ) => onChange({ ...value, [key]: fieldValue });
  return (
    <div className="grid gap-4 rounded-xl border border-border bg-muted/20 p-4">
      <div className="flex items-center justify-between gap-3">
        <p className="min-w-0 truncate text-sm font-medium">
          {title ?? (value.modelId || t("modelPlugins.customModelEntry"))}
        </p>
        {onRemove ? (
          <Button
            aria-label={t("modelPlugins.customRemoveModel")}
            disabled={disabled}
            onClick={onRemove}
            size="icon-sm"
            variant="ghost"
          >
            <Trash2Icon />
          </Button>
        ) : null}
      </div>
      <div className="grid gap-4 sm:grid-cols-2">
        <div className="grid gap-2">
          <Label htmlFor={`${id}-model-id`}>
            {t("modelPlugins.customModelId")}
            <span className="ml-1 text-destructive">*</span>
          </Label>
          <Input
            autoComplete="off"
            disabled={disabled}
            id={`${id}-model-id`}
            onChange={(event) => set("modelId", event.target.value)}
            placeholder={t("modelPlugins.customModelPlaceholder")}
            value={value.modelId}
          />
        </div>
        <div className="grid gap-2">
          <Label htmlFor={`${id}-label`}>
            {t("modelPlugins.customModelDisplayName")}
          </Label>
          <Input
            autoComplete="off"
            disabled={disabled}
            id={`${id}-label`}
            onChange={(event) => set("label", event.target.value)}
            placeholder={t("modelPlugins.customModelDisplayPlaceholder")}
            value={value.label}
          />
        </div>
      </div>
      <div className="flex flex-wrap gap-5">
        {(
          [
            {
              key: "tools",
              set: (toolCall: boolean) => set("toolCall", toolCall),
              value: value.toolCall,
            },
            {
              key: "vision",
              set: (vision: boolean) => set("vision", vision),
              value: value.vision,
            },
            {
              key: "reasoning",
              set: (reasoning: boolean) => set("reasoning", reasoning),
              value: value.reasoning,
            },
          ] as const
        ).map((field) => (
          <Label className="flex items-center gap-2" key={field.key}>
            <Switch
              checked={field.value}
              disabled={disabled}
              onCheckedChange={field.set}
            />
            {t(`modelPlugins.${field.key}`)}
          </Label>
        ))}
      </div>
      <div className="grid gap-4 sm:grid-cols-2">
        <div className="grid gap-2">
          <Label htmlFor={`${id}-context`}>
            {t("modelPlugins.customContext")}
          </Label>
          <Input
            disabled={disabled}
            id={`${id}-context`}
            min={1}
            onChange={(event) => set("contextWindow", event.target.value)}
            type="number"
            value={value.contextWindow}
          />
        </div>
        <div className="grid gap-2">
          <Label htmlFor={`${id}-output`}>
            {t("modelPlugins.customOutput")}
          </Label>
          <Input
            disabled={disabled}
            id={`${id}-output`}
            min={1}
            onChange={(event) => set("maxTokens", event.target.value)}
            type="number"
            value={value.maxTokens}
          />
        </div>
      </div>
    </div>
  );
}
