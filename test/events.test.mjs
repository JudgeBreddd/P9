// The black box file (apps/server/events.cjs): one JSON line per event, nothing outside its fields, the home folder as ~,
// trimmed like daemon.log, and a run that never wrote stop found at the next start.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, utimes, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import events from '../apps/server/events.cjs';

const lines = async (file) => (await readFile(file, 'utf8')).split('\n').filter(Boolean).map((line) => JSON.parse(line));

test('black box record: one line per event, unknown fields dropped, home as ~, over the limit to .1, never throws', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'p9-events-')), file = path.join(dir, 'p9-events.jsonl');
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

test('black box open: a start with no stop is a crash no-stop at the next start, with its pid, version and lastSeen; dumps newer than it are crashes', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'p9-events-')), file = path.join(dir, 'p9-events.jsonl'), dumps = path.join(dir, 'Crashpad');
  // A main run killed after its last line, and a daemon run (another proc) that is not main's business.
  await writeFile(file, [
    { at: '2026-01-01T00:00:00.000Z', proc: 'main', pid: 4242, version: '1.0.0', kind: 'start' },
    { at: '2026-01-01T00:00:00.000Z', proc: 'daemon', pid: 5151, version: '1.0.0', kind: 'start' },
    { at: '2026-01-01T00:05:00.000Z', proc: 'main', pid: 4242, version: '1.0.0', kind: 'hang' },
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
