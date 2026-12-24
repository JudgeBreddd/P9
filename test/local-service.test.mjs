// This machine's service from the window (apps/desktop/local-service.mjs), run with stand-ins for what main owns: the
// Windows task calls, the dialog, the daemon. Before F10 and O12: these replace the text slices of main.mjs's wake()
// and Restart/Repair in maintenance and release-install, so moving the code breaks no test. Every step goes into one log.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { localService } from '../apps/desktop/local-service.mjs';
import { unitOf, windowsTaskName } from '../apps/server/windows.mjs';

const DAILY = 'C:\\Users\\u\\AppData\\Local\\P9\\p9-foundation', DEV = 'C:\\Users\\u\\AppData\\Local\\p9-dev\\runtime';

// tasks: unit -> the task Windows has ({ execute }) or null. repairs: what repairWindowsTask answers.
async function world(t, { platform = 'win32', localState = DAILY, tasks = {}, repairs = true, isPackaged = true, serverHost = null, answer = 1 } = {}) {
  const resources = await mkdtemp(path.join(os.tmpdir(), 'p9-ls-'));
  t.after(() => rm(resources, { recursive: true, force: true }));
  await mkdir(path.join(resources, 'daemon', 'scripts'), { recursive: true });
  await writeFile(path.join(resources, 'daemon', 'scripts', 'install-windows.ps1'), '');
  const log = [];
  const io = {
    platform, isPackaged, resources, localState, state: localState, serverHost, server: null, unitOf, windowsTaskName,
    windowsTask: async unit => { log.push('task ' + unit); return tasks[unit] ?? null; },
    repairWindowsTask: async (res, folder, unit) => { log.push('repair ' + [res === resources ? 'resources' : res, folder, unit].join(' ')); return repairs; },
    restartWindowsTask: async state => { log.push('restart task ' + state); await local.wake(); return { ok: true }; },
    restartLinuxService: async state => { log.push('restart unit ' + state); return { ok: true }; },
    repairLinuxService: async state => { log.push('repair unit ' + state); return { ok: true }; },
    execFile: (file, args) => log.push([file, ...args].join(' ')),
    health: async () => ({ boot: 'b1' }),
    daemonRequest: async (_s, method, route) => { log.push(method + ' ' + route); return { status: 200 }; },
    answered: async () => { log.push('answered'); return { ok: true }; },
    restartServer: async host => { log.push('restart remote ' + host); return true; },
    ask: async options => { log.push('ask ' + options.title); return { response: answer }; },
  };
  const local = localService(io);
  return { io, local, log };
}
// wake() looks at most every 30 s: the next look, 31 s on.
const later = async (f) => { const now = Date.now; Date.now = () => now() + 31000; try { return await f(); } finally { Date.now = now; } };

test('wake: the daily task not answering is started; a missing or stale one is repaired once per launch, then left', async (t) => {
  const ok = await world(t, { tasks: { 'p9-foundation': { execute: 'conhost.exe' } } });
  await ok.local.wake();
  assert.deepEqual(ok.log, ['task p9-foundation', 'schtasks.exe /Run /TN P9 Foundation']);
  assert.equal(ok.local.reason(), 'not-answering');
  await ok.local.wake();
  assert.equal(ok.log.length, 2, 'at most every 30 s');
  const missing = await world(t, { repairs: false });
  await missing.local.wake();
  assert.deepEqual(missing.log, ['task p9-foundation', 'repair resources  ']);
  assert.equal(missing.local.reason(), 'task-missing', 'a repair that failed says so');
  await later(() => missing.local.wake());
  assert.deepEqual(missing.log.slice(2), ['task p9-foundation'], 'once per launch, no retry loop');
  const stale = await world(t, { tasks: { 'p9-foundation': { execute: 'powershell.exe' } } });
  await stale.local.wake();
  assert.deepEqual(stale.log, ['task p9-foundation', 'repair resources  ']);
  assert.equal(stale.local.reason(), 'not-answering', 'repaired');
  const source = await world(t, { isPackaged: false, tasks: { 'p9-foundation': { execute: 'powershell.exe' } } });
  await source.local.wake();
  assert.deepEqual(source.log, ['task p9-foundation', 'schtasks.exe /Run /TN P9 Foundation'], 'a source checkout never repairs');
  assert.equal(source.local.reason(), 'task-stale');
});

test('wake: a dev window wakes its own task and never repairs the daily one', async (t) => {
  const dev = await world(t, { localState: DEV, tasks: { 'p9-dev': { execute: 'conhost.exe' } } });
  await dev.local.wake();
  assert.deepEqual(dev.log, ['task p9-dev', 'schtasks.exe /Run /TN P9 p9-dev']);
  const gone = await world(t, { localState: DEV });
  await gone.local.wake();
  assert.deepEqual(gone.log, ['task p9-dev'], 'no repair, no /Run');
  assert.equal(gone.local.reason(), 'task-missing');
});

test('wake: nothing while Change the folder holds it, while the window is on a remote, or during a Windows restart', async (t) => {
  const w = await world(t, { tasks: { 'p9-foundation': { execute: 'conhost.exe' } } });
  w.local.hold(true);
  await w.local.wake();
  assert.deepEqual(w.log, [], 'held');
  w.local.hold(false);
  await w.local.wake();
  assert.deepEqual(w.log, ['task p9-foundation', 'schtasks.exe /Run /TN P9 Foundation'], 'let go');
  const remote = await world(t, { serverHost: 'box', tasks: { 'p9-foundation': { execute: 'conhost.exe' } } });
  await remote.local.wake();
  assert.deepEqual(remote.log, [], 'that daemon is not this machine\'s task');
  // The fake restartWindowsTask calls wake() in the middle: it does nothing, so the old task is not started again.
  const r = await world(t, { tasks: { 'p9-foundation': { execute: 'conhost.exe' } } });
  assert.deepEqual(await later(() => r.local.service(false)), { ok: true });
  assert.deepEqual(r.log, ['ask Restart P9?', 'POST /stop-all', 'restart task ' + DAILY]);
  await later(() => r.local.wake());
  assert.deepEqual(r.log.slice(3), ['task p9-foundation', 'schtasks.exe /Run /TN P9 Foundation'], 'let go after the restart');
});

test('Restart and Repair: a dev window\'s missing task is refused before any dialog; each passes its own unit on', async (t) => {
  for (const repair of [false, true]) {
    const gone = await world(t, { localState: DEV });
    assert.deepEqual(await gone.local.service(repair), { error: 'dev-task-missing' });
    assert.deepEqual(gone.log, ['task p9-dev'], 'no dialog');
  }
  const dev = await world(t, { localState: DEV, tasks: { 'p9-dev': { execute: 'conhost.exe' } } });
  assert.deepEqual(await dev.local.service(true), { ok: true });
  assert.deepEqual(dev.log, ['task p9-dev', 'ask Repair P9?', 'POST /stop-all', 'repair resources  p9-dev', 'answered']);
  const daily = await world(t);
  await daily.local.service(true);
  assert.deepEqual(daily.log, ['ask Repair P9?', 'POST /stop-all', 'repair resources  p9-foundation', 'answered'], 'the daily task is not looked up first');
  const cancel = await world(t, { answer: 0 });
  assert.deepEqual(await cancel.local.service(false), { cancelled: true });
  assert.deepEqual(cancel.log, ['ask Restart P9?']);
  for (const platform of ['linux', 'darwin']) { // teh.mjs picks the unit or the Mac's LaunchAgent
    const own = await world(t, { platform, localState: '/s' });
    await own.local.service(false); await own.local.service(true);
    assert.deepEqual(own.log, ['ask Restart P9?', 'POST /stop-all', 'restart unit /s', 'ask Repair P9?', 'POST /stop-all', 'repair unit /s'], platform);
  }
});

test('Restart on a remote restarts the remote daemon, never this machine\'s task; Repair there is refused', async (t) => {
  const r = await world(t, { serverHost: 'box', tasks: { 'p9-foundation': { execute: 'conhost.exe' } } });
  r.io.server = { check: async () => { r.log.push('check'); return { boot: 'b1' }; } };
  let asked;
  r.io.ask = async options => { asked = options; r.log.push('ask ' + options.title); return { response: 1 }; };
  assert.deepEqual(await r.local.service(true), { error: 'server-mode-local-only' });
  assert.deepEqual(await r.local.service(false), { ok: true });
  assert.deepEqual(r.log, ['ask Restart P9?', 'POST /stop-all', 'check', 'restart remote box', 'answered']);
  assert.match(asked.message + ' ' + asked.detail, /^Restart P9 on box\? Running chats, scripts and terminals on the remote stop/);
  r.io.server = null;
  assert.deepEqual(await r.local.service(false), { error: 'restart-failed' }, 'the remote went away meanwhile');
});

test('Restart and Repair: a daemon that refuses Stop All is left running, one that does not answer is restarted anyway, no installer script is refused', async (t) => {
  const refused = await world(t);
  refused.io.daemonRequest = async () => { refused.log.push('POST /stop-all'); return { status: 500 }; };
  assert.deepEqual(await refused.local.service(false), { error: 'stop-all-failed' });
  assert.deepEqual(refused.log, ['ask Restart P9?', 'POST /stop-all'], 'not restarted');
  const hung = await world(t);
  hung.io.daemonRequest = async () => { hung.log.push('POST /stop-all'); throw new Error('timeout'); };
  assert.deepEqual(await hung.local.service(false), { ok: true });
  assert.deepEqual(hung.log, ['ask Restart P9?', 'POST /stop-all', 'restart task ' + DAILY], 'a hung daemon has a way back');
  const bare = await world(t);
  await rm(path.join(bare.io.resources, 'daemon'), { recursive: true });
  assert.deepEqual(await bare.local.service(true), { error: 'service-missing' });
  assert.deepEqual(bare.log, [], 'no dialog');
});

test('wake looks at the folder this machine started on, Restart and Repair at the one in use now', async (t) => {
  // state follows Change the folder; localState is the folder main started with. Both stay as main had them.
  const w = await world(t, { tasks: { 'p9-foundation': { execute: 'conhost.exe' }, 'p9-dev': { execute: 'conhost.exe' } } });
  w.io.state = DEV;
  await w.local.wake();
  assert.deepEqual(await w.local.service(true), { ok: true });
  assert.deepEqual(w.log, ['task p9-foundation', 'schtasks.exe /Run /TN P9 Foundation', 'task p9-dev', 'ask Repair P9?', 'POST /stop-all', 'repair resources  p9-dev', 'answered']);
});
