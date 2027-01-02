# Using P9

What each part of P9 does, for you and for the agent helping you set it up. Installing, updating and removing P9 come first; the rest goes part by part. What P9 protects, and what it does not, is in [SECURITY.md](../SECURITY.md).

## Install

The repository is public, so downloading and updating need no GitHub account. Every installer is on the [latest release](https://github.com/JudgeBreddd/P9/releases/latest).

### Requirements

- **Linux** with a graphical session, systemd user services and Chromium sandbox support (user namespaces). P9 is built and tested daily on Arch-based CachyOS, and runs headless on Ubuntu Server. `tmux` and util-linux `flock` are needed; without a system `tmux`, P9 uses a pinned copy of its own (no admin password).
- **Windows 11**, x64 or Arm. A per-user install, no admin rights.
- **macOS 13.5 or later**, Apple chip or Intel: see [Mac](#mac). P9 runs agents, terminals and Dev Focus on the Mac itself, or works on another machine's P9.
- **For chat:** a Claude and/or Codex account. P9 ships both CLIs and puts a launcher for each in its own `bin` folder. The setup wizard's *Claude, Codex or both?* step installs the ones you pick, and its next step signs you in. P9 never stores your provider login.
- **For Remote Connect, Send to remote and Send files:** an `ssh` client here, and a Linux machine there that takes your key or your password. P9 need not be on the remote; the first connect installs it.
- **Optional:** `konsole` for buttons marked `"terminal": true`, `xdg-open` for apps and pages that open a link, and VS Code at `/usr/bin/code` for **Open in VS Code**. Everything else works without them.

### Windows

1. Download `p9-event-horizon-<version>-windows-x64.exe`, or `...-windows-arm64.exe` on an Arm laptop (Settings > System > About says "ARM-based processor"). [Check the download](#check-the-download) first if you like.
2. Run it. The installer isn't signed yet, so SmartScreen says "Windows protected your PC": click **More info**, then **Run anyway**.
3. Open P9 from the Start menu. From then on it [updates itself](#update-roll-back-uninstall).

The first start puts the [Dev Focus editor server](#the-editor-server-by-hand) the installer carries in `%LOCALAPPDATA%\P9\codium-server`, checked against a pinned SHA-256, with no download. An older install gets it at its first start after an update. VSCodium has no server for Windows on Arm, so the Arm installer carries the x64 one, which Windows 11 runs under its own emulation.

It installs for your user only and registers a per-user Scheduled Task, `P9 Foundation`, for the daemon; it runs on battery too. On the first install the workspace is a new, empty `%USERPROFILE%\P9`; an update keeps the folder the task already has. To use another folder, run `resources\daemon\scripts\install-windows.ps1 -Workspace <folder>` from the install folder in PowerShell (it replaces the task). The task runs a small launcher from `%LOCALAPPDATA%\P9\launcher`, which starts the daemon copy in `%LOCALAPPDATA%\P9\daemon\<version>` (the newest two are kept). The installer also puts `p9` on your PATH, for [`p9 doctor`](#p9-doctor).

A terminal window that flashes up and takes the focus now and then, with Antigravity signed in, is agy's own background updater. Set the user environment variable `AGY_CLI_DISABLE_AUTO_UPDATE` to `true` (Settings > System > About > Advanced system settings > Environment Variables) and restart P9: agy then stops updating itself, so run `agy update` now and then instead.

### Linux AppImage

1. Download `p9-event-horizon-<version>-linux-x86_64.AppImage` (x64 only).
2. `chmod +x` it and run it. A stock Ubuntu Desktop opens it with no extra packages and no admin password.

On its first start it copies its daemon to `~/.local/share/p9/daemon`, installs the Dev Focus editor server it carries into `~/.local/share/p9/codium-server` (checked against a pinned SHA-256), puts `p9` in `~/.local/bin`, and installs the `p9-foundation` user service with `~/P9` as the workspace. If it finds a `p9-foundation` service from a source install, it leaves that alone. On Ubuntu 23.10 and newer, AppArmor can stop an AppImage's sandbox from starting: allow it with an AppArmor profile for the file, never with `--no-sandbox`. Like the Windows app, it updates itself.

### Mac

P9 on a Mac runs agents, terminals and the Dev Focus editor on the Mac itself, and can work on the P9 on another machine you reach with ssh. The `.zip` files on the release page are for P9's own updates; you want a `.dmg`. If the latest release has none for your Mac's chip (step 1), take the newest nightly that has one from [all releases](https://github.com/JudgeBreddd/P9/releases).

1. Pick the file for your Mac. Apple menu > **About This Mac**: if it says **Chip** (M1, M2 and so on), take the `.dmg` that ends in `mac-apple-chip`; if it says **Processor** (Intel), take the one that ends in `mac-intel`.
2. Open the `.dmg` and drag P9 to **Applications**. Updates only work from there.
3. Open P9. P9 has no paid Apple signature, so macOS stops it the first time: click **Done**, not Move to Trash.
4. Open **System Settings > Privacy & Security**, scroll down to the line about P9, click **Open Anyway** and give your password. You do this once.
5. The setup wizard opens. To work on another machine instead, choose **Connect to a remote** there, or later in Settings → Remote Connect.

P9 keeps a small background service running, so chats, terminals and schedules go on with the window closed; macOS says so once, and lists it under **System Settings > General > Login Items & Extensions**. It starts when you log in. Your projects go in a new `P9` folder in your home folder until you pick another in Settings. macOS asks before P9 or an agent reads Desktop, Documents or Downloads. A sleeping Mac stops its agents until it wakes: run long work on a machine that stays on.

Closing the window leaves P9 running in the Dock, still connected; Command Q quits the window, not the background service. Updates arrive inside P9, are checked against the published checksum, and keep the version before. macOS may ask again about your folders after an update.

### Linux from source

Install the GitHub CLI (`gh`), for example `sudo apt install gh`, `sudo dnf install gh` or `sudo pacman -S github-cli`. Then paste:

```sh
gh auth status >/dev/null 2>&1 || gh auth login -h github.com -p https --web && gh auth setup-git && gh repo clone JudgeBreddd/p9 ~/p9 && bash ~/p9/scripts/install.sh
```

It signs you in to GitHub if needed, clones P9 to `~/p9`, checks the other tools, builds, installs the Dev Focus editor server, starts the daemon and ends with `Open P9:` and the command that opens it. The workspace is `~/work`; for another folder, run `bash ~/p9/scripts/install.sh <folder>` instead of the last part.

- **Node.** Without Node 26.15.1, the script downloads P9's own copy from nodejs.org into `~/.local/share/p9` (checked against a pinned SHA-256; your system Node is left alone) and prints the PATH line to add to `~/.bashrc`.
- **tmux.** Without it, the script downloads P9's pinned static tmux into P9's own folder (SHA-256 checked, no admin password), and asks your package manager only if that fails.
- **Admin steps.** For what only your package manager can supply (`curl`, `libatomic1`, the AppArmor rule for P9's window), it shows the reason, then the command, then asks y/N. It never runs `sudo` unasked.
- **If a step failed** after the clone worked, fix what it printed and run `bash ~/p9/scripts/install.sh` again.

By hand, the same steps are:

```sh
node --version   # must print v26.15.1
git clone https://github.com/JudgeBreddd/p9.git ~/p9 && cd ~/p9
command -v pnpm || npm install -g pnpm@12.27.0
pnpm install --frozen-lockfile
pnpm build
mkdir -p ~/work
node scripts/install-service.mjs "$HOME/work"
pnpm desktop --state "$XDG_RUNTIME_DIR/p9-foundation"
```

If `npm install -g` fails with `EACCES` (a system Node installs to `/usr`), add `--prefix ~/.local` and make sure `~/.local/bin` is on your `PATH`. The service step writes `~/.config/systemd/user/p9-foundation.service`, starts it now and at every login, and prints `P9_SERVICE_INSTALLED` only once the daemon answers. It refuses to overwrite a unit that already exists, and removes the unit again if the daemon fails to start, so you can fix the cause and rerun it. The unit records the path of the Node that ran it: after changing or removing that Node, uninstall and install again.

**The clone is the installed app.** The service runs the daemon straight from it, so keep it where it is. To move it: uninstall, move, install again.

**The workspace is not a sandbox.** It bounds P9's own file routes (open, save, the Bento folders). Terminals, agents, editor extensions and buttons run as you and can reach anything your account can.

### Headless server

On a server with no screen, `bash ~/p9/scripts/install.sh --headless` installs the daemon only, with no Electron download. Your desktops and phones connect to it. Where an admin step is needed (keeping the service running after you log out), it stops and prints the exact command. You can also skip this: [Remote Connect](#remote-connect-send-to-remote-and-send-files) installs P9 on a remote by itself on the first connect.

### The editor server by hand

Dev Focus needs VSCodium's server, release 1.121.03429 exactly; P9 refuses any other build. The install script, the AppImage, the Mac app and the Windows installer carry it, and when it is missing Dev offers an **Install the editor server** button. Without it the other focus modes still work. To install it by hand on Linux x64:

```sh
curl -fLO https://github.com/VSCodium/vscodium/releases/download/1.121.03429/vscodium-reh-linux-x64-1.121.03429.tar.gz
echo "9b27e6957f7cca9b52686eb9866db131e75d37d180ea5ba0f6cdf44b799f75d9  vscodium-reh-linux-x64-1.121.03429.tar.gz" | sha256sum -c
mkdir -p ~/.local/share/p9/codium-server
tar -xzf vscodium-reh-linux-x64-1.121.03429.tar.gz -C ~/.local/share/p9/codium-server
```

`~/.local/share/p9/codium-server/bin/codium-server` must exist afterwards. `P9_EDITOR_HOST` points P9 at a different folder. The server starts with VSCodium's server licence accepted for you (`--accept-server-license-terms`); the licence is in the download's `LICENSE.txt`.

## Check the download

The installers are not code-signed yet. Every release lists checksum files beside them: `SHA256SUMS-x64` and `SHA256SUMS-arm64` for Windows, `SHA256SUMS-linux-x64` for the AppImage, `SHA256SUMS-mac-x64` (Intel) and `SHA256SUMS-mac-arm64` (Apple chip) for the Mac. Check before you run anything:

```sh
sha256sum -c SHA256SUMS-x64 --ignore-missing      # Linux or Git Bash; use the file for your download
shasum -a 256 -c SHA256SUMS-mac-arm64 --ignore-missing      # a Mac
```

```powershell
(Get-FileHash .\p9-event-horizon-<version>-windows-x64.exe -Algorithm SHA256).Hash   # compare with SHA256SUMS-x64
```

A mismatch means don't run it.

What this proves: the file you have is the file that was uploaded, not damaged or swapped in transit. What it does not prove: who built it. The checksum comes from the same place as the installer, so anyone able to replace one could replace both. If that matters to you, [build from source](#linux-from-source) at a commit you have read (`git checkout <commit>`).

## p9 doctor

```sh
p9 doctor
```

It says what is wrong with P9 on this computer, one line per check in plain words, with the fix for each ✗. It reads the service (the systemd unit, the Scheduled Task or the Mac's LaunchAgent), the logs and the update record directly, so it works even when P9 won't start. The fixes it can make itself (restart, repair, go back to the last version that started) it asks about one by one; `p9 doctor --yes` makes them without asking. For the rest it names the log to read and the issue to file. The app's bug reports carry the same text.

It needs only Node, no window. The installers and `install.sh` put `p9` on your PATH (`~/.local/bin/p9` on Linux, P9's `bin\p9.cmd` on Windows). If `p9` isn't found, `install.sh` printed the PATH line to add, or run `node scripts/p9.mjs doctor` in the clone.

## First start

The first time P9 opens, a setup wizard walks through what it needs. With nothing missing, it shows only the folder P9 uses, with *Change the folder* and *Start*. A **Set up** card waits in the Notification Center until every check passes, and Settings → Setup opens the wizard again. Skip it any time; the x on the card skips the card for good. Up to seven steps:

1. **Welcome.** Offers *Connect to a remote* if you want this window to work on a P9 on another machine (see [Remote Connect](#remote-connect-send-to-remote-and-send-files)).
2. **Your workspace.** The folder P9 can write to. *Change the folder* restarts P9's background service, so running chats, scripts and terminals stop.
3. **Claude, Codex or both?** Pick the agents you have an account with. *Install* sets up the copies that come with P9: nothing is downloaded and no admin password is needed.
4. **Sign in to an agent.** *Sign in* opens your browser at the agent's sign-in page (Claude then shows a code to paste into the wizard). *Sign in in a terminal* types the agent's own sign-in command into a P9 terminal and waits for your Enter. P9 never stores your provider login.
5. **Terminal.** P9's terminals run in tmux. If tmux is missing, this step says why it is needed and shows the command. Anything else that only an admin password can install gets the same treatment: the reason first, then the command, and P9 types it into a P9 terminal for you to read and run.
6. **You.** Your name, and a pointer to pets.
7. **Done.** What is set up and what is not yet, and *Take the tour* (the walkthrough, about two minutes).

Bento's files are not part of the wizard: set them under Settings → Bento (see [Bento files](#bento-files)).

## Focus modes

One window, three modes. Switch with the buttons at the top of the window, or Ctrl 1, Ctrl 2 and Ctrl 3.

- **Chat**: agent chats.
- **Dev**: a code editor on your workspace.
- **Bento**: a board of widgets: your scripts as buttons, your apps and pages, what is waiting on you, and widgets you add.

You can turn off modes you don't use: each mode's page in Settings has its own on/off row. At least one stays on. The look you pick applies to every focus mode, Dev Focus included.

## Chat

- **New chat**: pick Claude or Codex. Each chat is its own agent session, run by the P9 daemon, so closing the window doesn't stop it.
- **The panel** on the left lists every chat you have sent a message in or still have open, in the order below (**Order**): a project's chats under the project, the rest under **Chats**. A chat belongs to a project because you put it there, never because of its folder. A row's mark takes the place of its time: a green ring while it runs (it pulses while the agent works), a hand when it needs you, a filled dot when it finished and you have not read it, a red cross when it failed; hover or focus the row for its time. A running chat has **Stop** on its row. The **...** on a row, or a right-click, has Stop, **Move to project** and **Remove from project**, each with **Undo** for six seconds; you can also drag a chat onto a project. A project shows its first five chats (**Show more** for the rest), and the **+** on it starts a chat in it. **Search** finds a chat by its title or its project, closed projects included, and the command menu (**Ctrl K**) finds chats and projects as well as commands. **Ctrl Tab** goes back to the chat you had before.
- **The strip.** **Ctrl B** (or the panel button at the bottom) collapses the panel to a strip, and it stays that way after a restart. Dev Focus and Bento show the strip too, and so does a window under 1000 px wide, where the panel button opens the full panel over the chat. The strip has a robot head for each chat that is running or needs you, then each one whose result you have not seen yet; a hand or a cross on a head says it needs you or failed. Hover or focus a head for its title, agent and project; click it to open the chat, which takes a finished one off the strip.
- **Above each chat**: its project and title (the project's name opens it), then the files, file search, split and terminal buttons.
- **Mode**, **Model** and **Effort** are the three pills under the message box, beside the paperclip and the send arrow. Each opens a menu with the current choice ticked (arrow keys move, Enter picks, Escape closes).
- **Mode** sets how much the agent may do without asking. Claude: Manual (asks every time), Auto, Accept edits, Plan (read and plan only), Bypass permissions (never asks). Codex: Read-only, Workspace access (asks before anything outside the chat folder), Auto review (Codex decides what is risky), Full access (anything on the computer, never asks), Plan (Codex's plan collaboration mode: it plans before it changes anything, with the sandbox of the mode you picked before; any other mode turns it off). A new chat starts in the mode you set under Settings → New chats start in, or in the last mode you picked for that agent. A loosened mode (Bypass permissions, Full access) does not carry into a new chat on its own: it shows its warning again unless you ticked "Don't show again" for it. The agent lock in Settings overrides every mode.
- **Model** lists the agent's own models under its name, with the one in use ticked, all in one list (a group the agent sends, such as Claude's "More", is listed with the rest); Fast mode, where the agent offers it, follows under its own heading. **Effort** sets how hard the agent thinks, where the agent supports it. A pick changes that chat only; Settings → New chats start in sets the model and effort new chats begin with.
- **Switch a chat's agent.** A chat with messages in it can go on with another agent and keep its conversation. Open **Model**, pick another agent or provider profile from the menu's list of agents, then one of its models; P9 asks first ("Switch this chat to Codex?"), then switches at once. A line in the chat that starts "Handover:" marks it, with both agents' names, and the pills become the new agent's. Nothing is sent until your next message: "Handover to Codex when you send" shows above the box, and until you send a message its **x** takes the switch back and leaves nothing of it. Your next message carries a handover. The agent the chat left is asked once to write one, in a no-write session, where it can change nothing and every permission is refused (the line reads "Claude is writing the handover for Codex", for up to 2 minutes; **Skip** sends your message at once), and P9's own record of the chat always goes with it. A message you send meanwhile waits for the turn's end, and Stop puts your message back in the box. When the old agent cannot be asked (it is signed out, has none of its plan left, or the agent lock is on) or does not answer, P9's record goes alone. Open **Handover** under the switch's line to read the handover the new agent was given and who wrote it. Pictures and the old agent's reasoning are not copied. Of what its tools printed, only the end of the latest command's output and of the latest file change's goes (up to 2,000 characters each); every other tool call goes as one line. The new agent never gets a wider mode than the one **Mode** shows when you switch, a mode you picked and have not sent yet included, and the line says when the mode had to change. A switch straight back with nothing sent gives the chat the mode it had before, or a narrower one you picked in between. A Codex chat with Plan on counts as planning only, so the agent it goes to plans too. An agent's rows are grey, with the reason, while the chat's turn runs or it has background tasks, and when that agent is signed out or has none of its plan left. The old agent keeps its session, so a switch back picks it up again with only what happened since. Writing a handover uses a little of the old agent's plan. A goal goes to the new agent as text in the handover. Back on the agent that held it, the goal line still shows it: press **Set again** once to make it that agent's goal again. P9 never switches a chat by itself.
- **Approvals.** When the agent asks for permission, its own options show as buttons in the chat.
- **Stop** ends the turn in progress. What the agent wrote so far stays in the chat.
- **Quick note**, off until you tick it: right-click the Workspace card (or its sliders button, the way on a phone) and tick **Quick note** for a box in the card that holds one note per chat, up to 20,000 characters. It saves as you type, on the computer the chat runs on, and reads the same on every device that opens the chat. A dot on the menu row says this chat has a note. The agent never sees it unless you press **Add to chat**, which puts it in the message box as `quick-note.md` to send or remove. If another device changed the note while you had unsaved text, you pick yours, theirs or both.
- **Meters** above the message box show context used and your 5-hour and weekly limits, where the provider reports them.
- **Attach** (the paperclip; **+** on the phone) sends any file with your message. A PNG, JPEG, GIF or WebP goes as a photo; any other file is saved in that chat's own folder on your computer, and the agent gets its path there, so it can open, edit and save it. At most four photos and four files a message. A file can be up to 512 MiB from the desktop app (one over 6 MiB goes to the computer the chat runs on before the message, so a remote chat gets it too) and up to 6 MiB from the phone page; photos and small files together up to 12 MiB; one that does not fit is not attached, and the line under the box (a notice on the desktop) says why.
- **Images from the agent** show in the chat when the agent sends the picture itself, such as one Codex generates or one a tool opened. P9 never downloads an image from a web address; a Markdown image in a reply shows as its description.
- **Links in replies.** Rest the mouse on a link to preview the page title and site. Hovering sends a GET from the daemon before you open the link. A link to an `http` or `https` address opens in your browser, never in P9's window, and the real host shows after the link text when the text is not the address itself. Clicking one first shows the full address and asks: **Cancel**, **Open**, or **Open, don't ask again** (remembered in this window's profile). Any other kind of link (`javascript:`, `file:`, a relative path) shows as text. Ctrl+click in a terminal and Mission tiles open without this question, as before.
- **Send to remote** and **Send files to remote** (beside Hand off and in the files panel) move work to a remote's P9: see [Remote Connect](#remote-connect-send-to-remote-and-send-files).
- **Hand off** (Claude chats) stops the chat and types `claude --resume <session> --remote-control` into a terminal. Nothing runs until you press Enter.
- **Order.** On the desktop, the sidebar lists chats with the one you wrote in last first (a chat you have not written in counts from when it was made). A message you send while the agent works counts from when you sent it, not from when the agent took it. The agent's work, a worker's notice, a note from the Sprint View, the goal line's buttons, a stop or a reopen does not move a chat: the icon on its row shows those. The time on a row is still when the chat was last used, so the times do not always run in order. In a project, a chat that waits on you shows even when it is past the first five (a worker under such a chat does not lift it). On the desktop or a signed-in phone, choose **Pin** in a chat's row menu (the three dots) to keep that chat above the others in its project (or in Chats) until you choose **Unpin**. The pin appears on every device connected to that P9 server. Pinned chats keep their order among themselves, and projects keep their order. A chat sent to a remote arrives there unpinned.

### Artifacts

When an agent makes something to look at, such as a page, a diagram or a plan, it can mark it as an artifact: a fenced block whose first line reads `<type> artifact [mode] [title]`. `type` is one of `markdown`, `html`, `svg`, `mermaid`, `code` or `react`. `mode` is `panel` (the default), `pinned` or `full`.

- The chat shows a chip where the block was. On the desktop the newest artifact of a finished turn opens beside the chat by itself; click a chip to open any other. On the phone, tap the chip: it opens full screen.
- It runs in a sealed frame with no network, no access to your files and none to P9 itself. Its text is shown as text where it is not code.
- **Pin** keeps it open beside the chat; **Full screen** fills the stage above the message box, which stays usable (in Chat Focus and in Dev Focus, over the side chat).
- **Artifacts and Changes.** The panel beside the chat has two tabs. Artifacts lists what the agent made to look at; Changes lists the files the chat edited or created, and clicking one shows a read-only diff taken from the agent's own edits (removed lines red, added green). Nothing there edits the file. Each chat keeps its newest 30 artifacts in this window, so they stay listed after the chat compacts or the window reloads.
- **Comments.** Select text in the artifact and press *Add comment*. Collect as many as you like, then *Send N comments* sends one message that quotes each. *Cancel* clears them. Nothing is sent until you press Send.
- The pinned **Plan** card, and the plan Claude shows when it asks to leave plan mode, have an **Open** button that opens the plan the same way, with the same comments.

### When a chat hits a usage limit

When your Claude, Codex or Antigravity plan runs out in the middle of a chat, the chat stops and a row under the error says when that limit resets. P9 can then go on by itself: the same chat, on the same provider, once the plan has room again. It never switches a chat to another provider.

This is off by default. Turn it on in **Settings → Chat Focus → Resume chats when usage resets**.

- **On**, a stopped chat shows "Resumes at" and the time, with **Resume now** and **Don't resume**, and a clock on its row in the sidebar. It resumes about two minutes after the reset, with a short message from P9: go on, or the message that got no answer once more. Chats on one plan start one after another, not all at once.
- **Off**, the row still says when the limit resets. **Resume at reset** arms that one chat, and **Resume now** tries at once.
- **No known time.** With the setting on, P9 first looks for a newer usage reading that shows a time or room again. Without one, the row says that P9 can't tell when the limit resets and that the chat won't resume by itself, and **Resume now** is the only button.
- **What ends a wait**: **Don't resume**, **Stop**, a message in the chat, switching it to another agent, archiving it or handing it off. Turning the setting off ends every wait except one you started with **Resume at reset**.
- **What holds one**: an open approval or question in the chat, the agent lock and a paused sprint. It goes on when that is over.
- **When P9 stops trying**: after three resumes that each met the limit again, or when the time passed more than a day ago because P9 was closed. The row says so.

A worker waits and resumes the same way. The chat that started it gets one line when the limit stops the worker, one when it resumes, and one if you change or end the wait. Those lines start no turn; if P9 gives the wait up, that chat starts a turn, so it can decide what to do.

### Delegate

A chat's agent can hand part of a task to a **worker**: another P9 chat. Workers appear beneath the chat that started them in the sidebar. Open a worker to read its work or send it a message; its questions and approvals also appear in the parent chat. Stopping or closing the parent stops its workers, including workers they started. The agent can also interrupt a worker's current turn or close it altogether.

In **Settings → Chat Focus**, **Who may start workers** chooses who may start a chat's workers:

- **Off** prevents new workers; existing workers keep running.
- **Ask me first** asks before the first worker of a chat you started, even in Unrestricted mode. Later worker-start requests follow the agent's mode and approval rules.
- **Agent decides** follows the agent's mode and approval rules without that first question.

With Capcom on, the same page lists **Folders where Capcom may start workers**. In Auto mode, a Capcom chat starts workers in any folder under one of these without asking, in folders made later too. Before you allow one, know that a repository's own instructions and hooks may run there. Your home folder, a whole drive, the workspace, a network folder on Windows, a folder every user of the computer may write in, and P9's own or sign-in folders can't be added. Removing a folder counts from the next worker: it does not stop workers already made, and it does not take back a yes you gave on a card.

The agent names each worker's provider, model and effort; left out, the worker starts on **Settings → New chats start in** for its agent, else on the parent chat's. A provider that is signed out, or has 0% of its plan left, is refused and nothing starts. A chat may have up to 20 workers not yet stopped, including idle workers, 3 levels deep. A worker starts no wider than its parent and in the same project; new messages are capped at the sender's current mode. Narrowing the parent does not interrupt a worker's running turn. The agent can set sprint rules that P9 includes with messages to workers it started directly; those rules do not change permissions.

**The task on a worker.** A worker can be started with the task as more than its first message: an **item** (a short name for the work), **done means** and **checks** — a list of lines, up to 50. Name any one of the three and all three are needed. The worker's first message then starts with the item, what done means and the checks.

**Ending a task: `ready`.** A worker that was given a task is finished only by `ready`: it reports its commit, one result for every check and the weakest part of the work. The check results and the weakest part are the worker's own words; where git shows the commit and a main line to compare against, P9 itself reads the commit and the changed files from the worker's folder. `ready` is refused while anything in that folder is unsaved, and when git cannot be read, or shows no commit or no main line. It is also refused outside the worker's own running turn, without a task from its parent, while the agent lock is on, or when the report does not fit its card. A worker given a task that ends a turn of its own without `ready` shows as idle, with how long it has been; a turn answering another chat's question never changes that age. The next message that starts a turn of its own clears that readiness and its verdict — a turn answering another chat's question keeps both — and the worker can report `ready` again when the new work ends. The parent's pinned report card is not cleared by any of this: it stays until a new report replaces it.

**The report card.** When the turn that called `ready` ends as it should, P9 pins a **Worker report** card in the parent's chat: the item, the commit, the changed files, each check with its result, the tokens the turn used — what the adapter reported for the turn, or **Not reported** when it did not — and the weakest part. A prompt that fails instead pins nothing, even if `ready` was called in it. One line in the parent says it was pinned.

**A worker's own folder.** A worker can be started with its own folder, named by its key: P9 clones the repository of the folder the worker would have started in — one clone per sprint, in P9's own folder — and gives the worker a git worktree of that clone, on its own branch `sprint/<first 8 of the parent chat's id>/<key>`, started from the main line. Your folder is only read: nothing is switched, added or written there. The clone's origin is your folder's own origin, so the worker's push goes where yours go; with no origin there, the clone's origin stays your folder. The same key from the same sprint reuses the folder made before. A **setup command** you set on the project's page (for example a package install) runs in each new worker folder, through your shell, before its worker starts, for at most 15 minutes. If it fails — a nonzero exit code, a run past the 15 minutes, or a start that did not work — the worker is not started, the folder is kept for the next try, and the agent is told why, plus the end of its output when the command ran; the next start with that key runs it again.

**Clean-up.** Worker folders are kept today: P9 makes them and never removes them on its own, and no button or setting cleans a sprint up yet. For when that is wired, the rule a folder must meet is: nothing unsaved, still on its own sprint branch, and that branch's newest commit in the main line — a squash merge counts when every file it changed is the same in the main line, a rename as both its old and new name — and its branch is deleted with it only if the branch has not moved since the check. Anything else is kept, and the clone is never removed while a worker folder is in it.

An agent can list, read, wait on and message any chat in its own project; it can stop or answer requests only for chats it started, directly or through workers. The parent agent can answer a worker's question and can answer an approval after the usual check; in Unrestricted mode the approval needs no extra question.

**Notes.** A chat's agent can also pass information to another chat without asking for anything: a result, a branch that is ready, something it found. A note never starts work in the other chat. A chat that is working reads it at its next step when it comes from the chat that started it or from one of its own workers; from any other chat it waits for the working chat's next message. A chat that is not working reads it with its next message. It shows in that chat as **Note from** the chat that sent it. A worker can always send a note to the chat that started it, whatever mode either is in, so a worker never has to wait to report. A note is information from another agent, not an instruction from you, and the agent reading it is told so.

**Asking a chat beside it.** A chat's agent can also put one question to another chat of the same project and get its answer back, so it need not work out again what that chat already knows. A chat takes such questions only after you choose **Open to questions** in its menu in the sidebar (on the computer; it is off for every chat until then). The asking chat's agent may ask only a chat beside it — never its parent, a chat above it, or a chat it started (those it can message directly) — and only one question at a time. The asking call waits a short time and may get the answer straight back; only if none is ready by then does the chat carry on with its own work, ask again later for the answer, or drop the question. When an answer comes while the chat is running and not already waiting for it, one line in the chat says so. The question gets a turn of its own in that chat, after whatever it is doing, and that turn is read-only: no file edits, nothing that needs approval, and no question passed on to a third chat. You see the question in that chat, marked with the chat it came from. P9 does not ask you before a stopped or long-idle chat is woken to answer, and such a chat reads its whole context again, so close a large chat to questions when you no longer want that cost. A chat with no project has no chats beside it to ask.

Every answer arrives with a line from P9 that tells the asking agent what an answer is: another agent's answer, not yours. It does not override the agent's standing instructions or what you told it, and where it conflicts with either — or names a decision as yours — the agent is told to put that to you in plain words instead of acting on it.

**The sprint card.** A chat that has workers shows a **Sprint** card at the top right, one row per worker: the worker's agent and title, and its state — Working, Idle (with how long), Asked (it waits on you), Ready (it reported `ready`, with how long ago), Passed or Fix (a reviewer's verdict, shown only while it names the commit the worker reported), or Stopped. Click a row to open that worker's chat. Under the rows, **Waiting on you** lists the workers' open approvals and questions, oldest first, each marked Approval or Question with how long it has waited; click one to go to it. The card folds to a thin strip and opens again from its header, which also sums up how many workers there are, how many need you and how many are ready; where the chat's text has no room beside it, the card starts folded, and your choice stays for that chat in this window. It keeps out of the way of the cards that need you: it moves beside them, and below them where there is no room.

| | P9 workers | An agent's built-in sub-agents |
|---|---|---|
| Visible as chats | Yes | Managed by the agent; not separate P9 chats |
| After a P9 restart | Chats and history remain; P9 normally sends the sprint's top chat one line about interrupted chats, starting a turn there, but does not resend the interrupted work; repeated restarts suppress the notice | Managed by the agent |
| Send a follow-up | Open the worker chat and send a message | Managed by the agent |
| Provider | A worker row can choose an available agent or provider profile; a profile worker and every command it runs can read that profile's key | Managed by the agent |
| Worker limit (20 per chat) | Applies | Does not control agent-managed sub-agents |

### Agent lock

Settings → Security settings → Agent lock. While it's on, agents can read and answer but can't edit files or run anything that asks for permission. The daemon enforces it, not the window, so it also covers chats started from your phone. You can turn it on or off from the computer or from a paired phone; an agent cannot.

## Dev

A code editor (VSCodium's server) on your workspace folder, with its file tree, terminal, extensions from Open VSX, and debugging.

- **Saving.** A file is written only when you press Ctrl+S or Save; the editor no longer writes by itself after you stop typing. A white dot on a tab marks a file you have not saved. A file you open from Chat Focus saves the same way.
- **Files in Chat Focus and on the phone.** A text file opens in a smaller editor: colours for Python, TypeScript, JavaScript, Markdown, JSON, CSS and shell, line numbers, undo, matching brackets, and find and replace (Ctrl+F). Esc closes Find first, then the file. On a phone it fills the screen, and a Markdown file opens to read: **Edit** switches to its text. While the phone's keyboard is up, a row of keys above it has Tab, brackets, quotes, arrows (hold one to keep moving), undo and find. Select some lines and **Ask the agent** puts them in the open chat's message box with the file's name and line numbers; nothing is sent until you send it.
- **Changes on the phone.** When the open chat's folder has changes, Files shows a button with their number. It lists the changed files; tap one to read what changed since the last commit, and **Commit**, then **Push**, are at the bottom.
- **Run a file.** A Python, TypeScript or JavaScript file in that editor has **Run**, on the computer and the phone. It saves the file, then runs it in a real terminal below the code, in the file's own folder on the computer that holds it, so you can type what the program asks for. **Run again** ends the last run and starts a new one, and **Stop** ends it. Closing the file leaves it running, and each file keeps its terminal until you press Stop. The Terminal panel does not open on these by itself; its list, and the phone's, name them by the file. It needs `python3` or Node installed there, and TypeScript runs as it is on Node 22.18 or newer.
- **New scratch file.** **Scratch** above the file list makes an empty Python, TypeScript or Markdown file named for the day and opens it. The files go in the workspace's `scratch` folder; **Open scratch folder** in the same menu shows them in the file list, and **Change scratch folder…** picks another folder. To keep one somewhere else, use **Rename…** and **Move to…** in the file's ⋯ menu. On a phone it is there while the list shows the workspace.
- **Guarded save.** If a file changed on disk after you opened it, P9 won't overwrite it. It shows the conflict and keeps your text as a recovery draft. [Where P9 keeps things](#where-p9-keeps-things) says how to get a draft back.
- **Editor server.** Dev needs VSCodium's server. The install script, the AppImage, the Mac app and the Windows installer carry it. If it is missing, Dev offers an **Install the editor server** button (on a remote, **Install the editor server on the remote**).
- **New File** creates a file. It never replaces one that exists. **Save As** onto a name that already exists asks you whether to replace it.
- **New Folder, Rename and Delete** work from the file tree inside the workspace. Delete asks first and moves the file to your system trash, where your file manager can put it back. **Delete permanently** (Shift+Delete in Dev Focus, a button in the Files panel's question) frees the space at once. Where P9 has no system trash to use (Windows, a Mac, or a drive P9 cannot make one on), P9 keeps a copy in its recovery folder for 2 hours, then removes it. Names File protection locks are refused. A whole folder renames or deletes only in a folder opened outside the workspace.
- From any terminal, `p9 edit <file>[:line]` opens a file in Dev, and `p9 diff <a> <b>` compares two.

### File protection

Settings → Security settings → File protection, on by default. While it's on, the editor (here and on your phone) can't open or change secrets, `.env` files, `_private`, `.git` or P9's own files. Turning it off shows a warning first (a confirm in the same words on the phone), and turning it back on doesn't ask. It covers the editor and P9's own file routes only. Agents and terminals run as you and aren't limited by it.

## Bento

Bento (Ctrl 3) is a board of widgets, each a tile: your buttons, your apps and pages, the main project, what is waiting on you, usage, your own sections and cards, and widgets you add. It reads the files named in `~/.config/p9/settings.json` (see [Bento files](#bento-files)); paths are relative to your workspace.

| Field | What it points to |
|---|---|
| `primary` | your main project, shown as the Main Project card |
| `registry` | a JSON file of your buttons, apps and pages |
| `waiting` | a folder of files waiting on you, one file per item |
| `scripts_root` (optional, absolute) | where buttons run from; defaults to the workspace |
| `space` (optional) | a JSON file of your own sections (below) |

**The registry is executable configuration.** Clicking a button runs its command as you (each `cmd` is an argv list, run without a shell). Agents can add buttons through P9's tools, and any program running as you can edit the file, so read it before you use it and treat changes to it like changes to a script. A button run is bounded: at most 4 at once, 1 MiB of output kept, 15 minutes.

P9 re-reads the file every time Bento refreshes, so changes show within one refresh with no restart. If the file is broken, Bento keeps the last good settings and says so.

### The board

Tiles stay put in normal use, so a click never nudges one. **Edit layout** unlocks the board: drag and resize tiles, hide them, split the board into named sections (**Add section**; each has a header that folds it), and keep more than one named layout (**New layout**, **Rename**, **Delete**, **Reset**). **Done** locks it again. A tile's **...** menu (or a right-click) has Refresh, Bigger, Smaller, Hide, Settings… and more.

**Add widget** (in Edit layout) lists the widgets in three groups, each with a live preview: **Makunouchi** (built in, the ones you hid), **Tezukuri** (made by you or an agent; one you make by hand is kept only in this browser) and **Ekiben** (community widgets from P9's `community/widgets/` on GitHub, read when the panel opens; see that folder's README). **Share to Ekiben** on one of yours makes the files and the pull request text for you to send; nothing is pushed for you.

**Omakase**, beside Edit layout, builds a widget for you: say what it should show in one sentence, and P9 starts a chat with an agent that writes it into your space. Pick the agent in Edit layout (**Omakase agent**). **Make it by hand** takes a name, one line and the widget's `card.html` instead.

On a phone, Bento is one of the bottom tabs. Where the board is read-only, its bar says so: change, run or answer things on the desktop.

**Agents edit the space with tools.** Every chat P9 starts has P9's own MCP server, `p9`. Its tools read and change the space and the registry one item at a time: `describe_mission` explains the format with an example of every item type and the templates, `preview_card` shows a card before you place it, and others add, update, move and remove buttons, apps, pages and sections, check a whole file (`validate_space`, `validate_registry`), list and answer what waits on you, and run a registry script. Each write says what changed and is refused while the agent lock is on; the space and registry are read-only to them while File protection is on. `run_script`, `answer_needs_you` and `allow_folder` ask you in the chat first, except in Unrestricted mode.

### Buttons, apps and pages

The registry is what makes Bento fit your system. Each entry has an `id`, a `title` and a `cmd`. P9 runs the `cmd` list as-is, without a shell. Example:

```json
{
  "scripts": [{ "id": "disk", "title": "Disk use", "cmd": ["df", "-h"] }],
  "apps": [{ "id": "files", "title": "Files", "cmd": ["xdg-open", "."] }],
  "pages": [{ "id": "docs", "title": "Docs", "url": "https://github.com/JudgeBreddd/p9" }]
}
```

A button's output opens in a window you can copy from. Add `"terminal": true` to run a button in its own terminal window instead: konsole on Linux, a console window on Windows. Without konsole the button says it did not start. Clicking a button runs that command as you, so read the registry before you use it. Your agent can write it for you: describe the scripts you use and where they live.

### Your own sections

The `space` file adds sections to Bento. Each section can have text, buttons, links, folder lists, checklists, data tiles and cards:

```json
{ "sections": [
  { "title": "Backups", "text": "Nightly backup tools.",
    "buttons": [{ "id": "backup-now", "title": "Backup now", "cmd": ["bash", "scripts/backup.sh"] }] }
] }
```

Edits to this file show up the next time the page loads, with no restart.

Data tiles and cards run their scripts on this computer, at most every 30 s while the page is open, and each run is stopped at 10 s. A section's `refresh` (30 to 3600 seconds) makes its tiles and cards run less often. For another machine, make the script run `ssh` with the command there and print the JSON. For a slower check, have a timer or cron job write the result to a file and make the tile's script print that file. The `describe_mission` tool lists every field; its `preview_card` tool shows how a card looks before you place it.

### Other parts

- **Waiting on you**: one row per project, from the files in your `waiting` folder: how many wait, how old the oldest is, and "N to decide" once items pass the tile's limit (set in its menu). A row opens a side panel with every item of that project and an answer box; past-limit ones offer Hand to Claude, Park 2 weeks and Drop.
- **Fix with Claude**: a folder list in your space with a `fix` text gives the files it opens a **Fix with Claude** button, which starts a Claude chat with that text, then the file.

## Terminal

The terminal at the bottom of the window is a real shell, kept by the daemon, so it keeps running when you close the window. The phone can open the same terminals.

Its bar lists the running terminals: pick one, start a new one (+) or stop the one shown. Hiding the terminal stops nothing, and a short notice says what still runs.

Settings → General → **Show the shell's welcome message in terminals** (on by default). Off: new terminals get `P9_NO_GREETING=1` for your shell config to read, and fish starts with its greeting emptied (that hides a logo or `fastfetch`). PowerShell always starts without its logo. Terminals already open keep theirs.

## Pets

A pet from [petdex.dev](https://petdex.dev) can stand in for the "agent is working" spinner. To add one:

1. Run the install command from the pet's page (`npx petdex install <name>`). It saves the pet to `~/.codex/pets`.
2. In Settings → Pets, click **Import N new petdex pets**. P9 copies each pet in `~/.codex/pets` it doesn't have yet. A folder that isn't a petdex pet is skipped and named in the notice.

**Add pets…** picks pet folders from anywhere else.

Each focus mode has its own pet settings: on or off, size, and a pet for System, Claude and Codex. Drag a pet to move it; Reset positions puts them back.

## Remote Connect, Send to remote and Send files

Remote Connect points this window at a P9 on another Linux machine or Mac (a remote). Chat, Bento, the terminal and Dev Focus use the remote's P9 through one ssh tunnel that forwards its daemon's socket. This computer's own P9 keeps running.

1. **Pick the machine.** Click the Local/Remote badge in the top bar: its menu lists this computer, each saved remote with whether P9 there is reachable, **Add a machine…**, and, for a saved remote, **Remove**. Settings → Remote Connect has the same list: every `Host` in your `~/.ssh/config`, plus any `Host` name or `user@address` you add, each with **Connect**. The setup wizard's welcome step offers the same.
2. **Log in.** A key works as with `ssh`. Without one, P9 asks for your password in its own window. The password goes to ssh through a pipe and is never saved, logged or put on a command line. You type it once: on Linux the login is kept for 10 idle minutes, and on Windows P9 holds the password in memory instead. Afterwards P9 offers **Log in without a password next time** (unticked: tick it to add a key of P9's own on the remote). If this computer has no ssh program, P9 says `ssh-missing` with how to install it, and **Try again**.
3. **The host key.** The first connect to a machine trusts whatever host key it shows (ssh's `StrictHostKeyChecking=accept-new`), without asking. That means: if someone could sit between you and that machine on that first connect, ssh would not notice. From then on a different key stops the connect, and P9 names the `known_hosts` line to check before you remove it.
4. **P9 on the remote.** If P9 is not running there, Connect starts it, or installs a small P9 in `~/.local/share/p9/remote` (no source checkout, no `~/p9`) with one progress line. Then one question: **Temporary** (P9 there runs while you are connected and stops 5 minutes after the last window leaves) or **Always on** (installs the full P9 there and keeps it running, so your phone can reach it and long tasks finish; if your account there needs an admin setting for that, P9 shows the exact command and asks for the admin password in its own window). Tick **Do not ask again for this machine** to keep the answer; Settings → Remote Connect changes it per machine. The small Temporary P9 has no Bento. Chats there run that machine's own installed `claude` and `codex`; a missing one is named with its install command. **On a Mac** P9 is the app: install it there and open it once, logged in as the user you connect as. Connect then finds it, and starts it again if it is off, as long as that user is logged in on the Mac. Nothing is installed over ssh there, and there is no Temporary.
5. **Disconnect** beside the remote label, **This computer** in the machine menu, or **Use this computer** in Settings goes back to this computer's P9. Disconnect also turns P9 off on the remote; the other two leave it running. A Mac's P9 that was turned off is back at that user's next login, or when you connect again.
6. **Updates.** Connecting to a remote whose P9 is 0.1.6 or later but older than this one updates it. A failed build leaves it as it was, and a new build that does not start is put back. One whose P9 is current is left alone, and P9 refuses to replace a newer one with an older one. P9 on a Mac is not updated from another computer: update it on the Mac. A remote still on 0.1.5 does not update itself: update it once as a [source checkout](#a-source-checkout) (git pull, build, restart), then run `bash scripts/install.sh` there.
7. **Dev Focus** runs its editor on the remote. If the editor server is missing there, Dev offers **Install the editor server on the remote**. **Open Folder** lists the remote's folders to click through, and New chat's **Choose folder** does the same. Both stay inside the remote's workspace unless Unrestricted mode is on there; then they walk the whole machine, with `..` up to `/`. With P9 on this computer, **Choose folder** can also pick a folder outside the workspace: P9 asks once, and only that chat and copies of it may use the folder. File names in that chat's replies are not links unless Unrestricted mode is on.
8. **Some things stay on this computer.** The setup **Pick** buttons, **Open in VS Code**, the Obsidian vault picker, **Change the workspace folder** and **Repair** do nothing on a remote, or say they are for this computer. The remote's workspace folder is set where P9 is installed there.

If a connection drops on its own and is still down 30 s later, a notification says so. If it needs your password again, the password window says the connection dropped.

### Send to remote

In a Claude or Codex chat, **Send to remote** moves that chat to the remote and carries on there. Codex chats move too. A black-hole animation with a progress bar shows the move; **Cancel** stops it. Before the chat moves, P9 sends the workspace's files the same way as Send files (below), so the chat finds what it was working on. When the move finishes, P9 asks **Open it on <host>?**; tick "Don't show again" to always open it, or always stay. A loosened mode (Bypass permissions, Full access) does not carry to the new chat.

**From a phone, or between linked machines.** Once two machines are linked (Settings → Remote Connect → Your machines), a chat's menu has **Send to another machine…**. The chat goes through the page you are holding, so keep P9 open and the screen on until it finishes. Only the chat goes: the other machine must already have the files it changed, and P9 names any that are missing before it sends anything. If the page closes or the connection drops, the chat shows **Move paused** on every device: **Continue** goes on with it, and **Keep it here** ends the move. Both need the other machine to be on, because it may already have the chat. A chat that has moved to a machine cannot be sent back.

### Send files

The files panel's **Send files to remote** copies your workspace's files to the remote's workspace, over the same ssh tunnel, with no Syncthing.

- The first send from this computer to a folder there stops to ask when files differ: **Laptop wins** or **Keep the newer of each**. A later send asks only about files changed on both sides since the last one: **Keep the laptop's**, **Keep the remote's** or **Keep the newer of each**. Either way it lists each differing file in words before anything is copied, and **Cancel** stops it. Files deleted here since the last send are deleted there only if you tick **Delete on the remote too**.
- Any file the send replaces goes to P9's recovery folder first, so it can be put back.
- Settings → Remote Connect → Send files sets three limits: the largest file, the most files in one send, and the most data in one send. A send over a limit is refused before anything is copied, and the message names the limit.

### Your machines

Link two P9 machines and each one's chats and Asks show in the other's window. Link only machines you trust with each other: linked machines are one trust zone.

**Add a machine once and it is linked with all of them.**

1. On the new machine, open Settings → Remote Connect → Your machines and choose **Add** beside **Add this machine to my others**. It turns on its **Private https address** ([what it needs](#turn-on-phone-access)), finds P9 on another of your computers and shows a 6-digit code. The first time can take a few minutes, while Tailscale makes its certificate. If P9 says the address does not answer yet, wait a few minutes and choose **Try again**.
2. On any machine linked already, or a phone signed in to one, a notice says the machine wants to join. Open it, check that the code matches, and choose **Approve**. The card lists every machine it will be linked with. **Only link with** links it with just the one it asked.
3. The others link by themselves. One that is off joins when it is back on.

- **Two of your machines are not linked with each other?** Your machines says so, with **Link them**. That needs one machine that is on and linked with both. Two that were linked before, where one removed or unlinked the other, get no such line: add that machine again.
- **One is on an older P9?** It says **Update P9** on that machine. It joins after the update.
- **Removing:** choose **Unlink** beside a machine, then **Remove from my machines** to take it off all of them, or **Only unlink from this machine**. If it added other machines, you can tick to remove those too.

**From a machine you have already, over SSH.** Nothing to press on the other one:

1. Open Settings → Remote Connect → Your machines. Under **Link a machine** are your own computers on your tailnet; **Show older** adds those not seen for 30 days.
2. Choose **Link** beside one. P9 logs in to it over SSH, turns on **Private https address** on both machines ([what it needs](#turn-on-phone-access)) and links them. The new machine is linked with your others too, named above the list. If no ssh key works there, it asks for your password once and does not keep it. If that machine takes only ssh keys and refuses yours, it asks for your user name there.
3. If something is missing, P9 says what and on which machine. Do that, then choose **Check again**.

- **No P9 there yet?** On Linux, Link installs it, running all the time (Always on). The first time takes a few minutes. On Windows, install it there first.
- **P9 there is too old?** Choose **Update and link**. It waits for running turns there to finish. **Stop waiting** ends the wait; the update goes on, and you link again after it. If P9 there is on Temporary, this installs the one that runs all the time (Always on). On Windows, update it there.
- **Says it is linked already?** That machine gives the id of one in your list, at another address. If it is the same machine, choose **Unlink** there first, then **Try again**. If it is a copy of that machine's disk, it can't be linked beside it.
- **Windows** needs its OpenSSH Server turned on (Settings → System → Optional features; then in Services set **OpenSSH SSH Server** to Automatic and start it), and you log in as the user P9 runs as. P9 runs there only while that user is signed in to Windows. Without the SSH server, use a code.
- **Not in the list?** Enter its name or full https address below the list. For a name (`my-server`), P9 shows the address it will link to first, for example `https://my-server.tail1234.ts.net`. When P9 there is not on the usual port, P9 looks for it on 8443 to 8450, 9443 and 10443; for any other, add the port: `my-server:9000`. (443 is the usual port, so `my-server:443` looks on the others too.) For a machine on your tailnet, P9 uses the private address reported by Tailscale.

**With a code instead.** When P9 can't log in over SSH, it asks with a 6-digit code. If it asks for your user name there instead, or the SSH link stops unexpectedly, choose **Use a code instead**. The other machine needs its **Private https address** on first. On the other machine, switch its P9 window to **This computer** if it is showing a remote. Under **Waiting to link**, check the code matches and choose **Approve**. You can close this page first: P9 here finishes the link by itself, and shows the code again if you come back. **Cancel** beside the code ends it. The request lasts 10 minutes, or until P9 here restarts. To link both ways, this machine needs its Private https address on too; without it the other machine cannot reach back.

**From a phone.** The same page on a phone links the machine it is signed in to, always with a code: the list and linking over SSH are in the desktop app. A phone can approve a waiting request too.

**Which machine a chat runs on.** With two or more machines, the message box names the chat's machine. On a new chat with no message yet, that name is a menu: pick another machine and the chat starts there, with what you typed. The pick is kept on this device, so the next New chat with no project starts there too. A chat in a project starts on the project's machine. A machine that can't take a chat is listed with the reason (Offline, On hold, too old) and can't be picked.

**Hold** beside a machine in the list keeps it out of those choices: New chat passes it over and the menu won't pick it. Its chats stay in the list and keep working.

**Same settings on all my machines** (off until you turn it on) appears once a machine is linked. Turned on, your other machines take the settings of the one you turned it on at. After that, a setting changed on any of them changes on all: online ones within seconds, one that was off when it is back.

- **What follows:** how agents work and how P9 behaves, for example Security, New chats start in, prompts, notices, times to archive, delete and stop, the Git writer, your name, the focus modes and **Nightly builds**. A provider profile follows without its key: type the key on each machine.
- **Archived chats:** turning this on, or linking another machine, never shortens **Delete archived chats after**: all take the longest time among them. A change you make after that applies to all, until a machine with a longer time joins. **Archive unused chats after** follows as any other setting, so a machine that never archived may start to.
- **What stays:** settings that say **This machine only** or **This screen only**, such as the memory limit and the theme. Your skills, scripts, Bento files and favourite models stay too.
- **Changed on two machines while they were apart?** The newest change wins.
- **A model or agent one machine doesn't have?** That machine keeps what it can use, and takes the shared setting once it has it.
- **Turn it off** on any machine and it is off on all; each keeps the settings it has.

**Update all your machines at once.** With machines linked, the Updates popover (the arrow at the bottom of the sidebar; on a phone, **Updates** at the bottom of the chats drawer) has one line for P9 and one for each agent program, and says how many machines need it. **Update** updates that one everywhere; **Update all** does every line. The window that says an update is ready has it too: **Update all machines** updates P9 on all of them (agent programs stay as they are), **Only this one** just this machine.

**What's new**, at the top of the popover, shows what changed in the version you have, at any time.

- **P9** updates on one other machine first. When that one answers on the new version, the rest follow, and the machine you are on goes last. If the first one fails, no machine that this one can reach is touched and the popover says why. A machine this one has no address for updates on its own when it hears of the update.
- **A machine that is off** updates when it is back. You don't press again.
- **A machine with P9 open** asks there first: **Update now** or **Later** (asks again in an hour, or updates when that window closes). With no answer in a minute it updates. Unsent messages and unsaved file edits are back after it. Other half-typed text, such as a comment on GitHub, cannot be kept: P9 names it and waits for you.
- **With P9 closed**, Windows and a source checkout on Linux update by themselves. A Mac and a Linux AppImage update when P9 is next opened there.
- **No file for a machine yet:** some releases come out without a Mac version, or for one chip only. That machine says so, such as "No Mac version of 0.2.0 yet", asks nothing and holds nobody up. It is offered the next release that has its file.
- **Running chats** finish their turn first.
- **A machine that does not finish** holds the others up for a while only: 10 minutes when nothing starts there, half an hour for a restart, about an hour for a download or a build, a little over 2 hours for running chats. Then the rest go on and its row says "Does not finish." and what it is doing, or to restart P9 there (**Settings > Maintenance > Restart daemon**). It still updates if it goes on by itself. An agent program's own update that takes over 15 minutes says it does not finish; nothing is stopped, and if it ends well after all, the row says so. "Its files do not answer" means that P9 there cannot read its own files: look on that machine for a question from the system, such as one about access to a folder, and answer it.
- **A newer version came out during an update?** **Update** can be pressed again and goes to the newer one.
- **Skipped:** a source checkout with changes of its own, and an agent program that isn't installed there.
- **The first time**, each machine needs a P9 that has this. Update an older one there once, by hand.

**Unlink** on either machine, then **Only unlink from this machine**, ends that one link.

## Phone

An optional phone view on your Tailscale network, signed in with a passkey after you approve it on the computer, or on a phone already signed in. [Turn on phone access](#turn-on-phone-access) has the setup steps. An approved phone can do what you can do in P9, so approve only your own devices; a lost phone is cut off by removing it on the computer or on another signed-in phone. It could have let another device in, so check the list too.

- **Tabs.** The phone uses the new Chat screen, with bottom tabs for Chat, Usage, Files, Terminal and Bento. The chat list opens a chat at its last message.
- **Chat** matches the desktop: the composer, Mode, Model, photos, the plan and pinned cards, the Workspace card with your plan usage (5h, 7d), queued messages, and artifacts (tap a chip to open one full screen).
- **Terminal** has a Paste key.
- **Sprints** are made, started, watched and closed from the project's page, as on the desktop.
- **Sign-in.** If the phone has to sign in again, the text in your message box comes back after it. It is never sent for you.
- **Settings** (at the foot of the chat list's drawer) has the same pages as the desktop's, except Dev Focus, which holds only that computer's own switches. Turning the **Private https address** on or off and picking folders with the computer's own file window stay on the desktop.

- **Alerts** (Settings → Alerts, on the phone) tell you when a chat needs you, even with P9 closed. See [Get alerts](#get-alerts).

A chat's **Phone** button shows a QR code and a link that open that chat on the phone, at this computer's remote login address. If sign-in comes first, the phone still opens that chat after it. With remote logins off, the button says where to turn them on.

### Get alerts

An alert says which chat needs you, or has a new Ask. A tap opens that chat, and the app icon's number is how many things wait on you.

1. **iPhone or iPad:** open P9 in Safari, tap Share, then **Add to Home Screen**, and open P9 from its new icon. Alerts work only there (iOS 16.4 or newer). On other phones and computers, the browser page is enough.
2. Open Settings → **Alerts**, choose **Turn on alerts**, and allow notifications when asked.
3. **Send a test alert** shows one in a few seconds.

Three switches there pick what this device gets: a chat that needs you, a new Ask, and a chat that finished or failed (off until you tick it; never for a worker chat). P9 waits 10 seconds first and sends nothing if you answered or opened the chat by then. Alerts come from the P9 whose address you opened, not from its linked machines, and they need that computer on and online. On a computer, the browser that gets them must be running. The text is encrypted; [SECURITY.md](../SECURITY.md) says what the push company can see.

**Where to change what:** which alerts you get, and turning them off, are in P9, under Settings → **Alerts**. Sound, banners and the Lock Screen belong to the device: on an iPhone or iPad, open its own Settings app, then Notifications, then P9.

### Turn on phone access

Phone access needs Tailscale on the computer and the phone.

1. On the computer, open Settings → Remote Connect → Your machines and turn on **Private https address**. P9 opens it at once, with no restart: chats keep running. It shows the address, for example `https://my-server.tail1234.ts.net`.
2. If a step is missing, P9 shows it there with **Check again**. There are two it can't do for you: turning on HTTPS certificates on Tailscale's DNS page, and on Linux `sudo tailscale set --operator=$USER`, once, so P9 may change Tailscale's settings without an admin password.
3. Open the address on the phone and ask to join. It shows a 6-digit code.
4. On the computer, open Settings → Remote Connect → **Devices**. The request shows there with its code. If the codes match, **Approve**; if not, **Refuse**. A phone already signed in can do this too, on the same page of its own Settings.
5. The phone creates its passkey and opens P9.

Sign-in lasts 12 hours from your last use, and at most 7 days. Devices lists the phones signed in; **Remove** signs one out at once, and it has to ask again to come back. From a terminal, `pnpm teh devices --state "$XDG_RUNTIME_DIR/p9-foundation"` in the clone does the same, plus `lock <device id>` (a sign-out; the phone's passkey still works), `revoke <device id>` (gone for good) and `reset` (every device), and shows the last 50 sign-in events.

Anyone on your tailnet can open the join page and use up its rate limit, though only you can approve. To turn phone access off, turn **Private https address** off: your phone and linked machines can't reach this machine until it is on again. P9 takes out only the Tailscale entry it added. If port 443 already serves something else, P9 leaves that alone and uses another port, shown in the address. It never uses a port you opened to the internet with `tailscale funnel`. If you rename the machine in Tailscale, the switch says so; **Turn on again** gives it the new address.

**By hand.** If the P9 service starts with `--remote-port` and `--remote-origin`, that address stays as it is and the switch only shows it. To hand it over to the switch, take the two flags out of the service, restart it, then turn the switch on. Every limit is in [SECURITY.md](../SECURITY.md) under "Phase 10 remote access".

## Notifications

Cards show what needs you, such as an agent waiting for your answer or items waiting on you. Click a card to open its chat or item. The bell (Notification Center) keeps the cards you set aside, older items and system notices until you dismiss them. The x on a finished or failed chat clears that one; **Dismiss all** clears them all and the notices, and leaves what still needs you. A remote's missing setup item stays until you press its own x. A worker that finishes under Capcom gets no card there, since Capcom reports to you; one that fails does, and so does one whose Capcom chat is archived.

## Anymouse

The Anymouse button sends P9's makers an idea, a bug report or a gripe. Without a GitHub token it opens a prefilled GitHub issue page in your browser. [Send notes straight from the app](#anymouse-token) below says how. If GitHub refuses that token, the box says why and how to fix it, keeps your note, and offers **Open on GitHub** to file it on GitHub's own page instead.

### Anymouse token

To file notes straight from the app, give the daemon a fine-grained GitHub token with Issues read/write on this repository only, through a systemd drop-in only you can read (Linux, bash):

```bash
mkdir -p ~/.config/systemd/user/p9-foundation.service.d
umask 077; read -rsp 'GitHub token (hidden): ' TOKEN; echo
printf 'P9_GITHUB_TOKEN=%s\n' "$TOKEN" > ~/.config/systemd/user/p9-foundation.service.d/anymouse.env; unset TOKEN
printf '[Service]\nEnvironmentFile=%%h/.config/systemd/user/p9-foundation.service.d/anymouse.env\n' \
  > ~/.config/systemd/user/p9-foundation.service.d/anymouse.conf
systemctl --user daemon-reload && systemctl --user restart p9-foundation
```

The token stays in that file in plain text, readable only by you. The daemon reads it once at start and removes it from its environment, so agents and terminals don't inherit it by accident. It doesn't stop a program running as you from reading the file, so give the token Issues access on this one repository and nothing else. What is sent: your note, its kind (as the issue label) and the focus mode you were in, as a public issue on `JudgeBreddd/p9`. Without a token the whole note goes into the new-issue link, so it also lands in your browser history. Never paste secrets into a note. Notes are capped at 50,000 characters and 10 per 10 minutes; without a token, GitHub's link limit cuts the prefilled text at 7,000 characters and the box says so. To remove the token, delete both `anymouse.*` files in that folder, then run `systemctl --user daemon-reload && systemctl --user restart p9-foundation`.

## Persistence and Stop All

Closing the window keeps chats and terminals running. The red session button switches P9 to "dies with the app", or runs **Stop All**, which stops every chat, button run and P9 terminal. What stops what:

| Event | Agent chats | P9 terminals | Button runs | Dev Focus editor |
|---|---|---|---|---|
| Close the window | keep running | keep running | keep running | stops |
| Stop on one chat | that chat stops | — | — | — |
| Stop All | stop | stop | stop | keeps running |
| P9 update | keep running | keep running, reattached | stop | keeps running |
| Daemon restart or crash | the turn in progress is cut off; reopen to resume | keep running, reattached | stop (after a crash, at the next start) | keeps running |
| Logout (no linger) or reboot | stop; resumable | stop | stop | stops |
| Uninstall | Stop All first | Stop All first | Stop All first | stops with the window |

A turn cut off keeps the reply so far in the history. Stop All doesn't stop apps and pages you opened, or buttons marked `"terminal": true` (they have their own window). "Dies with the app" is best effort: on quit, P9 asks the daemon to run Stop All and then quits, so if the daemon isn't answering, work can remain. Run Stop All again, or check with `systemctl --user list-units 'p9-*'`.

## Settings

The gear opens Settings. It has seven pages, picked on the left: **General**, **Chat Focus**, **Skills**, **Dev Focus**, **Git**, **Bento** and **Remote Connect**. A phone has the same pages without Dev Focus and with **Alerts**, picked across the top. Each focus mode's page holds its on/off switch. Each row says under its name what it does.

- **P9 docs on GitHub**, **Anymouse** and **Setup**, at the top: this guide, [Anymouse](#anymouse) and the [first-start](#first-start) window again.
- **Zoom** makes everything in the window bigger or smaller, in every focus mode. Ctrl = and Ctrl - do the same; Ctrl 0 resets.
- **Your name** is what cards waiting on you say: "needs" and your name. Empty, they say "needs you". An empty chat greets you by it too, also on a phone you signed in. P9 opens in Chat Focus (or the first view still on, if Chat is off).
- **Skills** adds, shows and removes the skills your agents may read, for all projects or for one picked at the top. A skill is a folder holding `SKILL.md`: browse to it or type its path, read it, then switch it on. A linked machine's skills are picked by its name; type the path there, as Browse shows only this P9's folders.
- **Close the chat window on send** closes a chat window opened from a Chat Focus card or the Notification Center once your message is sent.
- **New chats start in** sets the mode a new chat starts in, for Claude and for Codex. "Last mode picked" is the default. Each device keeps its own mode, unless your machines share settings ([Your machines](#your-machines)); the last one picked on any of them is also what a worker starts in while Unrestricted mode is on, and the page says so where it is not this device's. A loosened mode (Bypass permissions, Full access) asks first, in red, unless you ticked "Don't show again" for it. Beside it, **Default model** and **Default effort** per agent: "Agent's default" (no override) or one of the agent's own models or efforts as P9 last received them; before the first chat with that agent only "Agent's default" is offered. A new chat starts with them when the agent still offers them; a pick inside a chat changes that chat only.
- **Suggest my next message** (the Chat Focus page) is on by default. After a turn, Claude's guess at your next message shows in grey in the empty message box. Tab puts it in the box, where you can change it; on a phone, tap the line above the box. P9 never sends it by itself. Typing hides it, and Esc drops it. Claude makes no guess on a chat's first turn, in plan mode, after an error or near your usage limit. Off hides it at once, and each Claude chat stops making them the next time it starts.
- **Suggest my next message in Codex chats** (the Chat Focus page) is off by default. It works the same way with Codex's guess, but each guess is one more request on your Codex plan: about a tenth more use in our test. A Codex chat starts or stops making them the next time it starts; off hides them at once.
- **Archive unused chats after** (the Chat Focus page): Never (the default), 24, 48 or 72 hours, or 7, 30 or 90 days. P9 checks every hour, and once when you save the setting, and moves each chat nobody has used for that long to Archived. Used means a message or the agent's work in it; opening or reading a chat does not count, so a chat open in a tab can go. A chat and its workers count as one: while any of them is in use, none goes. Left alone: a chat you pinned, with its workers; a chat that is working or waiting on your answer, one with an open Ask, one with workers still listed under it (it goes at a later check, after they have), a chat with a scheduled prompt, one with a background task or a Claude subagent at work (until 2 hours without a write), one whose agent left a command running that started in the last 7 days (on Linux with systemd; it can be longer in a container that counts its own uptime), one waiting for its usage to reset, one never sent to that holds a Quick note, a message still waiting to be sent or a file already uploaded for a message that did not go, one you brought back from Archived within that time, and a sprint's chats while it is paused. A worker's report waiting on its review counts as use when it was sent. Write in a chat the check archived, or send it a note from the Sprint View, and it comes back with its lead and workers. Nothing is deleted: the Archived page brings a chat back. Words typed or files added in the message box do not keep a chat until you send them; on that device the words are still in the box when you open the chat from Archived. Archiving a worker, by you or by the chat that started it, takes its open Asks off your list without an answer; Undo, or bringing it back within 7 days, puts them back. A worker that is only stopped keeps them. The Notification Center says, in one line, how many went, also for a check that ran while the window was closed. The setting is kept by the P9 the window is connected to, for that P9's chats. P9 remembers the newest 20 checks that archived something; older ones drop off.
- **Delete archived chats after** (the Chat Focus page): 30 days (the default), 90 days, a year, or Never. A chat left in Archived that long is deleted for good, and its scheduled prompts with it, as when you delete a chat by hand. Kept: a pinned chat, and one with a scheduled prompt to or from another chat, and one moved to another machine. Setting or changing a scheduled prompt on an archived chat does not start the days again: bring the chat back, or pin it, to keep it. Archiving a chat removes none of its scheduled prompts; they do not run until you bring it back. The Library's Schedules tab lists those of archived chats in a group of their own, with **Remove all**.
- **Keep long chats warm while they wait on you** (the Chat Focus page, under Agents can ask without stopping), on by default: a Claude chat holding 100,000 tokens or more that waits on an Ask gets a tiny message about 55 minutes after its last one, so your answer reads the prompt cache instead of writing the whole chat to it again. Each one is a small turn on your usage, and the chat shows one line, "Kept warm 3 times while waiting". It stops after 8 hours, and sends nothing while Agent lock is on, to a chat with a goal or a provider profile, or on an account at its plan limit.
- **Compact long idle chats** (the Chat Focus page, under Stop idle chats after), off by default: coming back to a long Claude chat after its hour of prompt cache is over writes the whole chat to the cache again. With this on, P9 has the agent compact the chat shortly before that, so coming back costs less. It takes Claude chats holding 150,000 tokens or more. A chat you started is first kept warm with a tiny message about every 53 minutes, three times, and compacted after about 3 and a half hours; a chat another chat started is compacted after about 53 minutes; one that waits on an Ask is kept warm for its 8 hours first, if "Keep long chats warm while they wait on you" is on. It needs Claude's one-hour prompt cache, which a Claude plan gives within its included usage: with an API key, a cloud account or usage past the plan the cache lasts 5 minutes, and P9 compacts nothing, nor any chat it can't tell this for. Then the chat stops like any idle one. The chat shows one line, "Compacted while idle, 342k to 48k", with the time. You can still read the whole conversation; only what the agent remembers is shorter, and that can't be undone. A message you send while it runs goes right after it. Each of these is a turn on your usage. P9 leaves alone a chat that is working or waiting on an approval or question, one with a message waiting, a background task or a subagent, one with a goal or a provider profile, one in a paused or closed sprint, and one on an account at its plan limit, and it sends nothing while Agent lock is on or once the hour is over. A command its agent left running holds it too, where P9 can see that: on Linux with systemd. Off, no idle chat is compacted.
- **Wake a chat when its PR has news** (the Chat Focus page), on by default: when the checks on a chat's pull request finish, it stops merging cleanly, or someone with write access reviews or comments on it, P9 sends that chat a short message and it carries on. An idle chat is woken, and so is one P9 stopped for sitting idle; one you stopped is left alone. The chat shows one line, "Woken: checks passed on #12". Each wake is a turn on your usage, at most six for a pull request in 24 hours without a message from you. It needs `gh` signed in. A chat's menu turns it off for that chat. What it will and will not do: [SECURITY.md](../SECURITY.md#a-pull-requests-news).
- **Resume chats when usage resets** (the Chat Focus page) is off by default. On, a chat a usage limit stopped goes on by itself when that plan resets: see [When a chat hits a usage limit](#when-a-chat-hits-a-usage-limit).
- **Provider profiles** (the Chat Focus page) add another service that speaks Claude's API, for Claude chats: a name, the service's base URL, its model names, and a key (typed once, or printed by a command you name). Each model then appears under New Claude in the New chat menu. A chat started on one sends everything to that service, runs on that one model, is left out of the Claude plan's usage bars, and stays on this computer (Send to remote is off for it). Removing a profile leaves its chats readable but stops them.
- **Focus modes** and **Pets**: see [Focus modes](#focus-modes) and [Pets](#pets).
- **Show the shell's welcome message in terminals** (General): see [Terminal](#terminal).
- **Open P9 on** (the Remote Connect page): where P9 opens the next time it starts: "Where it was last" (the default: the machine this window was on when it closed), "This computer", or one of the remotes listed there. A chosen remote that cannot be reached shows the connecting screen, as Connect does.
- **Remote** and **Send files** (the Remote Connect page): see [Remote Connect](#remote-connect-send-to-remote-and-send-files) and [Send files](#send-files).

### Security settings

Four switches in one group, on the desktop and on a paired phone. The defaults are the ones P9 ships with; turn off what gets in your way.

- **Agent lock** (off by default): agents can read and answer but cannot edit files or run anything that asks permission. See [Agent lock](#agent-lock).
- **File protection** (on by default): the editor cannot open or change secrets, `.env` files, `_private`, `.git` or P9's own files. See [File protection](#file-protection). Turning it off asks first.
- **Warn before Full access and Bypass permissions** (on by default): a red warning before a chat switches to one of those modes. This is stored on the device you change it on, unless your machines [share settings](#your-machines).
- **Unrestricted mode**: turns the lock, File protection and the warnings off in one step, and makes new chats started on this device start in Codex Full access and Claude Bypass permissions. It asks once. Turning it off puts File protection and the warnings back on and removes those two start modes (a mode you picked by hand stays); the lock stays off. While it is on, Dev Focus and Bento may open any folder, including your home folder and `/` (P9's own state and recovery folders stay closed); a folder outside the workspace asks **Trust this folder?** with **Don't ask again** (remembered per machine, this computer or each remote, and only while the mode is on); and the `p9` tools `run_script`, `answer_needs_you` and `allow_folder` run without asking in the chat.

The lock and File protection belong to P9, so one setting covers the desktop and every phone. The warnings and the start modes belong to the device, unless **Same settings on all my machines** is on: then all of these are the same on every linked machine.

### Bento files

Settings → Bento holds Bento's on/off switch and the paths in `~/.config/p9/settings.json`, so you can change them without a text editor. Each row saves when you leave it; P9 checks it as it checks the file at start, and a value it refuses stays in the box with the reason. The old file is kept as `settings.json.bak`.

A path box shows the end of the path (the file name); hover it for the full path.

- **Main project folder** (`primary`, optional): the folder of your main project, or a file that names it (for Bento's Main Project card and the Chat Focus Files pane).
- **Buttons, apps and pages file** (`registry`, optional): the JSON file listing your buttons, apps and pages (for Bento's buttons and its Apps and pages card).
- **Folder of items waiting on you** (`waiting`, optional): a folder of .md files, one for each thing waiting on you (for Bento's Waiting on you list and the chat cards).
- These three are inside the workspace. **Pick** opens a picker there.
- **Folder your buttons run in** (`scripts_root`, optional): a full path where your buttons and apps run, and the one ~/workspace stands for. Empty: the workspace.
- **Extra sections file** (`space`, optional): the JSON file with your own sections and buttons (Bento's board).
- **Extra link types for pages** (`page_schemes`, optional): link types besides http and https that a Bento page may open, separated by commas (for example `obsidian`). A link of that type asks before it opens.
- **Notes folders** (`notes_roots`, optional): one `name = /full/path` per line (for the notes a Bento section shows, by that name). Your home folder, a folder holding the workspace and P9's recovery folder are refused.

### Updates

The Updates row sits in the Maintenance group. In the installed app, **Check now** asks GitHub for a newer P9, and **Restart to update** installs one that has downloaded. **Nightly builds** also takes P9's test builds between releases (GitHub pre-releases); they can break. Turning it off keeps the nightly you have until a newer stable release is out, so it never goes back to an older version. Where automatic updates are off (a source checkout), **Check now** opens the newest P9 release on GitHub instead; if its number is higher than yours, [A source checkout](#a-source-checkout) says how to install it. Your workspace and settings stay.

### Maintenance

For when P9 misbehaves. Each button is also in the command palette (Ctrl K).

- **Reload window** loads the window again. Chats keep running in the background service; text you have not sent is lost.
- **Restart daemon** restarts P9's background service (the daemon that runs your chats, scripts and terminals) and waits until the new one answers. Running chats, scripts and terminals stop.
- **Repair daemon service** sets P9's background service (the daemon that runs your chats, scripts and terminals) up again and starts it. On Windows it runs the installer's own setup step: use it when P9 says its task is missing or out of date. On Linux it enables the `p9-foundation` unit again. On a Mac it writes the LaunchAgent again, with the `PATH` your shell has now: use it after installing an agent P9 can't find. Running chats, scripts and terminals stop.
- **Rebuild + reload** shows only when P9 runs from a source checkout. It runs `pnpm build`, then reloads the window with the new build.

## Update, roll back, uninstall

### The installed app (Windows, AppImage)

It checks P9's GitHub releases shortly after it starts and every 4 hours. It takes stable releases only, unless the [**Nightly builds**](#updates) switch is on. It downloads a newer one in the background and asks: **Update now** (closes P9, installs, opens it again) or **Later** (installs nothing; P9 asks again the next time it opens, and quitting never installs). With linked machines it can [update all of them](#your-machines). Running agents carry on through the update. What it downloads and how that is checked: [SECURITY.md](../SECURITY.md) § Auto-update.

### A remote

Connecting to a remote whose P9 is 0.1.6 or later but older than this one asks first, naming both versions. **Not now** leaves it as it is until P9 next starts. On update it sends the source, builds beside the running copy, waits until no chat is mid-turn, swaps and restarts. A failed build leaves the running copy as it was, and a restart that doesn't answer puts the previous copy back (kept on the remote as `source.previous`). From a source checkout, the update sends its last commit (uncommitted work is not sent); the installed app asks the remote to fetch this version's source from GitHub. A remote still on 0.1.5 has no update route: [update it once by hand](#a-source-checkout), then run `bash scripts/install.sh` there.

### A source checkout

A source checkout never updates itself. The one exception is an update you start for all your [linked machines](#your-machines), on Linux, when the checkout has no changes of its own.

- **Update.** First move any private root `AGENTS.md` or `CLAUDE.md` out of the clone: since 0.1.9 the repository tracks both, and the pull replaces a local file of the same name (see [UPGRADE.md](../UPGRADE.md)). Then `git pull && pnpm install --frozen-lockfile && pnpm build`, then `node scripts/service-node.mjs --restart`, which moves P9's service to the Node this version needs, restarts it and says which Node it runs on. Before a new build changes the state database, it copies the old one to `p9.db.v<N>.bak` beside it. A migration that dies halfway is undone on the next start.
- **Roll back.** Stop the daemon, check out the older version, then run `node scripts/rollback.mjs` to restore the newest backup (the current file is kept beside it). Phones sign in again afterwards, and a phone you revoked stays revoked. If the checked-out build already opens the current file, it says `state-current` and changes nothing. Then `pnpm install --frozen-lockfile && pnpm build`, `systemctl --user start p9-foundation` and [`p9 doctor`](#p9-doctor). A build older than the state file refuses to open it rather than damage it.

### Uninstall

- **Windows:** turn **Private https address** off if it is on, then uninstall P9 from Settings → Apps. It stops and removes the Scheduled Task, the launcher and the daemon copies. The rest of your state in `%LOCALAPPDATA%\P9` stays, the editor server included; delete it if you want it gone.
- **AppImage:** `node ~/.local/share/p9/daemon/<version>/scripts/uninstall-service.mjs`, then delete the AppImage.
- **Mac:** paste `R="/Applications/P9 Event Horizon.app/Contents/Resources/daemon"; "$R/node" "$R/scripts/uninstall-service.mjs"` in Terminal, then move P9 to the Trash. With P9 only moved to the Trash, the service stops starting but its file, `com.judgebreddd.p9.plist`, stays in the Library folder's LaunchAgents.
- **Source checkout:** `node scripts/uninstall-service.mjs` in the clone.

The uninstall script turns the Private https address off (if Tailscale keeps the entry, it prints the command that takes it out), runs Stop All (agent chats, button runs and P9 tmux terminals), then removes the `p9-foundation` unit and its drop-ins, and the P9 Event Horizon menu entry. If the daemon isn't answering it says so and exits 1; check for leftovers with `systemctl --user list-units 'p9-*'`. To remove everything: uninstall, then delete the clone (`~/p9`) and each folder below that you no longer want.

## Where P9 keeps things

On Linux:

| Where | What | Sensitive |
|---|---|---|
| `~/.local/state/p9-foundation/p9.db` (+ `.v<N>.bak` backups) | chats, operations, terminals, phone devices and the sign-in log | yes |
| `~/.local/state/p9-foundation/conflicts/` | recovery drafts: the full text of saves that hit a conflict | yes |
| `~/.config/p9/settings.json` | Bento's file paths | no |
| `~/.local/share/p9/editor/` | Dev Focus editor data, extensions and its connection token | some |
| `~/.local/share/p9/codium-server/` | the VSCodium server | no |
| `~/.local/share/p9/daemon/`, `~/.local/share/p9/remote/` | the AppImage's daemon; the small Temporary P9 on a remote | no |
| `~/.local/state/p9/` | the "Open in VS Code" click log | no |
| `~/.config/systemd/user/p9-foundation.service.d/` | drop-ins: phone flags, the optional GitHub token | token: yes |
| `$XDG_RUNTIME_DIR/p9-foundation/` | the socket and its cookie; gone at logout | yes |
| the user journal (`journalctl --user -u p9-foundation`) | daemon log lines, including sign-in events | some |
| the `.p9` folder in your home folder (Mac) | the socket and its cookie, and `daemon.log`, the daemon's log lines | yes |
| `com.judgebreddd.p9.plist` in your Library folder's LaunchAgents (Mac) | the background service | no |
| the clone (`~/p9`) | the app itself and its `node_modules` (source installs) | no |

On Windows, the same things live under `%LOCALAPPDATA%\P9` and `%APPDATA%\P9` (Bento's `settings.json`).

**Getting a recovery draft back.** There is no screen for drafts yet. Each is a `.p9-conflict-<id>` JSON file in the `conflicts` folder above. To see the file it belongs to and get your text back:

```sh
cd ~/.local/state/p9-foundation/conflicts && ls -a
node -e 'const d=JSON.parse(require("fs").readFileSync(process.argv[1]));console.error(d.path);process.stdout.write(d.content)' .p9-conflict-<id> > recovered.txt
```

Delete a draft once you have what you need.

**Usage ping (on once shown).** An installed release shows it ticked once, in the setup wizard or in What's new; unticking it is no, and `DO_NOT_TRACK=1` turns it off. On, it sends exactly three things, at startup and at most once a day: a random ID for this install, the P9 version, and the system (linux, windows, mac or other). Nothing else. The Privacy switch in Settings → General turns it off, which also forgets the ID. A build from source has no ping. Details: [SECURITY.md](../SECURITY.md) § Usage ping.

**When coming back on a phone is slow.** P9 writes one line of numbers to its log each time a phone comes back to it, usually within seconds. On Linux, read them on the server with `journalctl --user -u p9-foundation -g P9_PHONE_RETURN -o short` (on a Mac they are in `daemon.log`):

```
P9_PHONE_RETURN {"away":64,"dropped":false,"answerMs":412,"drawnMs":655,"tries":1,"missed":12}
```

| Number | Means |
|---|---|
| `away` | seconds since the phone left P9 |
| `dropped` | `true`: the page had been closed, by the system or by you, so it loaded again and the times count from its start. With `away` near 0 it was a reload |
| `answerMs` | milliseconds until P9's first good answer |
| `drawnMs` | milliseconds until the open chat showed all it missed |
| `tries` | requests for news or the chat list made until that first answer; more than 1 means some failed or were given up |
| `missed` | about how many events all chats had since the phone last read them; from about 500, P9 reads the chat list again. `null` with a `drawnMs`: the phone had not read any before it left |

`null` means it had not happened when the phone left P9 again; that line comes with the next one. No chat, device or text is in the line. While a chat from a linked machine is open, no line is written.

## Develop and test

```sh
pnpm test                 # unit and real-process tests
pnpm gate:all             # every phase gate; some need the editor host, tmux and systemd
pnpm gate:13              # a single phase
```

The tests start real daemons, Electron windows and tmux servers in temporary homes, and never touch your installed P9. Run them with `TMPDIR` on a disk with space: the full-disk test uses private 1 MiB tmpfs mounts (it needs unprivileged user and mount namespaces), never a real filesystem.

Besides Node and pnpm, the tests need tmux, `ss` (iproute2), GTK 3 (Electron), a display (or `xvfb-run`), a systemd user manager, unprivileged user namespaces (Electron's Chromium sandbox) and gitleaks 8.19 or newer (`gitleaks dir`; Debian trixie's package is too old). `.github/workflows/test.yaml` installs the same set on GitHub's Ubuntu runner: a pull request runs the quick checks, and one marked ready runs the full suite in shards.

To publish your own copy, run `git config core.hooksPath .githooks`: the commit hook scans the staged index for secrets, and the push hook runs gitleaks and a private-path scan over the full history. More in [CONTRIBUTING.md](../CONTRIBUTING.md).
