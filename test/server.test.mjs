import test from 'node:test';
import assert from 'node:assert/strict';
import { lstat, mkdtemp, readFile, rm, writeFile, mkdir, utimes } from 'node:fs/promises';
import { statSync } from 'node:fs';
import os from 'node:os';
import { execFileSync, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import path from 'node:path';
import net from 'node:net';
import { createServer as createHttpServer } from 'node:http';
import { daemonRequest } from '../scripts/teh.mjs';
import { createListener, timed, SLOW_MS } from '../apps/server/server.mjs';
import { agentDirs, planLimits } from '../apps/server/limits.mjs';
import { openLedger } from '../apps/server/ledger.mjs';
import * as ledgers from '../apps/server/ledger.mjs';
import { limitLine } from '../apps/web/src/helpers-later.mjs';
import { ROUTES } from '../packages/protocol/index.mjs';
import { daemon, http, authenticated, root } from './helpers.mjs';

function upgrade(target, headers, route = '/terminals') {
  return new Promise((resolve, reject) => {
    const socket = net.createConnection(target);
    socket.setTimeout(2000, () => socket.destroy(new Error('timeout')));
    socket.on('error', reject);
    socket.once('connect', () => socket.write(`GET ${route} HTTP/1.1\r\nHost: p9.local\r\nConnection: Upgrade\r\nUpgrade: websocket\r\n`
      + Object.entries(headers).map(([name, value]) => `${name}: ${value}\r\n`).join('') + '\r\n'));
    let output = '';
    socket.on('data', (chunk) => { output += chunk; });
    socket.on('end', () => resolve(Number(output.split(' ')[1])));
  });
}

test('real daemon: owner permissions, full-route login matrix, origin, CSRF and upgrades', async (t) => {
  const instance = await daemon(t);
  const socketPath = path.join(instance.state, 'daemon.sock');
  const headers = authenticated(instance.credentials);
  assert.equal((await lstat(instance.state)).mode & 0o777, 0o700);
  for (const name of ['desktop.json', 'daemon.sock']) assert.equal((await lstat(path.join(instance.state, name))).mode & 0o777, 0o600);
  for (const route of [...ROUTES, '/unknown', '/files?path=note.txt']) {
    for (const method of ['GET', 'HEAD', 'OPTIONS', 'POST', 'PUT', 'DELETE']) {
      assert.equal((await http({ socketPath, route, method })).status, 401, `${method} ${route}`);
      assert.equal((await http({ socketPath, route, method, headers: { ...headers, origin: 'https://hostile.invalid' } })).status, 403);
    }
    assert.equal(await upgrade(socketPath, {}, route), 401);
    assert.equal(await upgrade(socketPath, { cookie: headers.cookie, origin: 'https://hostile.invalid' }, route), 403);
  }
  assert.equal(await upgrade(socketPath, {}), 401);
  assert.equal(await upgrade(socketPath, { cookie: headers.cookie, origin: 'https://hostile.invalid' }), 403);
  assert.equal(await upgrade(socketPath, { cookie: headers.cookie, origin: headers.origin }), 403);
  assert.equal(await upgrade(socketPath, { cookie: headers.cookie, origin: headers.origin, 'x-p9-csrf': headers['x-p9-csrf'] }), 404); // Phase 10: only /terminals/:id/socket upgrades.
  const noOrigin = { ...headers };
  delete noOrigin.origin;
  assert.equal((await http({ socketPath, headers: noOrigin })).status, 403);
  const read = await http({ socketPath, headers, route: '/files?path=note.txt' });
  assert.equal(JSON.parse(read.text).content, 'original');
  assert.equal((await http({ socketPath, headers: { ...headers, 'x-p9-csrf': 'wrong' }, route: '/files', method: 'PUT' })).status, 403);
  assert.equal((await http({ socketPath, headers: { ...headers, host: 'hostile.invalid' } })).status, 403);
  assert.equal((await http({ socketPath, headers: { ...headers, cookie: 'p9=' + 'é'.repeat(64) } })).status, 401);
  assert.equal((await http({ socketPath, headers: { ...headers, cookie: headers.cookie + '; ' + headers.cookie } })).status, 401);
  assert.equal((await http({ socketPath, headers })).status, 200);

  const tcp = execFileSync('ss', ['-ltnpH'], { encoding: 'utf8' });
  // O316: the one TCP listener is the MCP one, on 127.0.0.1 (SECURITY.md, P9 MCP server).
  const mine = tcp.split('\n').filter((line) => line.includes(`pid=${instance.child.pid},`));
  assert.equal(mine.length, 1, 'production has one TCP listener, the MCP one: ' + mine.join(' | '));
  assert.match(mine[0], /\s127\.0\.0\.1:\d+\s/, 'and it is on 127.0.0.1 only: ' + mine[0]);
  const unix = execFileSync('ss', ['-lxnpH'], { encoding: 'utf8' });
  const owned = unix.split('\n').filter((line) => line.includes(`pid=${instance.child.pid},`));
  // The daemon's own socket and the macro preview's pv.sock (0600, in the state folder) the remote tunnel forwards; nothing else.
  const preview = path.join(instance.state, 'pv.sock');
  assert.deepEqual(owned.map((line) => line.includes(socketPath) ? 'daemon' : line.includes(preview) ? 'pv' : line).sort(), ['daemon', 'pv'], owned.join(' | '));
  assert.equal(statSync(preview).mode & 0o777, 0o600);
  const duplicate = spawnSync(process.execPath, ['--import', './test/home-fixture.mjs', 'apps/server/main.mjs', '--workspace', instance.workspace, '--state', instance.state, '--recovery', instance.recovery],
    { cwd: root, env: { PATH: process.env.PATH, P9_TEST_HOME: instance.directory, XDG_STATE_HOME: instance.directory } });
  assert.equal(duplicate.status, 1);
  assert.deepEqual(JSON.parse(await readFile(path.join(instance.state, 'desktop.json'), 'utf8')), instance.credentials);
  assert.equal((await http({ socketPath, headers })).status, 200);
  console.log('PASS listener sweep: ss TCP=1 (MCP) Unix=2 (daemon, pv.sock 0600); route/method 401, hostile origin 403, CSRF and WS, duplicate daemon safe');
});

test('O248: a connection over the daemon\'s cap of 32 is logged, not cut unseen', async (t) => {
  const instance = await daemon(t);
  const socketPath = path.join(instance.state, 'daemon.sock');
  let log = '';
  instance.child.stderr.on('data', (chunk) => { log += chunk; });
  const held = [];
  t.after(() => held.forEach((socket) => socket.destroy()));
  await Promise.all(Array.from({ length: 33 }, () => new Promise((resolve, reject) => {
    const socket = net.connect(socketPath, () => resolve());
    held.push(socket);
    socket.on('error', () => {}); // the one over the cap is cut: that is the point
    socket.once('error', reject);
  })));
  const line = () => log.split('\n').slice(0, -1).find((text) => text.includes('P9_CONNECTION_DROPPED'));
  while (!line()) await once(instance.child.stderr, 'data'); // a whole line: the chunk may end mid-line
  assert.deepEqual(JSON.parse(line()), { event: 'P9_CONNECTION_DROPPED', server: 'local', max: 32 });
});

// O248: daemonRequest against a stand-in daemon on a Unix socket. /hold answers only when released; /trickle sends its
// answer in pieces, 100 ms apart, for 1.2 s.
async function standIn(t) {
  const state = await mkdtemp(path.join(os.tmpdir(), 'p9-pool-')), socketPath = path.join(state, 'daemon.sock'), held = [];
  const server = createHttpServer((req, res) => {
    if (req.url === '/hold') return held.push(res);
    let n = 0;
    res.write('[0');
    const tick = setInterval(() => { if (++n < 12) return res.write(',0'); clearInterval(tick); res.end(']'); }, 100);
  });
  await new Promise((resolve) => server.listen(socketPath, resolve));
  await writeFile(path.join(state, 'desktop.json'), JSON.stringify({ socketPath, cookie: 'c', csrf: 'x' }));
  t.after(async () => { held.forEach((res) => res.end('{}')); server.closeAllConnections(); server.close(); await rm(state, { recursive: true, force: true }); });
  return { state, held };
}

test('O248: reads share at most 8 sockets, and a read waiting for one keeps its time limit', async (t) => {
  const { state, held } = await standIn(t);
  const slow = Array.from({ length: 8 }, () => daemonRequest(state, 'GET', '/hold', undefined, undefined, 4000));
  while (held.length < 8) await new Promise((resolve) => setTimeout(resolve, 20));
  const sent = Date.now();
  await assert.rejects(daemonRequest(state, 'GET', '/hold', undefined, undefined, 300), { message: 'timeout' });
  assert.ok(Date.now() - sent < 2000, 'the 9th read gave up at its own limit, not when a socket freed');
  assert.equal(held.length, 8, 'the 9th read never reached the daemon');
  held.forEach((res) => res.end('{}'));
  assert.deepEqual((await Promise.all(slow)).map((r) => r.status), Array(8).fill(200));
});

test('O248: a read whose answer keeps arriving is not cut at its time limit', async (t) => {
  const { state } = await standIn(t);
  const reply = await daemonRequest(state, 'GET', '/trickle', undefined, undefined, 400);
  assert.equal(reply.body.length, 12, '1.2 s of answer under a 400 ms limit: the limit counts time with no data');
});

// A restarted daemon refuses a large change sent with the old login: it answers 401 and closes while the body is still
// going out, so the client gets EPIPE and never sees the 401. This stand-in closes at once, which gives EPIPE every time.
test('O694: a change cut off by EPIPE goes again only when desktop.json holds a new login, and runs once', async (t) => {
  const state = await mkdtemp(path.join(os.tmpdir(), 'p9-epipe-')), socketPath = path.join(state, 'daemon.sock'), file = path.join(state, 'desktop.json');
  const ran = [];
  let refuse = false, refused = 0;
  const app = createHttpServer(async (req, res) => {
    let size = 0;
    for await (const chunk of req) size += chunk.length;
    if (req.method !== 'GET') ran.push({ size, login: req.headers.cookie, op: req.headers['x-p9-op'] });
    res.end('{}');
  });
  const server = net.createServer((socket) => {
    if (!refuse) return app.emit('connection', socket);
    refused++;
    socket.on('error', () => {});
    socket.write('HTTP/1.1 401 Unauthorized\r\ncontent-type: application/json\r\nconnection: close\r\ncontent-length: 2\r\n\r\n{}');
    socket.destroy();
    refuse = false;
  });
  await new Promise((resolve) => server.listen(socketPath, resolve));
  t.after(async () => { app.closeAllConnections(); server.close(); await rm(state, { recursive: true, force: true }); });
  const login = (cookie) => writeFile(file, JSON.stringify({ socketPath, cookie, csrf: 'x' }));
  const op = '11111111-2222-4333-8444-555555555555', change = () => daemonRequest(state, 'POST', '/change', 'a'.repeat(4e6), op);
  await login('old');
  await change(); // the old login is read and kept
  ran.length = 0;

  refuse = true;
  await assert.rejects(change(), { code: 'EPIPE' }, 'the same login in desktop.json: the cut is told, as before');
  assert.deepEqual([refused, ran.length], [1, 0], 'and the change is not sent again');

  await rm(file);
  refuse = true;
  await assert.rejects(change(), { code: 'EPIPE' }, 'no desktop.json: the cut is told, not the missing file');
  assert.deepEqual([refused, ran.length], [2, 0]);

  await login('new');
  refuse = true;
  assert.equal((await change()).status, 200, 'a new login: the change goes again with it');
  assert.equal(refused, 3);
  assert.deepEqual(ran, [{ size: 4e6 + 2, login: 'p9=new', op }], 'whole, once, under the same op id');
});

test('isolated dormant remote transport rejects cookie and forged proxy identity', async (t) => {
  const credentials = { cookie: 'fixture-cookie', csrf: 'fixture-csrf' };
  const server = createListener({ workspace: '.', credentials, transport: 'remote' });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise((resolve) => { server.closeAllConnections(); server.close(resolve); }));
  const port = server.address().port;
  for (const route of [...ROUTES, '/unknown']) {
    for (const method of ['GET', 'HEAD', 'OPTIONS', 'POST', 'PUT', 'DELETE']) {
      const result = await http({ port, route, method, headers: { ...authenticated(credentials),
        'tailscale-user-login': 'owner@example.invalid', 'tailscale-user-name': 'Owner', 'x-forwarded-for': '127.0.0.1' } });
      assert.equal(result.status, 401);
    }
    assert.equal(await upgrade({ port, host: '127.0.0.1' }, { cookie: 'p9=fixture-cookie' }, route), 401);
  }
  assert.equal(await upgrade({ port, host: '127.0.0.1' }, { cookie: 'p9=fixture-cookie' }), 401);
  console.log('PASS remote isolation: desktop cookie, forged Tailscale identity and upgrades all 401; fixture listener only');
});

test('plan limits: missing sources give null, the newer Claude source wins, nothing is estimated', async () => {
  const home = await mkdtemp(path.join(os.tmpdir(), 'p9-limits-'));
  assert.deepEqual(await planLimits({ home }), { claude: null, codex: null, agy: null });
  assert.deepEqual(limitLine('Codex', null), { name: 'Codex', text: 'no plan limits recorded yet', stale: true, spent: '' });
  const statusLine = path.join(home, 'status.json');
  // Reset times ahead of now: a reading whose window has already reset is not shown (the fixed times here expired 2026-10-18).
  const at = (hours) => Math.floor(Date.now() / 1000) + hours * 3600, fiveAt = at(3), weekAt = at(72);
  await writeFile(path.join(home, '.claude.json'), JSON.stringify({ cachedUsageUtilization: { fetchedAtMs: Date.now() - 7200000, utilization: { five_hour: { utilization: 80, resets_at: null } } } }));
  await writeFile(statusLine, JSON.stringify({ rate_limits: { five_hour: { used_percentage: 5, resets_at: at(2) } } }));
  let limits = await planLimits({ home, statusLine });
  assert.equal(limits.claude.fiveHour.usedPercent, 5, 'the status line written just now beats the 2 h old cache');
  assert.equal(limits.claude.sevenDay, null);
  await utimes(statusLine, new Date(Date.now() - 86400000), new Date(Date.now() - 86400000));
  limits = await planLimits({ home, statusLine });
  assert.equal(limits.claude.fiveHour.usedPercent, 80);
  assert.match(limitLine('Claude', limits.claude).text, /^5 h 80% · week n\/a · 2 h old$/);
  assert.equal(limitLine('Claude', limits.claude).stale, true);
  // A P9 Claude chat's reading a minute old beats the 2 h old cache; the ledger hands over the newest one it holds.
  const ledger = openLedger(path.join(home, 'ledger.db')), meta = (five, week) => ({ sessionUpdate: 'usage_update', used: 1, size: 10,
    _meta: { '_claude/rateLimit': { status: 'allowed', unifiedWindows: { five_hour: { utilization: five, resetsAt: fiveAt }, seven_day: { utilization: week, resetsAt: weekAt } } } } });
  ledger.append('c1', 'update', meta(0.3, 0.2)); ledger.append('c1', 'update', meta(0.36, 0.25));
  limits = await planLimits({ home, statusLine, live: { claude: ledger.usage().claudeLive } });
  assert.deepEqual([limits.claude.fiveHour, limits.claude.sevenDay.usedPercent], [{ usedPercent: 36, resetsAt: fiveAt * 1000, windowMins: 300 }, 25]);
  assert.match(limitLine('Claude', limits.claude).text, /^5 h 36% \(resets .+\) · week 25% \(resets .+\) · just now$/);
  assert.equal(limitLine('Claude', limits.claude).stale, false);
  await mkdir(path.join(home, '.codex', 'sessions', '2026', '10', '17'), { recursive: true });
  await writeFile(path.join(home, '.codex', 'sessions', '2026', '10', '17', 'rollout-a.jsonl'), '{"type":"session_meta"}\n');
  assert.equal((await planLimits({ home, statusLine })).codex, null, 'a session with no rate_limits event is not a figure');
});

// MR2: the Codex figure is the newest-modified rollout of the last 3 day folders, not the first of the newest-named folder.
test('plan limits: a newer rollout in an older-named day folder wins', async () => {
  const home = await mkdtemp(path.join(os.tmpdir(), 'p9-limits-'));
  const rollout = async (day, used, ageMs) => {
    const dir = path.join(home, '.codex', 'sessions', '2026', '10', day), file = path.join(dir, 'rollout-' + used + '.jsonl');
    await mkdir(dir, { recursive: true });
    await writeFile(file, JSON.stringify({ timestamp: new Date().toISOString(), payload: { rate_limits: { primary: { used_percent: used, window_minutes: 300, resets_at: Date.now() / 1000 + 3600 } } } }) + '\n');
    await utimes(file, new Date(Date.now() - ageMs), new Date(Date.now() - ageMs));
  };
  await rollout('18', 10, 3600000); // the newest-named folder, but its file was last written an hour ago
  await rollout('17', 61, 1000); // a session resumed just now: still in its first day's folder
  assert.equal((await planLimits({ home })).codex.fiveHour.usedPercent, 61);
  await rollout('16', 20, 7200000);
  await rollout('14', 99, 0); // a fourth folder back is not looked at
  assert.equal((await planLimits({ home })).codex.fiveHour.usedPercent, 61);
});

// BL10: CODEX_HOME and CLAUDE_CONFIG_DIR move where the agents' files are read.
test('plan limits and the welcome check read CODEX_HOME and CLAUDE_CONFIG_DIR when set', async (t) => {
  const dirs = {};
  const instance = await daemon(t, undefined, false, async ({ directory }) => {
    dirs.codex = path.join(directory, 'elsewhere', 'codex'); dirs.claude = path.join(directory, 'elsewhere', 'claude');
    await mkdir(path.join(dirs.codex, 'sessions', '2026', '10', '24'), { recursive: true });
    await mkdir(dirs.claude, { recursive: true });
    await writeFile(path.join(dirs.codex, 'auth.json'), '{}');
    await writeFile(path.join(dirs.claude, '.credentials.json'), '{}');
    await writeFile(path.join(dirs.codex, 'sessions', '2026', '10', '24', 'rollout-a.jsonl'), JSON.stringify({ timestamp: new Date().toISOString(), payload: { rate_limits: {
      primary: { used_percent: 44, window_minutes: 300, resets_at: Date.now() / 1000 + 3600 } } } }) + '\n');
    await writeFile(path.join(dirs.claude, '.claude.json'), JSON.stringify({ cachedUsageUtilization: { fetchedAtMs: Date.now(), utilization: { five_hour: { utilization: 55, resets_at: new Date(Date.now() + 3600000).toISOString() } } } }));
    return { env: { CODEX_HOME: dirs.codex, CLAUDE_CONFIG_DIR: dirs.claude } };
  });
  const get = async (route) => JSON.parse((await http({ socketPath: instance.credentials.socketPath, route, headers: authenticated(instance.credentials) })).text);
  const limits = (await get('/usage')).limits;
  assert.deepEqual([limits.codex.fiveHour.usedPercent, limits.claude.fiveHour.usedPercent], [44, 55]);
  const setup = await get('/setup');
  assert.deepEqual([setup.claude, setup.codex], [true, true], 'the credential files in the moved folders count');
  // P8: Codex signed out (no auth.json): its old sessions give no figure, and Usage says not logged in.
  await rm(path.join(dirs.codex, 'auth.json'));
  const out = (await get('/usage')).limits;
  assert.deepEqual([out.codex, out.signedOut, out.claude.fiveHour.usedPercent], [null, ['codex'], 55]);
  assert.deepEqual(limitLine('Codex', out.codex, undefined, out.signedOut.includes('codex')), { name: 'Codex', text: 'Codex not logged in', stale: true, spent: '' });
  // r3 4: agy is not installed on the test machine, so it has no usage row and is not named signed out.
  assert.deepEqual([limits.signedOut, 'agy' in limits], [[], false], 'an absent agy is left out, not named signed out');
  // CAT-1a: Claude's sign-in file missing proves nothing (the keychain), so Claude is never named signed out.
  await rm(path.join(dirs.claude, '.credentials.json'));
  const both = (await get('/usage')).limits;
  assert.deepEqual([both.codex, both.signedOut, both.claude.fiveHour.usedPercent], [null, ['codex'], 55]);
  // Unset (or empty), the defaults under home.
  assert.deepEqual(agentDirs('/h', {}), { claudeDir: '/h/.claude', claudeJson: '/h/.claude.json', codexHome: '/h/.codex', agyDir: '/h/.gemini/antigravity-cli' });
  assert.deepEqual(agentDirs('/h', { CLAUDE_CONFIG_DIR: '', CODEX_HOME: '' }), agentDirs('/h', {}));
});

// E5: /usage parsed every update and turn-end in the ledger on each call, image chunks included. It now reads only the
// rows since its last call, and skips agent chunks in SQL. JSON.parse is counted to prove which rows were read.
test('usage reads each usage row once and never parses agent chunks', (t) => {
  const ledger = openLedger(':memory:'), parse = JSON.parse;
  let parsed = 0;
  JSON.parse = (...args) => { parsed += 1; return parse(...args); };
  t.after(() => { JSON.parse = parse; });
  const used = (amount) => ({ sessionUpdate: 'usage_update', used: 1, size: 10, cost: { amount, currency: 'USD' } });
  const turn = { usage: { inputTokens: 10, outputTokens: 5, cachedReadTokens: 2 } };
  ledger.append('c1', 'update', used(0.5)); ledger.append('c1', 'turn-end', turn);
  ledger.append('c1', 'update', { sessionUpdate: 'agent_message_chunk', content: { type: 'image', data: 'A'.repeat(100_000) } });
  ledger.db.prepare("INSERT INTO events (conversation, type, data, at) VALUES ('c1', 'update', '{bad', ?)").run(Date.now());
  let usage = ledger.usage();
  assert.deepEqual([parsed, usage.samples, usage.discarded, usage.totals], [3, 1, 1, { inputTokens: 10, outputTokens: 5, cachedTokens: 2, costUsd: 0.5 }]);
  parsed = 0;
  ledger.append('c1', 'update', used(0.8)); ledger.append('c1', 'turn-end', turn);
  usage = ledger.usage();
  // The cost is the session's running total, so it is counted once (0.8), not added (1.3).
  assert.deepEqual([parsed, usage.samples, usage.discarded, usage.totals], [2, 2, 1, { inputTokens: 20, outputTokens: 10, cachedTokens: 4, costUsd: 0.8 }]);
  parsed = 0;
  assert.deepEqual(ledger.usage().totals, usage.totals);
  assert.equal(parsed, 0, 'a call with no new rows parses nothing');
});

// O190: a run with no prompt reports its cost through usage_update; its tokens count only when a 'usage' event carries them
// (chat.mjs stores one for a run Claude Code started itself). Here none does: the cost counts the run, the tokens do not.
// Token totals say what they count.
test('token totals name what they count; a run with no usage event counts in the cost only', () => {
  const ledger = openLedger(':memory:');
  const used = (n, amount, more) => ({ sessionUpdate: 'usage_update', used: n, size: 200000, cost: { amount, currency: 'USD' }, ...more });
  ledger.append('c', 'user', { text: 'go' }); ledger.append('c', 'update', used(1000, 0.5));
  ledger.append('c', 'turn-end', { usage: { inputTokens: 10, outputTokens: 5, cachedReadTokens: 900 } });
  // A wake with no prompt: no user event and no turn-end, only the run's usage_update with the session's new cost.
  ledger.append('c', 'update', used(1500, 0.9, { _meta: { '_claude/origin': { kind: 'task-notification' } } }));
  const spent = ledger.spent('c').usage, usage = ledger.usage();
  assert.deepEqual(spent, { inputTokens: 10, outputTokens: 5, cachedTokens: 900, costUsd: 0.9, turns: 1, tokens: "prompted turns and Claude Code's own runs" });
  assert.deepEqual([usage.tokens, usage.totals.cachedTokens, usage.totals.costUsd], ["prompted turns and Claude Code's own runs", 900, 0.9]);
  console.log('PASS O190: spent and /usage name what their tokens count; the run with no usage event is in the cost (0.9), not the tokens');
});

// O190 remainder: a compaction's tokens. claude-agent-acp 0.106.0 answers a /compact turn with usage all 0 and puts the
// compaction's spend in _meta.quota.model_usage (seen live, evidence o190). counted() takes the rows; the ledger counts it.
test('O190 compaction: a turn counts its model_usage (a /compact turn is not 0); a reply without it, or with a bad row, counts its usage', () => {
  assert.equal(typeof ledgers.counted, 'function', 'no counted: a /compact turn counts 0 tokens (the reply usage), its model_usage is dropped');
  const { counted } = ledgers;
  const zero = { inputTokens: 0, outputTokens: 0, cachedReadTokens: 0, cachedWriteTokens: 0, totalTokens: 0 };
  const row = (model, inputTokens, cachedInputTokens, cachedWriteTokens, outputTokens) => ({ model, token_count: { inputTokens, cachedInputTokens, cachedWriteTokens, outputTokens } });
  const reply = (usage, model_usage) => ({ stopReason: 'end_turn', usage, ...(model_usage && { _meta: { quota: { model_usage } } }) });
  // The live /compact reply: usage 0, one model row. Two models add up.
  assert.deepEqual(counted(reply(zero, [row('h', 2242, 33491, 81, 692)])), { inputTokens: 2242, outputTokens: 692, cachedReadTokens: 33491, cachedWriteTokens: 81 });
  assert.deepEqual(counted(reply(zero, [row('h', 2242, 33491, 81, 692), row('s', 8, 100, 0, 8)])), { inputTokens: 2250, outputTokens: 700, cachedReadTokens: 33591, cachedWriteTokens: 81 });
  // Never below the reply's own usage in a field (a resumed session's first reply seeds model_usage from usage).
  assert.deepEqual(counted(reply({ inputTokens: 9, outputTokens: 1, cachedReadTokens: 5000, cachedWriteTokens: 0 }, [row('h', 2, 400, 3, 7)])), { inputTokens: 9, outputTokens: 7, cachedReadTokens: 5000, cachedWriteTokens: 3 });
  // No reply usage at all: the rows alone. A missing counter is 0.
  assert.deepEqual(counted(reply(undefined, [{ model: 'h', token_count: { inputTokens: 4, outputTokens: 2 } }])), { inputTokens: 4, outputTokens: 2, cachedReadTokens: 0, cachedWriteTokens: 0 });
  // No model_usage (Codex, an older adapter, no _meta), an empty list, or any row not plain counts: null, the reply's usage counts.
  for (const bad of [undefined, [], [row('h', -1, 0, 0, 0)], [row('h', 1.5, 0, 0, 0)], [{ model: 'h' }], [row('h', '3', 0, 0, 0)], [null], 'rows'])
    assert.equal(counted(bad === undefined ? reply(zero) : { usage: zero, _meta: { quota: { model_usage: bad } } }), null, JSON.stringify(bad));
  assert.equal(counted({ stopReason: 'cancelled' }), null);
  // Each row safe, the sum not (FIX1): null, so a valid reply usage is not overridden by an unsafe total.
  const big = Number.MAX_SAFE_INTEGER;
  assert.equal(counted(reply(zero, [row('h', big, 0, 0, 0), row('s', big, 0, 0, 0)])), null, 'an unsafe sum counts the reply usage');
  assert.equal(counted(reply(zero, [row('h', 0, 0, 0, big), row('s', 0, 0, 0, 1)])), null, 'one past MAX_SAFE_INTEGER');
  assert.deepEqual(counted(reply(zero, [row('h', big - 1, 0, 0, 0), row('s', 1, 0, 0, 0)])).inputTokens, big, 'exactly MAX_SAFE_INTEGER is kept');
  // The ledger counts a turn-end's counted when it has one, its usage when not; a turn-end with neither counts nothing.
  const ledger = openLedger(':memory:');
  ledger.append('c', 'turn-end', { usage: zero, counted: counted(reply(zero, [row('h', 2242, 33491, 81, 692)])) });
  ledger.append('c', 'turn-end', { usage: { inputTokens: 10, outputTokens: 5, cachedReadTokens: 900 } });
  ledger.append('c', 'turn-end', { stopReason: 'cancelled' });
  // An unsafe sum: the turn falls back to its usage (3 in, 1 out), it is not lost.
  ledger.append('c', 'turn-end', { usage: { inputTokens: 3, outputTokens: 1, cachedReadTokens: 0 }, counted: counted(reply({ inputTokens: 3, outputTokens: 1, cachedReadTokens: 0, cachedWriteTokens: 0 }, [row('h', big, 0, 0, 0), row('s', big, 0, 0, 0)])) });
  const totals = ledger.usage().totals;
  assert.deepEqual([totals.inputTokens, totals.outputTokens, totals.cachedTokens, ledger.usage().samples], [2255, 698, 34391, 3]);
  console.log('PASS O190 compaction: a /compact reply with usage 0 counts its model_usage (' + JSON.stringify(totals) + '); a reply without model_usage or with a bad row counts its usage');
});

// O191: a chat on a provider profile is stored as provider claude, but spends neither the Claude plan nor the Claude
// bill. Its turns and the cost its adapter estimates go to the profile's own row, also once the chat is deleted.
test('a provider profile chat is not in the Claude totals; it is its own row', () => {
  const ledger = openLedger(':memory:'), db = ledger.db;
  db.exec('CREATE TABLE IF NOT EXISTS prefs (key TEXT PRIMARY KEY, value TEXT NOT NULL)');
  for (const id of ['c', 'g']) db.prepare("INSERT INTO conversations (id, provider, title, state, created) VALUES (?, 'claude', ?, 'stopped', 0)").run(id, id);
  db.prepare('INSERT INTO prefs (key, value) VALUES (?, ?)').run('profile:g', JSON.stringify({ id: 'p1', name: 'Far Cloud', model: 'glm-5.3' }));
  const used = (amount) => ({ sessionUpdate: 'usage_update', used: 1, size: 10, cost: { amount, currency: 'USD' } });
  ledger.append('c', 'turn-end', { usage: { inputTokens: 10, outputTokens: 5, cachedReadTokens: 2 } }); ledger.append('c', 'update', used(0.5));
  ledger.append('g', 'turn-end', { usage: { inputTokens: 1000, outputTokens: 500, cachedReadTokens: 200 } }); ledger.append('g', 'update', used(47.42));
  const claude = { inputTokens: 10, outputTokens: 5, cachedTokens: 2, costUsd: 0.5 };
  const far = [{ id: 'p1', name: 'Far Cloud', inputTokens: 1000, outputTokens: 500, cachedTokens: 200, costUsd: 47.42, turns: 1 }];
  let usage = ledger.usage();
  assert.deepEqual([usage.totals, usage.samples, usage.profiles], [claude, 1, far], 'the profile turn is outside the Claude total');
  // As chat.mjs deletes: the ledger first (its 'deleted' event carries the spend), then the chat's prefs.
  ledger.append('g', 'deleted', { usage: ledger.remove('g').usage });
  db.prepare('DELETE FROM prefs WHERE key = ?').run('profile:g');
  usage = ledger.usage();
  assert.deepEqual([usage.totals, usage.profiles], [claude, far], 'a deleted profile chat stays on its own row');
  console.log('PASS O191: a profile chat (1000 in, $47.42) stays out of the Claude totals (10 in, $0.50) and is its own row, before and after its delete');
});

// A request slower than SLOW_MS is logged with its listener, route (no query) and start; a fast one is not.
test('a slow request is logged with its route; a fast one is not', async (t) => {
  const lines = [];
  const held = (url) => url.startsWith('/abort') ? SLOW_MS + 600 : /^\/(slow|chat\/events|mcp)/.test(url) ? SLOW_MS + 100 : 0;
  const server = createHttpServer(timed((req, res) => setTimeout(() => res.end('ok'), held(req.url)), 'desktop', (line) => lines.push(JSON.parse(line))));
  server.listen(0, '127.0.0.1'); await once(server, 'listening'); t.after(() => server.close());
  const base = 'http://127.0.0.1:' + server.address().port;
  await (await fetch(base + '/fast')).text();
  // The live poll and an agent's tool call wait on purpose: no line. The same route without a wait is timed.
  await (await fetch(base + '/chat/events?after=1&wait=8000')).text();
  await (await fetch(base + '/mcp', { method: 'POST' })).text();
  await (await fetch(base + '/slow/route?token=secret')).text();
  assert.equal(lines.length, 1, 'only the slow request');
  const [line] = lines;
  assert.deepEqual([line.event, line.listen, line.method, line.route, line.status], ['P9_SLOW_REQUEST', 'desktop', 'GET', '/slow/route', 200]);
  assert.ok(line.ms > SLOW_MS && !JSON.stringify(line).includes('secret'), 'its time, and no query string');
  await (await fetch(base + '/chat/events?after=1')).text();
  assert.equal(lines.at(-1)?.route, '/chat/events', 'a poll without wait is timed');
  // A client that gives up after SLOW_MS, before the answer: still a line, marked aborted.
  await fetch(base + '/abort', { signal: AbortSignal.timeout(SLOW_MS + 200) }).catch(() => {});
  await new Promise((done) => setTimeout(done, 200));
  assert.deepEqual([lines.at(-1)?.route, lines.at(-1)?.aborted], ['/abort', true], 'a dropped slow request is logged');
  console.log('PASS slow-request: ' + JSON.stringify(line) + '; dropped: ' + JSON.stringify(lines.at(-1)));
});

// A delete takes the chat's own fold out of the running totals: it never folds the ledger again from the first event, and
// what it keeps is what a fresh fold (a restart) reads.
test('a chat delete subtracts its spend; usage is not read again from the first event', async (t) => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'p9-usage-delete-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'ledger.db'), ledger = openLedger(file), db = ledger.db;
  db.exec('CREATE TABLE IF NOT EXISTS prefs (key TEXT PRIMARY KEY, value TEXT NOT NULL)');
  for (const id of ['a', 'b', 'g']) db.prepare("INSERT INTO conversations (id, provider, title, state, created) VALUES (?, 'claude', ?, 'stopped', 0)").run(id, id);
  db.prepare('INSERT INTO prefs (key, value) VALUES (?, ?)').run('profile:g', JSON.stringify({ id: 'p1', name: 'Far Cloud' }));
  const used = (amount) => ({ sessionUpdate: 'usage_update', used: 1, size: 10, cost: { amount, currency: 'USD' } });
  const first = ledger.append('a', 'turn-end', { usage: { inputTokens: 10, outputTokens: 5, cachedReadTokens: 2 } });
  ledger.append('a', 'update', used(0.5));
  ledger.append('b', 'turn-end', { usage: { inputTokens: 7, outputTokens: 3, cachedReadTokens: 1 } }); ledger.append('b', 'update', used(0.25));
  ledger.append('b', 'turn-end', { usage: { inputTokens: -1 } }); // discarded, then subtracted with the chat
  ledger.append('g', 'turn-end', { usage: { inputTokens: 100, outputTokens: 50, cachedReadTokens: 20 } }); ledger.append('g', 'update', used(4));
  ledger.usage();
  // Rows after the last usage() read are still folded in before the chat goes.
  ledger.append('b', 'turn-end', { usage: { inputTokens: 1, outputTokens: 1, cachedReadTokens: 1 } });
  // An already-folded row changed under the fold: only a fold from the first event would see it.
  db.prepare('UPDATE events SET data = ? WHERE cursor = ?').run(JSON.stringify({ usage: { inputTokens: 999, outputTokens: 0, cachedReadTokens: 0 } }), first);
  for (const id of ['b', 'g']) { ledger.append(id, 'deleted', { usage: ledger.remove(id).usage }); db.prepare('DELETE FROM prefs WHERE key = ?').run('profile:' + id); }
  const kept = ledger.usage();
  assert.equal(kept.totals.inputTokens, 18, 'a 10 + b 7 + b 1: the changed row was not read again');
  assert.deepEqual(kept.contexts.map((c) => c.conversation), ['a'], 'a deleted chat\'s context meter goes');
  db.prepare('UPDATE events SET data = ? WHERE cursor = ?').run(JSON.stringify({ usage: { inputTokens: 10, outputTokens: 5, cachedReadTokens: 2 } }), first);
  const restart = openLedger(file).usage();
  assert.equal(kept.discarded, 1, 'b\'s discarded row is kept once');
  for (const key of ['totals', 'samples', 'discarded', 'contexts', 'profiles', 'updatedAt']) assert.deepEqual(kept[key], restart[key], key + ' matches a fresh fold');
  console.log('PASS usage-delete: two deletes kept ' + JSON.stringify(kept.totals) + ', the same as a fresh fold, without folding again');
});

// E2: the desktop replays only the chats that are not stopped at launch, and loads a stopped one's history on its own.
test('ledger.of reads only the chats asked for, up to until, and says how far it got', () => {
  const ledger = openLedger(':memory:');
  for (let i = 0; i < 6; i++) ledger.append(i % 2 ? 'b' : 'a', 'update', { i });
  const of = (...args) => { const r = ledger.of(...args); return [r.events.map((ev) => ev.data.i), r.cursor]; };
  assert.deepEqual(of(['a'], 0), [[0, 2, 4], 6], 'past the last match: the newest cursor');
  assert.deepEqual(of(['a', 'b'], 0, 6, 2), [[0, 1], 2], 'a full batch: the last row read');
  assert.deepEqual(of(['b'], 2, 4), [[3], 4], 'until is the end');
  assert.deepEqual(of([], 0), [[], 6]);
  assert.deepEqual(of(['a'], 9), [[], 9], 'never backwards');
});
