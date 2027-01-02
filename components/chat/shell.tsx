"use client";

import { usePathname } from "next/navigation";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useWindowSize } from "usehooks-ts";
import { usePreferences } from "@/components/preferences-provider";
import { useSidebar } from "@/components/ui/sidebar";
import { useActiveChat } from "@/hooks/use-active-chat";
import {
  ArtifactPanelProvider,
  useArtifactPanel,
  useArtifactPanelVisible,
  useEnterArtifactChat,
} from "@/hooks/use-artifact";
import { PANEL_WIDTH } from "@/lib/artifact-viewers/panel-state";
import type { Attachment, ChatMessage } from "@/lib/types";
import { cn } from "@/lib/utils";
import { ArtifactPanel } from "./artifact-panel";
import { ChatHeader } from "./chat-header";
import { Greeting } from "./greeting";
import { submitEditedMessage } from "./message-editor";
import {
  collectSources,
  MessageSourcesContext,
  MessageSourcesPanel,
} from "./message-sources";
import { Messages } from "./messages";
import { MultimodalInput } from "./multimodal-input";
import { PanelResizeHandle } from "./panel-resize-handle";

function ChatShellContent() {
  const { t } = usePreferences();
  const { isMobile } = useSidebar();
  const isArtifactVisible = useArtifactPanelVisible();
  const pathname = usePathname();
  const {
    chatId,
    messages,
    setMessages,
    sendMessage,
    status,
    stop,
    regenerate,
    addToolApprovalResponse,
    input,
    setInput,
    visibilityType,
    isReadonly,
    isLoading,
    votes,
    currentModelId,
    setCurrentModelId,
  } = useActiveChat();

  const [editingMessage, setEditingMessage] = useState<ChatMessage | null>(
    null
  );
  const [attachments, setAttachments] = useState<Attachment[]>([]);
  const [desktopSynced, setDesktopSynced] = useState(false);
  const [selectedSources, setSelectedSources] = useState<{
    chatId: string;
    messageId: string;
    trigger: HTMLButtonElement;
  } | null>(null);
  const sourcesSelection =
    selectedSources?.chatId === chatId ? selectedSources : null;
  const sourcesMessage = sourcesSelection
    ? messages.find((message) => message.id === sourcesSelection.messageId)
    : undefined;
  const sources = sourcesMessage ? collectSources(sourcesMessage.parts) : [];
  const activeMessageId = sources.length ? sourcesMessage?.id : undefined;
  const toggleSources = useCallback(
    (messageId: string, trigger: HTMLButtonElement) => {
      setSelectedSources((current) =>
        current?.chatId === chatId && current.messageId === messageId
          ? null
          : { chatId, messageId, trigger }
      );
    },
    [chatId]
  );
  const closeSources = useCallback(() => setSelectedSources(null), []);
  const sourcesContext = useMemo(
    () => ({ activeMessageId, toggleSources }),
    [activeMessageId, toggleSources]
  );
  const hasMessages = messages.length > 0;
  useEffect(() => {
    const controller = new AbortController();
    setDesktopSynced(false);
    if (hasMessages) {
      fetch(`/api/desktop/sync/${encodeURIComponent(chatId)}`, {
        headers: { "x-piwork-desktop": "1" },
        signal: controller.signal,
      })
        .then((response) => {
          if (!controller.signal.aborted) {
            setDesktopSynced(response.ok);
          }
        })
        .catch(() => {
          if (!controller.signal.aborted) {
            setDesktopSynced(false);
          }
        });
    }
    return () => controller.abort();
  }, [chatId, hasMessages]);
  useEnterArtifactChat(chatId);
  const {
    commitPanelWidth,
    endPanelResize,
    previewPanelWidth,
    resetPanelWidth,
    startPanelResize,
    state: panelState,
  } = useArtifactPanel();
  const { width: viewportWidth } = useWindowSize();
  // 面板宽度：用户拖拽过用其值，否则视口的 60%；窗口小于 768 时退回默认
  const panelWidthPx =
    panelState.panelWidth ??
    (viewportWidth > 0 ? Math.round(viewportWidth * 0.6) : PANEL_WIDTH.default);

  const conversationTitle = useMemo(() => {
    const firstUserMessage = messages.find(
      (message) => message.role === "user"
    );
    const text = firstUserMessage?.parts
      ?.filter((part) => part.type === "text")
      .map((part) => part.text)
      .join("")
      .trim();

    if (!text) {
      return t("chat.newChat");
    }

    return text.length > 28 ? `${text.slice(0, 28)}…` : text;
  }, [messages, t]);

  // stopRef（v2.0 Step 2 语义）：切走 chat 只断本地订阅（原 stop），run 在
  // 服务端继续；切回时 useAutoResume → resumeStream 从游标接上活流。
  const stopRef = useRef(stop);
  stopRef.current = stop;

  const prevChatIdRef = useRef(chatId);
  useEffect(() => {
    if (prevChatIdRef.current !== chatId) {
      prevChatIdRef.current = chatId;
      stopRef.current();
      setEditingMessage(null);
      setAttachments([]);
      setSelectedSources(null);
    }
  }, [chatId]);

  const handleEditMessage = useCallback(
    (msg: ChatMessage) => {
      const text = msg.parts
        ?.filter((p) => p.type === "text")
        .map((p) => p.text)
        .join("");
      setInput(text ?? "");
      setEditingMessage(msg);
    },
    [setInput]
  );

  const handleCancelEdit = useCallback(() => {
    setEditingMessage(null);
    setInput("");
  }, [setInput]);

  const handleSendEditedMessage = useCallback(async () => {
    if (!editingMessage) {
      return;
    }

    const msg = editingMessage;
    setEditingMessage(null);
    await submitEditedMessage({
      message: msg,
      regenerate,
      setMessages,
      text: input,
    });
    setInput("");
  }, [editingMessage, input, regenerate, setInput, setMessages]);

  // 项目列表/项目主页是独立页面（自带输入框与 Tab），不渲染聊天 Shell；
  // 项目内聊天页 /projects/:id/chat/:chatId 仍走标准聊天界面。
  const isProjectPageRoute =
    pathname === "/projects" ||
    (pathname.startsWith("/projects/") && !/\/chat\//.test(pathname));
  if (
    pathname === "/skills" ||
    pathname.startsWith("/documents") ||
    pathname === "/scheduled-tasks" ||
    isProjectPageRoute
  ) {
    return null;
  }

  return (
    <>
      <div className="openai-chat flex h-dvh w-full flex-row overflow-hidden">
        <div
          className={cn(
            "flex min-w-0 flex-1 flex-col bg-sidebar transition-[width] duration-300 ease-[cubic-bezier(0.32,0.72,0,1)]",
            !isArtifactVisible && "w-full"
          )}
        >
          <ChatHeader
            chatId={chatId}
            hasMessages={messages.length > 0}
            isReadonly={isReadonly}
            selectedVisibilityType={visibilityType}
            title={conversationTitle}
          />

          {desktopSynced ? (
            <p
              className="border-b px-4 py-2 text-center text-xs text-muted-foreground"
              role="note"
            >
              {t("chat.desktopSyncNotice")}
            </p>
          ) : null}
          <div className="relative flex min-h-0 flex-1 flex-col overflow-hidden bg-background">
            <MessageSourcesContext.Provider value={sourcesContext}>
              <Messages
                addToolApprovalResponse={addToolApprovalResponse}
                chatId={chatId}
                isArtifactVisible={isArtifactVisible}
                isReadonly={isReadonly}
                messages={messages}
                onEditMessage={handleEditMessage}
                regenerate={regenerate}
                selectedModelId={currentModelId}
                setMessages={setMessages}
                status={status}
                votes={votes}
              />
            </MessageSourcesContext.Provider>

            <div
              className={cn(
                // z-20：必须高于 Messages 的 z-10 层，避免被消息内容遮挡
                "z-20 mx-auto flex w-full flex-col items-center gap-2 bg-transparent px-4 md:px-8",
                messages.length === 0
                  ? "absolute max-w-[var(--chat-composer-max)]"
                  : "sticky bottom-0 max-w-[var(--chat-content-max)] pb-[max(16px,env(safe-area-inset-bottom))] md:pb-6"
              )}
              style={
                messages.length === 0
                  ? {
                      left: "50%",
                      top: "30%",
                      transform: "translateX(-50%)",
                    }
                  : undefined
              }
            >
              {messages.length === 0 && !isLoading && !isReadonly && (
                <Greeting />
              )}
              {!isReadonly && (
                <MultimodalInput
                  attachments={attachments}
                  chatId={chatId}
                  editingMessage={editingMessage}
                  input={input}
                  isLoading={isLoading}
                  messages={messages}
                  onCancelEdit={handleCancelEdit}
                  onModelChange={setCurrentModelId}
                  selectedModelId={currentModelId}
                  selectedVisibilityType={visibilityType}
                  sendMessage={
                    editingMessage ? handleSendEditedMessage : sendMessage
                  }
                  setAttachments={setAttachments}
                  setInput={setInput}
                  setMessages={setMessages}
                  status={status}
                  stop={stop}
                />
              )}
            </div>
          </div>
        </div>

        {!isMobile && !isProjectPageRoute ? (
          <>
            {isArtifactVisible && viewportWidth > 0 ? (
              <PanelResizeHandle
                onCommit={commitPanelWidth}
                onPreview={previewPanelWidth}
                onReset={resetPanelWidth}
                onResizeEnd={endPanelResize}
                onResizeStart={startPanelResize}
                panelWidth={panelWidthPx}
                viewportWidth={viewportWidth}
              />
            ) : null}
            <div
              className={cn(
                "shrink-0 overflow-hidden",
                // 拖拽中不做宽度过渡：否则视觉滞后于鼠标、boundingBox 读到过渡中间值
                !panelState.resizing &&
                  "transition-[width] duration-300 ease-[cubic-bezier(0.32,0.72,0,1)]"
              )}
              data-testid="artifact-panel-slot"
              style={{ width: isArtifactVisible ? panelWidthPx : 0 }}
            >
              <div className="h-dvh">
                <ArtifactPanel isMobile={false} />
              </div>
            </div>
          </>
        ) : null}
        {sourcesSelection && activeMessageId ? (
          <MessageSourcesPanel
            messageId={activeMessageId}
            onClose={closeSources}
            overlay={isMobile || isArtifactVisible}
            sources={sources}
            trigger={sourcesSelection.trigger}
          />
        ) : null}
      </div>

      {isMobile ? <ArtifactPanel isMobile /> : null}
    </>
  );
}

/** 面板状态以会话为作用域；Provider 包住整个聊天 Shell */
export function ChatShell() {
  return (
    <ArtifactPanelProvider>
      <ChatShellContent />
    </ArtifactPanelProvider>
  );
}
