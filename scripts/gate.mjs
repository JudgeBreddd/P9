import { spawnSync } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { paths, scan } from './scan.mjs';
import { checkComponentPins } from './check-component-pins.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
function run(command, args, cwd = root) {
  const result = spawnSync(command, args, { cwd, stdio: 'inherit' });
  if (result.status !== 0) process.exit(result.status ?? 1);
}
// Electron checks send real keys to a focused window: a click elsewhere while one runs fails the gate. A sticky desktop
// notice says so until the gate exits (pass or fail). No notify-send (Windows, headless): no notice.
function handsOff() {
  const shown = spawnSync('notify-send', ['--print-id', '--urgency=critical', '--app-name=P9', 'Hands off: P9 tests running',
    'A test window will pop up. Leave it in front, and do not click or type, until this notice closes.'], { encoding: 'utf8' });
  const id = Number.parseInt(shown.stdout, 10);
  if (Number.isSafeInteger(id)) process.on('exit', () => spawnSync('gdbus', ['call', '--session', '--dest', 'org.freedesktop.Notifications',
    '--object-path', '/org/freedesktop/Notifications', '--method', 'org.freedesktop.Notifications.CloseNotification', String(id)]));
}
async function gate() {
  if (['--all', '--phase4', '--phase5', '--phase6', '--phase7', '--phase8', '--phase9', '--phase10', '--phase11', '--phase12', '--phase16', '--phase17'].some((flag) => process.argv.includes(flag))) handsOff();
  if (['--all', '--phase4', '--phase5', '--phase6', '--phase7', '--phase8', '--phase9', '--phase10', '--phase11', '--phase12', '--phase16', '--phase17'].some((flag) => process.argv.includes(flag))) await duwopPins(root);
  if (process.argv.includes('--all')) {
    const spike = path.resolve(root, '../spikes/gate.py');
    run('python3', [spike, '--all']);
  }
  run(process.execPath, ['--test', 'test/diagnostics.test.mjs', 'test/files.test.mjs', 'test/save-faults.test.mjs', 'test/scanner.test.mjs', 'test/server.test.mjs', 'test/startup.test.mjs', 'test/inventory.test.mjs']);
  const files = await paths(root); // one walk for the scan and the inventory (licenses.mjs here writes nothing)
  await scan(root, files);
  console.log('PASS phase3 secret and private-path scan');
  run(process.execPath, ['scripts/licenses.mjs']);
  await mutationInventory(root, files);
  console.log('PASS phase3 mutation inventory: filesystem/process imports and mutation sites confined to enumerated reviewed modules; not an OS sandbox');
  console.log('PASS phase3 foundation code checks; run the project plan gate separately for review and Required threat-model acceptance');
  const phase6 = process.argv.includes('--all') || process.argv.includes('--phase6');
  const phase7 = process.argv.includes('--all') || process.argv.includes('--phase7');
  const phase8 = process.argv.includes('--all') || process.argv.includes('--phase8') || process.argv.includes('--phase15');
  // Phase 16 (Mission owned by P9): Mission's sections are checked by the mission (phase 5) and phone (phase 11) tests.
  const phase11 = process.argv.includes('--all') || process.argv.includes('--phase11') || process.argv.includes('--phase16') || process.argv.includes('--phase17');
  const phase10 = phase11 || process.argv.includes('--all') || process.argv.includes('--phase10');
  const phase9 = process.argv.includes('--all') || process.argv.includes('--phase9');
  const phase12 = process.argv.includes('--all') || process.argv.includes('--phase12');
  const phase13 = process.argv.includes('--all') || process.argv.includes('--phase13');
  const phase5 = phase6 || phase8 || phase9 || phase10 || phase12 || process.argv.includes('--phase5');
  if (phase5) run(process.execPath, ['--test', 'test/mission.test.mjs']);
  if (phase6) run(process.execPath, ['--test', '--test-concurrency=1', 'test/chat.test.mjs', 'test/acp-contract.test.mjs']);
  if (phase7) run(process.execPath, ['--test', '--test-concurrency=1', 'test/windows-process-tree.test.mjs']);
  if (phase5 || process.argv.includes('--phase4')) {
    run('pnpm', ['build']);
    run('pnpm', ['check']);
    run(process.execPath, ['--test', '--test-concurrency=1', 'test/desktop.test.mjs', 'test/duwop.test.mjs']);
  }
  if (phase8) {
    run('pnpm', ['build:dev']);
    // ponytail: --test-force-exit; something in the Electron/REH run keeps node's loop alive after every test passed (cause not found).
    run(process.execPath, ['--test', '--test-concurrency=1', '--test-force-exit', '--test-timeout=200000', 'test/dev.test.mjs']);
  }
  if (phase9) run(process.execPath, ['--test', '--test-concurrency=1', '--test-timeout=120000', 'test/session-durability.test.mjs', 'test/terminals-recovery.test.mjs']);
  if (phase10) run(process.execPath, ['--test', '--test-concurrency=1', '--test-timeout=180000', 'test/remote-auth.test.mjs', 'test/auth-races.test.mjs']);
  if (phase11) run(process.execPath, ['--test', '--test-concurrency=1', '--test-timeout=180000', 'test/phone.test.mjs', 'test/surface2.test.mjs']);
  if (phase12) {
    if (!phase8) run('pnpm', ['build:dev']);
    // auth-races already ran with phase 10 under --all.
    run(process.execPath, ['--test', '--test-concurrency=1', '--test-force-exit', '--test-timeout=240000', 'test/adversarial.test.mjs', ...(phase10 ? [] : ['test/auth-races.test.mjs'])]);
  }
  if (phase13) run(process.execPath, ['--test', '--test-concurrency=1', '--test-timeout=120000', 'test/release-state.test.mjs', 'test/anymouse.test.mjs', 'test/teh-devices.test.mjs', 'test/release-install.test.mjs', 'test/saved-workspace-window.test.mjs']);
}

export async function duwopPins(directory) {
  const { mismatches } = await checkComponentPins(directory);
  if (mismatches.length) throw new Error('duwop-pin-mismatch: ' + mismatches.map((m) => m.path ?? m).join(', '));
  console.log('PASS phase4 DUWOP: every unmodified vendor file matches its pinned sha256');
}

// Code that opens, writes, moves or removes a file, or starts a program.
const WRITES = /(?:node:fs|node:child_process|\b(?:open|writeFile|writeFileSync|rename|renameSync|unlink|unlinkSync|mkdir|appendFile|createWriteStream|copyFile|rm|truncate|symlink|link|chmod)\s*\(|\.write\s*\()/;
export async function mutationInventory(directory, files) {
  // Inventory filesystem/process access, including server's read-only recovery count.
  // side.mjs = the side panel's own side.open(slot, ...) and close (c12: a panel in the page, no filesystem; the page has no fs at all).
  // terminal.mjs = the xterm screen's write() and open() (draw and mount, Phase 17), no filesystem.
  // files = workspace replacement/recovery drafts; mission = registry script spawns (shell:false); main = daemon state; doctor = selected bundle, and teh's stageDaemon = the AppImage's daemon copied to ~/.local/share/p9 (AU4); installer = user unit.
  // mcp = registry and space edits through guardedSave, plus journalctl for the daemon log; mcp-relay = stdout only.
  // desktop remote (Server mode, row 50) = the forward's folder under XDG_RUNTIME_DIR (0700) with the server's desktop.json (0600), removed on close, and ssh with fixed argv (no shell here) for the forward, the server's credentials and its restart.
  // server move (Send to server, row 51) = a moving chat's history in <ownership>/moves (0700/0600, removed when settled; carried by the desktop over ssh, or by a signed-in page between linked machines), and on the receiving server the pieces there plus the transcript in ~/.claude/projects (a temp file, then rename).
  // editor install (D5, row 52) = editor-host's installEditorHost: the pinned REH into a temp folder in P9's folder, checked, then renamed into place (an old one renamed aside); install-editor = reads the installed product.json and calls it.
  // agent launchers (item 15, row 61) = deps.mjs removeLaunchers: deletes from P9's bin folder only a claude/codex launcher an older P9 wrote (its own first line), and placeTmux (row 60): the pinned tmux 3.8 there, written only after its SHA-256 matches (a temp file, then rename); it never runs sudo (install.sh and the wizard show the reason and ask).
  // desktop send files (item 23, row 59) = xfer.mjs's record of what was sent to each server, <profile>/xfer/<host>.json (0700/0600,
  // a temp file, then rename); the files themselves are written by the two daemons (apps/server/xfer.mjs, through packages/files).
  // server send files (item 23, row 59) = apps/server/xfer.mjs: a send's pieces in <ownership>/xfer/in-<id> (0700/0600, removed on commit
  // or abort, the folder swept at start), git ls-files with fixed argv (no shell, reads only); workspace writes only through packages/files.
  // pieces (item 23) = apps/server/pieces.mjs appends one checked piece (0600) to the staging file its caller names, xfer.mjs's above.
  // server update (item 14, row 62) = apps/server/update.mjs: the pushed or downloaded source archive in <ownership>/update/<id>.tar.gz
  // (0600, removed after unpacking, swept at start), its build log there, and the new checkout beside the running one (<root>.new-<id>,
  // tar and pnpm with fixed argv, no shell, swept at start); scripts/update-swap.mjs renames the two (old kept as <root>.previous, a new one
  // that does not start moved to <root>.failed-*) and writes <ownership>/update/result.json (a temp file, then rename). apps/desktop/server-update.mjs = git archive (fixed argv) into a
  // temp folder for the push, removed after.
  // service Node = scripts/service-node.mjs: in this user's systemd units that run this checkout, their drop-ins, and the unedited p9 command
  // and start script install.sh wrote, the path of a Node P9 downloaded becomes the pinned one's (a temp file, then rename; the old texts back if a write or
  // daemon-reload fails). bash runs install.sh --place-node, which downloads it from nodejs.org and checks its SHA-256; systemctl --user with fixed argv.
  // remote install (D15a, row 67) = apps/desktop/remote-install.mjs: ssh with fixed argv and BatchMode, no shell here; it writes nothing on
  // this machine itself (a checkout's git archive goes to ssh's stdin); slim-source.mjs, unpackaged, has bundle-daemon.mjs slimBundle build the
  // slim folder in the temp folder, which main.mjs removes after. On the remote: ~/p9 only when absent, then install.sh --headless.
  // ssh password login (rows 78, 79) = apps/desktop/ssh-login.mjs: ssh's control folder (XDG_RUNTIME_DIR or the temp folder, made 0700,
  // refused unless a real folder this user owns), and in it, for one login only, a random-named Unix socket (0600), the SSH_ASKPASS
  // helper (0700, P9's own Node and a fixed script, no password in it) and ssh's stderr log (0600), all three removed after; ssh with
  // fixed argv (host checked against HOST, no shell). The password goes window -> socket -> helper's stdout -> ssh, never a file, argument
  // or environment. makeKey: P9's own key in the profile's ssh folder (0700) by ssh-keygen with fixed argv; a half pair is removed
  // first. installKey: the checked p9-event-horizon public line on ssh's stdin, appended to the remote's authorized_keys only if absent.
  // No filesystem, matched only by their text: idle.mjs = its own open() counting a server's connections (row I1);
  // mission-fields.mjs = "link (" in a comment and in an error message.
  // idle stop = apps/server/idle-stop.mjs: reads only (openSync read-only, readSync of a transcript's last 256 KB, readdirSync,
  // statSync) the agent's own subagent transcripts under ~/.claude/projects; writes nothing, runs nothing.
  // keep-warm = apps/server/keep-warm.mjs: reads only (readdirSync, openSync read-only and readSync of a transcript's last 256 KB, for whether the chat has the one-hour cache); its settings are prefs rows.
  // what's new (D13) = apps/desktop/whats-new.mjs: p9-version.txt in the desktop's profile folder, holding P9's own package.json
  // version (nothing from the window); a lost write only shows the popup once more or not at all.
  // usage ping = apps/desktop/ping.mjs: p9-ping.json in the desktop's profile folder ({ on, id, last }, 0600, tmp + rename,
  // writes queued); the window sends only a boolean over a sender-checked IPC. A lost write only sends a ping a day early or asks again.
  // live Claude usage (row 42) = apps/server/claude-usage.mjs: starts one Claude Agent SDK query (the claude CLI, fixed options, cwd the
  // temp folder, no settings, hooks, plugins or MCP servers, no session kept, never a prompt) and writes nothing itself; a page's GET
  // /usage only marks that someone looks (no input reaches the query), and the answer is read for the 5 h and 7 d windows only.
  // phone rebuild (c18, row 64) = server.mjs's POST /rebuild: pnpm build (or P9_BUILD in tests) with fixed argv, no shell, in the checkout it serves, 10 minutes, one at a time; it writes only what the build writes (apps/web/dist).
  // phone Security settings (c18, row 66) = no new writes: the phone listener gets the desktop's POST /agent-lock and /file-protection (prefs rows) and /setup/settings (settings.json, .bak, temp + rename).
  // frame runtimes (item 19, row 65) = scripts/frame-runtimes.mjs, a build step: copies Mermaid's, TypeScript's and d3's browser builds and writes the React bundle into apps/web/dist/frame; nothing at run time.
  // delegate = fixed git status in the worker folder, no shell, hooks and fsmonitor disabled; repository clean filters may still run.
  // windows trimLog (0107bfa) = daemon.log beside P9's state folder (the Windows task's, Linux background mode's; none beside the unit's): copied to daemon.log.1, then truncated in place when over 5 MB; the desktop's p9-freeze.log in its profile folder the same way (main.mjs); fixed paths, never one a request names.
  // desktop rollback (AU5) = update-state.json in the profile folder and rollback.json's shown mark in P9's folder (a temp file, then rename); it starts nothing (main does).
  // files/win32 = the Windows form of the file guard's handle walk (index.mjs's writes, through NtCreateFile handles);
  // conpty = a terminal's input pipe (write), no filesystem; installer.nsh = runs install-windows.ps1 on install and
  // PowerShell to stop and remove the task, and a real uninstall removes %LOCALAPPDATA%\P9\daemon and launcher (matched only by "open (" in a comment). Dev and build scripts, never in the
  // app: bundle-daemon = the daemon bundles into the packaging folder package-windows gives it; hot-reload-check = one probe file in apps/web/dist and a temp profile, both removed;
  // updater = checks that resources/app-update.yml exists (electron-updater writes only its own download cache);
  // package-linux = the AppImage's packaging folder, as package-windows; merge-latest = the one latest.yml CI uploads (its output file); mem-guard = reads /proc/meminfo; p9 = starts Electron (reads only); with-tmp = a temp folder for the tests, removed; tmp-per-file (O77) = one temp folder per test file process, removed when it exits. launch-diag (O58 diagnostic, tests only) = loaded beside tmp-per-file; only when a test's Electron launch fails it runs ls -la /tmp/.X11-unix and xdpyinfo (fixed arguments, no shell, 5 s) and connects once to the display's X socket; it writes no file.
  // bare-machine (CI and by hand, never in the app) = docker only: builds the p9-bare and p9-bare-apt-file images, starts the privileged p9-bare (or p9-bare-appimage) container, replacing one of that name, and --rm containers for the static tmux build and its check; inside them it apt-installs packages, installs P9 from a tar of the git-tracked files, calls the wizard's routes and runs each launcher's --version (node:child_process, inside the container). The image's p9 user has passwordless sudo (inside the container only). On the host it writes only /tmp/p9-bare-before.txt, -desktop.txt (Ubuntu's Desktop manifest, downloaded) and -install.log, and in the DIR it is given tmux's release tarball (SHA-256 checked before use), tmux, tmux.versions, tmux.sha256; never the checkout or the host's P9.
  // F9 split (0.1.9): setup-routes = server.mjs's setup wizard routes, moved out of createListener with the same accesses as before (wizard folders and files, agent launchers, the agents fetch).
  // F9 split (0.1.9), desktop: pet-files, served-pages, pets-ipc, dev-ipc, workspace-change = main.mjs's pet folder reads and installs, build-asset reads, pet IPCs, Dev Focus IPCs and Setup's Change the folder (reads the unit file, realpath and stat; its writes are the service scripts main passes in), moved out of main.mjs with the same accesses as before.
  // Before F10 and O12 (0.1.9), desktop: installed-offer = main.mjs's Use the installed P9 offer, moved out of main.mjs with the same accesses as before (mkdir of P9's folder and writeFile of keep-my-setup.json, through the calls main hands it).
  // Before F10 and O12 (0.1.9), desktop: local-service = main.mjs's wake() and Restart/Repair, moved out of main.mjs with the same accesses as before (a stat of install-windows.ps1; the rest through the calls main hands it).
  // /next drift checks (UI migration phase 2) = scripts/check-component-pins.mjs and check-next-drift.mjs: build-time checks that only read files (readFile, readdir); they write nothing.
  // N1 (0.1.9): projects = P9's own folder per project under <ownership>/projects (project.json and instructions.md by temp file and rename, added files by O_EXCL then link, the folder removed on delete) and one createDirectory for "new folder somewhere else"; never a write in a work folder.
  // Worker folders (0.1.9 K1, SECURITY.md "Worker folders") = apps/server/worker-folders.mjs: under <ownership>/sprints only: a clone made in a temp folder then renamed, git worktree add/remove and branch -D in that clone, a ready marker per worker, rm of only its own workers/ready/clone; runs git (fixed arguments, no shell) and the owner's setup command (shell, the allow-list environment, 15 min, as a process tree of process-tree.mjs launchTree, stopped whole by endTree at the cap) in a new worker folder; reads git facts in the owner's folder; opens no socket.
  // Sprint files (0.1.9 D1 D3 D4, SECURITY.md "Sprint files") = apps/server/sprint-files.mjs: under <ownership>/sprints/<lead id>/ only, seven fixed names (plan, rules, roles.json, role files, work files, notes), a link refused, each written whole by temp file and rename (0600, folders 0700); reads them; runs nothing, opens no socket.
  // No local paths (0.1.9, CI and pre-push, never in the app): no-local-paths = runs git log and git diff (reads only) and reads the PR body file it is given.
  // live Codex usage (0.1.9, SECURITY.md "Plan usage reads") = apps/server/codex-usage.mjs: starts the bundled Codex's app-server (fixed arguments, no shell, the allow-list environment, cwd the temp folder), sends it one fixed read of the account's rate limits over stdio and ends it; it opens and writes no file.
  // provider profiles (0.1.9 O48, SECURITY.md "Provider profiles") = apps/server/profiles.mjs: writes one file, profiles.json beside the ledger (mode 600, create-then-rename), and runs the profile's own key command at a chat start (no shell, the allow-list environment, 10 s); it opens no socket.
  // Sprint from a folder with no remote (0.1.9 daemon-3, SECURITY.md "Sprint from a folder with no remote") = apps/server/folder-copy.mjs: under <ownership>/sprints/<id>/ only it makes the copy (git init, the tracked files read through packages/files openSafe, one commit), copy-record.json, apply-result.json (temp file then rename, 0600) and the apply record (backups and staged blobs, 0700); the owner's folder is written only on the owner's yes, through packages/files replaceFile/removeFile, never directly; runs git (fixed arguments, no shell); opens no socket.
  // Sprint scripts (0.1.9 S19, SECURITY.md "Sprint scripts") = apps/server/sprint-hooks.mjs: runs the commands the owner approved at Start, and after Start (S20) the rows the owner approved or, with "Allow additional scripts" on, every row in hooks.json (split on spaces, no shell, the allow-list environment, cwd the sprint folder, the sprint's state on stdin, ended after 60 s when blocking and 5 min otherwise); on request (S18, "Run now") it runs one of those approved commands the same way. It writes no file itself: each run's one line goes to hooks.log and a script row (S18, "The library") to hooks.json through sprint-files.mjs's guarded save; the library is a row of the ledger's prefs table through chat.mjs. It opens no socket.
  // shot (O146, 0.1.9; by hand, never in the app) = scripts/shot.mjs writes only PNGs and one HTML page into a dated folder under P9_SHOT_OUT (default <tmp>/p9-shots), and reads only the --list JSON it is given; its browser sends GET and HEAD only and its session cookie is never written.
  // green check (0.1.9, CI-side, never in the app) = scripts/green-check.mjs: runs only gh api GET reads (one route argument, no method or field flags, no shell) and reads the plan file it is given; it writes nothing.
  // Shell edits (0.1.9 MC-15) = apps/server/shell-edits.mjs: a private git folder per snapshot in the temp folder (HEAD, a constant config, a copy of the repo's index and info/exclude), removed after it; O241: a .git file (linked worktree, submodule) is read as one checked line, and so are the pointed folder's gitdir and commondir files; runs git (fixed arguments, no shell, the env names fixed, no repo config read), whose add writes objects only into a private store in the temp folder (made at the turn's start, removed at its end), the repo's .git/objects read as an alternate; nothing of the repo is written; opens no socket.
  // usage history (0.1.9 O244 (b), SECURITY.md "Plan usage reads") = apps/server/usage-history.mjs: writes one SQLite database in WAL mode, usage-limits.db (with -wal and -shm) beside the ledger (a row per provider and window, the percent, reset, projection and pace; no account id), never waited on (busy_timeout 0); it starts no usage read of its own. Its open( is its own function.
  // live AGY usage (0.1.9 O223) = apps/server/agy-usage.mjs: runs the owner's agy (BINARY.agy, no shell) with the fixed arguments -p /usage --output-format json, cwd the temp folder, child env, 15 s timeout; reads only its stdout as JSON and writes nothing.
  // macro preview socket (SECURITY.md "Macros" S9) = apps/server/preview-sock.mjs: removes a stale pv.sock and listens on it in the daemon's state folder, mode 0600; it writes no other file and reads only /proc/net/tcp (the proxy's owner check). It connects only to pv.sock and to a saved macro's loopback preview address.
  // web page proxy (SECURITY.md "Web pages") = apps/desktop/web-proxy.mjs: listens on 127.0.0.1 at a random port, for one web tab; looks up the names its page asks for and connects only to a public address among the answers, never to this computer or its networks. It opens and writes no file and runs nothing.
  // quick checks (CI-side, by hand before a push, never in the app) = scripts/check-quick.mjs: CI's quick job and pnpm check:quick run it: fixed commands one after another (no shell, except pnpm on Windows) and writes nothing itself.
  // p9 doctor (on the person's command, never in the app) = scripts/doctor.mjs: reads the service, its logs and state; runs systemctl, schtasks and tasklist (execFile, fixed arguments, no shell), the restart/repair/rollback fixes only after a y/n or --yes; writes only its own report to a new temp folder (0600) for an agent to read.
  // shard timings (by hand, never in the app) = scripts/refresh-timings.mjs: runs gh run list/view/download (fixed arguments, no shell) into a temp folder it removes, and writes only test/timings.json.
  // retry once (CI-side, never in the app) = scripts/retry-once.mjs: runs the test command it is given (no shell) at most twice, the second time on only the files that failed or ended without their summary, whole; writes nothing but appends the passed-on-retry lines to GITHUB_STEP_SUMMARY; it reads the runs' stderr and checks that its file arguments exist.
  // test in order (CI-side, never in the app) = scripts/test-in-order.mjs: starts the test files it is given, one Node process each through node:test's run() (no shell), and loads the reporters named on its command line; writes only their report to stdout and stderr
  // Switch branch (SECURITY.md § Git actions) = apps/server/git-switch.mjs: git fetch, switch and config in a linked checkout, through git-actions.mjs's own runner, on the person's click; its own file calls are realpath and stat, and it writes no file itself.
  // git actions (SECURITY.md § Git actions) = apps/server/git-actions.mjs: runs git (execFile, no shell) in a chat's own folder's repository on the person's click, plus passive status reads with hooks, fsmonitor and transports off and the status run on a frozen allowlisted config copy; it writes only a private index copy, the commit message file and that read's stand-in folder (config file and links to the real folders) in the repository's git folder, removed after (git and the repository's hooks write the rest, as in a terminal).
  // clickable paths (F10 b, SECURITY.md) = apps/server/path-links.mjs: realpath and stat only, on the paths a reply names, kept only where the chat's own reads reach; it writes nothing and runs nothing.
  // dropped folder (desktop, a folder dropped on a chat) = apps/desktop/dropped-folder.mjs: one stat( of the absolute path the drop gave, to say whether it is a folder; it reads nothing inside it and writes nothing.
  // memory guard = apps/server/memory-guard.mjs: reads p9.slice's memory files under /sys/fs/cgroup (readFile); writes only an amount to memory.reclaim of that slice or of a chat's scope in it (open of the existing file, write-only), so the kernel drops its file cache or swaps an idle chat's memory; reads /proc/meminfo and /proc/pressure/memory.
  // memory limit = apps/server/memory-limit.mjs: reads and replaces one file, this user's p9.slice (a new file beside it, mode 0600, then rename), and runs systemctl --user daemon-reload and an empty systemd-run scope in p9.slice (execFile, no shell) so systemd applies it.
  // stop command = apps/server/chat-command.mjs: reads a chat scope's cgroup.procs and those programs' /proc entries; on the user's click it signals the one command they were shown, matched by pid and start time, and what it started. It writes nothing.
  // P9's own programs (Windows, macOS) = apps/server/own-programs.mjs: lists the machine's programs with their memory (Windows: two ntdll queries and OpenProcess for query only, through node:ffi, no program started; macOS: /bin/ps and /usr/bin/vm_stat, execFile, fixed arguments, no shell) and keeps the sums; on the user's Stop command it signals through chat-command.mjs. It writes nothing.
  // chat notes (SECURITY.md § Chat notes) = apps/server/chat-notes.mjs: under projects/notes/ in the state folder only: mkdir of a chat's folder (0700), the empty outline and the earlier copy (a new file, mode 0600, then rename), and rm of a deleted chat's folder and copy; every read refuses a link; runs nothing.
  // project pages (SECURITY.md § Project memory) = apps/server/project-pages.mjs: in the projects folder of the state folder only: AGENTS.md and learned.md of the folder itself and of each project's (a new file, mode 0600, then rename: chat-notes.mjs's place), each folder checked to be a real one first; lstat and readFile of its own page before it; an lstat of AGENTS.md and CLAUDE.md in a project's work folder, to name the one there; runs nothing.
  // earlier chats (SECURITY.md § Earlier chats) = apps/server/old-chats.mjs: in a worker, readdir, stat and read-only opens of ~/.claude/projects and ~/.codex/sessions (and its session_index.jsonl), and readdir and existsSync of the folders those chats worked in; it writes nothing and runs nothing. apps/server/import-chats.mjs: realpathSync of a chat's folder only; what it writes is rows in P9's own database.
  // black box = apps/server/events.cjs: appends one JSON line per event to p9-events.jsonl in the profile or state folder (mkdir of that folder, rename to .1 over its size cap), reads it back and lists the crash dumps folder; run alone (`gone`) by the Linux unit's ExecStopPost and windows-host.ps1 after the daemon ends, it appends one line the same way; runs nothing, opens no socket. apps/desktop/start.cjs = the desktop's first module: starts Electron's crash reporter (no upload), records through events.cjs, and on an import crash counts a failed start in update-state.json through apps/desktop/rollback.mjs.
  // heartbeat = apps/server/heartbeat.mjs: reads the chat scopes' memory.current and cpu.stat under p9.slice (readFile only) and the process's own memory and CPU; writes only through the black box's record it is given; runs nothing.
  // system trash (Linux deletes) = packages/files/trash.mjs: mkdir of the trash folders (owner-only; a drive's .Trash-<uid> is used only when it is a real folder of this user), a create-only open of info/<name>.trashinfo and its unlink when the move fails; the item itself moves by the caller's checked rename.
  // fold checkpoints = apps/server/checkpoint.mjs: readFileSync of the source file it is given (to hash it); it writes only rows of one table, checkpoints, through the SQLite handle it is given, and no file.
  // skills (SECURITY.md § Skills) = apps/server/skills.mjs: lstat, readdir and readFile of the folder or .md file the user named on the desktop, and of P9's own skills folders; it writes only under those folders (mkdir owner-only, a copy into a new .p9-new-<uuid> folder, its rename to the skill's checked name, and rm of a staged copy or a skill folder by its checked name); runs nothing.
  // /next themes (by hand, never in the app) = scripts/next-themes.mjs: reads the pinned DUWOP CSS files and writes only apps/web/src/styles/next-themes.css.
  // code-block copy (browser) = apps/web/src/components/ui/code-block.tsx: navigator.clipboard.write of the block's own text and its coloured copy; it touches no file.
  // kept boxes (browser) = apps/web/src/next/kept-drafts.mjs: indexedDB.open of this browser's own p9-next-drafts store; it keeps each chat's unsent box there and touches no file.
  // Capcom evals (by hand on the host, never in the app) = scripts/capcom-evals.mjs: runs claude -p with the shipped prompts and fixed arguments (execFile, no shell), reads only its stdout and writes nothing.
  // Perf benchmarks (by hand, never in the app) = scripts/bench/server.mjs, scripts/bench/browser.mjs, scripts/bench/phone-lte.mjs: copy or seed a ledger in a temp dir, run local timings, and write optional JSON metrics to P9_BENCH_OUT.
  // the daemon's client = apps/server/daemon-client.mjs: requests over a daemon's own Unix socket or pipe only (this machine's, or another's that ssh forwarded here), and reads that state folder's desktop.json; it writes nothing.
  // small Temporary P9's folder = apps/desktop/slim-source.mjs: stat of the packaged daemon folder, or bundle-daemon.mjs's build into the app's temp folder.
  // this machine's tailscale = apps/server/tailnet.mjs: the one place P9 runs it (execFile, no shell, the allow-list environment, 3 or 15 s; on a Mac with no such command, the program inside Tailscale's app, with TAILSCALE_BE_CLI=1), reads what it prints and writes nothing. Its one socket: an https call to another P9, at the address tailscale gives for a name this system's DNS does not know (tailnetFetch, the certificate checked against the name). Its callers' arguments: status --json (the machine list and that address; with --peers=false for address.mjs); serve status --json; and, for address.mjs on the desktop's switch only, serve --bg --https=<port> http://127.0.0.1:<port> and serve --https=<port> --set-path=/ off.
  // private https address (SECURITY.md § Phase 10 remote access) = apps/server/address.mjs: listens on 127.0.0.1 only (the phone listener, and a probe closed at once), connects to this machine's own tailnet address to see whether a port is taken (1 s, nothing sent), and writes one prefs row; no file.
  // link over ssh (SECURITY.md "Linking over ssh") = apps/server/link-over-ssh.mjs: ssh with fixed arguments through apps/desktop/remote.mjs, remote-windows.mjs, ssh-login.mjs and remote-install.mjs (execFile, no shell here), and a stat for NOTICES.md; the forward's files go in ssh's control folder. It writes no file itself, and what it changes on the other machine is what those modules do.
  // one approval for all machines (SECURITY.md "One approval for all your machines") = apps/server/link-group.mjs: rows in the ledger only; it opens no file, runs nothing, and its calls to other machines go through machine-links.mjs.
  // a P9 on Windows over ssh = apps/desktop/remote-windows.mjs: one ssh per connection with fixed arguments (no shell here), which starts P9's own scheduled task there or copies to its named pipe; here it listens on a socket (Windows: a pipe) in the caller's owner-only folder and writes that folder's desktop.json, 0600. Both go when it closes.
  // Mac app update = apps/desktop/mac-swap.mjs: unpacks a downloaded zip with ditto into the folder it is given (emptied first) and checks its signature with codesign (execFile, fixed arguments, no shell); then one detached /bin/sh with a fixed script, its paths passed as arguments, waits for P9 to quit, renames the running .app to the kept copy and the new one into its place, puts the old one back if that fails, and opens P9. It never touches a quarantine mark.
  // Mac test app (GitHub's Macs, or by hand; never in the app) = scripts/mac-proof/build.mjs, scripts/mac-proof/app/main.mjs, scripts/mac-proof/app/job.mjs: builds in a temp folder and copies a .dmg to dist/mac-proof; the app writes its report and one downloaded file in its own data folder, and one LaunchAgent plist and one Keychain test item it removes; it runs xattr, codesign, security and launchctl with fixed arguments (no shell) and reports only whether a login could be read, never the login.
  // whether P9 may start git = apps/server/git-program.mjs: runs git with its caller's arguments and environment (execFile, no shell), and on a Mac first xcode-select -p (fixed arguments, 5 s), so Apple's stand-in for git is never started; stat and access only, it writes nothing.
  // Mac window = apps/desktop/mac.mjs: opens the update swap's log for appending in P9's data folder and removes there the app a rollback took out; runs nothing itself.
  // A Mac's background service = apps/server/launchd.mjs: writes this user's com.judgebreddd.p9 LaunchAgent plist and its log, makes the .p9 and default workspace folders, and runs launchctl (print, bootout, enable, bootstrap, kickstart on that one label) and the login shell once for its PATH; uninstall-service.mjs removes the plist.
  // A Mac's file calls = packages/files/darwin.mjs, as win32.mjs: index.mjs's own opens, renames and removals, made through macOS's libc relative to an already open folder.
  // Mac packaging = scripts/package-mac.mjs, as package-linux; scripts/mac-pack.mjs runs its electron-builder (no shell), again after a failed eject, once it has removed what that attempt added to dist/mac and ejected its image. Mac check (GitHub's Macs only, refuses elsewhere) = scripts/mac-check.mjs: installs the .dmg in /Applications, starts an sshd on 127.0.0.1 with keys it makes, adds one host to ~/.ssh/config, runs the app with its own daemon and editor and against a stand-in remote, and takes the service out again.
  // Editor in the installers = scripts/carry-editor.mjs: the pinned download and its notice into .build. Windows editor check (GitHub's Windows only, refuses elsewhere) = scripts/windows-editor-check.mjs: runs the installed app and its editor behind a firewall rule it adds and removes.
  // Update all linked machines (SECURITY.md) = apps/server/fleet-engine.mjs: git status and git log (reads only) of the checkout P9 runs from (execFile, no shell) and existsSync; it writes nothing. apps/server/windows-update.mjs: in <ownership>/update only, the release's installer (0600, its SHA-512 checked against that release's latest.yml, an old one removed) and windows-install.json; then starts that installer through windows-host.ps1 (spawn, fixed arguments, no shell).
  // learning from earlier chats (SECURITY.md § Earlier chats, "Learning from them") = apps/server/seed-memory.mjs: mkdtemp of an empty folder in the temp folder for one read, and rm of that folder after it; the agent is started by chat.mjs's writeOnce.
  // Files of another machine, desktop: found-copies = main.mjs's copies of files a reply links on the SSH server or a linked machine, moved out of main.mjs: writes and deletes only in this app's own opened folder (<userData>/opened), and stats the copies there. Runs nothing.
  const allowed = new Set(['apps/server/git-program.mjs', 'apps/server/old-chats.mjs', 'apps/server/seed-memory.mjs', 'apps/server/import-chats.mjs', 'apps/server/chat-notes.mjs', 'apps/server/project-pages.mjs', 'apps/server/fleet-engine.mjs', 'apps/server/windows-update.mjs', 'apps/server/git-switch.mjs', 'apps/server/own-programs.mjs', 'apps/server/memory-limit.mjs', 'apps/server/chat-command.mjs', 'packages/files/darwin.mjs', 'apps/server/launchd.mjs', 'apps/desktop/mac-swap.mjs', 'apps/desktop/mac.mjs', 'scripts/package-mac.mjs', 'scripts/carry-editor.mjs', 'scripts/windows-editor-check.mjs', 'scripts/mac-pack.mjs', 'scripts/mac-check.mjs', 'scripts/mac-proof/build.mjs', 'scripts/mac-proof/app/main.mjs', 'scripts/mac-proof/app/job.mjs', 'apps/desktop/remote-windows.mjs', 'apps/server/link-over-ssh.mjs', 'apps/server/link-group.mjs', 'apps/server/daemon-client.mjs', 'apps/desktop/slim-source.mjs', 'scripts/bench/server.mjs', 'scripts/bench/browser.mjs', 'scripts/bench/phone-lte.mjs', 'scripts/capcom-evals.mjs', 'scripts/next-themes.mjs', 'apps/web/src/components/ui/code-block.tsx', 'apps/web/src/next/kept-drafts.mjs', 'apps/server/skills.mjs', 'apps/server/checkpoint.mjs', 'apps/server/events.cjs', 'apps/server/heartbeat.mjs', 'apps/desktop/start.cjs', 'apps/server/memory-guard.mjs', 'apps/desktop/dropped-folder.mjs', 'scripts/retry-once.mjs', 'apps/server/path-links.mjs', 'apps/server/git-actions.mjs', 'apps/server/preview-sock.mjs', 'apps/desktop/web-proxy.mjs', 'apps/server/agy-usage.mjs', 'apps/desktop/workspace-change.mjs', 'apps/desktop/installed-offer.mjs', 'apps/desktop/local-service.mjs', 'apps/desktop/found-copies.mjs', 'apps/server/usage-history.mjs', 'apps/server/shell-edits.mjs', 'apps/server/sprint-hooks.mjs', 'apps/server/profiles.mjs', 'apps/server/folder-copy.mjs', 'apps/server/worker-folders.mjs', 'apps/server/sprint-files.mjs', 'apps/server/codex-usage.mjs', 'scripts/no-local-paths.mjs', 'packages/files/index.mjs', 'apps/server/projects.mjs', 'apps/server/macros.mjs', 'packages/files/win32.mjs', 'packages/files/trash.mjs', 'apps/server/windows.mjs', 'apps/server/conpty.mjs', 'scripts/installer.nsh', 'scripts/bundle-daemon.mjs', 'scripts/hot-reload-check.mjs', 'scripts/mem-guard.mjs', 'scripts/p9.mjs', 'scripts/with-tmp.mjs', 'scripts/tmp-per-file.mjs', 'scripts/launch-diag.mjs', 'scripts/bare-machine.sh','apps/web/src/terminal.mjs', 'apps/server/main.mjs', 'apps/server/server.mjs', 'apps/server/mission.mjs', 'apps/server/mcp.mjs', 'apps/server/mcp-relay.mjs', 'apps/server/limits.mjs', 'apps/server/chat.mjs', 'apps/server/process-tree.mjs', 'apps/server/terminals.mjs', 'apps/server/ledger.mjs', 'scripts/teh.mjs', 'scripts/install-service.mjs', 'scripts/install.sh', 'scripts/uninstall-service.mjs', 'scripts/rollback.mjs', 'scripts/install-windows.ps1', 'scripts/windows-host.ps1', 'scripts/extract-node-windows.ps1', 'scripts/package-windows.mjs', 'scripts/package-linux.mjs', 'scripts/merge-latest.mjs', 'scripts/scan.mjs', 'scripts/gate.mjs', 'scripts/frame-runtimes.mjs', 'scripts/licenses.mjs', 'apps/desktop/main.mjs', 'apps/desktop/updater.mjs', 'apps/desktop/rollback.mjs', 'apps/desktop/editor-host.mjs', 'scripts/install-editor.mjs', 'apps/desktop/remote.mjs', 'apps/desktop/xfer.mjs', 'apps/server/move.mjs', 'apps/server/deps.mjs', 'apps/server/xfer.mjs', 'apps/server/pieces.mjs', 'apps/server/update.mjs', 'scripts/update-swap.mjs', 'scripts/service-node.mjs', 'apps/server/holders.mjs', 'scripts/chat-holder.mjs', 'apps/desktop/server-update.mjs', 'apps/desktop/whats-new.mjs', 'apps/desktop/ping.mjs', 'apps/server/claude-usage.mjs', 'apps/desktop/remote-install.mjs', 'apps/desktop/ssh-login.mjs', 'apps/server/idle.mjs', 'apps/server/idle-stop.mjs', 'apps/server/keep-warm.mjs', 'apps/server/mission-fields.mjs', 'apps/server/delegate.mjs', 'apps/server/memory.mjs', 'apps/server/telemetry.mjs', 'apps/dev/client.js', 'apps/web/src/helpers.mjs', 'apps/web/public/sw.js', 'apps/web/src/side.mjs', 'apps/server/setup-routes.mjs', 'apps/desktop/pet-files.mjs', 'apps/desktop/served-pages.mjs', 'apps/desktop/pets-ipc.mjs', 'apps/desktop/dev-ipc.mjs', 'scripts/shot.mjs', 'scripts/green-check.mjs', 'scripts/check-component-pins.mjs', 'scripts/check-next-drift.mjs', 'scripts/check-quick.mjs', 'scripts/refresh-timings.mjs', 'scripts/test-in-order.mjs', 'scripts/doctor.mjs', 'apps/server/tailnet.mjs', 'apps/server/address.mjs']);
  const sourceExtensions = new Set(['.sh', '.js', '.cjs', '.mjs', '.ps1', '.nsh', '.ts', '.tsx', '.astro', '.html']);
  const dataExtensions = new Set(['.md', '.json', '.yaml', '.yml', '.css', '.svg', '.webmanifest']);
  const specialFiles = new Set(['LICENSE', '.publish', '.publishignore', '.gitignore', '.gitattributes', '.gitleaksignore', '.githooks/pre-commit', '.githooks/pre-push']);
  const problems = [];
  for (const file of files ?? await paths(directory)) {
    const relative = path.relative(directory, file);
    const extension = path.extname(file);
    if (!sourceExtensions.has(extension)) {
      if (dataExtensions.has(extension) || specialFiles.has(relative)) continue;
      // Release images (README, icons) are binary and live only in docs/brand/, plus the phone's icon and the top bar's mark
      // in apps/web/public/ and the bundled default pet's sheet.
      if ((relative.startsWith('docs/brand/') || relative === 'apps/web/public/p9-icon.png' || relative === 'apps/web/public/p9-touch-icon.png' || relative === 'apps/web/public/p9-mark.png' || relative === 'apps/desktop/pets/skipper/spritesheet.png') && ['.png', '.jpg', '.ico', '.gif'].includes(extension)) continue;
      // The space art behind the left bar: two pictures the web build bundles.
      if (['apps/web/src/next/gold-threads.webp', 'apps/web/src/next/gold-threads-glow.webp'].includes(relative)) continue;
      // The PR code size report reads committed blobs with Git and writes the report to stdout.
      if (relative === 'scripts/count-code.py') continue;
      // The stands-alone check's baseline, plain rows of counts (data).
      if (relative === 'scripts/stands-alone-baseline.txt') continue;
      // pnpm patches to a dependency (pnpm-workspace.yaml patchedDependencies): a diff read at install, reviewed in its PR.
      if (relative.startsWith('patches/') && extension === '.patch') continue;
      problems.push(`unsupported-source-extension: ${relative}: scripts/gate.mjs cannot read this kind of file; name it there, saying what it is, once a person has reviewed it`);
      continue;
    }
    if (relative.startsWith('test/')) continue;
    const source = await readFile(file, 'utf8');
    if (WRITES.test(source)
        && !allowed.has(relative)) {
      const at = source.split('\n').flatMap((line, i) => (WRITES.test(line) ? [i + 1] : []));
      problems.push(`unreviewed-write-module: ${relative}, ${at.length ? 'line ' + at.join(', ') : 'a call over two lines'}: take the file access or program start out, or have a person review it, then add\n`
        + `  '${relative}', to the allowed set in scripts/gate.mjs, with a comment there saying what it writes and runs`);
    }
  }
  if (problems.length) throw new Error(problems.join('\n'));
}

if (process.argv[1] === fileURLToPath(import.meta.url)) await gate();
