---
name: canvas
description: Create or edit Obsidian Canvas (.canvas) files, such as idea maps, flowcharts, and boards that link notes. Use when the user asks for a canvas, a visual map of notes, or changes to an existing .canvas file.
---

# Obsidian Canvas

A `.canvas` file is plain JSON in the [JSON Canvas 1.0](https://jsoncanvas.org/spec/1.0/) format. You read it with `read_note` and write it with the vault tools like any other text file. Obsidian draws it when the user opens it.

## Workflow

1. **Gather content first.** Read or search the notes the canvas should show. Use real vault paths for `file` nodes; never invent a path.
2. **Editing an existing canvas:** `read_note` it first. Keep every existing `id`, position, and attribute you are not asked to change. Users arrange canvases by hand; do not re-layout their work.
3. **Plan the layout** on a grid before writing JSON (see Layout).
4. **Write:**
   - New canvas: `create_note` with a path ending in `.canvas`.
   - Small change (one label, one node's text): `replace_block` with an `oldText` that occurs once in the file.
   - Adding or moving several nodes: `edit_note` with the whole file.
5. **Check before writing:** the JSON parses, every `id` is unique across nodes *and* edges, and every edge's `fromNode` and `toNode` exists.
6. Tell the user what you drew and where it is. You cannot see the rendered canvas, so mention that they can rearrange it.

## Format

```json
{
  "nodes": [
    {"id": "goal", "type": "text", "x": 0, "y": 0, "width": 260, "height": 80, "text": "# Goal\nShip v2"},
    {"id": "spec", "type": "file", "x": 360, "y": -120, "width": 400, "height": 300, "file": "Projects/v2 Spec.md"},
    {"id": "site", "type": "link", "x": 360, "y": 260, "width": 400, "height": 240, "url": "https://example.com"}
  ],
  "edges": [
    {"id": "goal-spec", "fromNode": "goal", "fromSide": "right", "toNode": "spec", "toSide": "left", "label": "defined in"}
  ]
}
```

Top level: optional `nodes` and `edges` arrays.

**Every node:** `id` (string, unique), `type`, `x`, `y`, `width`, `height` (integers, pixels), optional `color`.

| `type` | Extra keys |
| --- | --- |
| `text` | `text` (required): Markdown. Use `\n` for line breaks inside the JSON string. |
| `file` | `file` (required): vault path including extension (`Notes/Idea.md`, `Assets/chart.png`, `Board.base`). Optional `subpath` starting with `#`: `#Heading` or `#^block-id`. |
| `link` | `url` (required). |
| `group` | Optional `label`, `background` (image path), `backgroundStyle`: `cover`, `ratio`, or `repeat`. |

**Edges:** `id`, `fromNode`, `toNode` (required). Optional `fromSide` / `toSide` (`top`, `right`, `bottom`, `left`), `fromEnd` (default `none`) / `toEnd` (default `arrow`), each `none` or `arrow`, `label`, `color`. For a two-way arrow set `"fromEnd": "arrow"`; for a plain line set `"toEnd": "none"`.

**Colors:** a hex string such as `"#4a90d9"`, or a preset `"1"` red, `"2"` orange, `"3"` yellow, `"4"` green, `"5"` cyan, `"6"` purple. Prefer presets: they follow the user's theme.

**Order:** the `nodes` array is the z-order, first drawn at the bottom. Put `group` nodes *before* the nodes inside them, or the group will cover them.

## Layout

- Coordinates are pixels; `x` grows right, `y` grows down; negative values are fine. A node's position is its top-left corner.
- Use a grid. Sizes that read well: text 260×80 to 400×200, file 400×300 (400×500 for a long note), link 400×240.
- Leave at least 80 px between nodes, and 120 px or more where an edge has a label.
- Flows: left to right (`fromSide: right` → `toSide: left`) or top to bottom (`bottom` → `top`). Set sides explicitly so edges do not cross nodes.
- Mind maps: the central node at `0,0`, branches on a ring around it, leaves further out on the same side as their branch.
- Groups: make the group 40 px larger than its contents on every side, plus about 40 px at the top for the label. A node is inside a group when its box lies entirely inside the group's box; there is no parent key.
- Text height: about 25 px per line at the default width; grow `height` for longer text rather than letting it overflow.

## IDs

Use short, readable, unique ids (`goal`, `spec`, `goal-spec`). Obsidian writes 16-character hex ids; both work. When adding to an existing canvas, check that a new id is not already used.

## Avoid

- Pasting a whole note's text into a `text` node. Link the note with a `file` node instead, so it stays in sync.
- Rewriting a user's canvas from scratch to add one node.
- `file` nodes for notes that do not exist. Create the note first, or use a `text` node.
