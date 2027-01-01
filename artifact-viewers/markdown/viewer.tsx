"use client";

import type { ArtifactViewerProps } from "@piwork/artifact-viewer-sdk";
import { useCallback, useEffect, useRef } from "react";
import {
  MessageContent,
  MessageResponse,
} from "@/components/ai-elements/message";

/** Markdown 查看：复用聊天消息的 Streamdown 渲染。位置快照：{ scrollTop }。 */
export default function MarkdownViewer({
  content,
  initialView,
  onViewChange,
}: ArtifactViewerProps) {
  const scrollRef = useRef<HTMLDivElement>(null);
  const handleScroll = useCallback(
    (event: React.UIEvent<HTMLDivElement>) =>
      onViewChange({ scrollTop: Math.round(event.currentTarget.scrollTop) }),
    [onViewChange]
  );

  useEffect(() => {
    const top = initialView.scrollTop;
    const element = scrollRef.current;
    if (element && typeof top === "number") {
      requestAnimationFrame(() => element.scrollTo({ top }));
    }
  }, [initialView.scrollTop]);

  if (content.kind !== "text") {
    return null;
  }

  return (
    <div
      className="flex-1 overflow-y-auto"
      data-testid="artifact-viewer-markdown"
      onScroll={handleScroll}
      ref={scrollRef}
    >
      <MessageContent className="px-6 py-6 text-[15px] leading-7 md:px-10">
        <MessageResponse>{content.text}</MessageResponse>
      </MessageContent>
    </div>
  );
}
