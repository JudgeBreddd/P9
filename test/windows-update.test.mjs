// Windows with no window open installs the release's own installer (apps/server/windows-update.mjs), with a loopback release and a
// stand-in for the installer's start. The real installer runs in .github/workflows/windows-installer.yaml.
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { promisify } from 'node:util';
import { DatabaseSync } from 'node:sqlite';
import { childEnv } from '../apps/server/child-env.mjs';
import { createFleetEngine } from '../apps/server/fleet-engine.mjs';
import { windowsJobCommand } from '../apps/server/process-tree.mjs';
import { createWindowsUpdate, installCommand, launch, installedDaemon, installerHash } from '../apps/server/windows-update.mjs';

const V = '0.3.0', NAME = `p9-event-horizon-${V}-windows-x64.exe`, BODY = Buffer.alloc(300_000, 'p9');
const sha = (data) => createHash('sha512').update(data).digest('base64');
const feed = (hash = sha(BODY), version = V) => `version: ${version}\nfiles:\n  - url: p9-event-horizon-${V}-windows-arm64.exe\n    sha512: ${sha('arm')}\n    size: 3\n  - url: ${NAME}\n    sha512: ${hash}\n    size: 300000\npath: ${NAME}\nsha512: ${sha('top')}\nreleaseDate: '2026-12-25T00:00:00.000Z'\n`;
const until = async (check, what) => { for (const end = Date.now() + 10_000; Date.now() < end; await new Promise((r) => setTimeout(r, 10))) { const v = check(); if (v) return v; } assert.fail('timed out: ' + what); };

async function machine(t, { yml = feed(), run = async () => true, ended = true, up = 60_000 } = {}) {
  const ownership = await mkdtemp(path.join(os.tmpdir(), 'p9-win-')), m = { ownership, ran: [], held: false, open: false, up };
  const server = createServer((req, res) => {
    const body = req.url === `/v${V}/latest.yml` ? yml : req.url === `/v${V}/${NAME}` ? BODY : null;
    res.writeHead(body ? 200 : 404); res.end(body ?? '');
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r)); t.after(() => { server.closeAllConnections(); server.close(); });
  m.make = () => createWindowsUpdate({ ownership, downloads: `http://127.0.0.1:${server.address().port}/`, arch: 'x64', installMs: 50, up: () => m.up,
    run: async (file) => { m.ran.push(path.basename(file)); assert.deepEqual(await readFile(file), BODY); assert.equal(m.held, true); return run(); },
    update: { letGo: () => { m.held = false; }, turnsEnd: async (tell, on) => { tell(1); await m.turns; const ok = ended && on(); m.held = ok; return ok; } } });
  m.it = m.make();
  m.go = (at = 5) => m.it.start(V, at, () => m.open);
  m.end = (state) => until(() => m.it.state(V)?.state === state && m.it.state(V), state);
  return m;
}

test('it checks the installer, waits for the turns and starts it once for one approval', async (t) => {
  let free; const m = await machine(t); m.turns = new Promise((r) => { free = r; });
  assert.equal(await m.go(), null); assert.deepEqual(await m.go(), { error: 'update-running' });
  assert.deepEqual(await m.end('waiting-turns'), { state: 'waiting-turns', turns: 1 }); assert.deepEqual(m.ran, []);
  free(); await until(() => m.ran.length, 'the start'); assert.deepEqual(m.ran, [NAME]);
  // The installer never ended this daemon: it says so and lets turns start; the daemon that comes back does not try again.
  assert.equal((await m.end('failed')).error, 'install-not-finished'); assert.equal(m.held, false);
  m.it = m.make(); assert.deepEqual(await m.go(), { error: 'install-not-finished' }); assert.equal(m.ran.length, 1);
  assert.equal(await m.go(6), null, 'a new press tries again'); await until(() => m.ran.length === 2, 'the second start');
});

test('an installer that is not the listed one, a feed without it, and turns that never end start nothing', async (t) => {
  for (const [with_, error] of [[{ yml: feed(sha('other')) }, 'installer-changed'], [{ yml: feed(sha(BODY), '0.2.9') }, 'installer-not-listed'], [{ yml: null }, 'download-failed'], [{ ended: false }, 'turn-never-ended']]) {
    const m = await machine(t, with_); assert.equal(await m.go(), null);
    assert.equal((await m.end('failed')).error, error); assert.deepEqual(m.ran, []); assert.equal(m.held, false);
    if (error === 'installer-changed') assert.equal(existsSync(path.join(m.ownership, 'update', NAME)), false);
  }
  const stopped = await machine(t); await stopped.it.start(V, 5, () => false, async () => false);
  assert.equal((await stopped.end('failed')).error, 'press-stopped'); assert.deepEqual(stopped.ran, []); assert.equal(stopped.held, false);
  const m = await machine(t, { run: async () => false }); await m.go();
  assert.equal((await m.end('failed')).error, 'installer-not-started'); assert.equal(m.held, false);
});

test('a window opened meanwhile, or open since before this daemon started, is asked instead', async (t) => {
  const m = await machine(t, { up: 0 }), db = new DatabaseSync(':memory:');
  const engine = createFleetEngine({ db, root: '/none', update: { status: async () => ({ supported: false }), supported: () => false }, installer: m.it });
  await engine.refresh(); assert.equal(engine.quiet(), true);
  assert.equal(await engine.start(V, false, 5), null); assert.equal(engine.state(V, 5).state, 'downloading');
  await engine.window({ installs: true }); m.up = 60_000;
  await until(() => engine.state(V, 5) === null, 'the engine starts over'); assert.deepEqual(m.ran, []);
  await engine.start(V, false, 5);
  assert.equal(engine.state(V, 5).state, 'asking'); assert.equal((await engine.window({ installs: true })).update.version, V);
});

test('only the daemon the installer put there, and the command it runs', () => {
  const root = 'C:\\Users\\A\\AppData\\Local\\P9', at = (node, state = root + '\\runtime', platform = 'win32') => installedDaemon({ state, platform, node, root });
  assert.equal(at('c:\\users\\a\\appdata\\local\\p9\\daemon\\0.2.0\\node.exe'), true);
  assert.equal(at('C:\\Program Files\\nodejs\\node.exe'), false);
  assert.equal(at(root + '\\daemon\\0.2.0\\node.exe', 'C:\\Users\\A\\AppData\\Local\\p9-dev\\runtime'), false);
  assert.equal(at(root + '\\daemon\\0.2.0\\node.exe', undefined, 'linux'), false);
  const script = Buffer.from(installCommand("C:\\Users\\O'Brien\\a b.exe", { SystemRoot: 'C:\\Windows' }).at(-1), 'base64').toString('utf16le');
  assert.match(script, /-FilePath 'C:\\Users\\O''Brien\\a b\.exe' -ArgumentList '--updated','\/S'/);
  assert.match(script, /finally \{ & 'C:\\Windows\\System32\\schtasks\.exe' \/Run \/TN 'P9 Foundation' \}$/);
  assert.equal(installerHash(feed(), V, NAME), sha(BODY)); assert.equal(installerHash(feed(), V, NAME.replace('x64', 'ia32')), null);
});

// The real launch, with a stand-in for the installer: it runs, with the installer's arguments, in a console with no window.
test('Windows starts the installer with its arguments', { skip: process.platform !== 'win32', timeout: 120_000 }, async (t) => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "p9 win'")), ran = path.join(dir, 'ran.txt'), file = path.join(dir, 'installer.cmd');
  t.after(() => rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }));
  await writeFile(file, '@echo %*>"%~dp0ran.txt"\r\n');
  assert.equal(await launch(file), true);
  let text = '';
  for (const end = Date.now() + 60_000; Date.now() < end && !text; await new Promise((r) => setTimeout(r, 200))) text = await readFile(ran, 'utf8').catch(() => '');
  assert.equal(text.trim(), '--updated /S');
});

// From the daemon as its task runs it (windows-host.ps1 -Mode Daemon, whose processes only their owner may open): the installer's own
// scripts ask Windows' services for the running programs and the scheduled tasks, and are answered.
test('Windows answers the installer that the daemon started', { skip: process.platform !== 'win32', timeout: 180_000 }, async (t) => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'p9-win-')), said = path.join(dir, 'said.txt'), start = path.join(dir, 'start.mjs'), file = path.join(dir, 'installer.cmd');
  t.after(() => rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }));
  await writeFile(path.join(dir, 'ask.ps1'), `$ErrorActionPreference = 'Stop'
$lines = foreach ($ask in { Get-CimInstance Win32_Process -Filter "Name = 'node.exe'" }, { Get-ScheduledTask -TaskPath '\\*' }, { Get-Process node }) {
  try { "$ask".Trim().Split(' ')[0] + ' ' + (@(& $ask).Count -gt 0) } catch { "$ask".Trim().Split(' ')[0] + ' ' + $_.Exception.Message.Trim() } }
[IO.File]::WriteAllLines("$PSScriptRoot\\said.tmp", [string[]]$lines); Move-Item "$PSScriptRoot\\said.tmp" "$PSScriptRoot\\said.txt"
`);
  await writeFile(file, '@powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%~dp0ask.ps1"\r\n');
  await writeFile(start, `import { launch } from ${JSON.stringify(new URL('../apps/server/windows-update.mjs', import.meta.url).href)};\nprocess.exit(await launch(${JSON.stringify(file)}) ? 0 : 1);\n`);
  const [command, ...args] = windowsJobCommand([process.execPath, start], childEnv(), 'Daemon');
  await promisify(execFile)(command, args, { windowsHide: true });
  let text = '';
  for (const end = Date.now() + 90_000; Date.now() < end && !text; await new Promise((r) => setTimeout(r, 200))) text = await readFile(said, 'utf8').catch(() => '');
  assert.deepEqual(text.trim().split(/\r?\n/), ['Get-CimInstance True', 'Get-ScheduledTask True', 'Get-Process True']);
});
