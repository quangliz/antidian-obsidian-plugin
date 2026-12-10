# Example skills

Ready-made skills that teach the agent Obsidian file formats it can already read and write as text, and common vault workflows. Copy a folder into `.agents/skills/` in your vault (or `~/.agents/skills/` for every vault), then start a new conversation.

| Skill | Teaches | Needs |
| --- | --- | --- |
| [`canvas`](canvas/SKILL.md) | JSON Canvas (`.canvas`): node types, edges, colors, layout on a grid | Obsidian's Canvas core plugin |
| [`bases`](bases/SKILL.md) | Bases (`.base` files and ```` ```base ```` blocks): filters, formulas, views, summaries | Obsidian 1.9+ (kanban views 1.14+) |
| [`dataview`](dataview/SKILL.md) | Dataview DQL, inline fields, inline queries, DataviewJS | The Dataview community plugin |
| [`inbox-triage`](inbox-triage/SKILL.md) | Sorting an inbox folder: suggest a folder, title, tags, and properties per note from how the vault is organized, then move them after you approve | Nothing |

Each skill is a `SKILL.md`; `bases` and `dataview` also have a `reference.md` with the full function list, which the agent reads only when it needs it.

The agent picks a skill on its own when your request matches its description, or you can run it with `/canvas`, `/bases`, `/dataview`, or `/inbox-triage`. Edit them to fit your vault: add your property names, folders, or favorite queries.
