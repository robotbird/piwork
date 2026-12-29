<a id="readme-top"></a>

<div align="center">

<img src="public/piwork-logo.svg" alt="piwork logo" width="120" height="120">

# piwork

**An enterprise AI agent platform built on the [Pi Agent](https://github.com/earendil-works/pi) SDK — chat, skills, sandboxed execution, and organization management in a single Next.js app.**

[![License: Apache 2.0](https://img.shields.io/badge/License-Apache_2.0-blue.svg)](./LICENSE)
[![Next.js 16](https://img.shields.io/badge/Next.js_16-000000.svg?logo=nextdotjs&logoColor=white)](https://nextjs.org)
[![React 19](https://img.shields.io/badge/React_19-61DAFB.svg?logo=react&logoColor=black)](https://react.dev)
[![Pi Agent 1.12.0](https://img.shields.io/badge/Pi_Agent-1.12.0-7C3AED.svg)](https://www.npmjs.com/package/@earendil-works/pi-coding-agent)
[![Node >=22](https://img.shields.io/badge/node-%3E%3D22-339933.svg?logo=nodedotjs&logoColor=white)](https://nodejs.org)
[![Stars](https://img.shields.io/github/stars/robotbird/piwork.svg?style=social)](https://github.com/robotbird/piwork/stargazers)

[Quick Start](#-quick-start) · [Features](#-features) · [Report an Issue](https://github.com/robotbird/piwork/issues) · [Commercial Cooperation](#commercial-cooperation)

**English** | [简体中文](README.zh-CN.md)

</div>

<br />

<div align="center">
  <img src="screenshot/chat-home.png" width="800" alt="piwork — chat workspace" />
</div>

## ✨ Features

- 💬 **Multi-user AI chat** — streaming responses, file attachments, and a personal document library
- 🔌 **Model provider plugins** — DeepSeek, Tongyi, and ZhipuAI ship built-in; add your own with the provider SDK
- 🛠️ **Skills & Pi Packages** — manage agent skills in the admin console, including multi-select install from links; skill scripts run only inside a sandbox
- 🧱 **Sandboxed execution** — agent tools (`bash`/`read`/`write`/`edit`) execute in Docker- or OpenSandbox-backed runtimes, isolated from the host; pure chat stays in-process
- 📁 **Project workspaces** — attach documents and images as project sources, with per-project chat history
- ⏰ **Scheduled tasks** — cron-style recurring agent tasks with run history
- 🤝 **Chat collaboration** — share chats with teammates, live presence and typing indicators
- 🏢 **Organization management** — members, departments, and roles with per-role model permissions and token quotas
- 🔍 **Optional web search** — Five providers are built in, and more can be added by uploading a Pi search plugin. Supports dedicated credentials, connection tests and source links.
- 🌐 **Internationalization** — English and Simplified Chinese UI

<p align="right">(<a href="#readme-top">back to top ⬆️</a>)</p>

<details open>
<summary><b>📖 Table of Contents</b></summary>

- [✨ Features](#-features)
- [🖼️ Screenshots](#-screenshots)
- [📦 Installation](#-installation)
  - [Prerequisites](#prerequisites)
- [🚀 Quick Start](#-quick-start)
- [📖 Usage](#-usage)
- [🧱 Architecture](#-architecture)
- [🧭 Roadmap](#-roadmap)
- [🤝 Contributing](#-contributing)
- [📄 License](#-license)
- [Commercial Cooperation](#commercial-cooperation)

</details>

## 🖼️ Screenshots

<div align="center">
  <img src="screenshot/chat-home.png" width="780" alt="piwork — chat workspace" />
  <br /><br />
  <img src="screenshot/chat-research-sources.png" width="780" alt="piwork — web research with sources" />
  <br /><br />
  <img src="screenshot/admin-overview.png" width="780" alt="piwork — admin overview" />
</div>

<p align="right">(<a href="#readme-top">back to top ⬆️</a>)</p>

## 📦 Installation

### Prerequisites

- [Node.js](https://nodejs.org) >= 22
- [pnpm](https://pnpm.io) 10.32.1 (`corepack enable`)
- A [PostgreSQL](https://www.postgresql.org) database

### Install dependencies

```bash
corepack enable
pnpm install
```

<p align="right">(<a href="#readme-top">back to top ⬆️</a>)</p>

## 🚀 Quick Start

1. Configure environment variables (see [.env.example](.env.example)):

   ```bash
   cp .env.example .env.local
   # set POSTGRES_URL, AUTH_SECRET, and at least one model API key
   ```

2. Apply the database schema and start the dev server:

   ```bash
   pnpm db:migrate
   pnpm dev
   ```

3. Open <http://localhost:3000>, register an account, then configure a provider (API key) under **Admin → Models**.
4. Start chatting. The chat path never falls back to a static model — if the model catalog is empty, configure a provider first.

<p align="right">(<a href="#readme-top">back to top ⬆️</a>)</p>

## 📖 Usage

### Model providers

Manage providers under **Admin → Models**. Each provider plugin supplies the model catalog; credentials are stored server-side and never exposed to sandboxes.

### Skills

Under **Admin → Skills**, upload skill archives or install multiple skills at once from a link. Skill bundles are size- and count-limited, and skill scripts execute only inside the sandbox runtime.

piwork also ships with built-in system skills, available in every deployment without an upload: file task routing, Office document processing, PDF reading, image processing, image generation, brand design and skill authoring. They are marked **Built-in**, follow the piwork release, and can be disabled but not deleted. Their source lives in `system-skills/`, together with the naming and description rules for adding more.

### Project workspaces

Create a project, upload documents and images as sources, and chat with the full project context. Project chats always run through the sandboxed runtime.

### Sandbox runtime (optional)

By default everything runs in-process. To enable sandboxed execution:

<details>
<summary>Environment variables</summary>

```bash
PIWORK_SANDBOX_PROVIDER=docker          # docker | opensandbox; unset = in-process
PIWORK_SANDBOX_IMAGE=pi-runtime:dev     # build from the repository root, see below
PIWORK_SANDBOX_CLI_PATH=/opt/pi/node_modules/@earendil-works/pi-coding-agent/dist/bundle/cli.js

# OpenSandbox additionally requires:
# OPENSANDBOX_DOMAIN=...
# OPENSANDBOX_API_KEY=...
```

Build the image from the repository root. It preinstalls everything the built-in system skills declare (`system-skills/*/requirements.txt`, LibreOffice, CJK fonts), so their scripts run inside the sandbox out of the box:

```bash
docker build -f docker/pi-runtime/Dockerfile -t pi-runtime:dev .
# Restricted or slow networks: --build-arg NPM_REGISTRY=… APT_MIRROR=… PIP_INDEX_URL=…
# The background-removal model (176 MB) can be pre-fetched into docker/pi-runtime/assets/, see the README there.
```

</details>

### Web search (optional)

Web search is managed in one place: **Tools → Pi packages → Web search**. DeepSeek, Tavily, Brave, Exa and Google (SearchApi) ship with piwork: choose **Configure search**, enter the API key, then enable the service or switch to it. No service is enabled by default. Credentials are encrypted in the database and stay on the host. Chat, sandbox sessions and scheduled tasks share this configuration. Search stays off until a service is enabled.

To add another provider, choose **Upload search plugin** on the same tab and upload its Pi search plugin package; no piwork release is needed. See the [package example](plugins/pi-search-searchapi/package.json).


### Testing

```bash
pnpm exec tsc --noEmit        # type check
pnpm test:unit                # unit tests
pnpm test:runtime             # runtime tests
pnpm test:search              # web search: gateway, protocol and the package adapter
pnpm test:search:settings     # web search: admin domain and search packages
pnpm test:search:settings:db  # web search settings against PostgreSQL (needs a local database)
pnpm test:runtime:db          # DB tests (needs local PostgreSQL)
pnpm test                # Playwright E2E
pnpm check               # lint (Biome via Ultracite)
```

All tests live under `tests/` (unit in `tests/unit`, E2E in `tests/e2e`).

<p align="right">(<a href="#readme-top">back to top ⬆️</a>)</p>

## 🧱 Architecture

Every chat message flows through one direction of responsibility:

```mermaid
graph LR
    A[Chat route] --> B[RunManager]
    B --> C{Runtime backend routing}
    C -->|execution tools enabled| D[SandboxRpc backend<br/>Docker / OpenSandbox]
    C -->|lightweight chat| E[In-process backend]
    D --> F[Pi AgentSession]
    E --> F
    F --> G[Model provider plugins]
```

- Pure-conversation runs stay in-process; runs with execution tools are routed to a sandboxed runtime — never silently downgraded.
- Runtime events are normalized and streamed to the UI; runs and message history persist in PostgreSQL.
- See [AGENTS.md](AGENTS.md) for repository conventions. Full architecture docs are on the roadmap.

<p align="right">(<a href="#readme-top">back to top ⬆️</a>)</p>

## 🧭 Roadmap

- [ ] Publish full architecture and operations documentation
- [ ] CONTRIBUTING.md and SECURITY.md
- [ ] More UI languages
- [ ] OpenSandbox production provider hardening

<p align="right">(<a href="#readme-top">back to top ⬆️</a>)</p>

## 🤝 Contributing

Issues and pull requests are welcome!

- Write commit messages **in English** following [Conventional Commits](https://www.conventionalcommits.org/) — for example `feat(chat): ...` or `fix(runtime): ...`
- Read [AGENTS.md](AGENTS.md) for repository conventions before making changes
- A dedicated contributing guide is on the roadmap

<p align="right">(<a href="#readme-top">back to top ⬆️</a>)</p>

## 📄 License

Distributed under the [Apache License 2.0](./LICENSE). **Personal, research, educational, internal business, and commercial use are permitted without license fees or additional permission from the author.** This includes modification, resale, redistribution under your own brand, and paid hosting, subject to the license terms.

When redistributing the project or derivative works, comply with Section 4 of the license, including:

- Provide a copy of the license to recipients.
- Clearly mark modified files and retain applicable copyright and attribution notices.
- Include applicable attribution notices from [NOTICE](./NOTICE) in one of the forms allowed by the license.

**Copyright and attribution:** Copyright © 2026 robotbird and piwork contributors, each for their respective contributions.

**Names and logos:** Section 6 of Apache License 2.0 does not grant trademark rights in the piwork name or logo, except for reasonable and customary use to describe the origin of the work and reproduce NOTICE content. Branding should not imply that a derivative product or hosted service is an official piwork offering or is endorsed by the maintainers. This does not restrict your right to redistribute the code under your own brand in compliance with the license.

<p align="right">(<a href="#readme-top">back to top ⬆️</a>)</p>

## Commercial Cooperation

For paid deployment assistance, custom development, systems integration, technical support, or brand partnerships, please email [robotbird798@gmail.com](mailto:robotbird798@gmail.com) or [contact robotbird via the author's GitHub profile](https://github.com/robotbird).

<p align="right">(<a href="#readme-top">back to top ⬆️</a>)</p>
