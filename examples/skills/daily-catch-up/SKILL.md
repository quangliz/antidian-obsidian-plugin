---
name: daily-catch-up
description: Find the days in a recent period that have no daily note and create them from the user's daily-note template, optionally listing the notes the user worked on that day, after the user approves. Use when the user missed some daily notes, asks to catch up or backfill daily notes, or to fill gaps in their journal.
---

# Daily-note catch-up

When someone skips a few days, their daily notes have gaps. You find the missing days and create those notes the way Obsidian would, from the user's own template. You never write journal entries for them: anything you add is a list of what the vault shows, clearly labeled.

## 1. Which days

- Use the period the user gives. Otherwise the last 7 days, not including today. Never more than 31 days at once.
- Call `get_daily_note` for each day (`date` as `YYYY-MM-DD`, or a day offset such as `-3`). It returns the path, whether the note exists, and, for a missing one, `initialContent`: the user's template already filled in for that date.
- If `dailyNotesEnabled` is false, say that the Daily notes core plugin is off and ask before going on. The paths would then use the default format.

## 2. What happened those days (only if the user wants it)

Ask once whether each new note should list the notes changed that day. If yes, for each missing day, `list_notes` with `modifiedAfter` set to that day and `modifiedBefore` set to the next day. Leave out daily notes and templates. Note that a note changed again later no longer shows up on its earlier day, so the list may be incomplete.

## 3. Show the plan

| Day | Path | Starts from | Notes changed that day |
| --- | --- | --- | --- |
| Mon 2026-12-14 | `Daily/2026-12-14.md` | template `Templates/Daily.md` | 3 |

Days that already have a note are not touched; say how many there were. Ask whether to create all of them, some, or none. In Plan mode, stop here.

## 4. Create

For each approved day, `create_note` at the exact `path` `get_daily_note` returned:

- Content: `initialContent` unchanged. Without a template, a single `# <date>` heading.
- If the user wanted the list, add it at the end under a heading of its own, in the note's language, for example:

  ```markdown
  ## Notes changed this day
  - [[Project Atlas]]
  - [[Reading list]]
  ```

- If `usesTemplater` is true, the template has Templater tags (`<% %>`) that only Templater can fill in. Say so, and ask whether to create the notes with the tags left as they are or leave those days for the user.

Never put your own summary of the day or invented entries in a daily note.

## 5. Report

Which notes you created, which days already had one, and anything you skipped.
