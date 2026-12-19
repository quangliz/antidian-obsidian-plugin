---
name: vault-onboarding
description: Draft the vault instructions (AGENTS.md at the vault root) from the vault's structure and a few questions to the user, so the agent knows how this vault is organized and how to write in it. Use when the user is new to Antidian, asks to set up or write AGENTS.md or vault instructions, or asks the agent to learn how their vault is organized.
---

# Vault onboarding

`AGENTS.md` at the vault root tells the agent how this vault works; the agent reads it at the start of every conversation. You draft it from what the vault's structure shows and what the user tells you. You learn from structure (folder names, headings, tags, property names), not by reading the user's notes, and nothing is written until the user approves the draft.

## 1. Start from what exists

- `read_note` on `AGENTS.md`. If it exists, you are proposing additions to it, not a replacement: keep every line the user wrote.
- `AGENTS.md` files inside folders are folder rules: leave them as they are.

## 2. Look at the structure

- `get_vault_overview` with `sections: ["folders", "tags", "properties"]` and `depth: 2`.
- For each of the largest top-level folders (at most 6), `list_notes` with that `folder`, `sortBy: "mtime"`, and `limit: 5`, then `get_note_outline` on 2 of them: how its notes are named and how they are laid out.
- `get_daily_note` (no date) to see whether daily notes are set up, and where.
- Do not `read_note` the user's notes for this. If the outlines are not enough to tell what a folder is for, ask.

## 3. Ask what structure cannot show

Ask at most 4 short questions, with `ask_question` if it is available, otherwise in one message. Pick from:

- What the vault is mainly for (work, study, research, journal, writing, a mix).
- The language(s) notes are written in, and the language to answer in.
- Where new notes should go when nothing else fits.
- Anything the agent must never do (for example: touch `Journal/`, delete notes, change properties).

## 4. Draft

Keep it under about 50 lines. Write only what you saw or were told; mark guesses as "(check)". A useful shape:

```markdown
# Vault instructions

## What this vault is
One or two sentences.

## Layout
- `Projects/`: one note per project, named after the project. Status in the `status` property.
- `Daily/`: daily notes, `YYYY-MM-DD`, from the daily template.

## Conventions
- Notes are written in Vietnamese; answer in Vietnamese.
- Tags: `#idea`, `#meeting`, `#read`. Don't invent new tags; ask.
- Link people and projects with [[wikilinks]].

## Don't
- Never edit notes in `Journal/`.
```

Show the draft in the chat and ask for changes. Revise until the user is happy. In Plan mode, stop at the draft.

## 5. Write it

- New file: `create_note` at `AGENTS.md`.
- Existing file: add the new sections with `append_note`, or `patch_note` one section; never rewrite the whole file.

Tell the user that new conversations will use it, and that they can open it any time with **Antidian: Edit vault instructions**.
