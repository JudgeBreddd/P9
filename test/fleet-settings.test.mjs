// Same settings on all my machines: which change wins, what never travels, and three linked daemons following each other.
import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { createFleetSettings, fleetList } from '../apps/server/fleet-settings.mjs';
import { createPeerChat } from '../apps/desktop/peer-chat.mjs';
import { createProfiles } from '../apps/server/profiles.mjs';
import { startPeer, restartPeer, linkPeers } from './link-peers.mjs';
import { stopChild } from './helpers.mjs';

// One machine with a few settings in an object, and a clock the test moves. refuse: settings it can't take.
function machine(id, values, { at = 1000, refuse = [] } = {}) {
  const m = { id, values, refuse, clock: at };
  m.fleet = createFleetSettings({ db: new DatabaseSync(':memory:'), self: () => id, now: () => m.clock, keys: () => Object.keys(values),
    find: (key) => (Object.hasOwn(values, key) ? { get: () => values[key], set: (v) => { if (!m.refuse.includes(key)) values[key] = v; } } : null) });
  return m;
}
const sync = (from, to) => { const rows = from.fleet.send(); if (rows) to.fleet.receive(rows, from.id); const back = to.fleet.send(); if (back) from.fleet.receive(back, to.id); };

test('off until pressed: nothing is sent, and a change stays where it was made', () => {
  const a = machine('a', { idle: 1 }), b = machine('b', { idle: 2 });
  assert.equal(a.fleet.send(), null);
  a.values.idle = 5; sync(a, b);
  assert.deepEqual([a.values.idle, b.values.idle, b.fleet.on()], [5, 2, false]);
});

test("on: every machine takes this one's settings, then follows a change made on either", () => {
  const a = machine('a', { idle: 1, lock: true }), b = machine('b', { idle: 2, lock: false }, { at: 900 });
  a.fleet.turn(true); sync(a, b);
  assert.deepEqual(b.values, { idle: 1, lock: true }); assert.equal(b.fleet.on(), true);
  b.values.idle = 7; sync(b, a); // b's clock is behind a's, and its later change still wins
  assert.equal(a.values.idle, 7);
});

test('changed on two machines while apart: the newest wins on both, and other settings keep their own change', () => {
  const a = machine('a', { idle: 1, model: 'x' }), b = machine('b', { idle: 1, model: 'x' });
  a.fleet.turn(true); sync(a, b);
  a.clock = 2000; a.values.idle = 10; a.fleet.scan();
  b.clock = 3000; b.values.idle = 20; b.fleet.scan(); b.values.model = 'y';
  sync(a, b);
  assert.deepEqual([a.values, b.values], [{ idle: 20, model: 'y' }, { idle: 20, model: 'y' }]);
});

test('off reaches the others, and each keeps what it has; on again takes the machine it was pressed on', () => {
  const a = machine('a', { idle: 1 }), b = machine('b', { idle: 1 });
  a.fleet.turn(true); sync(a, b); b.fleet.turn(false); sync(b, a);
  assert.deepEqual([a.fleet.on(), b.fleet.on()], [false, false]);
  a.values.idle = 5; sync(a, b); assert.equal(b.values.idle, 1);
  b.values.idle = 9; b.fleet.turn(true); sync(b, a);
  assert.deepEqual([a.values.idle, b.values.idle], [9, 9]);
});

test('a value this machine cannot take is kept, passed on unchanged, and used once it can', () => {
  const a = machine('a', { model: 'new' }), b = machine('b', { model: 'old' }, { refuse: ['model'] }), c = machine('c', { model: 'old' });
  a.fleet.turn(true); sync(a, b); sync(b, c);
  assert.deepEqual([b.values.model, c.values.model], ['old', 'new']);
  b.refuse = []; b.fleet.send();
  assert.equal(b.values.model, 'new');
});

test('a setting an older P9 does not know is kept and passed on', () => {
  const a = machine('a', { later: 3 }), b = machine('b', {}), c = machine('c', { later: 1 });
  a.fleet.turn(true); sync(a, b); sync(b, c);
  assert.equal(c.values.later, 3);
});

test('a setting this P9 learns in an update takes the shared value, not its own default over everyone', () => {
  const a = machine('a', { later: 3 }), b = machine('b', {});
  a.fleet.turn(true); sync(a, b);
  b.clock = 5000; b.values.later = 1; b.fleet.scan(); sync(b, a);
  assert.deepEqual([a.values.later, b.values.later], [3, 3]);
  b.values.later = 4; sync(b, a);
  assert.equal(a.values.later, 4, 'and a change made there later counts');
});

test('a new link between a machine that is on and one that was turned off later: on, for both and those behind them', () => {
  const a = machine('a', { idle: 1 }), b = machine('b', { idle: 2 }), c = machine('c', { idle: 3 });
  a.fleet.turn(true);
  b.clock = c.clock = 2000; b.fleet.turn(true); sync(b, c); b.fleet.turn(false); sync(b, c);
  a.clock = b.clock = c.clock = 3000; a.fleet.linked('b'); b.fleet.linked('a');
  sync(b, a); sync(a, b); sync(b, c);
  assert.deepEqual([a, b, c].map((m) => [m.fleet.on(), m.values.idle]), [[true, 1], [true, 1], [true, 1]]);
});

test('no archived chat is deleted sooner because the switch went on or a machine was linked: the longest time wins, in any order', () => {
  const start = () => ({ a: machine('a', { 'delete-after': 30 }), b: machine('b', { 'delete-after': 0 }), c: machine('c', { 'delete-after': 90 }), d: machine('d', { 'delete-after': 365 }) });
  for (const order of ['ab ac ad cb', 'ac cd ab ad cb', 'ad ab dc bc ac']) {
    const m = start();
    for (const x of Object.values(m)) x.clock = 1000 + Math.random() * 1000 | 0;
    m.a.fleet.turn(true);
    for (const round of [1, 2, 3]) for (const pair of order.split(' ')) {
      sync(m[pair[0]], m[pair[1]]);
      assert.equal(m.b.values['delete-after'], 0, `${order}, round ${round}: never stays never`);
    }
    assert.deepEqual(Object.values(m).map((x) => x.values['delete-after']), [0, 0, 0, 0], order);
    m.c.clock = 9000; m.c.values['delete-after'] = 30; sync(m.c, m.a); sync(m.a, m.b);
    assert.deepEqual([m.a.values['delete-after'], m.b.values['delete-after']], [30, 30], 'a later pick may shorten it');
  }
});

test('two groups that each share already are linked: the longest delete time wins, whichever was set last', () => {
  for (const [ab, cd] of [[30, 0], [0, 30]]) {
    const [a, b, c, d] = ['a', 'b', 'c', 'd'].map((id) => machine(id, { 'delete-after': id < 'c' ? ab : cd }));
    a.fleet.turn(true); sync(a, b);
    c.clock = d.clock = 2000; c.fleet.turn(true); sync(c, d);
    a.clock = c.clock = 3000; a.fleet.linked('c'); c.fleet.linked('a');
    sync(b, a); sync(d, c); // another machine of the group is heard first
    const never = ab ? [c, d] : [a, b];
    for (const round of [1, 2]) { sync(a, c); sync(a, b); sync(c, d); for (const m of never) assert.equal(m.values['delete-after'], 0, `${ab} and ${cd}, round ${round}: never stays never`); }
    assert.deepEqual([a, b, c, d].map((m) => m.values['delete-after']), [0, 0, 0, 0]);
    b.clock = 4000; b.values['delete-after'] = 90; sync(b, a); sync(a, c); sync(c, d);
    assert.deepEqual([a, c, d].map((m) => m.values['delete-after']), [90, 90, 90], 'a later pick still counts');
  }
});

test('a machine asleep while the switch went off and on again keeps its longer delete time, and so do the others', () => {
  const a = machine('a', { 'delete-after': 0 }), b = machine('b', { 'delete-after': 0 });
  a.fleet.turn(true); sync(a, b);
  a.clock = 2000; a.fleet.turn(false); a.values['delete-after'] = 30; a.clock = 3000; a.fleet.turn(true);
  sync(a, b); assert.equal(b.values['delete-after'], 0);
  sync(a, b); assert.equal(a.values['delete-after'], 0);
});

test('a time Settings does not offer is refused', () => {
  const set = [], keep = (v) => set.push(v);
  const list = fleetList({ db: null, chat: { notices: () => ({}), newChatDefaults: () => ({}), setArchiveAfter: keep, setDeleteAfter: keep, setStopAfter: keep } });
  for (const key of ['archive-after', 'delete-after', 'stop-after']) { assert.throws(() => list.find(key).set(1), /setting-refused/); list.find(key).set(0); }
  assert.deepEqual(set, [0, 0, 0]);
});

test('a malformed or far-future row changes nothing', () => {
  const a = machine('a', { idle: 1 }), b = machine('b', { idle: 1 });
  a.fleet.turn(true); sync(a, b);
  const DAY = 86_400_000;
  assert.equal(b.fleet.receive([{ key: 'idle', value: 9, at: 1000 + 2 * DAY, by: 'x' }, { key: 'idle', value: 9, at: -1, by: 'x' }, { key: '../x', value: 1, at: 2000, by: 'x' },
    { key: 'idle', at: 2000, by: 'x' }, { key: 'switch', value: 'no', at: 2000, by: 'x' }, null, 4]), 0);
  assert.equal(b.fleet.receive({}), 0);
  assert.deepEqual([b.values.idle, b.fleet.on()], [1, true]);
});

test('the last link gone: the switch is off, and nothing is sent', () => {
  const a = machine('a', { idle: 1 });
  a.fleet.turn(true); a.fleet.reset();
  assert.deepEqual([a.fleet.on(), a.fleet.send()], [false, null]);
});

test("a shared provider profile has no key, and one sent with another address drops the key saved here", () => {
  const here = createProfiles(null), there = createProfiles(null);
  const { id } = here.save({ name: 'Mine', baseUrl: 'https://one.example', models: ['m'], key: 'sk-secret' });
  assert.deepEqual(here.shared(id), { name: 'Mine', baseUrl: 'https://one.example', models: ['m'] });
  assert.equal(there.adopt(id, here.shared(id)).secret, 'none');
  there.save({ ...there.get(id), secret: undefined, key: 'sk-other' });
  assert.equal(there.adopt(id, { ...here.shared(id), name: 'Renamed' }).secret, 'key');
  assert.equal(there.adopt(id, { ...here.shared(id), baseUrl: 'https://elsewhere.example' }).secret, 'none');
  assert.equal(there.adopt('00000000-0000-4000-8000-000000000000', { name: '', baseUrl: 'nope', models: [] }), null);
  assert.equal(there.ids().length, 1);
});

const until = async (what, ready, ms = 15000) => {
  for (const end = Date.now() + ms; ;) { if (await ready()) return; if (Date.now() > end) assert.fail('never: ' + what); await new Promise((r) => setTimeout(r, 100)); }
};

test('three daemons: on, a change shows on both others; one that was off follows when it returns; off, it stays', { timeout: 120000 }, async (t) => {
  const [a, b, c] = await Promise.all([startPeer(t, 'one'), startPeer(t, 'two'), startPeer(t, 'three')]);
  assert.equal((await a.desk('/machines/links/settings', 'POST', { on: true })).status, 409, 'nothing to share with yet');
  for (const other of [b, c]) assert.equal((await linkPeers(a, other)).status, 200);
  const idle = async (m) => (await m.desk('/idle-stop')).body.minutes, choices = (await a.desk('/idle-stop')).body.choices;
  const [first, second, third] = choices.filter((n) => n !== 61);
  const lock = async (m) => (await m.desk('/agent-lock')).body.on, shield = async (m) => (await m.desk('/file-protection')).body.on;

  await a.desk('/idle-stop', 'POST', { minutes: first });
  await a.desk('/machines/links/sync', 'POST', {});
  assert.notEqual(await idle(b), first, 'off: a change stays');

  await a.desk('/machines/links/settings', 'POST', { window: { name: 'Ada', nightly: true } });
  assert.equal((await a.desk('/machines/links/settings', 'POST', { on: true })).body.on, true);
  for (const m of [b, c]) {
    await until('the settings arrive', async () => await idle(m) === first);
    assert.deepEqual((await m.desk('/machines/links/settings')).body, { on: true, window: { name: 'Ada', nightly: true } });
  }
  // The chat list carries the name to the desktop and its phones, not to a linked machine's window.
  const { links } = (await a.desk('/machines/links')).body, window = createPeerChat({ daemonRequest: (_s, method, route, body) => a.desk(route, method, body) });
  const list = await window.request({}, links[0].machineId, 'GET', '/chat');
  assert.equal(list.status, 200); assert.ok(Array.isArray(list.body.conversations)); assert.equal(list.body.name, undefined);
  assert.equal((await b.desk('/chat')).body.name, 'Ada');
  // From one of the others, through the first machine, to the one it has no link with.
  await b.desk('/agent-lock', 'POST', { on: true }); await b.desk('/file-protection', 'POST', { on: false });
  await until('Security on the third', async () => await lock(c) && !await shield(c) && await lock(a));

  // How P9 learns, and the user's rules for every chat, reach machines where nothing was ever written.
  const rules = async (m) => { const { learn, text } = (await m.desk('/work-memory')).body; return learn + ' ' + text; };
  await b.desk('/work-memory', 'POST', { text: 'Be brief.' }); await b.desk('/work-memory', 'POST', { learn: 'mine' });
  for (const m of [a, c]) await until('the rules arrive', async () => await rules(m) === 'mine Be brief.');
  assert.equal(await rules(b), 'mine Be brief.', 'an empty machine emptied it');

  await stopChild(c.child);
  await a.desk('/idle-stop', 'POST', { minutes: second });
  const back = await restartPeer(t, c, 'state-again');
  await until('the one that was off follows', async () => await idle(back) === second);

  await b.desk('/machines/links/settings', 'POST', { on: false });
  await until('off everywhere', async () => !(await a.desk('/machines/links/settings')).body.on && !(await back.desk('/machines/links/settings')).body.on);
  await a.desk('/idle-stop', 'POST', { minutes: third });
  await a.desk('/machines/links/sync', 'POST', {});
  assert.deepEqual([await idle(a), await idle(b), await idle(back)], [third, second, second]);
});
