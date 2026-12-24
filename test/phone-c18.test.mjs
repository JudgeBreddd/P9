import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { chmod, mkdir, readFile, writeFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { remoteDaemon, root } from './helpers.mjs';
import { phoneNext } from './phone-c16-helpers.mjs';
import { CLI } from '../apps/server/agents.mjs';

// c18: the phone's Rebuild + reload and lock routes (threat model rows 64 and 66), signed in from /next. The build is a stand-in
// (P9_BUILD): the real pnpm build would rewrite apps/web/dist, which the other tests in this copy are serving.
async function standIn(paths, body) {
  const file = path.join(paths.directory, 'build.sh');
  await writeFile(file, '#!/bin/sh\n' + body + '\n');
  await chmod(file, 0o755);
  return file;
}
const marker = (server) => path.join(server.directory, 'built.txt');
const builds = async (server) => (await readFile(marker(server), 'utf8').catch(() => '')).split('\n').filter(Boolean);
const rebuilding = (paths, extraEnv = {}) => async () => ({ env: { ...extraEnv,
  P9_BUILD: await standIn(paths, 'sleep 2\npwd >> ' + JSON.stringify(path.join(paths.directory, 'built.txt'))) } });

test('c18 row 64: POST /rebuild runs the build in the checkout, one at a time; refused without a session, CSRF or with a body', { timeout: 120000 }, async (t) => {
  const server = await remoteDaemon(t, { setup: (paths) => rebuilding(paths)() });
  const { session } = await phoneNext(t, server);
  assert.deepEqual((await server.remote('/rebuild', { session })).body, { available: true, running: false });
  assert.equal((await server.remote('/rebuild', { method: 'POST', body: {} })).status, 401, 'no session');
  assert.equal((await server.remote('/rebuild', { method: 'POST', session, body: {}, headers: { 'x-p9-csrf': 'wrong' } })).status, 403, 'wrong CSRF token');
  const extra = await server.remote('/rebuild', { method: 'POST', session, body: { command: 'rm -rf /' } });
  assert.deepEqual([extra.status, extra.body], [400, { error: 'request-refused' }], 'a body is refused: the phone picks nothing');
  assert.deepEqual(await builds(server), [], 'nothing was built by a refused request');

  const first = server.remote('/rebuild', { method: 'POST', session, body: {} });
  for (let i = 0; i < 50 && !(await server.remote('/rebuild', { session })).body.running; i++) await new Promise((r) => setTimeout(r, 100));
  const second = await server.remote('/rebuild', { method: 'POST', session, body: {} });
  assert.deepEqual([second.status, second.body], [409, { error: 'rebuild-running' }], 'a second rebuild while one runs');
  const done = await first;
  assert.deepEqual([done.status, done.body], [200, { rebuilt: true }]);
  assert.deepEqual(await builds(server), [path.resolve(root)], 'one build, in the checkout the daemon serves');
  assert.equal((await server.remote('/rebuild', { session })).body.running, false);
  console.log('PASS c18 row 64: one build in the checkout; second during it 409; no session 401, bad CSRF 403, a body 400');
});

test('c18 row 64: a failed build answers 500 with the last 3 lines of its errors, at most 300 characters', { timeout: 120000 }, async (t) => {
  const server = await remoteDaemon(t, { setup: async (paths) => ({ env: { P9_BUILD: await standIn(paths,
    'for n in 1 2 3 4 5; do echo "error line $n" >&2; done\necho "' + 'x'.repeat(400) + '" >&2\nexit 1') } }) });
  const { session } = await phoneNext(t, server);
  const failed = await server.remote('/rebuild', { method: 'POST', session, body: {} });
  assert.equal(failed.status, 500);
  assert.equal(failed.body.error, 'build-failed');
  assert.equal(failed.body.detail, ('error line 4\nerror line 5\n' + 'x'.repeat(400)).slice(0, 300));
  console.log('PASS c18 row 64: a failed build is 500 build-failed with only its last 3 stderr lines, capped at 300');
});

test('c18 row 64: an installed (packaged) server has no Rebuild + reload: the route refuses', { timeout: 120000 }, async (t) => {
  const server = await remoteDaemon(t, { setup: async (paths) => rebuilding(paths, { P9_PACKAGED: '1' })() });
  const { session } = await phoneNext(t, server);
  assert.deepEqual((await server.remote('/rebuild', { session })).body, { available: false, running: false });
  const refused = await server.remote('/rebuild', { method: 'POST', session, body: {} });
  assert.deepEqual([refused.status, refused.body], [403, { error: 'rebuild-unsupported' }]);
  assert.deepEqual(await builds(server), []);
  console.log('PASS c18 row 64: packaged server: GET available false, POST 403');
});


// c18 part 2 (threat model row 66): the phone changes what the desktop's Settings changes, through the
// desktop's own routes, behind its session, CSRF and op ID. settings.json is in the test home (main.mjs's default place).
const SETTINGS = { primary: 'AGENTS.md', registry: 'registry.json', waiting: 'needs-you' };
const settingsFile = (paths) => path.join(paths.directory, '.config', 'p9', 'settings.json');
const withSettings = async (paths) => {
  await mkdir(path.dirname(settingsFile(paths)), { recursive: true });
  await writeFile(path.join(paths.workspace, 'AGENTS.md'), '# work\n'); await writeFile(path.join(paths.workspace, 'registry.json'), '{"scripts":[],"apps":[],"pages":[]}');
  await mkdir(path.join(paths.workspace, 'needs-you'));
  await writeFile(settingsFile(paths), JSON.stringify(SETTINGS));
  return {};
};
const onDisk = async (server) => JSON.parse(await readFile(settingsFile(server), 'utf8'));
const op = () => ({ 'x-p9-op': randomUUID() });

test('c18 row 66: the phone turns the agent lock and File protection on and off and saves settings.json; refused without a session or CSRF, or with a bad body', { skip: process.platform === 'win32', timeout: 120000 }, async (t) => {
  const server = await remoteDaemon(t, { setup: withSettings });
  const { session } = await phoneNext(t, server);
  const post = (route, body, extra = {}) => server.remote(route, { method: 'POST', session, body, headers: { ...op(), ...extra } });
  // The agent lock: on and off from the phone, and the desktop sees it.
  assert.deepEqual([(await post('/agent-lock', { on: true })).status, (await server.desk('/agent-lock')).body.on], [200, true]);
  assert.deepEqual((await post('/agent-lock', { on: false })).body.on, false);
  // File protection: the phone reads it and turns it off and on again.
  assert.deepEqual((await server.remote('/file-protection', { session })).body.on, true);
  assert.deepEqual([(await post('/file-protection', { on: false })).body.on, (await server.desk('/file-protection')).body.on], [false, false]);
  assert.deepEqual((await post('/file-protection', { on: true })).body.on, true);
  // Refused: no session, a wrong CSRF token, a body of any other shape; nothing changed.
  for (const route of ['/agent-lock', '/file-protection']) {
    assert.equal((await server.remote(route, { method: 'POST', body: { on: true }, headers: op() })).status, 401, route + ' no session');
    assert.equal((await post(route, { on: route === '/agent-lock' }, { 'x-p9-csrf': 'wrong' })).status, 403, route + ' wrong CSRF');
    for (const bad of [{ on: 'off' }, { on: false, x: 1 }, {}]) assert.equal((await post(route, bad)).status, 400, route + ' ' + JSON.stringify(bad));
  }
  assert.deepEqual([(await server.desk('/agent-lock')).body.on, (await server.desk('/file-protection')).body.on], [false, true]);

  // settings.json: the phone reads it (not the desktop's phone address) and saves a row through the same checks, keeping .bak.
  const read = await server.remote('/setup/settings', { session });
  assert.deepEqual(read.body, { settings: SETTINGS, error: null }, 'no remoteOrigin for the phone');
  assert.equal((await server.desk('/setup/settings')).body.remoteOrigin, server.origin, 'the desktop still gets it');
  const saved = await post('/setup/settings', { server_host: 'box' });
  assert.deepEqual([saved.status, saved.body], [200, { settings: { ...SETTINGS, server_host: 'box' } }]);
  assert.deepEqual(await onDisk(server), { ...SETTINGS, server_host: 'box' });
  assert.deepEqual(JSON.parse(await readFile(settingsFile(server) + '.bak', 'utf8')), SETTINGS);
  for (const [body, extra, status, error] of [[{ nope: 1 }, {}, 400, 'request-refused'], [{ server_host: 'a b' }, {}, 400, 'settings-refused'], [{}, {}, 400, 'request-refused'],
    [{ server_host: 'other' }, { 'x-p9-csrf': 'wrong' }, 403, 'request-refused']]) {
    const refused = await post('/setup/settings', body, extra);
    assert.deepEqual([refused.status, refused.body?.error], [status, error], JSON.stringify(body));
  }
  assert.equal((await server.remote('/setup/settings', { method: 'POST', body: { server_host: 'other' }, headers: op() })).status, 401);
  assert.deepEqual(await onDisk(server), { ...SETTINGS, server_host: 'box' }, 'nothing written by a refused save');
  // The rest of /setup stays the desktop's; a new file is the phone's too, through the same guarded route.
  for (const route of ['/setup/starter', '/setup/login', '/setup/agent-terminal']) assert.equal((await post(route, {})).status, 404, route);
  assert.equal((await post('/files', { path: 'phone-made.txt', content: 'x' })).status, 201);
  // The Updates popover's agent programs are the phone's too, with no file paths: a too-old Codex here, its update changing nothing.
  const bin = path.join(server.directory, '.local', 'bin');
  await mkdir(bin, { recursive: true });
  await writeFile(path.join(bin, 'codex'), '#!/bin/sh\nif [ "$1" = update ]; then echo "updated at $0"; exit 0; fi\necho "codex-cli 0.170.0"\n', { mode: 0o755 });
  const codexOf = (body) => body.programs.find((p) => p.id === 'codex');
  await writeFile(path.join(bin, 'claude'), '#!/bin/sh\necho "1.0.0 (Claude Code)"\n', { mode: 0o755 });
  // Too old: the version and what P9 needs, no path and no terminal command, since the row has an Update button.
  for (const p of (await server.desk('/setup/programs')).body.programs) {
    assert.equal(p.message, `${p.name} ${p.version} is too old for P9, which needs ${CLI[p.id].min} or newer.`);
  }
  const listed = await server.remote('/setup/programs', { session });
  assert.deepEqual([listed.status, codexOf(listed.body).version, codexOf(listed.body).error], [200, '0.170.0', 'too-old']);
  assert.equal(codexOf(listed.body).message, `Codex 0.170.0 is too old for P9, which needs ${CLI.codex.min} or newer.`);
  const updated = await post('/setup/programs/update', { agent: 'codex' });
  assert.deepEqual([updated.status, updated.body.before, updated.body.after, updated.body.output], [200, '0.170.0', '0.170.0', undefined]);
  assert.ok(!JSON.stringify([listed.body, updated.body]).includes(server.directory), 'no path reaches the phone');
  assert.equal((await post('/setup/programs/update', { agent: 'agy' })).status, 400);
  assert.equal((await post('/setup/programs/update', { agent: 'codex' }, { 'x-p9-csrf': 'wrong' })).status, 403);
  assert.equal((await server.remote('/setup/programs/update', { method: 'POST', body: { agent: 'codex' }, headers: op() })).status, 401);
  // Who may start workers is the phone's too, through the same checks as the desktop's.
  assert.deepEqual([(await server.remote('/delegation', { session })).status, (await post('/delegation', { start: 'agent' })).status, (await post('/delegation', { start: 'all' })).status], [200, 200, 400]);
  assert.deepEqual((await server.desk('/delegation')).body, { start: 'agent' }, 'the phone\'s save reached the daemon');
  assert.equal((await post('/sprints/' + (await server.desk('/chat', 'POST', { provider: 'claude' })).body.conversation + '/clean', {})).status, 404, 'worker-folder clean-up is the desktop\'s');
  // A project the phone itself made: its sprint source and setup command are still the desktop's to set.
  const mine = (await post('/projects', { name: 'Phone made', work: { kind: 'p9' } })).body.project;
  assert.deepEqual(mine.sprint, { source: '', setup: '' });
  assert.equal((await post('/projects/' + mine.id + '/sprint-settings', { source: '', setup: 'echo x' })).status, 404, 'no sprint settings route on the phone');
  assert.equal((await post('/projects/' + mine.id, { sprint: { source: '', setup: 'echo x' } })).status, 400, 'and the project update route does not take them');
  console.log('PASS c18 row 66: phone lock on/off, protection off/on, settings row saved with .bak; no session 401, bad CSRF 403, bad body 400, nothing changed');
});
