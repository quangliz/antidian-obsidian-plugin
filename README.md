<p align="center">
  <img src="assets/logo.png" alt="Antidian logo" width="120">
</p>

<h1 align="center">Antidian</h1>

<p align="center">
  <strong>Antigravity for Obsidian.</strong><br>
  Chat with your notes and let Google's Antigravity agent read, write, and edit them with you — with inline diff review and conflict-aware undo/redo.<br>
  在 Obsidian 中与笔记库协同对话，让 Google Antigravity Agent 安全地检索、阅读与就地编辑笔记，支持行内审批与冲突感知撤销/重做。
</p>

<p align="center">
  <img alt="Desktop only" src="https://img.shields.io/badge/platform-desktop-555">
  <a href="ARCHITECTURE.md"><img alt="Architecture" src="https://img.shields.io/badge/docs-architecture-7C3AED"></a>
  <a href="LICENSE"><img alt="License: 0BSD" src="https://img.shields.io/badge/license-0BSD-555"></a>
</p>

<p align="center">
  <a href="#简体中文"><strong>简体中文</strong></a> ·
  <a href="#english"><strong>English</strong></a> ·
  <a href="ARCHITECTURE.md">Architecture</a> ·
  <a href="https://github.com/xdHotaru/antidian-obsidian-plugin/issues">Issues</a>
</p>

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="assets/screenshot-dark.png">
  <img alt="Antidian in Obsidian showing inline edit diff approval" src="assets/screenshot-light.png">
</picture>

---

## 简体中文

Antidian 在后台通过 **ACP (Agent Client Protocol)** 驱动官方 **Antigravity CLI (`agy`)**，并通过内置本地 **MCP Server** 为其提供受控的 Obsidian 笔记库访问能力。无需迁移目录结构，也无需额外 Schema 或特定笔记格式，即可直接用于你的现有仓库。

### 功能特性

#### 原有核心能力

- **侧边栏多模态对话**：围绕当前打开的笔记提问，使用 `@` 引用其他笔记或开启网络搜索，支持拖拽/粘贴图片、音频、视频或本地文件；支持按会话切换模型与思考深度，对话流输出时可自由向上翻阅并用 **Jump to latest** 一键回到底部。
- **行内 Diff 审批与待审修改栏**：AI 提议的改动（包含 `replace_block` 多片段原子编辑）会直接以 Diff 形式嵌入对应笔记中，可单处 **Accept / Reject**，也可通过停靠在底部的待审栏逐一跳转或一键全部通过/拒绝。
- **冲突感知的撤销与重做**：每次应用的写入都会记录修改前快照（保存在插件目录 `change-history.json` 中，跨重启保留）。回滚前若检测到文件在 AI 修改后又被手动编辑过，会弹窗提示冲突；已撤销的变更也可在 **Agent changes** 窗口中执行 **Redo** 恢复。
- **Vault 感知工具集**：Agent 可读取目录结构与概览（`get_vault_overview`）、搜索笔记内容、检查正反链关系（`inspect_links`），并通过 Obsidian 原生接口移动或删除笔记（移动自动更新双链，删除遵循 Obsidian 回收站设置）。
- **斜杠命令与仓库规范**：输入 `/` 调用 `agy` 提供的命令与技能（每个命令同时注册为 `Antidian: Run /<name>`，可绑定快捷键并在选中文本上执行）；对话开始时自动读取库根目录的 `AGENTS.md`、`GEMINI.md` 及 `.agents/rules/` 规则文件（单文件上限 24 KB）。
- **MCP 扩展与伴生插件**：在 **Settings → Antidian → MCP servers** 中支持零配置自动发现本地 `*-antidian` 伴生插件（如 Excalidraw MCP），也可手动添加、编辑、启停本地 `stdio` 或远程 `HTTP` MCP 服务器（与 `mcp_config.json` 同步）。
- **成果沉淀与会话管理**：支持将整段回复或划线摘录直接插入当前笔记、转为新笔记、导出完整对话为笔记；支持按时间分组、置顶（Pin）、归档（Archive）、分叉（Fork）、搜索以及回退重试会话回合。

#### 新增与增强能力

- **Zen 浮动对话模式（Zen Mode）**
  - **收起侧边栏自动浮现**：当包含 Antidian 的左右侧边栏收起时，编辑区底部中央自动悬浮紧凑对话面板；空会话呈单行药丸输入条，有对话历史时上方附带单行状态预览抽屉（可通过设置或命令 `Antidian: Toggle zen mode` 开关）。
  - **自适应布局与流畅微交互**：输入区根据文本长度、换行与附件自动在单行胶囊与堆叠布局间切换；内置 `requestAnimationFrame` 合批刷新与 SVG 贴合外框；回答预览栏实时显示思考中（`thinking`）、工具调用阶段（带对应工具图标）及回合完成耗时态样式。
  - **鼠标悬停自动展开**：将鼠标悬停在 Zen 模式折叠态的 AI 回答预览栏上（默认 `180ms` 防误触延迟），会自动展开对话历史抽屉以便快速查阅，且不抢占当前输入焦点；也可通过点击预览栏、`Esc`、点击面板外部或命令随时收起。
  - **面板内会话管理与窗口切换**：Zen 栏内集成会话搜索菜单（`/sessions`）、新建对话（`/new`）与多折叠窗口快速切换按钮。
  - **自由拖拽与键盘定位**：支持按住底部 grip 拖拽移动浮动面板（靠近默认停靠位置自动吸附，双击恢复停靠），聚焦 grip 时可用方向键 / `Shift+方向键` 步进移动、`Home` 键复位。
  - **Windows 剪贴板与焦点完全隔离**：在 Zen 输入框与历史区通过 Obsidian `Scope` 及 `window` 捕获阶段拦截，避免 `Ctrl+C` / `Ctrl+X` / `Ctrl+V` / `Ctrl+A` 穿透到后台 Markdown 编辑器，支持纯文本、截图及本地文件粘贴。
- **编辑器内联 AI 修改（Inline Edit）**
  - 在 Markdown 编辑模式下通过右键菜单 `Inline edit with Antidian` 或命令 `Antidian: Inline edit` 直接在光标位置或选中文本旁唤起就地修改框，支持选区替换与行间插入、附带上下文引用文件，并以词级 Diff 高亮预览后决定接受或放弃。
- **运行期提示队列与实时引导（Queue & Steer）**
  - 当 Agent 正在生成时可继续输入：按 `Enter` 将后续指令加入队列（连续入队自动合并，完整保留芯片、选区与附件并在当前回合结束后自动接续）；按 `Ctrl+Enter` / `Cmd+Enter` 立即触发引导（Steer）。
- **输入历史快速回溯（Prompt History Recall）**
  - 在空输入框按 `ArrowUp` / `ArrowDown` 可按会话回溯之前发送过的提示词，按 `Escape` 退出回溯。
- **Vault Skills 可视化管理**
  - 在 **Settings → Antidian → Vault skills** 中直接新建、编辑、重命名、校验、修复异常或删除 `.agents/skills/*/SKILL.md` 工作流技能，自动校验可移植命名规范（短横线小写、排除保留字/Windows 设备名），创建后立即可通过 `/` 触发。
- **Canvas、内置浏览器与焦点选区高亮保持**
  - 除 Markdown 文本选区外，额外感知 **Obsidian Canvas** 选中节点以及内置 **Browser/Webview** 中的网页划词并注入上下文。
  - 从编辑器选好文字后切入 Antidian 侧边栏或 Zen 输入框时，通过 CM6 选区装饰（源码/实时预览模式）与 CSS Custom Highlight（阅读视图）持续保留视觉选区高亮。
- **自动生成标题与多设备配置覆盖**
  - **自动会话标题**：首轮回复完成后若后端未提供标题，自动总结生成简短标题（可在设置中关闭）。
  - **按主机区分设备配置**：`cliPathsByHost` 与 `caCertificatesByHost` 按设备主机名隔离保存自定义 CLI 路径与根证书路径，多台电脑同步 `.obsidian` 时互不干扰。
  - **Windows 运行稳定性优化**：直接解析 Node `.cmd/.bat` shim 并启用 `windowsHide: true` 启动进程，消除启动期挂起/弹窗与冗余 `/usage` 阻塞，兼容新版 `agy` 文本 TSV 与旧版 JSON 配额输出并增加超时强杀保护。

### 安装与环境要求

**环境要求**：Obsidian 桌面端 `1.7.2+`（Windows / macOS / Linux，不支持移动端）与可用的 Google 账号。

1. 将编译产物 `main.js`、`manifest.json`、`styles.css` 放入你的笔记库插件目录：`<vault>/.obsidian/plugins/antidian/`。
2. 在 Obsidian 中打开 **设置 → 第三方插件** 并启用 **Antidian**。
3. 点击左侧边栏图标或执行 `Antidian: Open sidebar` 打开面板，点击 **Sign in with Google** 完成登录（若本地尚未安装 `agy`，插件会自动下载至用户目录并校验后运行）。

### 日常使用与权限模式

- `@` 引用笔记或开启网络搜索；`/` 调用命令或 Vault skill；`Shift+Tab` 循环切换权限模式；`Enter` 发送或入队，`Ctrl/Cmd+Enter` 实时引导（Steer）；`ArrowUp` / `ArrowDown` 回溯历史输入；右键选中文本/文件可使用 **Add to Antidian** 或 **Inline edit with Antidian**。

| 模式 | 读取笔记 | 写入/修改笔记 | 适用场景 |
| --- | --- | --- | --- |
| **Ask**（默认） | 自动 | 每次修改需人工 **Accept** | 日常审阅与精准修改 |
| **Plan** | 自动 | 禁止写入，仅生成方案 | 审查、对比、列提纲 |
| **Auto** | 自动 | 校验通过后直接应用 | 批量机械整理 |

---

## English

Antidian runs the official **Antigravity CLI (`agy`)** in the background over **ACP (Agent Client Protocol)** and exposes controlled Obsidian vault tools via a built-in local **MCP server**. It works with your existing vault directly — no folder migration, schema, or custom note format required.

### Features

#### Core Features

- **Multimodal Sidebar Chat**: Ask about the active note, `@`-mention other notes or enable web search, and attach images, audio, video, or local files via drag-and-drop or paste. Switch models and thinking levels per conversation, scroll freely while streaming, and jump back with **Jump to latest**.
- **Inline Diff Review & Pending Bar**: Proposed edits (including multi-hunk atomic `replace_block` changes) appear inline inside notes with **Accept / Reject** actions, alongside a docked pending-changes bar to jump between waiting edits or decide all at once.
- **Conflict-Aware Undo & Redo**: Applied writes record pre-change snapshots in `change-history.json` (persisted across restarts). Antidian warns if a file was manually edited after the agent touched it, and undone changes can be re-applied with **Redo** from the **Agent changes** modal.
- **Vault-Aware Tools**: The agent inspects vault taxonomy (`get_vault_overview`), searches notes, traces links and backlinks (`inspect_links`), and moves or deletes notes through Obsidian itself (preserving wikilinks and respecting your trash preference).
- **Slash Commands & Vault Rules**: Invoke `agy` commands and skills via `/` (each also registered as `Antidian: Run /<name>` for hotkey binding, operating on selected text if present). Automatically loads `AGENTS.md`, `GEMINI.md`, and `.agents/rules/` at the start of each conversation (up to 24 KB per file).
- **MCP Servers & Companion Plugins**: Auto-discovers local `*-antidian` companion plugins (such as Excalidraw MCP) and lets you add, edit, or toggle custom `stdio` or `HTTP` MCP servers in **Settings → Antidian → MCP servers** (synced with `mcp_config.json`).
- **Conversation Management & Export**: Insert responses (or highlighted excerpts) into the active note, create new notes from replies, export full conversations, group and search sessions by recency, pin, archive, fork, or roll back turns.

#### New & Enhanced Features

- **Zen Mode (Floating Workspace Composer)**
  - **Auto-Surfaces on Sidebar Collapse**: Collapsing the sidebar containing Antidian reveals a compact floating composer centered at the bottom of the workspace (single-row pill when empty, paired with a compact activity drawer when history exists; toggleable via settings or `Antidian: Toggle zen mode`).
  - **Adaptive Layout & Real-Time Activity**: Automatically switches between single-row and stacked layouts based on draft length, line breaks, and attachments. Uses `requestAnimationFrame` render batching, SVG outline docking, and live phase indicators (`thinking`, tool icons, and completion duration styling).
  - **Hover-to-Expand AI Preview**: Hovering over the collapsed AI response preview bar (with a `180ms` hover-intent delay) automatically expands the history drawer without stealing input focus. Collapse via outside click, `Esc`, clicking the bar, or command.
  - **Integrated Session Controls**: Includes in-panel session search (`/sessions`), new conversation (`/new`), and multi-window switching across collapsed Antidian panes.
  - **Draggable Dock & Keyboard Positioning**: Drag the bottom grip to reposition the floating panel (auto-snaps near the default dock; double-click or press `Home` to reset; arrow keys / `Shift+Arrow` for fine adjustment).
  - **Clipboard & Focus Isolation on Windows**: Intercepts `Ctrl+C` / `Ctrl+X` / `Ctrl+V` / `Ctrl+A` via Obsidian `Scope` and `window` capture-phase listeners so shortcuts never leak into the background Markdown editor, while preserving text, screenshot, and file-path paste.
- **Inline Editor AI Edit**: Trigger `Antidian: Inline edit` or the editor context menu **Inline edit with Antidian** to open an in-place prompt widget at the cursor or selection, supporting selection replacement, between-line insertion, context files, and word-level diff preview.
- **Turn Queue & Live Steer**: While the agent is running, press `Enter` to queue follow-up prompts (automatically merging consecutive queued items with chips, selections, and media) or press `Ctrl/Cmd+Enter` to steer immediately.
- **Prompt History Recall**: Press `ArrowUp` / `ArrowDown` in an empty composer to cycle through previous prompts in the current conversation (`Escape` to exit recall).
- **Vault Skills Manager**: Create, edit, rename, validate, repair, and trash `.agents/skills/*/SKILL.md` workflows under **Settings → Antidian → Vault skills**, immediately available via `/`.
- **Canvas, Browser Selection & Persistent Selection Highlight**: Captures **Obsidian Canvas** node selections and built-in **Browser/Webview** text selections in addition to editor selections, and preserves visual selection highlights in both CM6 editors and Reading View when focus moves to Antidian or Zen Mode.
- **Auto-Title & Multi-Host Config**: Automatically generates a short session title after the first reply when none is provided; supports per-hostname overrides (`cliPathsByHost`, `caCertificatesByHost`) for synced vaults; improves Windows stability by resolving Node `.cmd/.bat` shims directly with `windowsHide: true`, removing blocking startup `/usage` probes, and supporting both legacy JSON and TSV quota output with timeout protection.

### Install & Requirements

**Requirements**: Obsidian Desktop `1.7.2+` (Windows / macOS / Linux; mobile is not supported) and a Google account.

1. Place `main.js`, `manifest.json`, and `styles.css` in `<vault>/.obsidian/plugins/antidian/`.
2. Enable **Antidian** under **Settings → Community plugins**.
3. Open the sidebar (`Antidian: Open sidebar`) and click **Sign in with Google** (if `agy` is missing, Antidian downloads and verifies it automatically).

### Permission Modes

| Mode | Reading notes | Editing notes | Best for |
| --- | --- | --- | --- |
| **Ask** (default) | Automatic | Each edit waits for **Accept** | Everyday review & precision edits |
| **Plan** | Automatic | Blocked | Auditing, comparing, outlining |
| **Auto** | Automatic | Valid edits apply at once | Repetitive batch cleanup |

---

## Commands / 命令列表

| Command | Description / 说明 |
| --- | --- |
| `Antidian: Open sidebar` | Open the chat sidebar and focus the composer / 打开侧边栏并聚焦输入框 |
| `Antidian: Toggle zen mode` | Show or hide the floating Zen panel / 显隐 Zen 浮动面板 |
| `Antidian: Toggle zen mode history` | Expand or collapse Zen conversation history / 展开或收起 Zen 历史抽屉 |
| `Antidian: Focus zen mode input` | Focus the active Zen composer / 聚焦 Zen 输入框 |
| `Antidian: Switch zen mode chat window` | Cycle between collapsed Antidian panes / 切换折叠的 Antidian 窗口 |
| `Antidian: New conversation` | Start a fresh conversation / 开启新对话 |
| `Antidian: Search conversations` | Open session drawer with search focused / 打开会话搜索 |
| `Antidian: Cycle permission mode` | Switch Ask / Plan / Auto / 切换权限模式 |
| `Antidian: Toggle active note context` | Toggle automatic active-note context / 开关当前笔记上下文 |
| `Antidian: Add selection to chat` | Send selected text with line range / 发送选区到对话 |
| `Antidian: Inline edit` | Open inline AI edit at cursor or selection / 打开编辑器内联修改 |
| `Antidian: Accept pending inline diff change` / `Reject …` | Accept or reject active inline diff / 审批当前内联 Diff |
| `Antidian: Jump to next pending change` | Open next file with waiting edits / 跳转到下一处待审修改 |
| `Antidian: Approve all pending changes` / `Reject all …` | Decide all waiting edits at once / 批量审批或拒绝 |
| `Antidian: Undo last agent change` | Roll back the latest applied change / 撤销最近一次变更 |
| `Antidian: Show agent change history` | Open the **Agent changes** history & redo modal / 打开变更历史与重做 |
| `Antidian: Insert last response into active note` | Insert latest reply at cursor / 插入最新回复到光标处 |
| `Antidian: Create note from last response` | Create a new note from latest reply / 由最新回复新建笔记 |
| `Antidian: Save conversation to note` | Export conversation into your vault / 导出对话为笔记 |
| `Antidian: Edit vault instructions` | Create or open `AGENTS.md` / 编辑仓库规则 `AGENTS.md` |
| `Antidian: Run /<name>` | Run any slash command or Vault skill / 执行斜杠命令或本地技能 |

---

## Architecture / 架构说明

<p align="center">
  <img src="assets/how-it-works.svg" alt="Antidian communicates with agy over ACP and exposes vault tools through a local MCP server" width="920">
</p>

See [ARCHITECTURE.md](ARCHITECTURE.md) for the full design.

## Development / 开发与构建

```bash
npm install     # install dependencies / 安装依赖
npm run dev     # watch build / 开发监听构建
npm test        # core unit tests / 运行核心单元测试
npm run lint    # ESLint with Obsidian rules / 代码规范检查
npm run build   # typecheck and production bundle / 类型检查与生产打包
```

Copy `main.js`, `manifest.json`, and `styles.css` into `<vault>/.obsidian/plugins/antidian/` to test locally.

## License

[0BSD](LICENSE). Antidian is an independent, open-source plugin and is not affiliated with Obsidian or Google.
