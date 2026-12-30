import "server-only";

import { mkdtemp, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import type { ToolCall } from "@earendil-works/pi-ai";
import { validateToolArguments } from "@earendil-works/pi-ai/utils/validation";
import type { RpcClientOptions } from "@earendil-works/pi-coding-agent";
import { RpcClient } from "@earendil-works/pi-coding-agent";
import { ImageGenError } from "@/lib/ai/image-routing";
import {
  createImageGenTool,
  type ImageGenToolOptions,
} from "@/lib/ai/image-tools";
import {
  buildSandboxModelsJson,
  type HostTool,
  HostToolsError,
  RUN_TOKEN_ENV,
  type RunHostToolsGrant,
  sandboxModelEntryFromModel,
} from "../../inference-proxy";
import type {
  RuntimeBackend,
  RuntimeEvent,
  RuntimeSession,
  RuntimeSpec,
} from "../../protocol";
import type {
  SandboxHandle,
  SandboxProvider,
  SandboxReleasePolicy,
  SandboxSpec,
} from "../../sandbox";
import { startSandboxBridge } from "../../sandbox/bridge/pump";
import { startSandboxRenewalLoop } from "../../sandbox/leasing";
import {
  DEFAULT_SANDBOX_RESOURCE,
  type SandboxResourcePolicy,
  sandboxResourceSchema,
} from "../../sandbox/resource-policy";
import { AsyncEventQueue } from "../event-queue";
import { LocalRpcRuntimeSession } from "../local-rpc/backend";
import { buildRpcClientOptions, seedSessionFile } from "../local-rpc/spawn";
import {
  type ArtifactArchive,
  type ArtifactStore,
  createArtifactGateway,
} from "./artifact-gateway";
import {
  DELIVER_FILE_EXTENSION_PATH,
  deliverFileExtensionSource,
} from "./deliver-file-extension";
import {
  HOST_TOOLS_BRIDGEABLE,
  HOST_TOOLS_EXTENSION_PATH,
  type HostToolsBridgeName,
  hostToolsExtensionSource,
} from "./host-tools-extension";
import {
  installProjectDocuments,
  type ProjectDocumentLoader,
} from "./project-sources";
import {
  installSandboxSkills,
  sandboxSkillsPrompt,
  snapshotSandboxSkills,
} from "./skills";

/**
 * SandboxRpcBackend（spec §6 Phase 2，spawn 策略 B）：与 LocalRpcBackend
 * 同一 RuntimeSession 语义（LocalRpcRuntimeSession 复用，事件规范化、终态
 * 推导、watchdog 零改动），差异只在进程拓扑——官方 RpcClient 的 cliPath 指
 * 向 bridge shim，shim 经 UDS 泵连 SandboxChannel，在沙箱内起官方 pi
 * `--mode rpc`。seeding 仍走官方 SessionManager 本地落盘再上传
 * workspace（--session 给沙箱内绝对路径；缺失文件合法，空历史即此形态）。
 *
 * fail-closed（spec §7.3）：provider.acquire 失败原样抛 SandboxUnavailableError，
 * run 直接 failed，绝不回退 in-process。
 */

export type SandboxRpcBackendOptions = {
  /** Trusted host loader performs fresh run/chat/project authorization. */
  projectDocuments?: ProjectDocumentLoader;
  provider: SandboxProvider;
  /**
   * 沙箱内 pi 进程 env 覆盖（如 PIWORK_FAUX_SCRIPT）。宿主 env 不透传；
   * 平台密钥注入由 Phase 4 Inference Proxy 解决。
   */
  env?: Record<string, string>;
  /**
   * --extension 列表：以「沙箱内视角路径」给出（与 LocalRpcBackend 的宿主
   * 路径语义不同）。测试底座与宿主同机时可传宿主路径；真实容器底座须先
   * 上传扩展再把 workspace 相对路径换算成沙箱内绝对路径。
   */
  extensions?: string[];
  image?: string;
  ttlSeconds?: number;
  /** Trusted host callback, sampled once before mint/acquire. */
  resourcePolicy?: () => Promise<SandboxResourcePolicy>;
  /** Trusted managed skill root override; not a model/client path. */
  skillsRoot?: string;
  /** Explicit portable collector for non-Linux unit tests only. */
  allowNonLinuxSkillReadForTests?: boolean;
  /** 会话关闭后的沙箱处置；默认 kill（spec §11 D-6），keep 供 chat 级复用 */
  releasePolicy?: SandboxReleasePolicy;
  /**
   * 沙箱内 pi cli 绝对路径（必填）。官方分发形态是「已安装的完整包」：
   * dist/bundle 运行时仍从周边 node_modules 解析 jiti（TS 扩展装载器）等
   * 依赖，单拷 bundle 树不是合法分发（实测扩展装载即失败）。同机测试底座
   * 传 resolveDefaultCliPath()；容器底座由镜像预装完整 pi（spec P3 Step 6）。
   */
  remoteCliPath: string;
  /**
   * Artifact Gateway 归档回调（生产为 registerGeneratedFile；缺省跳过）。
   * deliver_file 出站走 workspace outbox + 宿主收割（沙箱内无法直呼控制面）。
   */
  archiveFile?: ArtifactArchive;
  /** Artifact Gateway 出站存储（默认平台私有存储；测试注入替身） */
  store?: ArtifactStore;
  /**
   * Inference Proxy 装配（spec §6 Phase 4，v2.0 §7.2）：缺省 = 无模型
   * 通道（deny-all，行为同 Phase 2/3）；配置后按 run 签发短期 token、
   * 生成沙箱 agentDir models.json（pi-messages provider + `${ENV}` 模板）
   * 并把 egress 收紧为「proxy 主机 + 基线 ∩ RuntimeSpec 申请」。
   */
  inference?: SandboxInferenceOptions;
  /**
   * Test seam for the image channel (faux catalog / generator / reference
   * reader). Production uses the real Tongyi setup resolved by the tool.
   */
  imageGen?: Pick<
    ImageGenToolOptions,
    "authorize" | "generate" | "getSetup" | "readReference"
  >;
};

export type SandboxInferenceOptions = {
  registerImageTool?: (runId: string, tool: HostTool) => void;
  /** 沙箱视角可达的 proxy 地址（如 http://host.docker.internal:3210） */
  proxyUrl: string;
  /** 装配级附加 FQDN 基线（管理员控制；proxy 主机恒在基线内） */
  baselineFqdns?: readonly string[];
  /** 按 run 签发 token（InferenceProxyServer 侧 token registry 的入口） */
  mintRunToken: (request: {
    runId: string;
    chatId: string;
    grants: readonly { provider: string; model: string }[];
    /** Sandbox Host Tools Bridge scope (phase 1: create_scheduled_task) */
    hostTools?: RunHostToolsGrant;
  }) => string | Promise<string>;
  /** run 关闭/失败时撤销该 run 的 token（幂等） */
  revokeRunTokens: (runId: string) => void | Promise<void>;
};

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** Upper bound for one generated-image workspace copy (PNG/JPEG/WebP). */
const MAX_IMAGE_COPY_BYTES = 20 * 1024 * 1024;

/**
 * egress 派生（spec §6 Phase 4：默认拒绝 + 只能收紧）。基线 = proxy 主机
 * + 装配级附加；RuntimeSpec 申请与基线取交集（超出基线的申请被丢弃，
 * 不能借 spec 扩面）。proxy 主机恒在结果内——模型通道是运行必需的
 * 平台设施，不属于 run 可裁剪范围。
 */
export function deriveSandboxEgress(
  inference: SandboxInferenceOptions | undefined,
  requested: RuntimeSpec["egress"]
): SandboxSpec["egress"] {
  if (!inference) {
    return { mode: "deny-all" };
  }
  const proxyHost = proxyHostOf(inference.proxyUrl);
  const baseline = new Set<string>(
    [proxyHost, ...(inference.baselineFqdns ?? [])].filter(Boolean)
  );
  if (!requested) {
    return { fqdns: [...baseline], mode: "allowlist" };
  }
  const fqdns = [proxyHost];
  for (const fqdn of requested.allowFqdns) {
    if (baseline.has(fqdn) && !fqdns.includes(fqdn)) {
      fqdns.push(fqdn);
    }
  }
  return { fqdns, mode: "allowlist" };
}

function proxyHostOf(proxyUrl: string): string {
  try {
    return new URL(proxyUrl).hostname;
  } catch (error) {
    throw new Error(
      `runtime:sandbox:bad-config:inference.proxyUrl:${proxyUrl}（需为合法绝对 URL）`,
      { cause: error }
    );
  }
}

/**
 * 镜像 rpc-client.js:29-39 的 argv 顺序（cliPath --mode rpc [--provider]
 * [--model] ...args）构造沙箱内命令行。顺序与官方 spawn 保持一致，避免
 * 依赖 pi CLI 对 flag 顺序的任何隐含假设。
 */
export function buildSandboxAgentArgv(
  options: Pick<RpcClientOptions, "provider" | "model" | "args">,
  remoteCli: string
): string[] {
  const argv = ["node", remoteCli, "--mode", "rpc"];
  if (options.provider) {
    argv.push("--provider", options.provider);
  }
  if (options.model) {
    argv.push("--model", options.model);
  }
  argv.push(...(options.args ?? []));
  return argv;
}

export class SandboxRpcBackend implements RuntimeBackend {
  private readonly options: SandboxRpcBackendOptions;

  constructor(options: SandboxRpcBackendOptions) {
    this.options = options;
  }

  async open(spec: RuntimeSpec): Promise<RuntimeSession> {
    if (
      spec.projectSources &&
      (!this.options.projectDocuments || !spec.workspaceDir)
    ) {
      throw new Error("runtime:project-documents:sandbox-rpc-loader-required");
    }
    // Sandbox Host Tools Bridge (phases 1+2): closure tools that cannot cross
    // the process boundary are mapped by name to an explicit sandbox-side
    // extension; identity/scopes ride the run token. See host-tools-extension.
    // platform_web_search is executed on the host by the unified search
    // gateway; the sandbox only holds the run token.
    const bridgedTools: HostToolsBridgeName[] = [
      ...new Set(
        spec.tools
          .map((tool) => tool.name)
          .filter((name): name is Exclude<HostToolsBridgeName, "image_gen"> =>
            HOST_TOOLS_BRIDGEABLE.has(
              name as Exclude<HostToolsBridgeName, "image_gen">
            )
          )
      ),
    ];
    const { inference } = this.options;
    // image_gen is optional for Auto and plain chat: a missing bridge or
    // actor only removes the tool. A picker-locked image model must be
    // servable, otherwise the run fails before it starts (never downgrades).
    const imageGrant = spec.imageGeneration;
    const imageScope = imageGrant
      ? this.resolveHostToolsScope(spec, [...bridgedTools, "image_gen"])
      : undefined;
    const imageToolActive = Boolean(
      imageGrant && imageScope && inference?.registerImageTool
    );
    if (imageGrant?.pinnedModelId && !imageToolActive) {
      throw new Error("runtime:sandbox:image-generation-bridge-unavailable");
    }
    if (imageToolActive) {
      bridgedTools.push("image_gen");
    }
    const hostToolsScope = this.resolveHostToolsScope(spec, bridgedTools);
    const resource = sandboxResourceSchema.parse(
      this.options.resourcePolicy
        ? await this.options.resourcePolicy()
        : DEFAULT_SANDBOX_RESOURCE
    );
    const skillSnapshots = spec.workspaceDir
      ? await snapshotSandboxSkills(spec.skills ?? [], {
          allowNonLinuxForTests: this.options.allowNonLinuxSkillReadForTests,
          collectorImage: this.options.image,
          root: this.options.skillsRoot,
        })
      : [];
    const queue = new AsyncEventQueue<RuntimeEvent>();
    const runId = spec.runId ?? globalThis.crypto.randomUUID();
    // token 先于沙箱签发：mint 失败（如 run 未授权模型）直接失败，不留
    // 无凭据沙箱；真实 provider 凭据永不进沙箱（proxy 侧独占）
    const runToken = inference
      ? await inference.mintRunToken({
          chatId: spec.chatId,
          grants: [{ model: spec.model.id, provider: spec.model.provider }],
          ...(hostToolsScope ? { hostTools: hostToolsScope } : {}),
          runId,
        })
      : undefined;
    const sandboxSpec: SandboxSpec = {
      chatId: spec.chatId,
      egress: deriveSandboxEgress(inference, spec.egress),
      image: this.options.image ?? "pi-runtime:dev",
      metadata: { "piwork.io/run-id": runId },
      resource,
      runId,
      ttlSeconds: this.options.ttlSeconds ?? 3600,
      workspaceVolume: { source: spec.workspaceDir ?? "ephemeral" },
    };
    // fail-closed：acquire 失败（SandboxUnavailableError）直接上抛，open 失败；
    // 已签发的 run token 必须随之撤销（不留给滑动过期兜底）
    let handle: SandboxHandle;
    try {
      handle = await this.options.provider.acquire(sandboxSpec);
    } catch (error) {
      if (inference) {
        await Promise.resolve(inference.revokeRunTokens(runId)).catch(
          () => undefined
        );
      }
      throw error;
    }
    const stopRenewal = startSandboxRenewalLoop(handle, sandboxSpec.ttlSeconds);
    const releasePolicy = this.options.releasePolicy ?? "kill";
    const remoteCli = this.options.remoteCliPath;
    try {
      const projectPrompt =
        spec.projectSources && this.options.projectDocuments
          ? await installProjectDocuments(
              handle,
              spec,
              this.options.projectDocuments,
              AbortSignal.timeout(120_000)
            )
          : "";
      // All skill files are materialized before the remote agent can execute.
      const skillPaths = await installSandboxSkills(handle, skillSnapshots);
      // seeding：官方 SessionManager 本地落盘 → 上传 workspace 绝对路径
      // （空历史不落盘：--session 给绝对路径时缺失文件合法，直接引用）
      const seedDir = await mkdtemp(path.join(tmpdir(), "piwork-sbx-seed-"));
      const localSessionFile = seedSessionFile(
        spec,
        seedDir,
        handle.workspaceRoot
      );
      const remoteSessionFile = path.posix.join(
        handle.workspaceRoot,
        "piwork/session.jsonl"
      );
      const sessionBytes = await readFile(localSessionFile).catch(() => null);
      if (sessionBytes) {
        await handle.writeFile("piwork/session.jsonl", sessionBytes);
      }
      const remoteAgentDir = path.posix.join(
        handle.workspaceRoot,
        "piwork/agentdir"
      );
      // 物化 agentDir（PI_CODING_AGENT_DIR 目标目录）
      await handle.writeFile("piwork/agentdir/.keep", new Uint8Array());
      // Inference Proxy：按 run 生成 models.json（官方 pi-messages provider +
      // `${PIWORK_RUN_TOKEN}` env 模板；pi 经 PI_CODING_AGENT_DIR 自动发现）
      if (runToken !== undefined && inference) {
        await handle.writeFile(
          "piwork/agentdir/models.json",
          new TextEncoder().encode(
            buildSandboxModelsJson({
              models: [sandboxModelEntryFromModel(spec.model)],
              proxyUrl: inference.proxyUrl,
            })
          )
        );
      }

      // Artifact Gateway 沙箱侧：有 workspace（执行工具开启）时物化
      // deliver_file extension，挂 --extension（沙箱内视角绝对路径）
      const extensions = [...(this.options.extensions ?? [])];
      if (spec.workspaceDir) {
        await handle.writeFile(
          DELIVER_FILE_EXTENSION_PATH,
          new TextEncoder().encode(deliverFileExtensionSource())
        );
        extensions.push(
          path.posix.join(handle.workspaceRoot, DELIVER_FILE_EXTENSION_PATH)
        );
      }
      // Host Tools Bridge 沙箱侧：闭包工具按名映射为显式扩展。缺配置时
      // 工具仍注册但以明确的"能力不可用"失败——聊天继续，不回退宿主执行。
      const sandboxFiles = handle.filesystem;
      const imageTool =
        imageGrant && imageToolActive
          ? await createImageGenTool({
              ...this.options.imageGen,
              grant: imageGrant,
              onDelivered: (file) =>
                queue.push({ file, type: "artifact.created" }),
              onStored: (file, size) =>
                this.options.archiveFile?.(spec.chatId, file, size) ??
                Promise.resolve(),
              runId,
              userId: spec.hostTools?.userId ?? "",
              // The sandbox workspace is remote: copies go through the
              // anchored filesystem seam, never a host path.
              ...(spec.workspaceDir && sandboxFiles
                ? {
                    writeWorkspace: (relativePath: string, bytes: Uint8Array) =>
                      sandboxFiles.writeAtomic({
                        content: bytes,
                        expectedSha256: null,
                        maxBytes: MAX_IMAGE_COPY_BYTES,
                        path: relativePath,
                      }),
                  }
                : {}),
            })
          : undefined;
      if (imageTool) {
        inference?.registerImageTool?.(runId, async ({ input, signal }) => {
          if (!input || typeof input !== "object" || Array.isArray(input)) {
            throw new HostToolsError(
              "invalid_input",
              "Invalid image generation input."
            );
          }
          // Only image_gen wraps params with the Pi tool call id (dedupe key).
          const { params, toolCallId } = input as {
            params?: unknown;
            toolCallId?: unknown;
          };
          if (
            typeof toolCallId !== "string" ||
            !toolCallId.trim() ||
            toolCallId.length > 200
          ) {
            throw new HostToolsError(
              "invalid_input",
              "Invalid image generation call."
            );
          }
          let parsed: unknown;
          try {
            parsed = validateToolArguments(imageTool, {
              arguments: (params ?? {}) as ToolCall["arguments"],
              id: toolCallId,
              name: imageTool.name,
              type: "toolCall",
            });
          } catch (error) {
            // biome-ignore lint/style/useErrorCause: HostToolsError receives ErrorOptions as its third argument.
            throw new HostToolsError(
              "invalid_input",
              "Invalid image generation input.",
              { cause: error }
            );
          }
          try {
            const result = await imageTool.execute(toolCallId, parsed, signal);
            return {
              content: result.content.filter((block) => block.type === "text"),
              details: result.details,
            };
          } catch (error) {
            if (error instanceof ImageGenError) {
              // biome-ignore lint/style/useErrorCause: HostToolsError receives ErrorOptions as its third argument.
              throw new HostToolsError(
                error.code === "invalid_input"
                  ? "invalid_input"
                  : error.code === "aborted"
                    ? "aborted"
                    : "task_failed",
                error.message,
                { cause: error }
              );
            }
            throw error;
          }
        });
      }
      if (bridgedTools.length > 0 || imageTool) {
        const hostToolsReachable = Boolean(hostToolsScope && inference);
        const unavailableReason = hostToolsReachable
          ? undefined
          : inference
            ? "本次会话未装配宿主工具上下文，宿主代执行的技能（如创建定时任务、联网搜索）当前不可用；请如实告知用户。"
            : "当前部署未启用推理代理（PIWORK_INFERENCE_URL），沙箱宿主工具桥不可用，宿主代执行的技能（如创建定时任务、联网搜索）无法使用；请如实告知用户。";
        if (unavailableReason) {
          console.warn(
            "[sandbox-rpc] host tools bridge unavailable; tools will report honestly:",
            {
              bridgedTools,
              chatId: spec.chatId,
              hasScope: Boolean(hostToolsScope),
            }
          );
        }
        await handle.writeFile(
          HOST_TOOLS_EXTENSION_PATH,
          new TextEncoder().encode(
            hostToolsExtensionSource({
              tools: bridgedTools,
              ...(imageTool
                ? {
                    imageTool: {
                      description: imageTool.description,
                      label: imageTool.label,
                      name: imageTool.name,
                      parameters: imageTool.parameters,
                    },
                  }
                : {}),
              ...(unavailableReason ? { unavailableReason } : {}),
            })
          )
        );
        extensions.push(
          path.posix.join(handle.workspaceRoot, HOST_TOOLS_EXTENSION_PATH)
        );
      }

      // args 复用 LocalRpc 派生（--session/--system-prompt/extensions 等
      // 引用沙箱内路径）；derived.env/cwd 属宿主侧，不进沙箱
      const derived = buildRpcClientOptions(
        {
          ...spec,
          appendSystemPrompt: [
            ...sandboxSkillsPrompt(spec, handle.workspaceRoot),
            ...(projectPrompt ? [projectPrompt] : []),
          ],
        },
        {
          agentDir: "unused",
          sessionDir: "unused",
          sessionFile: remoteSessionFile,
        },
        // 这里只派生 argv，实际宿主 spawn 用下方 bridge.shimPath。
        // 显式给出远端 CLI，避免无意义地解析宿主包入口（Turbopack
        // 不提供 import.meta.resolve，会在创建沙箱后使 open 中断）。
        { cliPath: remoteCli, extensions }
      );

      derived.args = [
        ...(derived.args ?? []),
        "--no-approve",
        "--no-extensions",
        "--no-skills",
        "--no-context-files",
        "--no-prompt-templates",
        ...skillPaths.flatMap((file) => ["--skill", file]),
      ];
      const bridge = await startSandboxBridge(handle, {
        argv: buildSandboxAgentArgv(derived, remoteCli),
        cwd: handle.workspaceRoot,
        // 沙箱内 env：最小集 + agentDir + run token + 测试/调用方覆盖；
        // 宿主 env 不透传（run token 是沙箱拿到的唯一模型凭据）
        env: {
          PI_CODING_AGENT_DIR: remoteAgentDir,
          PI_OFFLINE: "1",
          ...(runToken === undefined ? {} : { [RUN_TOKEN_ENV]: runToken }),
          ...(hostToolsScope && inference
            ? { PIWORK_HOST_TOOLS_URL: inference.proxyUrl }
            : {}),
          ...(this.options.env ?? {}),
        },
      });
      try {
        const client = new RpcClient({
          args: derived.args,
          cliPath: bridge.shimPath,
          cwd: derived.cwd,
          env: bridge.shimEnv,
          model: derived.model,
          provider: derived.provider,
        });
        await client.start();
        // Artifact Gateway 宿主侧：收割沙箱 outbox → 出站/归档/artifact.created
        const gateway = createArtifactGateway({
          archiveFile: this.options.archiveFile,
          chatId: spec.chatId,
          queue,
          readFile: (file) => handle.readFile(file),
          store: this.options.store,
        });
        const unsubscribeGateway = client.onEvent(gateway.handleEvent);
        // close 顺序契约：preClose 在 super.close（client.stop + queue.end）
        // 之前——迟到的 artifact.created 必须落在仍开放的 queue 里；postClose
        // 在其后停桥释放沙箱（flush 时沙箱必须还活着，readFile 才能成）
        const preClose = async () => {
          unsubscribeGateway();
          await gateway.flush();
        };
        // 清理失败不吞错（A3/S3）：收集为单一错误上抛，由调用方（RunManager）
        // 独立记录到 AgentRun.cleanupError——settled 不再隐含清理成功；
        // 沙箱注册表行未销毁即后续 reaper 对账的输入
        const postClose = async () => {
          const cleanupFailures: string[] = [];
          stopRenewal();
          try {
            await bridge.stop();
          } catch (error) {
            cleanupFailures.push(`bridge stop: ${messageOf(error)}`);
          }
          try {
            await this.options.provider.release(handle, releasePolicy);
          } catch (error) {
            cleanupFailures.push(`sandbox release: ${messageOf(error)}`);
          }
          // run token 撤销（漏撤由滑动过期兜底，spec §6 Phase 4）
          if (inference) {
            try {
              await inference.revokeRunTokens(runId);
            } catch (error) {
              cleanupFailures.push(`token revoke: ${messageOf(error)}`);
            }
          }
          if (cleanupFailures.length > 0) {
            throw new Error(
              `sandbox cleanup failed: ${cleanupFailures.join("; ")}`
            );
          }
        };
        // 终态屏障（A1/S1）：agent_settled 后先排空收割并确认归档结果，
        // 失败时平台终态落 run.failed，最终消息不再静默丢失交付文件
        const terminalBarrier = async (): Promise<string | undefined> => {
          const { failures } = await gateway.drain();
          return failures.length > 0
            ? `artifact delivery failed (${failures.length}): ${failures.join("; ")}`
            : undefined;
        };
        return new SandboxRpcRuntimeSession(
          client,
          queue,
          preClose,
          postClose,
          terminalBarrier
        );
      } catch (error) {
        await bridge.stop();
        throw error;
      }
    } catch (error) {
      stopRenewal();
      let cleanupError: unknown;
      try {
        await this.options.provider.release(handle, "kill");
        if (spec.projectSources && (await handle.status()) !== "destroyed") {
          throw new Error("project document sandbox destruction unverified", {
            cause: error,
          });
        }
      } catch (failure) {
        cleanupError = failure;
      }
      if (inference) {
        await Promise.resolve(inference.revokeRunTokens(runId)).catch(
          () => undefined
        );
      }
      if (spec.projectSources && cleanupError) {
        // biome-ignore lint/style/useErrorCause: AggregateError retains both errors and the startup cause
        throw new AggregateError(
          [error, cleanupError],
          "runtime:project-documents:cleanup-failed",
          { cause: error }
        );
      }
      throw error;
    }
  }

  /**
   * Host Tools Bridge scope derivation. Identity/idempotency come from
   * spec.hostTools (userId bound by RunManager from the authenticated
   * RunStartInput; idempotencyKey from the route's user message id). A
   * half-bound context (key without userId) is an assembly bug and fails
   * closed; a missing context downgrades the tools to "unavailable" instead
   * of failing the whole chat.
   */
  private resolveHostToolsScope(
    spec: RuntimeSpec,
    bridgedTools: readonly HostToolsBridgeName[]
  ): RunHostToolsGrant | undefined {
    if (bridgedTools.length === 0) {
      return;
    }
    const context = spec.hostTools;
    if (!context) {
      return;
    }
    if (!context.userId) {
      throw new Error(
        "runtime:sandbox:host-tools:unbound-user（RunManager 必须在 backend.open 前绑定 RunStartInput.userId）"
      );
    }
    return {
      idempotencyKey: context.idempotencyKey,
      tools: [...bridgedTools],
      userId: context.userId,
    };
  }
}

export class SandboxRpcRuntimeSession extends LocalRpcRuntimeSession {
  private readonly preClose: () => Promise<void>;
  private readonly postClose: () => Promise<void>;
  /** 清理幂等：postClose 只执行一次（失败不重试，由对账路径处理） */
  private cleanupDone = false;

  constructor(
    client: RpcClient,
    queue: AsyncEventQueue<RuntimeEvent>,
    preClose: () => Promise<void>,
    postClose: () => Promise<void>,
    terminalBarrier?: () => Promise<string | undefined>
  ) {
    super(client, queue, terminalBarrier);
    this.preClose = preClose;
    this.postClose = postClose;
  }

  override async close(reason: string): Promise<void> {
    // 排空 Artifact Gateway 在 queue.end 与沙箱释放之间落地（见 open 内顺序契约）；
    // flush 是 close 兑底（诊断用途），失败不阻断关闭
    await this.preClose().catch(() => undefined);
    await super.close(reason);
    if (this.cleanupDone) {
      return;
    }
    this.cleanupDone = true;
    // 清理失败上抛（A3/S3）：调用方记录，settled 不隐含清理成功
    await this.postClose();
  }
}
