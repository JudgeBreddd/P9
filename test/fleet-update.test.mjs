// One press updates every linked machine (apps/server/fleet-update.mjs): the approval, the order and what each machine does,
// with machines that link directly to each other and an engine that updates by a word.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { DatabaseSync } from 'node:sqlite';
import { createFleetUpdate } from '../apps/server/fleet-update.mjs';

const NEW = { stable: '0.3.0', nightly: '0.4.0-beta.1' };
// fails: what the engine ends with on this machine instead of the new version. known: the release files it read earlier.
function fleet(specs, time = { now: 1_000_000 }) {
  const all = {}, log = [], released = new Set(['0.3.0', '0.4.0-beta.1']);
  const make = (id) => {
    const m = all[id], programs = m.programs;
    m.update = createFleetUpdate({ db: m.db, self: () => id, version: m.version, nightly: () => m.nightly ?? false, now: () => time.now,
      links: () => Object.keys(all).filter((k) => k !== id).map((k) => ({ machineId: k, name: k, origin: 'https://' + k })),
      ask: async (to, body) => (!all[to].on ? { status: 503, body: { error: 'peer-unreachable' } } : all[to].old ? { status: 401, body: { error: 'login-required' } }
        : (({ status, ...rest }) => ({ status, body: rest }))(all[to].update.answer(structuredClone(body)))),
      spread: () => m.sync(), newest: async () => NEW, published: async (v) => { time.asked = (time.asked ?? 0) + 1; if (m.known) m.known = time.files; return time.offline ? null : released.has(v); }, files: (v) => (m.known ?? time.files)?.[v] ?? null,
      engine: { quiet: () => !m.window, file: () => m.file ?? null, drop: () => { m.doing = null; }, state: (v) => (m.doing?.version === v ? m.doing.state : null),
        start: async (v, pressed) => {
          log.push(id + ' ' + v + (pressed ? ' pressed' : '')); m.starts++;
          if (m.busy) return { error: 'update-running' };
          if (m.checkout) return { state: 'skipped', error: 'local-changes' };
          m.doing = { version: v, state: { state: 'building' } };
        } },
      programs: { ids: ['claude'], newest: async () => '2.1.0', read: async () => (programs.claude ? { version: programs.claude } : { error: 'not-installed' }),
        update: async () => { m.ran = (m.ran ?? 0) + 1; if (!m.stuck) programs.claude = '2.1.0'; return { version: programs.claude }; } } });
  };
  for (const [id, spec] of Object.entries(specs)) {
    const m = all[id] = { on: true, starts: 0, version: '0.2.0', programs: { claude: '2.0.0' }, db: new DatabaseSync(':memory:'), ...spec };
    m.sync = async () => { for (const [k, o] of Object.entries(all)) if (k !== id && m.on && o.on && !o.old && !m.old) { o.update.receive(structuredClone(m.update.send()), id); m.update.receive(structuredClone(o.update.send()), k); } };
    // The engine's end: the new version answers, on the same database, or it says how it ended.
    m.finish = () => { if (m.fails) { m.doing.state = { state: m.fails, error: 'not-healthy' }; return; } m.version = m.doing.version; m.doing = null; make(id); };
    make(id);
  }
  const settle = async (rounds = 6) => { for (let i = 0; i < rounds; i++) { time.now += 1500; for (const m of Object.values(all)) if (m.on) await m.update.tick(); } };
  return { all, log, settle, time };
}
const stateOf = (m, on, product = 'p9') => m.update.view().machines.find((x) => x.id === on).products[product]?.state;

test('one other machine goes first, then the rest together, and the machine that was pressed last', async () => {
  const { all: { a, b, c }, log, settle } = fleet({ a: {}, b: {}, c: {} });
  assert.equal((await a.update.start('p9')).status, 202);
  await settle(); assert.deepEqual(log, ['b 0.3.0']);
  await b.sync(); await settle(); assert.deepEqual(log, ['b 0.3.0'], 'the first passes the approval to nobody');
  b.finish(); await settle(); assert.deepEqual(log, ['b 0.3.0', 'c 0.3.0']);
  c.finish(); await settle(); assert.deepEqual(log, ['b 0.3.0', 'c 0.3.0', 'a 0.3.0 pressed']);
  a.finish(); await settle();
  assert.equal(a.update.view().press.phase, 'done');
  assert.deepEqual([a.version, b.version, c.version], ['0.3.0', '0.3.0', '0.3.0']);
});

test('a first machine that goes back stops the rest, also at a later sync', async () => {
  const { all: { a, b, c }, log, settle } = fleet({ a: {}, b: { fails: 'rolled-back' }, c: {} });
  await a.update.start('p9'); await settle(); b.finish(); await settle();
  assert.deepEqual(a.update.view().press, { phase: 'stopped', first: 'b', error: 'not-healthy', state: 'rolled-back' });
  await a.sync(); await b.sync(); await c.sync(); await settle();
  assert.deepEqual(log, ['b 0.3.0']);
  assert.equal(c.update.view().approved.p9, undefined);
});

test('one failure among the rest stops nobody', async () => {
  const { all: { a, b, c, d }, settle } = fleet({ a: {}, b: {}, c: { fails: 'failed' }, d: {} });
  await a.update.start('p9'); await settle(); b.finish(); await settle(); c.finish(); d.finish(); await settle();
  assert.equal(stateOf(a, 'c'), 'failed'); assert.equal(d.version, '0.3.0'); assert.equal(a.starts, 1);
});

test('a machine that was off catches up at its first sync, with no second press', async () => {
  const { all: { a, b, c }, log, settle } = fleet({ a: {}, b: {}, c: { on: false } });
  await a.update.start('p9'); await settle(); b.finish(); await settle(); a.finish(); await settle();
  assert.equal(c.starts, 0);
  c.on = true; await c.sync(); await settle(); assert.equal(log.at(-1), 'c 0.3.0');
});

test('alone, this machine updates and the others follow', async () => {
  const { all: { a, b }, log, settle } = fleet({ a: {}, b: { on: false } });
  await a.update.start('p9'); await settle(); assert.deepEqual(log, ['a 0.3.0 pressed']);
  a.finish(); b.on = true; await b.sync(); await settle(); assert.equal(b.starts, 1);
});

test('a machine that already has the version is not restarted, and one on Nightly gets Nightly\'s', async () => {
  const { all: { a, b, c }, settle, log } = fleet({ a: {}, b: { version: '0.3.0' }, c: { nightly: true } });
  await a.update.start('p9'); await settle(); assert.deepEqual(log, ['c 0.4.0-beta.1']);
  c.finish(); await settle(); assert.equal(b.starts, 0); assert.equal(a.starts, 1);
});

test('a machine with a window open goes first only when no other can, and Later there passes the turn on', async () => {
  const { all: { a, b, c }, log, settle } = fleet({ a: {}, b: { window: true }, c: {} });
  await a.update.start('p9'); await settle(); assert.deepEqual(log, ['c 0.3.0']);
  const two = fleet({ a: {}, b: { window: true } });
  await two.all.a.update.start('p9'); await two.settle(); two.all.b.doing.state = { state: 'later' }; await two.settle();
  assert.deepEqual(two.log, ['b 0.3.0', 'a 0.3.0 pressed']);
  assert.ok(b && c);
});

test('a question left open for minutes waits for its user, and the others do not wait for it', async () => {
  const one = fleet({ a: {}, b: { window: true } }), { a, b } = one.all;
  await a.update.start('p9'); await one.settle(); b.doing.state = { state: 'asking' }; await one.settle(); assert.equal(a.starts, 0);
  one.time.now += 4 * 60_000; await one.settle(); assert.equal(a.starts, 1);
  const two = fleet({ a: {}, b: {}, c: { window: true } });
  await two.all.a.update.start('p9'); await two.settle(); two.all.b.finish(); await two.settle(); two.all.c.doing.state = { state: 'asking' };
  await two.settle(); assert.equal(two.all.a.starts, 0);
  two.time.now += 4 * 60_000; await two.settle(); assert.equal(two.all.a.starts, 1);
});

test('GitHub not answering is asked again after a while, or at a press; an update already running is waited for', async () => {
  const { all: { a }, settle, time } = fleet({ a: {} });
  time.offline = true; await a.update.start('p9'); await settle(); assert.equal(time.asked, 1);
  await a.update.start('p9'); await settle(); assert.equal(time.asked, 2);
  time.offline = false; a.busy = true; time.now += 2 * 60_000; await settle(); assert.ok(a.starts > 1); assert.notEqual(stateOf(a, 'a'), 'failed');
  a.busy = false; await settle(); a.finish(); assert.equal(a.version, '0.3.0');
});

test('a first machine that never comes back stops the press after a while', async () => {
  const { all: { a, b, c }, settle, time } = fleet({ a: {}, b: {}, c: {} });
  await a.update.start('p9'); await settle(); b.on = false; time.now += 16 * 60_000; await settle(2);
  assert.equal(a.update.view().press.error, 'no-answer'); assert.equal(c.starts, 0);
});

test('the order goes on after the pressed machine itself restarts', async () => {
  const { all: { a, b, c }, settle } = fleet({ a: {}, b: {}, c: {} });
  await a.update.start('p9'); await settle();
  a.doing = { version: '0.2.0' }; a.finish(); // the same version again, on the same database
  b.finish(); await settle(); assert.equal(c.starts, 1);
});

test('a P9 from before this is named, not asked again and again to update', async () => {
  const { all: { a }, settle } = fleet({ a: {}, b: { old: true } });
  await a.update.start('p9'); await settle();
  assert.equal(a.update.view().machines[1].old, true); assert.equal(a.starts, 1);
});

test('a checkout with local changes is skipped and says why', async () => {
  const { all: { a, b, c }, settle } = fleet({ a: {}, b: {}, c: { checkout: true } });
  await a.update.start('p9'); await settle(); b.finish(); await settle();
  assert.deepEqual((({ state, error }) => ({ state, error }))(a.update.view().machines[2].products.p9), { state: 'skipped', error: 'local-changes' });
  assert.equal(c.starts, 1); assert.equal(a.starts, 1);
});

test('an agent program updates on every machine at once; one without it is left alone, one that did not move says so', async () => {
  const { all: { a, b, c, d }, settle } = fleet({ a: {}, b: { programs: {} }, c: { stuck: true }, d: { on: false } });
  await a.update.start('claude'); await settle(); await a.sync(); await settle();
  assert.equal(a.programs.claude, '2.1.0'); assert.equal(b.ran, undefined); assert.equal(c.ran, 1, 'tried once, not at every round');
  await a.sync(); await a.update.refresh();
  assert.equal(stateOf(a, 'b', 'claude'), 'not-installed'); assert.equal(stateOf(a, 'c', 'claude'), 'failed');
  d.on = true; await a.sync(); await settle(); assert.equal(d.programs.claude, '2.1.0');
  assert.equal(a.starts, 0, 'P9 itself was not pressed');
});

test('a link can approve a published release and nothing more', async () => {
  const { all: { b }, settle } = fleet({ a: {}, b: {} });
  const row = (more) => ({ product: 'p9', stable: '0.3.0', nightly: null, at: 5, by: 'a', ...more });
  for (const body of [{ command: 'x' }, { first: row(), url: 'x' }, { first: row({ product: 'claude' }) }, [], null, 'x']) assert.equal(b.update.answer(body).status, 400);
  for (const bad of [{ stable: '../../x' }, { stable: 'https://x' }, { stable: null }, { stable: '0.4.0-beta.1' }, { product: '__proto__' }, { at: 9e15 }, { by: '<b>' }]) assert.equal(b.update.receive({ rows: [row(bad)] }, 'a'), 0);
  b.update.receive({ rows: [row({ stable: '9.9.9' })] }, 'a'); await settle();
  assert.equal(b.starts, 0); assert.equal(stateOf(b, 'b'), 'failed', 'a tag with no release is not fetched');
  b.update.receive({ rows: [row({ stable: '0.1.0', at: 6 })] }, 'a'); await settle(); assert.equal(b.starts, 0, 'never an older one');
  b.update.receive({ here: { p9: { state: '<img>', version: 'x' }, claude: { state: 'failed', error: 'No Such/Code', version: '2.0.0', extra: 1 } } }, 'a');
  assert.deepEqual(b.update.view().machines[1].products, { claude: { state: 'failed', version: '2.0.0', behind: false } });
});

// The release's own files say which machines it is for.
const NO_MAC = ['windows-x64', 'windows-arm64', 'linux-x64'], ONE_CHIP = [...NO_MAC, 'mac-arm64'];
const files = (stable, nightly = null) => ({ now: 1_000_000, files: { '0.3.0': stable, '0.4.0-beta.1': nightly } });
const seen = (m, id) => { const { behind, none } = m.update.view({ p9: NEW }).machines.find((x) => x.id === id).products.p9; return { behind, none }; };

test('a release with no Mac file: a Mac is not started, not counted, never first, and the others go on', async () => {
  const { all: { a, b, c, d }, log, settle } = fleet({ a: { file: 'none' }, b: { window: true, file: 'mac-arm64' }, c: { window: true, file: 'windows-x64' }, d: { file: 'none' } }, files(NO_MAC));
  await a.update.refresh();
  assert.deepEqual(seen(a, 'b'), { behind: false, none: { version: '0.3.0', other: false } });
  assert.deepEqual([seen(a, 'a').behind, seen(a, 'c').behind, seen(a, 'd').behind], [true, true, true], 'a checkout builds itself and needs no file');
  await a.update.start('p9'); await settle(); assert.deepEqual(log, ['d 0.3.0']);
  d.finish(); await settle(); c.finish(); await settle(); a.finish(); await settle();
  assert.deepEqual(log, ['d 0.3.0', 'c 0.3.0', 'a 0.3.0 pressed']);
  assert.equal(a.update.view().press.phase, 'done'); assert.equal(stateOf(b, 'b'), 'current'); assert.equal(b.update.busy(), false, 'it does not keep asking GitHub');
});

test('a release with one Mac chip is for that chip only', async () => {
  const { all: { a, b, c }, log, settle } = fleet({ a: { file: 'none' }, b: { window: true, file: 'mac-x64' }, c: { window: true, file: 'mac-arm64' } }, files(ONE_CHIP));
  await a.update.refresh();
  assert.deepEqual(seen(a, 'b'), { behind: false, none: { version: '0.3.0', other: true } }); assert.equal(seen(a, 'c').behind, true);
  await a.update.start('p9'); await settle(); assert.deepEqual(log, ['c 0.3.0']); assert.ok(b);
});

test('a Mac as the only other machine: this one updates, and the Mac gets the next release that has its file', async () => {
  const time = files(NO_MAC), { all: { a, b }, log, settle } = fleet({ a: { file: 'none' }, b: { window: true, file: 'mac-arm64', nightly: true } }, time);
  time.files['0.4.0-beta.1'] = NO_MAC;
  await a.update.start('p9'); await settle(); assert.deepEqual(log, ['a 0.3.0 pressed']); a.finish(); await settle();
  assert.equal(a.update.view().press.phase, 'done'); assert.equal(b.starts, 0);
  time.files['0.4.0-beta.1'] = ONE_CHIP; await a.update.refresh();
  assert.deepEqual(seen(a, 'b'), { behind: true, none: undefined });
  await a.update.start('p9'); await settle(); assert.equal(log.at(-1), 'b 0.4.0-beta.1');
});

test('a file added to a release later is found at the next press, with one more look at GitHub', async () => {
  const time = files(ONE_CHIP), { all: { a, b, c }, settle } = fleet({ a: { file: 'none' }, b: { file: 'mac-arm64', known: { '0.3.0': NO_MAC } }, c: { file: 'mac-x64', version: '0.3.0' } }, time);
  await a.update.start('p9'); await settle(); assert.equal(b.starts, 1); assert.ok(c);
  const still = files(NO_MAC), two = fleet({ a: { file: 'none' }, b: { file: 'mac-arm64', known: { '0.3.0': NO_MAC } } }, still);
  two.all.b.update.receive({ rows: [{ product: 'p9', stable: '0.3.0', nightly: null, at: 5, by: 'a' }] }, 'a'); await two.settle();
  assert.equal(still.asked, 1, 'asked once for an approval'); assert.equal(two.all.b.update.busy(), false); assert.equal(two.all.b.starts, 0);
});

test('pressed on a Mac with no file: the others update and the Mac has nothing to do', async () => {
  const { all: { a, b }, log, settle } = fleet({ a: { file: 'mac-arm64' }, b: { file: 'none' } }, files(NO_MAC));
  await a.update.start('p9'); await settle(); b.finish(); await settle();
  assert.deepEqual(log, ['b 0.3.0']); assert.equal(a.update.view().press.phase, 'done');
});

test('a question already open for an older version ends when the newer one has no file here', async () => {
  const time = files(ONE_CHIP), { all: { a, b }, settle } = fleet({ a: { file: 'none' }, b: { window: true, file: 'mac-arm64' } }, time);
  await a.update.start('p9'); await settle(); b.doing.state = { state: 'later' };
  time.files['0.3.0'] = NO_MAC; await settle(); assert.equal(b.doing, null); assert.equal(stateOf(b, 'b'), 'current');
});

test('a first machine that finds no file for it proves nothing: another goes first', async () => {
  const time = files(NO_MAC), { all: { a, b, c }, log, settle } = fleet({ a: { file: 'none' }, b: { file: 'mac-arm64' }, c: { window: true, file: 'windows-x64' } }, time);
  time.files = {}; await a.update.start('p9'); await settle(1); // GitHub's files are not known where it was pressed
  time.files = { '0.3.0': NO_MAC }; b.doing = null; await settle();
  assert.equal(log.at(-1), 'c 0.3.0'); assert.equal(a.update.view().press.phase, 'first'); assert.equal(a.starts, 0);
});

test('files GitHub did not name are unknown, not missing', async () => {
  const { all: { a, b }, log, settle } = fleet({ a: {}, b: { file: 'mac-arm64' } }, files(null));
  await a.update.refresh(); assert.deepEqual(seen(a, 'b'), { behind: true, none: undefined });
  await a.update.start('p9'); await settle(); assert.deepEqual(log, ['b 0.3.0']);
});

test('a first machine whose download fails stops the rest; one on an older P9 is passed over only where the release lacks files', async () => {
  const run = async (b, kinds, error = 'download-failed') => {
    const f = fleet({ a: { file: 'none' }, b: { window: true, ...b }, c: { window: true } }, files(kinds)), { all } = f;
    await all.a.update.start('p9'); await f.settle(); assert.deepEqual(f.log, ['b 0.3.0']);
    all.b.doing.state = { state: 'failed', error }; await f.settle();
    return { press: all.a.update.view().press, c: all.c.starts };
  };
  const ALL = [...ONE_CHIP, 'mac-x64'];
  assert.deepEqual(await run({ file: 'windows-x64' }, NO_MAC), { press: { phase: 'stopped', first: 'b', error: 'download-failed', state: 'failed' }, c: 0 });
  assert.equal((await run({}, ALL)).press.phase, 'stopped');
  assert.equal((await run({}, null)).press.phase, 'stopped');
  assert.equal((await run({}, NO_MAC, 'install-not-finished')).press.phase, 'stopped');
  for (const error of ['download-failed', 'not-offered']) assert.deepEqual(await run({}, NO_MAC, error), { press: { phase: 'first', first: 'c' }, c: 1 });
});

test('a machine that says which file it needs goes first before one whose P9 cannot say', async () => {
  const { all: { a }, log, settle } = fleet({ a: { file: 'none' }, b: { window: true }, c: { window: true, file: 'windows-x64' } }, files(NO_MAC));
  await a.update.start('p9'); await settle(); assert.deepEqual(log, ['c 0.3.0']);
});
