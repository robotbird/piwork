"use client";

import type { UseChatHelpers } from "@ai-sdk/react";
import { useEffect } from "react";
import type { ChatMessage } from "@/lib/types";

export type UseAutoResumeParams = {
  autoResume: boolean;
  resumeStream: UseChatHelpers<ChatMessage>["resumeStream"];
};

export function useAutoResume({
  autoResume,
  resumeStream,
}: UseAutoResumeParams) {
  useEffect(() => {
    if (!autoResume) {
      return;
    }

    // 无条件尝试 resume（v2.0 Step 2）：run 活跃 → 重放续流；已终态/无 run
    // → 服务端 204 静默 no-op（顺带兜底终态落库与客户端加载的竞态）。
    resumeStream();
  }, [autoResume, resumeStream]);
}
