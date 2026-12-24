import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { DatabaseSync } from 'node:sqlite';
import { chromium } from '@playwright/test';
import { remoteDaemon, passkeyDevice, enrollDevice } from './helpers.mjs';

// What a signed-in phone's session may reach on the daemon, and what it is never told (the phone page itself is /next's,
// test/next-phone.test.mjs).
async function setup(paths) {
  // hub and server_host: an older settings file still loads (both ignored since 0.1.6).
  const settings = { registry: 'hub/registry.json', primary: 'projects/AGENTS.md', waiting: '_tyler', hub: 'hub', space: 'p9/mission-space.json', server_host: 'test-server' };
  await mkdir(path.join(paths.workspace, 'hub'), { recursive: true });
  await mkdir(path.join(paths.workspace, 'projects', 'event-horizon'), { recursive: true });
  await mkdir(path.join(paths.workspace, '_tyler'), { recursive: true });
  await mkdir(path.join(paths.workspace, '_ideas', 'needs-done'), { recursive: true });
  await writeFile(path.join(paths.workspace, 'hub', 'registry.json'), JSON.stringify({
    scripts: [{ id: 'health', title: 'Health check', group: 'Health', cmd: [process.execPath, '-e', 'console.log("ok")'] }], apps: [], pages: [{ id: 'wiki', title: 'Wiki', url: 'https://wiki.example.test/' }],
  }));
  await writeFile(path.join(paths.workspace, 'projects', 'AGENTS.md'), '# Projects\n\n**Main project: P9 — Event Horizon** (`event-horizon/`)\n');
  await writeFile(path.join(paths.workspace, 'projects', 'event-horizon', 'AGENTS.md'), '# P9\n\n**Status:** **Open** — phase 11 in work\n');
  await writeFile(path.join(paths.workspace, '_tyler', 'p9-question.md'), '# Pick a color\n\nQ. Which one?\n\nA.\n');
  // workspace-hub itself still runs this file until it retires, so P9 keeps it read-only (server.mjs).
  await writeFile(path.join(paths.workspace, 'hub', 'mission_control.py'), 'HOSTNAME = "laptop"\n');
  await writeFile(path.join(paths.directory, 'settings.json'), JSON.stringify(settings));
  return { args: ['--settings', path.join(paths.directory, 'settings.json')] };
}

test('Phase 11: malformed and stale usage are explicit and never stop the daemon', async (t) => {
  const server = await remoteDaemon(t, { setup });
  const authBrowser = await chromium.launch(); t.after(() => authBrowser.close());
  const auth = await enrollDevice(server, await passkeyDevice(authBrowser, server, 'usage-state'));
  const db = new DatabaseSync(path.join(server.directory, '.local', 'state', 'p9-foundation', 'p9.db'), { timeout: 5000 });
  db.prepare('INSERT INTO events (conversation, type, data, at) VALUES (?, ?, ?, ?)').run('bad', 'update', '{bad', Date.now());
  db.close();
  const unavailable = await server.remote('/usage', { session: auth });
  assert.equal(unavailable.status, 200); assert.equal(unavailable.body.state, 'unavailable'); assert.equal(unavailable.body.discarded, 1);
  assert.equal((await server.remote('/health', { session: auth })).status, 200);
  const old = new DatabaseSync(path.join(server.directory, '.local', 'state', 'p9-foundation', 'p9.db'), { timeout: 5000 });
  old.prepare('INSERT INTO events (conversation, type, data, at) VALUES (?, ?, ?, ?)').run('old', 'update', JSON.stringify({ sessionUpdate: 'usage_update', used: 1, size: 2, cost: { amount: 0.01, currency: 'USD' } }), Date.now() - 16 * 60 * 1000);
  old.close();
  assert.equal((await server.remote('/usage', { session: auth })).body.state, 'stale');
  console.log('PASS phase11 usage: malformed row discarded, unavailable and stale explicit, health remains 200');
  // F2: the phone never gets the workspace path, from /health, /setup or /usage.
  const { workspace } = (await server.desk('/health')).body;
  assert.ok(workspace);
  const health = await server.remote('/health', { session: auth });
  assert.equal(health.body.workspace, undefined);
  assert.equal(health.body.from, undefined, 'O135: the phone is not told where the daemon runs from');
  assert.ok(!health.text.includes(workspace), health.text);
  assert.equal((await server.desk('/setup')).status, 200);
  assert.equal((await server.remote('/setup', { session: auth })).status, 404);
  // Settings → Mission Control files is the phone's too since c18 (row 66): the desktop's settings, without the desktop's
  // phone address or the settings file's path.
  const files = await server.remote('/setup/settings', { session: auth });
  assert.deepEqual([files.status, files.body], [200, { settings: (await server.desk('/setup/settings')).body.settings, error: null }]);
  assert.ok(files.body.settings && !files.text.includes('settings.json'), files.text);
  // The wizard's writes and sign-in stay desktop-only (threat model rows 17, 31).
  for (const route of ['/setup/starter', '/setup/login', '/setup/login/code', '/setup/login/stop', '/setup/agent-terminal']) assert.equal((await server.remote(route, { method: 'POST', session: auth, body: {} })).status, 404, route);
  // The old hub's code (still run by mission-control.service) and the space (it holds commands) are read-only from a phone.
  await mkdir(path.join(server.workspace, 'p9'));
  await writeFile(path.join(server.workspace, 'p9', 'mission-space.json'), JSON.stringify({ sections: [{ title: 'Backups', text: 'x' }] }));
  for (const file of ['hub/mission_control.py', 'p9/mission-space.json']) {
    const read = await server.remote('/files?path=' + encodeURIComponent(file), { session: auth });
    assert.equal((await server.remote('/files', { method: 'PUT', session: auth, body: { path: file, hash: read.body.hash, content: 'x\n' }, headers: { 'x-p9-op': crypto.randomUUID() } })).status, 403, file);
  }
  assert.equal(await readFile(path.join(server.workspace, 'hub', 'mission_control.py'), 'utf8'), 'HOSTNAME = "laptop"\n');
  assert.equal(JSON.stringify((await server.remote('/usage', { session: auth })).body).includes('command'), false, 'no command in the phone\'s usage');
  console.log('PASS F2: no workspace path to the phone from /health, /setup or /usage');
});
