// P9 gives memory back to the machine (apps/server/memory-guard.mjs): the order of its steps and where each one stops, the
// chat it names, and what it never does. A stand-in machine keeps the sums: chats, P9's file cache, other programs and swap.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { PRESSED, readMachine, startMemoryGuard } from '../apps/server/memory-guard.mjs';
import { reserveOf } from '../apps/server/memory-limit.mjs';

const G = 2 ** 30, MB = 2 ** 20;
const temp = (t) => { const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'p9-machine-')); t.after(() => fs.rmSync(dir, { recursive: true, force: true })); return dir; };

// ram, other (what other programs hold), file (P9's idle cache) and each chat's size in GB. idle: oldest first.
function world(t, { ram = 16, other = 4, file = 0, swap = 8, chats, commands = {}, ...opts }) {
  const dir = temp(t), cap = ram / 2 * G, did = [], told = [], lines = [];
  const w = { other: other * G, file: file * G, swapFree: swap * G, pressure: 0, clock: 1e6, did, told, lines, dir,
    chats: chats.map((c) => ({ title: 'Chat ' + c.id, unit: 'u-' + c.id, swap: 0, ...c, anon: c.gb * G })) };
  const anon = () => w.chats.reduce((n, c) => n + c.anon, 0);
  w.available = () => Math.max(0, ram * G - w.other - w.file - anon());
  w.reserve = reserveOf(ram * G);
  const put = (folder, size) => { fs.mkdirSync(folder, { recursive: true }); for (const [name, text] of Object.entries(size)) fs.writeFileSync(path.join(folder, name), text + '\n'); };
  const draw = () => {
    put(dir, { 'memory.stat': `anon ${Math.round(anon())}\nfile ${Math.round(w.file)}\ninactive_file ${Math.round(w.file)}`, 'memory.current': Math.round(anon() + w.file), 'memory.high': 'max', 'memory.max': cap,
      'memory.swap.current': Math.round(w.chats.reduce((n, c) => n + c.swap, 0)), 'memory.pressure': 'some avg10=0.00 avg60=0.00 avg300=0.00 total=0' });
    for (const c of w.chats) put(path.join(dir, c.unit + '.scope'), { 'memory.stat': `anon ${Math.round(c.anon)}`, 'memory.swap.current': Math.round(c.swap) });
  };
  const idle = () => w.chats.filter((c) => c.idle).map((c) => c.id);
  const guard = startMemoryGuard({ dir, everyMs: 0, now: () => w.clock, lag: () => 5, log: (l) => lines.push(l),
    machine: async () => ({ total: ram * G, available: w.available(), swapFree: w.swapFree, pressure: w.pressure }),
    scopes: () => w.chats.map(({ id, title, unit }) => ({ id, title, unit })), idle,
    command: async (folder) => commands[path.basename(folder, '.scope').slice(2)] ?? null, tell: (id, text) => told.push([id, text]),
    reclaim: async (bytes) => { did.push('cache'); w.file -= Math.min(bytes, w.file); draw(); },
    push: async (folder, bytes) => { const c = w.chats.find((x) => folder.endsWith(x.unit + '.scope')); if (did.at(-1) !== 'swap ' + c.id) did.push('swap ' + c.id);
      const n = c.stuck ? 0 : Math.min(bytes, c.anon, w.swapFree); c.anon -= n; c.swap += n; w.swapFree -= n; draw(); },
    act: (level, except) => { const id = idle().find((x) => x !== except); if (!id) return {}; did.push('stop ' + id);
      const c = w.chats.find((x) => x.id === id); w.chats = w.chats.filter((x) => x !== c); w.swapFree += c.swap; draw(); return { stopped: [{ id, title: c.title }], live: [] }; }, ...opts });
  t.after(() => guard.close());
  w.guard = guard;
  w.check = async (ms = 5000) => { w.clock += ms; draw(); await guard.check(); return did.splice(0); };
  return w;
}

for (const ram of [8, 16, 32, 64]) test(`${ram} GB: with room for every other program nothing happens; short, the cache goes first, then the oldest idle chats' memory, and each step ends when the reserve is back`, async (t) => {
  const free = reserveOf(ram * G) / G, third = ram / 8;
  const w = world(t, { ram, file: third, chats: [{ id: 'old', gb: third, idle: true }, { id: 'new', gb: third / 2, idle: true }, { id: 'busy', gb: third / 2 }] });
  const lack = (gb) => { w.other += w.available() - w.reserve + gb * G; };
  lack(-0.2); assert.deepEqual(await w.check(), []);
  // Less than the cache holds: the cache alone, and only what was lacking.
  lack(third / 2); assert.deepEqual(await w.check(), ['cache']);
  assert.ok(w.file > 0.3 * third * G && w.available() >= w.reserve - MB, 'the reserve is back and the rest of the cache stays');
  // More than the cache: then the oldest idle chat, and the newer one is not touched.
  w.file = 0; lack(third / 2); assert.deepEqual(await w.check(), ['swap old']);
  assert.ok(w.available() >= w.reserve - MB && w.available() < w.reserve + 200 * MB, `${w.available() / G} of ${free}`);
  assert.equal(w.chats.find((c) => c.id === 'new').swap, 0);
  assert.equal(w.chats.length, 3, 'no chat stopped');
  assert.equal(w.chats.find((c) => c.id === 'busy').swap, 0, 'a working chat is never pushed out');
});

test('no swap left: over its normal share P9 stops idle chats, oldest first, one a check, until the reserve is back; under it none; a working chat never', async (t) => {
  const chats = () => [{ id: 'a', gb: 1, idle: true }, { id: 'b', gb: 1, idle: true }, { id: 'c', gb: 1, idle: true }, { id: 'busy', gb: 9 }];
  const w = world(t, { ram: 32, swap: 0, chats: chats() });
  w.other += w.available() - w.reserve + 1.2 * G;
  // 12 GB of a 10.6 GB share: the second stop brings P9 under it, so the third idle chat stays though the machine is still short.
  assert.deepEqual(await w.check(), ['stop a']);
  w.other += 1 * G;
  assert.deepEqual(await w.check(), ['stop b']);
  assert.ok(w.available() < w.reserve); assert.deepEqual(await w.check(), []);
  // The machine notice says what was done, and ends once there is room again.
  assert.match(w.guard.health().machine.txt, /This computer is low on memory: .* left\. It stopped an idle chat to free memory \(Chat a\); a message resumes it\./);
  w.other -= 4 * G; await w.check();
  assert.deepEqual([w.guard.health().machine.back, w.guard.health().machine.level], [true, 'ok']);
  // The reserve back after one stop: the next idle chat stays.
  const one = world(t, { ram: 32, swap: 0, chats: chats() });
  one.other += one.available() - one.reserve + 0.5 * G;
  assert.deepEqual([await one.check(), await one.check()], [['stop a'], []]);
});

test('programs waiting for memory while little is left push idle memory out, never stop a chat, and ask again only after a while', async (t) => {
  const w = world(t, { chats: [{ id: 'a', gb: 3, idle: true }, { id: 'busy', gb: 2.5 }] });
  w.other += w.available() - 1.5 * w.reserve; w.pressure = PRESSED;
  assert.deepEqual(await w.check(), ['swap a']);
  assert.ok(w.chats[0].swap >= 200 * MB && w.chats[0].swap <= 400 * MB, 'a small piece at a time');
  assert.deepEqual(await w.check(5000), []); assert.deepEqual(await w.check(11_000), ['swap a']);
  w.swapFree = 0; assert.deepEqual(await w.check(16_000), [], 'nothing to swap to: pressure stops no chat');
  w.other -= 6 * G; w.swapFree = 4 * G; assert.deepEqual(await w.check(16_000), [], 'pressure with plenty left is not about P9');
});

test('a chat whose memory the kernel will not move is asked once, then left; the next step comes', async (t) => {
  const w = world(t, { chats: [{ id: 'a', gb: 2, idle: true, stuck: true }, { id: 'busy', gb: 4.5 }] });
  w.other += w.available() - w.reserve + 1 * G;
  assert.deepEqual(await w.check(), ['swap a', 'stop a']);
});

test('one chat growing past what the idle chats hold: it is named with its command, its agent is told once, and the idle chats stay until the last step', async (t) => {
  const command = { pid: 4242, start: '99', text: 'python3 load.py', bytes: 2.5 * G };
  const w = world(t, { swap: 0, chats: [{ id: 'idle', gb: 0.5, idle: true }, { id: 'busy', gb: 1 }], commands: { busy: command } });
  assert.deepEqual(await w.check(), []);
  const busy = w.chats[1];
  busy.anon += 5.3 * G; // 6.8 of 8 GB: near P9's own cap
  assert.deepEqual(await w.check(), [], 'no idle chat stops for it');
  const said = w.guard.state();
  assert.match(said.txt, /near its memory limit: .*"Chat busy" grew by 5\.3 GB; its command python3 load\.py uses the most, 2\.5 GB\./);
  assert.deepEqual([said.chat, said.command], ['busy', { pid: 4242, start: '99', text: 'python3 load.py' }]);
  assert.equal(w.told.length, 1); assert.equal(w.told[0][0], 'busy'); assert.match(w.told[0][1], /^P9 is low on memory\. .*python3 load\.py \(pid 4242\).*P9 does not stop it/);
  // It stops growing and keeps the memory: still the cause, over a minute later, and still told once.
  for (let i = 0; i < 20; i += 1) assert.deepEqual(await w.check(), []);
  assert.equal(w.guard.state().chat, 'busy'); assert.equal(w.told.length, 1);
  assert.equal(w.guard.state().at, said.at, 'one toast for one cause');
  // 95% of the cap is the last step before the kernel acts.
  busy.anon += 1 * G; assert.deepEqual(await w.check(), ['stop idle']);
  assert.equal(w.guard.state().level, 'bad');
  // Its memory freed: the notice ends, and a new growth is told again.
  busy.anon = 1 * G; await w.check(); assert.equal(w.guard.state(), null);
  await w.check(61_000); busy.anon += 6 * G; await w.check(); assert.equal(w.told.length, 2);
});

test('P9 near its own limit, and back under it once an idle chat went to swap: the agent is still told P9 was short, not the computer', async (t) => {
  const w = world(t, { chats: [{ id: 'idle', gb: 2, idle: true }, { id: 'busy', gb: 1 }] });
  await w.check(); w.chats[1].anon += 3.6 * G;
  assert.deepEqual(await w.check(), ['swap idle']);
  assert.equal(w.guard.state(), null, 'under the limit again');
  assert.match(w.told[0][1], /^P9 is low on memory\. /);
});

test('growth the idle chats can cover, or none at all, stops them as before; a short machine names the chat that filled it', async (t) => {
  const w = world(t, { swap: 0, chats: [{ id: 'idle', gb: 3, idle: true }, { id: 'busy', gb: 2 }] });
  await w.check(); w.chats[1].anon += 1.6 * G;
  assert.deepEqual(await w.check(), ['stop idle']);
  const m = world(t, { swap: 0, other: 9, chats: [{ id: 'busy', gb: 1 }] });
  await m.check(); m.chats[0].anon += 4 * G; assert.deepEqual(await m.check(), []);
  assert.match(m.guard.health().machine.txt, /low on memory: 2\.0 GB left\. "Chat busy" grew by 4\.0 GB\./);
  assert.match(m.told[0][1], /^This computer is low on memory\. This chat's programs grew by 4\.0 GB/, 'the agent is told what is short');
  assert.equal(m.guard.health().machine.chat, 'busy'); assert.equal(m.guard.state(), null, 'P9 is not near its own cap');
  // Another program filled it: no chat is blamed and nobody is told.
  const o = world(t, { swap: 0, chats: [{ id: 'busy', gb: 1 }] });
  await o.check(); o.chats[0].anon += 0.4 * G; o.other = 13.5 * G; await o.check();
  assert.deepEqual([o.told, o.guard.health()], [[], null]);
});

test('the event loop is judged on its own 15 s, however often memory is read', async (t) => {
  let read = 0;
  const guard = startMemoryGuard({ dir: undefined, everyMs: 200, act: () => ({}), log: () => {}, lag: () => { read += 1; return 0; } });
  t.after(() => guard.close());
  await guard.check(); await guard.check(); assert.equal(read, 1);
});

test('the machine is /proc/meminfo and its pressure, or the container\'s own limit when that is lower', async (t) => {
  const dir = temp(t), put = (name, text) => { fs.mkdirSync(path.dirname(path.join(dir, name)), { recursive: true }); fs.writeFileSync(path.join(dir, name), text); };
  assert.equal(await readMachine({ proc: dir, cgroup: dir }), null, 'nothing to read');
  put('meminfo', `MemTotal:       ${16 * 2 ** 20} kB\nMemFree:  1 kB\nMemAvailable:   ${10 * 2 ** 20} kB\nSwapTotal: 9 kB\nSwapFree:       ${2 * 2 ** 20} kB\n`);
  put('pressure/memory', 'some avg10=12.34 avg60=1.00 avg300=0.50 total=1\nfull avg10=0.00 avg60=0.00 avg300=0.00 total=0\n');
  assert.deepEqual(await readMachine({ proc: dir, cgroup: dir }), { total: 16 * G, available: 10 * G, swapFree: 2 * G, pressure: 12.34 });
  put('memory.max', 'max\n'); assert.equal((await readMachine({ proc: dir, cgroup: dir })).total, 16 * G);
  put('memory.max', `${4 * G}\n`); put('memory.current', `${3 * G}\n`); put('memory.stat', `anon 1\ninactive_file ${1 * G}\n`);
  const r = await readMachine({ proc: dir, cgroup: dir });
  assert.deepEqual([r.total, r.available], [4 * G, 2 * G]);
});
