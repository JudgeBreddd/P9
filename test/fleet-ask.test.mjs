// The open window's half of an update started on another machine (apps/desktop/fleet-ask.mjs), with a daemon and an updater
// that answer by a word; and the daemon's half (fleet-engine.mjs) with an update.mjs that does.
import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { fleetAsk, readyAsk, ASK_MS, AGAIN_MS } from '../apps/desktop/fleet-ask.mjs';
import { UNPACK } from '../apps/desktop/mac.mjs';
import { createFleetEngine } from '../apps/server/fleet-engine.mjs';
import { createFleetUpdate } from '../apps/server/fleet-update.mjs';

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

// The update-ready window. picks: the buttons pressed, by their words. sent: the press's answer.
const OLD = '99.0.0', fleetView = (own = {}, press = null, more = 1, yes = V) => ({ status: 200, body: { press, approved: { p9: { stable: yes, nightly: null } }, machines: Array.from({ length: 1 + more }, () => ({ products: { p9: { version: OLD, state: 'current', ...own } } })) } });
async function ready(read, picks = [], sent = { status: 202, body: { missed: [] } }, more = {}) {
  const r = { shown: [], pressed: [], agreed: [] };
  r.answer = await readyAsk({ next: V, notes: ['One fix'], version: OLD, agree: (v) => r.agreed.push(v), call: async (product) => { if (!product) return read; r.pressed.push(product); return sent; },
    show: async (options) => { r.shown.push(options); const n = options.buttons.indexOf(picks.shift()); return n < 0 ? options.cancelId : n; }, ...more });
  return r;
}

test('the update-ready window with no linked machine, or no answer from the daemon, is for this machine as before', async () => {
  for (const read of [fleetView({}, null, 0), null, { status: 404, body: { error: 'not-found' } }, fleetView({ version: '98.0.0' })]) {
    const r = await ready(read, ['Update now']);
    assert.deepEqual(r.shown, [{ type: 'info', title: 'P9 is ready to update', message: `P9 ${V} is ready to install.`,
      detail: 'What changes:\n• One fix\n\nUpdate now closes P9, installs the update and opens P9 again by itself. Later asks again the next time you open P9. Your workspace, chats and settings stay.',
      buttons: ['Update now', 'Later'], defaultId: 0, cancelId: 1, noLink: true }]);
    assert.deepEqual([r.answer, r.pressed], ['now', []]);
    assert.equal((await ready(read)).answer, 'later');
  }
});

test('with linked machines it updates P9 on all of them, only this one, or none', async () => {
  const all = await ready(fleetView(), ['Update all machines', 'OK']);
  assert.deepEqual([all.answer, all.pressed, all.agreed], ['all', ['p9'], [V]], 'P9 only, no agent program');
  assert.deepEqual([all.shown[0].buttons, all.shown[0].defaultId, all.shown[0].cancelId], [['Update all machines', 'Only this one', 'Later'], 0, 2]);
  assert.match(all.shown[0].detail, /updates P9 on the other machines that need it first and on this one last; a machine that is off updates when it is back/);
  assert.match(all.shown[1].detail, /^Other machines that are on and need it go first, this one last\. When its turn comes, P9 closes here and opens again by itself, without asking again\. That can be within a minute\. Updates, at the bottom of the sidebar/);
  assert.doesNotMatch((await ready(fleetView(), ['Update all machines'], undefined, { away: true })).shown[1].detail, /sidebar/, 'that list is the other computer\'s');
  const one = await ready(fleetView(), ['Only this one']); assert.deepEqual([one.answer, one.pressed, one.agreed], ['now', [], []]);
  const none = await ready(fleetView()); assert.deepEqual([none.answer, none.pressed, none.shown.length], ['later', [], 1]);
});

test('a press that cannot start says why, and this machine can still be updated', async () => {
  for (const [sent, why] of [[null, /did not answer/], [{ status: 502, body: { error: 'check-failed' } }, /could not check for the newest version/], [{ status: 403, body: { error: 'forbidden' } }, /refused it \(forbidden\)/]]) {
    const r = await ready(fleetView(), ['Update all machines', 'Only this one'], sent);
    assert.match(r.shown[1].detail, why); assert.deepEqual([r.answer, r.agreed], ['now', []]);
    assert.equal((await ready(fleetView(), ['Update all machines'], sent)).answer, 'later');
  }
});

test('a machine whose update was said yes to is not asked again; one that failed or was not reached is', async () => {
  for (const read of [fleetView({ state: 'waiting' }, { phase: 'first' }), fleetView({ state: 'waiting' }, { phase: 'rest' }), fleetView({ state: 'waiting' }), fleetView({ state: 'later' })])
    assert.deepEqual([(await ready(read)).answer, (await ready(read)).shown.length], ['later', 0]);
  for (const read of [fleetView({ state: 'waiting' }, { phase: 'stopped' }), fleetView({ state: 'failed' }), fleetView({}, { phase: 'done' })]) assert.equal((await ready(read)).shown.length, 1);
  const newer = await ready(fleetView({ state: 'waiting' }, { phase: 'rest' }, 1, '99.0.5'), ['Update all machines', 'OK']);
  assert.deepEqual([newer.answer, newer.pressed], ['all', ['p9']], 'an older press that hangs does not hide a newer version');
});

test('a yes in this window counts for ten minutes: a press on another machine hours later asks again', async () => {
  for (const [later, wait] of [[9 * 60_000, 0], [5 * 3600_000, ASK_MS]]) {
    const w = window(); w.ask.agree(V); w.now += later; await w.round();
    assert.equal(w.q.until - w.now, wait, `${later / 60_000} minutes later`);
  }
});

// Machines that link to each other, each with its daemon's update parts, an open window and a downloaded version.
// stuck: one that cannot reach GitHub.
function linked(ids, stuck) {
  const time = { now: 1_000_000 }, all = {};
  const start = (id) => {
    const m = all[id];
    const engine = createFleetEngine({ db: m.db, root: '/none', now: () => time.now, update: { status: async () => ({ supported: false }), supported: () => false, letGo() {}, turnsEnd: async () => true } });
    m.fleet = createFleetUpdate({ db: m.db, self: () => id, version: m.version, nightly: () => false, now: () => time.now, engine, links: () => ids.filter((k) => k !== id).map((k) => ({ machineId: k, name: k, origin: 'https://' + k })),
      ask: async (to, body) => { const { status, ...rest } = all[to].fleet.answer(structuredClone(body)); return { status, body: rest }; },
      spread: async () => { for (const k of ids) if (k !== id) { all[k].fleet.receive(structuredClone(m.fleet.send()), id); m.fleet.receive(structuredClone(all[k].fleet.send()), k); } },
      newest: async () => ({ stable: V, nightly: null }), published: async () => (id === stuck ? null : true), files: () => null, programs: { ids: [] } });
    const updater = { read: () => ({ state: 'ready', available: V }), check() {}, install: () => { m.installs++; m.version = V; start(id); } };
    // The page: it keeps and says yes to a question with no time left, and otherwise a person would be asked.
    m.window = fleetAsk({ now: () => time.now, updater: async () => updater, post: async (body) => (await engine.window(body)),
      show: (q) => { if (!q) return; if (q.until > time.now) m.asked++; else m.window.answer(q.id, 'now'); } });
  };
  for (const id of ids) { all[id] = { version: OLD, installs: 0, asked: 0, db: new DatabaseSync(':memory:') }; start(id); }
  const press = (id, pick = 'Update all machines', shown = []) => readyAsk({ next: V, notes: [], version: all[id].version, now: () => time.now, agree: (v) => all[id].window.agree(v), show: async (o) => { shown.push(o.buttons); return Math.max(0, o.buttons.indexOf(pick)); },
    call: async (product) => { if (product) return all[id].fleet.start(product); await all[id].fleet.refresh(); return { status: 200, body: all[id].fleet.view() }; } });
  const rounds = async (n) => { while (n--) { time.now += 5000; for (const m of Object.values(all)) { await m.window.round(); await m.fleet.tick(); await tick(); } } };
  return { all, press, rounds, time, start };
}

test('Update all machines pressed in two windows at once, or one after the other: each machine updates once, and nobody is asked again', async () => {
  for (const between of [null, 0, 1, 2]) for (const last of [[], ['c']]) {
    const f = linked(['a', 'b', ...last]);
    if (between === null) assert.deepEqual(await Promise.all([f.press('a'), f.press('b')]), ['all', 'all']);
    else { assert.equal(await f.press('a'), 'all'); await f.rounds(between); await f.press('b'); }
    await f.rounds(40);
    const { a, b, c } = f.all;
    assert.deepEqual([a.version, b.version, a.installs, b.installs], [V, V, 1, 1], `pressed ${between} rounds apart`);
    assert.equal(a.asked, 0, 'a said yes already');
    if (between === null) assert.equal(b.asked, 0, 'b said yes already');
    for (const m of Object.values(f.all)) assert.ok(!m.fleet.busy(), 'nothing is left waiting');
    if (c) assert.equal(c.version, c.installs ? V : OLD);
  }
});

test('one machine never finishes: this one is offered the version again the next day, and Only this one installs it', async () => {
  const f = linked(['a', 'b', 'c'], 'c'); assert.equal(await f.press('a'), 'all'); await f.rounds(40);
  assert.deepEqual([f.all.a.version, f.all.b.version, f.all.c.version], [OLD, V, OLD], 'c holds the press up');
  const soon = []; f.start('a'); assert.equal(await f.press('a', 'Only this one', soon), 'later'); assert.deepEqual(soon, [], 'its turn may still come');
  f.time.now += 24 * 3600_000; await f.rounds(3); f.start('a');
  const shown = []; assert.equal(await f.press('a', 'Only this one', shown), 'now');
  assert.deepEqual(shown, [['Update all machines', 'Only this one', 'Later']]);
});

test('a window that is ready asks whether the update still stands before any chat is held, and ends when it does not', async () => {
  for (const stands of [true, false]) {
    const e = engine(); let say; await e.it.refresh(); await e.window(); await e.it.start(V, false, 5, () => new Promise((r) => { say = r; }));
    await e.window({ at: 5, state: 'yes' }); await e.window({ at: 5, state: 'ready' }); await tick(); assert.equal(e.wait, null, 'the wait for chats has not begun');
    say(stands); await tick(); assert.equal(!!e.wait, stands);
    if (stands) { e.wait(true); await tick(); assert.equal((await e.window({ at: 5, state: 'ready' })).go, true); } else assert.deepEqual(e.it.state(V, 5), { state: 'failed', error: 'press-stopped' });
  }
});

test('the window says why it is back when the last update of all machines has not finished, and only then', async () => {
  const WHY = 'P9 was to update on all machines, and that has not finished. To update this one now, choose Only this one.';
  const at = (ago, press, yes) => { const v = fleetView({ state: 'waiting' }, press, 1, yes); v.body.approved.p9.at = 10 * AGAIN_MS - ago; return v; };
  const shown = async (v) => (await ready(v, ['Later'], undefined, { now: () => 10 * AGAIN_MS })).shown[0]?.detail;
  const rest = { phase: 'rest', first: 'm1' };
  assert.ok((await shown(at(2 * AGAIN_MS, rest))).startsWith(WHY)); assert.equal(await shown(at(AGAIN_MS / 2, rest)), undefined, 'its turn may still come');
  assert.ok(!(await shown(at(2 * AGAIN_MS, { phase: 'done', first: 'm1' }))).includes(WHY)); assert.ok(!(await shown(at(2 * AGAIN_MS, rest, '98.0.0'))).includes(WHY), 'a newer version');
});

test('a window whose question cannot be answered ends with a reason and holds no chat', async () => {
  const e = engine(); await e.it.refresh(); await e.window(); await e.it.start(V, false, 5, async () => { throw new Error('closed'); });
  await e.window({ at: 5, state: 'yes' }); await e.window({ at: 5, state: 'ready' }); await tick();
  assert.deepEqual(e.it.state(V, 5), { state: 'failed', error: 'press-stopped' }); assert.equal(e.held, false); assert.equal(e.wait, null);
});
