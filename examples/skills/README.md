# Example skills

Ready-made skills that teach the agent Obsidian file formats it can already read and write as text, and common vault workflows. The workflow skills only propose changes: every edit goes through the vault tools, so it waits for your approval in Ask mode and can be undone. Copy a folder into `.agents/skills/` in your vault (or `~/.agents/skills/` for every vault), then start a new conversation.

| Skill | Teaches | Needs |
| --- | --- | --- |
| [`canvas`](canvas/SKILL.md) | JSON Canvas (`.canvas`): node types, edges, colors, layout on a grid | Obsidian's Canvas core plugin |
| [`bases`](bases/SKILL.md) | Bases (`.base` files and ```` ```base ```` blocks): filters, formulas, views, summaries | Obsidian 1.9+ (kanban views 1.14+) |
| [`dataview`](dataview/SKILL.md) | Dataview DQL, inline fields, inline queries, DataviewJS | The Dataview community plugin |
| [`inbox-triage`](inbox-triage/SKILL.md) | Sorting an inbox folder: suggest a folder, title, tags, and properties per note from how the vault is organized, then move them after you approve | Nothing |
| [`vault-doctor`](vault-doctor/SKILL.md) | A vault checkup: broken links, orphan notes, notes with the same title, and empty notes, reported by category; fixes only the categories you approve | Nothing |
| [`link-mentions`](link-mentions/SKILL.md) | Turning plain mentions of a note's title or aliases into `[[wikilinks]]`, each rated high, medium, or low confidence, after you approve | Nothing |
| [`daily-catch-up`](daily-catch-up/SKILL.md) | Creating the daily notes you missed from your daily-note template, optionally listing the notes you changed that day | Obsidian's Daily notes core plugin |
| [`vault-onboarding`](vault-onboarding/SKILL.md) | Drafting your vault instructions (`AGENTS.md`) from folder names, headings, tags, and properties, plus a few questions, without reading your notes | Nothing |

Each skill is a `SKILL.md`; `bases` and `dataview` also have a `reference.md` with the full function list, which the agent reads only when it needs it.

The agent picks a skill on its own when your request matches its description, or you can run it with its name after `/`, such as `/canvas` or `/vault-doctor`. Edit them to fit your vault: add your property names, folders, or favorite queries.
