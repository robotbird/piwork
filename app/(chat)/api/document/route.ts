import { z } from "zod";
import { auth } from "@/app/(auth)/auth";
import { getDocumentById } from "@/lib/db/queries";
import { ChatbotError } from "@/lib/errors";

/**
 * 历史 Document 的只读兼容入口（docs/artifact-viewer-plugin-design.md §7）。
 *
 * 旧编辑器与写入接口已下线；本路由只为历史消息中的 `tool-createDocument`
 * 部件提供"最新保存版本"的读取。写入 / 还原 / 建议接口不再提供。
 * 有文档库条目的历史文档仍优先走 /api/library/[id]。
 */
export async function GET(request: Request) {
  const { searchParams } = new URL(request.url);
  const id = searchParams.get("id");

  if (!id || !z.uuid().safeParse(id).success) {
    return new ChatbotError(
      "bad_request:api",
      "Invalid document id"
    ).toResponse();
  }

  const session = await auth();

  if (!session?.user) {
    return new ChatbotError("unauthorized:document").toResponse();
  }

  const document = await getDocumentById({ id });

  // 与旧 GET 一致：只允许文档所有者读取
  if (!document || document.userId !== session.user.id) {
    return new ChatbotError("not_found:document").toResponse();
  }

  return new Response(document.content ?? "", {
    headers: {
      "cache-control": "private, no-store",
      "content-disposition": "inline",
      "content-security-policy": "sandbox",
      "content-type": "text/markdown; charset=utf-8",
      "x-content-type-options": "nosniff",
    },
  });
}
