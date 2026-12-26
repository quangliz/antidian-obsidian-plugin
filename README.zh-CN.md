<p align="center">
  <img src="assets/logo.png" alt="Antidian logo" width="120">
</p>

<h1 align="center">Antidian</h1>

<p align="center">
  <strong>免费的 Obsidian AI 智能体，由 Gemini 和 Google Antigravity 驱动。</strong><br>
  它通过 Obsidian 本身处理你的笔记，它的修改可以审阅，也可以撤销。<br>
  用 Google 账号登录，无需 API 密钥。
</p>

<p align="center">
  <a href="obsidian://show-plugin?id=antidian"><img alt="Obsidian downloads" src="https://img.shields.io/badge/dynamic/json?url=https%3A%2F%2Fraw.githubusercontent.com%2Fobsidianmd%2Fobsidian-releases%2Fmaster%2Fcommunity-plugin-stats.json&query=%24%5B%22antidian%22%5D.downloads&label=downloads&logo=obsidian&color=7C3AED"></a>
  <a href="https://github.com/quangliz/antidian-obsidian-plugin/releases/latest"><img alt="Latest release" src="https://img.shields.io/github/v/release/quangliz/antidian-obsidian-plugin?sort=semver&color=7C3AED"></a>
  <img alt="Desktop only" src="https://img.shields.io/badge/platform-desktop-555">
  <a href="LICENSE"><img alt="License: 0BSD" src="https://img.shields.io/github/license/quangliz/antidian-obsidian-plugin?color=555"></a>
</p>

<p align="center">
  <a href="obsidian://show-plugin?id=antidian"><strong>在 Obsidian 中安装</strong></a> ·
  <a href="https://quangliz.github.io/antidian-obsidian-plugin/">官网</a> ·
  <a href="GUIDE.zh-CN.md">使用指南</a> ·
  <a href="https://github.com/quangliz/antidian-obsidian-plugin/issues">反馈问题</a>
</p>

<p align="center">
  <a href="README.md">English</a> · <strong>简体中文</strong>
</p>

> 本文是 [README.md](README.md) 的中文译本，已同步至 1.8.1 版。如有出入，以英文版为准。插件界面目前只有英文，因此下文中的按钮、设置和命令名称保留英文原文。

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="assets/screenshot-dark.png">
  <img alt="Obsidian 中的 Antidian：智能体读取 Lease 笔记，算出续约截止日期，并提议在 Weekly plan 的 Friday 下新增一项任务。任务按最终的样子直接显示在笔记中，附带 Raw 切换以及 Accept 和 Reject 按钮，侧边栏中同一处修改正在等待批准。" src="assets/screenshot-light.png">
</picture>

Antidian 是一款免费、开源的 Obsidian AI 插件。在侧边栏中询问你的笔记，让运行 Gemini 模型的 Google Antigravity 智能体和你一起搜索、阅读和编辑笔记，直接用在你现有的仓库（vault）上。

## 为什么选择 Antidian

Claude Code、Codex、Gemini CLI 等编程智能体也能在仓库文件夹里工作，已有不少插件把它们带进 Obsidian。但它们看到的是文件，而不是 Obsidian。Antidian 为笔记而生：

- **通过 Obsidian 工作，而不是绕过它。** 智能体没有 shell，它自带的文件工具既打不开你的仓库，也无法写入任何位置。它只能通过 Obsidian 访问笔记，因此移动笔记时会更新指向它的链接，删除笔记时遵循你的回收站设置。
- **在笔记内审阅修改。** 提议的修改直接显示在原处，按笔记渲染后的样子呈现：改动的词语高亮，表格、公式和图表显示修改前后。选择 **Accept** 或 **Reject**，或点击 **Raw** 查看逐行差异。
- **未经检查的修改不会生效。** 只有当修改位于仓库内、笔记自智能体读取后没有变化、且要替换的文本恰好只出现一处时，修改才会被应用。即使在 Auto 模式下，删除、会改写链接的移动、删除属性和大段删除也会等你确认。
- **撤销在重启后依然有效。** 每次应用的修改都保留修改前的笔记快照。如果你之后又编辑过该笔记，撤销前会先提醒你；**Redo** 可以把修改重新应用。无需 Git。
- **按仓库原本的样子理解它。** 文件夹、标签、属性、链接、反向链接、日记和模板都来自 Obsidian 自己的索引。无需模式（schema）、迁移文件夹或建立嵌入索引。在 `AGENTS.md` 中描述你的约定，可以针对整个仓库，也可以针对某个文件夹。
- **能看到发送了什么。** 每条回复都有追踪（Trace），列出每次工具调用、耗时，以及模型收到的确切内容。Antidian 从不上传整个仓库。
- **免费。** 用 Google 账号登录，无需 API 密钥。Antidian 可以使用 Google Antigravity 的免费方案，但受其用量限制。

## 安装

需要 Obsidian 桌面版 `1.7.2+` 和一个 Google 账号。Antidian 不支持移动端。

1. [在 Obsidian 中打开 Antidian](obsidian://show-plugin?id=antidian)，然后点击 **Install** 和 **Enable**。如果链接打不开，请在 **设置 → 第三方插件 → 浏览**（英文界面为 Settings → Community plugins → Browse）中搜索 *Antidian*。
2. 点击左侧功能区的图标打开侧边栏，或运行 `Antidian: Open sidebar`。
3. 点击 **Sign in with Google**。如果尚未安装 Antigravity CLI（`agy`），Antidian 会先自动下载。

从 Anti-dian 迁移？请看[使用指南](GUIDE.zh-CN.md#从-anti-dian-迁移)。

## 使用

在侧边栏中提问。`@` 提及笔记或附加文件，`/` 运行斜杠命令或技能，`Shift+Tab` 切换权限模式。要原地修改文本，选中后运行 `Antidian: Inline edit`。

| 模式 | 编辑笔记 | 适用场景 |
| --- | --- | --- |
| **Ask**（默认） | 每处修改都等待你点击 **Accept** | 日常使用 |
| **Plan** | 禁止，智能体只读取 | 审查、比较、拟大纲 |
| **Auto** | 有效的修改立即应用，有风险的仍会询问 | 重复性的整理工作 |

你可以用 `AGENTS.md` 中的[仓库说明](GUIDE.zh-CN.md#仓库说明)、[自定义技能](GUIDE.zh-CN.md#斜杠命令和技能)（可以从 Canvas、Bases、Dataview、收件箱整理和仓库体检等[示例](examples/skills/)开始），以及 Excalidraw MCP 配套插件等 [MCP 服务器](GUIDE.zh-CN.md#mcp-服务器和配套插件)来定制它。

[使用指南](GUIDE.zh-CN.md)涵盖其余内容：多个对话标签页、旁支提问和分叉对话、笔记中的按钮、供其他插件使用的 API，以及所有命令和设置。

## 隐私

- **发送给 Google 的内容**：你的消息、附加的内容，以及智能体在本次对话中读取的笔记，通过官方 Antigravity CLI 发送。
- **保留在你电脑上的内容**：其他所有笔记、撤销快照，以及对话标题和追踪。
- **对智能体隐藏的内容**：你在 [`.antidianignore`](GUIDE.zh-CN.md#对智能体隐藏笔记) 中列出的文件和文件夹，写法与 `.gitignore` 相同。
- **无遥测**：Antidian 不做任何数据统计。它唯一的服务器是只监听 `127.0.0.1` 的仓库工具服务器，并且需要 token。

Antidian 以本地进程的方式运行 Antigravity CLI。使用指南说明了[会发送什么，以及为什么需要执行命令和访问文件的权限](GUIDE.zh-CN.md#隐私与网络使用)。

## 参与贡献

欢迎在 [Issues](https://github.com/quangliz/antidian-obsidian-plugin/issues) 中报告问题和提出想法。如果想参与开发，请阅读 [CONTRIBUTING.md](CONTRIBUTING.md) 和 [ARCHITECTURE.md](ARCHITECTURE.md)。

## 许可证

[0BSD](LICENSE)。Antidian 是一个独立的开源插件，与 Obsidian 和 Google 均无关联，也不由它们开发。
