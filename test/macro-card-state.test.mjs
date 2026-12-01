// U11 macro card state (#645 B6, B9; helpers.mjs mergeRun, cardRows, cardLoader): the card's runs and its one loader.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mergeRun, cardRows, cardLoader } from '../apps/web/src/helpers.mjs';

const flush = () => new Promise((resolve) => setImmediate(resolve));

test('#645 B6: a run row is replaced only by the same run at the same or a later state; B9: every live run stays', () => {
  const run = { id: 'r1', macro: 'serve', state: 'running', started: 10, ended: null };
  let list = mergeRun([], run);
  list = mergeRun(list, { ...run, state: 'starting' }); // a read that left before the run started, landing late
  assert.equal(list[0].state, 'running', 'a late starting snapshot undid running (Stop and Output off)');
  list = mergeRun(list, { ...run, state: 'stopped', ended: 20 });
  list = mergeRun(list, { ...run, state: 'running' });
  assert.equal(list[0].state, 'stopped', 'an ended run went back to running');
  // One live run, then 60 newer ended runs of another macro: the live one and Build's newest are kept, nothing else.
  list = mergeRun([], { ...run, id: 'live' });
  for (let i = 1; i <= 60; i++) list = mergeRun(list, { id: 'b' + i, macro: 'build', state: 'exited', started: 10 + i, ended: 10 + i });
  assert.deepEqual(list.map((r) => r.id).sort(), ['b60', 'live']);
  assert.deepEqual(cardRows([{ id: 'b', macro: 'build', state: 'exited', started: 2 }, { id: 'a', macro: 'serve', state: 'running', started: 1 }]).map((r) => r.id), ['a', 'b'], 'live rows first');
});

test('#645 B6: one loader: a failed first read is read again, a catch-up reset drops reads in flight, a refusal is kept', async () => {
  const calls = [], timers = [], put = [], fail = [];
  const loader = cardLoader((action, payload) => new Promise((resolve, reject) => calls.push({ action, payload, resolve, reject })), (fn) => timers.push(fn));
  const load = (key) => loader.load(key, 'macros', { id: key }, (body) => put.push(body), (r) => fail.push(r?.status ?? 'none'));
  load('p1'); load('p1');
  assert.equal(calls.length, 1, 'two reads of one key at once');
  calls[0].resolve({ status: 500, body: {} }); await flush();
  assert.deepEqual([fail, timers.length], [[500], 1]);
  load('p1');
  assert.equal(calls.length, 1, 'read again at once, with no wait');
  timers[0](); load('p1');
  assert.equal(calls.length, 2, 'a failed first read is never read again');
  calls[1].resolve({ status: 200, body: 'list' }); await flush();
  assert.deepEqual(put, ['list']);
  // A catch-up resets the card's state: a read still in flight then lands nowhere, and the next draw reads again.
  load('p2'); loader.reset(); load('p2');
  calls[3].resolve({ status: 200, body: 'new' }); calls[2].resolve({ status: 200, body: 'old' }); await flush();
  assert.deepEqual(put, ['list', 'new'], 'a read from before the catch-up landed');
  // No answer is read again too, and (#645 R2-3) so is any refusal, after the backoff.
  load('p3'); calls[4].reject(new Error('gone')); await flush();
  load('p4'); calls[5].resolve({ status: 404, body: { error: 'unknown-project' } }); await flush();
  timers[1](); timers[2](); load('p3'); load('p4');
  assert.deepEqual(calls.map((c) => c.payload.id), ['p1', 'p1', 'p2', 'p2', 'p3', 'p4', 'p3', 'p4']);
});

test('#645 R2-3: a card read that timed out (409 outcome-unknown) is read again on a later draw, each failure in a row waiting twice as long', async () => {
  const calls = [], timers = [], waits = [], runs = [];
  const loader = cardLoader((action, payload) => new Promise((resolve) => calls.push({ action, payload, resolve })), (fn, ms) => { timers.push(fn); waits.push(ms); });
  const load = () => loader.load('runs:c1', 'macroRuns', { id: 'c1' }, (body) => runs.push(body));
  load(); calls[0].resolve({ status: 409, body: { error: 'outcome-unknown' } }); await flush();
  timers[0]?.(); load(); calls[1]?.resolve({ status: 409, body: { error: 'outcome-unknown' } }); await flush();
  timers[1]?.(); load(); calls[2]?.resolve({ status: 200, body: 'runs' }); await flush();
  assert.deepEqual([calls.length, runs, waits[1] / waits[0]], [3, ['runs'], 2], 'the card stayed stuck after a timed-out read');
});
