import type { Api, Message, Model } from "@earendil-works/pi-ai";
import type { Skill } from "@earendil-works/pi-coding-agent";
import type { ImageGenerationGrant } from "@/lib/ai/image-routing";
import type { RuntimeTool } from "./tools";

/**
 * RuntimeSpec：平台对一次 Agent Runtime 执行的完整声明（v2.0 §5.1）。
 * Step 1 形态：model/historyMessages/tools 暂保留 pi 原生类型——seam 在服务端内部；
 * 运行宿主内部继续保留这些类型；跨进程/持久化边界使用独立的 RunDescriptor，
 * 不向本类型继续添加附件字节或跨进程工具闭包（企业 MVP 方案 §2.1）。
 */
export type ProjectSourceReference = {
  sourceId: string;
  sha256: string;
  bytes: number;
};

/** Host-only references, not attachment bytes, callbacks or a Worker DTO. */
export type ProjectSourcesGrant = {
  userId: string;
  projectId: string;
  sources: ProjectSourceReference[];
};

/**
 * Image generation grant for one run, assembled by the chat route from the
 * user's role-scoped catalog. Never accepted from request JSON. Absent = no
 * image_gen tool. `pinnedModelId` comes only from the chat model picker.
 */
export type { ImageGenerationGrant } from "@/lib/ai/image-routing";

export type RuntimeSpec = {
  projectSources?: ProjectSourcesGrant;
  /** Sandbox Host Tools Bridge context. The route supplies only the
   * message-level idempotency key; RunManager binds the authenticated
   * RunStartInput.userId (single source of truth) before backend.open, and
   * SandboxRpc mints the token hostTools scope from both. Never accepted
   * from request JSON; in-process backends execute spec.tools closures
   * directly and ignore this field. */
  hostTools?: {
    idempotencyKey: string;
    userId?: string;
  };
  /** Assigned by RunManager; shared with sandbox registry and inference audit. */
  runId?: string;
  /** 关联聊天；Step 2 起映射 AgentRun，Step 1 仅透传 */
  chatId: string;
  /** 聊天执行工作区；null = 关闭执行类工具（backend 派生 cwd 与 noTools builtin） */
  workspaceDir: string | null;
  // TODO(Step 3): RPC 序列化边界上换中性模型引用
  model: Model<Api>;
  /** 虚拟模型（图像生成）选中时的编排物理模型（Pi virtual model route 目标） */
  virtualOrchestrator?: Model<Api>;
  /** 虚拟模型 Auto 的分档候选（fast 恒有；quality 可选） */
  autoVirtualRouting?: {
    fast: Model<Api>;
    quality?: Model<Api>;
  };
  /**
   * Image generation for this run. Backends inject image_gen only when the
   * grant exists and the run has a bound hostTools.userId; a pinned model that
   * cannot be served fails the run before it starts.
   */
  imageGeneration?: ImageGenerationGrant;
  /** 基础系统提示（替换 pi 默认 persona） */
  systemPrompt: string;
  /** 追加在会话系统提示之后的段落（skills 段 + 执行段） */
  appendSystemPrompt: string[];
  /** 既有对话（有损重建的文本消息） */
  historyMessages: Message[];
  /** 平台侧工具（技能工具，以及按运行绑定的 platform_web_search）；
   * deliver_file 由 backend 按 workspaceDir 注入 */
  tools: RuntimeTool[];
  /** Host-assembled enabled catalog references, never request JSON/Worker DTO.
   * SandboxRpc snapshots these managed directories before starting remote Pi. */
  skills?: Skill[];
  /**
   * 本次运行申请的 egress FQDN 白名单（spec §6 Phase 4）。只能收紧：
   * backend 与装配基线取交集，申请超出基线的条目被丢弃；未设置 = 基线
   * （proxy 主机 + 装配级附加）。沙箱默认拒绝一切其余出站。
   */
  egress?: { allowFqdns: string[] };
};
