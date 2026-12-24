// P9's memory limit against a real kernel: a real p9.slice, real chats' scopes and a machine that really runs short.
// It fills several GB, so it runs only in a container with a memory limit of its own (or on a CI runner), never on a
// machine someone uses. How: test/systemd/README.md.
//
// Each check prints P9_MEASURE lines: how long P9 took, and how long the daemon ever took to answer meanwhile.
import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, symlinkSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { authenticated, daemon, http, root } from '../helpers.mjs';
import { limitText, reloadUnits, setLimit, sliceFile, updateLimit, writeLimit } from '../../apps/server/memory-limit.mjs';
import { readMachine, readSlice, startMemoryGuard, writeReclaim } from '../../apps/server/memory-guard.mjs';
import { biggestCommand } from '../../apps/server/chat-command.mjs';
import { managerDir, SLICE } from '../../apps/server/process-tree.mjs';

const CGROUP = '/sys/fs/cgroup', MB = 2 ** 20, GB = 2 ** 30;
const contained = existsSync(path.join(CGROUP, 'memory.max')) && /^\d/.test(readFileSync(path.join(CGROUP, 'memory.max'), 'utf8'));
if (!(contained || process.env.GITHUB_ACTIONS) || spawnSync('systemctl', ['--user', 'show-environment'], { stdio: 'ignore' }).status !== 0) {
  console.error('memory-limit: needs a systemd user manager in a container with its own memory limit; nothing ran.');
  process.exit(2);
}
const slice = path.join(managerDir(), SLICE), file = sliceFile(os.homedir());
const bus = Object.fromEntries(['XDG_RUNTIME_DIR', 'DBUS_SESSION_BUS_ADDRESS'].filter((k) => process.env[k]).map((k) => [k, process.env[k]]));
const user = (...args) => execFileSync('systemctl', ['--user', ...args], { encoding: 'utf8' }).trim();
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (what, fn, ms = 20_000) => { for (const end = Date.now() + ms; Date.now() < end; await wait(50)) { const hit = await fn(); if (hit) return hit; } throw new Error('never: ' + what); };
const measure = (name, value) => console.log(`P9_MEASURE ${name}: ${value}`);
const cap = () => Number(readFileSync(path.join(slice, 'memory.max'), 'utf8'));
const { total, swapFree } = await readMachine();
// Whether programs here can be swapped: a container shows the machine's swap even when it may use none.
const swaps = swapFree > GB && !(contained && readFileSync(path.join(CGROUP, 'memory.swap.max'), 'utf8').trim() === '0');

// This machine's own figures, by the names the daemon's test hook reads.
const machine = mkdtempSync(path.join(os.tmpdir(), 'machine-'));
mkdirSync(path.join(machine, 'pressure'));
symlinkSync('/proc/meminfo', path.join(machine, 'meminfo'));
symlinkSync('/proc/pressure/memory', path.join(machine, 'pressure', 'memory'));
for (const name of ['memory.max', 'memory.current', 'memory.stat']) if (existsSync(path.join(CGROUP, name))) symlinkSync(path.join(CGROUP, name), path.join(machine, name));

// A scope that keeps the slice there between daemons, so its limit can be read.
before(async () => {
  await writeLimit(file, limitText(null)); await reloadUnits();
  spawn('systemd-run', ['--user', '--scope', '--quiet', '--slice=' + SLICE, '--unit=p9-proof-keep', '--', 'sleep', 'infinity'], { stdio: 'ignore' });
  await until('the slice', () => existsSync(path.join(slice, 'memory.max')));
});
after(() => { spawnSync('systemctl', ['--user', 'stop', 'p9-proof-keep.scope', 'p9-proof-other.scope']); });

// Another program on this machine, outside p9.slice, that takes bytes at once.
async function other(t, bytes) {
  const child = spawn('systemd-run', ['--user', '--scope', '--quiet', '--collect', '--slice=app.slice', '--unit=p9-proof-other', '--', process.execPath, '-e',
    `const held = []; for (let left = ${Math.round(bytes)}; left > 0; left -= ${64 * MB}) held.push(Buffer.alloc(${64 * MB}, 1)); console.log('full'); setInterval(() => held.length, 1000);`], { stdio: ['ignore', 'pipe', 'inherit'] });
  const stop = () => { spawnSync('systemctl', ['--user', 'stop', 'p9-proof-other.scope']); };
  t.after(stop);
  await new Promise((resolve, reject) => { child.stdout.once('data', resolve); child.once('exit', (code) => reject(new Error('the other program ended: ' + code))); });
  return { stop, child };
}

// A daemon in p9.slice as the service is, with the guard on, and a question to it every 50 ms.
async function start(t) {
  const instance = await daemon(t, undefined, false, async () => ({ args: ['--acp-override', path.join(root, 'test/fake-acp-agent.mjs')],
    env: { ...bus, INVOCATION_ID: 'proof', P9_TEST_SLICE: slice, P9_TEST_MACHINE: machine, P9_MEMORY_CHECK_MS: '15000' } }));
  execFileSync('busctl', ['--user', 'call', 'org.freedesktop.systemd1', '/org/freedesktop/systemd1', 'org.freedesktop.systemd1.Manager', 'StartTransientUnit',
    'ssa(sv)a(sa(sv))', `p9-proof-daemon-${instance.child.pid}.scope`, 'fail', '2', 'PIDs', 'au', '1', String(instance.child.pid), 'Slice', 's', SLICE, '0']);
  await until('the daemon in the slice', () => readFileSync(`/proc/${instance.child.pid}/cgroup`, 'utf8').includes(SLICE));
  const lines = [];
  instance.child.stderr.on('data', (chunk) => lines.push(...String(chunk).split('\n').filter((l) => l.includes('P9_MEMORY')).map((l) => { try { return JSON.parse(l); } catch { return {}; } })));
  t.after(() => { if (!t.passed) console.log('P9_MEMORY lines: ' + JSON.stringify(lines)); });
  const call = async (route, method = 'GET', body) => { const r = await http({ socketPath: instance.credentials.socketPath, route, method,
    headers: { ...authenticated(instance.credentials), ...(body && { 'content-type': 'application/json' }) }, body: body && JSON.stringify(body) }); return { status: r.status, body: r.text ? JSON.parse(r.text) : null }; };
  const seen = []; let cursor = 0, health = null, slowest = 0, on = true;
  (async () => { while (on) try { const { body } = await call(`/chat/events?after=${cursor}&wait=1000`); seen.push(...body.events); cursor = body.cursor; if (body.health) health = body.health; } catch { await wait(50); } })();
  (async () => { while (on) { const from = performance.now(); try { const r = await call('/memory'); if (r.status === 200) slowest = Math.max(slowest, performance.now() - from); } catch { slowest = Infinity; } await wait(50); } })();
  t.after(() => { on = false; });
  const said = (id, prefix, from = 0) => until(`${prefix} in ${id}`, () => seen.slice(from).find((e) => e.conversation === id && e.data?.sessionUpdate === 'agent_message_chunk' && e.data.content.text?.startsWith(prefix))?.data.content.text, 60_000);
  const ended = (id, from = 0) => until(`the turn's end in ${id}`, () => seen.slice(from).find((e) => e.conversation === id && e.type === 'turn-end'), 60_000);
  const chat = async () => { const r = await call('/chat', 'POST', { provider: 'claude' }); assert.equal(r.status, 201, JSON.stringify(r.body)); return r.body.conversation; };
  const prompt = async (id, text) => assert.equal((await call(`/chat/${id}/prompt`, 'POST', { text })).status, 202);
  const hold = async (bytes) => { const id = await chat(), from = seen.length; await prompt(id, 'mem-hold ' + Math.round(bytes)); await said(id, 'mem-held', from); await ended(id, from); return id; };
  const running = async () => (await call('/chat')).body.conversations.filter((c) => ['idle', 'running', 'turn'].includes(c.state)).map((c) => c.id);
  // P9 never stops a chat used in the last minutes, so a proof makes one look unused for that many hours.
  const db = new DatabaseSync(path.join(instance.directory, '.local', 'state', 'p9-foundation', 'p9.db'), { timeout: 5000 }); t.after(() => db.close());
  const age = (id, hours) => { for (const sql of ['UPDATE events SET at = at - ? WHERE conversation = ?', 'UPDATE conversations SET created = created - ? WHERE id = ?']) db.prepare(sql).run(hours * 3600_000, id); };
  return { instance, call, chat, prompt, said, ended, hold, running, age, lines, seen, health: () => health, slowest: () => slowest, fresh: () => { slowest = 0; } };
}
// P9's programs get no swap for one check.
function noSwap(t) {
  if (!swaps) return;
  user('set-property', '--runtime', SLICE, 'MemorySwapMax=0');
  t.after(() => { user('set-property', '--runtime', SLICE, 'MemorySwapMax=infinity'); });
}
const alive = (pid) => { try { return !/^State:\s+Z/m.test(readFileSync(`/proc/${pid}/status`, 'utf8')); } catch { return false; } };

test('an older P9\'s limit is brought up to date on the running slice, and nothing restarts', async () => {
  await writeLimit(file, '[Slice]\nMemoryHigh=25%\nMemoryMax=33%\n'); await reloadUnits();
  await until('the old limit', () => Math.abs(cap() / total - 0.33) < 0.01, 5000);
  assert.deepEqual(await updateLimit({ file, total }), { high: '25%', max: '33%' });
  await until('the new limit', () => Math.abs(cap() / total - 0.5) < 0.01, 5000);
  assert.equal(readFileSync(path.join(slice, 'memory.high'), 'utf8').trim(), 'max');
  assert.equal(user('is-active', 'p9-proof-keep.scope'), 'active');
});

test('a program outside P9 asks for memory: P9 stops its oldest idle chat and gives it back, and the newer ones stay', async (t) => {
  noSwap(t); // with swap the idle chats' memory goes there instead, and none has to stop
  assert.deepEqual(await setLimit(80, { file, total }), {});
  await until('the picked limit', () => Math.abs(cap() / total - 0.8) < 0.01, 5000);
  const p9 = await start(t);
  // Together over P9's normal share, each under the size at which a chat's own scope is held (3 GB on a big machine).
  const count = Math.ceil(0.58 * total / (2.7 * GB)), each = 0.58 * total / count, reserve = Math.max(0.15 * total, Math.min(2 * GB, 0.25 * total));
  const ids = []; for (let i = 0; i < count; i += 1) ids.push(await p9.hold(each));
  ids.forEach((id, i) => p9.age(id, count - i));
  await wait(65_000); // past the minute in which a chat's growth counts as the cause
  p9.fresh();
  const free = (await readMachine()).available;
  const from = performance.now();
  await other(t, free - 0.5 * reserve);
  const full = performance.now();
  await until('the reserve back', async () => (await readMachine()).available >= reserve, 30_000);
  measure('give-back', `${((performance.now() - full) / 1000).toFixed(1)} s after the other program had its memory (it took ${((full - from) / 1000).toFixed(1)} s to fill it)`);
  assert.deepEqual((await p9.running()).sort(), ids.slice(1).sort(), 'only the oldest idle chat stopped');
  measure('slowest answer while giving back', `${Math.round(p9.slowest())} ms`);
  assert.ok(p9.slowest() < 2000, 'the daemon answered throughout');
});

test('a runaway command is named and left alone: no idle chat stops, and the agent is told', async (t) => {
  assert.deepEqual(await setLimit(0, { file, total }), {});
  await until('the automatic limit', () => Math.abs(cap() / total - 0.5) < 0.01, 5000);
  const p9 = await start(t);
  const idle = [await p9.hold(0.03 * total), await p9.hold(0.03 * total)];
  for (const id of idle) p9.age(id, 1);
  const busy = await p9.chat(), reserve = Math.max(0.15 * total, Math.min(2 * GB, 0.25 * total));
  // Under the size at which the chat's own scope is held (3 GB on a big machine). With swap the two idle chats' memory goes
  // there first, so more has to be missing than they hold.
  const grow = Math.min(0.22 * total, 2.7 * GB);
  await other(t, (await readMachine()).available - grow - (swaps ? 0.2 : 0.6) * reserve);
  await wait(65_000); // past the minute in which what others took counts too
  p9.fresh();
  await p9.prompt(busy, `mem-command ${Math.round(grow)} ${300 * MB}`);
  const pid = Number((await p9.said(busy, 'mem-command:')).split(':')[1]);
  const from = performance.now();
  const notice = await until('the notice', () => Object.values(p9.health() ?? {}).find((n) => n.chat === busy && !n.back), 30_000);
  measure('named', `${((performance.now() - from) / 1000).toFixed(1)} s after the command started: ${notice.txt}`);
  assert.equal(notice.command?.pid, pid);
  await wait(10_000);
  assert.deepEqual((await p9.running()).sort(), [...idle, busy].sort(), 'no chat stopped');
  assert.ok(alive(pid), 'P9 does not stop the command');
  assert.ok(p9.slowest() < 2000, `the daemon answered throughout: ${p9.slowest()} ms`);
  measure('slowest answer beside the runaway', `${Math.round(p9.slowest())} ms`);
  const r = await p9.call(`/chat/${busy}/stop-command`, 'POST', { pid: notice.command.pid, start: notice.command.start });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  await until('the command gone', () => !alive(pid), 5000);
  assert.ok((await p9.running()).includes(busy), 'the chat stays');
});

test('at the hard cap the kernel ends a chat\'s command, never the daemon', async (t) => {
  // With swap the kernel moves memory there instead, so this check turns it off for P9's slice; the smaller limit keeps a
  // chat's own cap a share of it on a big machine too.
  if (swaps) {
    noSwap(t); t.after(() => setLimit(0, { file, total }));
    assert.deepEqual(await setLimit(25, { file, total }), {});
    await until('the smaller limit', () => Math.abs(cap() / total - 0.25) < 0.01, 5000);
  }
  const p9 = await start(t), chats = [await p9.chat(), await p9.chat()];
  // Each stays under its own cap; the two together pass P9's.
  for (const id of chats) await p9.prompt(id, `mem-command ${Math.round(0.55 * cap())} ${600 * MB}`);
  const pids = []; for (const id of chats) pids.push(Number((await p9.said(id, 'mem-command:')).split(':')[1]));
  await until('one command killed', () => pids.some((pid) => !alive(pid)), 60_000);
  await wait(3000);
  const events = readdirSync(slice).filter((n) => n.endsWith('.scope')).map((n) => `${n.slice(0, 16)} ${readFileSync(path.join(slice, n, 'memory.events'), 'utf8').replace(/\n/g, ' ')}`);
  assert.deepEqual((await p9.running()).sort(), [...chats].sort(), `both chats stay: ${events.join('; ')}; ${JSON.stringify(p9.seen.filter((e) => e.type !== 'update').slice(-6))}; ${JSON.stringify(p9.lines)}`);
  // The kernel may end both commands, not just one: it can pick the second while the first is still freeing its memory.
  for (const [i, id] of chats.entries()) if (!alive(pids[i])) assert.match(await p9.said(id, 'mem-ended:'), /SIGKILL/);
  measure('commands killed at the hard cap', pids.filter((pid) => !alive(pid)).length);
  assert.equal(p9.instance.child.exitCode, null); assert.equal(p9.instance.child.signalCode, null);
  assert.equal((await p9.call('/memory')).status, 200);
  measure('kernel kills in the slice', readFileSync(path.join(slice, 'memory.events'), 'utf8').match(/^oom_kill \d+/m)[0]);
  measure('slowest answer at the hard cap', `${Math.round(p9.slowest())} ms`);
});

test('ten working chats all keep working while the machine is short', async (t) => {
  const p9 = await start(t), chats = [];
  for (let i = 0; i < 10; i += 1) { const id = await p9.chat(); await p9.prompt(id, `mem-command ${Math.round(0.01 * total)} ${100 * MB}`); await p9.said(id, 'mem-command:'); chats.push(id); }
  const reserve = Math.max(0.15 * total, Math.min(2 * GB, 0.25 * total));
  await other(t, (await readMachine()).available - 0.5 * reserve);
  await wait(20_000);
  assert.deepEqual((await p9.running()).sort(), [...chats].sort());
  assert.equal(p9.seen.filter((e) => e.type === 'turn-end').length, 0, 'no turn ended');
  assert.ok(p9.slowest() < 2000, `the daemon answered throughout: ${p9.slowest()} ms`);

  // The check's own cost, with these ten chats' scopes read each time.
  const scopes = readdirSync(slice).filter((n) => /^p9-chat-.*\.scope$/.test(n)).map((n) => ({ id: n, title: n, unit: n.slice(0, -'.scope'.length) }));
  assert.equal(scopes.length, 10);
  const guard = startMemoryGuard({ dir: slice, everyMs: 0, log: () => {}, reclaim: async () => {}, push: async () => {}, act: () => ({}), machine: readMachine, scopes: () => scopes, command: async (dir) => biggestCommand(dir) });
  t.after(() => guard.close());
  const times = []; const used = process.cpuUsage();
  for (let i = 0; i < 100; i += 1) { const from = performance.now(); await guard.check(); times.push(performance.now() - from); }
  const cpu = process.cpuUsage(used); times.sort((a, b) => a - b);
  measure('one check with 10 chats', `${times[50].toFixed(1)} ms median, ${times[95].toFixed(1)} ms 95th, ${((cpu.user + cpu.system) / 1e5).toFixed(1)} ms of CPU each`);
});

test('an idle chat pushed to swap answers its next message', async (t) => {
  if (!swaps) return t.skip('no swap here');
  const p9 = await start(t), bytes = 1 * GB, id = await p9.hold(bytes);
  const scope = () => (existsSync(slice) ? execFileSync('ls', [slice], { encoding: 'utf8' }).split('\n').find((n) => /^p9-chat-.*\.scope$/.test(n)) : null);
  const answer = async () => { const from = p9.seen.length, at = performance.now(); await p9.prompt(id, 'plain words'); await p9.ended(id, from); return performance.now() - at; };
  const warm = await answer(), dir = path.join(slice, scope());
  for (let i = 0; i < 16 && (await readSlice(dir)).anon > 32 * MB; i += 1) await writeReclaim(dir, 128 * MB, true, 200).catch(() => {});
  const swapped = await readSlice(dir);
  if (swapped.swap < bytes / 2) return t.skip(`the kernel moved only ${Math.round(swapped.swap / MB)} MB to swap`);
  const cold = await answer();
  measure('answer from swap', `${Math.round(cold)} ms, ${Math.round(warm)} ms when in memory (${Math.round(swapped.swap / MB)} MB had been in swap)`);
  assert.ok(cold < 20_000);
});
