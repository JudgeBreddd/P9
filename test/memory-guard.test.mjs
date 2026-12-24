// P9 manages its own memory before its soft limit (apps/server/memory-guard.mjs). The unit tests read a fake slice
// folder; the daemon test points the guard at one with P9_TEST_SLICE and fills it past the first threshold.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { readSlice, startMemoryGuard, RING, MINUTE } from '../apps/server/memory-guard.mjs';
import { start, call, pause, events, rows } from './delegate-helpers.mjs';
import { reportFailure, failures, clearFailures } from '../apps/server/failures.mjs';
import { openLedger } from '../apps/server/ledger.mjs';
import { createChat } from '../apps/server/chat.mjs';
import { createLifecycle } from '../apps/server/lifecycle.mjs';
import { startMemory } from '../apps/server/memory.mjs';
import { startTelemetry } from '../apps/server/telemetry.mjs';

const GiB = 2 ** 30;
const slice = (t) => { const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'p9-slice-')); t.after(() => fs.rmSync(dir, { recursive: true, force: true })); return dir; };
// One reading's files: memory.high is the cap; anon and file are memory.stat's lines.
// inactive: memory.stat's inactive_file, all of file unless a test says less.
const fill = (dir, { anon, file = 0, inactive = file, swap = 0, high = String(4 * GiB), max = 'max', pressure = 12.5 }) => {
  [anon, file, inactive, swap] = [anon, file, inactive, swap].map(Math.round); // the kernel writes whole bytes
  const w = (name, text) => fs.writeFileSync(path.join(dir, name), text);
  w('memory.stat', `anon ${anon}\nfile ${file}\ninactive_file ${inactive}\n`);
  w('memory.current', String(anon + file + 4096));
  w('memory.high', high + '\n'); w('memory.max', max + '\n'); w('memory.swap.current', String(swap));
  w('memory.pressure', `some avg10=${pressure} avg60=1.00 avg300=0.50 total=1\nfull avg10=0.00 avg60=0.00 avg300=0.00 total=0\n`);
};

test('memory guard: the working set is anon against memory.high; the page cache and swap alone never act; no slice reads no memory', async (t) => {
  const dir = slice(t);
  fill(dir, { anon: 1 * GiB, swap: 2 * GiB, file: 3 * GiB });
  const r = await readSlice(dir);
  assert.deepEqual([r.working, r.swap, r.cap, r.file, r.pressure], [1 * GiB, 2 * GiB, 4 * GiB, 3 * GiB, 12.5]);
  assert.ok(r.current > 0.95 * r.cap, 'memory.current counts the cache');
  // memory.current is past the cap but the working set is not: nothing stops, nothing is said.
  let acted = 0; const lines = [];
  const guard = startMemoryGuard({ dir, everyMs: 0, act: () => { acted += 1; return {}; }, log: (l) => lines.push(l) });
  await guard.check();
  assert.deepEqual([acted, guard.state(), lines.length], [0, null, 0]);
  // memory.high above memory.max: the lower is the cap, so the guard acts before the kernel's kill.
  fill(dir, { anon: 1 * GiB, high: String(5 * GiB), max: String(4 * GiB) });
  assert.equal((await readSlice(dir)).cap, 4 * GiB);
  // memory.high 'max': memory.max is the cap; both 'max': no cap, never acts.
  fill(dir, { anon: 3.5 * GiB, high: 'max' });
  await guard.check();
  assert.equal(acted, 0, 'no cap acted');
  // held: tmpfs and the kernel's own memory cannot be dropped, the page cache and what the kernel can free of its own can.
  fs.writeFileSync(path.join(dir, 'memory.stat'), `anon ${GiB}\nfile ${3 * GiB}\nshmem ${2 * GiB}\nslab_reclaimable ${GiB / 4}\n`);
  fs.writeFileSync(path.join(dir, 'memory.current'), String(4.5 * GiB));
  assert.equal((await readSlice(dir)).held, 3.25 * GiB);
  // No slice folder, or one without memory.stat: nothing at all.
  assert.equal(await readSlice(path.join(dir, 'none')), null);
  const none = startMemoryGuard({ dir: undefined, act: () => { throw new Error('acted'); } });
  await none.check();
  assert.deepEqual([none.state(), none.history()], [null, []]);
  none.close();
});

test('memory guard: past 80% it acts and says so with the pressure, what ran and the loop delay; at 95% it says it slows; the history is one reading a minute, at most a day', async (t) => {
  const dir = slice(t);
  let clock = 1_000_000; const lines = [];
  const guard = startMemoryGuard({ dir, everyMs: 0, now: () => clock, log: (l) => lines.push(l),
    act: () => ({ stopped: [{ id: 'a', title: 'Old chat' }], live: [{ id: 'a', state: 'idle' }, { id: 'b', state: 'running' }] }) });
  fill(dir, { anon: 3.3 * GiB });
  await guard.check();
  assert.equal(guard.state().level, 'warn');
  assert.match(guard.state().txt, /near its memory limit: it uses 3\.3 GB of its 4\.0 GB memory cap\. It stopped an idle chat to free memory \(Old chat\); a message resumes it\./);
  assert.deepEqual([lines.length, lines[0].event, lines[0].level, lines[0].pressure, lines[0].stopped, lines[0].live.length], [1, 'P9_MEMORY', 'near', 12.5, ['a'], 2]);
  assert.ok('loopDelayMs' in lines[0], 'the log has the loop delay');
  fill(dir, { anon: 3.9 * GiB });
  clock += 1000; await guard.check();
  assert.deepEqual([guard.state().level, guard.state().kind], ['bad', 'memory']);
  assert.match(guard.state().txt, /at its memory limit and slows down/);
  // Back under 80%: the notice clears and the level change is logged.
  fill(dir, { anon: 1 * GiB });
  clock += 1000; await guard.check();
  assert.deepEqual([guard.state(), lines.at(-1).level], [null, 'fine']);
  // The history: three checks inside one minute are one reading; a check a minute later adds one; never more than RING.
  assert.equal(guard.history().length, 1);
  for (let i = 0; i < RING + 5; i += 1) { clock += MINUTE; await guard.check(); }
  const history = guard.history();
  assert.equal(history.length, RING);
  assert.ok(history.every((h, i) => !i || h.at - history[i - 1].at === MINUTE), 'one a minute');
  assert.deepEqual(Object.keys(history[0]).filter((k) => ['working', 'anon', 'swap', 'pressure', 'loopDelayMs', 'cap'].includes(k)).sort(), ['anon', 'cap', 'loopDelayMs', 'pressure', 'swap', 'working']);
});

test('memory guard: health says once when the total memory reaches the cap, when P9 runs slow two checks in a row, and once when each is back; never on every reading', async (t) => {
  const dir = slice(t);
  let clock = 1_000_000, lag = 0;
  const guard = startMemoryGuard({ dir, everyMs: 0, now: () => clock, log: () => {}, lag: () => lag, act: () => ({}) });
  const tick = async () => { clock += 15_000; await guard.check(); return guard.health(); };
  fill(dir, { anon: 1 * GiB });
  assert.equal(await tick(), null, 'all fine: nothing');
  // The total at the cap with 3 GB of cache, the working set fine: said once, the same notice on the next readings.
  fill(dir, { anon: 1 * GiB, file: 3 * GiB });
  const total = (await tick()).total;
  assert.deepEqual([total.kind, total.level], ['memory', 'warn']);
  assert.match(total.txt, /^P9's total memory is at its limit: 4\.0 GB of 4\.0 GB, 3\.0 GB of it file cache the system can free\. .*restart P9 \(Settings > Maintenance > Restart daemon\)\.$/);
  assert.deepEqual((await tick()).total, total, 'the same notice: a screen says it once');
  assert.equal(guard.state(), null, 'the working set notice and the stop rule are untouched');
  // Between 80% and 95% it is still the same episode; under 80% it is back, once.
  fill(dir, { anon: 1 * GiB, file: 2.4 * GiB });
  assert.deepEqual((await tick()).total, total);
  fill(dir, { anon: 1 * GiB, file: 1 * GiB });
  const back = (await tick()).total;
  assert.deepEqual([back.level, back.txt], ['ok', "P9's total memory is back under its limit: 2.0 GB of 4.0 GB."]);
  assert.deepEqual((await tick()).total, back);
  // The working set near the cap already says it: a total reaching the cap then is not said, nor its return; once the
  // working set is back and the total still at the cap, the total is said.
  fill(dir, { anon: 3.4 * GiB, file: 0.6 * GiB });
  let h = await tick();
  assert.deepEqual([h.working.level, h.total], ['warn', undefined]);
  assert.equal(h.working, guard.state());
  fill(dir, { anon: 1 * GiB, file: 3 * GiB });
  h = await tick();
  assert.deepEqual([h.working.level, h.total.level], ['ok', 'warn']);
  assert.match(h.working.txt, /^P9's memory in use is back under its limit: 1\.0 GB of 4\.0 GB\.$/);
  fill(dir, { anon: 1 * GiB });
  await tick();
  // The event loop: one slow check (a long task) says nothing; two in a row do, once; two quick in a row are back.
  lag = 5200; h = await tick();
  assert.equal(h.loop, undefined, 'one slow check alone');
  const slow = (await tick()).loop;
  assert.deepEqual([slow.kind, slow.level], ['P9', 'warn']);
  assert.match(slow.txt, /^P9 is answering slowly: it fell up to 5\.2 s behind\. .*restart P9 \(Settings > Maintenance > Restart daemon\)\.$/);
  lag = 4000; assert.deepEqual((await tick()).loop, slow, 'still slow: the same notice');
  lag = 20; assert.deepEqual((await tick()).loop, slow, 'one quick check alone');
  lag = 5000; await tick(); lag = 20; await tick();
  const quick = (await tick()).loop;
  assert.deepEqual([quick.level, quick.txt], ['ok', 'P9 is answering at normal speed again.']);
  // Slow again: a new notice (a new at), said again.
  lag = 1000; await tick();
  assert.ok((await tick()).loop.at > quick.at);
  guard.close();
});

test('memory guard: past 85% of the cap it asks the kernel to drop file cache down to 70% before the throttle, never program memory; logged as reclaimed; a total still at the cap is said once', async (t) => {
  const dir = slice(t), asks = [];
  let clock = 1_000_000, drop = (bytes) => fill(dir, { anon: 1 * GiB, file: 2.6 * GiB - bytes }), refuse = null;
  const lines = [], guard = startMemoryGuard({ dir, everyMs: 0, now: () => clock, log: (l) => lines.push(l), lag: () => 0, act: () => ({}),
    reclaim: async (bytes, keyed) => { asks.push([bytes, keyed]); if (refuse) throw Object.assign(new Error('refused'), { code: refuse.shift() }); drop(bytes); } });
  const tick = async () => { clock += 15_000; await guard.check(); return guard.health(); };
  // Under 85%: nothing asked.
  fill(dir, { anon: 1 * GiB, file: 2.3 * GiB });
  await tick();
  assert.deepEqual(asks, []);
  // 3.6 GB of 4 GB (90%): asks for the overshoot down to 70% (2.8 GB), file cache only; the cache drops, nothing is said.
  fill(dir, { anon: 1 * GiB, file: 2.6 * GiB });
  const before = (await readSlice(dir)).current, want = before - Math.round(0.7 * 4 * GiB);
  assert.equal(await tick(), null, 'reclaimed in time: no notice');
  assert.deepEqual(asks, [[want, true]]);
  const line = lines.at(-1);
  assert.deepEqual([line.event, line.level, line.reclaimed, line.reclaimAsked, line.anon], ['P9_MEMORY', 'fine', want, want, 1 * GiB], JSON.stringify(line));
  assert.ok(line.current < 0.71 * 4 * GiB, 'the log has the total after the reclaim');
  // Program memory alone past 85% asks nothing: only the cache is ever asked for.
  asks.length = 0; fill(dir, { anon: 3.5 * GiB, file: 0 });
  await tick();
  assert.deepEqual(asks, []);
  // Program memory at 75% with 0.5 GB of cache, 0.1 GB of it inactive (the rest hot, or tmpfs): only the inactive part.
  drop = () => {}; fill(dir, { anon: 3 * GiB, file: 0.5 * GiB, inactive: 0.1 * GiB });
  await tick();
  assert.deepEqual(asks, [[Math.round(0.1 * GiB), true]]);
  asks.length = 0;
  // The cache could not be dropped (the kernel's EAGAIN: less than asked): a total still at the cap is said once.
  drop = () => {}; refuse = ['EAGAIN', 'EAGAIN', 'EAGAIN'];
  fill(dir, { anon: 1 * GiB, file: 3 * GiB });
  const total = (await tick()).total;
  assert.deepEqual([total.level, asks.length], ['warn', 1]);
  assert.deepEqual((await tick()).total, total, 'the same notice: said once');
  assert.ok(lines.at(-1).reclaimAsked > 0 && !('reclaimError' in lines.at(-1)), 'EAGAIN keeps it on');
  // A kernel without swappiness= (EINVAL): the bare amount, no more than the inactive cache; a refusal turns it off, logged once.
  asks.length = 0; refuse = ['EINVAL', 'EACCES'];
  await tick();
  assert.deepEqual(asks.map(([, keyed]) => keyed), [true, false]);
  assert.ok(asks[1][0] <= 3 * GiB);
  assert.deepEqual([lines.at(-1).reclaimKeyed, lines.at(-1).reclaimError], [false, 'EACCES']);
  const logged = lines.length; await tick(); await tick();
  assert.deepEqual([asks.length, lines.filter((l, i) => i >= logged && 'reclaimError' in l).length], [2, 0], 'off after a refusal');
  guard.close();
});

test('memory guard: memory.reclaim is written write-only to the slice, file cache only; no memory.reclaim (an old kernel) is quiet', async (t) => {
  const dir = slice(t), lines = [];
  fill(dir, { anon: 1 * GiB, file: 3 * GiB });
  const quiet = startMemoryGuard({ dir, everyMs: 0, log: (l) => lines.push(l), lag: () => 0, act: () => ({}) });
  await quiet.check(); await quiet.check();
  assert.ok(!lines.some((l) => 'reclaimed' in l || 'reclaimError' in l), JSON.stringify(lines));
  assert.ok(!fs.existsSync(path.join(dir, 'memory.reclaim')), 'never made');
  // The kernel's file is write-only to its owner: the guard opens it write-only and writes "<bytes> swappiness=0".
  fs.writeFileSync(path.join(dir, 'memory.reclaim'), ''); fs.chmodSync(path.join(dir, 'memory.reclaim'), 0o200);
  const guard = startMemoryGuard({ dir, everyMs: 0, log: (l) => lines.push(l), lag: () => 0, act: () => ({}) });
  await guard.check();
  fs.chmodSync(path.join(dir, 'memory.reclaim'), 0o600);
  const before = (await readSlice(dir)).current;
  assert.equal(fs.readFileSync(path.join(dir, 'memory.reclaim'), 'utf8'), `${before - Math.round(0.7 * 4 * GiB)} swappiness=0`);
  quiet.close(); guard.close();
});

test('memory guard: with no slice (Windows, macOS, Linux without the service) a slow P9 is still said once, and memory is not; P9\'s own failures ride in health', async (t) => {
  t.after(clearFailures);
  let clock = 1_000_000, lag = 5200;
  const lines = [], guard = startMemoryGuard({ dir: undefined, everyMs: 0, now: () => clock, log: (l) => lines.push(l), lag: () => lag, act: () => { throw new Error('acted'); } });
  const tick = async () => { clock += 15_000; await guard.check(); return guard.health(); };
  assert.equal((await tick())?.loop, undefined, 'one slow check alone');
  const slow = (await tick()).loop;
  assert.deepEqual([slow.kind, slow.level], ['P9', 'warn']);
  assert.match(slow.txt, /^P9 is answering slowly: it fell up to 5\.2 s behind\./);
  assert.deepEqual((await tick()).loop, slow, 'the same notice: a screen says it once');
  lag = 20; await tick();
  const h = await tick();
  assert.deepEqual([h.loop.level, h.working, h.total, guard.state(), guard.history()], ['ok', undefined, undefined, null, []]);
  // No P9_MEMORY line without a slice: one P9_SLOW line when it went slow and one when it was back, for the service log.
  assert.deepEqual(lines, [{ event: 'P9_SLOW', back: false, loopDelayMs: 5200 }, { event: 'P9_SLOW', back: true, loopDelayMs: 20 }]);
  // A failure reported twice is one notice, its first words and time kept.
  reportFailure('test-failure', 'first', 'warn');
  const first = guard.health()['test-failure'];
  reportFailure('test-failure', 'second');
  assert.deepEqual([first.kind, first.level, first.txt], ['P9', 'warn', 'first']);
  assert.deepEqual(guard.health()['test-failure'], first);
  guard.close();
});

// The failures the daemon only logged (failures.mjs), reported where they happen; the guard's health() above carries them.
test('P9\'s own failures are notices said once: a chat event not saved (every write failing is one notice), the memory and the telemetry worker gone', async (t) => {
  t.after(clearFailures);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'p9-failures-'));
  const ledger = openLedger(path.join(dir, 'ledger.db'));
  const chat = createChat({ ledger, workspace: dir, adapterOverride: path.join(import.meta.dirname, 'fake-acp-agent.mjs'),
    instance: 'failures-' + process.pid, lifecycle: createLifecycle() });
  t.after(() => chat.shutdown());
  const id = '00000000-0000-4000-8000-000000000001';
  ledger.db.prepare("INSERT INTO conversations (id, provider, title, state, created) VALUES (?, 'claude', 'A', 'idle', ?)").run(id, Date.now());
  assert.equal(failures().ledger, undefined, 'nothing failed yet');
  // Every write to the ledger fails from here on.
  ledger.db.exec("CREATE TRIGGER no_room BEFORE INSERT ON events BEGIN SELECT RAISE(FAIL, 'database or disk is full'); END");
  chat.unpin(id, 'card-1');
  const said = failures().ledger;
  assert.deepEqual([said?.kind, said?.level, said?.restart], ['P9', 'bad', true], JSON.stringify(failures()));
  assert.equal(said.txt, 'P9 could not save part of a chat (database or disk is full), so chat history may have gaps. Check the disk has free space, then restart P9 (Settings > Maintenance > Restart daemon).');
  chat.unpin(id, 'card-2'); chat.unpin(id, 'card-3');
  assert.deepEqual(failures().ledger, said, 'the same notice: one, not one per failed write');
  // A worker that cannot run (here its start data cannot be sent to it) takes the same path as one that died.
  const memory = startMemory({ ledgerFile: path.join(dir, 'ledger.db'), file: path.join(dir, 'memory.db'), workspace: () => {} });
  t.after(() => memory.close());
  assert.match(failures()['memory-worker']?.txt ?? '', /^P9's chat memory stopped recording \(.+\): new turns are not remembered until P9 restarts\. Restart P9 \(Settings > Maintenance > Restart daemon\)\.$/);
  assert.equal(failures()['memory-worker'].level, 'warn');
  const telemetry = startTelemetry({ ledgerFile: path.join(dir, 'ledger.db'), file: path.join(dir, 'telemetry.db'), cgroup: { self: () => {} }, sampleMs: 0 });
  t.after(() => telemetry.close());
  t.after(() => fs.rmSync(dir, { recursive: true, force: true })); // last: after hooks run in the order they were added
  assert.match(failures()['telemetry-worker']?.txt ?? '', /^P9's usage watcher stopped \(.+\): Usage does not count new turns until P9 restarts\. Restart P9 \(Settings > Maintenance > Restart daemon\)\.$/);
});

test('memory guard: a daemon past 80% of its slice stops the least recently used idle chat first, logs it, says it on the chat feed and keeps answering', { timeout: 120000 }, async (t) => {
  const dir = slice(t);
  fill(dir, { anon: 0.5 * GiB, file: 3.8 * GiB }); // a big page cache: memory.current is near the cap, the working set is not
  const instance = await start(t, { P9_TEST_SLICE: dir, P9_MEMORY_CHECK_MS: '200' });
  let log = ''; instance.child.stderr.on('data', (chunk) => { log += chunk; });
  const memoryLines = () => log.split('\n').filter((l) => l.includes('"P9_MEMORY"')).map((l) => JSON.parse(l.slice(l.indexOf('{'))));
  const db = new DatabaseSync(path.join(instance.directory, '.local', 'state', 'p9-foundation', 'p9.db'), { timeout: 5000 }); t.after(() => db.close());
  const make = async () => (await call(instance, '/chat', 'POST', { provider: 'claude' })).body.conversation;
  const has = async (id, type) => (await events(instance, id)).some((e) => e.type === type);
  const said = async (id, text) => { await call(instance, `/chat/${id}/prompt`, 'POST', { text }); for (let i = 0; i < 300 && !(await has(id, 'turn-end')); i += 1) await pause(100); assert.ok(await has(id, 'turn-end'), `${text}: no turn-end`); };
  const age = (id, hours) => { db.prepare('UPDATE events SET at = at - ? WHERE conversation = ?').run(hours * 3600_000, id); db.prepare('UPDATE conversations SET created = created - ? WHERE id = ?').run(hours * 3600_000, id); };
  const state = async (id) => { const s = (await rows(instance)).find((c) => c.id === id).state; return ['idle', 'running', 'turn'].includes(s) ? 'live' : s; };

  const older = await make(), newer = await make(), fresh = await make();
  for (const id of [older, newer, fresh]) await said(id, 'hello');
  age(older, 2); age(newer, 1);
  // The page cache alone: a second of checks stops nothing and says nothing.
  await pause(1000);
  assert.deepEqual([await state(older), await state(newer), await state(fresh)], ['live', 'live', 'live'], 'the page cache stopped a chat');
  assert.equal((await call(instance, '/chat/events?after=0&wait=0')).body.memory, undefined);
  assert.equal(memoryLines().length, 0, 'logged while fine');

  // The working set past 80% of memory.high: the least recently used chat stops first.
  fill(dir, { anon: 3.4 * GiB, file: 0.2 * GiB });
  for (let i = 0; i < 100 && !memoryLines().some((l) => l.stopped.length); i += 1) await pause(100);
  const first = memoryLines().find((l) => l.stopped.length);
  assert.ok(first, 'no P9_MEMORY line with a stop' + log.slice(-2000));
  assert.deepEqual([first.level, first.stopped, first.pressure], ['near', [older], 12.5], JSON.stringify(first));
  assert.ok(first.live.some((c) => c.id === older) && typeof first.loopDelayMs === 'number', JSON.stringify(first));
  for (let i = 0; i < 50 && (await state(older)) !== 'stopped'; i += 1) await pause(100);
  assert.equal(await state(older), 'stopped');
  // Its stopped event says P9 stopped it for memory, so a screen names that chat in a notice.
  assert.equal((await events(instance, older)).findLast((e) => e.type === 'stopped')?.data.by, 'memory');

  // Every screen's feed carries the notice; the daemon answers meanwhile.
  const feed = await call(instance, '/chat/events?after=0&wait=0&shots=1');
  assert.equal(feed.status, 200);
  assert.equal(feed.body.memory?.level, 'warn', JSON.stringify(feed.body.memory));
  assert.match(feed.body.memory.txt, /near its memory limit: it uses 3\.4 GB of its 4\.0 GB memory cap\. It stopped an idle chat/);
  // /next reads it from health, with every other reading that went wrong, by name.
  assert.deepEqual(feed.body.health?.working, feed.body.memory, JSON.stringify(feed.body.health));
  // The live feed names this daemon's start, as /health does, so a screen sees a restart; it is not shutting down.
  const health = await call(instance, '/health');
  assert.equal(health.status, 200);
  assert.deepEqual([feed.body.boot, feed.body.closing], [health.body.boot.started, undefined]);
  const memory = (await call(instance, '/memory')).body;
  assert.equal(memory.state.level, 'warn');
  assert.ok(memory.history.length >= 1 && memory.history.every((h) => 'working' in h && 'pressure' in h && 'loopDelayMs' in h), JSON.stringify(memory.history));

  // Still near: the next quiet chat stops on a later check, but one used minutes ago never does, and the notice keeps its
  // time, so no screen toasts it again.
  const at = feed.body.memory.at;
  for (let i = 0; i < 50 && (await state(newer)) !== 'stopped'; i += 1) await pause(100);
  assert.equal(await state(newer), 'stopped');
  await pause(1000);
  assert.equal(await state(fresh), 'live', 'memory pressure stopped a chat used just now');
  const again = (await call(instance, '/chat/events?after=0&wait=0')).body.memory;
  assert.equal(again?.at, at, JSON.stringify(again));
  assert.match(again.txt, /It stopped an idle chat/);

  // Back under: the notice leaves the feed.
  fill(dir, { anon: 0.5 * GiB });
  for (let i = 0; i < 50 && (await call(instance, '/chat/events?after=0&wait=0')).body.memory; i += 1) await pause(100);
  assert.equal((await call(instance, '/chat/events?after=0&wait=0')).body.memory, undefined);
  console.log('PASS memory guard: the older of two idle chats stopped first past 80%, a chat used just now never, logged with pressure, live chats and loop delay; the feed said it; /health answered');
});

test('memory guard: with the idle stop set to Never, a daemon near its cap stops no chat, and at its limit stops the least recently used one', { timeout: 120000 }, async (t) => {
  const dir = slice(t);
  fill(dir, { anon: 0.5 * GiB });
  const instance = await start(t, { P9_TEST_SLICE: dir, P9_MEMORY_CHECK_MS: '200' });
  let log = ''; instance.child.stderr.on('data', (chunk) => { log += chunk; });
  const memoryLines = () => log.split('\n').filter((l) => l.includes('"P9_MEMORY"')).map((l) => JSON.parse(l.slice(l.indexOf('{'))));
  const db = new DatabaseSync(path.join(instance.directory, '.local', 'state', 'p9-foundation', 'p9.db'), { timeout: 5000 }); t.after(() => db.close());
  const make = async () => (await call(instance, '/chat', 'POST', { provider: 'claude' })).body.conversation;
  const has = async (id, type) => (await events(instance, id)).some((e) => e.type === type);
  const said = async (id, text) => { await call(instance, `/chat/${id}/prompt`, 'POST', { text }); for (let i = 0; i < 300 && !(await has(id, 'turn-end')); i += 1) await pause(100); assert.ok(await has(id, 'turn-end'), `${text}: no turn-end`); };
  const age = (id, hours) => { db.prepare('UPDATE events SET at = at - ? WHERE conversation = ?').run(hours * 3600_000, id); db.prepare('UPDATE conversations SET created = created - ? WHERE id = ?').run(hours * 3600_000, id); };
  const state = async (id) => { const s = (await rows(instance)).find((c) => c.id === id).state; return ['idle', 'running', 'turn'].includes(s) ? 'live' : s; };

  assert.equal((await call(instance, '/idle-stop', 'POST', { minutes: 0 })).body.minutes, 0);
  const older = await make(), newer = await make();
  for (const id of [older, newer]) await said(id, 'hello');
  age(older, 2); age(newer, 1);
  // Near (85%): logged, said, nothing stopped.
  fill(dir, { anon: 3.4 * GiB });
  for (let i = 0; i < 100 && !memoryLines().some((l) => l.level === 'near'); i += 1) await pause(100);
  await pause(1000);
  assert.ok(memoryLines().some((l) => l.level === 'near'), 'no near line' + log.slice(-2000));
  assert.deepEqual(memoryLines().flatMap((l) => l.stopped), [], 'Never stopped a chat near the cap');
  assert.deepEqual([await state(older), await state(newer)], ['live', 'live']);
  // At its limit (97.5%): the least recently used one stops.
  fill(dir, { anon: 3.9 * GiB });
  for (let i = 0; i < 100 && !memoryLines().some((l) => l.stopped.length); i += 1) await pause(100);
  const first = memoryLines().find((l) => l.stopped.length);
  assert.deepEqual([first?.level, first?.stopped], ['at', [older]], JSON.stringify(first));
  console.log('PASS memory guard Never: near the cap stopped nothing; at the limit the older chat stopped');
});
