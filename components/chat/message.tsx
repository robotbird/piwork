"use client";

import type { UseChatHelpers } from "@ai-sdk/react";
import { useCallback } from "react";
import { useActiveChat } from "@/hooks/use-active-chat";
import { useArtifactPanel } from "@/hooks/use-artifact";
import { isChatFileUrl } from "@/lib/ai/attachment-types";
import {
  documentRefFromLegacyToolPart,
  type FileRef,
  fileRefFromUrl,
} from "@/lib/artifact-viewers/source";
import { formatToolStatus } from "@/lib/chat/tool-status";
import type { Vote } from "@/lib/db/schema";
import type { ChatMessage } from "@/lib/types";
import { cn, sanitizeText } from "@/lib/utils";
import { MessageContent, MessageResponse } from "../ai-elements/message";
import { Shimmer } from "../ai-elements/shimmer";
import { usePreferences } from "../preferences-provider";
import { useDataStream } from "./data-stream-provider";
import { MessageActions } from "./message-actions";
import {
  MessageReasoning,
  type ReasoningPartWithTiming,
} from "./message-reasoning";
import { MessageSources } from "./message-sources";
import { MessageWebSearch } from "./message-web-search";
import { PreviewAttachment } from "./preview-attachment";
import { TextAttachmentPreview } from "./text-attachment-preview";
import { UserAvatar } from "./user-avatar";

function WaitingText() {
  const { t } = usePreferences();
  const { waitingStatus } = useDataStream();
  const waitingText = waitingStatus?.message ?? t("chat.waiting");

  return (
    <div className="flex min-h-6 min-w-0 items-center text-[15px] leading-6">
      <Shimmer
        as="span"
        className="font-medium whitespace-normal break-words"
        duration={1}
      >
        {waitingText}
      </Shimmer>
    </div>
  );
}

// 工具执行进度（如“正在执行命令: python3 …”），仅流式期间展示。
function ToolStatusText() {
  const { t } = usePreferences();
  const { toolStatus } = useDataStream();
  if (!toolStatus) {
    return null;
  }
  // The search outcome part replaces the finished status line; any other
  // tool keeps its regular status text.
  if (
    toolStatus.phase === "end" &&
    toolStatus.toolName === "platform_web_search"
  ) {
    return null;
  }

  return (
    <div className="flex min-w-0 items-center gap-1.5 text-[13px] leading-5 text-muted-foreground">
      <Shimmer
        as="span"
        className="font-medium whitespace-normal break-words"
        duration={1}
      >
        {formatToolStatus(
          toolStatus.phase,
          toolStatus.toolName,
          undefined,
          Boolean(toolStatus.isError),
          t,
          toolStatus.detail
        )}
      </Shimmer>
    </div>
  );
}

type DeliveredFile = {
  contentType: string;
  downloadUrl?: string;
  filename: string;
  url: string;
};

/** 助手交付文件卡片：主体打开预览，角标下载 */
function DeliveredFileCard({
  downloadHref,
  file,
  messageId,
}: {
  downloadHref: string;
  file: DeliveredFile;
  messageId: string;
}) {
  const { open } = useArtifactPanel();
  const ref = fileRefFromUrl(file.url);
  const handleOpen = useCallback(() => {
    if (ref) {
      open({
        contentType: file.contentType,
        downloadUrl: downloadHref,
        filename: file.filename,
        messageId,
        ref,
      });
    }
  }, [downloadHref, file, messageId, open, ref]);
  return (
    <div className="flex flex-row gap-2">
      <PreviewAttachment
        attachment={{
          contentType: file.contentType,
          name: file.filename,
          url: file.url,
        }}
        downloadHref={downloadHref}
        onOpen={ref ? handleOpen : undefined}
      />
    </div>
  );
}

/** 用户已发送附件卡片（输入框内待发送附件不走这里） */
function SentAttachmentCard({
  attachment,
  messageId,
}: {
  attachment: { filename?: string; mediaType: string; url: string };
  messageId: string;
}) {
  const { open } = useArtifactPanel();
  const ref = fileRefFromUrl(attachment.url);
  const name =
    attachment.filename ??
    decodeURIComponent(attachment.url.split("/").pop() ?? "file");
  const handleOpen = useCallback(() => {
    if (ref) {
      open({
        contentType: attachment.mediaType,
        filename: name,
        messageId,
        ref,
      });
    }
  }, [attachment.mediaType, messageId, name, open, ref]);
  return (
    <PreviewAttachment
      attachment={{
        contentType: attachment.mediaType,
        name,
        url: attachment.url,
      }}
      onOpen={ref ? handleOpen : undefined}
    />
  );
}

/** 历史 tool-createDocument 部件：只读文件卡（最新保存版本） */
function LegacyDocumentCard({ name, ref }: { name: string; ref: FileRef }) {
  const { open } = useArtifactPanel();
  const handleOpen = useCallback(
    () => open({ contentType: "text/markdown", filename: name, ref }),
    [name, open, ref]
  );
  return (
    <div className="flex flex-row gap-2">
      <PreviewAttachment
        attachment={{
          contentType: "text/markdown",
          name,
          url: `${process.env.NEXT_PUBLIC_BASE_PATH ?? ""}/api/document?id=${ref.id}`,
        }}
        onOpen={handleOpen}
      />
    </div>
  );
}

const PurePreviewMessage = ({
  chatId,
  message,
  vote,
  isLoading,
  setMessages: _setMessages,
  regenerate: _regenerate,
  isReadonly,
  requiresScrollPadding: _requiresScrollPadding,
  onEdit,
}: {
  addToolApprovalResponse: UseChatHelpers<ChatMessage>["addToolApprovalResponse"];
  chatId: string;
  message: ChatMessage;
  vote: Vote | undefined;
  isLoading: boolean;
  setMessages: UseChatHelpers<ChatMessage>["setMessages"];
  regenerate: UseChatHelpers<ChatMessage>["regenerate"];
  isReadonly: boolean;
  requiresScrollPadding: boolean;
  onEdit?: (message: ChatMessage) => void;
}) => {
  const { participants } = useActiveChat();

  // 协作对话（参与者 > 1）展示用户消息归属：按消息 userId 匹配参与者，
  // 旧消息/无归属回退为对话所有者。单人对话不渲染，保持现状。
  const showAttribution = message.role === "user" && participants.length > 1;
  const author = showAttribution
    ? (participants.find(
        (participant) => participant.userId === message.metadata?.userId
      ) ?? participants.find((participant) => participant.role === "owner"))
    : undefined;

  const attachmentsFromMessage = message.parts.filter(
    (part) => part.type === "file"
  );

  useDataStream();

  const isUser = message.role === "user";
  const isAssistant = message.role === "assistant";

  // 思考过程：reasoning part 不在 parts 循环里逐个渲染，聚合到消息顶部的
  // 折叠面板（总用时 + 每步耗时）
  const reasoningParts = isAssistant
    ? (message.parts.filter(
        (part) => part.type === "reasoning"
      ) as ReasoningPartWithTiming[])
    : [];
  const reasoningPanel =
    reasoningParts.length > 0 ? (
      <MessageReasoning
        isStreaming={isLoading}
        key={`reasoning-${message.id}`}
        messageId={message.id}
        parts={reasoningParts}
      />
    ) : null;

  const hasAnyContent = message.parts?.some(
    (part) =>
      (part.type === "text" && part.text?.trim().length > 0) ||
      part.type.startsWith("tool-") ||
      part.type === "data-delivered-file" ||
      part.type === "file" ||
      part.type === "source-url" ||
      part.type === "data-web-source" ||
      part.type === "data-web-search"
  );
  const isThinking = isAssistant && isLoading && !hasAnyContent;

  const attachments = attachmentsFromMessage.length > 0 && (
    <div
      className="flex w-full flex-col items-end gap-2"
      data-testid={"message-attachments"}
    >
      <div className="flex flex-row justify-end gap-2">
        {attachmentsFromMessage.map((attachment) => (
          <SentAttachmentCard
            attachment={attachment}
            key={attachment.url}
            messageId={message.id}
          />
        ))}
      </div>
      {attachmentsFromMessage
        .filter((attachment) => attachment.mediaType === "text/plain")
        .map((attachment) => (
          <TextAttachmentPreview
            align="right"
            attachment={{
              contentType: attachment.mediaType,
              name:
                attachment.filename ??
                decodeURIComponent(attachment.url.split("/").pop() ?? "file"),
              url: attachment.url,
            }}
            key={`preview-${attachment.url}`}
          />
        ))}
    </div>
  );

  const parts = message.parts?.map((part, index) => {
    const { type } = part;
    const key = `message-${message.id}-part-${index}`;

    if (type === "reasoning") {
      // 已由顶部 MessageReasoning 面板聚合展示
      return null;
    }

    if (type === "data-web-search") {
      return <MessageWebSearch key={part.data.toolCallId} search={part.data} />;
    }

    if (type === "text") {
      return (
        <MessageContent
          className={cn("text-[15px] leading-6", {
            "w-fit max-w-[70%] overflow-hidden break-words rounded-[20px] rounded-br-lg border border-transparent bg-[var(--chat-accent-soft)] px-4 py-2.5 shadow-none":
              message.role === "user",
          })}
          data-testid="message-content"
          key={key}
        >
          <MessageResponse>{sanitizeText(part.text)}</MessageResponse>
        </MessageContent>
      );
    }

    // 历史 tool-createDocument / tool-updateDocument 部件：旧编辑器已下线，
    // 以只读文件卡呈现最新保存版本（设计文档 §7 兼容）。
    if (type === "tool-createDocument" || type === "tool-updateDocument") {
      const output = part.output as
        | { id?: unknown; title?: unknown }
        | undefined;
      const ref = documentRefFromLegacyToolPart(output?.id);
      if (!ref || !("state" in part) || part.state !== "output-available") {
        return null;
      }
      const name =
        typeof output?.title === "string" ? output.title : "document";
      return <LegacyDocumentCard key={key} name={name} ref={ref} />;
    }

    if (type === "data-delivered-file") {
      const file = part.data;
      const downloadHref = isChatFileUrl(file.url)
        ? `${file.url}?download=1`
        : (file.downloadUrl ?? file.url);
      return (
        <DeliveredFileCard
          downloadHref={downloadHref}
          file={file}
          key={key}
          messageId={message.id}
        />
      );
    }

    return null;
  });

  const actions = !isReadonly && (
    <MessageActions
      chatId={chatId}
      isLoading={isLoading}
      key={`action-${message.id}`}
      message={message}
      onEdit={onEdit ? () => onEdit(message) : undefined}
      vote={vote}
    />
  );

  const content = isThinking ? (
    <>
      {reasoningPanel ?? <WaitingText />}
      <ToolStatusText />
    </>
  ) : (
    <>
      {attachments}
      {reasoningPanel}
      {parts}
      {isAssistant ? <MessageSources message={message} /> : null}
      {isAssistant && isLoading ? <ToolStatusText /> : null}
      {actions}
    </>
  );

  return (
    <div
      className={cn(
        "group/message w-full",
        !isAssistant && "animate-[fade-up_0.25s_cubic-bezier(0.22,1,0.36,1)]"
      )}
      data-role={message.role}
      data-testid={`message-${message.role}`}
    >
      <div
        className={cn(
          isUser
            ? "flex flex-row items-start justify-end gap-2"
            : "flex items-start"
        )}
      >
        {isAssistant ? (
          <div className="flex min-w-0 flex-1 flex-col gap-3">{content}</div>
        ) : (
          <>
            {content}
            {author ? (
              <span className="mt-0.5 shrink-0" title={author.name ?? ""}>
                <UserAvatar image={author.image} name={author.name} size={24} />
              </span>
            ) : null}
          </>
        )}
      </div>
    </div>
  );
};

export const PreviewMessage = PurePreviewMessage;

export const ThinkingMessage = () => (
  <div
    className="group/message w-full"
    data-role="assistant"
    data-testid="message-assistant-loading"
  >
    <div className="flex items-start">
      <WaitingText />
    </div>
  </div>
);
