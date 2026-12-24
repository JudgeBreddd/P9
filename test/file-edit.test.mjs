// The file editor's Save is the p9:mission "save" action = the daemon's guarded PUT /files (threat model rows 23, 4, 7): the main
// process refuses anything but {path, hash, content} before a request is made, and the daemon refuses the rest. Real Electron on /next
// against a real daemon; how /next's editor saves, conflicts and reloads is next-live-3's Files test.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, symlink, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { _electron } from '@playwright/test';
import { daemon, root } from './helpers.mjs';
import { hash as hashOf } from '../packages/files/index.mjs';

test('File save from the window: main refuses bad input before the daemon, the daemon refuses paths outside and stale hashes', { timeout: 120000 }, async (t) => {
  const instance = await daemon(t, undefined, false, async (paths) => {
    const w = paths.workspace;
    for (const dir of ['_private', 'proj']) await mkdir(path.join(w, dir), { recursive: true });
    await writeFile(path.join(w, 'proj/notes.md'), 'project notes\n');
    await writeFile(path.join(w, '_' + 'private/secret.md'), 'secret\n');
    await symlink(paths.directory, path.join(w, 'out'));
    return {};
  });
  const profile = path.join(await mkdtemp(path.join(os.tmpdir(), 'p9-edit-')), 'profile');
  const env = { ...process.env, P9_NEXT: '1' }; delete env.ELECTRON_RUN_AS_NODE;
  const app = await _electron.launch({ args: [path.join(root, 'apps/desktop/start.cjs'), '--state', instance.state, '--user-data-dir=' + profile], env, timeout: 20000 });
  const proc = app.process();
  t.after(async () => { await Promise.race([app.close(), new Promise((resolve) => setTimeout(resolve, 15000))]); proc.kill(); });
  const page = await app.firstWindow();
  await page.getByRole('button', { name: 'Settings', exact: true }).first().waitFor({ timeout: 30000 });
  assert.equal(page.url(), 'p9://app/next/index.html');
  const disk = (name) => readFile(path.join(instance.workspace, name), 'utf8');
  const ask = (action, payload) => page.evaluate(([a, p]) => window.p9.mission(a, p), [action, payload]);

  // The main process refuses anything that is not exactly {path, hash, content} before asking the daemon; the daemon refuses the rest.
  const refused = { status: 400, body: { error: 'request-refused' } }, hash = hashOf(await disk('proj/notes.md'));
  for (const payload of [{}, { path: 7, hash, content: 'x' }, { path: 'proj/notes.md', hash: 'abc', content: 'x' }, { path: 'proj/notes.md', hash, content: 7 }, { path: 'proj/notes.md', hash, content: 'x', extra: 1 },
    { path: 'proj/notes.md', content: 'x' }, { path: 'p'.repeat(1001), hash, content: 'x' }, { path: 'proj/notes.md', hash, content: 'x'.repeat(2 * 1024 * 1024 + 1) }]) {
    assert.deepEqual(await ask('save', payload), refused, JSON.stringify(payload).slice(0, 80));
  }
  for (const name of ['../x.md', 'out/settings.json', '_' + 'private/secret.md', 'proj/../_' + 'private/secret.md']) {
    const r = await ask('save', { path: name, hash, content: 'owned\n' });
    assert.ok(r.status >= 400, name + ' must not save: ' + r.status);
  }
  assert.equal(await disk('_' + 'private/secret.md'), 'secret\n'); assert.equal(await disk('proj/notes.md'), 'project notes\n');
  const wrong = await ask('save', { path: 'proj/notes.md', hash: '0'.repeat(64), content: 'blind\n' });
  assert.equal(wrong.status, 409, 'a stale hash is a conflict'); assert.equal(await disk('proj/notes.md'), 'project notes\n');
  // A valid save goes through main to the daemon and lands; the old hash is stale after it.
  const ok = await ask('save', { path: 'proj/notes.md', hash, content: 'saved through main\n' });
  assert.equal(ok.status, 200, JSON.stringify(ok)); assert.equal(await disk('proj/notes.md'), 'saved through main\n');
  assert.equal((await ask('save', { path: 'proj/notes.md', hash, content: 'again\n' })).status, 409, 'the hash before the save is stale now');
  await assert.rejects(ask('write', { path: 'proj/notes.md', content: 'x' }), /ipc-sender-refused/);
  // (A third argument never reaches main: the frozen preload forwards the action and the payload only; main's args.length check is a second lock.)
});
