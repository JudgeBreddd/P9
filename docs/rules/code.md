# Code rules

How P9 code and its comments are written. Read before writing code; `AGENTS.md` sections 2 and 3 are the short form.

## Code

- **Lists over hardcoding.** Anything named in more than one place (agent ids, model names, providers, settings
  keys) lives in one list, and every other place reads that list. Build checks hold this:
  `test/agent-literals.test.mjs` and `test/model-literals.test.mjs` keep a per-file count that may only go down.
  When you find the next repeated name, give it a list and a check of the same kind.
- **Theme tokens, never raw values.** Colours, spacing and fonts come from the theme's CSS variables. No hex code or
  pixel value written into a component.
- **No duplication.** The same logic needed in a second place becomes one shared function.
- **No dead code.** Remove unused functions, commented-out blocks and unused flags in the same PR that stops using
  them.
- **Every agent, not just one.** A feature works for every agent P9 runs (stop, usage, macros, hooks, archive, and
  the rest). If one agent truly cannot support it, say so in the code and the PR, with the reason.
- **The Mission space file is open to edit.** Code draws what the space file says, in the order it says. A layout
  the file cannot express gets a new optional field that every editor (the file, Mission's editor, the MCP tools)
  reads and writes, never code that special-cases one section or id.
- **Packages before hand-rolling** for solved problems. When a package is upgraded, adopt its new features; never
  wrap them back into the old shape.
- **Redrawn lists keep their nodes.** Every row of a list that redraws on events carries a stable `data-key` (the
  item's id, never its index), and a redraw with no change touches no node (`setHTML` skips an unchanged string).
  The key goes on the list's direct child (morph pairs those). Known unkeyed exceptions: Mission tiles, Mission folder
  and log rows (until Bento replaces Mission), and the git card's commit dialog (drawn once, never redrawn). `test/o152-patch.test.mjs` holds the checks.
- **Time new reads on the hot path** (startup, a list, a per-item lookup) against real-sized data, and fix a slow one
  before review.
- **Names** say what the thing is for: `camelCase` for functions and variables, `PascalCase` for classes and
  components, `kebab-case` for file names and CSS. Booleans read as a question (`isLoading`, `hasError`).

## Comments

A comment says **what** a function or block is and **why** it is needed. Nothing else.

- Keep it short: usually one line, a few lines at most for a reason that is not obvious from the code.
- **No history.** No row or issue numbers, PR numbers, dates, review rounds or people's names. Git and the issue
  tracker keep the history. When you touch a comment that carries history, rewrite it to what and why.
- Don't restate the code. If a name can carry the meaning, rename instead of commenting.
- A deliberate shortcut gets one `ponytail:` comment naming its limit.
