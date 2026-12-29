import { getTranslations } from "next-intl/server";
import { auth } from "@/app/(auth)/auth";
import { loadManagedProjectSkillSummaries } from "@/lib/ai/managed-skills";
import { localizeSystemSkillSummaries } from "@/lib/ai/system-skill-catalog";
import { ChatbotError } from "@/lib/errors";

export async function GET() {
  const session = await auth();
  if (!session?.user) {
    return new ChatbotError("unauthorized:chat").toResponse();
  }

  const [{ skills, diagnostics }, t] = await Promise.all([
    loadManagedProjectSkillSummaries({ enabledOnly: true }),
    getTranslations(),
  ]);

  return Response.json(
    {
      diagnostics: diagnostics.map(({ type, message, path }) => ({
        // 1.0.0 的 ResourceDiagnostic 以 type 取代 code；wire 格式保持不变
        code: type,
        message,
        path,
      })),
      skills: localizeSystemSkillSummaries(skills, (key) => t(key)),
    },
    { headers: { "Cache-Control": "no-store" } }
  );
}
