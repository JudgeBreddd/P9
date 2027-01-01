// The folders a Mac asks the user about (Documents, Desktop, Downloads, a removable drive): P9 looks in none by itself, and one
// that does not answer holds up nothing else. Each file call of the daemon that names such a folder is written down by
// folder-calls.mjs. Not on Windows, whose file calls do not go through Node's fs; on a Mac the first open of a folder does.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { DatabaseSync } from 'node:sqlite';
import { _electron } from '@playwright/test';
import { boot, call, pause, until } from './delegate-helpers.mjs';
import { oldHome } from './old-chats-helpers.mjs';
import { authenticated, closeApp, http, ledgerPath, restart, root, stopChild, versionSeen } from './helpers.mjs';

const skip = process.platform === 'win32' && 'Windows file calls are not watched';

// A home whose Documents hold a project with a chat, a chat's git repository, and the folders of chats from before P9: three
// brought in and waiting for a folder, three not brought in yet. Then the daemon again, watched.
async function watched(t, more = () => ({})) {
  const instance = await boot(t), home = fs.realpathSync.native(path.dirname(instance.workspace)), docs = path.join(home, 'Documents'), old = oldHome(home), log = path.join(home, 'calls.log');
  const made = (name) => { const folder = old.folder(path.join(docs, name), 'AGENTS.md'); execFileSync('git', ['-C', folder, 'init', '-q']); execFileSync('git', ['-C', folder, 'remote', 'add', 'origin', 'https://github.com/example/' + name + '.git']); return folder; };
  const ok = async (route, body, status = 200) => { const got = await call(instance, route, 'POST', body); assert.equal(got.status, status, route + ' ' + JSON.stringify(got.body)); return got.body; };
  const { project } = await ok('/projects', { name: 'App', work: { kind: 'linked', folder: made('app') } }, 201);
  const chat = async (body) => { const { conversation: id } = await ok('/chat', { provider: 'claude', ...body }, 201); await ok(`/chat/${id}/prompt`, { text: 'hello' }, 202); await until(instance, (e) => e.conversation === id && e.type === 'turn-end'); return id; };
  await chat({ project: project.id });
  const other = await chat({}); await chat({}); // the newest, in no such folder: the one a new window shows
  const db = () => new DatabaseSync(ledgerPath(instance));
  const garden = made('garden');
  for (const days of [1, 2, 3]) old.claude(garden, ['Water the garden', { agent: 'Done.' }, 'More'], { days });
  await ok('/import-chats', { do: 'bring' }, 202);
  for (;;) { const now = (await call(instance, '/import-chats')).body; if (!now.running) { assert.deepEqual(now.outside, [{ folder: garden, chats: 3 }]); break; } await pause(100); }
  const barn = made('barn');
  for (const days of [1, 2, 3]) old.codex(barn, ['Paint the barn', { agent: 'Done.' }, 'More'], { days });
  await stopChild(instance.child);
  const d = db(); d.prepare("DELETE FROM prefs WHERE key = 'import-asked'").run();
  d.prepare('INSERT INTO prefs (key, value) VALUES (?, ?)').run('repo:' + other, made('tools')); d.close();
  fs.writeFileSync(log, '');
  instance.extra.env = { ...instance.extra.env, NODE_OPTIONS: '--import=' + path.join(root, 'test/folder-calls.mjs'), P9_WATCH_FOLDER: docs, P9_WATCH_LOG: log, ...more(home) };
  const next = await restart(t, instance, 'again');
  const calls = () => [...new Set(fs.readFileSync(log, 'utf8').trim().split('\n').filter(Boolean).map((line) => { const { call: name, at, from } = JSON.parse(line); return `${name} ${path.relative(home, at)}: ${from.join(' < ')}`; }))];
  return { next, home, project, calls };
}

test('P9 starts and its window opens with no look in the user\'s Documents, until a project there is opened', { timeout: 180_000, skip }, async (t) => {
  const { next, home, project, calls } = await watched(t);
  const profile = path.join(home, 'profile'); fs.mkdirSync(profile); await versionSeen(profile);
  const env = { ...process.env, P9_NEXT: '1' }; delete env.ELECTRON_RUN_AS_NODE;
  const app = await _electron.launch({ args: [path.join(root, 'apps/desktop/start.cjs'), '--state', next.state, '--user-data-dir=' + profile], env, chromiumSandbox: true, timeout: 20000 });
  next.beforeStop(() => closeApp(app));
  const page = await app.firstWindow();
  // The question about earlier chats is the last thing a window asks by itself; behind it, the project is listed.
  await page.locator('[data-slot="import-ask"]').waitFor({ timeout: 60000 });
  await page.getByText('App', { exact: true }).first().waitFor({ state: 'attached', timeout: 15000 });
  await pause(5000);
  assert.deepEqual(calls(), []);
  const { body } = await call(next, '/projects/' + project.id);
  assert.deepEqual([body.project.found, body.project.agentFiles], [true, ['AGENTS.md']]);
  assert.ok(calls().length, 'opened by the user: looked at, and written down');
});

test('a folder that does not answer holds one file thread, however often it is asked for, and P9 goes on', { timeout: 120_000, skip }, async (t) => {
  const { next, home, project } = await watched(t, (at) => { execFileSync('mkfifo', [path.join(at, 'question')]); return { P9_WATCH_HANG: path.join(at, 'question') }; });
  next.beforeStop(() => { const answered = fs.openSync(path.join(home, 'question'), 'r+'); t.after(() => fs.closeSync(answered)); }); // lets the held threads go
  const ask = (route, timeout) => http({ socketPath: next.credentials.socketPath, route, timeout, headers: authenticated(next.credentials) }).then((r) => r.status, () => 'no answer');
  assert.equal(await ask('/files/list?path=', 10_000), 200);
  for (let n = 0; n < 5; n += 1) assert.equal(await ask('/projects/' + project.id, 500), 'no answer');
  assert.equal(await ask('/files/list?path=', 10_000), 200, 'the workspace is still read');
  assert.equal(await ask('/projects', 10_000), 200, 'and the projects are listed');
});
