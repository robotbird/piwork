"use client";

import useSWR from "swr";
import type { SearchSettingsPatch } from "@/lib/admin/search-settings-schema";
import {
  type SearchChannelTestResult,
  type SearchSettingsView,
  searchChannelTestResultSchema,
  searchSettingsViewSchema,
} from "@/lib/admin/search-settings-view";

export const SEARCH_SETTINGS_URL = `${process.env.NEXT_PUBLIC_BASE_PATH ?? ""}/api/admin/search-settings`;

/** A policy rule the save broke, as the server classifies it. */
export type SearchPolicyIssue = { channelId?: string; code: string };

/** A failed request: its HTTP status and the API's own error code, never a cause. */
export class SearchSettingsRequestError extends Error {
  readonly code: string;
  /** Policy rules broken by a rejected save; empty for every other failure. */
  readonly issues: SearchPolicyIssue[];
  readonly status: number;

  constructor(status: number, code: string, issues: SearchPolicyIssue[] = []) {
    super(code);
    this.name = "SearchSettingsRequestError";
    this.status = status;
    this.code = code;
    this.issues = issues;
  }
}

async function failureOf(
  response: Response
): Promise<{ code: string; issues: SearchPolicyIssue[] }> {
  try {
    const body = (await response.json()) as {
      error?: unknown;
      issues?: unknown;
    };
    return {
      code:
        typeof body.error === "string"
          ? body.error
          : "search-settings:unavailable",
      issues: Array.isArray(body.issues)
        ? body.issues.filter(
            (issue): issue is SearchPolicyIssue =>
              typeof issue?.code === "string"
          )
        : [],
    };
  } catch {
    return { code: "search-settings:unavailable", issues: [] };
  }
}

export async function fetchSearchSettings(
  url: string
): Promise<SearchSettingsView> {
  const response = await fetch(url, { cache: "no-store" });
  if (!response.ok) {
    const { code, issues } = await failureOf(response);
    throw new SearchSettingsRequestError(response.status, code, issues);
  }
  return searchSettingsViewSchema.parse(await response.json());
}

/**
 * The view changes only when the page asks for it. A draft keeps the revision
 * it started from, so an edit made elsewhere is reported as a conflict
 * instead of being overwritten by a background refresh.
 */
export function useSearchSettings() {
  return useSWR<SearchSettingsView>(SEARCH_SETTINGS_URL, fetchSearchSettings, {
    revalidateOnFocus: false,
    revalidateOnReconnect: false,
  });
}

/** Saves the whole policy in one request and returns the view as saved. */
export async function saveSearchSettings(
  patch: SearchSettingsPatch
): Promise<SearchSettingsView> {
  const response = await fetch(SEARCH_SETTINGS_URL, {
    body: JSON.stringify(patch),
    headers: { "Content-Type": "application/json" },
    method: "PATCH",
  });
  if (!response.ok) {
    const { code, issues } = await failureOf(response);
    throw new SearchSettingsRequestError(response.status, code, issues);
  }
  return searchSettingsViewSchema.parse(await response.json());
}

/** One real provider call on a saved channel, for the revision the page shows. */
export async function runSearchChannelTest(
  id: string,
  expectedRevision: number
): Promise<SearchChannelTestResult> {
  const response = await fetch(
    `${SEARCH_SETTINGS_URL}/channels/${encodeURIComponent(id)}/test`,
    {
      body: JSON.stringify({ expectedRevision }),
      headers: { "Content-Type": "application/json" },
      method: "POST",
    }
  );
  if (!response.ok) {
    const { code, issues } = await failureOf(response);
    throw new SearchSettingsRequestError(response.status, code, issues);
  }
  return searchChannelTestResultSchema.parse(await response.json());
}
