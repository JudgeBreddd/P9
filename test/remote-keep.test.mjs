// Threat model row I1: Keep P9 running on a remote? The per-host choice (apps/desktop/keep.mjs), the remote's start script
// (scripts/background.sh: up, keep, release, run over the stub ssh by remoteMode), READ starting a stopped background daemon,
// and the daemon's idle stop (apps/server/idle.mjs, --idle-exit). HOME is a temp folder; loginctl, systemctl, node and ssh
// are stubs (install-runtime.test.mjs stage), so nothing here touches this machine's own P9.
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn, execFile } from 'node:child_process';
import { EventEmitter, once } from 'node:events';
import { chmod, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { stage, bash, nodeLog, stopDaemon } from './install-runtime.test.mjs';
import { createKeeper } from '../apps/desktop/keep.mjs';
import { READ, REREAD, probeServer, remoteMode, restartServer, startServer, stopServer } from '../apps/desktop/remote.mjs';
import { LABEL } from '../apps/server/launchd.mjs';
import { keepLine } from '../apps/web/src/remote-words.mjs';
import { watchIdle } from '../apps/server/idle.mjs';
import { daemon, fixture, root } from './helpers.mjs';

const skip = process.platform === 'win32' ? 'sh' : false;
const read = (file) => readFile(file, 'utf8').catch(() => '');
const starts = async (s) => (await nodeLog(s)).split('\n').filter((line) => line.includes('apps/server/main.mjs')).length;
const sh = (s, args, env = s.env) => new Promise((resolve) => execFile('sh', args, { env, timeout: 40000 }, (error, out, err) => resolve({ code: error?.code ?? 0, out: out + err })));
const until = async (check, ms = 5000) => { const end = Date.now() + ms; while (!(await check())) { if (Date.now() > end) return false; await new Promise((r) => setTimeout(r, 100)); } return true; };
// A remote in background mode: install.sh --headless --background, as the app's Install runs it with no Yes remembered.
async function background(t, linger = 'refused') {
  const s = await stage(true, linger, { installed: false }), { code, out } = await bash(s, ['--headless', '--background']);
  t.after(() => stopDaemon(s));
  assert.equal(code, 0, out);
  return { ...s, start: path.join(s.runDir, 'start') };
}

// The choice: Yes, No, remembered, changed in Settings.
function keeper(saved) {
  const runs = [], saves = [];
  const k = createKeeper({ saved, named: (h) => /^[\w.-]+$/.test(h), run: async (host, action) => { runs.push(host + ' ' + action); return { phase: 'ok' }; }, save: async () => { saves.push({ ...k.keep }); } });
  return { k, runs, saves };
}
const settle = () => new Promise((r) => setImmediate(r));

test('Keep P9 running, Yes with Do not ask again: stored for this machine, and P9 there moves to its service', { timeout: 5000 }, async () => {
  const { k, runs, saves } = keeper();
  assert.equal(k.status('box', true).ask, true, 'asked after the first connect in background mode');
  await k.answer('box', true, true, true); await settle();
  assert.deepEqual(k.keep, { box: true }); assert.deepEqual(saves, [{ box: true }]); assert.deepEqual(runs, ['box keep']);
  assert.equal(k.status('box', true).ask, false);
  assert.deepEqual(k.status('box', true).keeping, { host: 'box', action: 'keep', phase: 'ok' });
});

test('Keep P9 running, No without Do not ask again: nothing stored, nothing run, not asked again this run', { timeout: 5000 }, async () => {
  const { k, runs, saves } = keeper();
  await k.answer('box', true, false, false); await settle();
  assert.deepEqual(k.keep, {}); assert.deepEqual(saves, []); assert.deepEqual(runs, [], 'already background: no release');
  assert.equal(k.status('box', true).ask, false);
  assert.equal(keeper().k.status('box', true).ask, true, 'a new run asks again');
});

test('A remembered choice: never asked, applied at each connect, once per run when it did not work', { timeout: 5000 }, async () => {
  const yes = keeper({ box: true, 'bad host': true, other: 'yes' });
  assert.deepEqual(yes.k.keep, { box: true }, 'only named hosts and true or false');
  assert.equal(yes.k.status('box', true).ask, false);
  yes.k.connected('box', false); await settle();
  assert.deepEqual(yes.runs, [], 'on its service already');
  yes.k.connected('box', true); await settle();
  assert.deepEqual(yes.runs, ['box keep']);
  yes.k.connected('box', true); await settle();
  assert.deepEqual(yes.runs, ['box keep'], 'not again this run');
  const no = keeper({ box: false });
  no.k.connected('box', true); await settle();
  assert.deepEqual(no.runs, [], 'background already');
  no.k.connected('box', false); await settle();
  assert.deepEqual(no.runs, ['box release']);
});

test('Settings > Remote changes the choice: Ask again, Stops, Keeps running for a remote not in use', { timeout: 5000 }, async () => {
  const { k, runs } = keeper({ box: true });
  await k.set('box', true, null); await settle();
  assert.deepEqual(k.keep, {}); assert.deepEqual(runs, []); assert.equal(k.status('box', true).ask, true, 'Ask: the question comes back');
  await k.set('box', false, false); await settle();
  assert.deepEqual(k.keep, { box: false }); assert.deepEqual(runs, ['box release'], 'this window\'s remote, on its service: released now');
  await k.set('other', null, true); await settle();
  assert.deepEqual(k.keep, { box: false, other: true }); assert.deepEqual(runs, ['box release'], 'not connected: at its next connect');
  // The stored choice follows a later Keep it running press, or the next connect would undo it.
  await k.answer('box', true, true, false);
  assert.equal(k.keep.box, true);
});

// The start script on the remote.
test('start up twice: one daemon; a folder that is not owner-only is refused', { skip, timeout: 40000 }, async (t) => {
  const s = await background(t);
  assert.equal(await starts(s), 1);
  const again = await sh(s, [s.start, 'up']);
  assert.equal(again.code, 0, again.out);
  assert.equal(await starts(s), 1, 'the running one is used');
  await chmod(s.runDir, 0o755);
  const loose = await sh(s, [s.start, 'up']);
  assert.notEqual(loose.code, 0);
  assert.match(loose.out, /P9_BACKGROUND unsafe-folder/);
});

test('READ at a connect starts a background daemon that stopped when idle, and reports its folder', { skip, timeout: 40000 }, async (t) => {
  const s = await background(t);
  await stopDaemon(s);
  assert.ok(await until(() => !existsSync(path.join(s.runDir, 'p9-foundation', 'desktop.json'))), 'stopped');
  // #517 review 4: the credential re-read after a 401 (connectServer's check) starts nothing: a Disconnect and turn off
  // that lands while it runs stays off.
  const again = await sh(s, ['-c', REREAD], { ...s.env, XDG_RUNTIME_DIR: s.run });
  assert.equal(again.code, 0, again.out);
  assert.equal(again.out.split('\n')[0], s.runDir);
  assert.equal(await starts(s), 1, 'the re-read started no daemon');
  const { code, out } = await sh(s, ['-c', READ], { ...s.env, XDG_RUNTIME_DIR: s.run });
  assert.equal(code, 0, out);
  assert.equal(out.split('\n')[0], s.runDir);
  assert.equal(await starts(s), 2);
});

test('Keep it running where linger is allowed: linger, the old daemon stopped, the service installed, background mode off', { skip, timeout: 60000 }, async (t) => {
  const s = await background(t, 'allowed');
  assert.equal((await remoteMode('test-host', 'keep', path.join(s.bin, 'ssh'))).phase, 'ok');
  assert.equal(await read(s.lingerLog), '--no-ask-password enable-linger\n');
  assert.match(await nodeLog(s), /XDG=\S+ scripts\/install-service\.mjs /);
  assert.ok(!existsSync(path.join(s.runDir, 'background')) && existsSync(path.join(s.runDir, 'lingered')));
  assert.ok(!existsSync(path.join(s.runDir, 'p9-foundation', 'desktop.json')), 'the background daemon stopped');
  // No: the service off, linger off (P9 turned it on), the background daemon again.
  await writeFile(path.join(s.home, '.config', 'systemd', 'user', 'p9-foundation.service'), '');
  assert.equal((await remoteMode('test-host', 'release', path.join(s.bin, 'ssh'))).phase, 'ok');
  assert.match(await read(s.systemctlLog), /--user disable --now p9-foundation\.service/);
  assert.match(await read(s.lingerLog), /--no-ask-password disable-linger\n$/);
  assert.ok(!existsSync(path.join(s.home, '.config', 'systemd', 'user', 'p9-foundation.service')));
  assert.ok(existsSync(path.join(s.runDir, 'background')) && !existsSync(path.join(s.runDir, 'lingered')));
  assert.equal(await starts(s), 2);
});

test('Keep it running where linger needs an admin: refused, P9 stays in background mode, still running', { skip, timeout: 40000 }, async (t) => {
  const s = await background(t, 'refused');
  assert.equal((await remoteMode('test-host', 'keep', path.join(s.bin, 'ssh'))).phase, 'refused');
  assert.ok(existsSync(path.join(s.runDir, 'background')) && existsSync(path.join(s.runDir, 'p9-foundation', 'desktop.json')));
  assert.ok(!(await nodeLog(s)).includes('install-service.mjs'));
});

test('A remote installed before this choice has no start script: no-start, nothing run', { skip, timeout: 20000 }, async () => {
  const s = await stage(true);
  assert.equal((await remoteMode('test-host', 'release', path.join(s.bin, 'ssh'))).phase, 'no-start');
  assert.equal(await read(s.systemctlLog), '');
});

// The idle stop.
test('watchIdle: stops once nobody has used it; an open connection or a running turn holds it', { timeout: 10000 }, async () => {
  const fake = (count) => Object.assign(new EventEmitter(), { getConnections: (cb) => cb(null, count()) });
  let open = 0, turn = false, stopped = 0;
  const server = fake(() => open);
  const timer = watchIdle({ seconds: 0.3, servers: () => [server], turns: () => turn, stop: () => { stopped++; }, every: 50 });
  {
    open = 1; await new Promise((r) => setTimeout(r, 600)); assert.equal(stopped, 0, 'a connection open');
    open = 0; turn = true; await new Promise((r) => setTimeout(r, 600)); assert.equal(stopped, 0, 'a turn running');
    turn = false; server.emit('connection'); await new Promise((r) => setTimeout(r, 150)); assert.equal(stopped, 0, 'just used');
    assert.ok(await until(() => stopped === 1, 2000), 'idle: stopped');
  }
  clearInterval(timer);
});

test('The daemon with --idle-exit stays while a client is connected and exits once idle', { skip, timeout: 30000 }, async (t) => {
  const d = await daemon(t, undefined, false, async () => ({ args: ['--idle-exit', '1'] }));
  const socket = net.connect(path.join(d.state, 'daemon.sock'));
  await once(socket, 'connect');
  await new Promise((r) => setTimeout(r, 2500));
  assert.equal(d.child.exitCode, null, 'a client is connected');
  socket.destroy();
  assert.ok(await until(() => d.child.exitCode !== null, 8000), 'idle: exited');
  assert.equal(d.child.exitCode, 0);
});

test('The daemon refuses a state folder whose socket path is longer than Linux allows', { skip, timeout: 20000 }, async () => {
  const f = await fixture(), state = path.join(f.directory, 's'.repeat(110));
  await mkdir(state, { recursive: true, mode: 0o700 });
  const child = spawn(process.execPath, ['--import', './test/home-fixture.mjs', 'apps/server/main.mjs', '--workspace', f.workspace, '--state', state, '--recovery', f.recovery],
    { cwd: root, env: { PATH: process.env.PATH, P9_TEST_HOME: f.directory, XDG_STATE_HOME: f.directory }, stdio: ['ignore', 'pipe', 'pipe'] });
  let out = ''; child.stdout.on('data', (c) => { out += c; }); child.stderr.on('data', (c) => { out += c; });
  const [code] = await once(child, 'exit');
  assert.notEqual(code, 0);
  assert.match(out, /socket-path-too-long/);
});

// Start P9 there (the connecting screen, never a terminal command).
test('Start P9 there: the user service where one is installed, the background start in background mode, none where neither', { skip, timeout: 40000 }, async (t) => {
  const service = await stage(true);
  assert.equal(await startServer('test-host', path.join(service.bin, 'ssh')), 'ok');
  assert.match(await read(service.systemctlLog), /^--user start p9-foundation\.service$/m);
  const s = await background(t);
  await stopDaemon(s);
  assert.ok(await until(() => !existsSync(path.join(s.runDir, 'p9-foundation', 'desktop.json'))), 'stopped');
  assert.equal(await startServer('test-host', path.join(s.bin, 'ssh')), 'ok');
  assert.equal(await starts(s), 2);
  assert.equal(await read(s.systemctlLog), '', 'background mode: not the service');
  const none = await stage(true, 'refused', { installed: false });
  assert.equal(await startServer('test-host', path.join(none.bin, 'ssh')), 'none');
  assert.equal(await startServer('-oProxyCommand=x', path.join(none.bin, 'ssh')), 'failed', 'HOST check');
});

// O8: Disconnect turns P9 off there, Always on and Temporary alike (the owner's 2026-11-03 decision). Always on: its unit is stopped, not
// disabled. Temporary: the daemon start runs is stopped, and P9 there answers no more.
test('O8 Turn P9 off there: the user service where one is installed, the background daemon in background mode, none where neither', { skip, timeout: 60000 }, async (t) => {
  const service = await stage(true);
  assert.equal(await stopServer('test-host', path.join(service.bin, 'ssh')), 'ok');
  assert.match(await read(service.systemctlLog), /^--user stop p9-foundation\.service$/m);
  assert.doesNotMatch(await read(service.systemctlLog), /disable/);
  const s = await background(t);
  assert.ok(existsSync(path.join(s.runDir, 'p9-foundation', 'desktop.json')), 'running before');
  assert.equal(await stopServer('test-host', path.join(s.bin, 'ssh')), 'ok');
  assert.ok(await until(() => !existsSync(path.join(s.runDir, 'p9-foundation', 'desktop.json'))), 'stopped: P9 there answers no more');
  assert.equal(await read(s.systemctlLog), '', 'background mode: not the service');
  const none = await stage(true, 'refused', { installed: false });
  assert.equal(await stopServer('test-host', path.join(none.bin, 'ssh')), 'none');
  assert.equal(await stopServer('-oProxyCommand=x', path.join(none.bin, 'ssh')), 'failed', 'HOST check');
  assert.equal(await stopServer('test-host', '/bin/false'), 'failed', 'ssh cannot reach it');
  await mkdir(none.runDir, { recursive: true }); await writeFile(path.join(none.runDir, 'start'), 'exit 1\n');
  assert.equal(await stopServer('test-host', path.join(none.bin, 'ssh')), 'failed', 'its stop did not work');
});

// RS2: Restart P9 there. A slim (Temporary) remote has no unit, so a systemctl restart did nothing there: start's restart
// stops the daemon it started, a hung one killed, and starts a new one. Always on: the unit, as the local Restart does it.
// The stub daemon holds the lock itself, so SIGSTOP (a busy event loop: no TERM handler runs) leaves it held, as a hung one does.
const HUNG_NODE = (log) => '#!/bin/sh\n[ "$1" = --version ] && { echo v26.15.1; exit 0; }\necho "XDG=$XDG_RUNTIME_DIR $*" >> "' + log + '"\n'
  + 's=; p=; for a; do [ "$p" = --state ] && s=$a; p=$a; done\n[ -n "$s" ] || exit 0\nmkdir -p "$s" "$HOME/.local/state/p9-foundation"\n'
  + 'exec 9>"$HOME/.local/state/p9-foundation/daemon.lock"; flock -n 9 || exit 1\necho "{}" > "$s/desktop.json"\n'
  + 'trap \'rm -f "$s/desktop.json"; exit 0\' TERM\nwhile :; do sleep 1 9>&-; done\n';
const alive = (pid) => { try { process.kill(pid, 0); return true; } catch { return false; } };
test('Restart P9 there: a slim remote\'s hung daemon is replaced by start\'s restart, not the unit it has not got; Always on restarts the unit', { skip, timeout: 90000 }, async (t) => {
  const s = await background(t);
  await stopDaemon(s);
  assert.ok(await until(async () => (await sh(s, ['-c', 'flock -n "$HOME/.local/state/p9-foundation/daemon.lock" true'])).code === 0), 'stopped');
  await writeFile(path.join(s.bin, 'node'), HUNG_NODE(s.log));
  const start = await readFile(s.start, 'utf8');
  await writeFile(s.start, start.split('\n').toSpliced(1, 0, 'slim=1').join('\n'));
  assert.equal((await sh(s, [s.start, 'up'])).code, 0);
  const hung = Number(await read(path.join(s.runDir, 'daemon.pid')));
  process.kill(hung, 'SIGSTOP');
  t.after(() => { try { process.kill(hung, 'SIGKILL'); } catch {} });
  assert.equal(await restartServer('test-host', path.join(s.bin, 'ssh')), true);
  const fresh = Number(await read(path.join(s.runDir, 'daemon.pid')));
  assert.notEqual(fresh, hung);
  assert.ok(alive(fresh), 'a new daemon runs');
  assert.ok(await until(() => !alive(hung)), 'the hung daemon is gone');
  assert.ok(existsSync(path.join(s.runDir, 'p9-foundation', 'desktop.json')), 'the new daemon answers');
  assert.equal(await read(s.systemctlLog), '', 'no unit there: never systemctl');

  const service = await stage(true);
  assert.equal(await restartServer('test-host', path.join(service.bin, 'ssh')), true);
  assert.match(await read(service.systemctlLog), /^--user restart p9-foundation\.service$/m);
  assert.equal(await restartServer('-oProxyCommand=x', path.join(service.bin, 'ssh')), false, 'HOST check');
});

// A Mac's P9 is a LaunchAgent, not a unit: fake-ssh.mjs's darwin host with its stand-in launchctl.
async function macHost() {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'p9-mac-')), home = path.join(dir, 'home'), ssh = path.join(dir, 'ssh'), state = path.join(home, 'Library', 'launchd');
  await mkdir(state, { recursive: true });
  await writeFile(ssh, `#!/bin/sh\nFAKE_HOME='${home}' FAKE_RUNTIME=/nonexistent FAKE_SSH_LOG='${dir}/ssh.log' exec '${process.execPath}' '${path.join(root, 'test/fake-ssh.mjs')}' "$@"\n`, { mode: 0o755 });
  const plist = path.join(home, 'Library', 'LaunchAgents', LABEL + '.plist'), at = (name) => path.join(state, name);
  const m = { home, ssh, plist, has: (name) => existsSync(at(name)), put: (name, text = '') => writeFile(at(name), text), drop: (name) => rm(at(name)),
    install: async () => { await mkdir(path.dirname(plist), { recursive: true }); await writeFile(plist, 'plist'); },
    // What launchctl was asked to do since the last look, print aside.
    ran: async () => { const said = (await read(at('log'))).trim().split('\n'); await rm(at('log'), { force: true }); return said.map((line) => line.split(' ')[0]).filter(Boolean); } };
  return m;
}

test('A Mac: Start, Disconnect and Restart use its LaunchAgent; Disconnect waits until it has gone and leaves it set up', { skip, timeout: 60000 }, async () => {
  const m = await macHost(), uid = process.getuid();
  assert.equal(await startServer('darwin-b', m.ssh), 'mac', 'no P9 there');
  assert.equal(await stopServer('darwin-b', m.ssh), 'none');
  assert.equal(await restartServer('darwin-b', m.ssh), false);
  assert.deepEqual(await m.ran(), []);
  await m.install();
  assert.equal(await startServer('darwin-b', m.ssh), 'ok', 'set up, not loaded');
  assert.ok(m.has('running'));
  assert.match(await read(path.join(m.home, 'Library/launchd/log')), new RegExp(`^enable gui/${uid}/${LABEL}\nbootstrap gui/${uid} ${m.plist}\n$`));
  await m.ran();
  await m.drop('running');
  assert.equal(await startServer('darwin-b', m.ssh), 'ok', 'loaded, not running');
  assert.ok(m.has('running'));
  assert.deepEqual(await m.ran(), ['enable', 'kickstart']);
  assert.equal(await restartServer('darwin-b', m.ssh), true);
  assert.deepEqual(await m.ran(), ['bootout', 'enable', 'bootstrap'], 'loaded again only once the old one has gone');
  assert.ok(m.has('running'));
  assert.equal(await stopServer('darwin-b', m.ssh), 'ok');
  assert.ok(!m.has('loaded') && existsSync(m.plist), 'off now, and back at the next login');
  assert.deepEqual(await m.ran(), ['bootout'], 'never disabled');
  assert.equal(await stopServer('darwin-b', m.ssh), 'ok', 'already off');
  assert.equal(await startServer('darwin-b', m.ssh), 'ok', 'Connect starts it again');
  // Connect while the last Disconnect is still ending it.
  await m.put('leaving', '4');
  assert.equal(await startServer('darwin-b', m.ssh), 'ok');
  assert.ok(m.has('running') && !m.has('leaving'));
  await m.put('stuck');
  assert.equal(await stopServer('darwin-b', m.ssh), 'failed', 'one that never goes');
  assert.equal(await restartServer('darwin-b', m.ssh), false);
  await m.put('signed-out');
  assert.equal(await startServer('darwin-b', m.ssh), 'mac', 'nobody logged in there: nothing P9 can start');
  for (const name of ['signed-out', 'stuck', 'leaving']) await m.drop(name);
  await m.ran();
  await m.put('root');
  assert.deepEqual([await startServer('darwin-b', m.ssh), await stopServer('darwin-b', m.ssh), await restartServer('darwin-b', m.ssh)], ['mac', 'none', false], 'ssh logs in as root');
  assert.deepEqual(await m.ran(), [], 'root\'s launchd is never asked');
});

test('A Mac: the machine menu finds its P9, and Always on or Temporary has its own words', { skip, timeout: 30000 }, async () => {
  const m = await macHost();
  assert.equal(await probeServer('darwin-b', m.ssh), 'no-p9');
  await mkdir(path.join(m.home, '.p9', 'p9-foundation'), { recursive: true });
  await writeFile(path.join(m.home, '.p9', 'p9-foundation', 'desktop.json'), '{}');
  assert.equal(await probeServer('darwin-b', m.ssh), 'p9');
  for (const action of ['keep', 'release']) assert.equal((await remoteMode('darwin-b', action, m.ssh)).phase, 'mac');
  assert.deepEqual(keepLine('mini', false, { phase: 'mac', action: 'release' }, false), ['P9 on mini runs whenever its user is logged in; a Mac has no temporary P9', '']);
});

// U8 (threat model row 50 U8 and U9): the slim Temporary P9. install.sh --slim writes a start that marks it and points at the
// slim folder, keeps the agents the old one had (the desktop fetches the picked ones later), never runs pnpm and starts nothing.
test('U8: install.sh --slim: the slim start (slim=1, its folder), the old agents kept, no pnpm, no daemon; --slim needs --background', { skip, timeout: 40000 }, async () => {
  const s = await stage(true, 'refused', { installed: false });
  await writeFile(path.join(s.bin, 'pnpm'), '#!/bin/sh\necho "$*" >> "' + s.dir + '/pnpm.log"\n');
  const slim = path.join(s.home, '.local', 'share', 'p9', 'remote');
  assert.notEqual((await bash(s, ['--headless', '--slim', slim])).code, 0, 'slim is only the background mode');
  const { code, out } = await bash(s, ['--headless', '--background', '--slim', slim]);
  assert.equal(code, 0, out);
  const start = await read(path.join(s.runDir, 'start'));
  assert.match(start, /^slim=1$/m);
  assert.ok(start.includes("checkout='" + slim.replaceAll("'", "'\\''") + "'"), start.slice(0, 400));
  assert.ok(existsSync(path.join(s.runDir, 'background')));
  assert.ok(!(await nodeLog(s)).includes('agents.mjs'), 'no agents fetch: ' + await nodeLog(s));
  assert.equal(await read(path.join(s.dir, 'pnpm.log')), '', 'no pnpm install or build');
  assert.equal(await starts(s), 0, 'started at the next connect, not here');
});

test('U8: on the slim P9, Keep says full (main installs the full P9), READ says slim, and stop stops only its daemon', { skip, timeout: 60000 }, async (t) => {
  const s = await background(t, 'allowed');
  const start = await read(s.start);
  await writeFile(s.start, start.split('\n').toSpliced(1, 0, 'slim=1').join('\n'));
  const r = await remoteMode('test-host', 'keep', path.join(s.bin, 'ssh'));
  assert.equal(r.phase, 'full');
  assert.equal(await read(s.lingerLog), '', 'no linger, no service: the full install does that');
  assert.ok(existsSync(path.join(s.runDir, 'background')));
  const said = await sh(s, ['-c', READ], { ...s.env, XDG_RUNTIME_DIR: s.run });
  assert.deepEqual(said.out.split('\n').slice(0, 3), [s.runDir, 'slim', '{}']);
  const stopped = await sh(s, [s.start, 'stop']);
  assert.equal(stopped.code, 0, stopped.out);
  assert.ok(!existsSync(path.join(s.runDir, 'p9-foundation', 'desktop.json')), 'its daemon stopped');
  // The full P9's READ (no slim=1) says nothing more.
  await writeFile(s.start, start);
  const full = await sh(s, ['-c', READ], { ...s.env, XDG_RUNTIME_DIR: s.run });
  assert.notEqual(full.out.split('\n')[1], 'slim');
});
