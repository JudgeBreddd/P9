# CI, flakes and merging

The one place for these rules. Workflow and script comments say only what their own step does.

- **What runs when.** Pushes to `main` run Tests; a push to any other branch runs nothing by itself, its PR does. A
  draft PR runs only `quick`. Marking it ready runs the full jobs: `quick` decides whether the change needs the Linux
  shards and the Windows jobs (`heavy`), and a job it skips counts as passed. On a push to `main` the Linux shards start
  at once, beside `quick` (`linux_main`); a red `quick` still makes the run red. The `tests` job sums it all up.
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
  A file whose process ended with code 0 but without its summary (`P9_NO_SUMMARY`: it may have stopped in the middle of
  its tests) runs once more too: red if it ends that way again, green and named in the job summary if it finishes.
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
  (`test/systemd/README.md`) prove an agent and what it started stop whenever P9 goes down, except during an update. CI's
  Linux job runs the 5 `chat.test.mjs` tests; `survive-update.mjs` runs by hand. Run both before any change to the files
  the README lists merges. A red gets one rerun; red again, it is fixed on the spot, never quarantined or skipped.
- **Flake count.** Maintainers count, per week, the share of main push runs whose first attempt was red, and each
  test's `P9_FLAKE` and failed lines. A test with three `P9_FLAKE` lines in 7 days gets a row.
- **Main red.** Red on code the last merge changed: revert that merge first, then fix on a branch. Red on a Linux test
  the merge did not touch: quarantine it, as above. While main is red, the only merge is that revert, quarantine or
  fix; maintainers' merge tooling stops every other one.
- **Dependency bot PRs.** Patch and minor npm updates (not the agent engines, not Node) open in the bot's night window and
  merge themselves once `tests` and `review` are green. Majors, GitHub Actions, the agent engines and Node need a review like any PR.
  The details are `.github/renovate.json`.
- **The weekly lockfile PR.** The packages below the direct ones, and `cmdk`, the only direct one with a version range, come as
  one PR early on Monday, with nothing in it under 3 days old. It needs a review like any PR: look at the packages that are new
  and the ones that jump a major version; pnpm checks the age, and an install fails on a new install script. If it conflicts
  with main, tick the rebase box in it. No PR on a Monday: a direct package was under 3 days old, or the bot did not run in
  time. Tick its box on the Dependency Dashboard once the version is old enough.
- **An urgent fix that is too young.** pnpm refuses to install a lockfile that holds a version under 1 day old, in CI and on a
  user's machine. Renovate's npm PRs, except security fixes, fail while it holds one under 3 days old, and stay red until you
  tick their rebase box. To let one version through, name it in `pnpm-workspace.yaml` in the same PR, and take the line out once
  the version is 3 days old: `minimumReleaseAgeExclude: ['name@1.2.3']`. Never set `minimumReleaseAge` there: pnpm checks the
  whole lockfile against it on every install, so an update on a user's machine would fail while it holds a younger version.
- **Nightly.** Twice a day, at 04:00 and 15:00 US Central. A maintainers' timer dispatches it on time (the workflow has no
  `schedule`: GitHub's ran late and cut extra builds), and it can be run by hand from main. It builds one commit: main's newest whose Tests push run
  is green (a Markdown-only merge gets no run; the code under it answers for it), after waiting up to an hour for newer ones. When
  main's head is red or not finished by then, that is an older commit, and the run and the release notes name what was left out.
  It cuts nothing when no green commit is ahead of the last published nightly, when main's last full Tests run is red, when the last full
  run on that commit or under it is red, or when the nightly's own workflow files changed after that commit. A full run is the scheduled one
  or one run by hand from main with evidence on and no files, bare or windows (both have the editor host); a red one pauses
  nightlies until a full run is green, so after a fix on main, run Tests by hand that way, then the nightly. Deploying stays by hand.
- **A nightly's tag comes last.** GitHub's releases feed lists a tag that has no published release, and an installed nightly
  then asks it for an update file that is not there. The publish step pushes the tag right before the release goes public; a
  failed nightly leaves only its draft, which holds its number.
- **A stable release's tag comes last too.** Make a draft release with a full commit as its target and no tag, run Installers by
  hand with the tag's name from a branch whose newest commit is that one, and publish the draft when that run is green: GitHub makes the tag then, and no build starts. Never
  push a `v*` tag yourself on main's code.
- **`release/0.1` keeps the older order.** It was cut before this change, and its own workflow builds from the tag, so the order
  above does not work there. Make the draft release, push its `v*` tag on the branch's newest commit (that starts Installers),
  and publish the draft only when that run is green. Until then the tag is listed without files, so push it when you can stay to publish.
