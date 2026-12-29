// Phase 10 council r1 + r2 (C-H1, N-H1, C-H2, expired approval, C-H4): a desktop action that lands while a ceremony's check is
// still awaiting wins. The verify step is held open on purpose, so each race is deterministic.
import test from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import { mkdtemp } from 'node:fs/promises';
import { openLedger } from '../apps/server/ledger.mjs';
import { authority, stillAuthorized } from '../apps/server/authority.mjs';

const { createAuth } = await import(process.env.P9_AUTH_MODULE ?? '../apps/server/auth.mjs');

async function setup() {
  const dir = await mkdtemp(path.join(process.env.TMPDIR ?? os.tmpdir(), 'p9-auth-'));
  const pending = [], state = {};
  let clock = Date.now();
  const gate = () => new Promise((resolve) => pending.push(resolve));
  // The stub spends the challenge the way the real verifier does, through expectedChallenge, then waits to be released.
  const auth = createAuth({ ledger: openLedger(path.join(dir, 'ledger.db')), rpID: 'p9.localhost', origin: 'http://app.p9.localhost',
    now: () => clock, verify: { registration: gate, authentication: (options) => { options.expectedChallenge(state.challenge); return gate(); } } });
  const db = openLedger(path.join(dir, 'ledger.db')).db;
  const login = async (id) => { state.challenge = (await auth.loginOptions()).options.challenge; return auth.loginVerify({ id }); };
  return { auth, db, login, state, release: (value) => pending.shift()?.(value), releaseLast: (value) => pending.pop()?.(value), advance: (ms) => { clock += ms; } };
}
const tick = () => new Promise((resolve) => setImmediate(resolve));

for (const action of ['revoke', 'lock', 'reset']) {
  test('Phase 10: a ' + action + ' during a login check wins (C-H1)', async () => {
    const { auth, db, login: start, release } = await setup();
    db.prepare("INSERT INTO devices VALUES ('d1', 'phone', 'cred1', ?, 0, 'active', 0)").run(Buffer.from([1]));
    const login = start('cred1');
    await tick();
    if (action === 'reset') auth.reset(); else auth[action]('d1');
    release({ verified: true, authenticationInfo: { newCounter: 1 } });
    const result = await login;
    assert.equal(result.status, 401, JSON.stringify(result));
    assert.notEqual(db.prepare("SELECT state FROM devices WHERE id = 'd1'").get().state, 'active');
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM sessions').get().n, 0);
  });
}

const ok = { verified: true, authenticationInfo: { newCounter: 1 } };
test('Phase 10: an assertion for a challenge issued before a lock cannot unlock the device (N-H1)', async () => {
  const { auth, db, state, release } = await setup();
  db.prepare("INSERT INTO devices VALUES ('d1', 'phone', 'cred1', ?, 0, 'active', 0)").run(Buffer.from([1]));
  state.challenge = (await auth.loginOptions()).options.challenge;
  auth.lock('d1');
  const verify = auth.loginVerify({ id: 'cred1' });
  release(ok);
  assert.equal((await verify).status, 401);
  assert.equal(db.prepare("SELECT state FROM devices WHERE id = 'd1'").get().state, 'locked');
});

test('Phase 10: a stale login cannot finish after a lock and a newer login, nor log the newer one out (N-H1 ABA)', async () => {
  const { auth, db, login, release, releaseLast } = await setup();
  db.prepare("INSERT INTO devices VALUES ('d1', 'phone', 'cred1', ?, 0, 'active', 0)").run(Buffer.from([1]));
  const first = login('cred1');
  await tick();
  auth.lock('d1');
  const second = login('cred1');
  await tick();
  releaseLast(ok);
  const newer = await second;
  assert.equal(newer.status, 200, JSON.stringify(newer));
  release(ok);
  assert.equal((await first).status, 401);
  assert.equal(auth.session(newer.token).status, 0);
});

for (const action of ['reset', 'refuse']) {
  test('Phase 10: a ' + action + ' during an enrollment check adds no device (C-H2)', async () => {
    const { auth, db, release } = await setup();
    const { enrollment } = auth.request({ name: 'phone' });
    auth.approve(enrollment);
    assert.equal((await auth.enrollOptions(enrollment)).status, 200);
    const verify = auth.enrollVerify(enrollment, {});
    await tick();
    if (action === 'reset') auth.reset(); else auth.refuse(enrollment);
    release({ verified: true, registrationInfo: { credential: { id: 'cred2', publicKey: new Uint8Array([1]), counter: 0 } } });
    const result = await verify;
    assert.equal(result.status, 403, JSON.stringify(result));
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM devices').get().n, 0);
  });
}

test('Phase 10: an approval older than 10 minutes cannot finish enrolling', async () => {
  const { auth, db, release, advance } = await setup();
  const { enrollment } = auth.request({ name: 'phone' });
  auth.approve(enrollment);
  assert.equal((await auth.enrollOptions(enrollment)).status, 200);
  advance(11 * 60 * 1000);
  const verify = auth.enrollVerify(enrollment, {});
  release({ verified: true, registrationInfo: { credential: { id: 'cred3', publicKey: new Uint8Array([1]), counter: 0 } } });
  assert.equal((await verify).status, 403);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM devices').get().n, 0);
});

test('Phase 10: an enrollment whose check crosses the 10-minute deadline does not finish', async () => {
  const { auth, db, release, advance } = await setup();
  const { enrollment } = auth.request({ name: 'phone' });
  auth.approve(enrollment);
  assert.equal((await auth.enrollOptions(enrollment)).status, 200);
  const verify = auth.enrollVerify(enrollment, {});
  await tick();
  advance(11 * 60 * 1000);
  release({ verified: true, registrationInfo: { credential: { id: 'cred4', publicKey: new Uint8Array([1]), counter: 0 } } });
  assert.equal((await verify).status, 403);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM devices').get().n, 0);
});

// Review #11 (F1): a phone that waited 9 minutes for the desktop still gets 10 from the approval; an unapproved request lapses at 10.
test('Phase 10: the 10 minutes to finish enrolling count from the approval, not the request', async () => {
  const { auth, db, release, advance } = await setup();
  const late = auth.request({ name: 'phone' }).enrollment;
  advance(9 * 60 * 1000);
  assert.equal(auth.approve(late).status, 200);
  advance(9 * 60 * 1000);
  assert.equal((await auth.enrollOptions(late)).status, 200);
  const verify = auth.enrollVerify(late, {});
  release({ verified: true, registrationInfo: { credential: { id: 'cred5', publicKey: new Uint8Array([1]), counter: 0 } } });
  assert.equal((await verify).status, 201);
  const unapproved = auth.request({ name: 'tablet' }).enrollment;
  advance(11 * 60 * 1000);
  assert.equal(auth.approve(unapproved).status, 404);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM devices').get().n, 1);
});

test('Phase 10: stillAuthorized stops work once the session check fails, and passes on the desktop (C-H4)', () => {
  let live = true;
  authority.run(() => live, () => {
    stillAuthorized();
    live = false;
    assert.throws(stillAuthorized, /session-ended/);
  });
  stillAuthorized();  // no store: a desktop request
});

test('Phase 12: a device revoked before its approval lands cannot approve the waiting agent action (cold-read H1)', async (t) => {
  const { createChat } = await import('../apps/server/chat.mjs');
  const { createLifecycle } = await import('../apps/server/lifecycle.mjs');
  const dir = await mkdtemp(path.join(os.tmpdir(), 'p9-answer-race-'));
  const chat = createChat({ ledger: openLedger(path.join(dir, 'ledger.db')), workspace: dir, adapterOverride: path.join(import.meta.dirname, 'fake-acp-agent.mjs'),
    instance: 'race-' + process.pid, lifecycle: createLifecycle() });
  t.after(() => chat.shutdown());
  const id = (await chat.create({ provider: 'claude' })).conversation;
  assert.equal((await chat.prompt(id, { text: 'permission' })).status, 202);
  let approval, cursor = 0;
  for (let i = 0; i < 40 && !approval; i++) {
    const page = await chat.events(cursor, 1000);
    cursor = page.cursor;
    approval = page.events.find((event) => event.type === 'approval');
  }
  assert.ok(approval, 'approval request');
  const answer = { request: approval.data.request, answer: { optionId: 'allow' } };
  // The session check now fails (revoked after the route's own check): the answer throws and the request stays waiting.
  authority.run(() => false, () => assert.throws(() => chat.answer(id, answer), /session-ended/));
  const after = await chat.events(cursor, 500);
  assert.ok(!after.events.some((event) => event.type === 'answered'), 'answered after revoke');
  assert.equal(chat.answer(id, answer).status, 200);
  console.log('PASS revoked answer: throws session-ended, approval still waiting, desktop answer then 200');
});

test('Release r1: a device revoked while the mode is being set sends no prompt (R1-1)', async (t) => {
  const { createChat } = await import('../apps/server/chat.mjs');
  const { createLifecycle } = await import('../apps/server/lifecycle.mjs');
  const dir = await mkdtemp(path.join(os.tmpdir(), 'p9-prompt-race-'));
  const chat = createChat({ ledger: openLedger(path.join(dir, 'ledger.db')), workspace: dir, adapterOverride: path.join(import.meta.dirname, 'fake-acp-agent.mjs'),
    instance: 'prace-' + process.pid, lifecycle: createLifecycle() });
  t.after(() => chat.shutdown());
  const id = (await chat.create({ provider: 'claude' })).conversation;
  // The first check (before the mode await) passes; every later one fails, as after a revoke during setMode.
  let checks = 0;
  await authority.run(() => ++checks === 1, () => assert.rejects(chat.prompt(id, { text: 'after revoke', mode: 'Plan' }), /session-ended/));
  let events = [], cursor = 0;
  for (let i = 0; i < 5; i++) { const page = await chat.events(cursor, 200); cursor = page.cursor; events = events.concat(page.events); }
  assert.ok(!events.some((event) => event.type === 'turn-end' || event.data?.sessionUpdate === 'agent_message_chunk'), 'the agent got the prompt: ' + JSON.stringify(events.map((e) => e.type)));
  assert.equal((await chat.prompt(id, { text: 'desktop' })).status, 202);
  console.log('PASS revoked during setMode: session-ended, nothing sent, desktop prompt then 202');
});

test('Phase 12: a remote device gets 600 new operation IDs an hour; the desktop and other devices are not limited (cold-read M2)', async () => {
  const { Hono } = await import('hono');
  const { operations } = await import('../apps/server/ledger.mjs');
  const { randomUUID } = await import('node:crypto');
  const ledger = openLedger(':memory:');
  const remote = new Hono().use('*', operations(ledger, (c) => 'device:' + c.req.header('x-dev'))).post('*', (c) => c.json({ ok: true }));
  const desktop = new Hono().use('*', operations(ledger, 'desktop')).post('*', (c) => c.json({ ok: true }));
  const post = (app, dev) => app.request('/x', { method: 'POST', headers: { 'x-p9-op': randomUUID(), 'x-dev': dev }, body: '{}' });
  for (let i = 0; i < 600; i++) assert.equal((await post(remote, 'a')).status, 200);
  const over = await post(remote, 'a');
  assert.equal(over.status, 429);
  assert.equal((await over.json()).error, 'operation-quota');
  assert.equal((await post(remote, 'b')).status, 200);
  // An ID one device used answers nobody else, even for the same request: the stored reply is that device's.
  const id = randomUUID(), again = (dev) => remote.request('/x', { method: 'POST', headers: { 'x-p9-op': id, 'x-dev': dev }, body: '{}' });
  assert.equal((await again('c')).status, 200);
  assert.equal((await again('c')).headers.get('x-p9-replayed'), '1');
  assert.deepEqual([(await again('d')).status, (await (await again('d')).json()).error], [409, 'operation-reused']);
  for (let i = 0; i < 700; i++) assert.equal((await post(desktop)).status, 200);
  console.log('PASS operation quota: device a 600 then 429, device b 200, desktop 700 unlimited');
});

// P2 (v0.1.6): one passkey signs in from more than one browser on the phone (the home-screen app and a Safari tab); a login in one
// must not end the other. A session slides 12 h from its last use, capped at 7 days from its login; lock still ends them all.
test('P2: a second browser\'s login keeps the first signed in; sessions slide to the 7-day cap; a fifth drops the oldest; lock ends all', { timeout: 10000 }, async () => {
  const { auth, db, login, release, advance } = await setup();
  db.prepare("INSERT INTO devices VALUES ('d1', 'phone', 'cred1', ?, 0, 'active', 0)").run(Buffer.from([1]));
  const sign = async () => { const pending = login('cred1'); await tick(); release(ok); return pending; };
  const app = await sign(), tab = await sign();
  assert.equal(auth.session(app.token).status, 0, 'the home-screen app is still signed in after the Safari tab signed in');
  assert.equal(auth.session(tab.token).status, 0);
  // Used every 8 h for 8 days: it stays signed in until the 7-day cap, then ends.
  for (let hours = 8; hours < 7 * 24; hours += 8) { advance(8 * 3600 * 1000); assert.equal(auth.session(app.token).status, 0, 'in use at ' + hours + ' h'); }
  advance(8 * 3600 * 1000);
  assert.equal(auth.session(app.token).status, 401, 'past 7 days from its login it ends');
  // Unused for over 12 h: it ends.
  const idle = await sign();
  advance(13 * 3600 * 1000);
  assert.equal(auth.session(idle.token).status, 401, 'unused for 13 h it ends');
  const kept = [await sign(), await sign(), await sign(), await sign()];
  const fifth = await sign();
  assert.equal(auth.session(kept[0].token).status, 401, 'the oldest of five goes');
  assert.deepEqual([...kept.slice(1), fifth].map((s) => auth.session(s.token).status), [0, 0, 0, 0]);
  auth.lock('d1');
  assert.deepEqual([...kept.slice(1), fifth].map((s) => auth.session(s.token).status), [423, 423, 423, 423]);
  console.log('PASS P2: two browsers stay signed in, sliding to the 7-day cap, four at most, lock ends all');
});

// Sync and login passes between linked machines: what only the machine that receives them can get wrong.
async function linkedSetup() {
  const dir = await mkdtemp(path.join(process.env.TMPDIR ?? os.tmpdir(), 'p9-auth-'));
  const ledger = openLedger(path.join(dir, 'ledger.db')), linked = new Set(['peer']), closed = [];
  let clock = 1_700_000_000_000;
  const auth = createAuth({ ledger, rpID: 'p9.localhost', origin: 'http://app.p9.localhost', now: () => clock, isLinkActive: (id) => linked.has(id) });
  auth.onClose((device) => closed.push(device));
  const id = '11111111-1111-4111-8111-111111111111';
  const record = (over) => ({ id, name: 'phone', credential: 'cred', publicKey: 'AQID', counter: 0, state: 'active', created: clock, updated: clock, rpId: 'p9.localhost', via: null, ...over });
  const pass = () => auth.mintPass({ kind: 'device', deviceId: id, linkId: 'peer', sessionCreated: clock });
  const sync = (over) => { clock += 1000; closed.length = 0; return auth.mergeDevices([record(over)], 'Peer'); };
  return { auth, db: ledger.db, linked, closed, id, record, pass, sync };
}

test('a revoke, lock or unlock synced from a linked machine closes the device\'s open screens here; a newer active record closes nothing', async () => {
  const { auth, closed, id, record, pass, sync } = await linkedSetup();
  sync({});
  const { token } = auth.redeemPass(pass().pass);
  assert.equal(sync({ counter: 1 }), 1);
  assert.deepEqual([closed, auth.session(token).status], [[], 0], 'still active: signed in as before');
  sync({ state: 'locked' });
  assert.deepEqual([closed, auth.session(token).status], [[id], 423], 'locked there');
  auth.mergeDevices([record({ updated: record().updated - 500 })], 'Peer');
  assert.equal(auth.session(token).status, 423, 'a record from before the lock does not undo it');
  sync({ state: 'active' });
  assert.deepEqual([closed, auth.session(token).status], [[id], 401], 'unlocked there: a fresh sign-in here');
  const again = auth.redeemPass(pass().pass);
  assert.equal(auth.session(again.token).status, 0);
  sync({ state: 'revoked' });
  assert.deepEqual([closed, auth.session(again.token).status], [[id], 401], 'revoked there');
});

test('a login pass needs an active link and no lock since it was made; an unlinked machine\'s sessions stay ended when it is linked again', async () => {
  const { auth, linked, closed, pass, sync } = await linkedSetup();
  sync({});
  const before = pass();
  assert.equal(before.status, 200);
  sync({ state: 'locked' });
  sync({ state: 'active' });
  assert.equal(auth.redeemPass(before.pass).status, 401, 'made before the lock');
  const desktop = () => auth.mintPass({ kind: 'desktop', linkId: 'peer' }).pass;
  const late = desktop(), desk = auth.redeemPass(desktop());
  assert.equal(auth.session(desk.token).status, 0);
  linked.delete('peer');
  assert.equal(auth.redeemPass(late).status, 401, 'a pass from before the unlink');
  closed.length = 0;
  auth.revokeLink('peer');
  assert.deepEqual(closed, ['link:peer'], 'its open screens close');
  assert.equal(pass().status, 403, 'no pass for a machine that is not linked');
  linked.add('peer');
  assert.equal(auth.session(desk.token).status, 401, 'linked again: the old session is gone');
  const newer = auth.redeemPass(desktop());
  assert.equal(auth.session(newer.token).status, 0);
  auth.reset();
  assert.equal(auth.session(newer.token).status, 401, 'a reset ends a linked machine\'s session too');
});

test('a malformed device record from a linked machine adds no device', async () => {
  const { auth, db, record } = await linkedSetup();
  const bad = [null, 'text', record({ id: 'short' }), record({ id: 7 }), record({ name: '<b>' }), record({ name: 7 }), record({ credential: '' }), record({ credential: 7 }),
    record({ credential: 'c'.repeat(513) }), record({ publicKey: '' }), record({ publicKey: 7 }), record({ publicKey: 'A'.repeat(4097) }), record({ publicKey: 'A'.repeat(4000) }),
    record({ counter: -1 }), record({ counter: '1' }), record({ state: 'admin' }), record({ created: -1 }), record({ created: '1' })];
  for (const item of bad) assert.equal(auth.mergeDevices([item], 'Peer'), 0, JSON.stringify(item)?.slice(0, 200));
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM devices').get().n, 0);
  assert.equal(auth.mergeDevices([record({ credential: 'c'.repeat(512) })], 'Peer'), 1, 'a sound one at the length limit is added');
});

// The gates themselves, each at its edge.
async function doorSetup() {
  const dir = await mkdtemp(path.join(process.env.TMPDIR ?? os.tmpdir(), 'p9-auth-'));
  const ledger = openLedger(path.join(dir, 'ledger.db')), closed = [], asked = [], changes = [];
  let clock = 1_700_000_000_000, good = true;
  const auth = createAuth({ ledger, rpID: 'p9.localhost', origin: 'http://app.p9.localhost', now: () => clock, onDeviceChange: () => changes.push(1), verify: {
    registration: async (options) => { asked.push(options.requireUserVerification); return { verified: good, registrationInfo: { credential: { id: 'cred' + asked.length, publicKey: new Uint8Array([1]), counter: 0 } } }; },
    authentication: async (options) => { asked.push(options.requireUserVerification); return { verified: good && options.expectedChallenge(options.response.challenge), authenticationInfo: { newCounter: 5 } }; },
  } });
  auth.onClose((device) => closed.push(device));
  for (const n of [1, 2]) ledger.db.prepare("INSERT INTO devices VALUES (?, 'phone', ?, ?, 0, 'active', 0)").run('d' + n, 'key' + n, Buffer.from([1]));
  const challenge = async () => (await auth.loginOptions()).options.challenge;
  return { auth, db: ledger.db, closed, asked, changes, challenge, login: async (id) => auth.loginVerify({ id, challenge: await challenge() }),
    advance: (ms) => { clock += ms; }, fails: () => { good = false; } };
}

test('enrolling: an id nobody approved gets no options and no device while another one is approved; one use per approval; three may wait', async () => {
  const { auth, db, asked } = await doorSetup();
  const devices = () => db.prepare('SELECT COUNT(*) AS n FROM devices').get().n;
  const mine = auth.request({ name: 'mine' }).enrollment, other = auth.request({ name: 'other' }).enrollment;
  auth.approve(mine);
  assert.equal((await auth.enrollOptions(other)).status, 403, 'not approved');
  assert.equal((await auth.enrollOptions('no-such-id')).status, 403, 'unknown');
  assert.equal((await auth.enrollOptions(mine)).status, 200);
  assert.equal((await auth.enrollOptions(mine)).status, 403, 'its options were given out');
  assert.equal((await auth.enrollVerify(other, {})).status, 403, 'not approved');
  assert.equal((await auth.enrollVerify('no-such-id', {})).status, 403, 'unknown');
  assert.equal(devices(), 2);
  assert.equal((await auth.enrollVerify(mine, {})).status, 201);
  assert.equal((await auth.enrollVerify(mine, {})).status, 403, 'used');
  assert.equal(devices(), 3);
  assert.deepEqual(asked, [true], 'the phone must check who holds it');
  const more = [1, 2, 3].map(() => auth.request({ name: 'more' }));
  assert.deepEqual(more.map((m) => m.status), [201, 201, 429], 'three at most wait for an answer');
  auth.refuse(other);
  assert.equal(auth.approve(other).status, 404, 'refused');
  assert.equal(auth.approve(more[0].enrollment).status, 200, 'refusing one leaves the others waiting');
  for (const body of [null, {}, { name: 7 }, { name: '<b>' }, { name: 'x'.repeat(41) }, { name: 'phone', more: 1 }]) assert.equal(auth.request(body).status, 400, JSON.stringify(body));
});

test('signing in: a challenge lasts two minutes, only that device changes, and ten failures in five minutes close the door for everyone', async () => {
  const { auth, db, asked, challenge, login, advance, fails } = await doorSetup();
  const old = await challenge();
  advance(2 * 60 * 1000 + 1);
  assert.equal((await auth.loginVerify({ id: 'key1', challenge: old })).status, 401, 'an old challenge');
  auth.lock('d1'); auth.lock('d2');
  const used = await challenge();
  assert.equal((await auth.loginVerify({ id: 'key1', challenge: used })).status, 200);
  assert.equal((await auth.loginVerify({ id: 'key1', challenge: used })).status, 401, 'a used challenge');
  assert.deepEqual(db.prepare('SELECT id, state, counter FROM devices ORDER BY id').all().map((d) => [d.id, d.state, d.counter]), [['d1', 'active', 5], ['d2', 'locked', 0]]);
  assert.ok(asked.length === 3 && asked.every((v) => v === true), 'the phone must check who holds it');
  fails();
  for (let i = 0; i < 8; i++) assert.equal((await login('key1')).status, 401, 'failure ' + (i + 3));
  assert.equal((await auth.loginOptions()).status, 429);
  assert.equal(auth.request({ name: 'phone' }).status, 429);
  advance(5 * 60 * 1000 + 1);
  assert.equal((await auth.loginOptions()).status, 200, 'open again five minutes later');
});

test('a lock, an unlock and a revoke each close the device\'s open screens, tell the linked machines and are in the device log', async () => {
  const { auth, closed, changes, login } = await doorSetup();
  for (const [act, event] of [[() => auth.lock('d1', 'desktop'), 'locked'], [() => login('key1'), 'unlocked'], [() => auth.revoke('d1'), 'revoked']]) {
    closed.length = changes.length = 0;
    assert.equal((await act()).status, 200);
    assert.deepEqual([closed, changes.length, auth.list().audit[0].event, auth.list().audit[0].device], [['d1'], 1, event, 'd1']);
  }
});
