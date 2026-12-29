<a id="readme-top"></a>

<div align="center">

<img src="public/piwork-logo.svg" alt="piwork logo" width="120" height="120">

# piwork

**基于 [Pi Agent](https://github.com/earendil-works/pi) SDK 的企业智能体平台 —— 聊天、Skill、沙箱执行与组织管理，集成于单个 Next.js 应用。**

[![License: Apache 2.0](https://img.shields.io/badge/License-Apache_2.0-blue.svg)](./LICENSE)
[![Next.js 16](https://img.shields.io/badge/Next.js_16-000000.svg?logo=nextdotjs&logoColor=white)](https://nextjs.org)
[![React 19](https://img.shields.io/badge/React_19-61DAFB.svg?logo=react&logoColor=black)](https://react.dev)
[![Pi Agent 1.12.0](https://img.shields.io/badge/Pi_Agent-1.12.0-7C3AED.svg)](https://www.npmjs.com/package/@earendil-works/pi-coding-agent)
[![Node >=22](https://img.shields.io/badge/node-%3E%3D22-339933.svg?logo=nodedotjs&logoColor=white)](https://nodejs.org)
[![Stars](https://img.shields.io/github/stars/robotbird/piwork.svg?style=social)](https://github.com/robotbird/piwork/stargazers)

[快速开始](#-快速开始) · [特性](#-特性) · [报告问题](https://github.com/robotbird/piwork/issues) · [商业合作](#商业合作)

[English](README.md) | **简体中文**

</div>

<br />

<div align="center">
  <img src="screenshot/chat-home.png" width="800" alt="piwork — 对话工作台" />
</div>

## ✨ 特性

- 💬 **多用户 AI 聊天** —— 流式响应、文件附件与个人文档库
- 🔌 **模型供应商插件** —— 内置 DeepSeek、通义、智谱；可通过 provider SDK 接入更多供应商
- 🛠️ **Skill 与 Pi Package** —— 在管理端维护 Skill，支持从链接多选安装；Skill 脚本仅在沙箱内执行
- 🧱 **沙箱执行** —— agent 工具（`bash`/`read`/`write`/`edit`）在 Docker 或 OpenSandbox 运行时中执行，与宿主隔离；纯对话保持进程内运行
- 📁 **项目工作区** —— 将文档与图片作为项目资料，项目聊天携带完整上下文
- ⏰ **定时任务** —— cron 周期任务与运行历史
- 🤝 **聊天协作** —— 与同事分享对话，实时 presence 与输入状态
- 🏢 **组织管理** —— 成员、部门与角色，支持按角色的模型权限与 Token 额度
- 🔍 **可选联网搜索** —— 内置五家搜索服务，可上传 Pi 搜索插件添加更多。支持独立凭据、连接测试和来源链接。
- 🌐 **国际化** —— 简体中文与英文界面

<p align="right">(<a href="#readme-top">回到顶部 ⬆️</a>)</p>

<details open>
<summary><b>📖 目录</b></summary>

- [✨ 特性](#-特性)
- [🖼️ 界面截图](#-界面截图)
- [📦 安装](#-安装)
  - [前提条件](#前提条件)
- [🚀 快速开始](#-快速开始)
- [📖 用法](#-用法)
- [🧱 架构](#-架构)
- [🧭 路线图](#-路线图)
- [🤝 贡献](#-贡献)
- [📄 开源协议](#-开源协议)
- [商业合作](#商业合作)

</details>

## 🖼️ 界面截图

<div align="center">
  <img src="screenshot/chat-home.png" width="780" alt="piwork — 对话工作台" />
  <br /><br />
  <img src="screenshot/chat-research-sources.png" width="780" alt="piwork — 联网调研与引用来源" />
  <br /><br />
  <img src="screenshot/admin-overview.png" width="780" alt="piwork — 管理端概览" />
</div>

<p align="right">(<a href="#readme-top">回到顶部 ⬆️</a>)</p>

## 📦 安装

### 前提条件

- [Node.js](https://nodejs.org) >= 22
- [pnpm](https://pnpm.io) 10.32.1（`corepack enable`）
- [PostgreSQL](https://www.postgresql.org) 数据库

### 安装依赖

```bash
corepack enable
pnpm install
```

<p align="right">(<a href="#readme-top">回到顶部 ⬆️</a>)</p>

## 🚀 快速开始

1. 配置环境变量（参考 [.env.example](.env.example)）：

   ```bash
   cp .env.example .env.local
   # 设置 POSTGRES_URL、AUTH_SECRET，以及至少一个模型 API key
   ```

2. 初始化数据库并启动开发服务器：

   ```bash
   pnpm db:migrate
   pnpm dev
   ```

3. 打开 <http://localhost:3000>，注册账号，然后在 **管理 → 模型** 中配置供应商（API key）。
4. 开始对话。聊天链路不会在模型目录为空时回退到静态模型 —— 请先配置至少一个供应商。

<p align="right">(<a href="#readme-top">回到顶部 ⬆️</a>)</p>

## 📖 用法

### 模型供应商

在 **管理 → 模型** 中维护供应商。每个 provider 插件提供模型目录；凭据只保存在服务端，不会暴露给沙箱。

### Skill

在 **管理 → Skill** 中上传 Skill 压缩包，或从链接一次安装多个 Skill。Skill 包有数量与体积上限，脚本仅在沙箱运行时中执行。

piwork 同时内置一组系统 Skill，无需上传即可在每个部署中使用：文件任务路由、Office 文档处理、PDF 阅读、图片处理、图片生成、品牌设计和 Skill 创作。它们标记为**系统内置**，随 piwork 版本更新，可以停用但不能删除。源码位于 `system-skills/`，新增系统 Skill 的命名规则与描述规范也在这里。

### 项目工作区

创建项目，上传文档与图片作为资料，即可在项目聊天中使用完整上下文。项目聊天固定走沙箱运行时。

### 沙箱运行时（可选）

默认全部进程内执行。启用沙箱执行：

<details>
<summary>环境变量</summary>

```bash
PIWORK_SANDBOX_PROVIDER=docker          # docker | opensandbox；不设置 = 进程内
PIWORK_SANDBOX_IMAGE=pi-runtime:dev     # 在仓库根目录构建，见下方
PIWORK_SANDBOX_CLI_PATH=/opt/pi/node_modules/@earendil-works/pi-coding-agent/dist/bundle/cli.js

# OpenSandbox 另需：
# OPENSANDBOX_DOMAIN=...
# OPENSANDBOX_API_KEY=...
```

镜像在仓库根目录构建，预装内置系统 Skill 声明的全部依赖（`system-skills/*/requirements.txt`、LibreOffice、中文字体），Skill 脚本在沙箱内开箱即用：

```bash
docker build -f docker/pi-runtime/Dockerfile -t pi-runtime:dev .
# 网络受限或较慢时：--build-arg NPM_REGISTRY=… APT_MIRROR=… PIP_INDEX_URL=…
# 抠图模型（176 MB）可预先放到 docker/pi-runtime/assets/，见其中的 README。
```

</details>

### 联网搜索（可选）

联网搜索只在一个地方管理：**工具 → Pi 插件 → 联网搜索**。DeepSeek、Tavily、Brave、Exa 和 Google（SearchApi）随 piwork 内置，点「配置搜索」填写独立 API Key，再启用它或切换到它。默认不启用任何服务。凭据加密保存在数据库并留在宿主。聊天、沙箱会话与定时任务共用配置。未启用时搜索保持关闭。

要新增其他供应商，在同一个页签里点「上传搜索插件」上传它的 Pi 搜索插件包即可，不需要发布 piwork。参见[搜索接入指南](docs/search-provider-plugins.md)。


### 测试

```bash
pnpm exec tsc --noEmit        # 类型检查
pnpm test:unit                # 单元测试
pnpm test:runtime             # runtime 测试
pnpm test:search              # 联网搜索：网关、协议与包适配器
pnpm test:search:settings     # 联网搜索：后台域与搜索包
pnpm test:search:settings:db  # 联网搜索设置（需本地 PostgreSQL）
pnpm test:runtime:db          # DB 测试（需本地 PostgreSQL）
pnpm test                # Playwright E2E
pnpm check               # lint（Biome / Ultracite）
```

所有测试位于 `tests/`（单元测试 `tests/unit`，E2E `tests/e2e`）。

<p align="right">(<a href="#readme-top">回到顶部 ⬆️</a>)</p>

## 🧱 架构

每条聊天消息沿单一职责方向流转：

```mermaid
graph LR
    A[Chat route] --> B[RunManager]
    B --> C{Runtime backend routing}
    C -->|启用执行工具| D[SandboxRpc backend<br/>Docker / OpenSandbox]
    C -->|轻量对话| E[In-process backend]
    D --> F[Pi AgentSession]
    E --> F
    F --> G[Model provider plugins]
```

- 纯对话 run 保持进程内；启用执行工具的 run 路由到沙箱运行时，绝不静默降级。
- Runtime 事件归一化后流式输出到前端；run 与消息历史持久化到 PostgreSQL。
- 仓库约定见 [AGENTS.md](AGENTS.md)。完整架构文档在路线图中。

<p align="right">(<a href="#readme-top">回到顶部 ⬆️</a>)</p>

## 🧭 路线图

- [ ] 发布完整架构与运维文档
- [ ] CONTRIBUTING.md 与 SECURITY.md
- [ ] 更多界面语言
- [ ] OpenSandbox 生产级 provider 加固

<p align="right">(<a href="#readme-top">回到顶部 ⬆️</a>)</p>

## 🤝 贡献

欢迎提交 Issue 与 Pull Request！

- 提交信息使用**英文**并遵循 [Conventional Commits](https://www.conventionalcommits.org/)，例如 `feat(chat): ...`、`fix(runtime): ...`
- 修改代码前请先阅读 [AGENTS.md](AGENTS.md) 中的仓库约定
- 独立的贡献指南在路线图中

<p align="right">(<a href="#readme-top">回到顶部 ⬆️</a>)</p>

## 📄 开源协议

本项目基于 [Apache License 2.0](./LICENSE) 开源。**个人、研究、教学、企业内部及商业使用均无需支付开源许可费用，也无需向作者另行申请授权。**在遵守协议的前提下，可修改、转售、以自有品牌二次分发，或提供付费托管服务。

分发本项目或衍生作品时，请遵守协议第 4 条，包括：

- 向接收方提供协议副本。
- 在修改过的文件中明确标注修改，并保留适用的版权及署名声明。
- 按协议允许的形式保留 [NOTICE](./NOTICE) 中适用的署名信息。

**版权与署名：**Copyright © 2026 robotbird and piwork contributors，各自享有其相应贡献的版权。

**名称与 Logo：**Apache License 2.0 第 6 条不授予 piwork 名称或 Logo 的商标使用权，但允许为合理、惯常地说明作品来源及转载 NOTICE 内容而使用。品牌使用不应使人误认为衍生产品或托管服务由 piwork 官方提供或获得维护者背书。这不影响你依协议使用自有品牌分发代码的权利。

<p align="right">(<a href="#readme-top">回到顶部 ⬆️</a>)</p>

## 商业合作

如需付费部署协助、定制开发、系统集成、技术支持或品牌合作，欢迎发送邮件至 [robotbird798@gmail.com](mailto:robotbird798@gmail.com)，或通过[作者 GitHub 主页联系 robotbird](https://github.com/robotbird)。

<p align="right">(<a href="#readme-top">回到顶部 ⬆️</a>)</p>
