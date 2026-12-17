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
- **Redrawn lists keep their nodes.** Every row of a list that redraws on events carries a stable `data-key` (the
  item's id, never its index), and a redraw with no change touches no node (`setHTML` skips an unchanged string).
  The key goes on the list's direct child (morph pairs those). Known unkeyed exceptions: Mission tiles, Mission folder
  and log rows (until Bento replaces Mission), and the git card's commit dialog (drawn once, never redrawn). `test/o152-patch.test.mjs` holds the checks.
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
- **Push early, as a draft** (when to mark it ready: section 9). Run `pnpm check:quick` before every push: CI's first job runs the same file (type check, licences,
  scan, convention tests), under two minutes, and a red there stops the run before the long test jobs start.
  Maintainers run `pnpm check:quick --no-tests` and the files `node test/shard.mjs quick` lists in their capped test
  environment.

## 6. Before you send it to review

1. **Self-check.** Read your own diff and ask: how will this break, how will it annoy the person using it, and how
   can it be simpler? Fix what you find, rerun the tests, then send. Say in the send what the self-check changed.
2. **Three-foot rule.** Something broken you see near your work gets fixed, not left. Keep the scope tight otherwise.
3. **Fix it now.** Ask what is most likely wrong with your change and fix it in this PR. What truly cannot be fixed
   here gets its own row or issue, never a line in the PR or a commit message.
4. **Don't ship broken.** Never push for review or merge something you know is broken. If part of the change cannot
   be made to work, cut that part out of the PR.
5. **The PR body answers:** which existing path does almost this and why it is not used; what new kind of thing
   (a type, a flag, a mode, a stored record) it adds and why an existing one cannot carry it.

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
- Automated reviewers mark severity by the same bar. **P0 / Critical**: a security problem, or a report. **P1 / Major**:
  a finding that blocks by the rule above; give the numbered steps a normal user follows to hit it. **P2 / Minor** or
  below: everything else, including `pre-existing` and `nit`. A normal user is one person on a 4-core, 12 GB Linux server with P9 on
  default settings, up to 10 agent chats open and P9 running for days. Not normal: killing P9 mid-action, two windows
  racing on one item, hand-edited internal files, data from an old release, many agents writing one file at once.

## 8. Writing (code, commits, PRs, docs)

- Describe P9's features in P9's own words. Never name another app as the model for a feature; name an app only when
  P9 really uses it and has to credit it.
- No personal names in code, commits or PRs.
- Plain words and short sentences.

## 9. CI, flakes and merging

The one place for these rules. Workflow and script comments say only what their own step does.

- **What runs when.** Pushes to `main` run Tests; a push to any other branch runs nothing by itself, its PR does. A
  draft PR runs only `quick`. Marking it ready runs the full jobs: `quick` decides whether the change needs the Linux
  shards and the Windows jobs (`heavy`), and a job it skips counts as passed. The `tests` job sums it all up.
- **Draft until the review passes.** Mark the PR ready once, after the review passes, as its own step
  after the push.
- **What merges.** Squash only; the branch is deleted on merge. `main` requires two checks on the exact head: `review`
  (the review passed on that head) and `tests` from the ready PR's run. A draft's run reports `tests (draft)` and a
  dispatch reports `tests (by hand)`; neither counts.
- **One automatic retry: the failover.** When test files fail, the job runs those files once more, after the others,
  every test in its order (`scripts/retry-once.mjs`), so a test that fails only after an earlier test in its file fails
  again. It retries only a test's own failure in a file that
  finished; a timeout, a hook or file-level error, or a run that did not finish stays red at once. A pass on the retry
  is green and writes `P9_FLAKE <file>:<line>:<column> :: <title>` to the log and the job summary. A test that fails
  twice, or any test of a file that fails on the retry, fails the job.
- **No hand rerun as the fix.** A rerun of a whole run costs a full run and hides the cause. When a
  job is red after the retry:
  1. The failing test covers code the PR changed: fix it in the PR.
  2. It covers code the PR did not touch, on a Linux shard: quarantine it in the PR with an entry in
     `test/quarantine.json` (`file`, `name`, `row`, `since`) and an open row for its root cause, then push. The
     automatic shards skip it and the `quarantine` job runs it and reports, never blocking; a Tests dispatch that names
     the file runs it in full. The retry reruns a file's quarantined entries together, so an entry that passed first can
     report "passed and failed" when its sibling's retry turns it red: a real red for its row, not a bug in the report. `test/quarantine.test.mjs` checks each entry's test exists, its row id is well formed and
     it is at most 14 days old; that the row is still open is checked by hand, and whoever closes the row removes the
     entry. A test leaves quarantine as fixed only after its fix merged and two Tests dispatches naming its file
     (`gh workflow run test.yaml --ref main -f files=<file>`) passed it on `main` on the first attempt (no `P9_FLAKE`
     line for it in the run's summary): the quarantine job runs it alone and a dev-space run is not a CI runner, so
     passes there alone do not count. A row closed without a fix (the test deleted or replaced) drops its entry in the
     same PR.
  3. The same on a Windows job: Windows has no quarantine, so the red keeps `tests` red. Open the row and fix the test,
     in the PR or first on `main`; the PR waits for it.
  4. No test failed (a download, install or runner error): rerun the failed jobs once, then stop and report it.
- **Never quarantined: the process-kill safety tests.** `test/systemd/survive-update.mjs` and the systemd tests it names
  (`test/systemd/README.md`) prove an agent and what it started stop whenever P9 goes down, except during an update. CI
  cannot run them; they run by hand before any change to the files the README lists merges. A red gets one rerun; red
  again, it is fixed on the spot, never quarantined or skipped.
- **Flake count.** Maintainers count, per week, the share of main push runs whose first attempt was red, and each
  test's `P9_FLAKE` and failed lines. A test with three `P9_FLAKE` lines in 7 days gets a row.
- **Main red.** Red on code the last merge changed: revert that merge first, then fix on a branch. Red on a Linux test
  the merge did not touch: quarantine it, as above. While main is red, the only merge is that revert, quarantine or
  fix; maintainers' merge tooling stops every other one.
- **Dependency bot PRs.** Patch and minor updates (not the agent engines, not Node) open in the bot's night window and
  merge themselves once `tests` and `review` are green. Majors, the agent engines and Node need a review like any PR.
  The details are `.github/renovate.json`.
- **Nightly.** Twice a day, at 04:00 and 15:00 US Central. A maintainers' timer dispatches it on time (the workflow has no
  `schedule`: GitHub's ran late and cut extra builds), and it can be run by hand from main. It cuts main's head only when that commit's Tests push run
  is green, main's last full Tests run is green, and it is ahead of the last published nightly. A full run is the scheduled one
  or one run by hand from main with evidence on and no files, bare or windows (both have the editor host); a red one pauses
  nightlies until a full run is green, so after a fix on main, run Tests by hand that way, then the nightly. Deploying stays by hand.
