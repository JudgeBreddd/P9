// Files > Change folder on a signed-in phone: any folder opens to browse and edit, and what is closed to the phone stays closed.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { mkdir, readFile, realpath, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { chromium } from '@playwright/test';
import { enrollDevice, passkeyDevice, remoteDaemon } from './helpers.mjs';

const skip = process.platform === 'win32' ? 'Windows CI has no Playwright Chromium' : false;
const hashOf = (text) => createHash('sha256').update(text).digest('hex');
const phone = (server, session) => {
  const send = (method, route, body) => server.remote(route, { method, session, body, headers: { 'x-p9-operation': randomUUID() } });
  const get = (route, query) => server.remote(route + '?' + new URLSearchParams(query), { session });
  // The two steps of Change folder: what would open, then the yes.
  const open = async (folder) => { const seen = await send('POST', '/files/root', { path: folder, check: true }); return seen.status === 200 ? send('POST', '/files/root', { path: seen.body.root, grant: seen.body.grant }) : seen; };
  return { send, get, open };
};

test('Change folder on a phone keeps sign-in files closed, to open and for every file action', { skip }, async (t) => {
  const server = await remoteDaemon(t), browser = await chromium.launch(); t.after(() => browser.close());
  const session = await enrollDevice(server, await passkeyDevice(browser, server, 'phone')), { send, get, open } = phone(server, session);
  const home = await realpath(server.directory), at = (name) => path.join(home, name);
  await mkdir(at('.ssh/keys'), { recursive: true }); await writeFile(at('.ssh/id_test'), 'made-up key');
  await mkdir(at('.claude'), { recursive: true }); await writeFile(at('.claude/.credentials.json'), '{}'); await writeFile(at('.claude/notes.md'), 'notes');
  await mkdir(at('stack')); await writeFile(at('stack/.env'), 'PORT=1'); await writeFile(at('stack/compose.yml'), 'services: {}');
  const doors = [];
  const closed = async (call, what) => { const r = await call; if (r.status !== 403 || r.body?.error !== 'sign-in-file') doors.push(what + ': ' + r.status + ' ' + (r.body?.error ?? r.body?.kind ?? 'answered')); };

  await closed(open(at('.ssh')), 'the folder itself');
  await closed(open(at('.ssh/keys')), 'a folder in it');

  // A folder that holds a sign-in file opens, and that file stays closed in it.
  const root = (await open(at('.claude'))).body.root; assert.equal(root, at('.claude'));
  const secret = '.credentials.json', was = { path: secret, root };
  await closed(get('/files', was), 'read');
  await closed(get('/files/image', was), 'picture');
  await closed(send('PUT', '/files', { ...was, hash: hashOf('{}'), content: 'x' }), 'save');
  await closed(send('POST', '/files', { ...was, content: '' }), 'new file');
  await closed(send('PATCH', '/files', { ...was, to: 'open.json' }), 'rename');
  await closed(send('PATCH', '/files', { root, path: 'notes.md', to: secret }), 'rename onto it');
  await closed(send('POST', '/files/remove', { ...was, hash: hashOf('{}') }), 'delete');
  await closed(send('POST', '/files/run', { ...was, hash: hashOf('{}') }), 'run');
  // The folder above: a whole folder holding a sign-in file is neither moved nor deleted.
  const over = (await open(path.dirname(at('x')))).body.root; assert.equal(over, home);
  await closed(get('/files/list', { path: '.ssh', root: over }), 'list');
  await closed(send('PATCH', '/files', { root: over, path: '.claude', to: 'moved', folder: true }), 'move its folder');
  await closed(send('POST', '/files/remove', { root: over, path: '.claude', folder: true }), 'delete its folder');
  assert.deepEqual(doors, []);
  assert.equal(await readFile(at('.claude/' + secret), 'utf8'), '{}');
  if (process.platform === 'linux') { const r = await open('/proc/self'); assert.deepEqual([r.status, r.body.error], [403, 'system-file']); }

  // The names a link refuses count here too, also in a repo; its Dockerfiles open.
  await mkdir(at('repo/.docker'), { recursive: true }); await writeFile(at('repo/.docker/config.json'), '{}'); await writeFile(at('repo/.docker/Dockerfile'), 'FROM made-up'); await writeFile(at('repo/key.pem'), 'made-up');
  const repo = (await open(at('repo'))).body.root;
  for (const name of ['key.pem', '.docker/config.json']) assert.equal((await get('/files', { path: name, root: repo })).body.error, 'sign-in-file', name);
  assert.equal((await send('PATCH', '/files', { root: repo, path: '.docker', to: 'docker', folder: true })).body.error, 'sign-in-file');
  assert.equal((await get('/files', { path: '.docker/Dockerfile', root: repo })).body.content, 'FROM made-up');

  // What Change folder does today stays: a docker folder with its .env opens, saves, and takes a new file.
  const stack = (await open(at('stack'))).body.root;
  assert.equal((await get('/files', { path: '.env', root: stack })).body.content, 'PORT=1');
  assert.equal((await send('PUT', '/files', { root: stack, path: '.env', hash: hashOf('PORT=1'), content: 'PORT=2' })).status, 200);
  assert.equal((await send('POST', '/files', { root: stack, path: 'new.yml', content: '' })).status, 201);
  assert.equal(await readFile(at('stack/.env'), 'utf8'), 'PORT=2');
});
