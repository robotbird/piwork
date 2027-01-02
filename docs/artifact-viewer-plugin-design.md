# 右侧 Artifacts 文件预览与查看器插件 · 复审稿

> 状态：**已实施**（P0–P3 完成）。基线 `3411677`，Pi 1.12.0。实施结果见 §9；§2.2 是实施前的复核记录，§3–8 是已落地的设计与验收条件。

**实施摘要**：右侧面板改为会话级多文件 Tab；`artifact-viewers/<id>/` 七个查看器（pdf / xlsx / image / html / pptx / text / markdown）经 `lib/artifact-viewers/registry.ts` 编译期注册、按需加载；宿主统一鉴权读取、字节限额、取消与错误兜底。旧编辑器体系（`artifacts/`、`lib/artifacts/`、`createDocument` 等工具、ProseMirror/CodeMirror 依赖）已删除，`/api/document` 收窄为只读兼容 GET，`Document`/`Suggestion`/`Vote` 表与文档库读取路径保留。验证：tsc 与 biome 零错误；355 项单测通过（含 15 项新增：注册表解析、Tab 状态竞态、受限读取）；`tests/e2e/artifact-viewers-ui.mts` 在 Chromium 中实渲染五种格式、验证 HTML 静态隔离与 PPTX 隔离 iframe 协议、0 次外链、关闭无残留。

**评审结论：保留聊天的文件交付链路和右侧布局，替换旧编辑器的状态模型。** 用户打开的是文件，不是某个插件。面板管理多个文件标签和阅读位置，宿主统一鉴权、限额、加载和释放资源，插件只负责一种呈现方式。先验证 PPTX 隔离、PDF Worker 和大表读取，再接入聊天，最后删除旧写入链路。无需调整 Pi 主循环、增加运行时事件或迁移数据库。

## 1. 已定范围与验收体验

| 已确认的决策 | 本次如何落实 |
| --- | --- |
| 清理旧 Artifacts | 移除旧生成工具、编辑器和版本写入入口。保留历史资料的读取、授权、删除语义及聊天投票。 |
| PPT 纯前端 | 使用 `pptx-preview@1.0.7` 渲染 `.pptx`，不引入 LibreOffice，不把私有文件交给第三方。旧二进制 `.ppt` 不等于 `.pptx`。 |
| 只需编译期注册 | 仓库内显式登记、按需加载。没有上传插件、远程执行脚本、热安装、服务端转换插件或管理后台。 |
| 多文件 Tab → **单文件**（2026-01 调整） | 参考 ChatGPT：同一时刻只展示一个文件，没有 Tab 栏；打开另一个文件直接替换。会话内保留每个文件上次的阅读位置，再次打开时恢复。收起后可展开，关闭回到完整聊天。 |
| Excel 只读 | `.xlsx` 多工作表和 `.csv` 数据预览；不编辑、不重算、不写回。 |

**主验收场景**：在历史对话里打开 `周报.pptx`，翻到第 6 页；再打开 `预算.xlsx`，切到“华东”工作表并滚到第 120 行。回到 PPT 仍是第 6 页，再回到表格仍在“华东”第 120 行。助手此时交付 `修订版.pdf` 只新增消息卡片，不打断阅读。点击下载不打开或切换标签。关闭面板不停止对话生成。

入口覆盖已发送的用户附件（含图片）、助手交付卡片、历史消息。输入框内待发送附件仍走原有移除与上传逻辑。首版不把 Markdown 中的任意 URL、远程网站或围栏代码自动变成文件，也不改文档库主页。文本和 Markdown 可复用同一机制，但不阻塞五种主格式交付。

## 2. 为什么要修改原方案

### 2.1 保留什么，替换什么

| 方案 | 优点 | 不采用的部分或代价 |
| --- | --- | --- |
| 给旧 `UIArtifact` 增加 `kind: file` | 初期改动小 | 仍要维护 `documentId`、流式字符串、版本、自动保存和全局 SWR 单例；多标签会把这些无关状态复制到每个文件。 |
| **会话级文件面板 + 编译期查看器** | 文件只读、每个标签有独立身份，新增格式不改聊天或 Pi | 需一次性拆开面板状态和旧编辑器。为限制内存，切回大型文件可能重新加载。 |
| 可上传的运行时插件平台 | 安装不发版 | 当前没有该需求。同源执行第三方 ESM 等同授予页面权限，静态扫描或 Worker 不能代替隔离。本项目不建设这套平台。 |

参考的是两个项目的**文件查看器**，而不是照搬整个插件框架：

- [Pi Roam 文件查看器示例](https://github.com/earendil-works/pi/blob/main/apps/roam/docs/recipes.md)和[扩展点索引](https://github.com/earendil-works/pi/blob/main/apps/roam/docs/ui-extension-points.md)：借鉴 `fileViewer` 注册、受控文件读取和 `onStatus` 状态回报。预览器识别格式不代表上传接口自动接受新格式。
- [DeepSeek Harness 右侧栏](https://github.com/deepseek-ai/deepseek-harness/blob/master/docs/subsystems/sidebar-right.md)和[文档预览策略](https://github.com/deepseek-ai/deepseek-harness/blob/master/packages/client/ui-sidebar-documentpreview/README.md)：借鉴资源地址与呈现方式分离、宿主统一加载、静态和交互 HTML 分权。不引入 Cordis，不持久化标签内容。
- [Pi RPC Extension UI](https://docs.earendil.com/pi/latest/rpc-extension-ui) 与本仓库安装的 `@earendil-works/pi-coding-agent/docs/rpc-extension-ui.md` 一致：RPC 的 `custom()` 返回 `undefined`，`setWidget` 只接受字符串行。预览由 Web 宿主承担，以上参考不意味着 Pi 1.12.0 已提供 Roam 的页面接口。

### 2.2 复核结果与阻断项

| 级别 | 现状证据 | 处理决定 |
| --- | --- | --- |
| 阻断 | 实际导入原型的 6 份 `plugin.ts`，其中 `fallback` 的 `*/*` 和 `text` 的 `properties` 分别被 MIME 规则和 8 字符上限拒绝。模块顶层 `parse()` 会让整组静态导入失败。 | 兜底属于宿主，不参与通配匹配。扩展名支持合法长后缀；在构建测试中校验全量注册表，运行时隔离单项失败。 |
| 阻断 | `pnpm exec tsc --noEmit --incremental false` 报 3 项：`image/viewer.tsx` 导入了不存在的 `ZoomInIcon`、`ZoomOutIcon`，`pdf/plugin.ts` 指向尚未创建的 `./viewer`。 | 修正导入；组件、动态入口、测试齐备才登记。Excel、PPTX、注册表和面板接线尚未完成。 |
| 阻断 | `artifact-viewers/html/viewer.tsx` 直接把原文放进允许脚本、表单、弹窗的 `srcDoc`。下载响应的 CSP 不会随文本自动移入新文档。 | 按 §6 默认静态隔离，不把不可读父页面误当成不可联网。 |
| 高 | `hooks/use-artifact.ts` 使用全局 `artifact` 键；`text`、`markdown`、`html` 原型各写了一遍请求和重试逻辑，只丢弃迟到结果，没有停止下载。 | 改为会话状态和一次可取消的活动加载，见 §3、§4。 |
| 高 | `RuntimeArtifact`、`DeliveredFileData` 没有 `size`；文件路由读完整文件，不实现 Range。 | 浏览器按实际字节计数。首版按页显示，但仍需下载完整文件。 |
| 高 | `Document`、`Suggestion`、`Vote` 仍有在用路径。`tests/unit/i18n/messages.test.ts` 直接遍历 `artifacts`，不扫描新目录。 | 不删表、不删投票；先更新兼容测试和文案检查，再按文件清理，见 §7。 |

**现有验证**：`stream-mapping`、`message-builder`、`prompts` 共 18 项通过，`pnpm test:i18n` 3 项通过。这 21 项只验证已有行为，不证明新插件能渲染。仓库已有 `@playwright/test` 和 `tests/e2e/chat-navigation-ui.mts`，原方案“没有浏览器测试栈”的判断不成立。本次未做浏览器渲染、数据库或生产构建验收。

## 3. 数据流与模块分工

**文件的产生与预览是两件事。** 保持 `route → RunManager → RuntimeBackend → Pi AgentSession` 的调用方向。`deliver_file` / `image_gen` 经现有 `RuntimeBackend` 发出 `artifact.created`；`app/(chat)/api/chat/stream-mapping.ts` 将其映射为 `data-delivered-file`，`lib/runtime/run/message-builder.ts` 按原形落库。`hooks/use-active-chat.tsx` 不向旧 artifact 增量流转发这类消息，保持不变。消息重放、重连、协作同步都不触发打开；只响应用户动作。

```text
已发送的 file 或 data-delivered-file → 点击卡片 → open(fileRef)
                                                    ↓
                                      会话面板：标签列表与活动标签
                                                    ↓
                  来源校验 → 匹配查看器 → 授权读取、限额、核对格式
                          ↘ 不支持或拒绝          ↓
                           宿主状态页 ← 失败 ─ 活动查看器 → 回报位置和状态
```

| 模块（拟落点） | 职责与不变量 |
| --- | --- |
| `components/chat/message.tsx`、`preview-attachment.tsx` | 识别消息来源，调用 `open`。预览按钮和下载链接是并列控件，支持键盘，不嵌套按钮。现有 `.txt` 展开入口不重复自动请求。 |
| `components/chat/shell.tsx`、`hooks/use-artifact.ts` | 以 `chatId` 隔离 `useReducer` 状态，只向卡片提供稳定的打开动作。切换对话同步失效旧状态，不因切标签重挂 `useChat`。 |
| `components/chat/artifact-panel.tsx` | 标题、标签、收起/恢复、下载、重试、加载态、错误边界与唯一的查看器插槽。无 `kind` 分支，不依赖 Pi 或旧编辑器。 |
| `lib/artifact-viewers/{source,registry,loader}.ts` | 归一化受信引用、确定性选择、受限读取和取消。读取器可注入测试替身。复用 `lib/ai/attachment-types.ts` 的纯类型工具及 `lib/documents/types.ts` 的大小格式化。 |
| `packages/artifact-viewer-sdk/src/index.ts` | 保留已有别名，收窄为仓库内部类型和声明校验。无独立发布、服务端入口、全局注册函数或第三方兼容承诺。 |
| `artifact-viewers/<id>/{plugin.ts,viewer.tsx}` | 轻量声明及懒加载实现。按需自带解析 Worker 或隔离文档。只为当前文件工作，不访问聊天、鉴权令牌或数据库。 |

### 3.1 单文件行为（2026-01 由多 Tab 调整）

- **标识**：以规范化文件引用标识文件（`file:<id>`、`library:<id>`、`document:<id>`）。同一时刻只有 `current`；打开新文件替换它，并把它的阅读位置存入会话内的 `views`。
- **位置恢复**：再次打开同一会话里的某个文件时，从 `views` 回填阅读位置（页码 / 缩放 / 工作表 / 滚动等，仅标量）。重复打开当前文件只收起状态复位，不重置位置。
- **切换**：替换时直接卸载旧查看器（停止任务、释放大对象、销毁 iframe / Worker），再加载新文件；切回重新鉴权读取，第一版不缓存正文。
- **收起 / 关闭**：收起保留当前文件（聊天标题栏可再展开）；关闭清空。退出登录、切换会话或刷新后不恢复。
- **布局**：宽屏约 40/60 分栏；中间是可拖拽的分隔条（`components/chat/panel-resize-handle.tsx`，ARIA separator）：按住左右拖动改变面板像素宽度，拖拽中禁用宽度过渡以即时跟随鼠标，松手持久化到 `localStorage`（`piwork.artifact-panel.width`），双击 / Enter 恢复默认 60%；下限 360px，且始终给聊天区留 320px。拖拽期间禁用页面 iframe 的指针事件，否则鼠标进入预览内容会丢失拖拽。空间不足时改全屏覆盖。
- **可访问性**：顶栏为文件名 + 查看器名 + 大小 + 下载 / 收起，全部有可读名称；移动端覆盖层管理焦点，Esc 关闭最上层并还原焦点。

### 3.2 加载与释放

开始一次新加载或重试时生成新的 `requestId` 和 `AbortController`。只有 `(chatId, fileKey, requestId)` 仍匹配的操作可提交状态，包括 A → B → A 时第一次 A 的响应。切换主题、语言和收到聊天增量不应重新取文件。关闭时取消请求及流读取，清理计时器、监听器、对象 URL、解析 Worker、PDF 任务、PPTX 实例与 iframe。动态导入本身不可取消，完成后须再次核对身份。

网络失败、解析失败、模块加载失败和 React 渲染异常都在**当前标签内**显示。重试应重新发起失败阶段，不能复用已拒绝的模块加载 Promise。插件抛错不能让聊天失效。用户主动取消不弹错误；权限拒绝不显示可绕过鉴权的下载链接。

## 4. 查看器接口与注册规则

以下是**目标接口示意**，不是当前原型已实现的导出。宿主提供已受限的内容，不再将任意 `RequestInit`、原始 URL 或整套聊天状态交给查看器。

```ts
type ViewState = Record<string, number | boolean | string>;
type PreviewData = { kind: 'text'; text: string } | { kind: 'bytes'; blob: Blob };

type ViewerProps = {
  file: { name: string; mediaType: string; size: number };
  data: PreviewData;
  signal: AbortSignal;
  initialView: ViewState;
  onViewChange: (view: ViewState) => void;
  onStatus: (status: 'ready' | 'invalid' | 'limited' | 'failed') => void;
};

type ViewerDefinition = {
  id: string;
  titleKey: string;
  extensions: readonly string[];
  mediaTypes: readonly string[];
  input: PreviewData['kind'];
  maxBytes: number;
  priority?: number;
  load: () => Promise<{ default: React.ComponentType<ViewerProps> }>;
};
```

1. `plugin.ts` 只声明数据和字面量 `load: () => import('./viewer')`。在 `registry.ts` 显式登记；不扫描磁盘、不拼接模块路径。只在客户端激活时加载实现。浏览器内的插件代码受代码评审信任，**插件处理的文件不受信任**；TypeScript 接口不是权限沙箱。
2. 在注册表逐项校验唯一 `id`、合法扩展名、MIME、正整数限额和双语键，支持 `properties` 这样的长后缀。声明模块顶层只导出数据，不执行会抛错的 `parse()`。CI 对缺失模块、重复 ID、无效声明报错；运行时用 `safeParse` 跳过异常项。兜底状态页静态可用，不依赖 `*/*`、`-Infinity` 或任何插件成功导入。
3. 文件名后缀不区分大小写，MIME 去参数。先排除明确冲突，再按具体后缀、精确 MIME、受限通配（如 `text/*`）排序；同级按 `priority` 降序、`id` 字典序。`application/octet-stream` 只表示未知。文本别名如 `.md` + `text/plain` 单独测试。声明和文件头不一致时安全降级，不根据正文猜测可执行 HTML。
4. 先选定一个查看器，再执行它的限额。超限、加密、损坏或校验失败不继续尝试更宽松的插件。已知不支持的格式不拉取预览正文。文件下载独立于查看器；通用重试和下载由宿主绘制，翻页、缩放、切表等由插件绘制，不再重复声明一套工具栏能力。
5. 快照仅接受各查看器允许的少量标量字段，不能含文件内容、选区文字、URL 或可执行对象。所有标题、提示、错误和无障碍标签使用 `i18n/messages/{zh,en}.json`，不在 manifest 放双语字面量。新增格式只需插件目录、登记、翻译与测试；不改聊天和运行时。

## 5. 文件访问与资源预算

**能看到对话不等于能读取其中的文件。** `app/(chat)/api/messages/route.ts` 按对话成员和可见性返回消息；`app/(chat)/api/files/[id]/route.ts` 通过 `canReadStoredFile` 检查当前用户的 `LibraryItem`。`registerGeneratedFile` 把产物归档给会话所有者。协作者、只读用户或管理员仅凭看见卡片不新增权限。

| 输入 | 宿主策略 |
| --- | --- |
| `/api/files/<id>` | 用 `getChatFileId` 全量校验，不只看前缀。宿主从 ID 构建同源路径并只添加一次 `NEXT_PUBLIC_BASE_PATH`。使用同源凭据、禁止跳转，保留 `private, no-store`、`nosniff`、`CSP: sandbox`。下载独立使用 `?download=1`。 |
| 历史文档库引用 | 只用已核实的条目 ID 调 `/api/library/[id]`，由服务端核验归属。不使用会创建快照的 `/attachment` POST 来预览。兼容方式见 §7。 |
| 历史公开 Blob | 默认不把外部字节送入预览器。有可验证的本人文档库条目时复用鉴权下载；否则只保留经独立校验的历史 HTTPS Blob 链接。与 `lib/ai/attachments.ts` 的允许域一致，不携带应用凭据，不提供任意 URL 代理。 |
| 非法来源或失效权限 | 非法来源不请求，不直接使用未校验的 `downloadUrl`。合法来源返回 401 时提示重新登录；403/404 统一提示“文件不可用或无权访问”。所有下载均由原路由重新鉴权。 |

**限制按读取、解析、显示分别执行**：元数据 `size` 只作早期提示；检查响应状态和可用的 `Content-Length`，读取 `response.body` 时按实际累计字节中止，不能先 `arrayBuffer()` 再判大小。当前 `readLocalFile()` 在服务端整文件读入，客户端限额不能消除服务端内存成本。单页渲染也不等于网络分页。本期不修改上传限制和 Runtime 协议；如需超大文件，另评估鉴权元数据和 Range。

首轮验证采用以下**候选预算，不是实测上限**。超过预览预算仍允许有权限的用户下载原件；给出具体原因。发布前用真实样本校准桌面和移动端。

| 类别 | 起始预算与防护 |
| --- | --- |
| 文件 | PDF 50 MiB、PPTX 30 MiB、图片 20 MiB、XLSX/CSV 15 MiB、HTML 5 MiB、文本 2 MiB。宿主设总上限，插件只能降低。 |
| Office 压缩包 | 在 Worker 预检包结构、目标内容类型、条目数和声明解压量；起始值 5,000 项、累计 120 MiB。拒绝异常、加密及带宏包。目录声明不保证实际内存安全，仍须限制解析时间和输出。 |
| 渲染 | 栅格图预检像素，初值 32 MP；PDF 限单画布 12 MP；表格每表最多预览 10,000 行、200 列且不超过 200,000 个单元格，明确显示截断。解析任务初始超时 15 秒，不把网络传输计入解析。 |

## 6. 五个查看器的实现选择

### PPTX：保留 `pptx-preview`，隔离文档 DOM

- 采用已选定的 npm 发布包 `1.0.7`。在仅允许可信渲染脚本的独立 sandbox iframe 中运行，不直接把演示文稿产生的 DOM 挂到应用根页面。本地构建固定渲染入口，通过 CSP 哈希或一次性 nonce 仅允许该入口执行；禁止联网、子框架和外链导航，不从文档加载远程媒体或脚本。不给 `allow-same-origin`、表单、弹窗、顶层导航和下载权限。
- 宿主验证当前 frame 和加载代次后，用一次性 `MessageChannel` 传递当前文件的 `ArrayBuffer`，只接受就绪、页数、翻页和错误等有限消息。不能仅信任 `origin: null`，不传 cookie、文件 URL 或读取其他文件的能力。关闭时断开端口、调用 `destroy()` 并销毁 frame。
- 布局参考 ChatGPT 的演示文稿查看器（2026-01 已实现）：左侧缩略图栏（可折叠、当前页高亮、IntersectionObserver 懒渲染）+ 右侧当前页大图 + 适应窗口 / 实际大小 / 50–150% 比例 + 演示模式（iframe `requestFullscreen`）+ 键盘翻页（方向键 / PageUp·Down / 空格 / Home·End）。全部在隔离 iframe 内实现，宿主协议只增加 `goto / fit / present / setThumbs` 与 `slide / thumbs / presenting` 回报。
- 缩略图不是截图：`pptx-preview` 是 HTML+SVG 渲染器（`renderer` 选项只影响 echarts 图表），缩略图 = 同一渲染器的小尺寸输出（临时渲染该页 → 克隆 DOM → 恢复当前页），不重复解析文件；单页失败只保留占位。因此缩略图与大图保真度一致，但不等于 PowerPoint。
- 以原件为准，不承诺动画、SmartArt、字体或媒体完全等同 PowerPoint。
- iframe 隔离 DOM，不保证 CPU 或内存隔离。若实际库需要放宽来源策略、无法处理不可信外链或大文件会卡死聊天，则该格式不通过验收，先回退下载，不在主页面执行兜底渲染。遵守包 README 对发布包使用和源码分发的区分。

### 图片：只走图片解码路径

- PNG/JPEG/GIF/WebP 使用受限 Blob 的对象 URL，支持适应窗口、原尺寸、缩放、旋转。旋转 90° 后交换外层占位宽高，不拉伸原图；加载失败保留下载。切走后撤销对象 URL。
- SVG 不作为 HTML 或内联 SVG 注入。不满足安全解码与外链限制的 SVG 只下载。复制为图片属于增强功能，不能因剪贴板格式不支持而影响查看。

### PDF：优先直接使用 PDF.js

- 首版只要求分页、跳页、适宽和缩放，建议直接用 `pdfjs-dist@6.5.438` 的 `getDocument({data})`、`getPage()`、`render()`。`react-pdf@11.1.0` 当前要求 `@types/react@^19`，项目为 `^18`。先验证直接渲染路径，成功后移除原型中多余的 `react-pdf`，不为此升级整仓 React 类型。需要搜索或可选中文本层时再评估封装。
- 在客户端模块显式指定同版本本地 Worker，按需随应用提供 CMap、标准字体与 WASM。验证 Next.js 生产构建和 `/demo` 资源路径，不依赖公网 CDN。当前安装版 `DocumentInitParameters` 不含 `isEvalSupported`，不把旧参数写成安全保证。
- 仅渲染当前页，限制像素与设备像素比，不启用脚本、表单、XFA 或可交互批注。翻页取消前次 `RenderTask`，退出销毁加载任务。损坏、加密、浏览器不兼容、Worker 不可用时明确提示，不静默在主线程解析大文件。

### Excel：按工作表读取，按可见范围显示

- `xlsx@0.20.3` 使用已锁定的 SheetJS 分发包，CSV 使用已有 `papaparse`。在可终止的 Web Worker 中读取工作表名，再按所选表及行数限制解析。只把当前可见区域和少量缓冲行发给主线程，复用 `react-data-grid` 的虚拟化能力，不配置任何编辑器或保存回调。
- 只展示格式化文本或已有公式缓存结果。无缓存时明确标注未计算，保留零、布尔值、日期、百分比和前导零；不执行公式、宏、外链或单元格 HTML。约束稀疏表范围，不按巨大 `!ref` 分配空矩阵。行列截断、空表、合并区域与不支持的图表要有明确预期。
- 工作表选择属于 Excel 查看器内部，切表不创建文件 Tab。快速切表丢弃过期结果。`.ods` 通过样本验证后再登记；`.xls` 与 `.ppt` 当前不在聊天上传白名单，不为预览静默放宽。

### HTML：默认静态预览，脚本执行另行授权

- 首版预览 `.html/.htm` 单文件的排版、内联样式和内嵌图片，可切换只读源码。默认不执行脚本。依赖 JavaScript、远程 CDN 或相对资源的页面提示限制，允许下载原件。此处是对原方案的安全收紧，并非把所有 HTML 都当纯文本。
- 使用成熟的白名单净化器（如 DOMPurify）与无联网副作用的解析方式。剔除脚本、事件属性、刷新、导航链接、`base`、表单、嵌套框架和外部资源。由宿主生成新文档，在任何不可信内容前写入限制性 CSP，再放入 `sandbox=""`、`referrerPolicy="no-referrer"` 的 iframe。禁止直接在应用 DOM 渲染原文或打开同源 HTML Blob 新窗口。
- 静态策略基线：`default-src 'none'; script-src 'none'; style-src 'unsafe-inline'; img-src data:; connect-src 'none'; frame-src 'none'; object-src 'none'; base-uri 'none'; form-action 'none'`。只允许校验过的内嵌栅格图。净化阶段与呈现阶段都要验证无额外网络请求。Markdown 富预览同样禁止任意原始 HTML 和外部自动加载，无法保证时展示源码。
- 如需运行生成的交互图表，另设用户显式选择的模式、独立隔离策略与测试。不能简单给默认 iframe 增加 `allow-scripts`。参见 [MDN iframe sandbox](https://developer.mozilla.org/en-US/docs/Web/HTML/Reference/Elements/iframe#sandbox) 和 [srcdoc](https://developer.mozilla.org/en-US/docs/Web/API/HTMLIFrameElement/srcdoc)。

## 7. 清理边界与历史兼容

先接通只读预览并验证历史样本，再独立提交清理。**清理的是旧功能代码，不是用户历史数据。**

| 操作 | 范围 |
| --- | --- |
| 删除 | 已跟踪的 `artifacts/{code,image,sheet,text}` 和 `artifacts/actions.ts`、`lib/artifacts/server.ts`、旧文档生成/修改/建议工具、旧编辑器和版本工具栏、无其他引用的编辑依赖及布局里的 Pyodide 脚本。按文件移除，`artifacts/` 还可能有测试截图。 |
| 收口 | 取消旧写入、还原和建议接口；移除未使用的 `artifactsPrompt`、`supportsTools` 分支和遗留增量类型，解除 `lib/types.ts`、`lib/db/queries.ts` 对 UI `ArtifactKind` 的反向依赖。天气示例等独立遗留项核对引用后单独清理，不误删通用工具审批。 |
| 兼容 | 历史 `tool-createDocument` / `tool-updateDocument` 成功部件显示只读文件卡，明确是最新保存版本。`saveDocument` 曾把文档 ID 同时用作 `LibraryItem.id`，存在对应条目时走 `/api/library/[id]`。历史引用没有库条目时，将 `/api/document` 收窄为只读兼容 GET：按当前用户与文档 ID 查询最新版本，仍缺失则显示不可用。不能在文件路由返回 403/404 后自动改试其他来源。不得把旧消息直接丢弃或伪造成新交付事件。 |
| 保留 | `Document`、`Suggestion`、`LibraryItem.documentId`，`readLibraryDocument`、`readLibraryItemBytes`、文档库下载与附件快照、`collectChatFileReferences`、`deleteChatWithFiles`、`Vote` 和 `/api/vote`。`data-delivered-file` 还供 `lib/ai/image-routing.ts` 识别历史图片。 |
| 防回归 | 保留 `data-chat-title` 的侧栏刷新，以及等待、工具进度、推理计时、游标和断线续传。删除测试仍使用的写入辅助函数前，先在 `tests/support/` 建历史数据夹具，保留跨用户、版本和级联删除断言。更新 i18n 扫描根目录，使其覆盖 `artifact-viewers/` 且不依赖已移除的旧源码目录。 |

不执行删表、批量改写消息或文件搬迁。若将来要移除最后的只读兼容路径，先统计无文档库条目的旧引用并单独评审迁移和回滚。

## 8. 实施顺序与发布条件

| 顺序 | 工作 | 进入下一步的条件 |
| --- | --- | --- |
| 0 · 消除阻断与技术验证 | 修复声明、图标、缺失入口；隔离验证 PPTX、PDF Worker、Excel Worker、HTML 净化。 | 类型检查和全量声明测试通过；真实样本在生产构建可用。任何需要降低隔离的做法退回复审。 |
| 1 · 打通文件面板 | 完成注册表、读取器、会话标签、交付与上传入口、图片及下载兜底。 | 用两张图片验证打开、切换、关闭、恢复；聊天流不中断。未打开预览时不下载重型解析器。 |
| 2 · 交付五种格式 | 接入已验证的 PDF、Excel、PPTX、HTML，补充中英文、移动端、异常态与预算。 | 五种格式逐一通过浏览器用例和 §1 跨格式场景；不把“只显示下载卡”算作格式验收成功。 |
| 3 · 独立清理 | 按 §7 下线旧工具、编辑器和写入路由，保留兼容读。 | 历史库、聊天删除、投票、图片引用、标题刷新和恢复测试通过。 |

**测试分层**：

- `tests/unit/artifact-viewers/`：注册唯一性和所有真实声明、文件类型冲突、长后缀、超限不降到宽松插件、无长度响应、来源与下载地址、Tab 状态及 A → B → A 竞态。将新增目录显式纳入测试命令与 CI，不能只建文件。
- `tests/e2e/` + `tests/fixtures/`：复用 Playwright，不调用模型。测试大/小屏、同名文件、键盘与焦点、来源面板、历史打开、重复交付不抢焦点、切换/关闭后资源释放。用受控延迟验证请求取消，监听网络验证 HTML 和 PPTX 不读外部资源、不向应用发额外请求。
- 真实路由与数据库：用隔离测试库覆盖拥有者、协作者、只读用户、失效文件、历史 Blob/Document、文档转附件、聊天删除及投票；模拟网络不能代替授权测试。保留 `tests/unit/db/{library-queries,chat-deletion-queries}.test.ts` 的历史断言。
- 生产构建：用冻结锁文件和 CI Node 24，验证 Next.js 构建、根路径和 `/demo` 下的 Worker/字体/隔离入口；重复切换样本后检查未遗留活动加载、Worker、iframe 或对象 URL。用观察结果校准 §5 的预算，不沿用尚未验证的工期或性能估计。

**回滚**：单个查看器异常时移除它的编译期登记并重新发布，保留下载；面板异常可独立回退入口改动。清理单独提交，不依赖库表变更，回退时不需要恢复历史数据。

## 9. 实施记录（2026-01）

**与方案的差异**：

- 兜底查看器由宿主静态提供，不再是 `fallback` 插件（避免 `*/*` 通配与 `-Infinity` 优先级）；manifest 顶层不再执行 `parse()`，改由注册表 `safeParse` 集中校验并缓存。
- `title` 从 `LocalizedText` 改为 i18n 键 `titleKey`，文案全部进入 `i18n/messages`。
- PDF 直接使用 `pdfjs-dist@6.5.438`（`getDocument/getPage/render`），未采用 `react-pdf`（其要求 `@types/react@^19`，项目为 `^18`）；未传不存在的 `isEvalSupported`。
- xlsx 的 zip 预检改用 `fflate.unzipSync` 的 filter 只读目录项（手写 EOCD/CDH 解析曾把合法文件误判为加密）；加密文件交由 SheetJS 解析失败兜底。`list` 模式只取工作表名。
- HTML 查看器用 DOMPurify 白名单 + 宿主注入 CSP + `sandbox=""`；`SANITIZE_NAMED_PROPS` 会给 `id` 加前缀（防 DOM clobbering），属预期行为。
- PPTX 渲染器经 `scripts/build-artifact-viewers.mts`（esbuild）打成 `public/artifact-viewers/pptx/renderer.js`（约 1.3 MB，含 echarts），`pnpm build` / `pnpm dev` 前置重新生成；产物已提交，CI `--frozen-lockfile` 构建不依赖生成步骤。
- 实施中发现并修复的真实缺陷：`useArtifactPanel` 的动作回调曾随 state 变化，导致查看器 `onViewChange` 的 effect 无限循环（`Maximum update depth exceeded`）——动作现只依赖稳定的 `dispatch`。
- 未做：运行时可安装插件（决策 3）、Excel 编辑（决策 5）、服务端派生。

**新增 / 修改的测试命令**：`pnpm test:artifact-viewers`、`pnpm test:artifact-viewers:ui`。

**仍需人工验收**：真实 .pptx 的渲染保真度（4:3 / 16:9 / 中文字体 / 图表）；移动端布局；超大文件的预算校准（§5 为候选值）；历史 Blob 附件的外链下载路径。

### 9.1 2026-01 增量：Word 预览、PPTX 缩略图栏、单文件模式

- **Word**：`mammoth` 把 .docx 转成语义 HTML，复用 HTML 查看器的静态沙箱；净化 + CSP 抽到 `artifact-viewers/_shared/static-document.ts` 共用。外链 href 剥离、图片内联为 data: URI；不记录滚动位置（sandbox iframe 无法回报）。
- **PPTX**：见 §6 缩略图栏说明。夹具改用 python-pptx 生成（默认模板结构完整）；手写的最小 OOXML 会让库在渲染配色时抛异步异常——缩略图路径已加降级保护。
- **单文件模式**：§3.1。`panel-state.ts` 的 `tabs[]/activeKey` 改为 `current` + `views`。
- **lint 清理**：`lib/artifact-viewers/source.ts` 的 8 处风格问题（switch → 映射表、`FileReadError.code` 显式字段、流式读取的 await 注释）已修复；`pdf/pptx/xlsx` 查看器内仍有若干 `noJsxPropsBind / noVoid` 遗留（不影响功能，待单独 style 提交）。
