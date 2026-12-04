# How to build P9

Rules for every agent and person changing this repo, in every PR. Read this before writing code.

**Stack:** Astro with React islands (`apps/web`), a Hono server (`apps/server`), an Electron shell
(`apps/desktop`), TypeScript and modern JavaScript, built with Vite. Styling is plain CSS with theme tokens
(`apps/web/src/lib/*.css`, `apps/web/src/styles/`); there is no Tailwind and no component kit. Dev Focus runs the
editor through `@codingame/monaco-vscode-api`.

| Path | What it holds |
|---|---|
| `apps/server/` | The Hono daemon: chats, agents, Mission, the MCP tools |
| `apps/desktop/` | Electron main, sandboxed preload, IPC |
| `apps/web/` | The Astro page and its React islands; the phone page |
| `apps/dev/` | Dev Focus |
| `packages/protocol/` | Route inventory and request limits |
| `packages/files/` | The only module allowed to change workspace files |
| `scripts/` | Build, scan, diagnostics and install scripts |
| `test/` | Real-process tests, one file per area |

## 1. Before you write code

1. Read the row (the task) in full, then read the code it touches. A row that is already done gets its evidence,
   not a rebuild.
2. **Find the existing path first.** Ask which code already does almost this job, and use it. A new special case
   needs a reason why the existing path cannot carry it.
3. **Smallest change that works.** Fix the root cause in the shared function, not in one caller. No config options,
   layers or flexibility for cases nobody asked for.

## 2. Code rules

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
- **Time new reads on the hot path** (startup, a list, a per-item lookup) against real-sized data, and fix a slow one
  before review.
- **Names** say what the thing is for: `camelCase` for functions and variables, `PascalCase` for classes and
  components, `kebab-case` for file names and CSS. Booleans read as a question (`isLoading`, `hasError`).

## 3. Code comments

A comment says **what** a function or block is and **why** it is needed. Nothing else.

- Keep it short: usually one line, a few lines at most for a reason that is not obvious from the code.
- **No history.** No row or issue numbers, PR numbers, dates, review rounds or people's names. Git and the issue
  tracker keep the history. When you touch a comment that carries history, rewrite it to what and why.
- Don't restate the code. If a name can carry the meaning, rename instead of commenting.
- A deliberate shortcut gets one `ponytail:` comment naming its limit.

## 4. Tests

- Write the test that fails for the row's reason first, then the fix, then watch it pass.
- Tests check that the app works, not that lines were removed. When a change alters behaviour, rewrite that
  behaviour's test and delete the old one.
- Run only the tests the change needs. Maintainers run tests only in their capped test environment, never directly
  on a workstation. Elsewhere, run a single test file through `node scripts/with-tmp.mjs node --test <file>`: the
  wrapper skips the first-run setup and walkthrough by default and gives the run a throwaway temp folder.

## 5. Building a PR

- **One PR per feature**, about 800 changed lines at most; a bigger one splits by files.
- **A change to stored or running state** (queues, send and retry, stop, locks, stored records, restart) is its own
  PR and starts with a short design note: the states, the one record, what each event does in each state, and the
  write order.
- **The UI is part of the feature.** Layout, spacing, empty, loading, error and long-text states and phone width are
  done and screenshotted before review. No "polish later".
- **Later is guarded by size.** Something found during the work is fixed in this PR. Maintainers may put a small
  find in the phase's small-fixes PR instead, and only a job as big as its own PR gets a separate row, which says
  why. Contributors outside the maintainers open an issue for any find they leave out of their PR, whatever its
  size.
- **Push early, as a draft.** A PR stays a draft through review and is marked ready only after the review passes. Run `pnpm check:quick` before every push: CI's first job runs the same file (type check, licences,
  scan, convention tests), under two minutes, and a red there stops the run before the long test jobs start.
  Maintainers run `pnpm check:quick --no-tests` and the files `node test/shard.mjs quick` lists in their capped test
  environment.

## 6. Before you send it to review

1. **Self-check.** Read your own diff and ask: how will this break, how will it annoy the person using it, and how
   can it be simpler? Fix what you find, rerun the tests, then send. Say in the send what the self-check changed.
2. **Three-foot rule.** Something broken you see near your work gets fixed, not left. Keep the scope tight otherwise.
3. **Fix the weakest part.** Name the weakest part of your change, and if it can be fixed now, fix it. The PR's
   "Weakest part:" line is only what truly cannot be fixed in this PR, with the reason.
4. **Don't ship broken.** Never push for review or merge something you know is broken. If part of the change cannot
   be made to work, cut that part out of the PR.
5. **The PR body answers:** which existing path does almost this and why it is not used; what new kind of thing
   (a type, a flag, a mode, a stored record) it adds and why an existing one cannot carry it; and the weakest part.

## 7. Review

- The review opens with the **simplest fix**: an existing path that makes the change unneeded, one change that
  removes several findings, or code that can be deleted. A named simplest fix is made instead of the patches.
- Every finding is labelled: `important` (this PR adds or worsens it), `pre-existing` (already on `main`), or `nit`.
  Only an `important` finding with real harm (lost data, a crash or hang, running out of memory, the feature not
  working, or something that works on `main` breaking) that a normal user hits by plain steps blocks the merge.
  Two things always block: a security problem, and a report (a crash report, log or issue) showing it really
  happened to someone.
- Before fixing a blocker, write the test that fails for the reviewer's reason. A fix commit names its test, or
  carries a line `No test: <reason>`.
- Round 1 reviews the whole PR. Round 2 checks only the fix. After a round 2 that still blocks there is no round 3:
  cut, redesign or split, then start again at round 1.

## 8. Writing (code, commits, PRs, docs)

- Describe P9's features in P9's own words. Never name another app as the model for a feature; name an app only when
  P9 really uses it and has to credit it.
- No personal names in code, commits or PRs.
- Plain words and short sentences.
