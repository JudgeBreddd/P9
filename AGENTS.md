# How to build P9

Rules for every agent and person changing this repo, in every PR. The full rules are in the files below, and they bind
the same as these: open the one that fits before that part of the work.

| Before you | Read |
|---|---|
| Write or change code | [docs/rules/code.md](docs/rules/code.md) |
| Plan a change, write a test, open a PR, or answer a review | [docs/rules/pull-requests.md](docs/rules/pull-requests.md) |
| Mark a PR ready, handle a red or flaky test, merge, or touch CI | [docs/rules/ci.md](docs/rules/ci.md) |

- **Stack:** Astro with React islands, a Hono server, an Electron shell, TypeScript and modern JavaScript, Vite. Styling
  is Tailwind and shadcn components on Base UI, coloured by theme tokens. Dev Focus runs `@codingame/monaco-vscode-api`.
- **Where:** `apps/server/` the Hono daemon (chats, agents, Mission, MCP tools) · `apps/desktop/` Electron · `apps/web/`
  the page and the phone page · `apps/dev/` Dev Focus · `packages/protocol/` routes and request limits · `packages/files/`
  the only module allowed to change workspace files · `scripts/` build, scan, install · `test/` one file per area.

## 1. Before you write code

1. Read the row (the task) in full, then the code it touches. A row that is already done gets its evidence, not a rebuild.
2. **Find the existing path first.** Ask which code already does almost this job, and use it. A new special case
   needs a reason why the existing path cannot carry it.
3. **Smallest change that works.** Fix the root cause in the shared function, not in one caller. No config options,
   layers or flexibility for cases nobody asked for.

## 2 to 6. While you build

- **2. Code rules.** Lists over hardcoding, theme tokens over raw values, no duplication, no dead code, and every feature
  works for every agent P9 runs.
- **3. Code comments.** What it is and why it is needed, in a line. No row, issue or PR numbers, dates or names.
- **4. Tests.** The failing test first, then the fix. Only what the change needs; maintainers never run them on a workstation.
- **5. Building a PR.** One feature per PR, about 800 lines at most. `pnpm check:quick` before every push. A change to
  stored or running state starts with a design note. Maintainers open a draft; others follow `CONTRIBUTING.md`.
- **6. Before review.** Read your own diff and fix what you find. Never push for review or merge what you know is broken.

## 7. Review

- The review opens with the **simplest fix**: an existing path that makes the change unneeded, one change that
  removes several findings, or code that can be deleted. A named simplest fix is made instead of the patches.
- Every finding is labelled: `important` (this PR adds or worsens it), `pre-existing` (already on `main`), or `nit`.
  Only an `important` finding with real harm (lost data, a crash or hang, running out of memory, the feature not working,
  or something that works on `main` breaking) that a normal user hits by plain steps blocks the merge. Two things always
  block: a security problem, and a report (a crash report, log or issue) showing it really happened to someone.
- Automated reviewers mark severity by the same bar. **P0 / Critical**: a security problem, or a report. **P1 / Major**:
  a finding that blocks by the rule above; give the numbered steps a normal user follows to hit it. **P2 / Minor** or
  below: everything else, including `pre-existing` and `nit`. A normal user is one person on a 4-core, 12 GB Linux
  server with P9 on default settings, up to 10 agent chats open and P9 running for days. Not normal: killing P9
  mid-action, two windows racing on one item, hand-edited internal files, data from an old release, many agents writing
  one file at once.
- Round 1 reviews the whole PR, round 2 only the fix. No round 3: cut, redesign or split, then start again at round 1.

## 8. Writing (code, commits, PRs, docs)

- Describe P9's features in P9's own words. Never name another app as the model for a feature; name an app only when
  P9 really uses it and has to credit it.
- No personal names in code, commits or PRs. Plain words and short sentences.

## 9. CI, flakes and merging

All of it is in [docs/rules/ci.md](docs/rules/ci.md). A maintainer's PR stays a draft until its review passes.
