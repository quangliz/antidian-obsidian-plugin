<p align="center">
  <img src="assets/logo.png" alt="Antidian logo" width="120">
</p>

<h1 align="center">Antidian</h1>

<p align="center">
  <strong>Antigravity for Obsidian.</strong><br>
  在 Obsidian 中与笔记库协同对话，让 Google Antigravity Agent 安全地检索、阅读、改写与就地编辑笔记。<br>
  每一次改动都支持行内预览审批，并在应用后支持带冲突检测的撤销与重做。
</p>

<p align="center">
  <img alt="Desktop only" src="https://img.shields.io/badge/platform-desktop-555">
  <a href="ARCHITECTURE.md"><img alt="Architecture" src="https://img.shields.io/badge/docs-architecture-7C3AED"></a>
  <a href="LICENSE"><img alt="License: 0BSD" src="https://img.shields.io/badge/license-0BSD-555"></a>
</p>

<p align="center">
  <a href="obsidian://show-plugin?id=antidian"><strong>在 Obsidian 中打开</strong></a> ·
  <a href="ARCHITECTURE.md">架构说明</a> ·
  <a href="https://github.com/xdHotaru/antidian-obsidian-plugin/issues">反馈问题</a>
</p>

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="assets/screenshot-dark.png">
  <img alt="Antidian 在 Obsidian 中的行内编辑审批预览" src="assets/screenshot-light.png">
</picture>

Antidian 在后台通过 **ACP (Agent Client Protocol)** 驱动官方 **Antigravity CLI (`agy`)**，并通过内置本地 **MCP Server** 为其提供受控的 Obsidian 笔记库访问能力。无需迁移目录结构，也无需额外 Schema 或特定笔记格式，即可直接用于你的现有仓库。

---

## 功能特性

### 原有核心能力

- **侧边栏多模态对话**：围绕当前打开的笔记提问，使用 `@` 引用其他笔记或开启网络搜索，支持拖拽/粘贴图片、音频、视频或本地文件；支持按会话切换模型与思考深度，对话流输出时可自由向上翻阅并用 **Jump to latest** 一键回到底部。
- **行内 Diff 审批与待审修改栏**：AI 提议的改动（包含 `replace_block` 多片段原子编辑）会直接以 Diff 形式嵌入对应笔记中，可单处 **Accept / Reject**，也可通过停靠在底部的待审栏逐一跳转或一键全部通过/拒绝。
- **冲突感知的撤销与重做**：每次应用的写入都会记录修改前快照（保存在插件目录 `change-history.json` 中，跨重启保留）。回滚前若检测到文件在 AI 修改后又被手动编辑过，会弹窗提示冲突；已撤销的变更也可在 **Agent changes** 窗口中执行 **Redo** 恢复。
- **Vault 感知工具集**：Agent 可读取目录结构与概览（`get_vault_overview`）、搜索笔记内容、检查正反链关系（`inspect_links`），并通过 Obsidian 原生接口移动或删除笔记（移动自动更新双链，删除遵循 Obsidian 回收站设置）。
- **斜杠命令与仓库规范**：输入 `/` 调用 `agy` 提供的命令与技能（每个命令同时注册为 `Antidian: Run /<name>`，可绑定快捷键并在选中文本上执行）；对话开始时自动读取库根目录的 `AGENTS.md`、`GEMINI.md` 及 `.agents/rules/` 规则文件（单文件上限 24 KB）。
- **MCP 扩展与伴生插件**：在 **Settings → Antidian → MCP servers** 中支持零配置自动发现本地 `*-antidian` 伴生插件（如 Excalidraw MCP），也可手动添加、编辑、启停本地 `stdio` 或远程 `HTTP` MCP 服务器（与 `mcp_config.json` 同步）。
- **成果沉淀与会话管理**：支持将整段回复或划线摘录直接插入当前笔记、转为新笔记、导出完整对话为笔记；支持按时间分组、置顶（Pin）、归档（Archive）、分叉（Fork）、搜索以及回退重试会话回合。

### 新增与增强能力

- **Zen 浮动对话模式（Zen Mode）**
  - **收起侧边栏自动浮现**：当包含 Antidian 的左右侧边栏收起时，编辑区底部中央自动悬浮紧凑对话面板；空会话呈单行药丸输入条，有对话历史时上方附带单行状态预览抽屉（支持通过设置或命令 `Antidian: Toggle zen mode` 开关）。
  - **自适应布局与流畅微交互**：输入区根据文本长度、换行与附件自动在单行胶囊与堆叠布局间切换；内置 `requestAnimationFrame` 合批刷新与 SVG 贴合外框；回答预览栏实时显示思考中（`thinking`）、工具调用阶段（带对应工具图标）及回合完成耗时态样式。
  - **鼠标悬停自动展开**：将鼠标悬停在 Zen 模式折叠态的 AI 回答预览栏上（默认 `180ms` 防误触延迟），会自动展开对话历史抽屉以便快速查阅，且不抢占当前输入焦点；也可通过点击预览栏、`Esc`、点击面板外部或命令随时收起。
  - **面板内会话管理与窗口切换**：Zen 栏内集成会话搜索菜单（`/sessions`）、新建对话（`/new`）与多折叠窗口快速切换按钮。
  - **自由拖拽与键盘定位**：支持按住底部 grip 拖拽移动浮动面板（靠近默认停靠位置自动吸附，双击恢复停靠），聚焦 grip 时可用方向键 / `Shift+方向键` 步进移动、`Home` 键复位。
  - **Windows 剪贴板与焦点完全隔离**：在 Zen 输入框与历史区通过 Obsidian `Scope` 及 `window` 捕获阶段拦截，避免 `Ctrl+C` / `Ctrl+X` / `Ctrl+V` / `Ctrl+A` 穿透到后台 Markdown 编辑器，支持纯文本、截图及本地文件粘贴。
- **编辑器内联 AI 修改（Inline Edit）**
  - 在 Markdown 编辑模式下通过右键菜单 `Inline edit with Antidian` 或命令 `Antidian: Inline edit` 直接在光标位置或选中文本旁唤起就地修改框，支持选区替换与行间插入、附带上下文引用文件，并以词级 Diff 高亮预览后决定接受或放弃。
- **运行期提示队列与实时引导（Queue & Steer）**
  - 当 Agent 正在生成时无需干等：继续输入后按 `Enter` 可将后续指令加入队列（连续入队自动合并，完整保留芯片、选区与附件并在当前回合结束后自动接续）；按 `Ctrl+Enter` / `Cmd+Enter` 可立即触发引导（Steer）。
- **输入历史快速回溯（Prompt History Recall）**
  - 在空输入框按 `ArrowUp` / `ArrowDown` 可按会话回溯之前发送过的提示词，按 `Escape` 退出回溯。
- **Vault Skills 可视化管理**
  - 在 **Settings → Antidian → Vault skills** 中直接新建、编辑、重命名、校验、修复异常或删除 `.agents/skills/*/SKILL.md` 工作流技能，自动校验可移植命名规范（短横线小写、排除保留字/Windows 设备名），创建后立即可通过 `/` 触发。
- **Canvas、内置浏览器与焦点选区高亮保持**
  - 除 Markdown 文本选区外，额外感知 **Obsidian Canvas** 选中节点以及内置 **Browser/Webview** 中的网页划词并注入上下文。
  - 从编辑器选好文字后切入 Antidian 侧边栏或 Zen 输入框时，通过 CM6 选区装饰（源码/实时预览模式）与 CSS Custom Highlight（阅读视图）持续保留视觉选区高亮，不再一点击输入框就丢失选区范围提示。
- **自动生成标题与多设备配置覆盖**
  - **自动会话标题**：首轮回复完成后若后端未提供标题，自动总结生成简短标题（可在设置中关闭）。
  - **按主机区分设备配置**：`cliPathsByHost` 与 `caCertificatesByHost` 按设备主机名隔离保存自定义 CLI 路径与根证书路径，同步 `.obsidian` 到多台电脑时互不干扰。
  - **Windows 运行稳定性优化**：直接解析 Node `.cmd/.bat` shim 配合 `windowsHide: true` 启动进程，消除启动期挂起/弹窗与冗余 `/usage` 阻塞，兼容新版 `agy` 文本 TSV 与旧版 JSON 配额输出并增加超时强杀保护。

---

## 安装与环境要求

**环境要求**：Obsidian 桌面端 `1.7.2+`（Windows / macOS / Linux，不支持移动端）与可用的 Google 账号。

1. 将编译产物 `main.js`、`manifest.json`、`styles.css` 放入你的笔记库插件目录：`<vault>/.obsidian/plugins/antidian/`（或通过 Release 包 / 社区插件市场安装）。
2. 在 Obsidian 中打开 **设置 → 第三方插件** 并启用 **Antidian**。
3. 点击左侧边栏图标或执行 `Antidian: Open sidebar` 打开面板，点击 **Sign in with Google** 完成登录（若本地尚未安装 `agy`，插件会自动下载至用户目录并校验后运行）。

---

## 日常使用指南

- **输入与快捷操作**：
  - `@`：引用仓库内笔记、当前活跃上下文或开启网络搜索。
  - `/`：触发 `agy` 斜杠命令或 `.agents/skills/` 本地工作流技能。
  - `Shift+Tab`：在 `Ask` → `Plan` → `Auto` 三种权限模式间循环切换。
  - `Enter`：发送消息；Agent 运行中按 `Enter` 加入后续队列，`Ctrl/Cmd+Enter` 立即 Steer 引导。
  - `ArrowUp` / `ArrowDown`：在输入框首尾行回溯当前会话历史提示词。
  - 选中文本/文件右键菜单：通过 **Add to Antidian** 发送选区或文件给对话，或通过 **Inline edit with Antidian** 原地改写。
- **权限模式说明**：

| 模式 | 读取笔记 | 写入/修改笔记 | 适用场景 |
| --- | --- | --- | --- |
| **Ask**（默认） | 自动 | 每次修改需人工 **Accept** | 日常审阅与精准修改 |
| **Plan** | 自动 | 禁止写入，仅生成方案 | 审查、对比、列提纲 |
| **Auto** | 自动 | 校验通过后直接应用 | 批量机械整理 |

> 无论处于哪种模式，所有编辑操作都会校验目标路径必须位于当前 Vault 内、文件自读取后未被外部改动且待替换片段唯一匹配。

---

## 命令列表

| 命令 | 说明 |
| --- | --- |
| `Antidian: Open sidebar` | 打开 Antidian 侧边栏并聚焦输入框 |
| `Antidian: Toggle zen mode` | 显隐当前折叠侧边栏对应的 Zen 浮动面板 |
| `Antidian: Toggle zen mode history` | 展开或收起 Zen 模式对话历史抽屉 |
| `Antidian: Focus zen mode input` | 直接聚焦当前可见的 Zen 输入框 |
| `Antidian: Switch zen mode chat window` | 在多个折叠的 Antidian 窗口之间切换 |
| `Antidian: New conversation` | 开启新对话并聚焦输入区（优先作用于当前 Zen 面板） |
| `Antidian: Search conversations` | 打开会话列表并聚焦搜索框 |
| `Antidian: Cycle permission mode` | 在 Ask / Plan / Auto 模式间切换 |
| `Antidian: Toggle active note context` | 开启或关闭自动附加当前笔记上下文 |
| `Antidian: Add selection to chat` | 将当前选中文本连同行号范围发送至对话 |
| `Antidian: Inline edit` | 在当前光标/选区处打开编辑器内联 AI 修改 |
| `Antidian: Accept pending inline diff change` / `Reject …` | 同意或拒绝当前笔记内显示的行内 Diff 修改 |
| `Antidian: Jump to next pending change` | 跳转到下一个待审批变更文件并滚动定位 |
| `Antidian: Approve all pending changes` / `Reject all …` | 批量通过或拒绝所有待审批修改 |
| `Antidian: Undo last agent change` | 回滚最近一次已应用的 Agent 修改（含冲突检测） |
| `Antidian: Show agent change history` | 打开 **Agent changes** 变更历史与重做窗口 |
| `Antidian: Insert last response into active note` | 将最新一条 AI 回复插入当前编辑器光标处 |
| `Antidian: Create note from last response` | 根据最新一条 AI 回复新建笔记 |
| `Antidian: Save conversation to note` | 将当前完整对话导出保存为 Vault 笔记 |
| `Antidian: Edit vault instructions` | 创建或打开库根目录 `AGENTS.md` |
| `Antidian: Run /<name>` | 执行任意 slash command 或 Vault skill（如有选区则一并传入） |

---

## 架构与工作原理

<p align="center">
  <img src="assets/how-it-works.svg" alt="Antidian 通过 ACP 与本地 agy 进程通信，并通过本地 MCP Server 提供 Obsidian Vault 工具" width="920">
</p>

- **`agy` 进程（ACP 客户端）**：负责底层模型调度、工具循环、会话持久化、斜杠命令与配额查询。
- **Antidian（Obsidian 插件 + 本地 MCP Server）**：在 `127.0.0.1` 仅面向本地提供带 Bearer Token 校验的 Vault MCP 工具，并承担 UI 渲染、上下文编译、Inline Edit、Zen Mode、行内 Diff 审批及撤销历史快照。

详细信息请参阅 [ARCHITECTURE.md](ARCHITECTURE.md)。

---

## 隐私与网络说明

- **发送到 Google 的数据**：使用你的 Google 账号通过 `agy` 将提示词、附加媒体文件及对话期间主动读取的笔记上下文发送给 Google Antigravity 后端；不会全库上传。默认关闭 **Include open tabs**（开启后仅附带其余标签页的标题、结构和大纲信息，不含正文）。
- **本地存储与零遥测**：插件自身不包含任何遥测/统计代码；变更前快照保存在插件目录 `change-history.json`（上限约 5 MB），所有数据均保留在本地（除非自行同步 `.obsidian` 目录）。

---

## 开发与构建

```bash
npm install     # 安装依赖
npm run dev     # 开发监听构建
npm test        # 运行核心单元测试（node:test，Windows 建议使用定向测试避免 POSIX shebang 测试项）
npm run lint    # 使用 Obsidian ESLint 规则检查代码
npm run build   # TypeScript 类型检查 + esbuild 生产打包
```

构建完成后，将根目录生成的 `main.js`、`manifest.json` 和 `styles.css` 复制到 `<vault>/.obsidian/plugins/antidian/`（或在 Obsidian 中重载插件）即可生效。项目规范与模块设计可参考 [AGENTS.md](AGENTS.md) 与 [ARCHITECTURE.md](ARCHITECTURE.md)。

---

## 开源协议

[0BSD](LICENSE)。Antidian 是一个独立的开源 Obsidian 插件，与 Obsidian 官方及 Google 无隶属或官方合作关系。
