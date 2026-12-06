import { requireAdminRole } from "@/lib/admin/access";
import {
  isSearchSettingsConflict,
  SearchChannelNotFoundError,
  SearchSettingsRateLimitedError,
  testSearchChannel,
} from "@/lib/admin/search-settings";
import {
  searchChannelIdSchema,
  searchChannelTestBodySchema,
} from "@/lib/admin/search-settings-schema";
import { ChatbotError } from "@/lib/errors";

const headers = { "Cache-Control": "no-store" };

/** An administrator explicitly requests one provider call (design doc §7.2). */
export async function POST(
  request: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  const session = await requireAdminRole();
  if (!session) {
    return new ChatbotError("unauthorized:chat").toResponse();
  }
  const { id } = await params;
  // The channel comes from the path alone; the body only names the revision.
  const channel = searchChannelIdSchema.safeParse(id);
  const body = searchChannelTestBodySchema.safeParse(
    await request.json().catch(() => null)
  );
  if (!channel.success || !body.success) {
    return Response.json(
      { error: "search-settings:invalid-input" },
      { headers, status: 400 }
    );
  }
  try {
    const result = await testSearchChannel(
      channel.data,
      body.data,
      session.userId
    );
    return Response.json(result, { headers });
  } catch (error) {
    if (isSearchSettingsConflict(error)) {
      return Response.json(
        { error: "search-settings:revision-conflict" },
        { headers, status: 409 }
      );
    }
    if (error instanceof SearchSettingsRateLimitedError) {
      return Response.json(
        { error: "search-settings:rate-limited" },
        { headers, status: 429 }
      );
    }
    if (error instanceof SearchChannelNotFoundError) {
      return Response.json(
        { error: "search-settings:channel-not-found" },
        { headers, status: 404 }
      );
    }
    // The cause can name the database or the plugin install; it stays here.
    return Response.json(
      { error: "search-settings:unavailable" },
      { headers, status: 503 }
    );
  }
}
