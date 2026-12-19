import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { chmod, mkdir, readFile, writeFile } from 'node:fs/promises';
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
  // F2: the phone never gets the workspace path, from /health, /setup or a failed New idea save.
  const { workspace } = (await server.desk('/health')).body;
  assert.ok(workspace);
  const health = await server.remote('/health', { session: auth });
  assert.equal(health.body.workspace, undefined);
  assert.equal(health.body.from, undefined, 'O135: the phone is not told where the daemon runs from');
  assert.ok(!health.text.includes(workspace), health.text);
  assert.equal((await server.desk('/setup')).status, 200);
  assert.equal((await server.remote('/setup', { session: auth })).status, 404);
  // O48: provider profiles (their addresses and the key's writes) are the desktop's only. The phone's own read is
  // /profiles/names (row O48p, test/phone-parity.test.mjs).
  assert.equal((await server.desk('/profiles')).status, 200);
  assert.equal((await server.remote('/profiles', { session: auth })).status, 404);
  assert.equal((await server.remote('/profiles', { method: 'POST', session: auth, body: { name: 'x', baseUrl: 'https://x.example.test', models: ['m'], key: 'k' }, headers: { 'x-p9-op': crypto.randomUUID() } })).status, 404);
  assert.equal((await server.remote('/profiles/abc', { method: 'DELETE', session: auth, headers: { 'x-p9-op': crypto.randomUUID() } })).status, 404);
  assert.deepEqual((await server.desk('/profiles')).body.profiles, []);
  // Settings → Mission Control files is the phone's too since c18 (row 66): the desktop's settings, without the desktop's
  // phone address or the settings file's path.
  const files = await server.remote('/setup/settings', { session: auth });
  assert.deepEqual([files.status, files.body], [200, { settings: (await server.desk('/setup/settings')).body.settings, error: null }]);
  assert.ok(files.body.settings && !files.text.includes('settings.json'), files.text);
  // The wizard's writes and sign-in stay desktop-only (threat model rows 17, 31).
  for (const route of ['/setup/starter', '/setup/login', '/setup/login/code', '/setup/login/stop', '/setup/agent-terminal']) assert.equal((await server.remote(route, { method: 'POST', session: auth, body: {} })).status, 404, route);
  // S18: the owner's script library and Run now are the desktop's alone (SECURITY.md § Sprint scripts).
  assert.deepEqual([(await server.desk('/sprint-scripts')).body.library, (await server.remote('/sprint-scripts', { session: auth })).status], [[], 404]);
  assert.equal((await server.remote('/sprint-scripts', { method: 'POST', session: auth, body: { save: { name: 'p', command: '/usr/bin/true', point: 'after-close' } } })).status, 404);
  assert.deepEqual((await server.desk('/sprint-scripts')).body.library, [], 'a phone session wrote the script library');
  // S20: the "Allow additional scripts" switch and the owner's Approve are the desktop's alone.
  assert.equal((await server.remote('/sprint-scripts/allow', { method: 'POST', session: auth, body: { on: true } })).status, 404);
  // (A body the route itself refuses with 400: a 404 here is the route missing, not the sprint.)
  assert.deepEqual([(await server.desk('/sprints/11111111-1111-4111-8111-111111111111/approve-scripts', 'POST', { other: 1 })).status,
    (await server.remote('/sprints/11111111-1111-4111-8111-111111111111/approve-scripts', { method: 'POST', session: auth, body: { other: 1 } })).status], [400, 404]);
  assert.equal((await server.desk('/sprint-scripts')).body.allowed, false, 'a phone session turned Allow additional scripts on');
  // Sprint View's status route is the desktop's alone. An unknown sprint is 404 on the desktop too, so the body tells
  // them apart: the desktop's route answers unknown-sprint, the phone has no such route.
  const deskStatus = await server.desk('/sprints/11111111-1111-4111-8111-111111111111/status'), phoneStatus = await server.remote('/sprints/11111111-1111-4111-8111-111111111111/status', { session: auth });
  assert.deepEqual([deskStatus.status, deskStatus.body?.error, phoneStatus.status, phoneStatus.body?.error === 'unknown-sprint'], [404, 'unknown-sprint', 404, false], phoneStatus.text);
  console.log('PASS Sprint View phone: the status route answers the desktop and is absent for a signed-in phone');
  // Close sprint is the desktop's alone (a body the route itself refuses with 400, so a 404 is the route missing).
  assert.deepEqual([(await server.desk('/sprints/11111111-1111-4111-8111-111111111111/close', 'POST', { other: 1 })).status,
    (await server.remote('/sprints/11111111-1111-4111-8111-111111111111/close', { method: 'POST', session: auth, body: { other: 1 } })).status], [400, 404]);
  console.log('PASS Close sprint phone: the close route answers the desktop and is absent for a signed-in phone');
  console.log('PASS S20 phone: the switch and Approve are 404 for a signed-in phone');
  console.log('PASS S18 phone: the script library answers the desktop and is 404 for a signed-in phone, read and write');
  // The old hub's code (still run by mission-control.service) and the space (it holds commands) are read-only from a phone,
  // and a log view is reached only by its ID.
  await mkdir(path.join(server.workspace, 'p9'));
  await writeFile(path.join(server.workspace, 'p9', 'backup.log'), 'backup line 1\n');
  await writeFile(path.join(server.workspace, 'p9', 'mission-space.json'), JSON.stringify({ sections: [{ title: 'Backups', text: 'x', logs: [{ id: 'backup-log', title: 'Backup log', path: 'p9/backup.log' }] }] }));
  for (const file of ['hub/mission_control.py', 'p9/mission-space.json']) {
    const read = await server.remote('/files?path=' + encodeURIComponent(file), { session: auth });
    assert.equal((await server.remote('/files', { method: 'PUT', session: auth, body: { path: file, hash: read.body.hash, content: 'x\n' }, headers: { 'x-p9-op': crypto.randomUUID() } })).status, 403, file);
  }
  assert.equal(await readFile(path.join(server.workspace, 'hub', 'mission_control.py'), 'utf8'), 'HOSTNAME = "laptop"\n');
  assert.deepEqual([(await server.remote('/mission/space-log?name=..%2Fbackup.log', { session: auth })).status,
    (await server.remote('/mission/space-log?name=other-log', { session: auth })).status], [400, 404]);
  // An idea never replaces a file, and a name with nothing to keep is refused.
  const idea = (name) => server.remote('/mission/idea', { method: 'POST', session: auth, body: { name, text: 'x', needs_done: false }, headers: { 'x-p9-op': crypto.randomUUID() } }).then((r) => r.status);
  assert.deepEqual([await idea('garage shelf'), await idea('garage shelf'), await idea('../..')], [201, 409, 400]);
  assert.equal(JSON.stringify((await server.remote('/usage', { session: auth })).body).includes('command'), false, 'no command in the phone\'s usage');
  await chmod(path.join(server.workspace, '_ideas'), 0o500);
  try {
    const idea = await server.remote('/mission/idea', { method: 'POST', session: auth, body: { name: 'blocked', text: 'x', needs_done: false } });
    assert.deepEqual([idea.status, idea.body], [403, { error: 'storage-unavailable' }]);
    assert.ok(!idea.text.includes(workspace), idea.text);
  } finally { await chmod(path.join(server.workspace, '_ideas'), 0o755); }
  console.log('PASS F2: no workspace path to the phone from /health, /setup or a refused idea');
});
