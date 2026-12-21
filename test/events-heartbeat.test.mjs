// The black box's heartbeat (apps/server/heartbeat.mjs): every 30 s one line per P9 process with its memory, CPU and the
// machine's free memory; a pressure line once when a limit is crossed; a running chat named by ids and its tool's kind,
// never the agent's words or a path.
import test from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { _electron } from '@playwright/test';
import { authenticated, closeApp, daemon, http, ledgerPath, root } from './helpers.mjs';
import { serviceSample, startHeartbeat } from '../apps/server/heartbeat.mjs';

const blackBox = (instance) => path.join(path.dirname(ledgerPath(instance)), 'p9-events.jsonl');
const read = async (file) => (await readFile(file, 'utf8').catch(() => '')).split('\n').filter(Boolean).map((line) => JSON.parse(line));
const until = async (check, ms = 15000) => { const end = Date.now() + ms; while (!(await check())) { if (Date.now() > end) return false; await new Promise((r) => setTimeout(r, 200)); } return true; };
const shown = async (file) => JSON.stringify((await read(file)).slice(-12)).slice(0, 2000);
const numbers = (event) => ['mem', 'cpu', 'freeMem'].every((key) => Number.isFinite(event[key]) && event[key] >= 0);

test('heartbeat: the daemon and the desktop each write a line every 30 s with memory, CPU and free memory', { timeout: 240000 }, async (t) => {
  const instance = await daemon(t), service = blackBox(instance);
  const dir = await mkdtemp(path.join(os.tmpdir(), 'p9-heartbeat-desktop-')), desktop = path.join(dir, 'p9-events.jsonl');
  const env = { ...process.env, P9_SAMPLE_DATA: '1' };
  delete env.ELECTRON_RUN_AS_NODE; delete env.P9_TEST_MAIN;
  const app = await _electron.launch({ args: [path.join(root, 'apps/desktop/start.cjs'), '--user-data-dir=' + dir], env, timeout: 15000 });
  t.after(async () => { await closeApp(app); await rm(dir, { recursive: true, force: true, maxRetries: 5 }).catch(() => {}); });
  await app.firstWindow({ timeout: 15000 });
  // The real interval: four beats in two minutes, so a timer that fires once, or stops, fails here.
  await new Promise((resolve) => setTimeout(resolve, 125000));
  const beats = (await read(service)).filter((event) => event.kind === 'heartbeat');
  const daemonBeats = beats.filter((event) => event.proc === 'daemon');
  assert.ok(daemonBeats.length >= 3 && daemonBeats.length <= 5, await shown(service));
  assert.ok(beats.every(numbers), await shown(service));
  const desktopBeats = (await read(desktop)).filter((event) => event.kind === 'heartbeat');
  const main = desktopBeats.filter((event) => event.proc === 'main');
  assert.ok(main.length >= 3 && main.length <= 5, await shown(desktop));
  assert.ok(desktopBeats.every(numbers) && desktopBeats.some((event) => event.proc === 'window'), await shown(desktop));
});

test('heartbeat: serviceSample reads a chat\'s scope memory and its CPU since the last beat; a missing scope says so', async (t) => {
  const slice = await mkdtemp(path.join(os.tmpdir(), 'p9-heartbeat-slice-'));
  t.after(() => rm(slice, { recursive: true, force: true }));
  const scope = path.join(slice, 'p9-chat-a.scope');
  await mkdir(scope);
  // 64 KiB of it is page cache the kernel drops first (inactive_file), so not counted.
  await writeFile(path.join(scope, 'memory.current'), '1114112\n');
  await writeFile(path.join(scope, 'memory.stat'), 'anon 1000000\nactive_file 4096\ninactive_file 65536\n');
  // 256 KiB of it is in swap, still the chat's memory: held at its MemoryHigh, the kernel swaps it out rather than free it.
  await writeFile(path.join(scope, 'memory.swap.current'), '262144\n');
  await writeFile(path.join(scope, 'memory.max'), '4194304\n');
  // A chat's MemoryHigh, below its MemoryMax, is its cap: the kernel slows it there, and with swap it never gets past.
  await writeFile(path.join(scope, 'memory.high'), '3145728\n');
  await writeFile(path.join(scope, 'cpu.stat'), 'usage_usec 1000\nuser_usec 800\n');
  const uncapped = path.join(slice, 'p9-chat-b.scope');
  await mkdir(uncapped);
  await writeFile(path.join(uncapped, 'memory.current'), '2048\n');
  await writeFile(path.join(uncapped, 'memory.max'), 'max\n');
  await writeFile(path.join(uncapped, 'memory.high'), 'max\n');
  await writeFile(path.join(uncapped, 'cpu.stat'), 'usage_usec 1\n');
  // A Windows job's status file (windows-host.ps1 WriteStatus): memory now and at its peak, cap, CPU in 100 ns units.
  // The heartbeat reports now: a peak from an earlier turn would read as pressure on every later one.
  const status = path.join(slice, 'p9-job-a.json');
  await writeFile(status, JSON.stringify({ mem: 2097152, peak: 3145728, limit: 4194304, hit: null, cpu100ns: 10000 }));
  const chats = [{ chat: 'c1', turn: 't1', tool: 'read', unit: 'p9-chat-a' }, { chat: 'c2', turn: 't2', tool: null, unit: 'p9-chat-gone' },
    { chat: 'c3', turn: 't3', tool: null, unit: 'p9-chat-b' }, { chat: 'c4', turn: 't4', tool: 'execute', unit: null, status },
    { chat: 'c5', turn: 't5', tool: null, unit: null, status: path.join(slice, 'p9-job-none.json') }];
  const sample = serviceSample({ running: () => chats, slice });
  const first = await sample();
  assert.equal(first.lines[0].proc, 'daemon');
  assert.ok(first.lines[0].mem > 0 && Number.isFinite(first.lines[0].cpu));
  assert.deepEqual(first.lines[1], { proc: 'agent', chat: 'c1', turn: 't1', tool: 'read', mem: 1310720, cap: 3145728, tree: 'p9-chat-a', cpu: null });
  assert.deepEqual(first.lines[2], { proc: 'agent', chat: 'c2', turn: 't2', tool: null, mem: null, cpu: null, reason: 'no-scope' });
  assert.deepEqual(first.lines[3], { proc: 'agent', chat: 'c3', turn: 't3', tool: null, mem: 2048, cap: null, tree: 'p9-chat-b', cpu: null });
  assert.deepEqual(first.lines[4], { proc: 'agent', chat: 'c4', turn: 't4', tool: 'execute', mem: 2097152, cap: 4194304, tree: status, cpu: null });
  assert.deepEqual(first.lines[5], { proc: 'agent', chat: 'c5', turn: 't5', tool: null, mem: null, cpu: null, reason: 'no-status' });
  assert.deepEqual(first.chats.slice(0, 2), [{ chat: 'c1', turn: 't1', tool: 'read' }, { chat: 'c2', turn: 't2', tool: null }], 'no unit in a pressure line');
  await new Promise((resolve) => setTimeout(resolve, 100));
  await writeFile(path.join(scope, 'cpu.stat'), 'usage_usec 51000\nuser_usec 800\n'); // 50 ms of CPU in about 100 ms
  await writeFile(status, JSON.stringify({ peak: 3145728, limit: 4194304, cpu100ns: 510000 })); // the same 50 ms
  const second = await sample();
  for (const cpu of [second.lines[1].cpu, second.lines[4].cpu]) assert.ok(cpu > 0 && cpu <= 60, String(cpu));
  assert.equal(second.lines[4].mem, 3145728, 'a status file with no memory now: its peak');
  const broken = await serviceSample({ running: () => { throw new Error('x'); }, slice })();
  assert.equal(broken.lines.length, 1, 'a running() that throws leaves the daemon line');
});

test('heartbeat: pressure fires once per crossing, clears under the limit, and carries each running chat', async () => {
  const lines = [], mems = [5, 5, 1, 5];
  let beat = 0;
  await new Promise((resolve) => {
    const stop = startHeartbeat({ everyMs: 20, heavy: 2, record: (event) => lines.push(event),
      sample: async () => {
        if (beat === mems.length) { stop(); resolve(); return { lines: [] }; }
        return { lines: [{ proc: 'daemon', mem: mems[beat++], cpu: 0 }], chats: [{ chat: 'c1', turn: 't1', tool: 'edit' }, { chat: 'c2', turn: 't2', tool: null }] };
      } });
  });
  const pressure = lines.filter((event) => event.kind === 'pressure' && event.reason === 'proc-mem');
  assert.deepEqual(pressure.map(({ chat, mem }) => [chat, mem]), [['c1', 5], ['c2', 5], ['c1', 5], ['c2', 5]]);
  assert.equal(lines.filter((event) => event.kind === 'heartbeat').length, 4);
});

test('heartbeat: an agent at 90% of its cap writes agent-mem pressure once, again only after it went under 80%', async () => {
  const lines = [], mems = [50, 91, 95, 85, 91, 79, 92];
  let beat = 0;
  await new Promise((resolve) => {
    const stop = startHeartbeat({ everyMs: 20, record: (event) => lines.push(event),
      sample: async () => {
        if (beat === mems.length) { stop(); resolve(); return { lines: [] }; }
        const mem = mems[beat++];
        return { lines: [{ proc: 'daemon', mem: 1, cpu: 0 }, { proc: 'agent', chat: 'c1', turn: 't1', tool: 'execute', mem, cpu: 0, cap: 100, tree: 'u1' },
          { proc: 'agent', chat: 'c2', turn: 't2', tool: null, mem: 99, cpu: 0, cap: null, tree: 'u2' }], chats: [] };
      } });
  });
  const pressure = lines.filter((event) => event.kind === 'pressure' && event.reason === 'agent-mem');
  assert.deepEqual(pressure.map(({ proc, chat, turn, tool, mem }) => [proc, chat, turn, tool, mem]), [['agent', 'c1', 't1', 'execute', 91], ['agent', 'c1', 't1', 'execute', 92]]);
});

test('heartbeat: a process over the limit writes one pressure line, not one per beat', { timeout: 60000 }, async (t) => {
  const instance = await daemon(t, undefined, false, async () => ({ env: { P9_HEARTBEAT_MS: '1000', P9_PRESSURE_PROC_BYTES: '1' } }));
  const file = blackBox(instance);
  assert.ok(await until(async () => (await read(file)).filter((event) => event.kind === 'heartbeat').length >= 4), await shown(file));
  const pressure = (await read(file)).filter((event) => event.kind === 'pressure' && event.reason === 'proc-mem');
  assert.equal(pressure.length, 1, await shown(file));
  assert.equal(pressure[0].proc, 'daemon');
  assert.ok(pressure[0].mem > 1 && Number.isFinite(pressure[0].freeMem), await shown(file));
});

test('heartbeat: a running chat is named by ids and its tool\'s kind; the prompt, the tool\'s input and paths never reach the file', { timeout: 60000 }, async (t) => {
  const fake = path.join(root, 'test/fake-acp-agent.mjs');
  const instance = await daemon(t, undefined, false, async () => ({ args: ['--acp-override', fake], env: { P9_HEARTBEAT_MS: '1000' } }));
  const file = blackBox(instance), marker = 'P9_PRIVACY_MARKER_' + randomBytes(6).toString('hex');
  const call = (route, method = 'GET', body) => http({ socketPath: instance.credentials.socketPath, route, method,
    headers: { ...authenticated(instance.credentials), ...(body === undefined ? {} : { 'content-type': 'application/json' }) }, body: body === undefined ? undefined : JSON.stringify(body) });
  const created = await call('/chat', 'POST', { provider: 'claude' });
  assert.equal(created.status, 201, created.text);
  const chat = JSON.parse(created.text).conversation;
  assert.equal((await call(`/chat/${chat}/prompt`, 'POST', { text: 'tool-echo ' + marker + ' ' + instance.directory }).then((r) => r.status)), 202);
  assert.ok(await until(async () => (await read(file)).some((event) => event.proc === 'agent' && event.chat === chat && event.tool === 'execute' && typeof event.turn === 'string'), 20000), await shown(file));
  const agent = (await read(file)).find((event) => event.proc === 'agent' && event.chat === chat);
  // Linux reads the chat's scope when there is a user manager; elsewhere the line says why it has no numbers.
  assert.ok(Number.isFinite(agent.mem) || ['no-scope', 'no-status'].includes(agent.reason), JSON.stringify(agent));
  const text = (await readFile(file, 'utf8')) + (await readFile(file + '.1', 'utf8').catch(() => ''));
  // Each path as written, with forward slashes, and as JSON escapes it (a Windows path's backslashes doubled).
  const paths = [instance.directory, os.homedir()].flatMap((p) => [p, p.replaceAll('\\', '/'), JSON.stringify(p).slice(1, -1)]);
  for (const secret of [marker, ...paths]) assert.ok(!text.includes(secret), 'leaked: ' + secret);
});

test('heartbeat: an older call still open is named after a newer one ends first', { timeout: 60000 }, async (t) => {
  const fake = path.join(root, 'test/fake-acp-agent.mjs');
  const instance = await daemon(t, undefined, false, async () => ({ args: ['--acp-override', fake], env: { P9_HEARTBEAT_MS: '1000' } }));
  const file = blackBox(instance);
  const call = (route, method = 'GET', body) => http({ socketPath: instance.credentials.socketPath, route, method,
    headers: { ...authenticated(instance.credentials), ...(body === undefined ? {} : { 'content-type': 'application/json' }) }, body: body === undefined ? undefined : JSON.stringify(body) });
  const created = await call('/chat', 'POST', { provider: 'claude' });
  assert.equal(created.status, 201, created.text);
  const chat = JSON.parse(created.text).conversation;
  assert.equal((await call(`/chat/${chat}/prompt`, 'POST', { text: 'tool-pair' }).then((r) => r.status)), 202);
  const beats = async () => (await read(file)).filter((event) => event.proc === 'agent' && event.chat === chat);
  // Three beats a second apart: the read ended at once, so the last ones come after it.
  assert.ok(await until(async () => (await beats()).length >= 3, 20000), await shown(file));
  assert.equal((await beats()).at(-1).tool, 'execute', await shown(file));
});
