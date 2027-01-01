// A signed-in phone is the owner (SECURITY.md § Phone): the routes below answer it as they answer the desktop. Each
// refuses a caller with no session, a foreign Origin, no CSRF token, a revoked phone, a chat's MCP token and a linked
// machine's token, and a revoke in the middle of a git write stops that write.
import test, { describe } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { createServer } from 'node:http';
import { execFileSync } from 'node:child_process';
import { DatabaseSync } from 'node:sqlite';
import { access, chmod, mkdir, readdir, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { chromium } from '@playwright/test';
import { askEnrollment, enrollDevice, http, ledgerPath, passkeyDevice, remoteDaemon, remoteSession, root } from './helpers.mjs';
import { limitText, sliceFile, writeLimit } from '../apps/server/memory-limit.mjs';
import { sticksOut } from './next-live-shared.mjs';
import { fillFile } from './file-text.mjs';
import { openTab } from '../apps/web/src/next/phone-chat.mjs';
import { CATALOG } from '../apps/server/agents.mjs';

const g = (cwd, ...args) => execFileSync('git', args, { cwd, encoding: 'utf8', env: { ...process.env, GIT_CONFIG_GLOBAL: os.devNull, GIT_CONFIG_NOSYSTEM: '1' } }).trim();
const there = (file) => access(file).then(() => true, () => false);

// A workspace with a git repository (site), a notes folder with a Quick note section, and a skill for each caller.
async function setup({ directory, workspace }) {
  const site = path.join(workspace, 'site'), vault = path.join(directory, 'vault'), settings = path.join(directory, 'settings.json');
  for (const folder of [path.join(workspace, 'hub'), site, path.join(vault, 'inbox')]) await mkdir(folder, { recursive: true });
  g(site, 'init', '-q', '-b', 'main');
  for (const [key, value] of [['user.name', 'T'], ['user.email', 't@example.invalid'], ['commit.gpgsign', 'false']]) g(site, 'config', key, value);
  g(site, 'remote', 'add', 'origin', 'https://github.com/example/site.git');
  await writeFile(path.join(site, 'base.txt'), 'base\n'); g(site, 'add', '.'); g(site, 'commit', '-qm', 'base');
  g(site, 'update-ref', 'refs/remotes/origin/main', 'HEAD'); g(site, 'symbolic-ref', 'refs/remotes/origin/HEAD', 'refs/remotes/origin/main'); // the default branch, as a clone knows it
  g(site, 'switch', '-qc', 'work');
  for (const who of ['desk', 'phone']) for (const scope of ['all', 'project']) {
    const folder = path.join(directory, 'skills-from', `${who}-${scope}`);
    await mkdir(folder, { recursive: true });
    await writeFile(path.join(folder, 'SKILL.md'), `---\nname: ${who}-${scope}\ndescription: A test skill\n---\nBody\n`);
  }
  // The memory limit's row can change only a slice file P9 wrote.
  await writeLimit(sliceFile(directory), limitText(null));
  await writeFile(path.join(workspace, 'hub/registry.json'), JSON.stringify({ scripts: [], apps: [], pages: [] }));
  await writeFile(path.join(workspace, 'hub/space.json'), JSON.stringify({ sections: [{ id: 'notes', title: 'Notes', quick_note: { root: 'vault', path: 'inbox' } }] }));
  await writeFile(settings, JSON.stringify({ registry: 'hub/registry.json', space: 'hub/space.json', hub: 'hub', notes_roots: { vault } }));
  return { args: ['--settings', settings, '--acp-override', path.join(root, 'test/fake-acp-agent.mjs')] };
}

async function start(t) {
  const server = await remoteDaemon(t, { setup });
  const project = (await server.desk('/projects', 'POST', { name: 'Site', work: { kind: 'p9' } })).body.project.id;
  const made = await server.desk('/chat', 'POST', { provider: 'claude', project, folder: 'site' });
  assert.equal(made.status, 201, made.text);
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const device = await passkeyDevice(browser, server, 'phone-' + randomUUID().slice(0, 5));
  const session = await enrollDevice(server, device);
  return { server, project, chat: made.body.conversation, browser, session, site: path.join(server.workspace, 'site') };
}
const revoke = async (server) => { for (const { id } of (await server.desk('/devices')).body.devices.filter((d) => d.state !== 'revoked')) assert.equal((await server.desk(`/devices/${id}/revoke`, 'POST')).status, 200); };
const until = async (check, what, ms = 20000) => { for (const end = Date.now() + ms; !(await check());) { assert.ok(Date.now() < end, 'timed out: ' + what); await new Promise((r) => setTimeout(r, 50)); } };
// What a commit names: the state the card showed and the one file picked.
async function commitBody(server, chat, file) {
  const st = (await server.desk(`/chat/${chat}/git`)).body;
  assert.ok(st.stamp, JSON.stringify(st));
  return { action: 'commit', stamp: st.stamp, root: st.root, head: st.head, branch: st.branch, message: 'add ' + file, files: [file] };
}

// A chat's own MCP token, from the entry its agent was started with.
async function mcpToken(server, chat) {
  assert.equal((await server.desk(`/chat/${chat}/prompt`, 'POST', { text: 'mcp' })).status, 202);
  for (let after = 0, i = 0; i < 40; i++) {
    const { body } = await server.desk(`/chat/events?after=${after}&wait=2000`);
    after = body.cursor;
    const said = body.events.find((e) => e.conversation === chat && e.data?.content?.text?.startsWith('mcp:'));
    if (said) return JSON.parse(said.data.content.text.slice(4))[0].env.find((e) => e.name === 'P9_MCP_TOKEN').value;
  }
  throw new Error('no MCP entry');
}
// Another machine, linked to this one: the token it holds for this one, and its own window's session here.
async function linkPeer(t, server) {
  const peer = await remoteDaemon(t);
  await peer.desk('/machine', 'POST', { name: 'Studio Rig', kind: 'desktop' });
  const asked = await peer.desk('/machines/links/request', 'POST', { origin: server.origin });
  assert.equal(asked.status, 201, asked.text);
  assert.equal((await server.desk(`/machines/links/requests/${asked.body.requestId}/approve`, 'POST')).status, 200);
  assert.equal((await peer.desk('/machines/links/complete', 'POST', { requestId: asked.body.requestId })).status, 200);
  const pass = await peer.desk(`/machines/links/${(await server.desk('/machine')).body.id}/pass`, 'POST');
  assert.equal(pass.status, 200, pass.text);
  const window = remoteSession(await server.remote('/auth/pass', { method: 'POST', body: { pass: pass.body.pass } }));
  assert.ok(window.token && window.csrf, 'the linked machine\'s window is signed in here');
  // An app of before sends no token with a read; its cookie is in no browser.
  assert.equal((await server.remote('/chat', { headers: { cookie: 'p9s=' + window.token } })).status, 200);
  const db = new DatabaseSync(ledgerPath(peer), { readOnly: true });
  try { return { peer, window, token: db.prepare('SELECT outbound_token FROM machine_links').get().outbound_token }; } finally { db.close(); }
}
// Everyone but the owner, each sending what the phone would.
async function turnedAway(server, method, route, body, { session, mcp, link }) {
  const name = method + ' ' + route, as = async (options) => (await server.remote(route, { method, body, ...options })).status;
  assert.equal(await as({}), 401, name + ': no session');
  assert.equal(await as({ session, headers: { origin: 'https://evil.example' } }), 403, name + ': a foreign Origin');
  if (method !== 'GET') assert.equal(await as({ session, headers: { 'x-p9-csrf': '' } }), 403, name + ': no CSRF token');
  assert.equal(await as({ headers: { 'x-p9-mcp': mcp } }), 401, name + ': an MCP token');
  assert.equal(await as({ headers: { authorization: 'Bearer ' + link } }), 401, name + ': a link token');
  const socket = await http({ socketPath: server.credentials.socketPath, route, method, headers: { 'x-p9-mcp': mcp, ...(body && { 'content-type': 'application/json' }) }, body: body && JSON.stringify(body) });
  assert.ok([401, 403].includes(socket.status), `${name}: an MCP token on the desktop's socket got ${socket.status}`);
}

// Each test has its own daemon (and browser), so two run side by side.
describe('a phone\'s access', { concurrency: 2 }, () => {
test('a signed-in phone gets the desktop\'s answer on every opened route, and nobody else gets one', { timeout: 180000 }, async (t) => {
  const { server, project, chat, session, site } = await start(t);
  const mcp = await mcpToken(server, chat), link = (await linkPeer(t, server)).token;
  const macros = { desk: randomUUID(), phone: randomUUID() }, from = (who, scope) => path.join(server.directory, 'skills-from', `${who}-${scope}`);
  // [method, path, status, body]: path and body for the caller named, so the desktop's write and the phone's do not meet.
  const routes = [
    ['GET', () => `/chat/${chat}/git`, 200],
    ['GET', () => `/chat/${chat}/git/worktrees`, 200],
    ['GET', () => `/chat/${chat}/git/branches`, null], // linked by a write below, so only that both get the same answer
    ['GET', () => `/chat/${chat}/git/diff?file=desk.txt`, 200],
    ['GET', () => `/chat/${chat}/git/pr`, null], // GitHub's answer: no network here, so only that both get the same one
    ['POST', () => `/chat/${chat}/git`, 200, (who) => commitBody(server, chat, who + '.txt')],
    ['POST', () => `/chat/${chat}/repo`, 200, () => ({ folder: 'site' })],
    ['POST', () => `/projects/${project}/github`, 200, () => ({ folder: 'site' })],
    ['PUT', (who) => `/projects/${project}/macros/${macros[who]}`, 200, (who) => ({ name: who, kind: 'command', command: 'true' })],
    ['DELETE', (who) => `/projects/${project}/macros/${macros[who]}`, 200],
    ['POST', () => '/skills', 200, (who) => ({ folder: from(who, 'all') })],
    ['POST', () => `/projects/${project}/skills`, 200, (who) => ({ folder: from(who, 'project') })],
    ['POST', () => '/mission/notes/attach', 201, (who) => ({ root: 'vault', path: `inbox/${who}.png`, data: Buffer.from('png').toString('base64') })],
  ];
  for (const who of ['desk', 'phone']) await writeFile(path.join(site, who + '.txt'), who + '\n');
  const nothing = async () => ({ head: g(site, 'rev-parse', 'HEAD'), macros: (await server.desk(`/projects/${project}/macros`)).body.macros.length,
    skills: [(await server.desk('/skills')).body.skills.length, (await server.desk(`/projects/${project}/skills`)).body.skills.length],
    notes: await readdir(path.join(server.directory, 'vault/inbox')) });

  const before = await nothing();
  for (const [method, at, , make] of routes) await turnedAway(server, method, at('phone'), make && await make('phone'), { session, mcp, link });
  assert.deepEqual(await nothing(), before, 'a refused caller changed nothing');

  // The owner, on either screen.
  for (const [method, at, status, make] of routes) {
    const desk = await server.desk(at('desk'), method, make && await make('desk'));
    const phone = await server.remote(at('phone'), { method, session, body: make && await make('phone') });
    if (status) assert.equal(desk.status, status, `the desktop's ${method} ${at('desk')}: ${desk.text}`);
    assert.deepEqual([phone.status, phone.body?.error], [desk.status, desk.body?.error], `the phone's ${method} ${at('phone')}: ${phone.text}`);
    if (method === 'GET' && status) assert.deepEqual(phone.body, desk.body, method + ' ' + at('phone'));
  }
  assert.deepEqual(g(site, 'log', '--format=%s').split('\n'), ['add phone.txt', 'add desk.txt', 'base'], 'both commits are on the branch');
  assert.deepEqual((await readdir(path.join(server.directory, 'vault/inbox'))).sort(), ['desk.png', 'phone.png']);

  // Revoked: the same requests with the same session.
  const after = await nothing();
  await writeFile(path.join(site, 'late.txt'), 'late\n');
  const late = await commitBody(server, chat, 'late.txt');
  await revoke(server);
  for (const [method, at, , make] of routes) {
    const body = make && (at('phone').endsWith('/git') ? late : await make('phone'));
    assert.equal((await server.remote(at('phone'), { method, session, body })).status, 401, 'revoked: ' + method + ' ' + at('phone'));
  }
  assert.deepEqual(await nothing(), after, 'a revoked phone changed nothing');
});

test('a signed-in phone reads and changes every setting the desktop does, and no answer holds a profile\'s key or command', { timeout: 180000 }, async (t) => {
  const { server, chat, session } = await start(t);
  const mcp = await mcpToken(server, chat), link = (await linkPeer(t, server)).token;
  // [path, the desktop's change, the phone's change]: each is refused to everyone else first.
  const routes = [
    ['/terminal-greeting', { show: true }, { show: false }],
    ['/start-defaults', { set: { claude: { effort: 'low' } } }, { set: { claude: { effort: 'high' } } }],
    ['/git-writer', { style: 'One line.' }, { style: 'Two lines.' }],
    ['/notices', { set: { ready: 'note' } }, { set: { ready: 'message' } }],
    ['/auto-archive', { hours: 720 }, { hours: 2160 }],
    ['/idle-stop', { minutes: 240 }, { minutes: 1440 }],
    ['/memory-limit', { percent: 40 }, { percent: 60 }],
  ];
  const profile = (name) => ({ name, baseUrl: 'https://models.example.test/api', models: ['m-1'], key: 'sk-' + name + '-0001' });
  const read = async () => { const all = {}; for (const route of [...routes.map(([r]) => r), '/profiles', '/usage']) all[route] = (await server.desk(route)).body; return { ...all, '/usage': all['/usage'].telemetryTab }; };
  const before = await read();
  for (const [route, , body] of routes) { await turnedAway(server, 'GET', route, undefined, { session, mcp, link }); await turnedAway(server, 'POST', route, body, { session, mcp, link }); }
  await turnedAway(server, 'POST', '/telemetry-tab', { show: false }, { session, mcp, link });
  await turnedAway(server, 'GET', '/profiles', undefined, { session, mcp, link });
  await turnedAway(server, 'POST', '/profiles', profile('late'), { session, mcp, link });
  await turnedAway(server, 'DELETE', '/profiles/' + randomUUID(), undefined, { session, mcp, link });
  assert.deepEqual(await read(), before, 'a refused caller changed nothing');

  for (const [route, desk, phone] of routes) {
    const one = await server.desk(route, 'POST', desk), was = await server.desk(route);
    assert.equal(one.status, 200, `the desktop's ${route}: ${one.text}`);
    const two = await server.remote(route, { method: 'POST', session, body: phone });
    assert.equal(two.status, 200, `the phone's ${route}: ${two.text}`);
    assert.deepEqual(Object.keys(two.body), Object.keys(one.body), route + ': the same answer');
    const now = await server.desk(route);
    assert.notDeepEqual(now.body, was.body, route + ': the phone\'s change is kept');
    assert.deepEqual((await server.remote(route, { session })).body, now.body, route + ': the phone reads what the desktop does');
    // A value the desktop is refused is refused here in the same words.
    const bad = { nope: 1 }, refused = await server.desk(route, 'POST', bad), here = await server.remote(route, { method: 'POST', session, body: bad });
    assert.equal(refused.status, 400, route);
    assert.deepEqual([here.status, here.body], [refused.status, refused.body], route);
  }
  assert.equal((await server.remote('/telemetry-tab', { method: 'POST', session, body: { show: false } })).status, 200);
  assert.equal((await server.desk('/usage')).body.telemetryTab, false);

  // Profiles: made, changed and removed from the phone. The key and the command go in and never come out.
  const secrets = ['sk-Phone-0001', 'print-my-key'], answers = [];
  const ask = async (method, route, body) => { const r = await server.remote(route, { method, session, body }); answers.push(r.text); return r; };
  const made = await ask('POST', '/profiles', profile('Phone'));
  assert.equal(made.status, 200, made.text);
  const { id } = made.body.profile;
  assert.equal(made.body.profile.secret, 'key');
  const changed = await ask('POST', '/profiles', { id, name: 'Phone', baseUrl: 'https://models.example.test/api', models: ['m-1', 'm-2'], command: '/usr/bin/print-my-key now' });
  assert.deepEqual([changed.status, changed.body.profile?.secret], [200, 'command'], changed.text);
  assert.deepEqual((await ask('GET', '/profiles')).body, (await server.desk('/profiles')).body);
  await ask('GET', '/profiles/names');
  for (const secret of secrets) assert.ok(!answers.join().includes(secret), 'an answer holds ' + secret);
  assert.equal((await ask('DELETE', '/profiles/' + id)).status, 200);
  assert.deepEqual((await server.desk('/profiles')).body.profiles, []);

  const last = await read();
  await revoke(server);
  for (const [route, , body] of routes) for (const method of ['GET', 'POST']) assert.equal((await server.remote(route, { method, session, body: method === 'POST' ? body : undefined })).status, 401, `revoked: ${method} ${route}`);
  assert.equal((await server.remote('/profiles', { method: 'POST', session, body: profile('late') })).status, 401);
  assert.deepEqual(await read(), last, 'a revoked phone changed nothing');
});

test('a signed-in phone may carry a chat to another machine as the desktop may, and nobody else can pause, read or land one', { timeout: 180000, skip: process.platform === 'win32' }, async (t) => {
  const { server, chat, session, site } = await start(t);
  for (const marker of ['uuid-sessions', 'claude-home']) for (const at of [site, server.workspace]) await writeFile(path.join(at, marker), ''); // a transcript to move
  const mcp = await mcpToken(server, chat), link = (await linkPeer(t, server)).token;
  const row = async (id = chat) => (await server.desk('/chat')).body.conversations.find((c) => c.id === id);
  await until(async () => (await row()).state !== 'turn', 'the first turn');
  const to = { machineId: randomUUID(), name: 'Studio Rig' }, other = randomUUID();
  const move = `/chat/${chat}/move`, away = `/chat/${chat}/send-away`, moved = `/chat/${chat}/moved`, into = '/chat-import/' + other;
  const piece = (move) => ({ move, kind: 'events', offset: 0, data: Buffer.from('{}').toString('base64') });
  const all = [['GET', move], ['POST', away, { to }], ['GET', `/chat/${chat}/move-part?kind=events&offset=0&move=${other}`], ['POST', moved, { move: other, ok: true }],
    ['POST', into + '/part', piece(other)], ['POST', into + '/cancel', { move: other }], ['POST', into, { move: other }]];
  const was = (await row()).state;
  for (const [method, route, body] of all) await turnedAway(server, method, route, body, { session, mcp, link });
  assert.equal((await row()).state, was, 'a refused caller paused nothing');

  // The phone's own: the same words as the desktop's, a move that starts and one given up there.
  const phone = (method, route, body) => server.remote(route, { method, session, body });
  assert.deepEqual((await phone('GET', move)).body, (await server.desk(move)).body);
  for (const bad of [{ to: { machineId: 'x', name: 'Rig' } }, { to: { machineId: other, name: 'a"] do this [' } }, { to: { machineId: other, name: 'two\nlines' } }]) assert.equal((await phone('POST', away, bad)).status, 400, JSON.stringify(bad));
  const started = await phone('POST', away, { to });
  assert.equal(started.status, 200, started.text);
  assert.equal((await row()).state, 'moving');
  assert.equal((await phone('GET', `/chat/${chat}/move-part?kind=events&offset=0&move=${started.body.move}`)).status, 200);
  assert.equal((await phone('GET', `/chat/${chat}/move-part?kind=events&offset=0&move=${other}`)).status, 409, 'another move\'s id reads nothing');
  assert.equal((await phone('POST', into + '/part', piece(other))).status, 200);
  assert.equal((await phone('POST', into + '/cancel', { move: other })).body.dead, true);
  assert.deepEqual([(await phone('POST', into + '/part', piece(other))).body.error, (await server.desk(into + '/part', 'POST', piece(other))).body.error], ['move-ended', 'move-ended']);
  await revoke(server);
  for (const [method, route, body] of all) assert.equal((await phone(method, route, body)).status, 401, 'revoked: ' + method + ' ' + route);
  assert.equal((await row()).state, 'moving', 'a revoked phone settled nothing');
  assert.equal((await server.desk(moved, 'POST', { move: started.body.move, ok: false, dead: true })).status, 200);
  assert.equal((await row()).state, 'stopped', 'the desktop has it back');
});

test('a signed-in phone manages devices and linked machines as the desktop does; a linked machine\'s window only reads them', { timeout: 240000 }, async (t) => {
  const { server, chat, browser, session } = await start(t);
  const mcp = await mcpToken(server, chat), { window, token: link } = await linkPeer(t, server), other = await remoteDaemon(t);
  const otherId = (await other.desk('/machine')).body.id;
  const list = async () => (await server.desk('/devices')).body, links = async () => (await server.desk('/machines/links')).body;
  const extra = {}, asking = {};
  for (const who of ['desk', 'phone']) {
    extra[who] = (await enrollDevice(server, await passkeyDevice(browser, server, 'spare-' + who))).device;
    asking[who] = await askEnrollment(server, 'new-' + who);
  }
  // A request to link from the other machine, waiting here.
  const ask = async () => { const r = await other.desk('/machines/links/request', 'POST', { origin: server.origin }); assert.equal(r.status, 201, r.text); assert.ok(!('claimHash' in r.body), r.text); return r.body.requestId; };
  const waiting = await ask(), linkedId = (await links()).links[0].machineId;

  const reads = ['/devices', '/machines/links', '/machines/tailnet'];
  const writes = [
    [`/devices/enrollments/${asking.phone}/approve`], [`/devices/enrollments/${asking.phone}/refuse`], [`/devices/${extra.phone}/lock`], [`/devices/${extra.phone}/revoke`],
    ['/devices/reset'], ['/machines/links/request', { origin: other.origin }], ['/machines/links/complete', { requestId: randomUUID() }],
    [`/machines/links/requests/${waiting}/approve`], [`/machines/links/requests/${waiting}/refuse`], [`/machines/links/${linkedId}/unlink`], ['/machines/links/sync'],
  ];
  // audit moves with every refusal, so only the devices, the requests and the links are compared.
  const state = async () => { const { devices, enrollments } = await list(); return { devices, enrollments, ...await links() }; };
  const before = await state();
  for (const route of reads) await turnedAway(server, 'GET', route, undefined, { session, mcp, link });
  for (const [route, body] of writes) await turnedAway(server, 'POST', route, body, { session, mcp, link });
  // The linked machine's window: it reads, and is told why it may not change anything.
  for (const [route, body] of writes) {
    const r = await server.remote(route, { method: 'POST', session: window, body });
    assert.deepEqual([r.status, r.body], [403, { error: 'device-required' }], 'a linked window: ' + route);
  }
  for (const route of reads) {
    const r = await server.remote(route, { session: window });
    assert.equal(r.status, 200, 'a linked window reads ' + route);
    if (route === '/machines/tailnet') assert.deepEqual(Object.keys(r.body), ['suffix'], 'a linked window gets no list of machines');
    if (route === '/machines/links') assert.deepEqual(r.body.requests.map((x) => [x.id, 'claimHash' in x]), [[waiting, false]]);
  }
  for (const [method, route, status] of [['GET', '/machines/links/ssh', 404], ['POST', '/machines/links/ssh', 403], ['POST', '/machines/links/ssh/cancel', 403]])
    assert.equal((await server.remote(route, { method, session: window, body: method === 'POST' ? { ssh: 'machine-b' } : undefined })).status, status, `a linked window: ${method} ${route}`);
  const seen = (await server.remote('/devices', { session: window })).body;
  assert.match(seen.self, /^link:/);
  assert.deepEqual([seen.audit, seen.enrollments.map((e) => [e.name, e.id])], [undefined, [['new-desk', undefined], ['new-phone', undefined]]], 'a linked window gets no audit and no ids to finish an enrollment with');
  assert.deepEqual(await state(), before, 'a refused caller changed nothing');

  // The owner, on either screen. self is the only thing a phone's answer adds: which device is asking.
  const callers = { desk: (route, body) => server.desk(route, 'POST', body), phone: (route, body) => server.remote(route, { method: 'POST', session, body }) };
  for (const route of reads) {
    const phone = await server.remote(route, { session }), desk = await server.desk(route), { self, ...rest } = phone.body;
    assert.equal(phone.status, 200, route);
    if (route === '/machines/tailnet') { // the machines on the tailnet are the desktop's to list
      assert.ok('machines' in desk.body, desk.text);
      assert.deepEqual(phone.body, { suffix: desk.body.suffix });
    } else if (route === '/machines/links') { // so is what the ssh check compares
      assert.match(desk.body.requests[0].claimHash, /./);
      assert.deepEqual(rest, { ...desk.body, requests: desk.body.requests.map(({ claimHash, ...request }) => request) });
    } else assert.deepEqual(rest, desk.body, route);
    assert.equal(self, route === '/machines/tailnet' ? undefined : session.device);
  }
  // Linking over ssh is on the desktop socket only: signed in or not, a phone has no such route.
  for (const [method, route, body] of [['GET', '/machines/links/ssh'], ['POST', '/machines/links/ssh', { ssh: 'machine-b' }], ['POST', '/machines/links/ssh/cancel', {}]])
    assert.equal((await server.remote(route, { method, session, body })).status, 404, method + ' ' + route);
  assert.equal((await server.desk('/machines/links/ssh')).body.phase, 'idle', 'a phone started nothing');
  const ok = async (who, route, body, status = 200) => { const r = await callers[who](route, body); assert.equal(r.status, status, `${who} ${route}: ${r.text}`); return r.body; };
  assert.equal((await other.desk('/machines/links/requests/' + waiting + '/approve', 'POST')).status, 404, 'the machine that asked cannot approve itself');
  await ok('desk', `/machines/links/requests/${waiting}/refuse`);
  for (const who of ['desk', 'phone']) {
    await ok(who, `/devices/enrollments/${asking[who]}/approve`);
    await ok(who, `/devices/enrollments/${asking[who]}/refuse`);
    await ok(who, `/devices/${extra[who]}/lock`);
    assert.equal((await list()).devices.find((d) => d.id === extra[who]).state, 'locked');
    await ok(who, `/devices/${extra[who]}/revoke`);
    assert.equal((await list()).devices.find((d) => d.id === extra[who]).state, 'revoked');
    // Link from here, then unlink; then the other machine asks, and is refused, then approved.
    const asked = await ok(who, '/machines/links/request', { origin: other.origin }, 201);
    assert.equal((await other.desk('/machines/links/requests/' + asked.requestId + '/approve', 'POST')).status, 200);
    assert.equal((await ok(who, '/machines/links/complete', { requestId: asked.requestId })).link.machineId, otherId);
    await ok(who, '/machines/links/sync');
    await ok(who, `/machines/links/${otherId}/unlink`);
    assert.equal((await links()).links.some((l) => l.machineId === otherId), false);
    await ok(who, `/machines/links/requests/${await ask()}/refuse`);
    const last = await ask();
    await ok(who, `/machines/links/requests/${last}/approve`);
    await ok(who, `/machines/links/requests/${last}/refuse`);
  }
  // The audit says who did each.
  const { audit } = await list(), did = (event) => audit.filter((a) => a.event === event).map((a) => a.detail);
  for (const event of ['locked', 'revoked']) assert.deepEqual(did(event), [session.device, 'desktop'], event);
  for (const event of ['enroll-approved', 'enroll-refused']) for (const [who, name] of [['phone', session.device], ['desk', 'desktop']])
    assert.ok(did(event).includes(`${asking[who]} by ${name}`), event + ' by ' + who);

  for (const [event, times] of [['linked', 1], ['unlinked', 1], ['link-approved', 1], ['link-refused', 2]]) for (const name of [session.device, 'desktop'])
    assert.ok(did(event).filter((detail) => detail.endsWith(' by ' + name)).length >= times, event + ' by ' + name);

  // Reset: the phone is told it worked, and that was its last answer. Everything it opened is shut with it.
  assert.ok((await ok('phone', '/devices/reset')).revoked >= 1);
  for (const [name, who] of Object.entries({ phone: session, 'linked window': window })) assert.equal((await server.remote('/devices', { session: who })).status, 401, name + ' after the reset');
  for (const [route, body] of writes) assert.equal((await server.remote(route, { method: 'POST', session, body })).status, 401, 'after the reset: ' + route);
  assert.ok((await list()).audit.some((a) => a.event === 'reset' && a.detail.endsWith(' by ' + session.device)));
});

test('a new phone cannot let itself in; one that removes itself is told so, and a revoke during a link stops the link', { timeout: 120000 }, async (t) => {
  const { server, browser, session } = await start(t);
  const asking = await askEnrollment(server, 'newcomer');
  assert.equal((await server.remote(`/devices/enrollments/${asking}/approve`, { method: 'POST' })).status, 401);
  assert.equal((await server.remote('/auth/enroll/' + asking + '/options', { method: 'POST' })).status, 403, 'asking alone lets nobody in');
  const second = await enrollDevice(server, await passkeyDevice(browser, server, 'second'));
  const gone = await server.remote(`/devices/${second.device}/revoke`, { method: 'POST', session: second });
  assert.deepEqual([gone.status, gone.body?.result], [200, 'revoked'], gone.text);
  assert.equal((await server.remote('/devices', { session: second })).status, 401);

  // A machine that answers "complete" only when let go: the phone is revoked while this P9 waits for it.
  const machineId = randomUUID(), ids = [randomUUID(), randomUUID()], [requestId, own] = ids;
  let asked, letGo, ended;
  const reached = new Promise((r) => { asked = r; }), held = new Promise((r) => { letGo = r; });
  const slow = createServer(async (req, res) => {
    for await (const _ of req);
    if (req.url === '/machines/unlink') { ended = req.headers.authorization; return res.end('{}'); }
    const done = req.url.endsWith('/complete');
    if (done) { asked(); await held; }
    res.writeHead(done ? 200 : 201, { 'content-type': 'application/json' });
    res.end(JSON.stringify(done ? { machineId, name: 'Slow', tokenForPeer: 'x'.repeat(43), devices: [] } : { requestId: ids.shift(), code: '123456', machineId, name: 'Slow' }));
  });
  await new Promise((r) => slow.listen(0, '127.0.0.1', r));
  t.after(() => { slow.closeAllConnections(); slow.close(); });
  const begun = await server.remote('/machines/links/request', { method: 'POST', session, body: { origin: `http://slow.p9.localhost:${slow.address().port}` } });
  assert.equal(begun.status, 201, begun.text);
  const complete = server.remote('/machines/links/complete', { method: 'POST', session, body: { requestId } }).then((r) => r.status, () => 'cut');
  await reached;
  await revoke(server);
  letGo();
  assert.ok(['cut', 401].includes(await complete));
  await new Promise((r) => setTimeout(r, 1000)); // time for the link that would have followed the answer
  assert.deepEqual((await server.desk('/machines/links')).body.links, []);
  assert.equal(ended, 'Bearer ' + 'x'.repeat(43), 'and the other machine is told to end its half');
  // Nobody finishes a removed phone's request, the desktop included. Its own request to that machine links.
  assert.equal((await server.desk('/machines/links/complete', 'POST', { requestId })).status, 404);
  assert.equal((await server.desk('/machines/links/request', 'POST', { origin: `http://slow.p9.localhost:${slow.address().port}` })).body.requestId, own);
  assert.equal((await server.desk('/machines/links/complete', 'POST', { requestId: own })).status, 200);
});

test('another machine that answers 401 or 423 while linking does not sign the phone out', { timeout: 120000 }, async (t) => {
  const { server, session } = await start(t);
  const requestId = randomUUID(), errors = { 401: 'login-required', 423: 'locked' };
  let answer;
  const old = createServer(async (req, res) => {
    for await (const _ of req);
    res.writeHead(answer, { 'content-type': 'application/json' });
    res.end(JSON.stringify(answer === 201 ? { requestId, code: '123456', name: 'Old' } : { error: errors[answer] }));
  });
  await new Promise((r) => old.listen(0, '127.0.0.1', r));
  t.after(() => { old.closeAllConnections(); old.close(); });
  const post = async (route, body) => { const r = await server.remote(route, { method: 'POST', session, body }); return [r.status, r.body.error]; };
  const request = () => post('/machines/links/request', { origin: `http://old.p9.localhost:${old.address().port}` });
  for (answer of [401, 423]) assert.deepEqual(await request(), [502, errors[answer]]);
  answer = 201;
  assert.deepEqual(await request(), [201, undefined]);
  for (answer of [401, 423]) assert.deepEqual(await post('/machines/links/complete', { requestId }), [502, errors[answer]]);
  assert.equal((await server.remote('/devices', { session })).status, 200, 'the phone is still signed in');
});

test('a phone revoked while its commit runs the pre-commit hook leaves the branch where it was', { timeout: 120000 }, async (t) => {
  const { server, chat, session, site } = await start(t);
  const at = (name) => path.join(server.directory, name), hook = path.join(site, '.git/hooks/pre-commit');
  await mkdir(path.dirname(hook), { recursive: true });
  await writeFile(hook, `#!/bin/sh\ntouch '${at('started')}'\nwhile [ ! -f '${at('go')}' ]; do sleep 0.05; done\ntouch '${at('ended')}'\n`);
  await chmod(hook, 0o755);
  const later = path.join(site, '.git/hooks/commit-msg'); // the hook after the one running at the revoke
  await writeFile(later, `#!/bin/sh\ntouch '${at('later')}'\n`); await chmod(later, 0o755);
  await writeFile(path.join(site, 'a.txt'), 'a\n');
  const head = g(site, 'rev-parse', 'HEAD'), body = await commitBody(server, chat, 'a.txt');
  // The revoke cuts the phone's connection, so its request may end with no answer at all.
  const sent = server.remote(`/chat/${chat}/git`, { method: 'POST', session, body }).then((r) => r.status, () => 'cut');
  await until(() => there(at('started')), 'the hook runs');
  await revoke(server);
  await writeFile(at('go'), '');
  await until(() => there(at('ended')), 'the hook ends');
  assert.ok(['cut', 401].includes(await sent), 'the phone is told nothing was done');
  await new Promise((r) => setTimeout(r, 1500)); // time for the steps that would have followed the hook
  assert.equal(g(site, 'rev-parse', 'HEAD'), head, 'the branch did not move');
  assert.equal(await there(at('later')), false, 'the next hook did not run');
  // The same commit from the desktop goes through: the revoke stopped it, not the repository.
  await rm(hook);
  const done = await server.desk(`/chat/${chat}/git`, 'POST', await commitBody(server, chat, 'a.txt'));
  assert.equal(done.status, 200, done.text);
  assert.notEqual(g(site, 'rev-parse', 'HEAD'), head);
  assert.equal(await there(at('later')), true);
});

const shot = async (page, name) => { await page.waitForTimeout(400); const png = await page.screenshot({ type: 'png' }); if (!process.env.GITHUB_ACTIONS) console.log('P9_SHOT ' + name + ' ' + png.toString('base64')); };
// Asks each fade whether it still runs: the finished promise of one in a Library row off screen (content-visibility) never resolves.
const both = async (page, name) => { for (const look of ['light', 'dark']) { await page.evaluate((d) => document.documentElement.classList.toggle('dark', d), look === 'dark'); await page.evaluate(async () => { while (document.getAnimations().some((one) => one.playState === 'running' && one.effect?.getComputedTiming().endTime !== Infinity)) await new Promise(requestAnimationFrame); }); await shot(page, `${name}-${look}`); } };
// A phone's browser: a finger, not a mouse. No network in the dev space, so the page is told it is online.
async function phoneBrowser(browser, server, session) {
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
  await context.addCookies([{ name: 'p9s', value: session.token, url: server.origin, httpOnly: true, secure: true, sameSite: 'Strict' }]);
  await context.addInitScript((csrf) => { Object.defineProperty(navigator, 'onLine', { get: () => true, configurable: true }); sessionStorage.setItem('p9-csrf', csrf); }, session.csrf);
  return context;
}
const settingsPage = (page, name) => page.getByRole('navigation', { name: 'Settings pages' }).getByRole('button', { name, exact: true }).click();

test('at 390 px a phone commits, edits a macro, links a checkout and adds a skill', { timeout: 150000 }, async (t) => {
  const { server, project, chat, browser, session, site } = await start(t);
  const macro = randomUUID();
  assert.equal((await server.desk(`/projects/${project}/macros/${macro}`, 'PUT', { name: 'Lint', kind: 'command', command: 'true' })).status, 200);
  assert.equal((await server.desk(`/chat/${chat}/prompt`, 'POST', { text: 'hello' })).status, 202);
  const tidy = path.join(path.dirname(site), 'tidy');
  await mkdir(tidy); await writeFile(path.join(tidy, 'SKILL.md'), '---\ndescription: Tidies the notes.\n---\nTidy.\n');
  for (let i = 10; i < 40; i++) await writeFile(path.join(site, `page-${i}.txt`), 'new\n');
  const context = await phoneBrowser(browser, server, session);
  // GitHub's answer for the branch, and its page: there is no network here. slow: the read after the first never answers.
  const seen = (await server.desk(`/chat/${chat}/git`)).body, pull = 'https://github.com/example/site/pull/7';
  let slow = false;
  await context.route('**/git/pr', (r) => slow ? undefined : r.fulfill({ json: { root: seen.root, remote: seen.remote, branch: 'work', local: 'work', head: seen.head, gh: 'ok', pr: { number: 7, title: 'Add the page', url: pull } } }));
  await context.route(pull, (r) => r.fulfill({ contentType: 'text/html', body: 'the pull request' }));
  const page = await context.newPage(), errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.goto(server.origin + '/next/#chat=' + chat);
  await page.getByText('echo:hello', { exact: true }).waitFor({ timeout: 30000 });
  await page.getByRole('button', { name: 'Open workspace panels', exact: true }).click();

  // Git: the button says Commit, and the commit is made on the branch.
  const go = page.locator('[data-slot="git-go"]');
  await go.filter({ hasText: 'Commit' }).waitFor({ timeout: 20000 });
  await both(page, 'phone-card-git');
  // View PR opens its tab inside the tap: Safari blocks one opened after a wait, so it may not ask GitHub first.
  await page.locator('[data-slot="git-menu"]').click();
  const view = page.locator('[data-git-item="view-pr"]', { hasText: 'View PR #7' });
  await view.waitFor();
  await both(page, 'phone-git-menu');
  slow = true;
  const [tab] = await Promise.all([context.waitForEvent('page', { timeout: 5000 }), view.click()]);
  await tab.waitForURL(pull);
  await tab.close();
  slow = false;
  await go.click();
  const commit = page.locator('[data-slot="git-commit"]');
  await commit.locator('[name="msg"]').fill('Add the page from the phone');
  assert.deepEqual(await sticksOut(page, '[data-slot="git-commit"]'), [], 'the commit window fits 390 px');
  await commit.locator('code').first().evaluate((n) => { n.textContent = 'site'; }); // the shots are published: no path of the machine that made them
  await both(page, 'phone-git-commit');
  // The keyboard takes half the screen: the window stays inside what is left and scrolls to its button.
  await page.setViewportSize({ width: 390, height: 420 });
  const box = await commit.boundingBox();
  assert.ok(box.y >= 0 && box.y + box.height <= 420, 'the commit window fits above the keyboard: ' + JSON.stringify(box));
  await commit.locator('[data-slot="git-commit-ok"]').scrollIntoViewIfNeeded();
  await both(page, 'phone-git-commit-keyboard');
  await commit.locator('[data-slot="git-commit-ok"]').click();
  await until(() => g(site, 'log', '-1', '--format=%s') === 'Add the page from the phone', 'the commit');
  await page.setViewportSize({ width: 390, height: 844 });
  await commit.waitFor({ state: 'detached' });

  // Macros: the pencil shows with no hover, and the edit is saved.
  const pencil = page.locator('[data-slot="macro-edit"]').first();
  await pencil.scrollIntoViewIfNeeded();
  assert.equal(await pencil.evaluate((n) => getComputedStyle(n).opacity), '1', 'a finger cannot hover, so the pencil is always there');
  await both(page, 'phone-card-macros');
  await pencil.click();
  const form = page.locator('[data-slot="macro-form"]');
  await form.locator('[name="name"]').fill('Lint all');
  assert.deepEqual(await sticksOut(page, '[data-slot="macro-form"]'), [], 'the macro window fits 390 px');
  await both(page, 'phone-macro-form');
  await form.getByRole('button', { name: 'Save', exact: true }).click();
  await until(async () => (await server.desk(`/projects/${project}/macros`)).body.macros[0].name === 'Lint all', 'the saved macro');

  // The project page: its GitHub checkout is picked from the computer's folders, and a skill is added by its path.
  await form.waitFor({ state: 'detached' });
  await page.keyboard.press('Escape'); // the card
  await page.getByTitle("Open this project's page").click();
  const github = page.getByRole('region', { name: 'GitHub' });
  await github.getByRole('button', { name: 'Link GitHub checkout…' }).click();
  const folders = page.locator('[data-slot="remote-folders"]');
  await folders.locator('[data-fdir="site"]').click();
  await folders.getByRole('button', { name: 'Select', exact: true }).click();
  await github.getByText('example/site', { exact: true }).waitFor();
  await github.scrollIntoViewIfNeeded();
  await both(page, 'phone-project-github');
  await github.getByRole('button', { name: 'Unlink' }).click();
  await github.getByRole('button', { name: 'Link GitHub checkout…' }).waitFor();
  const skills = page.locator('[data-slot="project-skills"]');
  await skills.getByRole('textbox', { name: 'Skill folder' }).fill(path.join(server.directory, 'skills-from/phone-project'));
  await skills.getByRole('button', { name: 'Add skill' }).click();
  const added = page.getByRole('dialog', { name: 'phone-project' });
  await added.getByRole('button', { name: 'Switch on', exact: true }).waitFor();
  assert.deepEqual(await sticksOut(page, '[data-slot="skill-window"]'), [], 'the skill window fits 390 px');
  await both(page, 'phone-skill-added');
  await added.getByRole('button', { name: 'Switch on', exact: true }).click();
  await skills.locator('[data-slot="project-skill"][data-on]').waitFor();

  // Settings, Skills: one for all projects, browsed to on P9's computer; the folder picker opens over Settings and closes back to it.
  await page.getByRole('button', { name: 'Open threads sidebar', exact: true }).click();
  await page.getByRole('button', { name: 'Settings', exact: true }).click();
  await settingsPage(page, 'Skills');
  const win = page.locator('[data-slot="settings-window"]'), all = win.locator('[data-slot="project-skills"]');
  await all.getByText('No skills yet.').waitFor();
  assert.deepEqual(await sticksOut(page, '[data-slot="settings-window"]'), [], 'the Skills page fits 390 px');
  await both(page, 'phone-settings-skills');
  await all.getByRole('button', { name: 'Browse…' }).click();
  await folders.locator('[data-fdir="tidy"]').click();
  await both(page, 'phone-skills-browse');
  await folders.getByRole('button', { name: 'Select', exact: true }).click();
  await page.getByRole('dialog', { name: 'tidy' }).getByRole('button', { name: 'Remove', exact: true }).waitFor();
  await page.keyboard.press('Escape');
  await all.locator('[data-slot="project-skill"]', { hasText: 'Tidies the notes.' }).waitFor();
  await both(page, 'phone-settings-skills-added');
  assert.deepEqual((await server.desk('/skills')).body.skills.map((s) => [s.name, s.on]), [['tidy', false]]);
  // One project's, from the picker: the one added on its page, and removed here.
  await win.getByRole('button', { name: 'Skills for' }).click();
  await page.getByRole('menuitemradio').nth(1).click();
  await all.locator('[data-slot="project-skill"][data-on]', { hasText: 'phone-project' }).click();
  await page.getByRole('dialog', { name: 'phone-project' }).getByRole('button', { name: 'Remove', exact: true }).click();
  await all.getByText('No skills yet.').waitFor();
  assert.deepEqual((await server.desk(`/projects/${project}/skills`)).body.skills, []);
  assert.deepEqual(errors, []);
});

test('at 390 px the phone reviews each changed file from Files, then commits', { timeout: 150000 }, async (t) => {
  const { server, chat, browser, session, site } = await start(t);
  await mkdir(path.join(site, 'src'));
  const lines = Array.from({ length: 30 }, (_, i) => `value_${i} = ${i}`);
  await writeFile(path.join(site, 'src/app.py'), lines.join('\n') + '\n'); await writeFile(path.join(site, 'old.txt'), 'old\n'); g(site, 'add', '.'); g(site, 'commit', '-qm', 'app');
  lines[4] = 'value_4 = "a line long enough that a phone has to wrap it, with nothing pushed off the side of the screen"';
  await writeFile(path.join(site, 'src/app.py'), lines.join('\n') + '\nprint(value_4)\n'); await rm(path.join(site, 'old.txt'));
  await writeFile(path.join(site, 'photo.bin'), Buffer.from([0, 1, 2]));
  for (let i = 10; i < 40; i++) await writeFile(path.join(site, `page-${i}.txt`), 'new\n');
  assert.equal((await server.desk(`/chat/${chat}/prompt`, 'POST', { text: 'hello' })).status, 202);
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
  await context.addCookies([{ name: 'p9s', value: session.token, url: server.origin, httpOnly: true, secure: true, sameSite: 'Strict' }]);
  await context.addInitScript((csrf) => { Object.defineProperty(navigator, 'onLine', { get: () => true, configurable: true }); sessionStorage.setItem('p9-csrf', csrf); }, session.csrf);
  let broken = false;
  await context.route('**/git/diff?*', (r) => broken ? r.fulfill({ status: 409, json: { error: 'diff-failed' } }) : r.continue());
  const page = await context.newPage(), errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.goto(server.origin + '/next/#chat=' + chat);
  await page.getByText('echo:hello', { exact: true }).waitFor({ timeout: 30000 });
  await page.locator('[data-slot="phone-nav"]').getByRole('button', { name: 'Files', exact: true }).click();
  const open = page.locator('[data-slot="files-changes"]');
  await open.filter({ hasText: '33 changed files in ' }).waitFor({ timeout: 20000 });
  await shot(page, 'phone-files-changes');
  await open.click();
  const view = page.locator('[data-slot="changes"]'), row = (name) => view.locator(`[data-path="${name}"]`);
  await row('src/app.py').waitFor();
  assert.deepEqual(await view.locator('li').evaluateAll((all) => [...new Set(all.map((n) => n.querySelector('button > span:last-child').textContent))].sort()), ['changed', 'deleted', 'new']);
  assert.deepEqual(await sticksOut(page, '[data-slot="changes"]'), [], 'the list fits 390 px');
  await shot(page, 'phone-changes');

  // One file: its lines, long ones wrapped; Escape goes back to the list where it was, and only then closes.
  const diff = view.locator('[data-slot="changes-diff"]');
  await row('src/app.py').click();
  await diff.locator('[data-kind="add"]', { hasText: 'print(value_4)' }).waitFor();
  assert.equal(await diff.locator('[data-kind="del"]').count(), 1);
  await until(() => diff.locator('[data-kind="add"]').first().evaluate((n) => new Set([...n.lastElementChild.querySelectorAll('*')].map((x) => getComputedStyle(x).color)).size > 1), 'the code is drawn in its colours');
  assert.ok(await diff.evaluate((n) => n.scrollWidth <= n.clientWidth), 'a long line wraps');
  assert.deepEqual(await sticksOut(page, '[data-slot="changes"]'), [], 'the diff fits 390 px');
  await shot(page, 'phone-changes-diff');
  await page.keyboard.press('Escape');
  await diff.waitFor({ state: 'detached' });
  await until(() => row('src/app.py').evaluate((n) => n === document.activeElement), 'the row that was open has the focus');
  await row('photo.bin').click();
  await diff.getByText('This is not a text file').waitFor();
  await view.getByRole('button', { name: 'Back to the changed files' }).click();
  // A read that failed says so, and Retry reads it again.
  broken = true;
  await row('old.txt').click();
  await diff.getByRole('alert').getByText("Git could not read this file's changes.").waitFor();
  broken = false;
  await diff.getByRole('button', { name: 'Retry' }).click();
  await diff.locator('[data-kind="del"]', { hasText: 'old' }).waitFor();
  assert.equal(await diff.getByRole('alert').count(), 0);

  // Commit from here: the card's own dialog, over this one. The open file is no change after it, so the list is back, empty.
  await view.locator('[data-slot="git-go"]', { hasText: 'Commit' }).click();
  const commit = page.locator('[data-slot="git-commit"]');
  await commit.locator('[name="msg"]').fill('Reviewed on the phone');
  await commit.locator('[data-slot="git-commit-ok"]').click();
  await until(() => g(site, 'log', '-1', '--format=%s') === 'Reviewed on the phone', 'the commit');
  // git moves the branch before it writes its index, so a status read between the two still lists the files.
  await until(() => g(site, 'status', '--porcelain') === '', 'every file is in the commit');
  await view.getByText('Nothing has changed since the last commit.').waitFor();
  const push = view.locator('[data-slot="git-go"]', { hasText: 'Push' });
  await push.waitFor();
  await page.locator('[data-slot="toast"]').first().waitFor();
  await page.waitForTimeout(500); // the notice has slid in
  assert.ok(await push.evaluate((n) => { const r = n.getBoundingClientRect(); return n.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2)); }), 'the notice leaves Push in reach');
  await shot(page, 'phone-changes-committed');
  await page.keyboard.press('Escape');
  await view.waitFor({ state: 'detached' });
  assert.equal(await open.count(), 0, 'nothing changed: no button');
  assert.deepEqual(errors, []);
});

test('at 390 px a save in Files brings up the changed files, and the view keeps up with the folder', { timeout: 150000 }, async (t) => {
  const { server, project, chat, browser, session, site } = await start(t);
  await writeFile(path.join(site, 'kept.txt'), 'kept\n'); g(site, 'add', '.'); g(site, 'commit', '-qm', 'kept');
  const linked = await server.desk(`/projects/${project}/github`, 'POST', { folder: 'site' });
  assert.equal(linked.status, 200, linked.text);
  assert.equal((await server.desk(`/chat/${chat}/prompt`, 'POST', { text: 'hello' })).status, 202);
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
  await context.addCookies([{ name: 'p9s', value: session.token, url: server.origin, httpOnly: true, secure: true, sameSite: 'Strict' }]);
  await context.addInitScript((csrf) => { Object.defineProperty(navigator, 'onLine', { get: () => true, configurable: true }); sessionStorage.setItem('p9-csrf', csrf); }, session.csrf);
  const page = await context.newPage(), errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  let asked = 0, askedAt = 0;
  const isPr = (r) => r.url().endsWith(`/chat/${chat}/git/pr`);
  let out = 0;
  page.on('request', (r) => { if (isPr(r)) { asked++; out++; } });
  for (const end of ['requestfinished', 'requestfailed']) page.on(end, (r) => { if (isPr(r)) { out--; askedAt = Date.now(); } });
  await page.goto(server.origin + '/next/#chat=' + chat);
  await page.getByText('echo:hello', { exact: true }).waitFor({ timeout: 30000 });
  await page.locator('[data-slot="phone-nav"]').getByRole('button', { name: 'Files', exact: true }).click();
  const files = page.locator('[data-slot="footer-page"][data-page="files"]'), open = page.locator('[data-slot="files-changes"]');

  // A clean folder has no button; saving a file is enough to bring it up, with no turn and no return to the window.
  await files.locator('[data-dir="site"]').click();
  await files.locator('[data-file="site/base.txt"]').click();
  assert.equal(await open.count(), 0);
  // The chat's own reads of its pull request, as it opened, are over: a status read during the first one asks once more.
  await until(() => asked && !out && Date.now() - askedAt > 2000, 'the pull request was read and answered');
  asked = 0;
  const editor = page.locator('[data-slot="file-editor"]');
  await fillFile(editor.locator('[data-slot="file-text"]'), 'edited\n');
  await editor.getByRole('button', { name: 'Save', exact: true }).click();
  await editor.getByText('saved', { exact: true }).waitFor();
  await page.keyboard.press('Escape');
  await editor.waitFor({ state: 'detached' });
  await open.filter({ hasText: '1 changed file in ' }).waitFor({ timeout: 10000 });
  assert.equal(asked, 0, 'a save does not ask GitHub for the pull request');

  // Taken out of git but kept on disk: git lists it twice, the view once. A folder with its own repository says so.
  g(site, 'rm', '-q', '--cached', 'kept.txt');
  await mkdir(path.join(site, 'nested')); g(path.join(site, 'nested'), 'init', '-q'); await writeFile(path.join(site, 'nested/a.txt'), 'a\n');
  assert.equal(g(site, 'status', '--porcelain').split('\n').length, 4);
  await open.click();
  const view = page.locator('[data-slot="changes"]'), diff = view.locator('[data-slot="changes-diff"]'), row = (name) => view.locator(`[data-path="${name}"]`);
  await row('nested/').waitFor();
  assert.deepEqual(await view.locator('[data-path]').evaluateAll((all) => all.map((n) => n.dataset.path + ' ' + n.lastElementChild.textContent).sort()), ['base.txt changed', 'kept.txt new', 'nested/ new']);
  await row('nested/').click();
  await diff.getByText('This folder is a git repository of its own').waitFor();
  await view.getByRole('button', { name: 'Back to the changed files' }).click();

  // The pull request list opens over the view: a tap in it and its Escape leave the view, and the open diff, as they were.
  await row('base.txt').click();
  await diff.locator('[data-kind="add"]', { hasText: 'edited' }).waitFor();
  await view.locator('[data-slot="git-menu"]').click();
  await page.getByRole('menuitem', { name: 'Pull requests' }).click();
  const pulls = page.locator('[data-slot="github-pulls"]');
  await pulls.getByRole('heading', { name: 'Pull requests' }).click();
  await page.keyboard.press('Escape');
  await pulls.waitFor({ state: 'detached' });
  await page.waitForTimeout(300); // a view that took the Escape too would be gone by now
  assert.equal(await diff.count(), 1, 'the diff is still open');
  await page.keyboard.press('Escape');
  await diff.waitFor({ state: 'detached' });

  // Put back on disk while it is listed: opening it finds no change, so the list comes back without it.
  g(site, 'checkout', '-q', '--', 'base.txt');
  await row('base.txt').click();
  await row('base.txt').waitFor({ state: 'detached', timeout: 10000 });
  await row('kept.txt').waitFor();
  assert.equal(await diff.count(), 0);
  await page.keyboard.press('Escape');
  await view.waitFor({ state: 'detached' });
  await open.filter({ hasText: '2 changed files in ' }).waitFor();
  assert.deepEqual(errors, []);
});

test('a phone opens web links only', () => {
  for (const url of ['javascript:alert(1)', 'file:///etc/hosts', '']) assert.throws(() => openTab(url), /only web links open/, url);
});

test('at 390 px a phone lets a device in, removes one, links a machine and approves one that asks', { timeout: 180000 }, async (t) => {
  const { server, chat, browser, session } = await start(t);
  const spare = await enrollDevice(server, await passkeyDevice(browser, server, 'Old tablet'));
  assert.equal((await server.desk(`/chat/${chat}/prompt`, 'POST', { text: 'hello' })).status, 202);
  await server.desk('/machine', 'POST', { name: 'Home Server', kind: 'server' });
  const peers = [];
  for (const [name, kind] of [['Studio Rig', 'desktop'], ['Garage Box', 'server']]) {
    const peer = await remoteDaemon(t);
    await peer.desk('/machine', 'POST', { name, kind });
    peers.push({ ...peer, id: (await peer.desk('/machine')).body.id });
  }
  const [studio, garage] = peers;
  const context = await phoneBrowser(browser, server, session);
  // Every test machine is one host name on another port, and cookies ignore ports: signing in to a second would sign the page
  // out of the first. So the other machines do not answer the page; the daemons still reach each other.
  for (const { origin } of peers) await context.route(origin + '/**', (r) => r.abort());
  const page = await context.newPage(), errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  const settings = async () => {
    await page.getByText('echo:hello', { exact: true }).waitFor({ timeout: 30000 });
    // A finger: a notice lies over this button for 6 s after a machine was linked, and a mouse resting on one keeps it up.
    await page.getByRole('button', { name: 'Open threads sidebar', exact: true }).tap();
    await page.getByRole('button', { name: 'Settings', exact: true }).click();
    await settingsPage(page, 'Remote Connect');
  };
  await page.goto(server.origin + '/next/#chat=' + chat);
  await settings();

  // Devices: a phone that asks shows with its code; approving it lets it finish; the phone in your hand is named.
  const devices = page.locator('[data-slot="settings-devices"]');
  const asking = await askEnrollment(server, 'Kitchen tablet');
  const { code } = (await server.desk('/devices')).body.enrollments.find((e) => e.id === asking);
  await devices.getByText('Code ' + code).waitFor({ timeout: 15000 });
  await devices.getByText(/This device · /).waitFor();
  await devices.scrollIntoViewIfNeeded();
  assert.deepEqual(await sticksOut(page, '[data-slot="settings-window"]'), [], 'Devices fits 390 px');
  await both(page, 'phone-devices');
  await devices.getByRole('button', { name: 'Approve Kitchen tablet' }).click();
  await devices.getByText(/Approved: waiting for the phone to finish/).waitFor();
  assert.equal((await server.remote('/auth/enroll/' + asking + '/options', { method: 'POST' })).status, 200, 'the new phone may finish');
  page.once('dialog', (d) => d.accept());
  await devices.getByRole('button', { name: 'Remove Old tablet' }).click();
  await devices.getByRole('button', { name: 'Remove Old tablet' }).waitFor({ state: 'detached' });
  assert.equal((await server.remote('/devices', { session: spare })).status, 401);

  // Your machines: link one by its address, with the code to approve on it.
  const machines = page.locator('[data-slot="settings-machines"]');
  await machines.getByRole('textbox', { name: 'Machine address to link' }).fill(studio.origin);
  await machines.getByRole('button', { name: 'Link machine', exact: true }).click();
  await machines.locator('[data-slot="machine-link-code"]').waitFor();
  const [request] = (await studio.desk('/machines/links')).body.requests;
  assert.ok((await machines.locator('[data-slot="machine-link-code"]').innerText()).includes(request.code));
  // One that asks from its own side waits here for an answer.
  const inbound = await garage.desk('/machines/links/request', 'POST', { origin: server.origin });
  await machines.getByText('Code ' + inbound.body.code).waitFor({ timeout: 15000 });
  await machines.scrollIntoViewIfNeeded();
  assert.deepEqual(await sticksOut(page, '[data-slot="settings-window"]'), [], 'Your machines fits 390 px');
  await both(page, 'phone-machines-waiting');
  assert.equal((await studio.desk(`/machines/links/requests/${request.id}/approve`, 'POST')).status, 200);
  await machines.locator(`[data-slot="machine-row"][data-machine="${studio.id}"]`).waitFor({ timeout: 20000 });
  await machines.getByRole('button', { name: 'Approve machine Garage Box' }).click();
  await until(async () => (await server.desk('/machines/links')).body.requests[0]?.state === 'approved', 'the approval');
  assert.equal((await garage.desk('/machines/links/complete', 'POST', { requestId: inbound.body.requestId })).status, 200);
  await machines.getByRole('button', { name: 'Unlink machine Garage Box' }).waitFor({ timeout: 15000 });
  // The page was opened before either was linked, so its rules do not name them: it says to reload, and the new page may.
  const reload = machines.locator('[data-slot="machine-reload"]');
  await reload.getByText(/Studio Rig and Garage Box/).waitFor({ timeout: 20000 });
  assert.deepEqual(await sticksOut(page, '[data-slot="settings-window"]'), [], 'the linked machines fit 390 px');
  await both(page, 'phone-machines-linked');
  const [loaded] = await Promise.all([page.waitForResponse((r) => r.url().startsWith(server.origin + '/next') && r.request().isNavigationRequest()), reload.getByRole('button', { name: 'Reload' }).click()]);
  const rules = loaded.headers()['content-security-policy'];
  for (const { origin } of peers) assert.ok(rules.includes(origin), 'the reloaded page may ask ' + origin);
  await settings();
  await machines.getByRole('button', { name: 'Unlink machine Garage Box' }).click();
  await page.locator('[data-slot="remove-machine"]').getByRole('button', { name: 'Remove from my machines' }).click();
  await until(async () => (await garage.desk('/machines/links')).body.links.length === 0, 'the unlink, on both sides');
  assert.equal(await reload.count(), 0);

  // The device in your hand: its own words before it goes, then the sign-in page.
  let said = '';
  page.once('dialog', (d) => { said = d.message(); void d.accept(); });
  await devices.getByRole('button', { name: 'Remove phone-' }).click();
  // Its own answer and the next refused read both lead there, so the page may be loaded twice.
  await page.getByRole('button', { name: 'Log in with passkey' }).waitFor({ timeout: 15000 });
  assert.match(said, /the device you are holding/);
  assert.deepEqual(errors, []);
});

test('at 390 px a window signed in from a linked machine shows devices and links with no buttons to change them', { timeout: 120000 }, async (t) => {
  const { server, chat, browser } = await start(t);
  assert.equal((await server.desk(`/chat/${chat}/prompt`, 'POST', { text: 'hello' })).status, 202);
  await server.desk('/machine', 'POST', { name: 'Home Server', kind: 'server' });
  const { peer, window } = await linkPeer(t, server);
  await askEnrollment(server, 'Kitchen tablet');
  const context = await phoneBrowser(browser, server, window);
  await context.route(peer.origin + '/**', (r) => r.abort());
  const page = await context.newPage();
  // The first answer held back: until it says whose window this is, nothing here offers to link.
  let letGo;
  const held = new Promise((r) => { letGo = r; });
  await page.route('**/machines/links', async (r) => { await held; await r.continue(); });
  await page.goto(server.origin + '/next/#chat=' + chat);
  await page.getByText('echo:hello', { exact: true }).waitFor({ timeout: 30000 });
  await page.getByRole('button', { name: 'Open threads sidebar', exact: true }).click();
  await page.getByRole('button', { name: 'Settings', exact: true }).click();
  await settingsPage(page, 'Remote Connect');
  const machines = page.locator('[data-slot="settings-machines"]');
  await machines.waitFor();
  await page.locator('[data-slot="settings-devices"]').getByText('Kitchen tablet').waitFor();
  assert.equal(await machines.getByRole('button', { name: 'Link machine' }).count(), 0, 'before the first answer');
  letGo();
  for (const slot of ['settings-devices', 'settings-machines']) {
    const part = page.locator(`[data-slot="${slot}"]`);
    await part.getByText(/signed in from a linked machine, so it can only look/).waitFor({ timeout: 15000 });
    assert.equal(await part.getByRole('button', { name: /^(Approve|Refuse|Remove|Unlink|Link machine)/ }).count(), 0, slot);
  }
  const devices = page.locator('[data-slot="settings-devices"]');
  await devices.getByText('Kitchen tablet').waitFor();
  await devices.scrollIntoViewIfNeeded();
  await both(page, 'phone-devices-linked-window');
});

test('at 390 px a phone has the desktop\'s Settings pages, and adds a provider profile', { timeout: 150000 }, async (t) => {
  const { server, chat, browser, session } = await start(t);
  assert.equal((await server.desk(`/chat/${chat}/prompt`, 'POST', { text: 'hello' })).status, 202);
  const page = await (await phoneBrowser(browser, server, session)).newPage(), errors = [], refused = [];
  page.on('pageerror', (e) => errors.push(e.message));
  // An archive check that ran while the phone was closed, as the daemon's record of it.
  await page.route('**/auto-archive', async (r) => {
    if (r.request().method() !== 'GET') return r.continue();
    return r.fulfill({ json: { ...(await server.desk('/auto-archive')).body, checks: [{ hours: 48, at: 1_700_000_000_000, count: 3 }] } });
  });
  // A mode picked on the desktop: the phone's own is another setting, so the page says what workers start in.
  assert.equal((await server.desk('/start-defaults', 'POST', { set: { claude: { mode: 'Bypass permissions' } } })).status, 200);
  await page.goto(server.origin + '/next/#chat=' + chat);
  await page.getByText('echo:hello', { exact: true }).waitFor({ timeout: 30000 });
  await until(() => page.evaluate(() => localStorage.getItem('p9-archived-said') === '[1700000000000]'), 'the archive check, said on the phone');
  await page.getByRole('button', { name: 'Open threads sidebar', exact: true }).click();
  page.on('response', (r) => { if (r.status() >= 400) refused.push(r.status() + ' ' + new URL(r.url()).pathname); });
  await page.getByRole('button', { name: 'Settings', exact: true }).click();
  const win = page.locator('[data-slot="settings-window"]');
  const fits = async (name, first) => {
    if (name !== 'General') await settingsPage(page, name);
    await first.waitFor({ timeout: 15000 });
    await page.waitForTimeout(500); // the page's other groups answer
    assert.deepEqual(await sticksOut(page, '[data-slot="settings-window"]'), [], name + ' fits 390 px');
    await both(page, 'phone-settings-' + name.toLowerCase().replace(' ', '-'));
  };
  await fits('General', win.getByRole('checkbox', { name: 'Show Tokens and Cost in Usage' }));
  await win.locator('[data-slot="settings-sprints"]').getByText('A branch per worker').waitFor();
  const greeting = win.getByRole('checkbox', { name: /welcome message/ });
  await greeting.click();
  await until(async () => (await server.desk('/terminal-greeting')).body.show === false, 'the greeting');
  await fits('Git', win.getByRole('textbox', { name: 'How to write it' }));
  await win.getByRole('textbox', { name: 'How to write it' }).fill('Short and plain.');
  await win.getByRole('textbox', { name: 'How to write it' }).blur();
  await until(async () => (await server.desk('/git-writer')).body.style === 'Short and plain.', 'the writing style');
  await fits('Bento', win.locator('[data-slot="bento-files"]'));
  await fits('Remote Connect', win.locator('[data-slot="settings-devices"]'));
  await fits('Chat Focus', win.locator('[data-slot="settings-starts"]'));
  for (const slot of ['settings-notices', 'settings-chats', 'settings-starts']) { await win.locator(`[data-slot="${slot}"]`).scrollIntoViewIfNeeded(); await both(page, 'phone-' + slot); }
  const workers = win.getByText(/^Workers of Claude start in Bypass permissions/);
  await workers.waitFor();
  await win.getByRole('button', { name: 'Workers of Claude: clear' }).click();
  await workers.waitFor({ state: 'detached' });
  assert.equal((await server.desk('/start-defaults')).body.claude.mode, undefined, 'cleared from the phone');
  // The other way round: the phone has its own mode and the daemon has none, so workers start in the agent's own.
  await win.getByRole('button', { name: 'Default mode for Claude' }).click();
  await page.getByRole('menuitemradio', { name: 'Manual', exact: true }).click();
  await until(async () => (await server.desk('/start-defaults')).body.claude.mode === 'Manual', 'the phone\'s mode');
  assert.equal((await server.desk('/start-defaults', 'POST', { set: { claude: { mode: '' } } })).status, 200);
  await settingsPage(page, 'Git'); await settingsPage(page, 'Chat Focus');
  await win.getByText(/^Workers of Claude start in Auto .* no pick is kept for them/).waitFor();
  assert.deepEqual(await sticksOut(page, '[data-slot="settings-window"]'), [], 'the workers line fits 390 px');
  await win.getByRole('button', { name: 'Workers of Claude: use Manual' }).click();
  await until(async () => (await server.desk('/start-defaults')).body.claude.mode === 'Manual', 'workers start in the phone\'s mode');

  await win.getByRole('button', { name: 'Add a profile' }).click();
  const form = win.locator('[data-slot="profile-form"]');
  await form.getByRole('textbox', { name: 'Name' }).fill('Far Cloud');
  await form.getByRole('textbox', { name: 'Base URL' }).fill('https://models.example.test/api');
  await form.getByRole('textbox', { name: 'Models' }).fill('glm-5.3');
  await form.getByLabel('Key', { exact: true }).fill('sk-from-the-phone-0001');
  await form.scrollIntoViewIfNeeded();
  assert.deepEqual(await sticksOut(page, '[data-slot="settings-window"]'), [], 'the profile form fits 390 px');
  await both(page, 'phone-profile-form');
  await form.getByRole('button', { name: 'Save' }).click();
  await win.getByText('Far Cloud', { exact: true }).waitFor({ timeout: 10000 });
  const { profiles } = (await server.desk('/profiles')).body;
  assert.deepEqual(profiles.map((p) => [p.name, p.models, p.secret]), [['Far Cloud', ['glm-5.3'], 'key']]);
  assert.ok(!(await page.content()).includes('sk-from-the-phone-0001'), 'the page keeps no key');
  await both(page, 'phone-profile-saved');
  assert.deepEqual(refused, [], 'Settings asked nothing the daemon refuses a phone');
  assert.deepEqual(errors, []);
});

// A folder with no remote, for sprints to work in, with P9 knowing the models the roles name (it learns them from a chat).
async function sprintHome(server, chat) {
  const solo = path.join(server.workspace, 'solo');
  await mkdir(solo); g(solo, 'init', '-q', '-b', 'main'); await writeFile(path.join(solo, 'a.txt'), 'one\n');
  g(solo, 'add', '.'); g(solo, '-c', 'user.name=T', '-c', 'user.email=t@example.invalid', 'commit', '-qm', 'first');
  assert.equal((await server.desk('/file-protection', 'POST', { on: false })).status, 200); // a save to the folder needs it off
  return { solo, mcp: await mcpToken(server, chat) };
}
// The sprint's own files, as its Setup page or an agent writes them: a lead, one worker, and an item of the user's own.
async function plan(folder, scripts = []) {
  const role = { provider: 'claude', model: CATALOG.find((a) => a.id === 'claude').ladder[0], effort: 'low' };
  await writeFile(path.join(folder, 'sprint.md'), '# Plan\n\n- [ ] A1: the piece. Role: w1.\n- [ ] O1v: a look at it. Role: owner.\n');
  await writeFile(path.join(folder, 'roles.json'), JSON.stringify({ folder: 'solo', roles: [{ key: 'lead', ...role }, { key: 'w1', ...role }] }));
  for (const key of ['lead', 'w1']) await writeFile(path.join(folder, `roles/${key}.work.md`), 'hello from ' + key);
  await writeFile(path.join(folder, 'hooks.json'), JSON.stringify({ scripts }));
}
const sprintRow = async (server, project, id) => (await server.desk('/projects/' + project)).body.project.sprints.find((s) => s.lead === id);
const fileHash = async (server, project, id, name) => (await sprintRow(server, project, id)).files.find((f) => f.name === name).hash;

test('a signed-in phone prepares, starts, runs, closes and saves a sprint as the desktop does, and nobody else touches one', { timeout: 300000 }, async (t) => {
  const { server, project, chat, session } = await start(t);
  const { solo, mcp } = await sprintHome(server, chat), link = (await linkPeer(t, server)).token;
  const check = { name: 'check', command: '/bin/true', point: 'before-start', blocking: true };

  // Everyone else, on a sprint the desktop is preparing.
  const prep = (await server.desk(`/projects/${project}/sprints`, 'POST', { title: 'Waiting' })).body;
  await plan(prep.folder, [check]);
  const hooks = await fileHash(server, project, prep.sprint, 'hooks.json'), at = '/sprints/' + prep.sprint;
  const routes = [
    ['GET', '/sprints'], ['GET', '/sprint-scripts'], ['GET', at + '/status'], ['GET', at + '/apply'], ['GET', at + '/close'],
    ['POST', `/projects/${project}/sprint-settings`, { source: '', setup: 'echo x' }], ['POST', `/projects/${project}/sprints`, { title: 'Late' }],
    ['POST', '/sprint-scripts', { save: check }], ['POST', '/sprint-scripts/allow', { on: true }], ['POST', at + '/merge', { on: true }],
    ['POST', at + '/seen', { name: 'hooks.json', hash: hooks }], ['POST', at + '/start', { hooks }], ['POST', at + '/run-script', { name: 'check' }],
    ['POST', at + '/pause', {}], ['POST', at + '/resume', {}], ['POST', at + '/approve-scripts', { hash: hooks }], ['POST', at + '/owner-done', { item: 'O1v' }],
    ['POST', at + '/apply', { yes: true, shown: 'x' }], ['POST', at + '/close', {}], ['POST', at + '/clean', {}],
  ];
  const state = async () => ({ project: (await server.desk('/projects/' + project)).body.project, scripts: (await server.desk('/sprint-scripts')).body,
    copies: (await server.desk('/sprints')).body, chats: (await server.desk('/chat')).body.conversations.length, solo: await readdir(solo) });
  const before = await state();
  for (const [method, route, body] of routes) await turnedAway(server, method, route, body, { session, mcp, link });
  assert.deepEqual(await state(), before, 'a refused caller changed nothing');

  // The owner, on either screen: a whole sprint each, step by step. Each step's status and the names in its answer are kept.
  const whole = async (who, ask) => {
    const steps = {}, step = async (name, status, method, route, body) => {
      const r = await ask(method, route, body);
      assert.equal(r.status, status, `${who}, ${name}: ${r.text}`);
      steps[name] = [r.status, Object.keys(r.body).sort()];
      return r.body;
    };
    await step('settings', 200, 'POST', `/projects/${project}/sprint-settings`, { source: '', setup: '' });
    const { sprint, folder } = await step('new', 201, 'POST', `/projects/${project}/sprints`, { title: 'By ' + who }), own = '/sprints/' + sprint;
    await plan(folder);
    await step('merge on', 200, 'POST', own + '/merge', { on: true });
    await step('to the library', 200, 'POST', '/sprint-scripts', { save: { ...check, name: 'check-' + who } });
    await step('to the sprint', 200, 'POST', '/sprint-scripts', { add: 'check-' + who, sprint });
    await step('out of the library', 200, 'POST', '/sprint-scripts', { remove: 'check-' + who });
    const shown = await fileHash(server, project, sprint, 'hooks.json');
    await step('seen', 200, 'POST', own + '/seen', { name: 'hooks.json', hash: shown });
    await step('start with other scripts', 409, 'POST', own + '/start', { hooks: 'a'.repeat(64) });
    const started = await step('start', 200, 'POST', own + '/start', { hooks: shown });
    assert.deepEqual(started.chats.map((c) => c.key), ['lead', 'w1']);
    assert.equal((await sprintRow(server, project, sprint)).started.by, 'owner');
    await until(async () => (await server.desk(`/chat/events?after=0&only=${sprint}`)).body.events.some((e) => e.data?.content?.text?.startsWith('echo:')), 'the lead answers its first message');
    await step('run a script', 200, 'POST', own + '/run-script', { name: 'check-' + who });
    await step('a script after Start', 200, 'POST', '/sprint-scripts', { save: { ...check, name: 'late', point: 'before-merge' }, sprint });
    const { hash, waiting } = await step('what waits', 200, 'GET', '/sprint-scripts?sprint=' + sprint);
    assert.deepEqual(waiting.map((s) => s.name), ['late']);
    await step('approve it', 200, 'POST', own + '/approve-scripts', { hash, names: ['late'] });
    await step('pause', 200, 'POST', own + '/pause', {});
    assert.equal((await sprintRow(server, project, sprint)).paused, true);
    await step('resume', 200, 'POST', own + '/resume', {});
    await step('own item', 200, 'POST', own + '/owner-done', { item: 'O1v' });
    await step('not an own item', 422, 'POST', own + '/owner-done', { item: 'A1' });
    await step('status', 200, 'GET', own + '/status');
    // The work, as a merge leaves it in the sprint's copy.
    const copy = path.join(folder, 'copy');
    await writeFile(path.join(copy, who + '.txt'), who + '\n'); g(copy, 'add', '.'); g(copy, '-c', 'user.name=T', '-c', 'user.email=t@example.invalid', 'commit', '-qm', who);
    // Close refuses while a chat it would stop does not stop; its chats have answered by now.
    await step('close', 200, 'POST', own + '/close', {});
    assert.ok((await sprintRow(server, project, sprint)).closed);
    await step('close again', 409, 'POST', own + '/close', {});
    await step('the closed page', 200, 'GET', own + '/status');
    const { shown: change, changes } = await step('the change', 200, 'GET', own + '/apply');
    assert.deepEqual(changes, [{ path: who + '.txt', status: 'A' }]);
    await step('a change not shown', 409, 'POST', own + '/apply', { yes: true, shown: 'x' });
    assert.equal(await there(path.join(solo, who + '.txt')), false);
    await step('save to the folder', 200, 'POST', own + '/apply', { yes: true, shown: change });
    assert.equal(await there(path.join(solo, who + '.txt')), true, 'the file is in the folder');
    await step('what was saved', 200, 'GET', own + '/close');
    await step('the copies', 200, 'GET', '/sprints');
    await step('clean up', 200, 'POST', own + '/clean', {});
    await step('allow later scripts', 200, 'POST', '/sprint-scripts/allow', { on: true });
    await step('ask for them again', 200, 'POST', '/sprint-scripts/allow', { on: false });
    return steps;
  };
  const desk = await whole('desk', (method, route, body) => server.desk(route, method, body));
  assert.deepEqual(await whole('phone', (method, route, body) => server.remote(route, { method, session, body })), desk, 'the phone gets the desktop\'s answers');

  const last = await state();
  await revoke(server);
  for (const [method, route, body] of routes) assert.equal((await server.remote(route, { method, session, body })).status, 401, 'revoked: ' + method + ' ' + route);
  assert.deepEqual(await state(), last, 'a revoked phone changed nothing');
});

test('a phone revoked while its sprint starts or closes: nothing not yet approved happens, and a start already recorded is finished', { timeout: 300000 }, async (t) => {
  const { server, project, chat, browser, session: first } = await start(t);
  await sprintHome(server, chat);
  // One script for each point: it says it ran, then waits while hold-<point> is there.
  const at = (name) => path.join(server.directory, name), wait = at('wait.mjs');
  await writeFile(wait, `import fs from 'node:fs'; const at = (n) => import.meta.dirname + '/' + n;
let s = ''; process.stdin.on('data', (d) => { s += d; }).on('end', async () => { const { point } = JSON.parse(s); fs.writeFileSync(at('ran-' + point), '');
while (fs.existsSync(at('hold-' + point))) await new Promise((r) => setTimeout(r, 50)); });`);
  const scripts = ['before-start', 'sprint-start', 'before-close'].map((point) => ({ name: point, command: `${process.execPath} ${wait}`, point, blocking: point !== 'sprint-start' }));
  const made = async (title) => { const s = (await server.desk(`/projects/${project}/sprints`, 'POST', { title })).body; await plan(s.folder, scripts); return { ...s, hooks: await fileHash(server, project, s.sprint, 'hooks.json') }; };
  const chats = async () => (await server.desk('/chat')).body.conversations;
  // The press, a revoke while the script named runs, and the script let go. The revoke may cut the answer off.
  const press = async (session, route, body, point) => {
    await writeFile(at('hold-' + point), ''); await rm(at('ran-' + point), { force: true });
    const sent = server.remote(route, { method: 'POST', session, body }).then((r) => r.status, () => 'cut');
    await until(() => there(at('ran-' + point)), point + ' runs');
    await revoke(server);
    await rm(at('hold-' + point));
    return sent;
  };
  const again = async (name) => enrollDevice(server, await passkeyDevice(browser, server, name));

  // Start, revoked before it is recorded: no record, no chat, no worker folder.
  const one = await made('One'), before = (await chats()).length;
  assert.ok(['cut', 401].includes(await press(first, `/sprints/${one.sprint}/start`, { hooks: one.hooks }, 'before-start')));
  await new Promise((r) => setTimeout(r, 1500)); // time for the steps that would have followed the script
  assert.equal((await sprintRow(server, project, one.sprint)).started, undefined, 'no start is recorded');
  assert.equal((await chats()).length, before, 'no chat was made');
  assert.equal(await there(path.join(one.folder, 'workers')), false);
  // The same press from the desktop goes through: the revoke stopped it, not the sprint.
  const go = await server.desk(`/sprints/${one.sprint}/start`, 'POST', { hooks: one.hooks });
  assert.equal(go.status, 200, go.text);

  // Close, revoked before its first chat is stopped: the sprint stays open with its chats.
  assert.ok(['cut', 401].includes(await press(await again('closer'), `/sprints/${one.sprint}/close`, {}, 'before-close')));
  await new Promise((r) => setTimeout(r, 1500));
  assert.equal((await sprintRow(server, project, one.sprint)).closed, undefined, 'no close is recorded');
  assert.ok((await chats()).filter((c) => c.id === one.sprint || c.parent === one.sprint).every((c) => c.state !== 'stopped'), 'its chats still run');

  // Start, revoked once it is recorded: both chats are made and each gets its first message.
  const two = await made('Two');
  await rm(at('ran-sprint-start'), { force: true });
  await press(await again('starter'), `/sprints/${two.sprint}/start`, { hooks: two.hooks }, 'sprint-start');
  const told = async (id) => (await server.desk(`/chat/events?after=0&only=${id}`)).body.events.some((e) => e.data?.content?.text?.startsWith('echo:'));
  await until(async () => { const w1 = (await chats()).find((c) => c.parent === two.sprint); return w1 && await told(two.sprint) && await told(w1.id); }, 'the lead and its worker answer', 60000);
  assert.equal((await sprintRow(server, project, two.sprint)).started.by, 'owner');
});

test('at 390 px a phone makes a sprint, adds a script, starts it, watches it, closes it and saves its change', { timeout: 240000 }, async (t) => {
  const { server, project, chat, browser, session } = await start(t);
  const { solo } = await sprintHome(server, chat);
  assert.equal((await server.desk(`/chat/${chat}/prompt`, 'POST', { text: 'hello' })).status, 202);
  const context = await phoneBrowser(browser, server, session), page = await context.newPage(), errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.goto(server.origin + '/next/#chat=' + chat);
  await page.getByText('echo:hello', { exact: true }).waitFor({ timeout: 30000 });
  const slot = (name) => page.locator(`[data-slot="${name}"]`), press = (name, within = page) => within.getByRole('button', { name, exact: true }).click();
  const fits = async (name) => assert.deepEqual(await sticksOut(page, `[data-slot="${name}"]`), [], name + ' fits 390 px');

  // The project page: the setup command every sprint uses, then a new sprint.
  await page.getByTitle("Open this project's page").click();
  const settings = slot('project-sprint-settings');
  await settings.getByRole('textbox', { name: 'Setup command' }).fill('true');
  await press('Save', settings);
  await settings.getByText('Saved', { exact: true }).waitFor();
  await settings.scrollIntoViewIfNeeded();
  await both(page, 'phone-sprint-settings');
  await press('New sprint');
  await slot('new-sprint').getByRole('textbox', { name: 'Sprint title' }).fill('Ship it');
  await fits('new-sprint');
  await press('Make it');
  await slot('sprint-setup').waitFor({ timeout: 15000 });
  const made = (await server.desk('/projects/' + project)).body.project.sprints[0];
  assert.equal(made.title, 'Ship it');
  const folder = await (async () => { // the plan is written by an agent or in the page's editor; here, straight into its folder
    for (const name of await readdir(server.directory, { recursive: true })) if (name.endsWith(path.join(made.lead, 'roles.json'))) return path.join(server.directory, path.dirname(name));
    throw new Error('no sprint folder');
  })();
  await plan(folder);

  // Its scripts, in their window over the Setup page.
  await press('Sprint scripts', slot('sprint-setup'));
  const scripts = slot('sprint-scripts');
  await scripts.locator('[name="name"]').fill('check');
  await scripts.locator('[name="command"]').fill('/bin/true');
  await fits('sprint-scripts');
  await both(page, 'phone-sprint-scripts');
  await press('Save to sprint', scripts);
  await scripts.locator('[data-slot="scripts-said"]', { hasText: 'In this sprint: check.' }).waitFor();
  await press('Close', scripts.locator('[data-slot="dialog-footer"]'));
  await scripts.waitFor({ state: 'detached' });

  // Setup: the roles, the files and Start. The page is read again so it shows the plan written above.
  await page.reload();
  await page.getByText('echo:hello', { exact: true }).waitFor({ timeout: 30000 });
  await page.getByTitle("Open this project's page").click();
  await slot('project-sprint').click();
  const setup = slot('sprint-setup');
  await setup.locator('[data-role="w1"]').waitFor();
  await both(page, 'phone-sprint-setup');
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), 390, 'Setup does not scroll sideways');
  await setup.locator('[data-slot="sprint-start"]').click();
  await until(async () => (await sprintRow(server, project, made.lead)).started, 'the start', 30000);
  await until(async () => (await server.desk('/chat')).body.conversations.some((c) => c.parent === made.lead), 'the worker\'s chat', 60000);
  const said = async (id) => (await server.desk(`/chat/events?after=0&only=${id}`)).body.events.some((e) => e.data?.content?.text?.startsWith('echo:'));
  await until(() => said(made.lead), 'the lead answers', 30000);

  // Its page: the plan, the chats, and an item of the user's own to close.
  const copy = path.join(folder, 'copy');
  await writeFile(path.join(copy, 'shipped.txt'), 'shipped\n'); g(copy, 'add', '.'); g(copy, '-c', 'user.name=T', '-c', 'user.email=t@example.invalid', 'commit', '-qm', 'ship');
  const sprint = slot('sprint-page');
  // Setup gives way to it by itself once the sprint has started.
  await sprint.locator('[data-slot="sprint-chat"]').nth(1).waitFor({ timeout: 20000 });
  await both(page, 'phone-sprint-page');
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), 390, 'the sprint\'s page does not scroll sideways');
  await press('Close', slot('owner-item'));
  await sprint.locator('[data-slot="owner-item"][data-owner="closed"]').waitFor();
  await press('Close sprint', sprint);
  await press('Close sprint', page.getByRole('dialog'));
  await sprint.locator('[data-slot="sprint-closed"]').waitFor({ timeout: 30000 });

  // The change it made, shown and saved to the folder on a yes.
  const yes = sprint.getByRole('button', { name: 'Yes, save to my folder' });
  await yes.scrollIntoViewIfNeeded();
  await sprint.locator('[data-slot="copy-ask"]').evaluate((n) => { n.textContent = n.textContent.replace(/\/\S*\/solo/g, 'solo'); }); // the shots are published: no path of the machine that made them
  await both(page, 'phone-sprint-closed');
  assert.equal(await there(path.join(solo, 'shipped.txt')), false, 'nothing is saved before the yes');
  await yes.click();
  await until(() => there(path.join(solo, 'shipped.txt')), 'the saved file');
  await sprint.locator('[data-copy="applied"]').waitFor();

  // Folder sprints on the project's page: what was written, read again.
  await sprint.getByTitle("Back to the project's page").click();
  await slot('folder-sprint').click();
  await slot('folder-sprint-review').getByText('shipped.txt').first().waitFor();
  await fits('folder-sprint-review');
  await both(page, 'phone-folder-sprint');
  assert.deepEqual(errors, []);
});
});
