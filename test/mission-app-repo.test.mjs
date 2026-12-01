import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { daemon, http, authenticated } from './helpers.mjs';

// An app's repo and folder (K9 phase 8): repo is a GitHub link checked by the registry; folder is the app's cwd as a
// workspace path, given only when that folder is inside the workspace.
const SETTINGS = { primary: 'projects/AGENTS.md', registry: 'hub/registry.json', waiting: '_waiting' };
const APPS = [
  { id: 'with-repo', title: 'With repo', cmd: ['true'], cwd: 'code/tool', repo: 'https://github.com/someone/tool' },
  { id: 'plain', title: 'Plain', cmd: ['true'] },
  { id: 'gitlab', title: 'Gitlab', cmd: ['true'], repo: 'https://gitlab.com/someone/tool' },
  { id: 'http', title: 'Http', cmd: ['true'], repo: 'http://github.com/someone/tool' },
  { id: 'deep', title: 'Deep', cmd: ['true'], repo: 'https://github.com/someone/tool/tree/main' },
  { id: 'dots', title: 'Dots', cmd: ['true'], repo: 'https://github.com/someone/..' },
  { id: 'query', title: 'Query', cmd: ['true'], repo: 'https://github.com/someone/tool?x=1' },
  { id: 'number', title: 'Number', cmd: ['true'], repo: 7 },
];

const seeded = (scriptsRoot) => async ({ directory, workspace }) => {
  for (const folder of ['projects', 'hub', '_waiting', 'code/tool']) await mkdir(path.join(workspace, folder), { recursive: true });
  await writeFile(path.join(workspace, 'projects/AGENTS.md'), '# Projects\n');
  await writeFile(path.join(workspace, SETTINGS.registry), JSON.stringify({ scripts: [], apps: APPS, pages: [] }));
  await writeFile(path.join(directory, 'settings.json'), JSON.stringify({ ...SETTINGS, ...(scriptsRoot ? { scripts_root: scriptsRoot(directory) } : {}) }));
  return { args: ['--settings', path.join(directory, 'settings.json')] };
};
const overview = async (instance) => JSON.parse((await http({ socketPath: instance.credentials.socketPath, route: '/mission',
  headers: authenticated(instance.credentials) })).text);

test('app repo: a GitHub link is passed on, anything else marks the app invalid; folder is the cwd in the workspace', async (t) => {
  const instance = await daemon(t, undefined, false, seeded());
  const o = await overview(instance);
  assert.deepEqual(o.apps.map((a) => a.id), ['with-repo', 'plain']);
  assert.deepEqual([o.apps[0].repo, o.apps[0].folder], ['https://github.com/someone/tool', 'code/tool']);
  assert.ok(!('repo' in o.apps[1]) && !('folder' in o.apps[1]), 'no repo, no cwd: neither field');
  assert.deepEqual(o.invalid.map((x) => [x.kind, x.index, x.reason, x.detail.startsWith('repo:')]),
    [2, 3, 4, 5, 6, 7].map((index) => ['apps', index, 'malformed-record', true]), JSON.stringify(o.invalid));
});

test('app folder: a cwd under a scripts root outside the workspace gives no folder', async (t) => {
  const instance = await daemon(t, undefined, false, seeded((directory) => directory));
  const o = await overview(instance);
  const app = o.apps.find((a) => a.id === 'with-repo');
  assert.equal(app.repo, 'https://github.com/someone/tool');
  assert.ok(!('folder' in app), JSON.stringify(app));
});
