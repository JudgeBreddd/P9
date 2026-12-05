import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, realpath, symlink, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { daemon, http, authenticated } from './helpers.mjs';
import { guardFolders } from '../packages/files/index.mjs';
import { kindOf, parsePath, resolvePath, MAX_PATHS } from '../apps/server/path-links.mjs';

const fake = path.resolve('test/fake-acp-agent.mjs');

test('path links: a written path resolves only where the chat could read it, with its line and kind', async () => {
  const top = await realpath(await mkdtemp(path.join(os.tmpdir(), 'p9-paths-')));
  const workspace = path.join(top, 'ws'), outside = path.join(top, 'p9'), state = path.join(top, 'state'), own = path.join(top, 'own');
  for (const dir of [path.join(workspace, 'app', 'src'), path.join(workspace, 'docs'), outside, state, own]) await mkdir(dir, { recursive: true });
  for (const [file, text] of [['app/src/a.mjs', 'x'], ['app/run.sh', 'echo'], ['docs/p.pdf', '%PDF'], ['docs/i.png', ''], ['docs/d.svg', '<svg/>'], ['docs/z.zip', ''], ['app/.env', 'K=1'], ['app/Makefile', '']])
    await writeFile(path.join(workspace, file), text);
  await writeFile(path.join(outside, 'far.md'), '#'); await writeFile(path.join(state, 'ledger.db'), ''); await writeFile(path.join(own, 'note.md'), '');
  await symlink(path.join(outside, 'far.md'), path.join(workspace, 'app', 'link.md'));
  guardFolders(state);
  let unrestricted = false;
  const o = { workspace, home: top, loose: () => unrestricted, bases: [path.join(workspace, 'app'), workspace], own: null };
  const at = async (text, more = {}) => resolvePath(text, { ...o, ...more });

  assert.deepEqual(parsePath('src/a.mjs:12:3'), { file: 'src/a.mjs', line: 12, col: 3 });
  assert.deepEqual(parsePath('src/a.mjs).'), { file: 'src/a.mjs' }, 'sentence punctuation after it is not part of it');
  assert.equal(parsePath('https://example.com/a.md'), null, 'a web link is not a path');
  assert.deepEqual(['a.ts', 'run.sh', 'p.pdf', 'i.PNG', 'd.svg', 'z.zip', 'Makefile'].map((f) => kindOf(f, false)), ['text', 'text', 'pdf', 'image', 'svg', 'other', 'text'], 'a script is text, never run');

  assert.deepEqual(await at('src/a.mjs:4'), { text: 'src/a.mjs:4', real: path.join(workspace, 'app/src/a.mjs'), line: 4, type: 'text', rel: 'app/src/a.mjs' }, 'from the chat folder');
  assert.equal((await at('docs/p.pdf'))?.rel, 'docs/p.pdf', 'then from the project folder');
  assert.equal((await at(path.join(workspace, 'docs'))).type, 'dir', 'an absolute path inside the workspace; a folder');
  assert.equal(await at('missing.md'), null, 'a path that is not there is no link');
  assert.equal(await at('.env'), null, 'a locked name is no link');
  assert.equal(await at('../../p9/far.md'), null, 'outside the workspace: not in normal mode');
  assert.equal(await at('link.md'), null, 'nor through a link that leads out');
  assert.equal(await at(path.join(state, 'ledger.db')), null, 'P9\'s own folders: never');
  unrestricted = true;
  assert.deepEqual(await at('link.md'), { text: 'link.md', real: path.join(outside, 'far.md'), type: 'text' }, 'Unrestricted: outside the workspace, no rel');
  assert.equal(await at('~/p9/far.md').then((f) => f?.real), path.join(outside, 'far.md'), '~/ is the home folder');
  assert.equal(await at(path.join(state, 'ledger.db')), null, 'P9\'s own folders: not even Unrestricted');
  assert.equal(await at(path.join(top, 'ws/app/.env')), null, 'a locked name outside the workspace either');
  unrestricted = false;
  guardFolders(own);
  assert.deepEqual(await at('note.md', { bases: [own], own }), { text: 'note.md', real: path.join(own, 'note.md'), type: 'text', rel: 'note.md', project: true }, 'an In P9 project\'s own files');
  console.log('PASS path links: chat then project folder, line and kind, nothing locked, guarded or outside unless Unrestricted');
});

test('path links: POST /chat/:id/paths answers the ones that resolve, and refuses a bad list', { timeout: 60000 }, async (t) => {
  const instance = await daemon(t, undefined, false, async () => ({ args: ['--acp-override', fake] }));
  const call = (route, method = 'GET', body) => http({ socketPath: path.join(instance.state, 'daemon.sock'), route, method,
    headers: { ...authenticated(instance.credentials), ...(body === undefined ? {} : { 'content-type': 'application/json' }) }, body: body === undefined ? undefined : JSON.stringify(body) })
    .then((r) => ({ ...r, body: JSON.parse(r.text) }));
  await mkdir(path.join(instance.workspace, 'pl', 'src'), { recursive: true });
  await writeFile(path.join(instance.workspace, 'pl', 'src', 'a.mjs'), 'x');
  const made = await call('/chat', 'POST', { provider: 'claude', folder: 'pl' });
  assert.equal(made.status, 201, made.text);
  const id = made.body.conversation;
  const got = await call(`/chat/${id}/paths`, 'POST', { paths: ['src/a.mjs:3', 'src/a.mjs:3', 'missing.txt', '../../../etc/hostname', 'https://x.test/a'] });
  assert.equal(got.status, 200, got.text);
  assert.deepEqual(got.body.found.map(({ real, ...rest }) => rest), [{ text: 'src/a.mjs:3', line: 3, type: 'text', rel: 'pl/src/a.mjs' }], 'once each; nothing missing or outside');
  assert.equal((await call(`/chat/${id}/paths`, 'POST', { paths: Array(MAX_PATHS + 1).fill('a') })).status, 400);
  assert.equal((await call(`/chat/${id}/paths`, 'POST', { paths: [3] })).status, 400);
  assert.equal((await call('/chat/00000000-0000-4000-8000-000000000000/paths', 'POST', { paths: ['a'] })).status, 404);
  console.log('PASS path links route: found once, line kept, bad lists refused');
});
