import { requireAdminRole } from "@/lib/admin/access";
import {
  getSearchSettingsView,
  isSearchSettingsConflict,
  SearchSettingsValidationError,
  saveSearchSettings,
} from "@/lib/admin/search-settings";
import { searchSettingsPatchSchema } from "@/lib/admin/search-settings-schema";
import { ChatbotError } from "@/lib/errors";

const headers = { "Cache-Control": "no-store" };

/** The database or the plugin access failed; the cause never leaves the server. */
function unavailable() {
  return Response.json(
    { error: "search-settings:unavailable" },
    { headers, status: 503 }
  );
}

export async function GET() {
  if (!(await requireAdminRole())) {
    return new ChatbotError("unauthorized:chat").toResponse();
  }
  try {
    return Response.json(await getSearchSettingsView(), { headers });
  } catch {
    return unavailable();
  }
}

export async function PATCH(request: Request) {
  const session = await requireAdminRole();
  if (!session) {
    return new ChatbotError("unauthorized:chat").toResponse();
  }
  // The body may carry a new credential: it is parsed and dropped, never logged.
  const parsed = searchSettingsPatchSchema.safeParse(
    await request.json().catch(() => null)
  );
  if (!parsed.success) {
    return Response.json(
      { error: "search-settings:invalid-input" },
      { headers, status: 400 }
    );
  }
  try {
    const view = await saveSearchSettings(parsed.data, session.userId);
    return Response.json(view, { headers });
  } catch (error) {
    if (isSearchSettingsConflict(error)) {
      return Response.json(
        { error: "search-settings:revision-conflict" },
        { headers, status: 409 }
      );
    }
    if (error instanceof SearchSettingsValidationError) {
      return Response.json(
        { error: "search-settings:invalid-policy", issues: error.issues },
        { headers, status: 400 }
      );
    }
    return unavailable();
  }
}
