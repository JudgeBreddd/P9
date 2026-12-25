// Item 15 (v0.1.6 c13; threat model rows 60, 61): what P9 needs on this machine, at install and at every update.
// Bundle first: the Claude and Codex CLIs ship inside P9 already (the adapters' own packages), so "installing" one is a
// launcher in P9's own bin folder, which every terminal P9 opens has on its PATH. No download and no admin password.
// What P9 cannot carry is a system package; dependencies() names each missing one, why P9 needs it, and the one command
// that installs it, which needs the admin password. install.sh prints that list before it asks; the wizard shows it.
import { readFile, readdir, rename, stat, writeFile, mkdir, access } from 'node:fs/promises';
import { constants, realpathSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { windowsStateRoot } from './windows.mjs';
import { AGENT_IDS, ADAPTER, PASS, WHY } from './agents.mjs';

export const AGENTS = AGENT_IDS; // CAT-1: the catalog's agents
// What each launcher runs with node. Claude: the adapter, whose --cli hands everything else to the CLI it ships. Codex:
// the CLI the adapter ships, directly, resolved the way the adapter resolves it (from its real path, as node runs it:
// pnpm keeps @openai/codex beside the real folder, not under the node_modules link): codex-acp 2.1.1 answers --version
// anywhere in its arguments with its own name before it reads "cli", so through it "codex --version" (or a prompt
// holding those words) never reached Codex.
// (PASS, the catalog's cliPass.)
const cliEntry = (agent, adapter) => agent === 'codex' ? createRequire(realpathSync(adapter)).resolve('@openai/codex/bin/codex.js') : adapter;

// P9's bin folder: the user's own, never on a system path.
export const binFolder = (platform = process.platform, env = process.env, home = os.homedir()) =>
  platform === 'win32' ? path.join(windowsStateRoot(env, home), 'bin') : path.join(home, '.local', 'share', 'p9', 'bin');

const executable = (file) => stat(file).then((info) => info.isFile(), () => false);
const launcherName = (agent, platform) => platform === 'win32' ? agent + '.cmd' : agent;

// A launcher holds two absolute paths and nothing from a request: node and the CLI's entry (above).
function launcher(agent, node, entry, platform) {
  if (platform === 'win32') {
    // cmd.exe reads % and " in a .cmd line; a path holding one is refused rather than escaped.
    if (/["%\r\n]/.test(node + entry)) throw new Error('launcher-path-refused');
    return `@"${node}" "${entry}"${PASS[agent]} %*\r\n`;
  }
  if (/[\r\n\x00]/.test(node + entry)) throw new Error('launcher-path-refused');
  const quote = (value) => "'" + value.replaceAll("'", "'\\''") + "'";
  return `#!/bin/sh\n# Written by P9 (item 15): the ${agent} CLI that ships with P9. Rewritten at each start; delete it to remove.\nexec ${quote(node)} ${quote(entry)}${PASS[agent]} "$@"\n`;
}

// Writes the launcher of each named agent (a temp file, then rename). refresh: only those already there, so a daemon start
// after an update points them at the new version and never adds one the owner did not pick. Returns the agents written.
export async function placeAgents(agents, { platform = process.platform, bin = binFolder(platform), node = process.execPath, entry, refresh = false } = {}) {
  // chat.mjs only when needed: scripts/deps.mjs (install.sh's check) runs before the daemon's modules are built.
  entry ??= (await import('./chat.mjs')).adapterEntry;
  if (!Array.isArray(agents) || !agents.every((agent) => AGENTS.includes(agent))) throw new Error('agents-refused');
  await mkdir(bin, { recursive: true, mode: 0o700 });
  const written = [];
  for (const agent of agents) {
    if (!ADAPTER[agent]) continue;
    const file = path.join(bin, launcherName(agent, platform));
    const text = launcher(agent, node, cliEntry(agent, entry(agent)), platform);
    if (refresh && !await executable(file)) continue;
    if (await readFile(file, 'utf8').catch(() => null) !== text) {
      await writeFile(file + '.tmp', text, { mode: 0o755 });
      await rename(file + '.tmp', file);
    }
    written.push(agent);
  }
  return written;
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

// A version's numbers, so 0.177.10 sorts after 0.177.4.
const numbers = (version) => version.split('.').map(Number);
export const NODE_FIXED = '26.15.1'; // the first Node 26 without CVE-2026-143945 (p9 doctor and scripts/service-node.mjs name an older one)
export const older = (version, min) => {
  const [a, b] = [numbers(version), numbers(min)];
  for (let i = 0; i < Math.max(a.length, b.length); i++) if ((a[i] ?? 0) !== (b[i] ?? 0)) return (a[i] ?? 0) < (b[i] ?? 0);
  return false;
};

// A program on PATH, in ~/.local/bin (where Claude's own installer puts it) or in P9's bin folder.
export async function found(name, { platform = process.platform, env = process.env, home = os.homedir() } = {}) {
  const folders = [...(env.PATH ?? env.Path ?? '').split(path.delimiter), path.join(home, '.local', 'bin'), binFolder(platform, env, home)].filter(Boolean);
  const exts = platform === 'win32' ? ['.exe', '.cmd', '.ps1'] : [''];
  for (const folder of folders) for (const ext of exts) if (await executable(path.join(folder, name + ext))) return true;
  return false;
}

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
// and asks. options.electron: the checkout's Electron, since the update builds in a folder the swap renames. The agents'
// launchers are left alone: the daemon points them at its own tree at every start (main.mjs), after the swap, and a
// launcher pointed at the build folder would break when a failed update removes that folder.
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

