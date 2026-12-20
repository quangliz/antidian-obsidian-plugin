<p align="center">
  <img src="assets/logo.png" alt="Antidian logo" width="120">
</p>

<h1 align="center">Antidian</h1>

<p align="center">
  <strong>把 Antigravity 带进 Obsidian。</strong><br>
  与你的笔记对话，让 Google 的 Antigravity 智能体和你一起阅读、撰写和编辑笔记。<br>
  每一处修改都可以在生效前审阅，生效后撤销。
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
  <a href="https://github.com/quangliz/antidian-obsidian-plugin/issues">反馈问题</a>
</p>

<p align="center">
  <a href="README.md">English</a> · <strong>简体中文</strong>
</p>

> 本文是 [README.md](README.md) 的中文译本，已同步至 1.5.0 版。如有出入，以英文版为准。插件界面目前只有英文，因此下文中的按钮、设置和命令名称保留英文原文。

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="assets/screenshot-dark.png">
  <img alt="Obsidian 中的 Antidian：智能体读取 Lease 笔记，算出续约截止日期，并在 Weekly plan 中提议新增一项任务，修改以内联差异显示，附带 Accept 和 Reject 按钮。" src="assets/screenshot-light.png">
</picture>

Antidian 把 Google 的 Antigravity 智能体带进 Obsidian，并让它以谨慎、可审阅的方式访问你的仓库（vault）。它直接适配你现有的仓库：不需要迁移文件夹，也不要求任何模式（schema）或笔记格式。

## 功能

- **在侧边栏中对话。** 询问当前打开的笔记，用 `@` 提及其他笔记，附加图片、视频、音频或文件，并为每个对话单独选择模型和思考强度。智能体输出时可以随意向上滚动，**Jump to latest** 按钮会带你回到最新内容；在输入框中按 `Shift+Tab` 可切换权限模式。
- **在笔记内审阅修改。** 提议的修改以差异形式直接显示在笔记中，附带 **Accept** 和 **Reject**。在侧边栏中，每处修改按笔记渲染后的样子显示：改动的词语会高亮，新增的表格行会着色，图表、公式和 HTML 会并排显示修改前后；点击 **Raw** 可切换到逐行差异。在笔记内，每处改动的段落也以同样方式显示，替换在原文位置。对同一篇笔记的多处修改会一起批准；底部的工具栏可以在待处理的修改之间跳转，或一次性全部决定。你可以通过三种模式决定给智能体多少信任（见[权限模式](#权限模式)）。
- **原地编辑（Inline edit）。** 选中文本（或把光标放在某处），运行 `Antidian: Inline edit` 或在编辑器右键菜单中选择它，然后说明要怎么改。提议会以逐词差异的形式直接显示在原处；你可以继续细化、接受或放弃，并用 `Ctrl/Cmd+Z` 撤销。它只读取仓库内容，并且与侧边栏中的对话互不干扰。
- **能识别冲突的撤销与重做。** 每次应用的修改都会连同修改前的笔记快照一起记录，重启后依然有效。撤销前，如果某个文件在智能体修改之后又被编辑过，Antidian 会先提醒你；已撤销的修改可以在 **Agent changes** 窗口中用 **Redo** 重新应用。
- **了解仓库的工具。** 智能体能发现仓库中的文件夹、标签和属性，而不强加任何模式；它可以搜索和阅读笔记、查看链接与反向链接，按照你的日记（Daily notes）和模板（Templates）设置找到日记并填好模板，并通过 Obsidian 本身来编辑、移动或删除笔记：移动时会更新链接，删除时遵循你的回收站设置。
- **斜杠命令和技能（skills）。** 智能体提供的每个命令和技能都会出现在 `/` 菜单中，每个命令也会以 `Antidian: Run /<name>` 的形式出现在命令面板里，因此可以为它绑定快捷键。如果有选中的文本，命令会作用于选中内容。
- **每个仓库、每个文件夹都有自己的规则。** 在 `AGENTS.md` 中描述你的仓库是如何组织的，智能体在每次对话中都会遵循。放在某个文件夹里的 `AGENTS.md` 会为其中的笔记补充规则。
- **需要时可以接入更多工具。** Excalidraw MCP 等配套插件会自动连接，你也可以在设置中添加其他工具服务器（MCP）。
- **同时进行多个对话。** 点击最后一个标签页右侧的 **New conversation tab** 按钮（或使用同名命令），即可在当前对话旁边再打开一个对话。每个标签页都有自己的回复、待审阅的修改和旁支提问，因此一个标签页工作时，你可以在另一个里继续对话；顶部栏会用标签页列表代替标题，显示所有标签页以及哪些正在回复；中键点击标签页即可关闭。这些标签页就是普通的 Obsidian 标签页：可以拖到编辑区，或拖出成为独立窗口。每多一个标签页就会多运行一个 Antigravity CLI 进程，所选模型对所有标签页生效。
- **旁支提问和分叉对话。** 在回复中选中一段文字并选择 **Side question**，即可在侧边卡片中就这段内容提问，而不会把它加入对话；也可以输入 `/btw` 加上问题，就整个对话提问。后续追问留在这个旁支线程中，直到你关闭卡片。旁支线程会随所属对话一起保存：单独输入 `/btw`，或在对话抽屉中选择它，即可重新打开之前的线程，从中断处继续提问。旁支回复的用法和对话中的回复一样：选中文字后可以 **Quote** 到对话中、就它提出 **Side question**，或 **Insert** 到笔记；将鼠标悬停在回复上，可以复制它或插入当前笔记。删除对话时，其旁支线程也会一并删除。在任意回复上点击 **Fork conversation from here**，会从该处开始一个新对话，原对话保持不变。在对话抽屉中，每个对话下方用两个文件夹 **Forks** 和 **Side threads** 列出它的分叉对话和旁支线程；选择一个旁支线程会打开其所属对话，并在旁边重新打开该线程，也可以在那里单独删除某个旁支线程。
- **笔记中的按钮和供其他插件使用的 API。** 像 ```` ```antidian ```` 这样带有 `label:` 和 `prompt:` 行的代码块（加上 `new: true` 则在新对话中发送）会变成一个按钮，把其中的提示词发送到侧边栏；提示词会显示在按钮下方，在你点击之前什么都不会运行。其他插件（QuickAdd、Templater 或你自己的脚本）可以通过 `app.plugins.plugins.antidian.api` 发送提示词和运行命令。
- **追踪每一轮对话。** 点击回复下方的眼睛图标可打开这一轮的追踪（Trace）：以时间轴显示模型的工作、每次工具调用以及等待你操作的时间，标出各自耗时、最慢的一步和失败的步骤。选中某一步可查看模型从中收到的原文；这一轮本身那一行显示随消息发送的内容（包含当前笔记、选中文本和文件夹规则的 Obsidian 上下文，以及附件）。可以用 `Ctrl/Cmd+F` 搜索步骤，并把发送的内容复制为 Markdown 留作记录。每次模型调用都会显示所用模型和 token 数，这些信息读取自 Antigravity CLI 自己的对话日志。从历史记录重新打开的对话也能查看追踪：Antidian 在插件文件夹中为每一轮保存少量信息（时间、运行时的权限模式、是否被你停止，以及哪些工具被拒绝；不含笔记内容），因此重新打开后时间依然精确，而且仍会显示 **Stopped** 的回复、工具被拒绝的提示以及 token 总数。此版本之前的对话轮次则根据 CLI 日志计时，精确到秒。
- **保留对话成果。** 可以把任意回复（或其中高亮的片段）插入当前笔记，把回复变成一篇新笔记，把整个对话保存为笔记，按时间分组浏览或搜索对话，还可以撤销某一轮对话后重试。

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="assets/mention-dark.png">
    <img alt="打开 @ 菜单的输入框，列出附件、网页搜索、当前笔记和匹配的笔记。" src="assets/mention-light.png" width="492">
  </picture>
</p>

## 安装

**要求**：Obsidian 桌面版 `1.7.2+`，以及一个 Google 账号。Antidian 不支持移动端。

1. [在 Obsidian 中打开 Antidian](obsidian://show-plugin?id=antidian)，然后点击 **Install** 和 **Enable**。如果链接打不开，请前往 **设置 → 第三方插件 → 浏览**（英文界面为 Settings → Community plugins → Browse）并搜索 *Antidian*，或者把 `obsidian://show-plugin?id=antidian` 粘贴到浏览器地址栏。
2. 点击左侧功能区的图标打开侧边栏，或运行 `Antidian: Open sidebar`。
3. 在侧边栏或 **Settings → Antidian** 中点击 **Sign in with Google**。如果尚未安装 `agy`，Antidian 会先自动下载。

<details>
<summary><strong>从 Anti-dian 迁移？</strong></summary>

1.0.1 及更早的版本以 Anti-dian（id 为 `anti-dian`）的名称上架。Obsidian 会把新 id 视为另一个插件：

1. 安装并启用 Antidian。它在首次启动时会导入你的 Anti-dian 设置，并继续显示你的对话。
2. 禁用并卸载 Anti-dian，然后重新打开侧边栏。自定义快捷键需要重新设置。

</details>

## 使用

在侧边栏底部的输入框中输入。用 `@` 提及笔记或附加文件，用 `/` 调用斜杠命令和技能，用 `Shift+Tab` 切换权限模式（`Ask → Plan → Auto`）。输入框为空时，`↑` 和 `↓` 可以在本次对话中已发送的消息之间切换，`Esc` 清除调出的消息。智能体回答时按 `Enter` 可以把下一条消息加入队列：它会在回答结束后发送，在此之前你可以编辑或放弃它。停止回答时，队列中的消息会回到输入框。在对话抽屉中按 `/` 可聚焦搜索框。在笔记中选中的文本、在 Canvas 中选中的卡片、在 Excalidraw 绘图中选中的元素，会以标签形式显示在输入框上方（例如 **3 lines selected** 或 **2 elements selected**），并随下一条消息一起发送；输入时笔记中的选区会保持高亮。和当前笔记的标签一样，点击标签即可不发送它。若想发送笔记中的文本而不保持选中，选中后运行 `Antidian: Add selection to chat`，或右键点击选中的文本、文件或一组文件并选择 **Add to Antidian**。每条助手回复下方都可以复制、插入当前笔记或据此新建笔记；也可以高亮回复中的一段，选择 **Quote** 把它引用到对话中，选择 **Side question** 就它单独提问，或选择 **Insert** 直接插入笔记。

### 权限模式

点击输入框中的锁形图标选择模式，可以随时切换。

| 模式 | 阅读笔记 | 编辑笔记 | 适用场景 |
| --- | --- | --- | --- |
| **Ask**（默认） | 自动 | 每处修改都等待你点击 **Accept** | 日常使用 |
| **Plan** | 自动 | 禁止 | 审查、比较、拟大纲 |
| **Auto** | 自动 | 有效的修改立即应用，有风险的除外 | 重复性的整理工作 |

即使在 Auto 模式下，遇到有风险的修改，智能体仍会先征求你的同意：删除笔记、移动有其他笔记链接到的文件（Obsidian 会改写这些链接）、删除属性，或一次删除或替换 20 行及以上的内容。审批卡片会说明询问的原因。可以在设置中关闭 **Confirm risky changes in auto mode**。

在任何模式下，只有同时满足以下条件，修改才会被应用：目标路径位于仓库内；自智能体在本次对话中最后一次读取后笔记没有变化（要重写整篇笔记，智能体必须先读取它）；要替换的文本在笔记中恰好只出现一处。智能体永远无法写入 Antigravity CLI 会运行的钩子、插件和 MCP 文件（见[仓库说明](#仓库说明)）。

### 命令

| 命令 | 作用 |
| --- | --- |
| `Antidian: Open sidebar` | 打开对话侧边栏并聚焦输入框 |
| `Antidian: New conversation` | 开始新对话并聚焦输入框 |
| `Antidian: New conversation tab` | 在当前对话旁边再打开一个对话 |
| `Antidian: Search conversations` | 打开对话抽屉并聚焦搜索框 |
| `Antidian: Cycle permission mode` | 在 Ask、Plan 和 Auto 之间切换 |
| `Antidian: Toggle active note context` | 开启或关闭自动附带当前笔记作为上下文 |
| `Antidian: Add selection to chat` | 发送选中的文本，附带所在笔记和行号范围 |
| `Antidian: Inline edit` | 原地改写选中内容，或在光标处写入 |
| `Antidian: Accept pending inline diff change` / `Reject …` | 对当前笔记中显示的修改做出决定 |
| `Antidian: Jump to next pending change` | 打开下一个有待处理修改的文件，并滚动到差异处 |
| `Antidian: Approve all pending changes` / `Reject all …` | 一次性决定所有待处理的修改 |
| `Antidian: Undo last agent change` | 回滚最近一次应用的修改 |
| `Antidian: Show agent change history` | 打开 **Agent changes** 窗口 |
| `Antidian: Insert last response into active note` | 在编辑器光标处插入最新的助手回复 |
| `Antidian: Create note from last response` | 用最新的助手回复新建一篇笔记 |
| `Antidian: Save conversation to note` | 把当前对话写入你的仓库 |
| `Antidian: Edit vault instructions` | 创建或打开 `AGENTS.md` |
| `Antidian: Run /<name>` | 运行斜杠命令或技能，有选中内容时作用于选中内容 |

### 仓库说明

如果想告诉智能体如何在你的仓库中工作（仓库的组织方式、命名和链接约定、笔记使用的语言等），把它们写进仓库根目录的 `AGENTS.md`。运行 `Antidian: Edit vault instructions` 可以创建或打开这个文件。每次对话开始时，智能体都会读取它，或读取 `GEMINI.md` 以及 `.agents/rules/` 中的规则。每个文件超过 24 KB 的部分会被截断。

只适用于仓库某一部分的规则，可以写在该文件夹内的 `AGENTS.md`（或 `GEMINI.md`）中，例如 `Journal/AGENTS.md`。当打开的笔记位于这个文件夹或其子文件夹中时，Antidian 会随消息一起发送该文件：每个对话发送一次，文件改动后再发送一次。

Antigravity CLI 还会从仓库中加载生命周期钩子（`.agents/hooks.json`）和智能体插件（`.agents/plugins/`），并在对话开始时立即运行其中定义的命令。由于你下载或同步来的仓库可能带有这些文件，Antidian 会在第一次对话前列出它们并征求你的同意，文件改动后会再次询问。你可以在 **Settings → Antidian → Agent hooks and plugins** 中取消信任。智能体本身无法创建、修改、移动或删除这些文件。

### 自定义技能

技能用来教智能体一套你经常重复的流程，比如每周回顾或读书笔记模板。在仓库的 `.agents/skills/` 中新建一个文件夹，并在其中放一个 `SKILL.md` 文件：

```markdown
---
name: weekly-review
description: Summarize this week's daily notes into a weekly review.
---
Read the daily notes from the last 7 days, then write a review with three sections: Done, Open, and Next.
```

开始一个新对话后，这个技能会出现在 `/` 菜单中，并以 `Antidian: Run /weekly-review` 的形式出现在命令面板里。放在 `~/.agents/skills/` 中的技能在所有仓库中都可用。

你也可以在 **Settings → Antidian → Skills** 中管理仓库里的技能：新建技能，修改名称、描述和说明，或删除技能。重命名会移动整个文件夹，frontmatter 中的其他字段会保留，删除的技能会移到回收站。`SKILL.md` 有问题的技能会显示错误原因，能修复时还会提供 **Repair** 按钮。

[`examples/skills/`](examples/skills/) 文件夹中有现成的 Canvas、Bases 和 Dataview 技能，用来教智能体这些格式；还有一些只提出修改建议的工作流技能：`inbox-triage` 整理收件箱文件夹，`vault-doctor` 检查失效链接、孤立笔记、同名笔记和空笔记，`link-mentions` 把对某篇笔记的纯文本提及变成链接，`daily-catch-up` 用你的模板补建漏掉的日记，`vault-onboarding` 为你起草 `AGENTS.md`。把需要的文件夹复制到 `.agents/skills/` 中即可。

### MCP 服务器和配套插件

在 **Settings → Antidian → MCP servers** 中添加更多工具：

- **配套插件**：专为 Antidian 设计的 Obsidian 插件（例如 **Excalidraw MCP**）启用后会被自动发现；其服务器未运行时显示为 **stopped**。可以在这个列表中单独开启或关闭每一个。
- **你自己的 MCP 服务器**：添加、编辑、开启或关闭、删除服务器，无论它运行在你的电脑上还是在线上。Antigravity CLI 使用同一份列表。修改会在新对话中生效。

## 设置

在 **Settings → Antidian** 中你可以：

- 使用 Google 账号登录，并选择默认模型和默认权限模式；
- 关闭 **Confirm risky changes in auto mode**，让 Auto 模式不经询问就执行删除、会改写链接的移动、删除属性和大段删除；
- 关闭 **Inline editor diff**，改为在侧边栏而不是笔记内审阅修改；
- 开启 **Include open tabs**（见[隐私与网络使用](#隐私与网络使用)）；
- 打开或创建仓库说明；
- 管理 MCP 服务器和配套插件，并检查 Antigravity CLI 的更新；
- 在 **Advanced** 中：使用你自己的 Antigravity CLI，信任公司证书（用于企业代理或 VPN），或显示原始工具数据以便排查问题。

## 工作原理

<p align="center">
  <img src="assets/how-it-works.svg" alt="你的仓库只能通过 Antidian 访问。Antidian 运行 Antigravity CLI，CLI 向 Antidian 请求仓库工具，并把请求发送到 Google 的 Antigravity 后端。" width="920">
</p>

Antidian 在后台运行 Google 官方的 Antigravity CLI（`agy`）。智能体、模型、对话、命令和技能都来自 Antigravity。Antidian 提供对话侧边栏，以及智能体访问你的仓库的唯一途径：一组通过 Obsidian 本身工作的工具，因此每一处修改都可以审阅和撤销。

## 隐私与网络使用

- **发送给 Google 的内容**：Antidian 使用你的 Google 账号登录，并通过 `agy` 把你的提示词、附加的媒体，以及对话中读取过的笔记和文件发送到 Google 的 Antigravity 后端。它从不上传整个仓库。想确切了解某一轮发送了什么，打开该回复的追踪（回复下方的眼睛图标）：你的消息、附加的 Obsidian 上下文、附件，以及模型收到的每个工具结果，并附有大小。Antidian 把自己的对话数据保存在插件文件夹的 `sessions/` 文件夹中，而不是 `data.json`：自定义标题、分支、旁支对话的标题、置顶和已删除的对话，以及每一轮用于追踪的少量信息（时间、工具名称、权限模式；不含笔记内容）。开启 **Include open tabs**（默认关闭）后，其他已打开笔记的名称、标题和标签也会被发送，但不包括正文。
- **后端程序**：如果尚未安装 `agy`，Antidian 会从 Google 的发布地址下载官方 Antigravity CLI，并在运行前进行校验。你也可以在 **Settings → Antidian → Advanced** 中指定自己的程序。
- **撤销历史**：为了在重启后仍能撤销修改，每次修改前的笔记副本会保存在插件文件夹中（`change-history.json`，最多约 5 MB）。除非你同步了 `.obsidian` 文件夹，否则它们只保存在你的电脑上。可以在 **Agent changes** 窗口中清除。
- **仓库中的钩子和智能体插件**：它们会绕过 Antidian 的检查，在你的电脑上运行命令。因此只要仓库中有你尚未按当前内容信任过的钩子或插件，Antidian 就会在对话开始前询问你（见[仓库说明](#仓库说明)）。你的选择保存在本机上，而不是仓库里。
- **无遥测**：Antidian 本身不做任何数据统计。它运行的唯一服务器是 MCP 服务器，只监听 `127.0.0.1`，并且需要 bearer token。

<details>
<summary><strong>为什么需要这些权限</strong></summary>

Antidian 需要驱动一个本地智能体进程，因此 Obsidian 的自动审核会在插件页面上列出以下能力：

- **执行命令**（`child_process`）：直接启动 `agy` 程序（不经过 shell），并运行 `tar` 解压下载的文件。智能体没有 shell 权限：它用内置工具运行命令或写入文件的请求都会被拒绝；仓库访问通过 MCP 服务器进行，因此它的内置文件工具无法打开你的仓库。无需询问即可进行的操作只有：读取技能文件（`<vault>/.agents/skills/`、`~/.agents/skills/`、`~/.gemini/config/skills/`）、`agy` 保存在 `~/.gemini/<app-data-dir>/mcp/<server>/` 中的 MCP 工具定义，以及当前会话保存在 `~/.gemini/<app-data-dir>/brain/<session>/.system_generated/` 下的工具输出，此外还可以搜索和打开网页。其他任何操作（例如读取电脑上其他位置的文件）都会等待你选择 **Allow once**、**Allow for this session** 或 **Deny**。对你自己添加的 MCP 服务器以及已启用的本地 `*-antidian` 配套插件的调用会被允许。在 Plan 模式下，只有只读工具无需询问即可运行：配套插件中名称表明只读的工具（例如 `get_…` 或 `list_…`），以及其他服务器中标记为只读的工具；其余调用都会先询问。当某个工具被拒绝时，`agy` 会结束这一轮对话：Antidian 会说明是哪个工具以及原因，并提供 **Continue** 按钮。
- **访问仓库以外的文件**（`fs`）：在 `~/.gemini/bin` 中安装和更新 `agy`，读取和删除本插件在 `~/.gemini` 下的对话和日志，并读取你配置的证书文件或你通过粘贴、拖放附加的文件。
- **枚举仓库文件**：列出文件，以便智能体搜索你的仓库、你可以 `@` 提及笔记。搜索在本地进行，只有智能体请求的结果才会被发送。
- **剪贴板**：点击消息的复制按钮时复制该消息；粘贴到输入框时读取复制的文件路径。

</details>

## 参与贡献

欢迎在 [Issues](https://github.com/quangliz/antidian-obsidian-plugin/issues) 中报告问题和提出想法。如果想参与开发，请阅读 [CONTRIBUTING.md](CONTRIBUTING.md)。

## 许可证

[0BSD](LICENSE)。Antidian 是一个独立的开源插件，与 Obsidian 和 Google 均无关联，也不由它们开发。
