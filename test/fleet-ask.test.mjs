// The open window's half of an update started on another machine (apps/desktop/fleet-ask.mjs), with a daemon and an updater
// that answer by a word; and the daemon's half (fleet-engine.mjs) with an update.mjs that does.
import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { fleetAsk, ASK_MS, AGAIN_MS } from '../apps/desktop/fleet-ask.mjs';
import { UNPACK } from '../apps/desktop/mac.mjs';
import { createFleetEngine } from '../apps/server/fleet-engine.mjs';

const V = '99.1.0';
function window(updaterState = 'idle') {
  const w = { now: 1000, wants: { version: V, at: 5, pressed: false }, posts: [], shown: [], log: [], up: { state: updaterState, available: null } };
  const updater = { read: () => w.up, check: (o) => { w.log.push(o); w.up = { state: 'checking', available: null }; }, install: () => w.log.push('install') };
  w.ask = fleetAsk({ now: () => w.now, updater: async () => updater, show: (q) => { w.shown.push(q); w.q = q; }, post: async (body) => { w.posts.push(body); return w.off ? null : { update: w.wants }; } });
  w.round = async (n = 1) => { while (n--) await w.ask.round(); return w.posts.at(-1); };
  return w;
}

test('a window is asked for a minute; the same question is repeated until answered; its yes downloads, waits for the go, keeps again, installs', async () => {
  const w = window();
  await w.round(); assert.equal(w.q.until, 1000 + ASK_MS); assert.equal(w.q.version, V);
  const first = w.q; await w.round(); assert.deepEqual(w.q, first); assert.equal(w.posts.at(-1).state, 'asking');
  assert.equal(w.ask.answer('another', 'now'), false); assert.equal(w.ask.answer(first.id, 'install'), false);
  assert.equal(w.ask.answer(first.id, 'now'), true); assert.equal(w.ask.answer(first.id, 'now'), false, 'one answer');
  await w.round(); assert.deepEqual(w.log, [{ again: true }]); assert.equal(w.q, null);
  w.up = { state: 'downloading' }; assert.equal((await w.round(2)).state, 'downloading');
  w.up = { state: 'ready', available: V }; assert.equal((await w.round(2)).state, 'ready');
  await w.round(); assert.equal(w.q, null, 'nothing before the go');
  w.wants = { ...w.wants, go: true }; await w.round();
  assert.ok(w.q.until <= w.now, 'the page keeps at once'); assert.ok(!w.log.includes('install'));
  assert.equal(w.q.at, 5); w.ask.answer(w.q.id, 'now'); await w.round();
  assert.ok(w.posts.some((p) => p.state === 'restarting')); assert.deepEqual(w.log, [{ again: true }, 'install']);
});

test('Later asks again in an hour, also when it is said at the go; a press on this machine asks nothing', async () => {
  const w = window(); await w.round();
  w.ask.answer(w.q.id, 'later'); assert.equal((await w.round()).state, 'later'); assert.equal(w.q, null);
  w.now += AGAIN_MS; await w.round(); assert.equal(w.q.until, w.now + ASK_MS);
  w.up = { state: 'ready', available: V }; w.ask.answer(w.q.id, 'now'); await w.round(2);
  assert.deepEqual(w.log, [], 'downloaded already'); w.wants = { ...w.wants, go: true }; await w.round();
  w.ask.answer(w.q.id, 'later'); assert.equal((await w.round()).state, 'later'); assert.deepEqual(w.log, []);
  const p = window(); p.wants.pressed = true; await p.round(); assert.ok(p.q.until <= p.now);
});

test('a failed download, and a version the updater does not offer, say so; the daemon taking it back closes the question', async () => {
  for (const [state, error, reason] of [['error', 'download-failed'], ['error', 'unpack-failed', UNPACK], ['idle', 'not-offered']]) {
    const w = window(); await w.round(); w.ask.answer(w.q.id, 'now'); await w.round();
    w.up = { state, available: null, reason }; const said = await w.round(2);
    assert.deepEqual([said.state, said.error], ['failed', error]);
  }
  const w = window(); await w.round(); w.off = true; await w.round(); assert.ok(w.ask.busy(), 'no answer changes nothing');
  w.off = false; w.wants = null; await w.round(); assert.equal(w.q, null); assert.equal(w.ask.busy(), false);
});

test('text that cannot be kept at the go: the daemon hears that it is asking, and the answer goes through the turns again', async () => {
  const w = window(); await w.round(); w.up = { state: 'ready', available: V }; w.ask.answer(w.q.id, 'now'); await w.round();
  w.wants = { ...w.wants, go: true }; await w.round(); const { id } = w.q;
  await w.round(); w.wants = { ...w.wants, go: undefined }; assert.equal((await w.round()).state, 'asking'); assert.equal(w.q.id, id, 'the same question');
  w.ask.answer(id, 'now'); assert.equal((await w.round(2)).state, 'ready'); assert.deepEqual(w.log, []);
  w.wants = { ...w.wants, go: true }; await w.round(); w.ask.answer(w.q.id, 'now'); await w.round(); assert.deepEqual(w.log, ['install']);
});

function engine() {
  const e = { now: 1_000_000, held: false, wait: null };
  e.it = createFleetEngine({ db: new DatabaseSync(':memory:'), root: '/none', now: () => e.now, update: {
    status: async () => ({ supported: e.checkout ?? false, job: e.job }), supported: () => e.checkout ?? false, fetch: async () => e.fetch, letGo: () => { e.held = false; },
    turnsEnd: (tell, on) => { tell(2); return new Promise((r) => { e.wait = (ok) => { if (ok) e.held = true; r(ok); }; e.on = on; }); } } });
  e.window = async (body) => (await e.it.window({ installs: true, ...body })).update;
  e.asked = async () => { await e.it.refresh(); await e.window(); await e.it.start(V, false, 5); await e.window({ at: 5, state: 'yes' }); };
  return e;
}
const tick = () => new Promise((r) => setImmediate(r));

test('a downloaded update waits for the running turns, then goes; what puts it off lets new turns start', async () => {
  const e = engine(); await e.asked();
  assert.equal(e.it.state(V, 5).state, 'downloading');
  assert.equal((await e.window({ at: 5, state: 'ready' })).go, undefined);
  assert.deepEqual(e.it.state(V, 5), { state: 'waiting-turns', turns: 2 });
  e.wait(true); await tick();
  assert.equal((await e.window({ at: 5, state: 'ready' })).go, true); assert.equal(e.held, true);
  await e.window({ at: 5, state: 'later' }); assert.equal(e.held, false); assert.equal(e.it.state(V, 5).state, 'later');
  // Closed at the go; and an install that never came.
  await e.window({ at: 5, state: 'ready' }); e.wait(true); await tick(); assert.equal(e.held, true);
  e.now += 21_000; assert.equal(e.it.state(V, 5), null); assert.equal(e.held, false);
  const f = engine(); await f.asked(); await f.window({ at: 5, state: 'ready' }); f.wait(true); await tick(); await f.window({ at: 5, state: 'restarting' });
  assert.equal(f.held, true); f.now += 60_000; assert.equal(f.it.state(V, 5).state, 'restarting');
  f.now += 15 * 60_000; assert.equal(f.it.state(V, 5).error, 'install-not-finished'); assert.equal(f.held, false);
});

test('a turn that never ends is said; a state about another approval is not taken', async () => {
  const e = engine(); await e.asked(); await e.window({ at: 5, state: 'ready' });
  e.wait(false); await tick(); assert.deepEqual(e.it.state(V, 5), { state: 'failed', error: 'turn-never-ended' });
  const f = engine(); await f.asked(); await f.window({ at: 4, state: 'later' }); assert.equal(f.it.state(V, 5).state, 'downloading');
});

test('what ended here stays ended: the window is told it is over, and its later words change nothing; a new press asks again', async () => {
  for (const end of ['turn', 'install', 'said']) {
    const e = engine(); await e.asked(); await e.window({ at: 5, state: 'ready' });
    if (end === 'turn') e.wait(false); else e.wait(true);
    await tick();
    if (end === 'install') { await e.window({ at: 5, state: 'restarting' }); e.now += 16 * 60_000; e.it.state(V, 5); }
    if (end === 'said') await e.window({ at: 5, state: 'failed', error: 'download-failed' });
    const error = { turn: 'turn-never-ended', install: 'install-not-finished', said: 'download-failed' }[end];
    assert.equal(await e.window({ at: 5, state: 'ready' }), null, end); await tick();
    assert.deepEqual(e.it.state(V, 5), { state: 'failed', error }, end); assert.equal(e.held, false, end);
    e.now += 60_000; assert.equal(e.it.state(V, 5).state, 'failed', 'closed meanwhile');
    await e.window(); await e.it.start(V, false, 6); assert.equal((await e.window()).at, 6); assert.equal(e.it.state(V, 6).state, 'asking');
  }
});

test('an update already building here is waited for, with a window open and without', async () => {
  const e = engine(); e.checkout = true; e.fetch = { status: 409, error: 'update-running' };
  await e.asked(); assert.equal(e.it.state(V, 5).state, 'downloading');
  e.fetch = { status: 202 }; await e.window(); e.now += 60_000; assert.equal(e.it.state(V, 5).state, 'downloading', 'the daemon has it now');
  const f = engine(); f.checkout = true; f.fetch = { status: 409, error: 'update-running' }; await f.it.refresh();
  assert.equal((await f.it.start(V, false, 5)).error, 'update-running'); assert.equal(f.it.state(V, 5), null, 'free to start again');
});

test('an approval that is over for this machine takes its question back, but not an install that has started', async () => {
  const e = engine(); await e.it.refresh(); await e.window(); await e.it.start(V, false, 5);
  assert.equal((await e.window({ at: 5, state: 'later' })).at, 5);
  e.it.drop(); assert.equal(await e.window({ at: 5, state: 'later' }), null); assert.equal(e.it.state(V, 5), null);
  const f = engine(); await f.asked(); await f.window({ at: 5, state: 'ready' }); f.wait(true); await tick();
  f.it.drop(); assert.equal(f.held, false, 'new turns may start again');
  const g = engine(); await g.asked(); await g.window({ at: 5, state: 'ready' }); g.wait(true); await tick(); await g.window({ at: 5, state: 'restarting' });
  g.it.drop(); assert.equal(g.it.state(V, 5).state, 'restarting');
});

test('a machine says which release file it needs: none where it builds itself; and whether it can start with nobody there', () => {
  const e = engine(); assert.match(e.it.file(), /^(mac|windows|linux)-/); assert.equal(e.it.quiet(), false);
  e.checkout = true; assert.equal(e.it.file(), 'none'); assert.equal(e.it.quiet(), true, 'before any round');
});

test('a newer approval while the old one installs: that comes to its end first, and turns held for it may start again', async () => {
  const ready = async () => { const e = engine(); await e.asked(); await e.window({ at: 5, state: 'ready' }); e.wait(true); await tick(); assert.equal(e.held, true); return e; };
  const e = await ready(); assert.equal(e.it.state('99.2.0', 6), null, 'only downloaded: the newer one is asked about');
  await e.it.start('99.2.0', false, 6); assert.equal(e.held, false); assert.equal(e.it.state('99.2.0', 6).state, 'asking');
  const f = await ready(); await f.window({ at: 5, state: 'restarting' }); assert.equal(f.it.state('99.2.0', 6).state, 'restarting');
  f.now += 16 * 60_000; assert.equal(f.it.state('99.2.0', 6), null, 'an install that never came holds nothing up');
  const g = engine(); g.checkout = true;
  for (const [phase, state] of [['checking', 'downloading'], ['building', 'building'], ['restarting', 'restarting'], ['failed', undefined]]) { g.job = { version: V, phase }; await g.it.refresh(); assert.equal(g.it.state('99.2.0', 6)?.state, state); }
});
