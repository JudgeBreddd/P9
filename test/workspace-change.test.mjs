// Setup's Change the folder (apps/desktop/workspace-change.mjs), run with stand-ins for what main owns: the dialogs, the daemon,
// the service scripts. Before F10 and O12 (PR 2): these replace the text slices of main.mjs in dev-root, maintenance and
// release-install, so moving the code breaks no test. Every step goes into one log, so an order is checked, not only a result.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, realpath, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { changeWorkspace } from '../apps/desktop/workspace-change.mjs';

// starts: the new folder's service comes up; answers: the daemon then names it in /health (Windows: the script can succeed
// while the daemon never answers on the new folder).
async function world(t, platform, { starts = true, answers = starts, devTask = true, unit = 'p9-foundation' } = {}) {
  const dir = await realpath(await mkdtemp(path.join(os.tmpdir(), 'p9-wc-')));
  t.after(() => import('node:fs/promises').then(f => f.rm(dir, { recursive: true, force: true })));
  const home = path.join(dir, 'home'), state = path.join(dir, 'p9', 'state'), resources = path.join(dir, 'res');
  const old = path.join(home, 'old'), next = path.join(home, 'next');
  for (const d of [old, next, path.join(state, 'inside'), path.join(dir, 'p9', 'other'), path.join(resources, 'daemon', 'scripts'), path.join(home, '.config', 'systemd', 'user')]) await mkdir(d, { recursive: true });
  await writeFile(path.join(resources, 'daemon', 'scripts', 'install-windows.ps1'), '');
  await writeFile(path.join(home, '.config', 'systemd', 'user', 'p9-foundation.service'),
    `[Service]\nExecStart="/opt/p9/node" "/opt/p9/apps/server/main.mjs" "--workspace" "${old}"\nEnvironment="PATH=/opt/p9/bin"\n`);
  const log = [];
  let workspace = old, held = false;
  const io = {
    platform, serverHost: null, state, home, resources,
    health: async () => ({ workspace }),
    daemonRequest: async (_s, method, route) => { log.push(method + ' ' + route); return { status: 200 }; },
    unitFor: () => unit + '.service', unitOf: () => unit,
    windowsTask: async name => { log.push('task ' + name); return devTask ? { execute: 'conhost.exe' } : null; },
    repairWindowsTask: async (_r, folder, task) => {
      log.push(`repair ${path.basename(folder)} ${task} held=${held}`);
      if (answers || folder === old) workspace = folder;
      return starts || folder === old;
    },
    execFile: (node, [script, ...more], opts, done) => {
      log.push(`${path.basename(script)} ${more.map(m => path.isAbsolute(m) ? path.basename(m) : m).join(' ')} PATH=${opts.env.PATH}`);
      const fail = !starts && script.endsWith('install-service.mjs') && more[0] === next;
      setImmediate(() => done(fail ? Object.assign(new Error('x'), { code: 1 }) : null, '', fail ? 'note\nError: daemon-not-answering' : ''));
    },
    setUpMac: async ({ workspace: folder, force }) => {
      log.push(`set up ${path.basename(folder)} force=${force}`);
      if (!starts && folder === next) return { error: 'service-refused', detail: 'Bootstrap failed: 5' };
      if (answers || folder === old) workspace = folder;
      return { ok: true, changed: true };
    },
    devToWorkspace: () => log.push('dev to workspace'),
    hold: on => { held = on; log.push('hold ' + on); },
    pick: async from => { log.push('pick from ' + path.basename(from)); return next; },
    confirm: async folder => { log.push('confirm ' + path.basename(folder)); return true; },
  };
  return { io, log, old, next, home, state, held: () => held };
}
const fast = { waitMs: 50, stepMs: 5 };

test('workspace change, Linux: Stop All, the unit\'s own scripts with its PATH, then Dev Focus goes to the new workspace', async t => {
  const w = await world(t, 'linux');
  assert.deepEqual(await changeWorkspace(w.io, fast), { workspace: w.next, changed: true });
  assert.deepEqual(w.log, ['pick from old', 'confirm next', 'POST /stop-all', 'uninstall-service.mjs --keep-menu PATH=/opt/p9/bin',
    'install-service.mjs next PATH=/opt/p9/bin', 'dev to workspace']);
});

test('workspace change, Linux: a new folder that does not start puts the old one back, Dev Focus untouched', async t => {
  const w = await world(t, 'linux', { starts: false });
  assert.deepEqual(await changeWorkspace(w.io, fast), { error: 'workspace-not-started', detail: 'Error: daemon-not-answering', workspace: w.old });
  assert.deepEqual(w.log.slice(-2), ['install-service.mjs next PATH=/opt/p9/bin', 'install-service.mjs old PATH=/opt/p9/bin']);
  assert.ok(!w.log.includes('dev to workspace'));
});

test('workspace change, Windows: Stop All, then the script with wake() held off, then Dev Focus goes to the new workspace', async t => {
  const w = await world(t, 'win32');
  assert.deepEqual(await changeWorkspace(w.io, fast), { workspace: w.next, changed: true });
  assert.deepEqual(w.log, ['pick from old', 'confirm next', 'POST /stop-all', 'hold true', 'repair next p9-foundation held=true', 'dev to workspace', 'hold false']);
});

test('workspace change, Windows: a new folder that does not start runs the script on the old folder, and wake() is free again', async t => {
  const w = await world(t, 'win32', { starts: false });
  assert.deepEqual(await changeWorkspace(w.io, fast), { error: 'workspace-not-started', detail: 'install-windows.ps1 failed (service-install.log)', workspace: w.old });
  assert.deepEqual(w.log.slice(2), ['POST /stop-all', 'hold true', 'repair next p9-foundation held=true', 'repair old p9-foundation held=true', 'hold false']);
  assert.equal(w.held(), false);
});

test('workspace change, Mac: Stop All, then its service on the new folder; one that is refused or never answers puts the old one back', async t => {
  const w = await world(t, 'darwin');
  assert.deepEqual(await changeWorkspace(w.io, fast), { workspace: w.next, changed: true });
  assert.deepEqual(w.log, ['pick from old', 'confirm next', 'POST /stop-all', 'set up next force=true', 'dev to workspace']);
  for (const [how, detail] of [[{ starts: false }, 'Bootstrap failed: 5'], [{ answers: false }, 'daemon-not-answering']]) {
    const bad = await world(t, 'darwin', how);
    assert.deepEqual(await changeWorkspace(bad.io, fast), { error: 'workspace-not-started', detail, workspace: bad.old });
    assert.deepEqual(bad.log.slice(2), ['POST /stop-all', 'set up next force=true', 'set up old force=true']);
  }
  const dev = await world(t, 'darwin', { unit: 'p9-dev' });
  assert.deepEqual(await changeWorkspace(dev.io, fast), { error: 'workspace-change-unsupported', workspace: dev.old });
});

test('workspace change: refusals come before any dialog or any stop', async t => {
  const dev = await world(t, 'win32', { devTask: false, unit: 'p9-dev' });
  assert.deepEqual(await changeWorkspace(dev.io, fast), { error: 'dev-task-missing', workspace: dev.old }, 'a dev window whose task is missing');
  assert.deepEqual(dev.log, ['task p9-dev'], 'no picker');
  const devLinux = await world(t, 'linux', { unit: 'p9-dev' });
  assert.deepEqual(await changeWorkspace(devLinux.io, fast), { error: 'workspace-change-unsupported', workspace: devLinux.old });
  const remote = await world(t, 'linux');
  assert.deepEqual(await changeWorkspace({ ...remote.io, serverHost: 'box' }, fast), { error: 'server-mode-local-only' });
  for (const [why, pick] of [['home', w => w.home], ['the state folder', w => w.state], ['inside the state folder', w => path.join(w.state, 'inside')], ['a root', () => '/']]) {
    const w = await world(t, 'linux');
    assert.equal((await changeWorkspace({ ...w.io, pick: async () => pick(w) }, fast)).error, 'workspace-refused', why);
    assert.ok(!w.log.includes('POST /stop-all'), why + ': nothing stopped');
  }
  // A sibling of the state folder, inside its parent: refused on Windows only (that parent is %LOCALAPPDATA%\\P9).
  const sibling = w => path.join(path.dirname(w.state), 'other');
  const winParent = await world(t, 'win32');
  assert.equal((await changeWorkspace({ ...winParent.io, pick: async () => sibling(winParent) }, fast)).error, 'workspace-refused',
    "on Windows the state folder's parent (%LOCALAPPDATA%\\P9) too");
  const linuxSibling = await world(t, 'linux');
  assert.deepEqual(await changeWorkspace({ ...linuxSibling.io, pick: async () => sibling(linuxSibling) }, fast), { workspace: sibling(linuxSibling), changed: true }, 'on Linux that folder is allowed');
  const no = await world(t, 'linux');
  assert.deepEqual(await changeWorkspace({ ...no.io, confirm: async () => false }, fast), { workspace: no.old }, 'Cancel on the confirm');
  assert.deepEqual(no.log, ['pick from old'], 'nothing stopped or run');
  const cancel = await world(t, 'linux');
  assert.deepEqual(await changeWorkspace({ ...cancel.io, pick: async () => null }, fast), { workspace: cancel.old }, 'Cancel on the picker');
});

test('workspace change, Windows: the script runs but the daemon never answers on the new folder: the old folder goes back', async t => {
  const w = await world(t, 'win32', { answers: false });
  assert.deepEqual(await changeWorkspace(w.io, fast), { error: 'workspace-not-started', detail: 'daemon-not-answering', workspace: w.old });
  assert.deepEqual(w.log.slice(-3), ['repair next p9-foundation held=true', 'repair old p9-foundation held=true', 'hold false']);
  assert.ok(!w.log.includes('dev to workspace'));
});

test('workspace change, Windows dev window (p9-dev with its task): both script runs name the dev task', async t => {
  const w = await world(t, 'win32', { unit: 'p9-dev', starts: false });
  assert.deepEqual(await changeWorkspace(w.io, fast), { error: 'workspace-not-started', detail: 'install-windows.ps1 failed (service-install.log)', workspace: w.old });
  assert.deepEqual(w.log, ['task p9-dev', 'pick from old', 'confirm next', 'POST /stop-all', 'hold true', 'repair next p9-dev held=true', 'repair old p9-dev held=true', 'hold false']);
});
