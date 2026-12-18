// sudo and the login umask in P9's user terminals. The daemon's unit has NoNewPrivileges=yes and UMask=0077, and a
// process the daemon starts directly or in a scope keeps both, so a terminal there refused sudo ("no new privileges flag
// is set") and made owner-only files. Dev Focus's editor server (its terminals' parent) and the Terminal tab's tmux
// server start as transient user services instead, which the user's systemd starts with neither; agents' tool shells
// stay in scopes and keep both.
// The dev space has no systemd user manager: there, stand-in systemd-run and systemctl record what P9 asks for (the
// first three tests). The last test starts the real units and reads /proc, and runs only where a user manager is.
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile, execFileSync } from 'node:child_process';
import { chmod, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { DatabaseSync } from 'node:sqlite';
import { daemonEditor, EDITOR_COMMIT } from '../apps/desktop/editor-host.mjs';
import { createTerminals } from '../apps/server/terminals.mjs';
import { hasUserManager, launchTree } from '../apps/server/process-tree.mjs';

const run = promisify(execFile);
const linux = process.platform === 'linux';
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const lifecycle = { begin: () => () => {}, refusal: () => 'stopping' };

// A stand-in editor server: makes its socket, writes its own flag, umask, environment and what sudo says, then waits.
async function fakeEditor(dir) {
  const host = path.join(dir, 'host'), out = path.join(dir, 'editor-status');
  await mkdir(path.join(host, 'bin'), { recursive: true });
  await writeFile(path.join(host, 'product.json'), JSON.stringify({ commit: EDITOR_COMMIT }));
  await writeFile(path.join(host, 'bin', 'codium-server'), '#!/bin/sh\nwhile [ $# -gt 0 ]; do [ "$1" = --socket-path ] && : > "$2"; shift; done\n'
    + '{ grep NoNewPrivs /proc/self/status; echo "Umask: $(umask)"; env | sed "s/^/env /"; command -v sudo >/dev/null && sudo -n true 2>&1 | tail -1; } > ' + out + '\n'
    + 'echo "Extension host agent listening on socket "\nexec sleep 60\n');
  await chmod(path.join(host, 'bin', 'codium-server'), 0o755);
  return { host, out };
}

// Stand-in systemd-run and systemctl on PATH, and a runtime folder that makes hasUserManager() true. systemd-run writes
// its arguments, then runs the command after "--" (a tmux server in the background, anything else in its place, its pid
// kept so systemctl stop can end it).
async function fakeSystemd(t, dir) {
  const bin = path.join(dir, 'bin'), runtime = path.join(dir, 'runtime'), calls = path.join(dir, 'calls'), pid = path.join(dir, 'pid');
  await mkdir(bin); await mkdir(path.join(runtime, 'systemd'), { recursive: true });
  await writeFile(path.join(runtime, 'systemd', 'private'), '');
  await writeFile(path.join(bin, 'systemd-run'), '#!/bin/sh\n{ echo "systemd-run"; printf "%s\\n" "$@"; echo "."; } >> ' + calls + '\n'
    + 'while [ "$1" != -- ]; do [ $# -gt 0 ] || exit 0; shift; done; shift\n'
    + 'case "$*" in *" -D") setsid "$@" >/dev/null 2>&1 & ;; *) echo $$ > ' + pid + '; exec "$@" ;; esac\n');
  await writeFile(path.join(bin, 'systemctl'), '#!/bin/sh\n{ echo "systemctl"; printf "%s\\n" "$@"; echo "."; } >> ' + calls + '\n'
    + 'case "$2" in is-active) echo inactive; exit 3 ;; stop) [ -f ' + pid + ' ] && kill $(cat ' + pid + ') 2>/dev/null ;; esac\nexit 0\n');
  await chmod(path.join(bin, 'systemd-run'), 0o755); await chmod(path.join(bin, 'systemctl'), 0o755);
  const saved = { PATH: process.env.PATH, XDG_RUNTIME_DIR: process.env.XDG_RUNTIME_DIR };
  process.env.PATH = bin + ':' + process.env.PATH;
  process.env.XDG_RUNTIME_DIR = runtime;
  t.after(() => { for (const [key, value] of Object.entries(saved)) if (value === undefined) delete process.env[key]; else process.env[key] = value; });
  // Each call: { tool, args }.
  return async () => (await readFile(calls, 'utf8').catch(() => '')).split('\n.\n').filter(Boolean)
    .map((block) => { const [tool, ...args] = block.split('\n'); return { tool, args }; });
}
// A systemd-run call asks for no scope, names a .service unit, sets neither property the daemon has, and runs its command
// through env -i (exactly childEnv(), not the user manager's environment).
function userService(call, unit) {
  assert.ok(!call.args.includes('--scope'), 'started as a scope: ' + call.args.join(' '));
  assert.ok(call.args.some((arg) => arg === '--unit=' + unit || arg === unit), 'unit ' + unit + ': ' + call.args.join(' '));
  assert.ok(!call.args.some((arg) => /NoNewPrivileges|UMask/.test(arg)), call.args.join(' '));
  const command = call.args.slice(call.args.indexOf('--') + 1);
  assert.deepEqual(command.slice(0, 2), ['/usr/bin/env', '-i']);
}

test('Dev Focus on a server: the editor server (its terminals\' parent) starts as a user service, not a scope that keeps the daemon\'s flag and umask', { skip: !linux }, async (t) => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'p9-user-editor-'));
  const calls = await fakeSystemd(t, dir), { host, out } = await fakeEditor(dir);
  process.env.P9_TEST_SECRET = 'never-in-the-editor';
  t.after(() => delete process.env.P9_TEST_SECRET);
  const unit = 'p9-editor-server-test-' + process.pid;
  const editor = daemonEditor({ socket: path.join(dir, 'editor.sock'), unit, host, data: path.join(dir, 'data') });
  t.after(() => editor.stop());
  await editor.start();
  const started = (await calls()).filter((call) => call.tool === 'systemd-run');
  assert.equal(started.length, 1);
  userService(started[0], unit + '.service');
  assert.ok(started[0].args.includes('--pipe'), 'the server\'s output must reach the daemon: ' + started[0].args.join(' '));
  // The service gets exactly childEnv(): none of the daemon's own names.
  const status = await readFile(out, 'utf8');
  assert.match(status, /^env HOME=/m);
  assert.doesNotMatch(status, /P9_TEST_SECRET/);
  editor.stop();
  // Stopped twice by its .service name: before the start (one a dead daemon left would hold the name) and at the stop.
  const steps = (await calls()).filter((call) => call.tool === 'systemd-run' || call.args[1] === 'stop');
  assert.deepEqual(steps.map((call) => call.tool + ' ' + (call.tool === 'systemctl' ? call.args[2] : 'start')),
    ['systemctl ' + unit + '.service', 'systemd-run start', 'systemctl ' + unit + '.service']);
});

test('Terminal tab: its tmux server starts as a user service, not a scope', { skip: !linux, timeout: 30000 }, async (t) => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'p9-user-tmux-')), tmp = path.join(dir, 'tmux');
  await mkdir(tmp, { mode: 0o700 });
  const calls = await fakeSystemd(t, dir);
  const saved = process.env.TMUX_TMPDIR;
  process.env.TMUX_TMPDIR = tmp;
  const socket = 'p9u-' + process.pid;
  t.after(async () => {
    await run('tmux', ['-L', socket, 'kill-server'], { env: { ...process.env, TMUX_TMPDIR: tmp } }).catch(() => {});
    if (saved === undefined) delete process.env.TMUX_TMPDIR; else process.env.TMUX_TMPDIR = saved;
  });
  const terminals = createTerminals({ ledger: { db: new DatabaseSync(path.join(dir, 'ledger.db')) }, workspace: dir, lifecycle, socket });
  const made = await terminals.create({});
  assert.equal(made.status, 201, JSON.stringify(made));
  const started = (await calls()).filter((call) => call.tool === 'systemd-run');
  assert.equal(started.length, 1);
  userService(started[0], `p9-tmux-${socket}.service`);
});

test('Agent chats: a tool shell still runs in a scope, which keeps the daemon\'s NoNewPrivileges and umask', { skip: !linux }, async (t) => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'p9-user-agent-'));
  const calls = await fakeSystemd(t, dir);
  const tree = launchTree(['true'], dir, { scope: true });
  await new Promise((resolve) => tree.child.once('exit', resolve));
  const [call] = (await calls()).filter((entry) => entry.tool === 'systemd-run');
  // The kernel keeps no_new_privs and the umask across fork and exec; a scope only moves the caller's own process.
  assert.ok(call.args.includes('--scope'), call.args.join(' '));
});

test('A chat scope gets a MemoryHigh under its MemoryMax; a Mission run (a button\'s build) gets only the MemoryMax', { skip: !linux }, async (t) => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'p9-user-high-'));
  const calls = await fakeSystemd(t, dir);
  for (const prefix of ['p9-chat', 'p9-run']) {
    const tree = launchTree(['true'], dir, { scope: true, prefix });
    await new Promise((resolve) => tree.child.once('exit', resolve));
  }
  const [chat, run] = (await calls()).filter((entry) => entry.tool === 'systemd-run').map((entry) => entry.args.join(' '));
  assert.match(chat, /-p MemoryMax=\d+ -p MemoryHigh=\d+ /);
  assert.match(run, /-p MemoryMax=\d+ /);
  assert.doesNotMatch(run, /MemoryHigh/);
});

// Real units: only where a systemd user manager runs (not the dev space). From the daemon (NoNewPrivileges=yes) the scope
// these replaced showed NoNewPrivs 1; a user service shows 0 and the umask any user service gets, the login umask.
test('Dev Focus and Terminal tab shells on a real user manager: NoNewPrivs 0, the login umask, and sudo asks for a password', { skip: !linux || !hasUserManager() ? 'needs a systemd user manager' : false, timeout: 60000 }, async (t) => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'p9-user-real-'));
  const login = execFileSync('systemd-run', ['--user', '--pipe', '--quiet', '--collect', '--', 'sh', '-c', 'umask'], { encoding: 'utf8' }).trim();
  const { host, out } = await fakeEditor(dir);
  const editor = daemonEditor({ socket: path.join(dir, 'editor.sock'), unit: 'p9-editor-server-real-' + process.pid, host, data: path.join(dir, 'data') });
  let terminals;
  // One hook, in order: the ledger lives in dir, so the folder goes last.
  t.after(async () => { await terminals?.stopAll(); await editor.stop(); await rm(dir, { recursive: true, force: true }); });
  await editor.start();
  const status = await readFile(out, 'utf8');
  assert.match(status, /^NoNewPrivs:\s+0$/m);
  assert.match(status, new RegExp('^Umask: ' + login + '$', 'm'));
  assert.doesNotMatch(status, /no new privileges/i);

  const socket = 'p9u-real-' + process.pid;
  terminals = createTerminals({ ledger: { db: new DatabaseSync(path.join(dir, 'ledger.db')) }, workspace: dir, lifecycle, socket });
  assert.equal((await terminals.create({})).status, 201);
  let pane = '';
  for (let i = 0; i < 50 && !pane; i++, await wait(50)) pane = (await run('tmux', ['-L', socket, 'list-panes', '-a', '-F', '#{pane_pid}']).catch(() => ({ stdout: '' }))).stdout.trim();
  const shell = await readFile('/proc/' + pane.split('\n')[0] + '/status', 'utf8');
  assert.match(shell, /^NoNewPrivs:\s+0$/m);
  assert.match(shell, new RegExp('^Umask:\\s+' + login + '$', 'm'));
});
