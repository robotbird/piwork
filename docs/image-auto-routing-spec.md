# piwork 图片 Auto 路由与沙箱生图 · 实施规格 v1

状态：已实现（PR 1 与 PR 2 一并落地，本地单测通过；真实联调未执行）｜基线：`4e14495`，Pi `1.12.0`｜无数据库迁移

**目标：用户选 Auto 或支持工具的普通聊天模型，确认生图后，无论运行在进程内还是沙箱，都能调用同一个 `image_gen`。同一组授权、输入和偏好得到同一选模结果。没有合格模型就不发起付费请求。**

## 1. 范围与取舍

| 做 | 不做 |
| --- | --- |
| 收紧图片授权，统一 Auto、界面指定、工具指定三条路径 | 不重写聊天 Auto 的 fast/quality 分档，不引入分类模型 |
| 保留现有通义适配器，在宿主维护一张小型兼容表 | 不改插件 SDK，不做通用打分引擎、异步任务轮询或多供应商切换 |
| 复用现有文件库、宿主工具桥、私有归档与附件卡片 | 不同步整个沙箱工作区，不建素材表，不往模型上下文回填生成图片的 base64 |
| 限制单次运行的请求张数，防止同一工具调用重复提交 | 不新增账本、金额配额、统计页或跨进程的恰好一次保证 |

聊天 Auto 选**编排模型**，图片 Auto 选**出图模型**。前者可以调用工具，但不能直接把 `ImageModel` 当聊天目标。保留 `route → RunManager → RuntimeBackend → Pi AgentSession`；出图仍走 `image_gen → generateChatImage → piModels.generateImages → DashScope`。不启用 codemode，不在 HTTP 路由中直接生成图片。

依据：[Pi 图像模型](https://pi.dev/docs/latest/models#use-image-models)、[虚拟模型](https://pi.dev/docs/latest/virtual-models)、[自定义 Provider](https://pi.dev/docs/latest/custom-provider)。版本差异以安装包 `@earendil-works/pi-ai/dist/{models,types}.d.ts`、`dist/models.js` 及 `@earendil-works/pi-coding-agent/docs/{models,virtual-models}.md` 为准。1.12.0 的 `Models.generateImages()` 负责鉴权与派发，不代替平台校验参考图能力。

## 2. PR 1：先让宿主选对模型、拒绝不合法调用

### 2.1 一个有效目录，一条授权规则

在 [image-generation.ts](../lib/ai/image-generation.ts) 收口平台可执行目录：**已启用且有凭据的通义图片模型 ∩ 当前同步适配器兼容表 − 已废弃模型**。只过滤聊天执行目录，不改管理员保存的插件目录或启用记录。`getImageGenerationInfo()`、Pi 注册、聊天下拉、工具与默认值一律使用这份结果。过滤后为空返回不可用。

在 [role-access.ts](../lib/ai/role-access.ts) 复用 `resolveRoleModelAccess`，不新增权限表：

1. 仅 `piwork/auto` 保留虚拟入口例外。图片条目用完整目录 ID `piwork/image-gen/<modelId>` 检查 `access.modelIds`。不按最后一个 `/` 拆 ID，使用目录条目的 `imageModelId`。无模型策略时沿用平台可用集；有策略时沿用角色并集及 `allowSwitch` 语义。旧策略未列出图片 ID 不自动放权。
2. 用户必须另有获授权、支持工具的物理聊天模型。没有时不展示图片条目；普通聊天选择了不支持工具的物理模型时不注入 `image_gen`。给 Auto 注入时，fast 和可选 quality 都须支持工具；不合格的 quality 不加入候选。无可用工具模型不应影响原本可运行的纯聊天。
3. 从用户过滤后的目录重算 `defaultImageModelId`，优先 `qwen-image-3.0`，否则按兼容表顺序选首个；无候选则清空。旧入口 `piwork/image-gen` 只解析到该用户的默认项。显式请求未授权或已消失的 ID，沿用 `forbidden:model`，不改选其他模型。
4. [聊天入口](<../app/(chat)/api/chat/route.ts>) 不再用 `Boolean(getImageGenerationSetup())` 授权。在 [RuntimeSpec](../lib/runtime/protocol/spec.ts) 用一个可选对象替代 `imageGeneration?: boolean` 和顶层 `imageModelId`，仅由宿主装配。无候选不传对象；指定模型不在候选中是错误，不得降为 Auto。

```ts
type ImageGenerationGrant = {
  allowedModelIds: readonly string[];
  pinnedModelId?: string;
  references?: readonly { key: string; url: string; alias?: string }[];
};
// RuntimeSpec: imageGeneration?: ImageGenerationGrant;
```

5. 两个 backend 都用 [RunManager](../lib/runtime/run/run-manager.ts) 已绑定的 `spec.hostTools.userId`。缺身份不开放生图；不信任工具参数中的用户、授权或预算。每次付费调用前，重新读取 `getUserModelCatalog(userId)` 与当前可执行目录，和运行开始时的 `allowedModelIds` 取交集。复核时已撤销的权限不能使用，新授权下轮生效。无权限时连错误信息也不得列出全平台模型。用户专属结果不写回全局缓存。

### 2.2 一个纯函数决定模型

新增 `lib/ai/image-routing.ts`，不依赖数据库、网络、Pi 会话或文件系统。放置兼容表和 `resolveImageRoute(request, candidates)`。返回 `{ modelId, operation, reason }` 或稳定错误码。替换 [image-tools.ts](../lib/ai/image-tools.ts) 中的 `autoModelSuits`、`autoReasonFor` 和 `resolveAutoModel`，不再匹配扩写后的 prompt。不要再维护第二份模型优先级。

**首版目标表**（顺序即同档优先级；是平台支持范围，不是对厂商全部能力的声明）：

| 上游 ID | 档位 | 文生图 | 参考图编辑 | 画内文字偏好 |
| --- | --- | --- | --- | --- |
| `qwen-image-3.0` | standard | 是 | 是 | — |
| `wan2.6-t2i` | standard | 是 | 否 | — |
| `z-image-turbo` | fast | 是 | 否 | — |
| `qwen-image-3.0-pro` | pro | 是 | 是 | — |
| `wan2.7-image-pro` | pro | 是 | 是（官方：图像编辑与多图参考，1–9 张） | 优先 |

- 已按官方文档（Model Studio / 千问平台，2026-12-30 核对）逐项记录，见 `lib/ai/image-routing.ts` 的表头注释：qwen-image-3.0 / 3.0-pro 编辑输入 1–3 张、`n` 1–6、总像素 512²–2048²；wan2.7-image-pro 编辑 + 多图参考、编辑最高 2048²；z-image-turbo 固定 1 张；wan2.6-t2i `n` 1–4、总像素 1280²–1440²、默认 1280\*1280（现有统一 `1024*1024` 对它非法）。未证实的型号不入表；未发起任何付费验证请求。
- 插件 `vision` 和 Pi `input.includes("image")` 是编辑的必要条件，还必须在表中明确支持编辑。`textOutput` 不是画内文字能力。翻译、异步、未知型号不能通过显式指定绕过检查。对现网已启用但未入表的型号，发布前列出影响清单，逐项验证或明确停用，禁止默认放行。

**工具契约**：保留 `prompt`、`model?`、`references?`、`size?`、`n?`。增加三个可选提示，均由宿主验证，不能扩大权限：

```ts
type ImageRouteHints = {
  operation?: "generate" | "edit";
  quality?: "fast" | "standard" | "pro";
  renderText?: boolean;
};
```

**按顺序执行，第一处失败立即停止：**

1. `prompt` 去空白后非空；`n` 缺省 1，必须是 1–4 的整数；`size` 保留现有 `W*H` 格式，缺省 `1024*1024`。显式空参考图数组、超过 3 张、`edit` 无素材、`generate` 带素材均拒绝。缺省 `operation` 且带素材必为编辑。不得截断、丢图或擅改尺寸。
2. 在 2.1 的交集内按操作、素材数、`n` 和尺寸过滤。编辑时还须实际读取全部参考图；任一不可读即失败。无兼容项返回 `no_compatible_model`，不回退全局默认、不发起文生图。
3. 界面指定优先：工具 schema 隐藏 `model`，执行时也不得被同名参数覆盖。未指定才读取工具 `model`。两者都只能在过滤后的池内精确匹配；不匹配即拒绝。`quality` 和 `renderText` 不覆盖点名模型。
4. Auto：显式 `quality` 只选该档，不满足则提示用户换档。未给档位按 standard → fast 选择，不因提示词、文字偏好或默认模型自动升级到 pro。仅剩 pro 时提示用户确认高质量档或手动指定。`renderText` 只在同档内把有该偏好的候选排前，再按表序取首个。**目录默认只用于旧界面入口，不是工具的越级兜底。**
5. 解析成功才调用 [generateChatImage](../lib/ai/pi.ts)。保留 `n` 为 DashScope 私有选项，不声称它是 Pi 标准字段；不要因 codemode 的参数限制删除 SDK 已支持的传递路径。`getModelOfType("image", IMAGE_GENERATION_PROVIDER_ID, id)` 可用于查已注册模型，不能当用户授权检查。

示例：`{prompt: "保持包装，标题为春茶", references: ["upload:1"], quality: "pro", renderText: true}` 在目标表全部可用时选 `qwen-image-3.0-pro`，因为编辑是硬要求，画内文字只是偏好。

### 2.3 每次运行只设一道付费保护

在每个 run 独有的 `createImageGenTool` 闭包内实现，两端复用，不能仅依赖 Pi 的 `executionMode: "sequential"`。

- **首版限制：每个 run 最多向上游申请 4 张**，包括多次调用。它是新增的总量限制，不是金额预算。超过剩余量整次拒绝；更大批次由用户确认后另起一轮。输入或权限校验失败不占用；发往上游前同步检查并预占张数，发出后不自动退还。
- 以 `runId + toolCallId` 去重，同 ID 同参数复用进行中或已结束的结果，不重复请求、归档或发卡；同 ID 不同参数拒绝。不同 ID 不按 prompt 合并。调用 ID 只用于去重，不是授权凭据。私有存储键增加 `runId` 和图片序号。运行结束释放状态。
- 不自动重试、不换模型重发。请求已经发出但结果不明时，停止本轮后续付费调用并提示先核实。上游成功而下载、归档失败，应区分为交付失败，不能自动重新出图。此保护不跨进程重启或新 run。
- 桥外层沿用 180 秒；宿主总期限建议 150 秒，覆盖读取、生成、下载和交付。合并用户取消与截止信号，实际传给支持取消的 I/O；不可取消的步骤前后检查状态。区分主动取消、超时和上游拒绝，不能只传一个适配器不读取的 `timeoutMs`。
- 保持图片模型 token 费率为零。仅在有依据时展示带币种的基准单价或估算，不将 `n × 单价` 宣称为实扣。日志只记运行、调用、选模原因、请求/返回张数和结果码，不写提示词、素材、令牌或上游原始错误。

## 3. PR 2：接通沙箱，复用宿主文件库

### 3.1 工具可用性

[进程内 backend](../lib/runtime/backends/in-process/backend.ts) 与 [沙箱 backend](../lib/runtime/backends/sandbox-rpc/backend.ts) 共用同一个工具工厂。沙箱用同一判定控制 token 的工具授权、宿主回调注册、扩展 schema 三处，不把 `pinnedModelId` 当开关。

| 条件 | Auto / 普通聊天 | 界面指定图片模型 |
| --- | --- | --- |
| 已授权、编排模型支持工具、所需桥可用 | 注入，允许自动选择 | 注入且锁定型号 |
| 无权限、无可用通道或缺少图片工具桥 | 不注入，不因可选生图能力阻断聊天 | 启动前明确失败 |
| 无工作区但宿主具备已授权素材 | 可生成和引用，交付附件卡片 | 同左 |

沙箱本身或必须的推理通道故障仍按原规则失败，不能改成宿主执行。沿用现有运行令牌、`registerImageTool` 与撤销清理。在 [host-tools-extension.ts](../lib/runtime/backends/sandbox-rpc/host-tools-extension.ts) 中仅为 `image_gen` 转发 `{ toolCallId, params }`，宿主校验非空且长度受限的 ID，再用现有 `validateToolArguments` 校验 `params`。不再为每次转发生成随机调用 ID。其他桥接工具协议不变。

### 3.2 参考图只传短引用

OpenSandbox 不挂载宿主目录，当前运行也不复用前轮沙箱。**不要把旧路径当持久文件，也不要向沙箱暴露宿主读文件接口。**

1. 路由从当前用户消息和已加载的本聊天数据库历史构建小型引用表：最近一条有图片附件的用户消息（含当前轮）按顺序标为 `upload:1` 等，最近一条有图片卡片的助手消息按顺序标为 `result:1` 等。只认用户 `file` 和已持久化的 `data-delivered-file`。不扫描正文、项目文件、客户端提交的助手历史或整个文件库。确认回复无附件时仍可引用上一条上传。
2. 工具描述仅列本轮可用短引用及来源顺序，不传原始 URL；仅在用户明确要求使用对应素材时才填 `references`，不自动附带历史图片。新生成且归档成功的图片在同一 run 内按交付顺序返回 `new:1` 等。短引用只在本次运行有效，不把旧编号跨轮硬编码。指代不清时先询问。
3. 宿主按引用精确查表，再以当前操作者调用 [getLibraryFileByUrl / readLibraryItemBytes](../lib/db/library-queries.ts)。用户自有、当前对话来源、文件仍可读三者缺一不可；协作者不能借聊天所有者身份读取。查不到、已删除、超过限制时提示重新附加，拒绝任意 URL、文件 ID、绝对路径或把字符串拼成宿主路径。
4. 保留 `references: string[]`。旧工作区路径只兼容与本轮已登记附件名或 `generated/<已归档文件名>` 唯一、精确匹配的别名，仍从文件库读；未归档的脚本中间图不在 v1 支持范围。冲突时要求使用短引用。候选中有可编辑模型时保留 `references` 参数，即使初始素材为空，也允许随后使用 `new:N`；其他情况隐藏该参数。执行层始终校验，不静默忽略传入的参考图。
5. 输入最多 3 张，每张不超过 8 MiB，先检查文件元数据再检查实读字节；只接受经内容签名确认的 PNG、JPEG、WebP。复用或提取 [项目图片校验](../lib/projects/source-files.ts) 中的签名判断。输出也按实际字节设置 MIME、扩展名、归档和卡片，不再写死 PNG。禁止把 base64 放进 `RuntimeSpec`、工具桥 JSON、日志或事件。
6. 继续先私有存储并归档，再发一次 `artifact.created`。有工作区才附加 `generated/` 副本，沙箱用 `handle.filesystem.writeAtomic`，目标名由宿主生成。副本失败不撤销已归档卡片，不承诺不存在的路径，不重复付费。无工作区只返回卡片和引用。

### 3.3 提示与错误

同步修改 [skill-prompts.ts](../lib/ai/skill-prompts.ts)、[image-generation-core](../system-skills/image-generation-core/SKILL.md) 及有关锚点、交付的说明。以工具本轮实际暴露的引用和路径为准，不再保证每次都有工作区。保留原有按批确认要求；用户未点名不填 `model`，用户明确要草稿/精品才填 `quality`，改图明确传 `operation: "edit"` 与参考图。不能用扩写后的提示词决定档位，不能用文字替代参考图。未读回图片不得宣称通过视觉验收。

错误按 `invalid_input`、`no_compatible_model`、`reference_unavailable`、`run_limit`、`outcome_unknown`、`delivery_failed`、`aborted` 区分。内部原因映射到现有 `HostToolsError` 的 `invalid_input / task_failed / aborted`，只返回安全提示。用户文案走 `i18n/messages/{zh,en}.json`。不得对用户回显凭据、宿主路径或未授权型号。

## 4. 验收矩阵与执行命令

用假的 `getSetup`、`generate`、文件库和沙箱句柄，断言上游调用次数、参数和卡片次数。拒绝用例除了检查错误还必须确认 **零次上游请求**。默认测试不读生产凭据、不产生费用。

| 编号 | 输入或条件 | 必须观察到 |
| --- | --- | --- |
| A1 | 无角色策略、受限角色、多角色、禁止切换、运行中撤权 | 沿用角色规则；列表、旧默认入口、工具与最终执行一致；撤权不可调用 |
| A2 | 仅启用 `z-image-turbo`，传参考图，分别走 Auto、UI 指定、工具指定 | 三条路径全部拒绝；Pi 不替平台校验 |
| A3 | 仅有翻译、未验证、异步或废弃模型；默认模型被过滤 | 不展示不可用项，不从原始目录首项兜底 |
| A4 | 默认、fast、pro、pro 加画内文字、pro 加文字和参考图 | 分别选千问标准、Z、千问 Pro、万相 Pro、千问 Pro；中英文及扩写不影响结果 |
| A5 | UI 指定与工具参数冲突；指定不兼容；编辑缺图；不支持的尺寸、数量 | UI 不被覆盖；不兼容请求拒绝，不将改图降级成文生图 |
| A6 | 同调用并发两次；不同调用各申请 3 张；超时后重试 | 同 ID 只生成一批，每张只交付一次；支持 3 张的模拟型号只允许一批通过；结果未知不重发 |
| B1 | 沙箱无指定、有指定、无桥、无工作区 | 三处授权与注册一致；锁定模型隐藏 `model`；普通对话不因可选工具缺失失败；不回退 |
| B2 | 上传后下一轮只回复确认；新沙箱引用上一轮成图；同轮继续派生 | 传入正确原图字节和顺序；不要求旧沙箱仍存活 |
| B3 | 越权、删除、任意路径、超限、错误签名；正常 JPEG/WebP | 非法输入拒绝；正常输入及交付 MIME、文件名与字节一致 |
| B4 | 取消、部分返回、归档失败、工作区副本失败 | 不重复生成；只交付已归档图片，正确报告实际数量与可用路径 |

- [x] **PR 1**：先在 `tests/unit/ai/image-generation.test.ts` 复现 A2；新增 `tests/unit/ai/image-routing.test.ts` 测纯选择，把原关键词用例改成显式偏好及缺省行为用例，补齐 A1–A6。同步更新工具描述和 Skill 选模说明。两端同时迁移 `RuntimeSpec`，按 3.1 透传调用 ID，但沙箱仍只开放原有的指定模型文生图。
- [x] **PR 2**：接入 3.2 的宿主引用表、更新 Skill 素材说明，再打开沙箱 Auto 与参考图。在 `tests/unit/runtime/backends/sandbox-rpc/host-tools-{extension,bridge}.test.ts` 和现有 AI 工具测试覆盖 B1–B4。用两个独立空工作区验证跨轮引用。
- [x] **合入检查**：从仓库根目录执行下列命令。新增测试落在所列文件中；保留已有指定模型、取消、归档、越界和聊天 Auto 回归用例。

```bash
node --conditions=react-server --import tsx --test \
  tests/unit/ai/image-*.test.ts \
  tests/unit/ai/auto-virtual-model.test.ts \
  tests/unit/ai/skill-prompts.test.ts \
  tests/unit/ai/system-skills.test.ts \
  tests/unit/admin/role-policies.test.ts \
  tests/unit/chat/chat-model.test.ts \
  tests/unit/runtime/backends/sandbox-rpc/host-tools-*.test.ts
pnpm exec tsc --noEmit
```

## 5. 发布与回退

先核对存量角色与已启用型号。旧角色若需要生图，由管理员在现有策略中明确授权图片条目和支持工具的聊天模型。通知使用方：单轮最多 4 张，未归档的工作区文件需先附加，未授权或不兼容时不会自动换模型。

实现说明：PR 1 与 PR 2 在同一次改动中完成（`lib/ai/image-routing.ts` 纯函数层、`lib/ai/image-tools.ts` 工具层、两端 backend、聊天路由与技能文档）。单测 90 项通过（含 B1 沙箱全栈 4 项、跨轮引用 1 项），`tsc --noEmit` 与 `ultracite check` 通过。

先上线 PR 1，再上线 PR 2。真实联调须另获费用许可：普通 Auto 生成一张，再从新 OpenSandbox 引用该图编辑一张，核对卡片、归档和脱敏日志。未执行时注明未验证，不用模拟测试替代真实通道结论。

若沙箱异常，只回退 PR 2，保留 PR 1 的授权与能力校验；若发现越权或重复付费，先在管理端停用相关图像模型并停止受影响运行，再排查。无需回滚数据库，不允许绕过沙箱或恢复不受限的图片路由。
