# P9 — Event Horizon

All of your favorite ways to work with agents, edit your code and run your system, in one clean package on your
own machine. It's a desktop chat app with the power of coding agents behind it. It has a VSCodium editor with your
extensions, and the agents keep working after you close the window.

![P9 in six frames: Chat focus, Dev focus with a file open, the Bento board, a sprint, Usage pace, and Chat on a phone](docs/brand/p9-tour.gif)

<sub>Recorded on fake data: P9's seeded demo store, with no real chats or accounts.</sub>

## What is P9

I built P9 because I was running Claude Code and Codex all day, across terminals, an editor, a chat window and my
phone, and none of them knew about the others. P9 puts all of that in one app with four focus modes:

- **Chat focus.** Claude, Codex and Antigravity chats, plus any service that speaks Claude's API (OpenRouter, Ollama)
  through a provider profile. Approvals show as buttons and Stop keeps the partial reply. Anything an agent makes
  (HTML, SVG, Mermaid, React, Markdown) opens as a live artifact beside the chat, and you can comment right on it.
- **Dev focus.** A VSCodium editor with Open VSX extensions, debugging and a terminal. Every save is checked against
  the file on disk, so neither you nor an agent can silently overwrite the other.
- **Bento.** A board of widgets you arrange: your scripts as buttons, your apps, to-dos, questions the agents are
  waiting on you for, and community widgets. You can also tell an agent what you want and it builds the board for you.
- **Your phone.** The same chats, terminals, Bento and Usage, over Tailscale, signed in with a passkey.

Under all of it is a small background service that runs as your user. It owns the chats and terminals, and the
window is only a view onto it. Close the window and the agents keep going. Agents even keep running while P9
updates itself.

If you've been bouncing between VS Code, a desktop chat app and three terminals, this is the one window.

## Quick start

Download the installer for your machine from the [latest release](https://github.com/JudgeBreddd/P9/releases/latest):

| Your machine | File |
|---|---|
| [Windows (x64)](https://github.com/JudgeBreddd/P9/releases/latest) | `p9-event-horizon-<version>-windows-x64.exe` |
| [Windows (Arm)](https://github.com/JudgeBreddd/P9/releases/latest) | `p9-event-horizon-<version>-windows-arm64.exe` |
| [Linux](https://github.com/JudgeBreddd/P9/releases/latest) | `p9-event-horizon-<version>-linux-x86_64.AppImage` |

1. **Windows:** run the `.exe`. It isn't signed yet, so SmartScreen will say "Windows protected your PC". Click
   **More info**, then **Run anyway**. No admin rights needed.
   **Linux:** `chmod +x` the AppImage and run it. A stock Ubuntu runs it with no extra packages.
2. The setup wizard signs you in to Claude and/or Codex in your browser. Both CLIs ship with P9.
3. You land in Chat focus. Start a chat.

Want to check the download first? Every release has a `SHA256SUMS-*` file for each download ([how to check it](docs/guide.md#check-the-download)).
Prefer building from source, or running a headless server? See [Install](docs/guide.md#install).
Something off? Run [`p9 doctor`](docs/guide.md#p9-doctor).

## Why P9

**Your agents don't stop when the window does.** The background service is a systemd user service on Linux and a
Scheduled Task on Windows. It owns every chat and tmux terminal, so closing P9, sleeping the laptop or updating P9
doesn't kill a long run.

**One agent can run a whole team.** Delegate lets an agent start nested workers on any provider and model you've set
up in P9, so you can spread a big job across your plans or have a different model review the code. Each worker
gets its own git worktree, reports back with its commit and check results, and a reviewer passes it or sends it back.
Chats can also message each other to settle a conflict, get a second opinion or ask for help when they're stuck, but
only chats you've marked **Open to questions**.

**Usage you can pace against.** The Usage page shows every plan's 5-hour and weekly limits, with a pace marker that
says whether you're burning faster than the window resets. Agents can read the same numbers (`plan_usage`), so you can
tell one to pace a big, long-running job to your limits.

**Move your work, not just your chat.** Remote Connect reaches another Linux machine over ssh and installs P9 there
by itself on the first connect. **Send to remote** then moves a chat to that machine between turns, and
**Send files to remote** copies its project folder over, asking before it replaces anything. You keep working right
where you were, on the other box.

**Messages on a schedule.** Send a prompt once at a set time, or every N minutes. Schedules live in the background
service, so they survive restarts, and an agent can schedule its own follow-ups.

**Agents ask without stopping.** An agent can put a question in your Asks inbox and keep working. You answer from the
chat, the Asks list, a Bento widget or your phone.

**When something breaks, `p9 doctor` tells you why.** It works even when P9's service won't start. It prints one ✓
or ✗ line per check with the fix for each ✗, offers to make the fixes it can (restart, repair, roll back to the last
version that started), and can file an issue with the report attached.

## Is it for you?

**It fits if** you use more than one agent (Claude Code, Codex, Antigravity) most of the day, you want long runs to
survive a closed window, and you'd like your agents, chats, editor, scripts and phone all in one place.

**Skip it if** you want a hosted or team tool (P9 is one person, one machine), you need your agents sandboxed (they
run as you; see below), or you need a signed, audited installer.

**You need:** Windows (per-user install), macOS 13.5 or later (Apple chip or Intel), or Linux with a graphical session
and systemd user services, plus a Claude, Codex or Antigravity account, or an API key for a provider
profile. The phone needs Tailscale on both devices. Remote Connect needs a second Linux machine you can reach with ssh.

**What it costs:** P9 is free ([PolyForm Shield](LICENSE)). You pay for your own agent plans.

## Safety at a glance

I put a lot of work into making P9 safe to leave running. Here's exactly what it does and doesn't protect.

| | How it works |
|---|---|
| **What agents can do** | Agents run as your user, the same as in a terminal. P9 is not a sandbox. Each chat's mode decides what an agent may do without asking, and every permission request shows as buttons. |
| **Locking them down** | **Agent lock** stops agents from editing files or running anything that needs permission. **File protection** (on by default) keeps the editor and P9's file tools away from secrets, `.env`, `_private` and `.git`. The background service enforces both, so one setting covers the desktop and every phone. |
| **Your files** | Every save carries a hash of the text it started from. If the file changed on disk, P9 refuses the save and keeps your text as a recovery draft. |
| **What leaves your machine** | Your chats go to the provider you picked, under that provider's own login. P9 doesn't store provider logins. P9 itself checks GitHub Releases for updates, reads the community widget list from GitHub when you open it, and files a feedback issue only when you press send. The usage ping is on once P9 has shown it to you (untick it, or set `DO_NOT_TRACK=1`, to turn it off), and it sends three things: a random install ID, the version and the OS. |
| **Your phone** | Tailscale only, never the open internet. A phone joins after you approve a 6-digit code on the computer or on a phone already signed in, then signs in with a passkey. Sessions slide for 12 hours, with a 7-day maximum. Revoke any device in Settings > Remote Connect > Devices. |
| **Keys** | Each provider profile's key goes only to its own chats. P9's feedback token is removed from the environment agents see. |
| **Artifacts and widgets** | They run in a sealed frame with no network access. |
| **The installer** | Unsigned for now. Every release has a `SHA256SUMS-*` file to check against. |

The full threat model, and what I haven't covered, is in [SECURITY.md](SECURITY.md).

## Learn more

- [User guide](docs/guide.md): every feature, focus by focus
- [Install](docs/guide.md#install): Windows, AppImage, from source, headless server, requirements
- [Phone](docs/guide.md#phone): pairing over Tailscale
- [Update, roll back, uninstall](docs/guide.md#update-roll-back-uninstall), and [where P9 keeps things](docs/guide.md#where-p9-keeps-things)
- [UPGRADE.md](UPGRADE.md): moving from an older version
- [CONTRIBUTING.md](CONTRIBUTING.md): building, testing and sending a pull request
- [SECURITY.md](SECURITY.md): the threat model and how to report a problem

## Status and known gaps

**Version 0.1.9, beta.** It's for testers, so expect rough edges, and file what you hit. `p9 doctor` can attach its
report for you. Once work on the next version starts, its pre-releases come out as nightlies: turn on the
**Nightly builds** switch in Settings to get them.

**Tested on real machines, every day:**
- My laptop runs Arch-based CachyOS, my desktop runs Windows 11, and my server runs Ubuntu Server as the remote. The
  laptop and the desktop both connect to the server, update it, and send chats and files to it every day.
- I send a chat to the server, close the laptop, and pick it up from my phone.
- Windows on Arm runs on my wife's laptop. A fresh install works under a second Linux account, and another tester
  runs P9 on Windows, Arch and a Proxmox server.

**Tested automatically:** on every ready pull request, the test suite runs real background services, Electron windows
and tmux in throwaway homes on GitHub's Ubuntu runners, and the Windows-only tests run on GitHub's Windows runners
(x64 and arm64). On each release, the Windows installers are installed, updated, restarted and uninstalled on those
runners, and the AppImage is built and checked on Ubuntu.

**Known gaps:**
- The installers aren't signed. Check the checksum instead.
- If the background service crashes or restarts, the turn in progress is cut off. Reopen the chat to resume. An
  update is the exception: agents keep running through it.
- Recovery drafts have no screen yet.
- After Stop, Take back, or a refusal that comes after the send was taken, attach your files again. On the phone,
  Take back with a lost reply can lose the text.
- Push notifications and voice aren't built yet.
- The Mac app is new. It has no paid Apple signature, so you approve it once in System Settings
  ([how](docs/guide.md#mac)), and a sleeping Mac stops its agents until it wakes.

## Licenses

P9 is source-available under the [PolyForm Shield License 1.0.0](LICENSE). You can use it, change it and share it,
but not to sell or offer a product that competes with it. Every pinned third-party dependency and its licence is
listed in [LICENSES.md](LICENSES.md). Dev focus is built on [VSCodium](https://github.com/VSCodium/vscodium) (MIT).
