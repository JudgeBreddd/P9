# Contributing to P9

Thanks for wanting to help. P9 is my project, and I build it mostly on my own, so this page lays out what a pull
request needs and what happens after you open one.

## Before you start

- **Open an issue first,** or comment on one that already exists. Every PR names the issue it answers. Two lines is
  enough, and it lets me tell you early whether the change fits P9, before you spend an evening on it.
- **Fix one problem per PR.** Cleanups, refactors and a second fix go in their own PRs. Small PRs get reviewed
  fastest.
- **Search the open PRs.** If one already covers your issue, testing it and commenting with what you saw helps more
  than a second PR.

## Open the PR

1. Fork the repo and branch from `main`.
2. Tick **Allow edits by maintainers** when you open the PR. That lets me push a small fix to your branch myself
   instead of sending the PR back to you.
3. Fill in the form the PR opens with. It asks for four things:
   - **Row:** the issue number, like `#123`.
   - **The existing path:** the code in P9 that already does almost this, and why it falls short.
   - **New kind:** the new kind of thing your PR adds (a file format, a setting, a server route), or `none`.
   - **Tests:** the test you added under `test/`, or one line, `No test: <why>`.
4. If your change shows on screen, add a before and after screenshot to the description.

A check called **PR ready** reads your PR on every push. It posts one comment listing anything missing and turns
green once that list is empty. Besides the form, it looks for three things:

- a path from your own machine (your home folder, `~/...`) in the description
- an issue number, plan row or date in a code comment (git already keeps the history)
- a fixed size or colour in `apps/web/src/next/` (use the theme tokens, like `text-sm`)

## Review

Once **PR ready** is green, CI runs the tests and the PR gets one review.

- **Most contributors:** my tooling asks an AI reviewer to look at your PR, usually within 15 minutes. If it flags
  something, push a fix, or reply `No change: <why>` when you think the finding is wrong.
- **You have write access, or I've added you as a trusted reviewer:** you can run the review yourself with your own
  tool (Codex `/review`, Claude Code `/code-review` or similar) on the PR's latest commit, fix anything blocking, and
  post this as a comment:

  ```
  Review receipt: <the tool you used>
  Reviewed commit: <the latest commit's sha, 7 characters or more>
  Blocking (P0/P1): none
  ```

  Post a new receipt after a push that changes more than 30 lines of code or adds a code file. If no receipt shows
  up within a day, my tooling asks the AI reviewer instead.

You get one round of review. If something small still needs changing after it, I'll fix it myself and tell you what
I changed.

If the tests fail, the CI log on the PR says which one. Push a fix to the same branch. Stuck? Comment on the PR and
I'll help.

## Merge

You don't merge. Once the review passes and CI is green, I read the PR myself and squash-merge it, usually within a
few days. If you have write access or I've added you as a trusted reviewer, my tooling merges it for you, usually
within 15 minutes.

## What you can expect from me

- A reply on every PR within a week, even if it's only "thanks, I'll look this weekend".
- If I close your PR, I'll say why.

## Licence

By opening a pull request, you agree that I (Tyler Pfister) may use, change and relicense your contribution as part
of P9, under the terms in [LICENSE](LICENSE) or any later terms I choose.
