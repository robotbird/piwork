// biome-ignore-all lint/performance/noJsxPropsBind: small settings form; channel rows bind their own actions

"use client";

import { ChevronDownIcon } from "lucide-react";
import { useLocale, useTranslations } from "next-intl";
import {
  type FormEvent,
  type ReactNode,
  useCallback,
  useMemo,
  useState,
} from "react";
import { toast } from "sonner";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import {
  Field,
  FieldDescription,
  FieldLabel,
  FieldTitle,
} from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { Switch } from "@/components/ui/switch";
import {
  runSearchChannelTest,
  SearchSettingsRequestError,
  saveSearchSettings,
  useSearchSettings,
} from "@/hooks/use-search-settings";
import {
  buildSearchSettingsPatch,
  draftFromView,
  isSearchChannelDirty,
  type SearchChannelDraft,
  type SearchSettingsDraft,
} from "@/lib/admin/search-settings-draft";
import type {
  SearchChannelTestResult,
  SearchChannelView,
  SearchSettingsView,
} from "@/lib/admin/search-settings-view";
import type { SearchAdapterType } from "@/lib/search/adapter-types";

/**
 * Web search section of the general settings page (design doc §4.1). Edits
 * stay in the browser until "save" sends the whole policy in one request;
 * the server decides whether the policy can serve and reports the reasons.
 */

const STATUS_VARIANT = {
  disabled: "outline",
  needs_attention: "destructive",
  ready: "secondary",
} as const;

/** Reason codes as the admin reads them; anything else is still shown as a code. */
const REASON_KEYS: Record<string, string> = {
  channel_disabled: "reason.channel_disabled",
  credential_unavailable: "reason.credential_unavailable",
  provider_auth_rejected: "reason.provider_auth_rejected",
  provider_rate_limited: "reason.provider_rate_limited",
  provider_rejected: "reason.provider_rejected",
  provider_unavailable: "reason.provider_unavailable",
  search_timeout: "reason.search_timeout",
  search_unconfigured: "reason.search_unconfigured",
};

const ISSUE_KEYS: Record<string, string> = {
  channel_in_use: "issue.channel_in_use",
  credential_ref_not_allowed: "issue.credential_ref_not_allowed",
  credential_source_not_allowed: "issue.credential_source_not_allowed",
  fallback_same_channel: "issue.fallback_same_channel",
  fallback_unavailable: "issue.fallback_unavailable",
  primary_unavailable: "issue.primary_unavailable",
};

type Edit = { base: SearchSettingsView; draft: SearchSettingsDraft };
type Feedback =
  | { issues: string[]; type: "invalidPolicy" }
  | { type: "conflict" | "failed" | "invalid" };
/** The server's result, or why the test did not run or was not recorded. */
type TestOutcome =
  | SearchChannelTestResult
  | "conflict"
  | "failedRequest"
  | "rateLimited"
  | "unsaved";
type TestOutcomes = Partial<Record<SearchAdapterType, TestOutcome>>;

function formatTime(locale: string, value: string): string {
  const date = new Date(value);
  return Number.isNaN(date.getTime())
    ? value
    : new Intl.DateTimeFormat(locale, {
        dateStyle: "medium",
        timeStyle: "short",
      }).format(date);
}

function SettingRow({
  children,
  description,
  htmlFor,
  label,
}: {
  children: ReactNode;
  description: ReactNode;
  htmlFor: string;
  label: string;
}) {
  return (
    <div className="flex min-h-16 flex-col items-stretch justify-between gap-3 px-4 py-3 sm:flex-row sm:items-center">
      <div className="min-w-0">
        <label
          className="text-sm font-medium leading-5 text-foreground"
          htmlFor={htmlFor}
        >
          {label}
        </label>
        <p className="mt-1 text-xs leading-5 text-muted-foreground">
          {description}
        </p>
      </div>
      <div className="w-full shrink-0 sm:w-[320px]">{children}</div>
    </div>
  );
}

function SelectInput({
  disabled,
  id,
  onChange,
  options,
  value,
}: {
  disabled?: boolean;
  id: string;
  onChange: (value: string) => void;
  options: Array<{ label: string; value: string }>;
  value: string;
}) {
  return (
    <div className="relative">
      <select
        className="h-11 w-full appearance-none rounded-[10px] border border-border bg-background py-0 pl-3 pr-9 text-sm text-foreground outline-none transition-colors hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring/40 disabled:opacity-50 sm:h-9"
        disabled={disabled}
        id={id}
        onChange={(event) => onChange(event.currentTarget.value)}
        value={value}
      >
        {options.map((option) => (
          <option key={option.value} value={option.value}>
            {option.label}
          </option>
        ))}
      </select>
      <ChevronDownIcon className="pointer-events-none absolute right-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" />
    </div>
  );
}

export function SearchSettingsSection() {
  const t = useTranslations("admin.webSearch");
  const locale = useLocale();
  const {
    data: view,
    error: loadError,
    isLoading,
    mutate,
  } = useSearchSettings();
  const [edit, setEdit] = useState<Edit | null>(null);
  const [busy, setBusy] = useState<"idle" | "saving">("idle");
  const [expanded, setExpanded] = useState<SearchAdapterType | null>(null);
  const [feedback, setFeedback] = useState<Feedback | null>(null);
  const [testing, setTesting] = useState<SearchAdapterType | null>(null);
  const [testOutcomes, setTestOutcomes] = useState<TestOutcomes>({});

  const savedDraft = useMemo(() => (view ? draftFromView(view) : null), [view]);
  // A draft keeps the view it started from: its revision is what the save expects.
  const base = edit?.base ?? view;
  const draft = edit?.draft ?? savedDraft;
  const patch = useMemo(
    () => (base && draft ? buildSearchSettingsPatch(base, draft) : null),
    [base, draft]
  );
  const dirty = patch !== null;
  const locked = busy !== "idle";

  const update = useCallback(
    (change: (current: SearchSettingsDraft) => SearchSettingsDraft) => {
      if (!view) {
        return;
      }
      setEdit((prior) => ({
        base: prior?.base ?? view,
        draft: change(prior?.draft ?? draftFromView(view)),
      }));
      setFeedback(null);
    },
    [view]
  );
  const updatePolicy = useCallback(
    (change: Partial<SearchSettingsDraft>) =>
      update((current) => ({ ...current, ...change })),
    [update]
  );
  const updateChannel = useCallback(
    (id: SearchAdapterType, change: Partial<SearchChannelDraft>) =>
      update((current) => ({
        ...current,
        channels: {
          ...current.channels,
          [id]: { ...current.channels[id], ...change },
        },
      })),
    [update]
  );

  const reload = useCallback(() => {
    setEdit(null);
    setFeedback(null);
    setTestOutcomes({});
    mutate();
  }, [mutate]);
  const discard = useCallback(() => {
    setEdit(null);
    setFeedback(null);
  }, []);

  const save = useCallback(
    async (event: FormEvent<HTMLFormElement>) => {
      event.preventDefault();
      if (!patch || locked) {
        return;
      }
      setBusy("saving");
      setFeedback(null);
      try {
        const next = await saveSearchSettings(patch);
        await mutate(next, false);
        setEdit(null);
        toast.success(t("saved"));
      } catch (error) {
        if (error instanceof SearchSettingsRequestError) {
          if (error.status === 409) {
            setFeedback({ type: "conflict" });
          } else if (error.code === "search-settings:invalid-policy") {
            setFeedback({
              issues: error.issues.map((issue) =>
                t(ISSUE_KEYS[issue.code] ?? "invalidInput")
              ),
              type: "invalidPolicy",
            });
          } else if (error.status === 400) {
            setFeedback({ type: "invalid" });
          } else {
            setFeedback({ type: "failed" });
          }
        } else {
          setFeedback({ type: "failed" });
        }
      } finally {
        setBusy("idle");
      }
    },
    [locked, mutate, patch, t]
  );

  const runTest = useCallback(
    async (channel: SearchChannelView) => {
      const { id } = channel;
      setTesting(id);
      try {
        const result = await runSearchChannelTest(id, channel.revision);
        setTestOutcomes((prior) => ({ ...prior, [id]: result }));
        // The channel now has a new latest diagnostic.
        await mutate();
      } catch (error) {
        const outcome: TestOutcome =
          error instanceof SearchSettingsRequestError
            ? error.status === 409
              ? "conflict"
              : error.status === 429
                ? "rateLimited"
                : error.status === 404
                  ? "unsaved"
                  : "failedRequest"
            : "failedRequest";
        setTestOutcomes((prior) => ({ ...prior, [id]: outcome }));
      } finally {
        setTesting(null);
      }
    },
    [mutate]
  );

  const nameOf = (id: string) => (id ? t(`channel.${id}`) : t("none"));
  const reasonOf = (code: string) => t(REASON_KEYS[code] ?? "reason.unknown");
  const outcomeText = (outcome: TestOutcome) => {
    if (typeof outcome === "string") {
      return t(`testResult.${outcome}`);
    }
    // The channel changed while the provider answered: kept for the admin,
    // not attached to the newer configuration.
    if (!outcome.applied) {
      return t("testResult.stale");
    }
    return t(`testResult.${outcome.status}`, {
      duration: outcome.durationMs,
      reason: outcome.errorCode ? reasonOf(outcome.errorCode) : "",
    });
  };

  const channelOptions = view
    ? view.channels.map((channel) => ({
        label: t(`channel.${channel.id}`),
        value: channel.id,
      }))
    : [];

  return (
    <section aria-labelledby="search-settings-title" className="mt-8">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2
          className="text-base font-medium leading-6"
          id="search-settings-title"
        >
          {t("title")}
        </h2>
        {view ? (
          <Badge variant={STATUS_VARIANT[view.status]}>
            {t(`status.${view.status}`)}
          </Badge>
        ) : null}
      </div>
      <p className="mt-1 text-xs leading-5 text-muted-foreground">
        {t("description")}
      </p>
      {isLoading ? <Skeleton className="mt-4 h-48 w-full" /> : null}
      {loadError && !view ? (
        <div
          className="mt-4 flex flex-col items-start gap-3 sm:flex-row sm:items-center"
          role="alert"
        >
          <p className="text-sm text-destructive">{t("loadFailed")}</p>
          <Button onClick={reload} size="sm" type="button" variant="outline">
            {t("retry")}
          </Button>
        </div>
      ) : null}
      {view && draft ? (
        <form className="mt-4" onSubmit={save}>
          <Card className="rounded-[14px] shadow-none">
            <CardContent className="px-0 py-0">
              <SettingRow
                description={t("switchHint")}
                htmlFor="search-enabled"
                label={t("switch")}
              >
                <div className="flex justify-end">
                  <Switch
                    checked={draft.enabled}
                    disabled={locked}
                    id="search-enabled"
                    onCheckedChange={(checked) =>
                      updatePolicy({ enabled: checked })
                    }
                  />
                </div>
              </SettingRow>
              <p
                className="px-4 pb-3 text-xs leading-5 text-muted-foreground"
                data-testid="search-summary"
              >
                {view.policy
                  ? t("summary", {
                      fallback: view.policy.fallbackEnabled
                        ? nameOf(view.policy.fallbackChannelId ?? "")
                        : t("fallbackOff"),
                      primary: nameOf(view.policy.primaryChannelId ?? ""),
                      time: view.updatedAt
                        ? formatTime(locale, view.updatedAt)
                        : t("neverSaved"),
                    })
                  : t("neverSaved")}
              </p>
              <div className="mx-4 border-t border-border" />
              <SettingRow
                description={t("primaryHint")}
                htmlFor="search-primary"
                label={t("primary")}
              >
                <SelectInput
                  disabled={locked}
                  id="search-primary"
                  onChange={(value) =>
                    updatePolicy({
                      primaryChannelId: value as SearchAdapterType | "",
                    })
                  }
                  options={[{ label: t("none"), value: "" }, ...channelOptions]}
                  value={draft.primaryChannelId}
                />
              </SettingRow>
              <div className="mx-4 border-t border-border" />
              <SettingRow
                description={t("fallbackHint")}
                htmlFor="search-fallback"
                label={t("fallback")}
              >
                <div className="flex items-center gap-3">
                  <label
                    className="flex shrink-0 items-center gap-2 text-sm text-foreground"
                    htmlFor="search-fallback-enabled"
                  >
                    <Switch
                      checked={draft.fallbackEnabled}
                      disabled={locked}
                      id="search-fallback-enabled"
                      onCheckedChange={(checked) =>
                        updatePolicy({ fallbackEnabled: checked })
                      }
                    />
                    {t("fallbackEnabled")}
                  </label>
                  <div className="min-w-0 flex-1">
                    <SelectInput
                      disabled={locked || !draft.fallbackEnabled}
                      id="search-fallback"
                      onChange={(value) =>
                        updatePolicy({
                          fallbackChannelId: value as SearchAdapterType | "",
                        })
                      }
                      options={[
                        { label: t("none"), value: "" },
                        ...channelOptions,
                      ]}
                      value={draft.fallbackChannelId}
                    />
                  </div>
                </div>
              </SettingRow>
            </CardContent>
          </Card>

          <Card className="mt-4 rounded-[14px] shadow-none">
            <CardHeader className="px-4 pb-0">
              <CardTitle className="text-base font-medium leading-6">
                {t("channels")}
              </CardTitle>
              <CardDescription className="text-xs leading-5">
                {t("channelsNote")}
              </CardDescription>
            </CardHeader>
            <CardContent className="px-0 py-2">
              {view.channels.map((channel, index) => {
                const { id } = channel;
                const channelDraft = draft.channels[id];
                const channelDirty = isSearchChannelDirty(
                  channel,
                  channelDraft
                );
                // A test uses the saved configuration, and a channel an
                // administrator never saved has nothing to test yet.
                const testBlocked =
                  locked ||
                  testing !== null ||
                  channelDirty ||
                  view.revision === 0;
                const outcome = testOutcomes[id];
                const isExpanded = expanded === id;
                const prefix = `search-channel-${id}`;
                return (
                  <div key={id}>
                    {index > 0 ? (
                      <div className="mx-4 border-t border-border" />
                    ) : null}
                    <div className="flex flex-col gap-3 px-4 py-3 xl:flex-row xl:items-center xl:justify-between">
                      <div className="min-w-0">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="text-sm font-medium leading-5">
                            {t(`channel.${id}`)}
                          </span>
                          <Badge
                            variant={channel.valid ? "secondary" : "outline"}
                          >
                            {t(channel.valid ? "state.valid" : "state.invalid")}
                          </Badge>
                          {!channel.valid && channel.reason ? (
                            <span className="text-xs leading-5 text-muted-foreground">
                              {reasonOf(channel.reason)}
                            </span>
                          ) : null}
                        </div>
                        <p className="mt-1 flex flex-wrap gap-x-4 gap-y-1 text-xs leading-5 text-muted-foreground">
                          <span>
                            {t("credential.label")}:{" "}
                            {t(`credential.${channel.credential.status}`)}
                          </span>
                          <span>
                            {t("access.label")}: {t(`access.${channel.access}`)}
                          </span>
                          <span>
                            {t("diagnostic.label")}:{" "}
                            {t(`diagnostic.${channel.diagnostic.status}`)}
                          </span>
                        </p>
                      </div>
                      <div className="flex shrink-0 flex-wrap items-center gap-2">
                        <label
                          className="flex items-center gap-2 text-sm text-foreground"
                          htmlFor={`${prefix}-enabled`}
                        >
                          <Switch
                            checked={channelDraft.enabled}
                            disabled={locked}
                            id={`${prefix}-enabled`}
                            onCheckedChange={(checked) =>
                              updateChannel(id, { enabled: checked })
                            }
                          />
                          {t("channelEnabled")}
                        </label>
                        <Button
                          aria-controls={`${prefix}-panel`}
                          aria-expanded={isExpanded}
                          id={`${prefix}-configure`}
                          onClick={() => setExpanded(isExpanded ? null : id)}
                          type="button"
                          variant="outline"
                        >
                          {t(isExpanded ? "hide" : "configure")}
                        </Button>
                        <Button
                          disabled={testBlocked}
                          id={`${prefix}-test`}
                          onClick={() => runTest(channel)}
                          type="button"
                          variant="outline"
                        >
                          {testing === id ? t("diagnostic.testing") : t("test")}
                        </Button>
                      </div>
                    </div>
                    {testBlocked &&
                    !locked &&
                    testing === null &&
                    (channelDirty || view.revision === 0) ? (
                      <p className="px-4 pb-3 text-xs leading-5 text-muted-foreground">
                        {t("testBlocked")}
                      </p>
                    ) : null}
                    {outcome ? (
                      <p
                        className="px-4 pb-3 text-sm leading-5 text-muted-foreground"
                        role="status"
                      >
                        {outcomeText(outcome)}
                      </p>
                    ) : null}
                    {isExpanded ? (
                      <div
                        className="border-t border-border bg-muted/30 px-4 py-4"
                        id={`${prefix}-panel`}
                      >
                        <div className="flex flex-col gap-4">
                          {id === "deepseek" ? (
                            <Field>
                              <FieldLabel
                                className="text-sm font-medium"
                                htmlFor={`${prefix}-source`}
                              >
                                {t("credentialSource.label")}
                              </FieldLabel>
                              <div className="sm:w-[320px]">
                                <SelectInput
                                  disabled={locked}
                                  id={`${prefix}-source`}
                                  onChange={(value) =>
                                    updateChannel(id, {
                                      clearCredential: false,
                                      credentialRef:
                                        value === "model-plugin"
                                          ? (channelDraft.credentialRef ??
                                            view.credentialRefs[0]?.id ??
                                            null)
                                          : null,
                                      credentialSource:
                                        value as SearchChannelDraft["credentialSource"],
                                      replacement: "",
                                    })
                                  }
                                  options={[
                                    {
                                      label: t("credentialSource.dedicated"),
                                      value: "dedicated",
                                    },
                                    {
                                      label: t("credentialSource.model-plugin"),
                                      value: "model-plugin",
                                    },
                                  ]}
                                  value={channelDraft.credentialSource}
                                />
                              </div>
                              <FieldDescription>
                                {t("credentialSourceHint")}
                              </FieldDescription>
                            </Field>
                          ) : null}
                          {channelDraft.credentialSource === "model-plugin" ? (
                            <Field>
                              <FieldLabel
                                className="text-sm font-medium"
                                htmlFor={`${prefix}-ref`}
                              >
                                {t("credentialRef")}
                              </FieldLabel>
                              <div className="sm:w-[320px]">
                                <SelectInput
                                  disabled={locked}
                                  id={`${prefix}-ref`}
                                  onChange={(value) =>
                                    updateChannel(id, {
                                      credentialRef: value || null,
                                    })
                                  }
                                  options={[
                                    {
                                      label:
                                        view.credentialRefs.length > 0
                                          ? t("none")
                                          : t("credentialRefNone"),
                                      value: "",
                                    },
                                    ...view.credentialRefs.map((option) => ({
                                      label: option.displayName,
                                      value: option.id,
                                    })),
                                  ]}
                                  value={channelDraft.credentialRef ?? ""}
                                />
                              </div>
                            </Field>
                          ) : (
                            <Field data-disabled={channelDraft.clearCredential}>
                              <FieldLabel
                                className="text-sm font-medium"
                                htmlFor={`${prefix}-key`}
                              >
                                {t("apiKey")}
                              </FieldLabel>
                              <div className="flex flex-wrap items-center gap-2">
                                <Input
                                  autoComplete="off"
                                  className="h-11 sm:h-9 sm:w-[320px]"
                                  disabled={
                                    locked || channelDraft.clearCredential
                                  }
                                  id={`${prefix}-key`}
                                  onChange={(event) =>
                                    updateChannel(id, {
                                      clearCredential: false,
                                      replacement: event.currentTarget.value,
                                    })
                                  }
                                  placeholder={
                                    channel.credential.status === "configured"
                                      ? t("apiKeyKeep")
                                      : t("apiKeyNew")
                                  }
                                  type="password"
                                  value={channelDraft.replacement}
                                />
                                <Button
                                  disabled={
                                    locked ||
                                    (channel.credential.status !==
                                      "configured" &&
                                      channelDraft.replacement === "")
                                  }
                                  onClick={() =>
                                    updateChannel(id, {
                                      clearCredential:
                                        !channelDraft.clearCredential,
                                      replacement: "",
                                    })
                                  }
                                  type="button"
                                  variant="ghost"
                                >
                                  {channelDraft.clearCredential
                                    ? t("undoClear")
                                    : t("clearCredential")}
                                </Button>
                              </div>
                              {channelDraft.clearCredential ? (
                                <FieldDescription>
                                  {t("clearCredentialHint")}
                                </FieldDescription>
                              ) : null}
                            </Field>
                          )}
                          {id === "pi-web-access-mcp" ? (
                            <>
                              <Field>
                                <FieldLabel
                                  className="text-sm font-medium"
                                  htmlFor={`${prefix}-provider`}
                                >
                                  {t("provider")}
                                </FieldLabel>
                                <div className="sm:w-[320px]">
                                  <SelectInput
                                    disabled={locked}
                                    id={`${prefix}-provider`}
                                    onChange={(value) =>
                                      updateChannel(id, { provider: value })
                                    }
                                    options={[
                                      {
                                        label: t("providerUnselected"),
                                        value: "",
                                      },
                                      ...channel.providers.map((provider) => ({
                                        label: provider,
                                        value: provider,
                                      })),
                                    ]}
                                    value={channelDraft.provider}
                                  />
                                </div>
                              </Field>
                              <Field>
                                <FieldLabel
                                  className="text-sm font-medium"
                                  htmlFor={`${prefix}-package`}
                                >
                                  {t("package")}
                                </FieldLabel>
                                <Input
                                  autoComplete="off"
                                  className="h-11 sm:h-9 sm:w-[320px]"
                                  disabled={locked}
                                  id={`${prefix}-package`}
                                  onChange={(event) =>
                                    updateChannel(id, {
                                      packageName: event.currentTarget.value,
                                    })
                                  }
                                  placeholder="pi-web-access"
                                  value={channelDraft.packageName}
                                />
                                <FieldDescription>
                                  {t("packageHint")}
                                </FieldDescription>
                              </Field>
                            </>
                          ) : null}
                          <Field>
                            <FieldTitle className="text-sm font-medium">
                              {t("capabilities")}
                            </FieldTitle>
                            <ul className="list-disc space-y-1 pl-4 text-xs leading-5 text-muted-foreground">
                              <li>
                                {t("capability.maxQueryLength", {
                                  limit: channel.capabilities.maxQueryLength,
                                })}
                              </li>
                              <li>
                                {t(
                                  `capability.recency.${channel.capabilities.recency}`
                                )}
                              </li>
                              <li>
                                {t(
                                  channel.capabilities.hasPublishedDates
                                    ? "capability.publishedDates.yes"
                                    : "capability.publishedDates.no"
                                )}
                              </li>
                              <li>
                                {t(
                                  `capability.retry.${channel.capabilities.internalRetry}`
                                )}
                              </li>
                            </ul>
                          </Field>
                          <Field>
                            <FieldDescription>{t("testNote")}</FieldDescription>
                          </Field>
                        </div>
                      </div>
                    ) : null}
                  </div>
                );
              })}
            </CardContent>
          </Card>

          <div className="mt-4 flex flex-wrap items-center gap-3">
            <Button disabled={!dirty || locked} id="search-save" type="submit">
              {t(busy === "saving" ? "saving" : "save")}
            </Button>
            <Button
              disabled={!dirty || locked}
              onClick={discard}
              type="button"
              variant="ghost"
            >
              {t("discard")}
            </Button>
            {dirty ? (
              <span className="text-sm text-muted-foreground">
                {t("unsaved")}
              </span>
            ) : null}
          </div>
          {feedback ? (
            <div
              className="mt-3 flex flex-col items-start gap-2 text-sm text-destructive"
              role="alert"
            >
              {feedback.type === "invalidPolicy" ? (
                <>
                  <p>{t("invalidPolicy")}</p>
                  <ul className="list-disc pl-5">
                    {feedback.issues.map((issue) => (
                      <li key={issue}>{issue}</li>
                    ))}
                  </ul>
                </>
              ) : (
                <p>
                  {t(
                    feedback.type === "conflict"
                      ? "conflict"
                      : feedback.type === "invalid"
                        ? "invalidInput"
                        : "saveFailed"
                  )}
                </p>
              )}
              {feedback.type === "conflict" ? (
                <Button onClick={reload} type="button" variant="outline">
                  {t("reload")}
                </Button>
              ) : null}
            </div>
          ) : null}
          {view.revision === 0 ? (
            <p className="mt-3 text-xs leading-5 text-muted-foreground">
              {t("migrationHint")}
            </p>
          ) : null}
        </form>
      ) : null}
    </section>
  );
}
