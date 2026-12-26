// Item 15 (v0.1.6 c13; threat model rows 60, 61): what P9 needs on this machine, at install and at every update.
// The agents' own programs (Claude Code, Codex, agy) are the user's to install; P9 names each missing one.
// What P9 cannot carry is a system package; dependencies() names each missing one, why P9 needs it, and the one command
// that installs it, which needs the admin password. install.sh prints that list before it asks; the wizard shows it.
import { readFile, readdir, rename, stat, writeFile, mkdir, access, unlink } from 'node:fs/promises';
import { execFile } from 'node:child_process';
import { constants, realpathSync } from 'node:fs';
import { createHash } from 'node:crypto';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { windowsStateRoot } from './windows.mjs';
import { AGENT_IDS, BINARY, CLI, NAME, WHY } from './agents.mjs';

export const AGENTS = AGENT_IDS; // CAT-1: the catalog's agents
// P9's bin folder: the user's own, never on a system path.
export const binFolder = (platform = process.platform, env = process.env, home = os.homedir()) =>
  platform === 'win32' ? path.join(windowsStateRoot(env, home), 'bin') : path.join(home, '.local', 'share', 'p9', 'bin');

const executable = (file) => stat(file).then((info) => info.isFile(), () => false);

// Before 0.2.0 P9 wrote a launcher per agent into its bin folder, pointing at the CLI it shipped. It ships none now,
// so each launcher P9 wrote (its own first lines, nothing the user put there) is removed at every start.
export async function removeLaunchers({ platform = process.platform, bin = binFolder(platform) } = {}) {
  const removed = [];
  for (const agent of AGENTS) for (const name of [agent, agent + '.cmd']) {
    const file = path.join(bin, name), text = await readFile(file, 'utf8').catch(() => '');
    if (text.startsWith('#!/bin/sh\n# Written by P9 (item 15)') || (name.endsWith('.cmd') && /^@".*node(\.exe)?" ".*(claude-agent-acp|codex)[^"]*"/i.test(text))) {
      await unlink(file).catch(() => {}); removed.push(name);
    }
  }
  return removed;
}

// Bundle first for tmux (threat model row 60): a static tmux 3.8, built in CI from tmux's pinned tarball
// (bare-machine.sh tmux) and published as the pre-release deps-tmux-3.8, goes into P9's bin folder with no admin
// password. Pinned to these SHA-256 values; a download that fails or does not match places nothing, and install.sh asks
// for the distro's tmux as before. from: a copy on disk instead of the download (the AppImage carries one, K7), checked
// against the same SHA-256. Returns 'placed' or why not.
export const TMUX_SHA256 = {
  x64: '8003e4b0d5447fd695070fe26e8c7aa460a4731f84d1cb024bf126ba5c77fc03',
  arm64: '656c14ed1c4adac6ec792c8e4ce12441c5a1a832fcf5d7cbfbd672b751c65649',
};
export const TMUX_URL = 'https://github.com/JudgeBreddd/P9/releases/download/deps-tmux-3.8/tmux-linux-';
export async function placeTmux({ arch = process.arch, bin = binFolder('linux'), get = fetch, sums = TMUX_SHA256, from } = {}) {
  const sum = sums[arch];
  if (!sum) return 'no-build';
  const bytes = from ? await readFile(from).catch(() => null) : await get(TMUX_URL + arch, { signal: AbortSignal.timeout(120_000) })
    .then(async (response) => response.ok ? Buffer.from(await response.arrayBuffer()) : null, () => null);
  if (!bytes) return from ? 'copy-missing' : 'download-failed';
  if (createHash('sha256').update(bytes).digest('hex') !== sum) return 'checksum-mismatch';
  await mkdir(bin, { recursive: true, mode: 0o700 });
  const file = path.join(bin, 'tmux');
  await writeFile(file + '.tmp', bytes, { mode: 0o755 });
  await rename(file + '.tmp', file);
  return 'placed';
}

// A program on PATH, in ~/.local/bin (where Claude's own installer puts it) or in P9's bin folder: its full path, or null.
export async function locate(name, { platform = process.platform, env = process.env, home = os.homedir(), exts: only } = {}) {
  const folders = [...(env.PATH ?? env.Path ?? '').split(platform === 'win32' ? ';' : ':'), path.join(home, '.local', 'bin'), binFolder(platform, env, home)].filter(Boolean);
  const exts = platform === 'win32' ? only ?? ['.exe', '.cmd', '.ps1'] : [''];
  for (const folder of folders) for (const ext of exts) if (await executable(path.join(folder, name + ext))) return path.join(folder, name + ext);
  return null;
}
export const found = async (name, options) => Boolean(await locate(name, options));

// A version's numbers, so 0.177.10 sorts after 0.177.4.
const numbers = (version) => version.split('.').map(Number);
export const NODE_FIXED = '26.15.1'; // the first Node 26 without CVE-2026-143945 (p9 doctor and scripts/service-node.mjs name an older one)
export const older = (version, min) => {
  const [a, b] = [numbers(version), numbers(min)];
  for (let i = 0; i < Math.max(a.length, b.length); i++) if ((a[i] ?? 0) !== (b[i] ?? 0)) return (a[i] ?? 0) < (b[i] ?? 0);
  return false;
};
// What `<program> --version` says, as its first x.y.z: "2.1.357 (Claude Code)", "codex-cli 0.180.0". Kept per path and
// change time, so a chat start runs it only after the program changed (an update replaces the file).
const versions = new Map();
export async function versionOf(file, { platform = process.platform, run = execFile } = {}) {
  const at = await stat(file).then((info) => info.mtimeMs + ':' + info.size + ':' + info.ino, () => null);
  if (versions.get(file)?.at === at && at) return versions.get(file).version;
  // A .cmd (npm's shim on Windows) runs only through cmd.exe.
  const shell = platform === 'win32' && /\.cmd$/i.test(file);
  const out = await new Promise((resolve) => run(shell ? `"${file}"` : file, ['--version'], { timeout: 15000, windowsHide: true, shell, env: childEnvLite() },
    (error, stdout) => resolve(error ? '' : String(stdout))));
  const version = out.match(/\d+\.\d+\.\d+/)?.[0] ?? null;
  if (at && version) versions.set(file, { at, version });
  return version;
}
// HOME and PATH, and the person's own off switch for agy's background updater: a version check needs no more (deps.mjs cannot import child-env.mjs, which imports this file).
const childEnvLite = () => Object.fromEntries(['HOME', 'PATH', 'Path', 'USERPROFILE', 'SystemRoot', 'APPDATA', 'LOCALAPPDATA', 'TEMP', 'TMP',
  'AGY_CLI_DISABLE_AUTO_UPDATE'].filter((k) => process.env[k] !== undefined).map((k) => [k, process.env[k]]));

// The program an agent's chat runs: the user's own, at the catalog's oldest working version (if it names one) or newer.
// { path, version } when it can run; else { error, message }, the message naming the official install or update command.
export async function agentCli(agent, options = {}) {
  const cli = CLI[agent], platform = options.platform ?? process.platform;
  if (!cli) return { error: 'no-cli' };
  const file = await locate(BINARY[agent], { ...options, ...(cli.exeOnly && { exts: ['.exe'] }) });
  if (!file) return { error: 'not-installed', message: `${NAME[agent]} is not installed on this computer${cli.exeOnly && platform === 'win32' ? ' (P9 needs its native claude.exe, not an npm install)' : ''}. P9 runs your own copy, and does not come with one. Install it in a terminal: ${platform === 'win32' ? cli.installWindows : cli.install} Sign in to it once, then try again.` };
  const version = await versionOf(file, { platform, run: options.run });
  if (!version) return { error: 'no-version', path: file, message: `${NAME[agent]} at ${file} did not say its version. Check that it runs (${BINARY[agent]} --version in a terminal), or reinstall it: ${platform === 'win32' ? cli.installWindows : cli.install}` };
  // Not kept when too old: npm extracts with a fixed mtime, so an update can keep the file's mtime and size.
  // short: for the app, which draws an Update button beside it (updates-popover.tsx). message, with the command: p9 doctor and the log.
  const tooOld = (where) => `${NAME[agent]} ${version}${where} is too old for P9, which needs ${cli.min} or newer.`;
  if (cli.min && older(version, cli.min)) { versions.delete(file); return { error: 'too-old', version, path: file, short: tooOld(''), message: `${tooOld(` at ${file}`)} Update it in a terminal: ${cli.update} Then try again.` }; }
  return { path: file, version };
}

// The newest release of an agent's program, kept 30 minutes; null when its source does not answer. Claude Code and Codex
// publish on npm; Antigravity's own installer reads one file per system (cli.releases). P9_NPM_REGISTRY and
// P9_AGENT_RELEASES: the tests' stand-ins.
// ponytail: npm's latest, not Claude Code's own release channel; a "stable" install can sit a few versions behind it.
// Only the Updates popover shows this comparison; the sidebar arrow colors only for a too-old program.
const latestSeen = new Map();
const SYSTEM = { win32: 'windows', x64: 'amd64' }; // the names Antigravity's installer gives them; the rest are Node's own
const latestUrl = (cli) => cli?.npm ? `${process.env.P9_NPM_REGISTRY || 'https://registry.npmjs.org'}/${cli.npm}/latest`
  : cli?.releases ? `${process.env.P9_AGENT_RELEASES || cli.releases}/${SYSTEM[process.platform] ?? process.platform}_${SYSTEM[process.arch] ?? process.arch}.json` : null;
export async function latestCli(agent) {
  const url = latestUrl(CLI[agent]), kept = latestSeen.get(url);
  if (!url) return null;
  if (kept && Date.now() - kept.at < 30 * 60_000) return kept.version;
  const version = await fetch(url, { signal: AbortSignal.timeout(8000) })
    .then((r) => (r.ok ? r.json() : null)).then((b) => (/^\d+\.\d+\.\d+$/.test(b?.version ?? '') ? b.version : null), () => null);
  if (version) latestSeen.set(url, { version, at: Date.now() });
  return version;
}

// The updaters download, so they get the proxy settings --version never needs. 9 minutes: under the desktop's 10 for this route.
const updateEnv = () => Object.fromEntries(Object.entries(process.env).filter(([k]) => /^(https?_proxy|no_proxy|all_proxy)$/i.test(k)));

// The program's own update command (claude update, codex update, agy update), run here with its output kept; then its version is read
// again, since an update that exits 0 may have changed nothing. A missing program is not installed by P9.
export async function updateCli(agent, { run = execFile, platform = process.platform } = {}) {
  const before = await agentCli(agent, { platform, run });
  if (before.error === 'not-installed' || before.error === 'no-version') return before;
  const shell = platform === 'win32' && /\.cmd$/i.test(before.path);
  const output = await new Promise((resolve) => run(shell ? `"${before.path}"` : before.path, ['update'], { timeout: 9 * 60_000, windowsHide: true, shell, env: { ...childEnvLite(), ...updateEnv() }, maxBuffer: 4 * 1024 * 1024 },
    (error, stdout, stderr) => resolve({ failed: !!error, text: (String(stdout) + String(stderr)).trim().slice(-2000) })));
  const after = await agentCli(agent, { platform, run });
  return { before: before.version, after: after.version ?? null, failed: output.failed, output: output.text, error: after.error, path: after.path, message: after.message };
}
// agentCli's message without the program's path, for what can reach a phone (a chat's error, the phone's sign-in):
// the phone gets no file paths. A too-old program's is its short one.
export const pathless = (cli) => cli.short ?? (cli.path && cli.message ? cli.message.replaceAll(` at ${cli.path}`, '') : cli.message ?? null);

// The system packages P9 uses, by what each package manager calls them. ssh: Server mode and Send to server only.
const LINUX = [
  { id: 'tmux', program: 'tmux', why: 'tmux is a small program, not part of P9, that keeps a terminal running in the background. P9 runs each terminal inside it, so a terminal keeps going when its window closes. Without it, terminals do not open and P9 will not install.',
    packages: { apt: 'tmux', dnf: 'tmux', pacman: 'tmux', zypper: 'tmux' } },
  { id: 'ssh', program: 'ssh', why: 'SSH is a separate program, not part of P9, that connects to another computer securely. P9 uses it only for Remote mode and Send to remote; everything else works without it.',
    packages: { apt: 'openssh-client', dnf: 'openssh-clients', pacman: 'openssh', zypper: 'openssh-clients' } },
];
// apt: a bare machine has no package lists until an update; ';' so one broken third-party list does not stop the install.
const MANAGERS = [['apt', '/usr/bin/apt-get', 'sudo apt-get update; sudo apt-get install -y'], ['dnf', '/usr/bin/dnf', 'sudo dnf install -y'],
  ['pacman', '/usr/bin/pacman', 'sudo pacman -S --noconfirm'], ['zypper', '/usr/bin/zypper', 'sudo zypper install -y']];
export async function packageManager(exists = (file) => access(file, constants.X_OK).then(() => true, () => false)) {
  for (const [name, file, command] of MANAGERS) if (await exists(file)) return { name, command };
  return null;
}

// Ubuntu 23.10 and newer stop unprivileged user namespaces for any program without an AppArmor profile, and Chromium's
// sandbox needs one, so the Electron in a clone aborts at start (bare-machine.sh, v0.1.6). The fix is a profile that
// allows userns for that one file, never --no-sandbox (docs/guide.md). Only for a clone: the AppImage mounts at a random
// /tmp/.mount_* path that no profile can name, and a daemon copied by the AppImage has no Electron.
// ponytail: one profile name, so a second clone on the same machine replaces the first one's profile.
export const PROFILE = '/etc/apparmor.d/p9-electron';
export const cloneElectron = (root = fileURLToPath(new URL('../../', import.meta.url))) =>
  path.join(root, 'node_modules', 'electron', 'dist', 'electron');
// AppArmor attaches a profile by the program's real path, and pnpm's node_modules/electron is a link into
// .pnpm/electron@<version> (CI run 40614561848: a rule naming the link loaded and never applied). So the rule names the
// clone's real folder and pnpm's real layout, built from the path rather than read from the file, because a new install
// asks before pnpm install has downloaded Electron. The version is a glob, so an update that moves Electron does not
// ask for the admin password again. A path holding a quote, a backslash, a line break, NUL or one of AppArmor's pattern
// characters is refused, so that glob is the only one in the rule.
const LINK = '/node_modules/electron/dist/electron';
export function profileText(electron) {
  const clone = electron.endsWith(LINK);
  let attach = clone ? electron.slice(0, -LINK.length) : electron;
  if (clone) try { attach = realpathSync(attach); } catch {} // a clone that is not there (tests): the folder as given
  if (/["\\\r\n\x00*?[\]{}^]/.test(attach)) throw new Error('profile-path-refused');
  if (clone) attach += '/node_modules/.pnpm/electron@*/node_modules/electron/dist/electron';
  return 'abi <abi/4.0>,\ninclude <tunables/global>\n\n# Written by P9 (item 15): lets P9\'s Electron use its sandbox on Ubuntu 23.10 and newer.\n' +
    `profile p9-electron "${attach}" flags=(unconfined) {\n  userns,\n}\n`;
}
const shellQuote = (value) => "'" + value.replaceAll("'", "'\\''") + "'";
// The kernel's loaded profiles, one folder per profile named <name>.<n>; readable without root. The rule counts only once
// it is loaded: a written file whose apparmor_parser failed (CI run 40611561200, a container with no securityfs) passed
// install.sh while the window still could not open.
const loadedProfiles = () => readdir('/sys/kernel/security/apparmor/policy/profiles').catch(() => []);
export async function sandboxDependency({ electron = cloneElectron(), read = (file) => readFile(file, 'utf8'), loaded = loadedProfiles } = {}) {
  const restricted = (await read('/proc/sys/kernel/apparmor_restrict_unprivileged_userns').catch(() => '0')).trim() === '1';
  const text = profileText(electron);
  // A chrome-sandbox the owner made setuid root (Electron's other documented fix) needs no profile.
  const setuid = await stat(path.join(path.dirname(electron), 'chrome-sandbox')).then((info) => info.uid === 0 && (info.mode & 0o4000) !== 0, () => false);
  const ok = !restricted || setuid || (await read(PROFILE).then((current) => current === text, () => false)
    && (await loaded()).some((name) => name.replace(/\.\d+$/, '') === 'p9-electron'));
  return { id: 'sandbox', ok, admin: !ok,
    why: "An extra Ubuntu setting, not part of P9, that lets P9's window use its sandbox (the wall between web pages and the rest of the computer); without it, a P9 window opened on this computer does not open, and nothing else stops.",
    command: ok ? null : `printf '%s' ${shellQuote(text)} | sudo tee ${PROFILE} >/dev/null && sudo apparmor_parser -r ${PROFILE}` };
}

// Every dependency and where it stands: { id, ok, why, admin, command }. admin: installing it needs the admin password;
// command: the one line that does it (null with no known package manager, and for anything P9 itself carries).
// desktop: also what the window needs (install.sh without --headless; by default, when this clone has an Electron).
export async function dependencies({ platform = process.platform, env = process.env, home = os.homedir(), manager, desktop, electron = cloneElectron() } = {}) {
  const agents = await Promise.all(AGENTS.map(async (id) => ({ id, ok: await found(id, { platform, env, home }), admin: false, command: null,
    why: WHY[id] })));
  if (platform !== 'linux') return agents;
  if (manager === undefined) manager = await packageManager(); // null: no known package manager, so no command
  const system = await Promise.all(LINUX.map(async ({ id, program, why, packages }) => {
    const ok = await found(program, { platform, env, home });
    return { id, ok, why, admin: !ok, package: manager && packages[manager.name], command: ok || !manager ? null : manager.command + ' ' + packages[manager.name] };
  }));
  desktop ??= await executable(electron);
  return [...agents, ...system, ...desktop ? [await sandboxDependency({ electron })] : []];
}

// What a server update runs after its build (c15's update.mjs): P9's own tmux placed if there is none, and the system
// packages still missing, with their reasons and commands. It never runs sudo itself; the caller shows the reason first
// and asks. options.electron: the checkout's Electron, since the update builds in a folder the swap renames.
export async function ensureDependencies(options = {}) {
  const placed = [];
  if ((options.platform ?? process.platform) === 'linux' && !await found('tmux', options) && await placeTmux() === 'placed') placed.push('tmux');
  const missing = (await dependencies(options)).filter((dependency) => dependency.admin);
  return { placed, missing };
}

// What the wizard shows: the window's own sandbox is left out, since a window that opened has a working sandbox (P9 never
// runs Electron with --no-sandbox). install.sh and every update check it (scripts/deps.mjs, ensureDependencies).
export const wizardDependencies = (options = {}) => dependencies({ ...options, desktop: false });
// The admin command for one dependency, for the wizard's "Run in a terminal": from the table above only.
export async function adminCommand(id) {
  const dependency = (await wizardDependencies()).find((each) => each.id === id && each.admin);
  return dependency?.command ?? null;
}

