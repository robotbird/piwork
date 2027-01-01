import type { UIMessage } from "ai";
import { z } from "zod";
import type { WebSearchData, WebSourceData } from "./search/protocol";

export const messageMetadataSchema = z.object({
  createdAt: z.string(),
  /** 用户消息的发送者；assistant/旧消息为 undefined。仅用于展示归属头像 */
  userId: z.string().optional(),
});

export type MessageMetadata = z.infer<typeof messageMetadataSchema>;

/**
 * Pi 主循环通过 data-tool-status 展示工具进度，不产生 tool-* 消息部件；
 * 旧模板的工具（createDocument / getWeather / …）已随编辑器下线。
 */
export type ChatTools = never;

export type WaitingStatusData = {
  phase: "waiting" | "still-waiting" | "health" | "thinking";
  message: string;
  modelId: string;
  modelName: string;
};

export type ToolStatusData = {
  detail?: string;
  phase: "start" | "end";
  toolName: string;
  message: string;
  isError?: boolean;
};

export type DeliveredFileData = {
  filename: string;
  contentType: string;
  url: string;
  downloadUrl?: string;
};

export type CustomUIDataTypes = {
  "chat-title": string;
  "waiting-status": WaitingStatusData;
  "tool-status": ToolStatusData;
  "delivered-file": DeliveredFileData;
  /** Rich source card for web search results: favicon/domain/title/snippet */
  "web-source": WebSourceData;
  "web-search": WebSearchData;
  /** (runId, seq) 游标：transient 直传，客户端存内存 ref 供断线重连 */
  "runtime-cursor": RuntimeCursorData;
  "reasoning-timing": ReasoningTimingData;
};

export type RuntimeCursorData = {
  runId: string;
  seq: number;
};

/**
 * reasoning 块的服务端起止时刻（epoch ms，取自 message.delta 的 at）：
 * transient 直传，客户端据此展示思考总耗时与每步耗时——断线重连/重放时
 * 到达时刻失真，服务端时刻仍准确。
 */
export type ReasoningTimingData = {
  messageId?: string;
  id: string;
  phase: "start" | "end";
  at: number;
};

export type ChatMessage = UIMessage<
  MessageMetadata,
  CustomUIDataTypes,
  ChatTools
>;

/** 分享协作的参与者投影（不含 email 等联系方式），用于头像/名字展示 */
export type ChatParticipantInfo = {
  image: string | null;
  joinedAt: string;
  name: string | null;
  role: "owner" | "collaborator";
  title: string | null;
  userId: string;
};

export type ChatMyRole = "owner" | "collaborator" | null;

export type Attachment = {
  name: string;
  url: string;
  contentType: string;
};
