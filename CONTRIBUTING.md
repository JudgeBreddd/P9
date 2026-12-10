# Contributing

Changes come in as pull requests to `main`. The owner's review tooling merges them; you do not need it, or any
setup on your side. This page is everything a pull request needs to get there.

## 1. Fill in the pull request form

A new pull request opens with a form (`.github/pull_request_template.md`). Each line in it is checked:

- **Row:** the GitHub issue the PR answers (`#123`), or the plan row the owner gave you (`O123`). No issue yet? Open
  one first.
- **The existing path:** which code already does almost this, and why it is not enough.
- **New kind:** the new kind of thing the PR adds (a file format, a setting, a server route), or "none".
- **A test** under `test/`, or one line `No test: <why>`.
- **Weakest part:** what is most likely wrong, and what you did not check.
- No paths from your machine (your home folder, `~/...`) in the description.
- In the code: no plan row, issue number or date in a code comment (git keeps the history), and in `apps/web/src/next/`
  theme tokens instead of fixed sizes and colours.

## 2. Read the "PR ready" comment

The **PR ready** check runs on every push and every edit of the description. It posts one comment, kept up to date,
listing anything missing, and turns green once the list is empty. The rules it uses are in `.github/pr-rules.sh`.

## 3. Review

Once **PR ready** is green, the PR needs one review:

- **You have write access, or the owner has added you as a trusted reviewer:** run a review on your own plan (Codex
  `/review`, Claude Code `/code-review`, or a similar tool) against the PR's head commit, fix what blocks, then post
  this as a comment on the PR or at the end of its description:

  ```
  Review receipt: <the tool you used>
  Reviewed commit: <the head commit's sha, 7 characters or more>
  Blocking (P0/P1): none
  ```

  Post a new receipt after a push that changes more than 30 lines of code or adds a code file. No receipt within a
  day of the check going green, and the owner's tooling asks a bot reviewer instead.
- **Anyone else:** the owner's tooling asks a bot reviewer for you (a receipt from you is welcome but does not replace
  that review). Answer its findings with a fix, or with a reply starting `No change: <why>` on a finding you think
  is wrong.

## 4. Merge

You do not merge. Once review passes and CI is green, the owner's tooling squash-merges the PR, usually within the
next quarter of an hour.

## Licence

By submitting a pull request, you agree that Tyler Pfister may use, change and relicense your contribution as part of
P9, under the terms in [LICENSE](LICENSE) or any later terms he chooses.
