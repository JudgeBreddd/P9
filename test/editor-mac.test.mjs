// Dev Focus's editor server on a Mac, which has no systemd scope and no Windows job: all it started ends with it, terminals
// that left its group too, and one a crashed P9 left behind ends at the next start (apps/desktop/editor-host.mjs). The two
// functions run on Linux as well; the start itself is for a Mac.
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readdir, readFile, rm, stat, symlink, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { daemonEditor, EDITOR_COMMIT, endHostTree, endLeftHosts, startEditorHost } from '../apps/desktop/editor-host.mjs';
import { processStart } from '../apps/server/process-tree.mjs';

const skip = process.platform === 'win32' && 'a Job Object does this on Windows';
const runs = (pid) => { try { process.kill(pid, 0); return processStart(pid) !== null; } catch { return false; } };
const until = async (what, ok) => { for (const end = Date.now() + 10000; Date.now() < end; await new Promise((r) => setTimeout(r, 50))) if (await ok()) return; assert.fail(what); };
// What a host starts: a child in its group, and a shell that left the group and ignores SIGTERM, as an editor terminal does.
const TREE = `const { spawn } = require('node:child_process'), fs = require('node:fs');
const child = spawn('sleep', ['60'], { stdio: 'ignore' });
const shell = spawn(process.execPath, ['-e', "process.on('SIGTERM', () => {}); require('node:fs').writeFileSync(process.argv[1], ''); setInterval(() => {}, 1000)", process.env.PIDS + '.ready'], { stdio: 'ignore', detached: true });
fs.writeFileSync(process.env.PIDS, [process.pid, child.pid, shell.pid].join());
setInterval(() => {}, 1000);`;
async function tree(t) {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'p9-editor-tree-')), file = path.join(dir, 'pids');
  const host = spawn(process.execPath, ['-e', TREE], { detached: true, stdio: 'ignore', env: { ...process.env, PIDS: file } });
  let pids = [];
  t.after(async () => { for (const pid of pids) try { process.kill(pid, 'SIGKILL'); } catch {} await rm(dir, { recursive: true, force: true }); });
  await until('the tree did not start', () => existsSync(file + '.ready') && existsSync(file));
  pids = (await readFile(file, 'utf8')).split(',').map(Number);
  assert.equal(pids[0], host.pid);
  assert.ok(pids.every(runs));
  return pids;
}

test('stopping an editor ends its whole tree, a terminal that left the group and ignores SIGTERM too', { skip }, async (t) => {
  const pids = await tree(t);
  assert.equal(endHostTree(pids[0]), true);
  await until('something still runs: ' + pids.filter(runs), () => !pids.some(runs));
  assert.equal(endHostTree(pids[0]), true, 'one that is gone already is a success');
});

test('an editor a crashed P9 left running ends at the next start; another P9\'s and another program\'s stay', { skip }, async (t) => {
  const data = await mkdtemp(path.join(os.tmpdir(), 'p9-editor-left-'));
  t.after(() => rm(data, { recursive: true, force: true }));
  const [left, live, reused] = [await tree(t), await tree(t), await tree(t)];
  const mine = { owner: process.pid, ownerStart: processStart(process.pid) }, dead = { owner: process.pid, ownerStart: 'before' };
  const record = (name, value) => writeFile(path.join(data, 'host-' + name + '.json'), typeof value === 'string' ? value : JSON.stringify(value));
  await record('left', { pid: left[0], start: processStart(left[0]), ...dead });
  await record('live', { pid: live[0], start: processStart(live[0]), ...mine });
  await record('reused', { pid: reused[0], start: 'before', ...dead });
  await record('cut', '{"pid":');
  await record('odd', { pid: 1, start: processStart(1), ...dead });
  await writeFile(path.join(data, 'connection-token'), 'x');
  endLeftHosts(data);
  await until('the left one still runs', () => !left.some(runs));
  assert.ok(live.every(runs), 'a P9 that still runs keeps its editor');
  assert.ok(reused.every(runs), 'a pid that is another program\'s now is not signalled');
  assert.deepEqual((await readdir(data)).sort(), ['connection-token', 'host-live.json']);
});

test('a Mac starts the editor with its own Node, usual file modes for the daemon\'s, and stops all of it', { skip: process.platform !== 'darwin' && 'macOS only', timeout: 60000 }, async (t) => {
  const host = await mkdtemp(path.join(os.tmpdir(), 'p9-editor-mac-')), data = path.join(host, 'data'), before = process.umask(0o077);
  t.after(async () => { process.umask(before); await rm(host, { recursive: true, force: true }); });
  await mkdir(path.join(host, 'out'));
  await symlink(process.execPath, path.join(host, 'node'));
  await writeFile(path.join(host, 'product.json'), JSON.stringify({ commit: EDITOR_COMMIT }));
  await writeFile(path.join(host, 'out', 'server-main.js'), `const fs = require('node:fs'), child = require('node:child_process').spawn('sleep', ['60'], { detached: true, stdio: 'ignore' });
fs.writeFileSync(${JSON.stringify(path.join(host, 'pids'))}, process.pid + ',' + child.pid);
const at = process.argv.indexOf('--socket-path'); if (at > 0) fs.writeFileSync(process.argv[at + 1], '');
console.log('Extension host agent listening on 4321\\n'); setInterval(() => {}, 1000);`);
  for (const service of [false, true]) {
    const editor = await startEditorHost({ host, data, service });
    const pids = (await readFile(path.join(host, 'pids'), 'utf8')).split(',').map(Number);
    assert.equal(editor.port, 4321);
    assert.ok(editor.alive() && pids.every(runs));
    assert.equal((await stat(path.join(host, 'pids'))).mode & 0o777, service ? 0o644 : 0o600);
    assert.equal((await readdir(data)).filter((name) => name.startsWith('host-')).length, 1);
    assert.equal(editor.stop(), true);
    await until('the editor still runs', () => !pids.some(runs));
    assert.deepEqual((await readdir(data)).filter((name) => name.startsWith('host-')), []);
    await rm(path.join(host, 'pids'));
  }
  // The daemon's own editor, stopped as the daemon stops it when it ends or is updated.
  const socket = path.join(host, 'editor.sock'), editor = daemonEditor({ socket, unit: 'p9-editor-server-test', host, data });
  await editor.start();
  const pids = (await readFile(path.join(host, 'pids'), 'utf8')).split(',').map(Number);
  assert.ok(pids.every(runs));
  editor.stop();
  await until('the daemon\'s editor still runs', () => !pids.some(runs));
});
