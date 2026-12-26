# Antidian 使用指南

<p>
  <a href="GUIDE.md">English</a> · <strong>简体中文</strong>
</p>

> 本文是 [GUIDE.md](GUIDE.md) 的中文译本，已同步至 1.8.2 版。如有出入，以英文版为准。插件界面目前只有英文，因此下文中的按钮、设置和命令名称保留英文原文。

Antidian 所有功能的详细说明。简短介绍请见 [README](README.zh-CN.md)。

- [安装](#安装)
- [对话](#对话)
- [审阅修改](#审阅修改)
- [命令](#命令)
- [仓库说明](#仓库说明)
- [对智能体隐藏笔记](#对智能体隐藏笔记)
- [斜杠命令和技能](#斜杠命令和技能)
- [MCP 服务器和配套插件](#mcp-服务器和配套插件)
- [笔记中的按钮和插件 API](#笔记中的按钮和插件-api)
- [设置](#设置)
- [工作原理](#工作原理)
- [隐私与网络使用](#隐私与网络使用)

## 安装

**要求**：Obsidian 桌面版 `1.7.2+`，以及一个 Google 账号。Antidian 不支持移动端。

**价格**：Antidian 免费，用 Google 账号登录即可，无需 API 密钥。它可以使用 Google Antigravity 的免费方案，但受该方案的用量限制；订阅 Google AI Pro 或 Ultra 可以提高这些限制。

1. [在 Obsidian 中打开 Antidian](obsidian://show-plugin?id=antidian)，然后点击 **Install** 和 **Enable**。如果链接打不开，请前往 **设置 → 第三方插件 → 浏览**（英文界面为 Settings → Community plugins → Browse）并搜索 *Antidian*，或者把 `obsidian://show-plugin?id=antidian` 粘贴到浏览器地址栏。
2. 点击左侧功能区的图标打开侧边栏，或运行 `Antidian: Open sidebar`。
3. 在侧边栏或 **Settings → Antidian** 中点击 **Sign in with Google**。如果尚未安装 `agy`，Antidian 会先自动下载。

### 从 Anti-dian 迁移

1.0.1 及更早的版本以 Anti-dian（id 为 `anti-dian`）的名称上架。Obsidian 会把新 id 视为另一个插件：

1. 安装并启用 Antidian。它在首次启动时会导入你的 Anti-dian 设置，并继续显示你的对话。
2. 禁用并卸载 Anti-dian，然后重新打开侧边栏。自定义快捷键需要重新设置。

## 对话

在侧边栏底部的输入框中输入。可以询问当前打开的笔记，用 `@` 提及其他笔记或附加图片、视频、音频或 PDF（每个不超过 25 MB），用 `/` 调用斜杠命令和技能，用 `Shift+Tab` 切换权限模式（`Ask → Plan → Auto`）。每个对话可以单独选择模型和思考强度。

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="assets/mention-dark.png">
    <img alt="打开 @ 菜单的输入框，列出附件、网页搜索、当前笔记和匹配的笔记。" src="assets/mention-light.png" width="492">
  </picture>
</p>

- **输入框。** 输入框为空时，`↑` 和 `↓` 可以在本次对话中已发送的消息之间切换，`Esc` 清除调出的消息。智能体回答时按 `Enter` 可以把下一条消息加入队列：它会在回答结束后发送，在此之前你可以编辑或放弃它。如果想在不停止的情况下调整智能体的方向（例如它正在搜索错误的笔记），可以点击队列消息上的 **Send now**，或用 `Ctrl+Enter`（macOS 上为 `⌘↵`）代替 `Enter`：智能体会在下一步读到你的消息，已有的回答到此为止（标注为 *Redirected by your next message*），工作在你的消息下作为新的一轮继续。智能体已经开始的步骤（例如一次搜索）仍会先完成。如果智能体正在等你回答问题或权限请求，请先回答：在此之前，消息会等到回答结束再发送。停止回答时，队列中的消息会回到输入框。智能体输出时可以随意向上滚动，**Jump to latest** 按钮会带你回到最新内容。
- **提及对话。** 输入 `@` 并选择本仓库中较早的一个对话（`@` 菜单会列出最近的几个，输入时显示匹配项），即可接着它继续，例如 `@Literature review 根据我们找到的内容拟一个大纲`。发送的只是一个引用：当你的请求需要时，智能体会读取那个对话的消息和回答（不含工具调用和思考过程），从最新的开始，必要时再往前读。它只能读取你在当前对话中提及过的对话，重新打开对话后依然如此。点击已发送消息中的提及即可打开那个对话。
- **选中内容。** 在笔记中选中的文本、在 Canvas 中选中的卡片、在 Excalidraw 绘图中选中的元素，会以标签形式显示在输入框上方（例如 **3 lines selected** 或 **2 elements selected**），并随下一条消息一起发送；输入时笔记中的选区会保持高亮。和当前笔记的标签一样，点击标签即可不发送它。若想发送笔记中的文本而不保持选中，选中后运行 `Antidian: Add selection to chat`，或右键点击选中的文本、文件或一组文件并选择 **Add to Antidian**。
- **保留对话成果。** 每条助手回复下方都可以复制、插入当前笔记或据此新建笔记；也可以高亮回复中的一段，选择 **Quote** 把它引用到对话中，选择 **Side question** 就它单独提问，或选择 **Insert** 直接插入笔记。还可以把整个对话保存为笔记，按时间分组浏览或搜索对话（在对话列表中按 `/`），以及回退对话后重试：在你发送的任意消息下点击 **Rewind to before this message**，会删除这条消息及其之后的全部内容，并把这条消息放回输入框。如果这些轮次修改过笔记，会弹出对话框列出这些修改，让你选择一并撤销（**Conversation and changes**），或保留笔记现状（**Conversation only**）。智能体会忘记被删除的轮次，但保留之前的一切（包括它读过的笔记），对话在列表中的位置和标题也保持不变。
- **同时进行多个对话。** 点击最后一个标签页右侧的 **New conversation tab** 按钮（或使用同名命令），即可在当前对话旁边再打开一个对话。每个标签页都有自己的回复、待审阅的修改和旁支提问，因此一个标签页工作时，你可以在另一个里继续对话；顶部栏会用标签页列表代替标题，并标出需要你处理的标签页：有问题等你回答（`?`）、有修改待审阅（铅笔），或在你查看别处时有了新回复（对勾）；闪动的圆点表示仍在回复。中键点击标签页即可关闭；如果其中还有待审阅的修改，Antidian 会先询问，因为关闭就等于拒绝这些修改（用 Obsidian 自己的方式关闭标签页则不会询问）。这些标签页就是普通的 Obsidian 标签页：可以拖到编辑区，或拖出成为独立窗口。每多一个标签页就会多运行一个 Antigravity CLI 进程，所选模型对所有标签页生效。
- **在对话中查找。** 在 Antidian 中按 `Ctrl/Cmd+F`，即可在你的消息和回复中查找文字；`Enter` 和 `Shift+Enter` 跳到下一个和上一个匹配项，`Esc` 关闭查找栏。思考过程中的步骤不在查找范围内；轨迹窗口（眼睛图标）有自己的搜索框。
- **从上次的地方继续。** 重启 Obsidian、用 Obsidian 的 **Undo close tab**（`Ctrl/Cmd+Shift+T`）重新打开关闭的标签页，或切换到另一个已保存的工作区时，对话标签页会连同其中的对话一起恢复。关闭时仍待审阅的修改不会恢复。
- **桌面通知。** 当你在使用其他应用时，系统通知会告诉你回复已结束（以及是否有修改待审阅），或智能体有问题要问你；点击通知即可前往该对话。通知只显示对话标题，从不显示内容。可以在 **Settings → Antidian → Desktop notifications** 中关闭。
- **对话列表。** 点击左上角的侧栏按钮可以打开对话列表。当 Antidian 的宽度不小于 600 像素时（例如在编辑区、独立窗口或较宽的侧边栏中），列表会作为一栏固定在对话旁边，在每个标签页中都保持显示，直到你再次点击该按钮；拖动它的边缘可以调整宽度。宽度不足时，列表会滑出覆盖在对话上方，选择后自动关闭。列表中的标记与标签页上的相同。如果当前对话仍在回复或有待审阅的修改，这时选择另一个对话会在新标签页中打开它，因此不会中断回复，也不会拒绝任何修改。
- **旁支提问和分叉对话。** 在回复中选中一段文字并选择 **Side question**，即可在侧边卡片中就这段内容提问，而不会把它加入对话；也可以输入 `/btw` 加上问题，就整个对话提问。后续追问留在这个旁支线程中，直到你关闭卡片。旁支线程会随所属对话一起保存：单独输入 `/btw`，或在对话列表中选择它，即可重新打开之前的线程，从中断处继续提问。旁支回复的用法和对话中的回复一样：选中文字后可以 **Quote** 到对话中、就它提出 **Side question**，或 **Insert** 到笔记；将鼠标悬停在回复上，可以复制它或插入当前笔记。删除对话时，其旁支线程也会一并删除。在任意回复上点击 **Fork conversation from here**，会从该处开始一个新对话，原对话保持不变。在对话列表中，每个对话下方用两个文件夹 **Forks** 和 **Side threads** 列出它的分叉对话和旁支线程；选择一个旁支线程会打开其所属对话，并在旁边重新打开该线程，也可以在那里单独删除某个旁支线程。
- **追踪每一轮对话。** 点击回复下方的眼睛图标可打开这一轮的追踪（Trace）：以时间轴显示模型的工作、每次工具调用以及等待你操作的时间，标出各自耗时、最慢的一步和失败的步骤。选中某一步可查看模型从中收到的原文；这一轮本身那一行显示随消息发送的内容（包含当前笔记、选中文本和文件夹规则的 Obsidian 上下文，以及附件）。可以用 `Ctrl/Cmd+F` 搜索步骤，并把发送的内容复制为 Markdown 留作记录。每次模型调用都会显示所用模型和 token 数，这些信息读取自 Antigravity CLI 自己的对话日志。从历史记录重新打开的对话也能查看追踪：Antidian 在插件文件夹中为每一轮保存少量信息（时间、运行时的权限模式、是否被你停止，以及哪些工具被拒绝；不含笔记内容），因此重新打开后时间依然精确，而且仍会显示 **Stopped** 的回复、工具被拒绝的提示以及 token 总数。旧版本 Antidian 记录的对话轮次则根据 CLI 日志计时，精确到秒。

- **图表。** 当数字用图表更清楚时，智能体可以在回复中画出图表：柱状图、折线图、饼图、环形图、雷达图、极坐标图、散点图或气泡图，并使用你的主题配色。你可以直接要求（例如“按类别画出我的支出”），也可以让智能体自己判断。图表是一个 ```` ```achart ```` 代码块，内容是 JSON 格式的 [Chart.js](https://www.chartjs.org/docs/latest/) 配置，因此用 **Insert** 把回复插入笔记或据此新建笔记后，图表依然会显示，你也可以在笔记里修改其中的数字。加上 `"title"` 可以设置标题，`"height"`（像素）可以设置高度。如果 JSON 有误，代码块会说明原因并显示其原文。只有启用 Antidian 时才会画出图表；否则你看到的是 JSON。回复中的图示（`mermaid`）和公式（`$…$`）由 Obsidian 绘制。
- **跟随笔记更新的图表。** 你可以要求在笔记中加入会自动更新的图表（例如“用我的每日笔记画一张睡眠图表”），也可以运行 **Insert chart** 命令。这类图表用 `"source"` 代替 `"data"`，所读取的笔记有改动时会重新绘制。读取在你的电脑上进行，不会向模型发送任何内容。`"source"` 可以是以下之一：
  - **笔记属性**：`"folder"`、`"tag"`、`"where"`（属性等于指定值）、`"hasProperties"`、`"modifiedAfter"` 和 `"modifiedBefore"` 中的任意几项。每篇符合条件的笔记是一个数据点。加上 `"inlineFields": true` 还会读取 Dataview 字段（`key:: value`、`[key:: value]`）；同时包含标签和数值的一行，例如 `- [item:: Lunch] [cost:: 12]`，单独算作一个数据点。
  - **Markdown 表格**：`"table"` 填写指向表格的链接，例如 `"Budget#^expenses"`（块 ID）、`"Budget#Expenses"`（该标题下的第一个表格）或 `"Budget"`（笔记中的第一个表格）。表格就在同一篇笔记中时，可以省略笔记名（`"#^expenses"`）。

  `"x"` 是用作标签的属性或列，`"y"` 是包含数字的属性或列，也可以是一个列表。对于笔记，还可以使用 `file.name`、`file.folder`、`file.path`、`file.ctime` 和 `file.mtime`。日期会按先后排序。

  ```json
  {"type": "line", "title": "Sleep", "source": {"folder": "Daily"}, "x": "file.name", "y": ["sleep", "mood"], "last": "30 days"}
  ```

  - **时间范围**：`"last"` 只保留截至今天的一段时间，例如 `"30 days"`、`"12 weeks"`、`"6 months"` 或 `"1 year"`，并随日期推移。
  - **分组**：`"aggregate"`（`"sum"`、`"avg"`、`"min"`、`"max"` 或 `"count"`）把标签相同的笔记或行合并为一个值；`"count"` 可以不写 `"y"`。`"by"`（`"day"`、`"week"`、`"month"`、`"quarter"` 或 `"year"`）按日期分组，需要同时设置 `"aggregate"`。每周从星期一开始，没有笔记的时段仍会保留在坐标轴上。
  - **系列设置**：`"y"` 中的一项可以是对象：`"column"`，以及 `"label"`、`"aggregate"`、`"type"`（`"bar"` 或 `"line"`，用于混合显示）、`"average"`（增加一条线，显示最近若干个点的平均值）、`"running"`（设为 `true` 时显示累计值）和 `"axis": "right"`（使用右侧的第二个刻度）中的任意几项。除前三项外，其余只适用于柱状图和折线图。

  ```json
  {"type": "bar", "source": {"folder": "Daily"}, "x": "file.name", "y": [{"column": "steps", "average": 7}, {"column": "sleep", "type": "line", "axis": "right"}], "last": "30 days", "goal": {"value": 10000, "label": "Goal"}}
  ```

  点击柱形或数据点可以打开对应的笔记（并定位到表格行或字段）；如果一个值由多篇笔记合并而来，则会列出它们供你选择。`$1,200`、`72 kg`、`85%` 这样的值会按数字读取，图表下方会注明哪些内容没有计入。`1.200` 会读作 1.2，除非同一列中有其他值表明点号是千位分隔符（如 `1.200.000` 或 `3,5`）。气泡图需要使用 `"data"`。
- **图表菜单和表单。** 右键点击图表，可以把它复制为图片、把图片保存到附件位置、以表格查看数值；在笔记中还可以选择 **Edit chart**，在带预览的表单中修改图表。表单会保留它没有显示的设置，例如 `"options"` 和 `"where"`。`"goal"` 可以在柱状图、折线图、散点图或气泡图中的某个数值处画一条线：填写一个数字、`{"value", "label"}`，或由它们组成的列表。

### 智能体在仓库中能做什么

智能体能发现仓库中的文件夹、标签和属性，而不强加任何模式；它可以搜索和阅读笔记、查看链接与反向链接，按照你的日记（Daily notes）和模板（Templates）设置找到日记并填好模板，并通过 Obsidian 本身来编辑、移动或删除笔记：移动时会更新链接，删除时遵循你的回收站设置。

## 审阅修改

提议的修改以差异形式直接显示在笔记中，附带 **Accept** 和 **Reject**。在侧边栏中，每处修改按笔记渲染后的样子显示：改动的词语会高亮，新增的表格行会着色，图表、公式和 HTML 会并排显示修改前后；点击 **Raw** 可切换到逐行差异。在笔记内，每处改动的段落也以同样方式显示，替换在原文位置。对同一篇笔记的多处修改会一起批准；底部的工具栏可以在待处理的修改之间跳转，或一次性全部决定。如果只想在侧边栏中审阅修改，可以在设置中关闭 **Inline editor diff**。

### 权限模式

点击输入框中的锁形图标选择模式，可以随时切换；在智能体工作时切换，会从它的下一处修改开始生效。

| 模式 | 阅读笔记 | 编辑笔记 | 适用场景 |
| --- | --- | --- | --- |
| **Ask**（默认） | 自动 | 每处修改都等待你点击 **Accept** | 日常使用 |
| **Plan** | 自动 | 禁止 | 审查、比较、拟大纲 |
| **Auto** | 自动 | 有效的修改立即应用，有风险的除外 | 重复性的整理工作 |

即使在 Auto 模式下，遇到有风险的修改，智能体仍会先征求你的同意：删除笔记、移动有其他笔记链接到的文件（Obsidian 会改写这些链接）、删除属性、修改智能体遵循的说明（`AGENTS.md`、`GEMINI.md` 或 `.agents/` 中的任何文件），或一次删除或替换大量文字：20 行、200 个词，或笔记的一半。审批卡片会说明询问的原因。可以在设置中关闭 **Confirm risky changes in auto mode**。

在任何模式下，只有同时满足以下条件，修改才会被应用：目标路径位于仓库内；自智能体在本次对话中最后一次读取后笔记没有变化（要重写整篇笔记，智能体必须先读取全文）；要替换的文本在笔记中恰好只出现一处。智能体永远无法写入 Antigravity CLI 会运行的钩子、插件和 MCP 文件（见[仓库说明](#仓库说明)）。

### 原地编辑

选中文本（或把光标放在某处），运行 `Antidian: Inline edit` 或在编辑器右键菜单中选择它，然后说明要怎么改。提议会以逐词差异的形式直接显示在原处；你可以继续细化、接受或放弃，并用 `Ctrl/Cmd+Z` 撤销。它只读取仓库内容，并且与侧边栏中的对话互不干扰。

### 撤销与重做

每次应用的修改都会连同修改前的笔记快照一起记录，重启后依然有效。撤销前，如果某个文件在智能体修改之后又被编辑过，Antidian 会先提醒你；已撤销的修改可以在 **Agent changes** 窗口中用 **Redo** 重新应用。运行 `Antidian: Undo last agent change`，或用 `Antidian: Show agent change history` 打开该窗口。

## 命令

| 命令 | 作用 |
| --- | --- |
| `Antidian: Open sidebar` | 打开对话侧边栏并聚焦输入框 |
| `Antidian: New conversation` | 开始新对话并聚焦输入框 |
| `Antidian: New conversation tab` | 在当前对话旁边再打开一个对话 |
| `Antidian: Search conversations` | 打开对话列表并聚焦搜索框 |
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

## 仓库说明

如果想告诉智能体如何在你的仓库中工作（仓库的组织方式、命名和链接约定、笔记使用的语言等），把它们写进仓库根目录的 `AGENTS.md`。运行 `Antidian: Edit vault instructions` 可以创建或打开这个文件。每次对话开始时，智能体都会读取它，或读取 `GEMINI.md` 以及 `.agents/rules/` 中的规则。每个文件超过 24 KB 的部分会被截断。

只适用于仓库某一部分的规则，可以写在该文件夹内的 `AGENTS.md`（或 `GEMINI.md`）中，例如 `Journal/AGENTS.md`。当打开的笔记位于这个文件夹或其子文件夹中时，Antidian 会随消息一起发送该文件：每个对话发送一次，文件改动后再发送一次。

Antigravity CLI 还会从仓库中加载生命周期钩子（`.agents/hooks.json`）和智能体插件（`.agents/plugins/`），并在对话开始时立即运行其中定义的命令。由于你下载或同步来的仓库可能带有这些文件，Antidian 会在第一次对话前列出它们并征求你的同意，文件改动后会再次询问。你可以在 **Settings → Antidian → Agent hooks and plugins** 中取消信任。智能体本身无法创建、修改、移动或删除这些文件。

## 对智能体隐藏笔记

如果不想让智能体接触某些文件和文件夹，把它们列在仓库根目录下名为 `.antidianignore` 的文件中。Obsidian 不显示以点开头的文件，因此请在 **Settings → Antidian → Ignored files** 中编辑它（那里还会显示你的规则隐藏了多少个文件），或使用任意文本编辑器。写法与 `.gitignore` 相同，每行一条规则：

```gitignore
# 一个文件夹及其中的所有内容
Journal/

# 每个客户文件夹中的某个文件
Clients/*/contract.md

# 所有 PDF
*.pdf

# Private 中除一篇笔记以外的所有内容
Private/*
!Private/Reading list.md
```

规则不区分大小写。要在某个文件夹中设置例外，请像上面那样把文件夹写成 `Private/*`：如果写成 `Private/`，其中的任何内容都无法再排除在规则之外。

这个文件会像链接一样跟随你的笔记：当你在 Obsidian 中重命名或移动文件、文件夹，或智能体移动文件时，写有其名称的规则会随之更新，并显示一条提示。例如，把 `Private` 重命名为 `Personal` 后，`Private/*` 会变成 `Personal/*`。靠通配符匹配的规则（如 `*.pdf`）保持不变；移出隐藏文件夹的笔记不再被隐藏，除非有规则写明了这篇笔记本身。在 Obsidian 之外（例如文件管理器中）进行的重命名不会通知 Obsidian，此时请自行更新这个文件。

智能体无法读取、搜索、列出、编辑、移动或删除被隐藏的文件，也无法新建与规则匹配的文件。如果它按路径请求这样的文件，会被告知你对它隐藏了该文件。它查看链接时，也看不到指向或来自隐藏笔记的链接。

Antidian 也不会替你发送被隐藏的笔记：当你打开这样的笔记时，它在输入框中的名称会加上删除线，并且不会作为上下文使用。隐藏的笔记不会出现在 `@` 菜单中；添加其中的选中内容、从仓库附加该文件，或在其中使用行内编辑时，只会显示一条提示。

对该文件的修改从你的下一条消息开始生效；如果某一轮正在运行，则从智能体的下一次工具调用开始生效。如果文件存在但无法读取，在恢复之前所有内容都会被隐藏。

它不涵盖以下内容：

- **已经发送的内容**会留在那个对话中。隐藏笔记后，请新建一个对话。
- **可见笔记中的文字**：未隐藏的笔记会按原文发送，包括其中链接到的隐藏笔记的名称，以及从隐藏笔记中引用的内容。
- **移动笔记时的链接**：如果智能体移动了一篇可见的笔记，Obsidian 也会更新隐藏笔记中指向它的链接。智能体可能会得知有多少篇笔记链接到它，但不会知道是哪些隐藏笔记。
- **仓库说明、规则和技能**：Antigravity CLI 会自行读取根目录的 `AGENTS.md` 或 `GEMINI.md`，以及 `.agents/` 中的规则和技能。如果某条规则匹配到其中的文件，设置中的 **Ignored files** 会列出它。
- **你自己的 MCP 服务器和配套插件**有各自的文件访问权限。
- **你粘贴的内容，或从 Obsidian 之外附加的文件**都会被发送，即使它是某个隐藏文件的副本。
- **其他设备**：Obsidian Sync 不会同步这个文件，请在每台设备上分别创建。

## 斜杠命令和技能

智能体提供的每个命令和技能都会出现在 `/` 菜单中，每个命令也会以 `Antidian: Run /<name>` 的形式出现在命令面板里，因此可以为它绑定快捷键。如果有选中的文本，命令会作用于选中内容。

技能用来教智能体一套你经常重复的流程，比如每周回顾或读书笔记模板。在仓库的 `.agents/skills/` 中新建一个文件夹，并在其中放一个 `SKILL.md` 文件：

```markdown
---
name: weekly-review
description: Summarize this week's daily notes into a weekly review.
---
Read the daily notes from the last 7 days, then write a review with three sections: Done, Open, and Next.
```

这个技能会立即出现在 `/` 菜单中，并以 `Antidian: Run /weekly-review` 的形式出现在命令面板里，在已经打开的对话中也能直接运行。在设置之外添加、编辑或删除的技能，会在你下次输入 `/` 时更新。放在 `~/.agents/skills/` 中的技能在所有仓库中都可用；它们会出现在新对话中。

你也可以在 **Settings → Antidian → Skills** 中管理仓库里的技能：新建技能，修改名称、描述和说明，或删除技能。重命名会移动整个文件夹，frontmatter 中的其他字段会保留，删除的技能会移到回收站。`SKILL.md` 有问题的技能会显示错误原因，能修复时还会提供 **Repair** 按钮。

[`examples/skills/`](examples/skills/) 文件夹中有现成的 Canvas、Bases 和 Dataview 技能，用来教智能体这些格式；还有一些只提出修改建议的工作流技能：`inbox-triage` 整理收件箱文件夹，`vault-doctor` 检查失效链接、孤立笔记、同名笔记和空笔记，`link-mentions` 把对某篇笔记的纯文本提及变成链接，`daily-catch-up` 用你的模板补建漏掉的日记，`vault-onboarding` 为你起草 `AGENTS.md`。把需要的文件夹复制到 `.agents/skills/` 中即可。

Antidian 自带一个技能：`achart` 教智能体[图表](#对话)的格式，包括跟随笔记更新的图表。它在每个仓库中都可用，不会往仓库里添加文件；当你要求在笔记中加入图表或运行 `/achart` 时，智能体会读取它。如果想修改它，在仓库中添加一个名为 `achart` 的技能即可：会改用你的版本。

## MCP 服务器和配套插件

在 **Settings → Antidian → MCP servers** 中添加更多工具：

- **配套插件**：专为 Antidian 设计的 Obsidian 插件（例如 **Excalidraw MCP**）启用后会被自动发现；其服务器未运行时显示为 **stopped**。可以在这个列表中单独开启或关闭每一个。
- **你自己的 MCP 服务器**：添加、编辑、开启或关闭、删除服务器，无论它运行在你的电脑上还是在线上。Antigravity CLI 使用同一份列表。修改会在新对话中生效。

## 笔记中的按钮和插件 API

像 ```` ```antidian ```` 这样带有 `label:` 和 `prompt:` 行的代码块（加上 `new: true` 则在新对话中发送）会变成一个按钮，把其中的提示词发送到侧边栏；提示词会显示在按钮下方，在你点击之前什么都不会运行。其他插件（QuickAdd、Templater 或你自己的脚本）可以通过 `app.plugins.plugins.antidian.api` 发送提示词和运行命令。

## 设置

在 **Settings → Antidian** 中你可以：

- 使用 Google 账号登录，并选择默认模型和默认权限模式；
- 关闭 **Confirm risky changes in auto mode**，让 Auto 模式不经询问就执行删除、会改写链接的移动、删除属性和大段删除；
- 关闭 **Inline editor diff**，改为在侧边栏而不是笔记内审阅修改；
- 开启 **Include open tabs**（见[隐私与网络使用](#隐私与网络使用)）；
- 打开或创建仓库说明；
- 在 **Ignored files** 中选择智能体看不到的文件（见[对智能体隐藏笔记](#对智能体隐藏笔记)）；
- 管理技能、MCP 服务器和配套插件，并检查 Antigravity CLI 的更新；
- 在 **Advanced** 中：使用你自己的 Antigravity CLI，信任公司证书（用于企业代理或 VPN），或显示原始工具数据以便排查问题。

## 工作原理

<p align="center">
  <img src="assets/how-it-works.svg" alt="你的仓库只能通过 Antidian 访问。Antidian 运行 Antigravity CLI，CLI 向 Antidian 请求仓库工具，并把请求发送到 Google 的 Antigravity 后端。每一处修改都会先暂存、检查，等你审阅后才连同撤销快照一起应用。" width="920">
</p>

Antidian 在后台运行 Google 官方的 Antigravity CLI（`agy`）。智能体、模型、对话、命令和技能都来自 Antigravity。Antidian 提供对话侧边栏，以及智能体访问你的仓库的唯一途径：一组通过 Obsidian 本身工作的工具，因此每一处修改都可以审阅和撤销。技术细节见 [ARCHITECTURE.md](ARCHITECTURE.md)。

## 隐私与网络使用

- **发送给 Google 的内容**：Antidian 使用你的 Google 账号登录，并通过 `agy` 把你的提示词、附加的媒体，以及对话中读取过的笔记和文件发送到 Google 的 Antigravity 后端。它从不上传整个仓库，也不会发送你在 `.antidianignore` 中列出的文件（不涵盖的情况见[对智能体隐藏笔记](#对智能体隐藏笔记)）。想确切了解某一轮发送了什么，打开该回复的追踪（回复下方的眼睛图标）：你的消息、附加的 Obsidian 上下文、附件，以及模型收到的每个工具结果，并附有大小。Antidian 把自己的对话数据保存在插件文件夹的 `sessions/` 文件夹中，而不是 `data.json`：自定义标题、分支、旁支对话的标题、置顶和已删除的对话，以及每一轮用于追踪的少量信息（时间、工具名称、权限模式；不含笔记内容）。开启 **Include open tabs**（默认关闭）后，其他已打开笔记的名称、标题和标签也会被发送，但不包括正文。
- **回答能做什么**：对于其他插件会在笔记中运行的代码，例如 `dataviewjs` 代码块、Dataview 行内查询和 Templater 命令，回答和待审阅的修改只会显示，不会运行。网络图片和嵌入的笔记在这里显示为链接，点击之前不会加载任何内容。在你的笔记中，它们照常工作。
- **网页**：智能体打开网页前会先询问你，并显示完整网址。**Allow for this session** 只对该网站有效。
- **后端程序**：如果尚未安装 `agy`，Antidian 会从 Google 的发布地址下载官方 Antigravity CLI，并在运行前进行校验。你也可以在 **Settings → Antidian → Advanced** 中指定自己的程序。
- **撤销历史**：为了在重启后仍能撤销修改，每次修改前的笔记副本会保存在插件文件夹中（`change-history.json`，最多约 5 MB）。除非你同步了 `.obsidian` 文件夹，否则它们只保存在你的电脑上。可以在 **Agent changes** 窗口中清除。
- **仓库中的钩子和智能体插件**：它们会绕过 Antidian 的检查，在你的电脑上运行命令。因此只要仓库中有你尚未按当前内容信任过的钩子或插件，Antidian 就会在对话开始前询问你（见[仓库说明](#仓库说明)）。你的选择保存在本机上，而不是仓库里。
- **无遥测**：Antidian 本身不做任何数据统计。它运行的唯一服务器是 MCP 服务器，只监听 `127.0.0.1`，并且需要 bearer token。

### 为什么需要这些权限

Antidian 需要驱动一个本地智能体进程，因此 Obsidian 的自动审核会在插件页面上列出以下能力：

- **执行命令**（`child_process`）：直接启动 `agy` 程序（不经过 shell），并运行 `tar` 解压下载的文件。智能体没有 shell 权限：它用内置工具运行命令或写入文件的请求都会被拒绝；仓库访问通过 MCP 服务器进行，因此它的内置文件工具无法打开你的仓库。无需询问即可进行的操作只有：读取技能文件（`<vault>/.agents/skills/`、`~/.agents/skills/`、`~/.gemini/config/skills/`，以及 Antidian 自带的、位于 `~/.gemini/<app-data-dir>/skills/` 中的技能）、`agy` 保存在 `~/.gemini/<app-data-dir>/mcp/<server>/` 中的 MCP 工具定义，以及当前会话保存在 `~/.gemini/<app-data-dir>/brain/<session>/.system_generated/` 下的工具输出，此外还可以搜索网页。打开网页（仅限 `http` 和 `https`，因为网站会收到完整的网址）以及其他任何操作（例如读取电脑上其他位置的文件）都会等待你选择 **Allow once**、**Allow for this session** 或 **Deny**。对你自己添加的 MCP 服务器以及已启用的本地 `*-antidian` 配套插件的调用会被允许。在 Plan 模式下，只有只读工具无需询问即可运行：配套插件中名称表明只读的工具（例如 `get_…` 或 `list_…`），以及其他服务器中标记为只读的工具；其余调用都会先询问。当某个工具被拒绝时，`agy` 会结束这一轮对话：Antidian 会说明是哪个工具以及原因，并提供 **Continue** 按钮。
- **访问仓库以外的文件**（`fs`）：在 `~/.gemini/bin` 中安装和更新 `agy`，把 Antidian 自带的技能写入 `~/.gemini/<app-data-dir>/skills/`，读取和删除本插件在 `~/.gemini` 下的对话和日志，并读取你配置的证书文件或你通过粘贴、拖放附加的文件。
- **枚举仓库文件**：列出文件，以便智能体搜索你的仓库、你可以 `@` 提及笔记。搜索在本地进行，只有智能体请求的结果才会被发送。
- **剪贴板**：点击消息的复制按钮时复制该消息；粘贴到输入框时读取复制的文件路径。
