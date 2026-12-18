// The black box file (apps/server/events.cjs): one JSON line per event, nothing outside its fields, the home folder as ~,
// trimmed like daemon.log, and a run that never wrote stop found at the next start.
import test from 'node:test';
import assert from 'node:assert/strict';
import { appendFile, mkdir, mkdtemp, readFile, rm, utimes, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import events from '../apps/server/events.cjs';

const lines = async (file) => (await readFile(file, 'utf8')).split('\n').filter(Boolean).map((line) => JSON.parse(line));
const scratch = async (t) => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'p9-events-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return path.join(dir, 'p9-events.jsonl');
};

test('black box record: one line per event, unknown fields dropped, home as ~, over the limit to .1, never throws', async (t) => {
  const file = await scratch(t), dir = path.dirname(file);
  events.open(file, { proc: 'main', version: '1.2.3' });
  events.record(file, { kind: 'hang', proc: 'window', stack: 'at stuckHere (' + path.join(os.homedir(), 'p9', 'x.mjs') + ':1:2)',
    reason: 'in ' + os.homedir(), title: 'a chat title', args: ['secret'] });
  const [start, hang, ...rest] = await lines(file);
  assert.deepEqual(rest, []);
  assert.deepEqual(Object.keys(start).sort(), ['at', 'kind', 'pid', 'proc', 'version']);
  assert.equal(start.kind, 'start'); assert.equal(start.pid, process.pid); assert.equal(start.version, '1.2.3');
  assert.ok(!Number.isNaN(Date.parse(start.at)));
  assert.deepEqual(Object.keys(hang).sort(), ['at', 'kind', 'pid', 'proc', 'reason', 'stack', 'version']);
  assert.equal(hang.stack, 'at stuckHere (' + path.join('~', 'p9', 'x.mjs') + ':1:2)');
  assert.equal(hang.reason, 'in ~');
  // A folder where the file should be: the line is dropped, P9 goes on.
  assert.doesNotThrow(() => events.record(dir, { kind: 'stop', proc: 'main' }));
  // Over LOG_MAX: the next start moves the file to .1 whole and writes into a new one.
  const old = '{"proc":"other","kind":"tick"}\n'.repeat(Math.ceil((events.LOG_MAX + 1) / 31));
  await writeFile(file, old);
  events.open(file, { proc: 'main', version: '1.2.3' });
  assert.equal(await readFile(file + '.1', 'utf8'), old);
  assert.deepEqual((await lines(file)).map((event) => event.kind), ['start']);
});

test('black box record: a Windows home is ~ with either slash and in a file URL', async (t) => {
  const file = await scratch(t), saved = { HOME: process.env.HOME, USERPROFILE: process.env.USERPROFILE };
  t.after(() => { for (const [name, value] of Object.entries(saved)) if (value === undefined) delete process.env[name]; else process.env[name] = value; });
  // os.homedir() reads HOME (USERPROFILE on Windows) each time it is asked.
  process.env.HOME = process.env.USERPROFILE = 'C:\\Users\\Some One';
  events.record(file, { proc: 'main', kind: 'crash', reason: 'C:\\Users\\Some One\\p9 and C:/Users/Some One/p9',
    stack: 'Error: x\n    at file:///C:/Users/Some%20One/p9/main.mjs:1:2' });
  const [line] = await lines(file);
  assert.equal(line.reason, '~\\p9 and ~/p9');
  assert.equal(line.stack, 'Error: x\n    at file:///~/p9/main.mjs:1:2');
});

test('black box open: a start with no stop is a crash no-stop at the next start, with its pid, version and lastSeen; dumps newer than it are crashes', async (t) => {
  const file = await scratch(t), dumps = path.join(path.dirname(file), 'Crashpad');
  // A main run killed after its last line (a window hang of its pid), and a daemon run (another proc) that is not main's business.
  await writeFile(file, [
    { at: '2026-01-01T00:00:00.000Z', proc: 'main', pid: 4242, version: '1.0.0', kind: 'start' },
    { at: '2026-01-01T00:00:00.000Z', proc: 'daemon', pid: 5151, version: '1.0.0', kind: 'start' },
    { at: '2026-01-01T00:05:00.000Z', proc: 'window', pid: 4242, version: '1.0.0', kind: 'hang' },
    'torn {"proc":',
  ].map((line) => typeof line === 'string' ? line : JSON.stringify(line)).join('\n') + '\n');
  events.open(file, { proc: 'main', version: '2.0.0', dumps });
  const [crash, start, ...rest] = (await readFile(file, 'utf8')).split('\n').slice(4).filter(Boolean).map((line) => JSON.parse(line));
  assert.deepEqual(rest, []);
  assert.deepEqual({ ...crash, at: undefined }, { at: undefined, proc: 'main', pid: 4242, version: '1.0.0', kind: 'crash', reason: 'no-stop', exitCode: null, lastSeen: '2026-01-01T00:05:00.000Z' });
  assert.equal(start.kind, 'start'); assert.equal(start.pid, process.pid); assert.equal(start.version, '2.0.0');
  // This run stops: the next start finds no crash, and only a dump newer than the last start counts.
  events.record(file, { kind: 'stop', proc: 'main' });
  await mkdir(path.join(dumps, 'completed'), { recursive: true });
  const fresh = path.join(dumps, 'completed', 'fresh.dmp'), stale = path.join(dumps, 'completed', 'stale.dmp');
  await writeFile(fresh, 'MDMP'); await writeFile(stale, 'MDMP');
  const later = new Date(Date.now() + 60000);
  await utimes(fresh, later, later); await utimes(stale, new Date('2025-01-01'), new Date('2025-01-01'));
  const before = (await readFile(file, 'utf8')).split('\n').filter(Boolean).length;
  events.open(file, { proc: 'main', version: '2.0.0', dumps });
  const added = (await readFile(file, 'utf8')).split('\n').filter(Boolean).slice(before).map((line) => JSON.parse(line));
  assert.deepEqual(added.map(({ kind, reason, at }) => ({ kind, reason, at })), [
    { kind: 'crash', reason: 'dump fresh.dmp', at: later.toISOString() }, { kind: 'start', reason: undefined, at: added[1].at }]);
});

test('black box open: a hosted run with no stop and no gone ended with its host (a stop, host-ended); one with gone is still a crash no-stop', async (t) => {
  const file = await scratch(t);
  const start = (pid) => ({ at: '2026-01-01T00:00:00.000Z', proc: 'daemon', pid, version: '1.0.0', kind: 'start' });
  const added = async (before, options) => {
    await writeFile(file, before.map((line) => JSON.stringify(line)).join('\n') + '\n');
    events.open(file, { proc: 'daemon', version: '2.0.0', ...options });
    return (await lines(file)).slice(before.length).map(({ kind, reason, pid }) => ({ kind, reason, pid }));
  };
  // The Windows task ended (a service restart, an update, a logoff): the host went with the daemon, nobody wrote gone.
  assert.deepEqual(await added([start(10)], { hosted: true }), [{ kind: 'stop', reason: 'host-ended', pid: 10 }, { kind: 'start', reason: undefined, pid: process.pid }]);
  // The daemon was killed and its host wrote gone: a crash.
  assert.deepEqual((await added([start(11), { at: '2026-01-01T00:01:00.000Z', proc: 'daemon', kind: 'gone', exitCode: 1 }], { hosted: true }))[0],
    { kind: 'crash', reason: 'no-stop', pid: 11 });
  // A gone for an earlier run is not this one's.
  assert.equal((await added([start(12), { proc: 'daemon', kind: 'gone', exitCode: 1 }, start(13)], { hosted: true }))[0].kind, 'stop');
  // Not hosted (Linux, where systemd writes gone after every stop): no stop is a crash.
  assert.deepEqual((await added([start(14)], {}))[0], { kind: 'crash', reason: 'no-stop', pid: 14 });
});

test('black box record: a quoted run with a space in it, or a long one, is never kept; a one-word quote is', async (t) => {
  const file = await scratch(t);
  events.record(file, { proc: 'daemon', kind: 'crash',
    reason: `Unexpected token 'h', "here is my secret plan" is not valid JSON; Cannot find package 'node:ffi' imported from 'x'`,
    stack: `SyntaxError: "${'a'.repeat(81)}" at (\`two words\`)\n    at JSON.parse (<anonymous>)` });
  events.record(file, { proc: 'daemon', kind: 'crash', reason: "Can't read 'config.json', it isn't there" });
  // V8's own JSON.parse words, with an apostrophe inside the quote; a path outside home, quoted.
  events.record(file, { proc: 'daemon', kind: 'crash', reason: `Unexpected token 'M', "Merger's plan" is not valid JSON; Unexpected token 'I', "I'll run t"... is not valid JSON` });
  events.record(file, { proc: 'daemon', kind: 'crash', reason: "ENOENT: no such file or directory, open '/mnt/work/acme-merger/notes.json'" });
  const [first, second, third, fourth] = await lines(file);
  assert.equal(first.reason, `Unexpected token 'h', "…" is not valid JSON; Cannot find package 'node:ffi' imported from 'x'`);
  assert.equal(first.stack, 'SyntaxError: "…" at (`…`)\n    at JSON.parse (<anonymous>)');
  assert.equal(second.reason, "Can't read 'config.json', it isn't there");
  assert.equal(third.reason, `Unexpected token 'M', "…" is not valid JSON; Unexpected token 'I', "…"... is not valid JSON`);
  assert.equal(fourth.reason, "ENOENT: no such file or directory, open '…'");
});

test('black box open: a line that is not an event (null, a number, a list, a bad date, garbage) never throws, and the start is written', async (t) => {
  const file = await scratch(t);
  await writeFile(file, ['null', '42', '"text"', '[]', '{"proc":"main","kind":"start","at":"not a date","pid":7}', '\u0000garbage'].join('\n') + '\n');
  assert.doesNotThrow(() => events.open(file, { proc: 'main', version: '1.0.0', dumps: path.dirname(file) }));
  const added = (await readFile(file, 'utf8')).split('\n').slice(6).filter(Boolean).map((line) => JSON.parse(line));
  assert.deepEqual(added.map(({ kind, reason, pid }) => [kind, reason, pid]), [['crash', 'no-stop', 7], ['start', undefined, process.pid]]);
});

test('black box open: a run is found at the next start however much it wrote, past 64 KB and after its file moved to .1', async (t) => {
  const file = await scratch(t);
  events.open(file, { proc: 'main', version: '1.0.0' });
  for (let i = 0; i < 600; i++) events.record(file, { proc: 'window', kind: 'hang', stack: 'x'.repeat(150) });
  const seen = (await lines(file)).at(-1).at;
  events.open(file, { proc: 'main', version: '1.0.0' });
  const crash = (await lines(file)).find((event) => event.kind === 'crash');
  assert.deepEqual([crash?.reason, crash?.pid, crash?.lastSeen], ['no-stop', process.pid, seen]);
  // Over LOG_MAX mid-run: the file moves to .1 and this run's start is written again into the new one.
  await appendFile(file, '{"proc":"other","kind":"tick"}\n'.repeat(Math.ceil((events.LOG_MAX + 1) / 31)));
  for (let i = 0; i < 100; i++) events.record(file, { proc: 'window', kind: 'recovered' });
  events.open(file, { proc: 'main', version: '1.0.0' });
  assert.deepEqual((await lines(file)).filter((event) => event.proc === 'main').map((event) => [event.kind, event.reason]),
    [['start', undefined], ['crash', 'no-stop'], ['start', undefined]]);
});

test('black box open: a run that wrote stop is not carried into a new file, so a move to .1 after its stop is no crash', async (t) => {
  const file = await scratch(t);
  events.open(file, { proc: 'main', version: '1.0.0' });
  events.record(file, { proc: 'main', kind: 'stop' });
  await appendFile(file, '{"proc":"other","kind":"tick"}\n'.repeat(Math.ceil((events.LOG_MAX + 1) / 31)));
  for (let i = 0; i < 100; i++) events.record(file, { proc: 'window', kind: 'gone' });
  events.open(file, { proc: 'main', version: '1.0.0' });
  assert.deepEqual((await lines(file)).filter((event) => event.proc === 'main').map((event) => event.kind), ['start']);
});

// A heartbeat keeps an agent tree's cap, so a missed agent-mem pressure line can be told from a cap never read.
test('events: a heartbeat line keeps the agent tree\'s memory cap; a field not listed is left out', async (t) => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'p9-events-cap-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'p9-events.jsonl');
  events.record(file, { proc: 'agent', kind: 'heartbeat', chat: 'c1', mem: 201261056, cap: 201326592, tree: 'p9-chat-a', cpu: 1 });
  const [line] = (await readFile(file, 'utf8')).trim().split('\n').map((text) => JSON.parse(text));
  assert.equal(line.cap, 201326592);
  assert.equal(line.mem, 201261056);
  assert.equal(line.tree, undefined);
});
