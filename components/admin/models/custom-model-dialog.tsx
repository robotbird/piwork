// biome-ignore-all lint/performance/noJsxPropsBind: form controls bind their local state setters

"use client";

import { EyeIcon, EyeOffIcon, PlusIcon } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";
import { usePreferences } from "@/components/preferences-provider";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Spinner } from "@/components/ui/spinner";
import {
  CUSTOM_MODEL_LIMIT,
  type CustomModelApi,
} from "@/lib/admin/custom-models";
import { CustomModelApiField } from "./custom-model-api-field";
import {
  type CustomModelEntryDraft,
  CustomModelEntryFields,
  customCatalogIssue,
  emptyCustomModelEntry,
  serializeCustomEntry,
} from "./custom-model-entry-fields";

export function CustomModelDialog({
  open,
  onOpenChange,
  onSaved,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onSaved: () => Promise<void>;
}) {
  const { t } = usePreferences();
  const [api, setApi] = useState<CustomModelApi>("openai-completions");
  const [name, setName] = useState("");
  const [endpoint, setEndpoint] = useState("");
  const [apiKey, setApiKey] = useState("");
  const [entries, setEntries] = useState<CustomModelEntryDraft[]>([
    emptyCustomModelEntry(),
  ]);
  const [visible, setVisible] = useState(false);
  const [busy, setBusy] = useState<"test" | "save" | null>(null);
  const catalogIssue = customCatalogIssue(entries);
  const disabled =
    !!busy || !endpoint.trim() || !apiKey.trim() || catalogIssue !== null;
  async function submit(testOnly: boolean) {
    setBusy(testOnly ? "test" : "save");
    try {
      const response = await fetch("/api/admin/model-plugins/custom", {
        body: JSON.stringify({
          api,
          apiKey,
          endpoint,
          models: entries.map(serializeCustomEntry),
          name: name.trim(),
          testOnly,
        }),
        headers: { "Content-Type": "application/json" },
        method: "POST",
      });
      const body = (await response.json().catch(() => ({}))) as {
        error?: string;
        params?: Record<string, string | number>;
      };
      if (!response.ok) {
        toast.error(
          t(body.error ?? "modelPlugins.customConnectionFailed", body.params)
        );
        return;
      }
      toast.success(
        t(
          testOnly ? "modelPlugins.customConnected" : "modelPlugins.customSaved"
        )
      );
      if (!testOnly) {
        onOpenChange(false);
        await onSaved();
      }
    } catch {
      toast.error(t("admin.networkErrorTryAgainLater"));
    } finally {
      setBusy(null);
    }
  }
  return (
    <Dialog
      onOpenChange={(next) => {
        if (!busy) {
          onOpenChange(next);
        }
      }}
      open={open}
    >
      <DialogContent className="flex max-h-[90dvh] flex-col gap-0 overflow-hidden p-0 sm:max-w-2xl">
        <DialogHeader className="px-6 pt-6 pb-4">
          <DialogTitle>{t("modelPlugins.customAdd")}</DialogTitle>
          <DialogDescription>
            {t("modelPlugins.customDescription")}
          </DialogDescription>
        </DialogHeader>
        <div className="grid gap-6 overflow-y-auto px-6 pb-6">
          <section className="grid gap-5">
            <h3 className="text-sm font-medium">
              {t("modelPlugins.customConnection")}
            </h3>
            <div className="grid gap-2">
              <Label htmlFor="custom-name">
                {t("modelPlugins.customName")}
              </Label>
              <Input
                autoComplete="off"
                id="custom-name"
                onChange={(event) => setName(event.target.value)}
                placeholder={t("modelPlugins.customNamePlaceholder")}
                value={name}
              />
            </div>
            <CustomModelApiField
              disabled={!!busy}
              onChange={setApi}
              value={api}
            />
            <div className="grid gap-2">
              <Label htmlFor="custom-endpoint">
                {t("modelPlugins.customEndpoint")}
                <span className="ml-1 text-destructive">*</span>
              </Label>
              <Input
                id="custom-endpoint"
                onChange={(event) => setEndpoint(event.target.value)}
                placeholder={
                  api === "anthropic-messages"
                    ? "https://api.example.com"
                    : "https://api.example.com/v1"
                }
                value={endpoint}
              />
              <p className="text-xs text-muted-foreground">
                {t(
                  api === "anthropic-messages"
                    ? "modelPlugins.customAnthropicEndpointHint"
                    : "modelPlugins.customEndpointHint"
                )}
              </p>
            </div>
            <div className="grid gap-2">
              <Label htmlFor="custom-api-key">
                {t("modelPlugins.customApiKey")}
                <span className="ml-1 text-destructive">*</span>
              </Label>
              <div className="flex gap-2">
                <div className="relative min-w-0 flex-1">
                  <Input
                    autoComplete="off"
                    className="pr-10"
                    id="custom-api-key"
                    onChange={(event) => setApiKey(event.target.value)}
                    type={visible ? "text" : "password"}
                    value={apiKey}
                  />
                  <Button
                    aria-label={t(
                      visible
                        ? "modelPlugins.customHideKey"
                        : "modelPlugins.customShowKey"
                    )}
                    className="absolute top-0 right-0"
                    onClick={() => setVisible(!visible)}
                    size="icon"
                    type="button"
                    variant="ghost"
                  >
                    {visible ? (
                      <EyeOffIcon className="size-4" />
                    ) : (
                      <EyeIcon className="size-4" />
                    )}
                  </Button>
                </div>
                <Button
                  disabled={disabled}
                  onClick={() => submit(true)}
                  variant="outline"
                >
                  {busy === "test" ? <Spinner /> : null}
                  {t("modelPlugins.customTest")}
                </Button>
              </div>
              <p className="text-xs text-muted-foreground">
                {t("modelPlugins.customTestHint")}
              </p>
            </div>
          </section>
          <section className="grid gap-3">
            <div className="flex items-center justify-between gap-3">
              <h3 className="text-sm font-medium">
                {t("modelPlugins.customModels", { count: entries.length })}
              </h3>
              <Button
                disabled={!!busy || entries.length >= CUSTOM_MODEL_LIMIT}
                onClick={() =>
                  setEntries((current) => [...current, emptyCustomModelEntry()])
                }
                size="sm"
                variant="outline"
              >
                <PlusIcon />
                {t("modelPlugins.customAddModel")}
              </Button>
            </div>
            <p className="text-xs text-muted-foreground">
              {t("modelPlugins.customModelsHint")}
            </p>
            {entries.map((entry, index) => (
              <CustomModelEntryFields
                disabled={!!busy}
                key={entry.key}
                onChange={(next) =>
                  setEntries((current) =>
                    current.map((item, itemIndex) =>
                      itemIndex === index ? next : item
                    )
                  )
                }
                onRemove={
                  entries.length > 1
                    ? () =>
                        setEntries((current) =>
                          current.filter((_, itemIndex) => itemIndex !== index)
                        )
                    : undefined
                }
                title={t("modelPlugins.customModelEntry", { index: index + 1 })}
                value={entry}
              />
            ))}
            {catalogIssue ? (
              <p className="text-xs text-destructive" role="alert">
                {t(catalogIssue.key, catalogIssue.params)}
              </p>
            ) : (
              <p className="text-xs text-muted-foreground">
                {t("modelPlugins.customLimitsHint")}
              </p>
            )}
          </section>
        </div>
        <DialogFooter className="border-t px-6 py-4">
          <Button
            disabled={!!busy}
            onClick={() => onOpenChange(false)}
            variant="outline"
          >
            {t("common.cancel")}
          </Button>
          <Button disabled={disabled} onClick={() => submit(false)}>
            {busy === "save" ? <Spinner /> : null}
            {t("modelPlugins.validateAndSave")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
