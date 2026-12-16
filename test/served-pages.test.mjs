// The desktop's web build is listed at startup and read when asked for: only the pages main hashes for their CSP are held
// in memory (MIGRATION-PLAN row: about 840 KB were read before the window opened).
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, rm, symlink, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { assets, fileOf } from '../apps/desktop/served-pages.mjs';

test('Desktop assets: only the kept pages are read at startup, the rest when asked for, and only files the walk found', async (t) => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'p9-assets-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  await mkdir(path.join(dir, 'next'));
  await writeFile(path.join(dir, 'index.html'), '<p>shell</p>');
  await writeFile(path.join(dir, 'next', 'index.html'), '<p>next</p>');
  await writeFile(path.join(dir, 'app.js'), 'run()');
  const files = await assets(dir, '/', key => key === '/index.html' || key === '/next/index.html');
  assert.deepEqual([...files.keys()].sort(), ['/app.js', '/index.html', '/next/index.html']);
  assert.ok(Buffer.isBuffer(files.get('/index.html')) && Buffer.isBuffer(files.get('/next/index.html')), 'the hashed pages are in memory');
  assert.equal(typeof files.get('/app.js'), 'string', 'the script is only listed');
  assert.equal((await fileOf(files.get('/app.js'))).toString(), 'run()');
  assert.equal((await fileOf(files.get('/index.html'))).toString(), '<p>shell</p>');
  assert.equal(await fileOf(files.get('/nope.js')), undefined, 'a route the walk did not find is not read');
  await rm(path.join(dir, 'app.js'));
  assert.equal(await fileOf(files.get('/app.js')), undefined, 'a file gone since the walk is a 404, not a throw');
  // With no keep, every file is read (Dev Focus's build, which main hashes whole).
  assert.ok([...(await assets(dir)).values()].every(Buffer.isBuffer));
  // The startup check still refuses anything but files and folders.
  await symlink(path.join(dir, 'index.html'), path.join(dir, 'link.html'));
  await assert.rejects(assets(dir, '/', () => false), /nonregular-build-asset/);
});
