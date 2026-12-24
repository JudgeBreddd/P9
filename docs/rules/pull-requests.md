# Tests and pull requests

How a change is tested, built into a PR and sent to review. Read before opening a PR; `AGENTS.md` sections 4 to 6 are the
short form, and section 7 there is what blocks a merge.

## Tests

- Write the test that fails for the row's reason first, then the fix, then watch it pass.
- Tests check that the app works, not that lines were removed. When a change alters behaviour, rewrite that
  behaviour's test and delete the old one.
- Run only the tests the change needs. Maintainers run tests only in their capped test environment, never directly
  on a workstation. Elsewhere, run a single test file through `node scripts/with-tmp.mjs node --test <file>`: the
  wrapper skips the first-run setup and walkthrough by default and gives the run a throwaway temp folder.

## Building a PR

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
- **Push early, as a draft** (when to mark it ready: [ci.md](ci.md)). Run `pnpm check:quick` before every push: CI's first job runs the same file (type check, licences,
  scan, convention tests), under two minutes, and a red there stops the run before the long test jobs start.
  Maintainers run `pnpm check:quick --no-tests` and the files `node test/shard.mjs quick` lists in their capped test
  environment.

## Before you send it to review

1. **Self-check.** Read your own diff and ask: how will this break, how will it annoy the person using it, and how
   can it be simpler? Fix what you find, rerun the tests, then send. Say in the send what the self-check changed.
2. **Three-foot rule.** Something broken you see near your work gets fixed, not left. Keep the scope tight otherwise.
3. **Fix it now.** Ask what is most likely wrong with your change and fix it in this PR. What truly cannot be fixed
   here gets its own row or issue, never a line in the PR or a commit message.
4. **Don't ship broken.** Never push for review or merge something you know is broken. If part of the change cannot
   be made to work, cut that part out of the PR.
5. **The PR body answers:** which existing path does almost this and why it is not used; what new kind of thing
   (a type, a flag, a mode, a stored record) it adds and why an existing one cannot carry it.

## Fixing what the review found

- Before fixing a blocker, write the test that fails for the reviewer's reason. A fix commit names its test, or
  carries a line `No test: <reason>`.
- Round 1 reviews the whole PR. Round 2 checks only the fix. After a round 2 that still blocks there is no round 3:
  cut, redesign or split, then start again at round 1.
