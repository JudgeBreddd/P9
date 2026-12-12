// The desktop's black box (p9-events.jsonl in its profile folder, apps/server/events.cjs): start.cjs records a start, a
// crash at import (and counts it as a failed start), a stop at quit and, at the next start, a run that never stopped;
// main.mjs records a stop at a Windows session end, a gone window or GPU process, a hang with its stack, and the recovery.
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { _electron } from '@playwright/test';
import { root } from './helpers.mjs';

const start = path.join(root, 'apps/desktop/start.cjs'), { version } = createRequire(import.meta.url)('../package.json');
const until = async (check, ms = 15000) => { const end = Date.now() + ms; while (!(await check())) { if (Date.now() > end) return false; await new Promise((r) => setTimeout(r, 100)); } return true; };
const read = async (profile) => (await readFile(path.join(profile, 'p9-events.jsonl'), 'utf8').catch(() => '')).split('\n').filter(Boolean).map((line) => JSON.parse(line));
const env = (extra = {}) => { const out = { ...process.env, P9_SAMPLE_DATA: '1', ...extra }; delete out.ELECTRON_RUN_AS_NODE; if (!extra.P9_TEST_MAIN) delete out.P9_TEST_MAIN; return out; };
// The test's apps; its profile goes once they have all closed.
const apps = [];
const profile = async (t) => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'p9-events-desktop-'));
  t.after(async () => {
    for (const app of apps.splice(0)) await app.close().catch(() => {});
    await rm(dir, { recursive: true, force: true, maxRetries: 5 }).catch(() => {});
  });
  return dir;
};
const launch = async (dir) => {
  const app = await _electron.launch({ args: [start, '--user-data-dir=' + dir], env: env(), timeout: 15000 });
  apps.push(app);
  // Loaded first: a window that crashes or quits while its page loads fails createDesktop, which start.cjs records as a crash.
  const page = await app.firstWindow({ timeout: 15000 });
  assert.ok(await until(() => app.evaluate(({ BrowserWindow }) => !BrowserWindow.getAllWindows()[0].webContents.isLoading())));
  return { app, page };
};
// On Windows the whole tree goes (taskkill /T): a main killed alone leaves its GPU, window and crash-handler processes
// running a while, and the next launch on that profile can lose the single-instance lock and exit at once.
const kill = async (app) => {
  const exited = new Promise((resolve) => app.process().on('exit', resolve));
  if (process.platform === 'win32') spawnSync('taskkill', ['/pid', String(app.process().pid), '/T', '/F'], { stdio: 'ignore' });
  else app.process().kill('SIGKILL');
  await exited;
};
// A launch right after a kill: tried again for up to 10 s while the lock is still held, as a person reopening it would.
const relaunch = async (dir) => {
  for (let tries = 1; ; tries++) {
    try { return await launch(dir); } catch (error) {
      if (tries >= 5 || !/failed to launch/i.test(error.message)) throw error;
      await new Promise((resolve) => setTimeout(resolve, 2000));
    }
  }
};
// The pid main records: on Windows Playwright's process() is not main itself, so the app is asked.
const mainPid = (app) => app.evaluate(() => process.pid);
const shown = async (dir) => JSON.stringify(await read(dir)).slice(0, 600);

test('black box desktop: a crash at import records start then crash with its message and stack, and counts a failed start', { timeout: 60000 }, async (t) => {
  const dir = await profile(t), electron = createRequire(import.meta.url)('electron');
  const child = spawn(electron, [start, '--user-data-dir=' + dir], { env: env({ P9_TEST_MAIN: path.join(root, 'test/fixtures/throws-at-import.mjs') }), stdio: 'ignore' });
  const code = await new Promise((resolve) => child.on('exit', resolve));
  assert.equal(code, 1);
  const [first, crash, ...rest] = await read(dir);
  assert.deepEqual(rest.filter((event) => event.proc === 'main'), [], await shown(dir));
  assert.deepEqual([first.kind, first.proc, first.version, first.pid], ['start', 'main', version, child.pid]);
  assert.deepEqual([crash.kind, crash.proc, crash.reason, crash.pid], ['crash', 'main', 'p9 test: main failed at import', child.pid]);
  assert.match(crash.stack, /throws-at-import\.mjs/);
  const state = JSON.parse(await readFile(path.join(dir, 'update-state.json'), 'utf8'));
  assert.deepEqual([state.failed, state.pending], [{ [version]: 1 }, null]);
});

test('black box desktop: a crashed window and a killed GPU process record gone with their reason and exit code', { timeout: 60000 }, async (t) => {
  const dir = await profile(t), { app } = await launch(dir);
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].webContents.forcefullyCrashRenderer());
  assert.ok(await until(async () => (await read(dir)).some((event) => event.kind === 'gone' && event.proc === 'window')), await shown(dir));
  const gpu = await app.evaluate(({ app: electronApp }) => {
    const found = electronApp.getAppMetrics().find((metric) => metric.type === 'GPU');
    if (found) process.kill(found.pid, 'SIGKILL');
    return found?.pid ?? null;
  });
  assert.ok(gpu, 'a GPU process to kill');
  assert.ok(await until(async () => (await read(dir)).some((event) => event.kind === 'gone' && event.proc === 'gpu')), await shown(dir));
  for (const gone of (await read(dir)).filter((event) => event.kind === 'gone')) {
    assert.equal(typeof gone.reason, 'string');
    assert.equal(typeof gone.exitCode, 'number');
  }
});

test('black box desktop: a killed main records crash no-stop at the next start; a quit records stop', { timeout: 90000 }, async (t) => {
  const dir = await profile(t), first = await launch(dir), pid = await mainPid(first.app);
  await kill(first.app);
  const second = await relaunch(dir), again = await mainPid(second.app);
  const crash = (await read(dir)).find((event) => event.kind === 'crash');
  assert.deepEqual([crash?.proc, crash?.reason, crash?.pid, crash?.version, crash?.exitCode], ['main', 'no-stop', pid, version, null], await shown(dir));
  assert.ok(Date.parse(crash.lastSeen) > 0);
  await second.app.close();
  const main = (await read(dir)).filter((event) => event.proc === 'main');
  assert.deepEqual(main.map((event) => [event.kind, event.pid]), [['start', pid], ['crash', pid], ['start', again], ['stop', again]]);
});

test('black box desktop: a Windows session end records stop, so the next start finds no crash', { timeout: 90000 }, async (t) => {
  // Windows ends the app at a shutdown, restart or log-off without will-quit: session-end, then the process is gone.
  const dir = await profile(t), first = await launch(dir), pid = await mainPid(first.app);
  await first.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].emit('session-end'));
  await kill(first.app);
  await relaunch(dir);
  const main = (await read(dir)).filter((event) => event.proc === 'main');
  assert.deepEqual(main.map((event) => [event.kind, event.reason, event.pid === pid]),
    [['start', undefined, true], ['stop', 'session-end', true], ['start', undefined, false]], await shown(dir));
});

test('black box desktop: a hang records the stack the window is stuck in, then recovered', { timeout: 60000 }, async (t) => {
  const dir = await profile(t), { app, page } = await launch(dir);
  // Not awaited: the window runs this for 8 s while main asks for its stack.
  await app.evaluate(({ BrowserWindow }) => { BrowserWindow.getAllWindows()[0].webContents.executeJavaScript('(function stuckHere(){const e=Date.now()+8000;while(Date.now()<e){}})()'); });
  await new Promise((resolve) => setTimeout(resolve, 1000));
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].webContents.emit('unresponsive'));
  assert.ok(await until(async () => (await read(dir)).some((event) => event.kind === 'hang')), await shown(dir));
  const hang = (await read(dir)).find((event) => event.kind === 'hang');
  assert.equal(hang.proc, 'window');
  assert.match(hang.stack ?? '', /stuckHere/, await shown(dir));
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].webContents.emit('responsive'));
  assert.ok(await until(async () => (await read(dir)).some((event) => event.kind === 'recovered')), await shown(dir));
  assert.match((await read(dir)).find((event) => event.kind === 'recovered').reason, /^after \d+ s$/);
  await page.evaluate(() => true); // the loop is over before the app quits
});

test('black box desktop: a hang that ends before its stack comes back records hang, then recovered, each at its own time', { timeout: 60000 }, async (t) => {
  const dir = await profile(t), { app } = await launch(dir);
  // Both in one turn of main's loop: responsive comes before the stack can.
  const [before, between] = await app.evaluate(({ BrowserWindow }) => {
    const contents = BrowserWindow.getAllWindows()[0].webContents, before = new Date().toISOString();
    contents.emit('unresponsive');
    const between = new Date().toISOString();
    contents.emit('responsive');
    return [before, between];
  });
  assert.ok(await until(async () => (await read(dir)).some((event) => event.kind === 'recovered')), await shown(dir));
  const window = (await read(dir)).filter((event) => event.proc === 'window');
  assert.deepEqual(window.map((event) => event.kind), ['hang', 'recovered'], await shown(dir));
  assert.ok(window[0].at >= before && window[0].at <= between, 'hang at the freeze: ' + window[0].at);
  assert.ok(window[1].at >= window[0].at);
});
