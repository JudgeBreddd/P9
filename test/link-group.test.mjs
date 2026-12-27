// One approval links a machine with every machine in the group, and one removal takes it off all of them (link-group.mjs).
// Several machines in one process, joined by a stand-in network that can turn one off.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { createMachineLinks } from '../apps/server/machine-links.mjs';

const HASH = (text) => createHash('sha256').update(text).digest('hex');
const until = async (what, check) => {
  for (const end = Date.now() + 5000; Date.now() < end; await new Promise((r) => setTimeout(r, 5))) if (check()) return;
  assert.fail('waited for: ' + what);
};
const quiet = () => new Promise((r) => setTimeout(r, 60));

function network() {
  const machines = {}, wire = [];
  const net = {
    wire, ...machines,
    add(name, { old = false, skew = 0 } = {}) {
      const db = new DatabaseSync(':memory:'), me = { id: randomUUID(), name }, origin = `https://${name.toLowerCase()}.tail1234.ts.net`;
      const m = { name, id: me.id, origin, db, off: false, old };
      m.start = () => { m.links = createMachineLinks({ db, machine: { read: () => me }, remote: { origin }, now: () => Date.now() + skew, fetch: (url, init) => send(m, url, init) }); };
      m.start();
      m.peers = () => m.links.list().links.map((l) => l.name).sort().join('');
      m.row = (other) => db.prepare('SELECT * FROM machine_links WHERE machine_id = ?').get(other.id);
      return machines[name] = m;
    },
    // Every pair of these holds a link with a token each way that the other side knows.
    linked: (...all) => all.every((x) => all.every((y) => x === y || (x.row(y)?.state === 'active' && HASH(x.row(y).outbound_token) === y.row(x)?.inbound_hash))),
    async pair(asker, owner, joins = []) {
      const asked = await asker.links.startRequest(owner.origin);
      assert.equal(asked.status, 201);
      assert.equal(owner.links.approveRequest(asked.requestId, 'desktop', joins.map((m) => m.id)).status, 200);
      return asker.links.finishRequest(asked.requestId, 'desktop');
    },
  };
  async function send(from, url, init) {
    const { origin, pathname } = new URL(url), to = Object.values(machines).find((m) => m.origin === origin), body = JSON.parse(init.body ?? '{}');
    if (!to || to.off || from.off) throw new Error('offline');
    await new Promise((r) => setImmediate(r));
    const links = to.links, peer = links.authenticatePeer(init.headers.authorization), done = pathname.match(/^\/machines\/link\/([^/]+)\/complete$/);
    if (to.old) { if (pathname === '/machines/link' && Object.keys(body).length > 4) return Response.json({ error: 'request-refused' }, { status: 400 }); delete body.group; }
    const { status, ...answer } = pathname === '/machines/link' ? links.receiveRequest(body) : done ? links.completeRequest(done[1], body)
      : !peer ? { status: 401, error: 'unauthorized' } : pathname === '/machines/sync' ? links.receiveSync(peer, body)
        : pathname === '/machines/unlink' ? links.receiveUnlink(peer) : links.receiveAnswer(peer, body);
    if (to.old) { delete answer.group; delete answer.removed; }
    wire.push({ from: from.name, to: to.name, pathname, body, answer, status });
    // held: the next sync answer from that machine waits for its promise.
    if (net.held?.to === to.name && pathname === '/machines/sync') { const { until: free } = net.held; net.held = null; await free; }
    return Response.json(answer, { status });
  }
  return net;
}
// A, B and C, all linked with each other, and N, linked with nobody.
async function group() {
  const net = network(), [a, b, c, n] = ['A', 'B', 'C', 'N'].map((name) => net.add(name));
  await net.pair(b, a); await net.pair(c, a, [b]);
  await until('A, B and C are linked', () => net.linked(a, b, c));
  await quiet();
  return { net, a, b, c, n };
}
// What A tells B to expect, put there by hand, for the requests that must be refused.
function expect(a, b, n, secret = 'secret') {
  b.links.group.receive(b.row(a), { expect: [{ id: n.id, origin: n.origin, level: 'tasks', marks: [], hash: HASH(secret) }] });
  return { machineId: n.id, name: n.name, origin: n.origin, claimHash: HASH(secret), introducedBy: a.id };
}

test('one approval links a fourth machine with all three, and the one in the middle never sees the tokens', async () => {
  const { net, a, b, c, n } = await group();
  const from = net.wire.length;
  assert.equal((await net.pair(n, a, [b, c])).status, 200);
  await until('all four are linked', () => net.linked(a, b, c, n));
  await until('nothing waits any more', () => !a.links.groupView().joining.length);
  assert.deepEqual(a.links.groupView().gaps, []);
  const passed = JSON.stringify(net.wire.slice(from).filter((m) => [m.from, m.to].includes('A')));
  const kept = JSON.stringify(a.db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all().map(({ name }) => a.db.prepare(`SELECT * FROM "${name}"`).all()));
  for (const other of [b, c]) {
    for (const token of [n.row(other).outbound_token, other.row(n).outbound_token]) for (const seen of [passed, kept]) assert.ok(!seen.includes(token) && !seen.includes(HASH(token)));
    assert.equal(other.row(n).introduced_by, a.id);
    assert.equal(other.links.list().requests.length, 0, 'nobody is asked again');
  }
});

test('a machine that was off during the add is linked once it is back', async () => {
  const { net, a, b, c, n } = await group();
  b.off = true;
  await net.pair(n, a, [b, c]);
  await until('the others are linked', () => net.linked(a, c, n));
  a.links.group.tick(); await quiet();
  assert.deepEqual(a.links.groupView().joining.map((j) => [j.b === b.id, j.why, j.late[0] === b.id]), [[true, 'offline', true]]);
  assert.equal(b.row(n), undefined);
  // P9 restarted on all of them meanwhile: claim secrets are gone, the introduction is not.
  for (const m of [a, n]) m.start();
  b.off = false;
  await b.links.broadcastSync();
  a.links.group.tick();
  await until('all four are linked', () => net.linked(a, b, c, n));
});

test('an introduction with a wrong id, address or claim hash, used twice, or from an unlinked machine is refused', async () => {
  const { net, a, b, n } = await group();
  const right = expect(a, b, n);
  for (const wrong of [{ machineId: randomUUID() }, { origin: 'https://else.tail1234.ts.net' }, { claimHash: HASH('other') }, { introducedBy: randomUUID() }, { more: 1 }]) {
    assert.deepEqual([b.links.receiveRequest({ ...right, ...wrong }).status, b.links.list().requests.length], [403, 0], JSON.stringify(Object.keys(wrong)));
  }
  const first = b.links.receiveRequest(right);
  assert.equal(first.status, 201);
  assert.equal(b.links.receiveRequest(right).status, 403, 'once');
  expect(a, b, n);
  assert.equal(b.links.receiveRequest(right).status, 403, 'the same hash again does not arm it');
  assert.equal(b.links.completeRequest(first.requestId, { claimSecret: 'wrong', tokenForPeer: 'x'.repeat(43) }).status, 403);
  // Approved, but the introducer is unlinked before the finish.
  await b.links.removeLink(a.id, 'desktop');
  assert.equal(b.links.completeRequest(first.requestId, { claimSecret: 'secret', tokenForPeer: 'x'.repeat(43) }).status, 404);
  assert.equal(b.row(n), undefined);

  const two = await group(), late = expect(two.a, two.b, two.n);
  await two.b.links.removeLink(two.a.id, 'desktop');
  assert.equal(two.b.links.receiveRequest(late).status, 403, 'from a machine unlinked since');
  assert.equal(two.b.row(two.n), undefined);
  assert.ok(net);
});

test('an introduction to another tailnet is not taken', async () => {
  const { a, b, n } = await group();
  n.origin = 'https://n.tail9999.ts.net';
  assert.equal(b.links.receiveRequest(expect(a, b, n)).status, 403);
});

test('a removal reaches a machine that was off, and beats an older introduction', async () => {
  const { net, a, b, c, n } = await group();
  await net.pair(n, a, [b, c]);
  await until('all four are linked', () => net.linked(a, b, c, n));
  await quiet();
  b.off = true;
  assert.equal((await a.links.group.remove(n.id, [], 'desktop')).status, 200);
  await until('gone from A and C', () => a.peers() === 'BC' && c.peers() === 'AB');
  assert.equal(b.peers(), 'ACN');
  b.off = false;
  await b.links.broadcastSync();
  await until('gone from B', () => b.peers() === 'AC');
  await until('and N has nobody', () => n.peers() === '');
  assert.equal(b.links.receiveRequest(expect(a, b, n, 'older')).status, 403, 'made before the removal');
  assert.equal(b.row(n).state, 'unlinked');
  assert.deepEqual([a, b, c].flatMap((m) => m.links.groupView().gaps), []);
  // Adding it again is a new approval, and works everywhere.
  await net.pair(n, a, [b, c]);
  await until('all four are linked again', () => net.linked(a, b, c, n));
  await quiet();
  assert.ok(net.linked(a, b, c, n), 'the old removal does not end the new link');
});

test('refused links nothing, and Only link with links that pair and nothing more', async () => {
  const { net, a, b, c, n } = await group();
  const asked = await n.links.startRequest(a.origin);
  assert.equal(a.links.refuseRequest(asked.requestId, 'desktop').status, 200);
  assert.equal((await n.links.finishRequest(asked.requestId, 'desktop')).status, 404);
  await quiet();
  assert.deepEqual([a, b, c, n].map((m) => m.peers()), ['BC', 'AC', 'AB', '']);

  await net.pair(n, a);
  for (const m of [a, b, c, n]) await m.links.broadcastSync();
  await quiet();
  assert.deepEqual([a, b, c, n].map((m) => m.peers()), ['BCN', 'AC', 'AB', 'A']);
  assert.deepEqual(a.links.groupView().gaps.map((pair) => pair.map((m) => m.name).sort().join('')).sort(), ['BN', 'CN']);
  // Link them, from A for one pair and from N itself for the other.
  assert.equal((await a.links.group.connect(n.id, [b.id])).status, 200);
  await until('N and B are linked', () => net.linked(n, b));
  assert.equal((await n.links.group.connect(n.id, [c.id])).status, 200);
  await until('all four are linked', () => net.linked(a, b, c, n));
});

test('the request shows on a linked machine, and the first answer from any of them counts', async () => {
  const { net, a, b, c, n } = await group();
  const asked = await n.links.startRequest(a.origin);
  await until('B shows it', () => b.links.groupView().asks.length === 1);
  const [ask] = b.links.groupView().asks;
  assert.deepEqual([ask.name, ask.code, ask.on], ['N', asked.code, a.id]);
  assert.equal((await b.links.answerRequest(ask.id, 'approve', 'desktop', [b.id, c.id])).status, 200);
  assert.equal((await c.links.answerRequest(ask.id, 'refuse', 'desktop')).status, 404);
  assert.equal((await n.links.finishRequest(asked.requestId, 'desktop')).status, 200);
  await until('all four are linked', () => net.linked(a, b, c, n));
});

test('two groups become one, and Read on the introducer is Read on the others', async () => {
  const net = network(), [a, b, n, m] = ['A', 'B', 'N', 'M'].map((name) => net.add(name));
  await net.pair(b, a); await net.pair(m, n); await quiet();
  a.links.setLevel(b.id, 'read'); b.links.setLevel(a.id, 'full');
  await net.pair(n, a, [b, m]);
  await until('all four are linked', () => net.linked(a, b, n, m));
  assert.equal(n.links.levelOf(b.id), 'read');
  assert.equal(b.links.levelOf(n.id), 'tasks');
});

test('a machine kept at Read brings another in at Read, whatever level it asks for', async () => {
  const { net, a, b, c, n } = await group();
  b.links.setLevel(a.id, 'read');
  await net.pair(n, a, [b, c]);
  await until('all four are linked', () => net.linked(a, b, c, n));
  assert.deepEqual([b, c].map((m) => m.links.levelOf(n.id)), ['read', 'tasks']);
});

test('a P9 from before this is linked alone, is named as old, and nothing links by itself', async () => {
  const net = network(), [a, b, n] = [net.add('A'), net.add('B', { old: true }), net.add('N')];
  await net.pair(a, b);
  await net.pair(n, a, [b]);
  await quiet();
  assert.deepEqual([a.peers(), b.peers(), n.peers()], ['BN', 'A', 'A']);
  assert.deepEqual(a.links.groupView().joining.map((j) => [j.why, j.late[0] === b.id]), [['old', true]]);
  // Links from before the update: only the gap shows.
  const two = network(), [x, y, z] = ['X', 'Y', 'Z'].map((name) => two.add(name));
  await two.pair(y, x); await two.pair(z, x);
  for (const each of [x, y, z]) { await each.links.broadcastSync(); each.links.group.tick(); }
  await quiet();
  assert.deepEqual([x.peers(), y.peers(), z.peers(), x.links.groupView().gaps.length], ['YZ', 'X', 'X', 1]);
  // A pair unlinked on purpose is no gap.
  await two.pair(z, y); await y.links.removeLink(z.id, 'desktop');
  for (const each of [x, y, z]) await each.links.broadcastSync();
  await quiet();
  assert.deepEqual([x, y, z].flatMap((each) => each.links.groupView().gaps), []);
});

// What A says to B in a sync, put there by hand.
const says = (a, b, body) => b.links.group.receive(b.row(a), body);
// A removal as a sync carries it, and the ones a machine holds of another.
const pressed = (id, order = 1, more = {}) => ({ id, marks: [{ mark: randomUUID(), order, ...more }] });
const marksOn = (m, id) => JSON.parse(m.db.prepare('SELECT marks FROM link_removed WHERE machine_id = ?').get(id)?.marks ?? '[]');
const later = () => Math.floor(Date.now() / 1000) + 500; // as high as an order goes

test('made-up removals from one machine never crowd out a real one, nor push out one that is real', async () => {
  const { net, a, b, c, n } = await group();
  await net.pair(n, a, [b, c]);
  await until('all four are linked', () => net.linked(a, b, c, n));
  await quiet();
  for (let i = 0; i < 5; i++) says(n, b, { removed: Array.from({ length: 64 }, () => pressed(randomUUID())) });
  assert.ok(b.db.prepare('SELECT count(*) AS n FROM link_removed').get().n <= 20, 'few are kept');
  for (const order of [1e15, 0, -1, 1.5, '1', null]) says(n, b, { removed: [pressed(c.id, order), { id: c.id, marks: 'x' }, { id: c.id, marks: [null, { mark: 'x', order: 1 }] }] });
  assert.deepEqual([marksOn(b, c.id), b.row(c).state], [[], 'active'], 'one that cannot be real is not kept and ends nothing');
  await quiet();
  const from = net.wire.length;
  assert.equal((await b.links.group.remove(n.id, [], 'desktop')).status, 200);
  await until('gone everywhere', () => ![a, b, c].some((m) => m.row(n)?.state === 'active'));
  for (const { body, answer } of net.wire.slice(from)) for (const said of [body.group, answer.group]) if (said) assert.ok(said.removed.length <= 64);
  // More real removals than one message holds: the newest are the ones that go out.
  for (let i = 0; i < 70; i++) {
    const old = randomUUID();
    b.db.prepare("INSERT INTO machine_links (machine_id, name, state, created, updated) VALUES (?, 'old', 'unlinked', 1, 1)").run(old);
    b.db.prepare('INSERT INTO link_removed (machine_id, marks, at) VALUES (?, ?, ?)').run(old, JSON.stringify([{ mark: randomUUID(), order: 1, kept: [] }]), i);
  }
  const sent = b.links.group.removals();
  assert.deepEqual([sent.length, sent.some((r) => r.id === n.id)], [64, true]);
});

test('removals with orders as high as they go end a link once, and a later removal still counts', async () => {
  const { net, a, b, c, n } = await group();
  await net.pair(n, a);
  for (let i = 0; i < 50; i++) says(n, a, { removed: [pressed(c.id, later())] });
  await until('C is off both', () => [a, b].every((m) => m.row(c).state === 'unlinked'));
  await a.links.group.remove(n.id, [], 'desktop');
  await net.pair(c, a, [b]);
  await until('C is back on both', () => net.linked(a, b, c));
  for (let i = 0; i < 4; i++) { for (const m of [a, b, c]) await m.links.broadcastSync(); await quiet(); }
  assert.ok(net.linked(a, b, c), 'an old removal does not end the new link');
  await new Promise((r) => setTimeout(r, 1100));
  await b.links.group.remove(c.id, [], 'desktop');
  await until('C is off both again', () => [a, b].every((m) => m.row(c).state === 'unlinked'));
});

test('a removal pressed on a machine that was off and behind still reaches everyone', async () => {
  const { net, a, b, c, n } = await group();
  await net.pair(n, a, [b, c]);
  await until('all four are linked', () => net.linked(a, b, c, n));
  await quiet();
  c.off = true;
  await a.links.group.remove(n.id, [], 'desktop');
  await until('N is off A and B', () => [a, b].every((m) => m.row(n).state === 'unlinked'));
  await net.pair(n, a, [b]);
  await until('N is back on A and B', () => net.linked(a, b, n));
  assert.equal((await c.links.group.remove(n.id, [], 'desktop')).status, 200);
  c.off = false;
  await c.links.broadcastSync();
  await until('N is off all three', () => [a, b, c].every((m) => m.row(n).state === 'unlinked'));
  // Linked again afterwards, it stays: nothing is owed any more.
  await quiet(); await c.links.broadcastSync(); await quiet();
  await net.pair(n, a, [b]);
  await until('linked again', () => net.linked(a, b, n));
  for (let i = 0; i < 3; i++) { for (const m of [a, b, c]) await m.links.broadcastSync(); await quiet(); }
  assert.ok(net.linked(a, b, n));
});

test('with clocks that differ, a removal with a high order ends no link made after it', async () => {
  const net = network(), [a, b, n, x] = [['A', 3_600_000], ['B', 0], ['N', 0], ['X', 0]].map(([name, skew]) => net.add(name, { skew }));
  await net.pair(b, a); await net.pair(n, a);
  says(n, a, { removed: [pressed(x.id, later() + 3600)] });
  await a.links.group.remove(n.id, [], 'desktop');
  await b.links.broadcastSync(); await quiet();
  await net.pair(x, b);
  for (let i = 0; i < 3; i++) { await new Promise((r) => setTimeout(r, 1050)); await a.links.broadcastSync(); await quiet(); }
  assert.ok(net.linked(b, x));
});

test('what was unlinked on purpose is remembered after a restart, so approving it again works', async () => {
  const { net, a, b, c, n } = await group();
  await net.pair(n, a, [b]);
  await until('N and B are linked', () => net.linked(a, b, n));
  await b.links.removeLink(n.id, 'desktop');
  await b.links.broadcastSync(); await quiet();
  b.off = true;
  a.start(); // P9 restarted there, and B has not been heard since
  assert.equal((await a.links.group.connect(n.id, [b.id])).status, 200);
  b.off = false;
  await b.links.broadcastSync(); a.links.group.tick();
  await until('linked again', () => net.linked(n, b));
  assert.ok(c);
});

test('one introducer cannot fill the database with introductions that were used', async () => {
  const { a, b, n } = await group();
  const statuses = [];
  for (let i = 0; i < 80; i++) statuses.push(b.links.receiveRequest(expect(a, b, n, 'secret ' + i)).status);
  assert.deepEqual([statuses.filter((s) => s === 201).length <= 64, statuses.at(-1)], [true, 429]);
  const kept = b.db.prepare("SELECT count(*) AS n FROM link_requests WHERE joins = 'introduced'");
  b.db.exec("UPDATE link_requests SET state = 'used', created = 1 WHERE joins = 'introduced'");
  b.links.list();
  assert.equal(kept.get().n, 0);
});

test('one machine introduces at most 16 different ones a day, however they end', async () => {
  const { a, b, n } = await group();
  const statuses = [];
  for (let i = 0; i < 20; i++) {
    statuses.push(b.links.receiveRequest(expect(a, b, { ...n, id: randomUUID() }, 'secret ' + i)).status);
    b.db.exec('DELETE FROM link_expected'); // as when the introducer stops naming it, or unlinks and links again
  }
  assert.equal(statuses.filter((s) => s === 201).length, 15); // A introduced C to B in the setup: that is the 16th
});

test('a removal heard while linking ends the link made before it', async () => {
  const { net, a, b, c, n } = await group();
  await net.pair(n, a);
  b.off = true;
  await a.links.group.remove(c.id, [], 'desktop');
  await until('C is off A', () => a.row(c).state === 'unlinked');
  assert.equal(b.row(c).state, 'active');
  // B hears of it in the answer to a request of its own, not in a sync.
  b.links.group.learn(a.id, a.links.group.removals());
  await until('and off B', () => b.row(c).state === 'unlinked');
});

test('an approval given on a machine kept at Read links at Read, names that machine, and ends when it is removed', async () => {
  const { net, a, b, n } = await group();
  a.links.setLevel(b.id, 'read');
  const ask = async () => {
    const asked = await n.links.startRequest(a.origin);
    await until('B shows it', () => b.links.groupView().asks.some((r) => r.id === asked.requestId));
    assert.equal((await b.links.answerRequest(asked.requestId, 'approve', 'desktop')).status, 200);
    return asked.requestId;
  };
  assert.equal((await n.links.finishRequest(await ask(), 'desktop')).status, 200);
  assert.deepEqual([a.links.levelOf(n.id), a.row(n).introduced_by], ['read', b.id]);
  await a.links.removeLink(n.id, 'desktop');
  const id = await ask();
  await a.links.group.remove(b.id, [], 'desktop');
  await net.pair(b, a); // linked again within the ten minutes: the old approval stays dead
  assert.notEqual((await n.links.finishRequest(id, 'desktop')).status, 200);
  assert.equal(a.row(n).state, 'unlinked');
});

test('what a machine says after it was unlinked counts for nothing', async () => {
  const { a, b, c, n } = await group();
  const row = b.row(a);
  await b.links.removeLink(a.id, 'desktop');
  b.links.group.receive(row, { removed: [pressed(c.id)], expect: [{ id: n.id, origin: n.origin, level: 'tasks', marks: [], hash: HASH('late') }] });
  await quiet();
  assert.equal(b.row(c).state, 'active');
  assert.deepEqual(marksOn(b, c.id), []);
  assert.equal(b.db.prepare('SELECT count(*) AS n FROM link_expected').get().n, 0);
});

test('an answer that comes after the link was made again does not end the new link', async () => {
  const { net, a, b } = await group();
  let free; net.held = { to: 'A', until: new Promise((r) => { free = r; }) };
  const late = b.links.broadcastSync(); // on its way with the old token
  a.links.receiveUnlink(a.row(b)); b.links.receiveUnlink(b.row(a));
  await until('A refused the old token', () => !net.held);
  await net.pair(b, a);
  assert.ok(net.linked(a, b));
  free(); await late; await quiet();
  assert.ok(net.linked(a, b));
});

test('a pair unlinked on purpose stays so when an introducer that was off comes back, until it is approved again', async () => {
  for (const end of ['b', 'n']) {
    const all = await group(), { net, a, b, n } = all;
    b.off = true;
    await net.pair(n, a, [b]);
    await until('A holds the pair', () => a.links.groupView().joining.length === 1);
    a.off = true; b.off = false;
    await net.pair(n, b);
    const other = end === 'b' ? n : b;
    await all[end].links.removeLink(other.id, 'desktop');
    a.off = false;
    for (let i = 0; i < 3; i++) { for (const m of [a, b, n]) { await m.links.broadcastSync(); m.links.group.tick(); } await quiet(); }
    assert.deepEqual([b.row(n).state, n.row(b).state], ['unlinked', 'unlinked'], 'unlinked on ' + end);
    assert.equal(a.links.groupView().joining.length, 0);
    assert.equal((await a.links.group.connect(n.id, [b.id])).status, 200);
    await until('linked once it is asked for', () => net.linked(n, b));
  }
});

test('one introducer cannot hold another one up, nor fill the list, and what nobody names any more runs out', async () => {
  const { a, b, c, n } = await group();
  expect(a, b, n, 'mine');
  says(c, b, { expect: Array.from({ length: 40 }, () => ({ id: randomUUID(), origin: 'https://x.tail1234.ts.net', level: 'tasks', marks: [], hash: HASH('x') })) });
  says(c, b, { expect: [{ id: n.id, origin: n.origin, level: 'tasks', marks: [], hash: HASH('theirs') }], join: [{ id: n.id, origin: n.origin, level: 'tasks', marks: [], ready: null }] });
  says(a, b, { join: [{ id: n.id, origin: n.origin, level: 'tasks', marks: [], ready: null }] });
  assert.equal(b.db.prepare('SELECT count(*) AS n FROM link_expected WHERE by = ?').get(c.id).n, 16);
  for (const by of [a, c]) assert.equal(b.links.group.send(b.row(by)).claims.length, 1, 'a claim for each introducer');
  assert.equal(b.links.groupView().joining.length, 1, 'one line for the pair');
  const ask = { machineId: n.id, name: n.name, origin: n.origin, claimHash: HASH('mine'), introducedBy: a.id };
  b.db.prepare('UPDATE link_expected SET at = at - ?').run(11 * 60_000);
  assert.equal(b.links.receiveRequest(ask).status, 403);
  says(c, b, {});
  assert.equal(b.db.prepare('SELECT count(*) AS n FROM link_expected WHERE used = 0').get().n, 0);
});

test('a machine unlinked meanwhile is no longer asked for', async () => {
  const { a, b, c } = await group();
  const far = randomUUID();
  says(a, b, { members: [{ id: far, name: 'Far' }] });
  await b.links.group.connect(b.id, [far]);
  assert.deepEqual(b.links.group.send(b.row(a)).wants, [{ id: far, marks: [] }]);
  b.links.group.forget(far);
  assert.deepEqual(b.links.group.send(b.row(a)).wants, []);
  assert.ok(c);
});

test('a removal from before the approval does not end a link the card named, on any side, and a later one does', async () => {
  const net = network(), [a, b, c, n] = ['A', 'B', 'C', 'N'].map((name) => net.add(name));
  await net.pair(b, a); await net.pair(c, a, [b]);
  await until('A, B and C are linked', () => net.linked(a, b, c));
  await quiet();
  b.off = true; // B does not hear of it, and is still owed it when C is approved again
  await a.links.group.remove(c.id, [], 'desktop');
  await quiet();
  await net.pair(n, c); // N never heard of that removal
  n.links.setLevel(c.id, 'full');
  assert.equal((await net.pair(n, a, [b, c])).status, 200);
  assert.equal(n.row(c)?.state, 'active', 'the link the card promised stays');
  await until('A, C and N are linked', () => net.linked(a, c, n));
  b.off = false;
  await b.links.broadcastSync(); a.links.group.tick(); n.links.group.tick();
  await until('all four are linked', () => net.linked(a, b, c, n));
  for (let i = 0; i < 3; i++) { for (const m of [a, b, c, n]) await m.links.broadcastSync(); await quiet(); }
  assert.ok(net.linked(a, b, c, n), 'nothing ends one later');
  assert.equal(n.links.levelOf(c.id), 'full', 'a link neither the removal nor the approval made is left as it is');
  await b.links.group.remove(c.id, [], 'desktop');
  await until('C is off all of them', () => [a, b, n].every((m) => m.row(c).state === 'unlinked'));
  await quiet();
  assert.ok(net.linked(a, b, n));
  assert.deepEqual([a, b, n].map((m) => m.row(c).state), ['unlinked', 'unlinked', 'unlinked']);
});

test('nor does one that the new machine kept', async () => {
  const { net, a, b, c, n } = await group();
  await net.pair(n, b);
  await n.links.group.remove(b.id, [], 'desktop');
  await until('N and B are apart', () => b.row(n).state === 'unlinked');
  await quiet(); // a removal in the same millisecond as the request counts as one pressed after it
  assert.equal((await net.pair(n, a, [b, c])).status, 200);
  await until('all four are linked', () => net.linked(a, b, c, n));
  for (let i = 0; i < 3; i++) { for (const m of [a, b, c, n]) await m.links.broadcastSync(); await quiet(); }
  assert.ok(net.linked(a, b, c, n));
});

test('a removal pressed on a machine that was off still wins over an approval it had not heard of', async () => {
  const { net, a, b, c, n } = await group();
  await a.links.group.remove(b.id, [], 'desktop');
  await until('B is off both', () => [a, c].every((m) => m.row(b).state === 'unlinked'));
  await net.pair(b, a, [c]);
  await until('and back', () => net.linked(a, b, c));
  await quiet();
  c.off = true;
  await net.pair(n, a, [b, c]);
  await until('N joined the two that are on', () => net.linked(a, b, n));
  await c.links.group.remove(b.id, [], 'desktop');
  c.off = false;
  await c.links.broadcastSync();
  await until('B is off all of them', () => [a, c, n].every((m) => m.row(b)?.state === 'unlinked'));
});

test('Link them asks once, not without pause, while the third machine is off', async () => {
  const net = network(), [a, b, n] = ['A', 'B', 'N'].map((name) => net.add(name));
  await net.pair(b, a); await net.pair(n, a);
  for (const m of [a, b, n]) await m.links.broadcastSync();
  await quiet();
  b.off = true;
  const from = net.wire.length;
  assert.equal((await n.links.group.connect(n.id, [b.id])).status, 200);
  await new Promise((r) => setTimeout(r, 200));
  const calls = net.wire.length - from;
  assert.ok(calls <= 6, calls + ' calls in 200 ms');
  b.off = false;
  await b.links.broadcastSync(); n.links.group.tick(); a.links.group.tick();
  await until('linked once it is back', () => net.linked(n, b));
});

test('a request shown on another machine carries the list of the one that was asked', async () => {
  const net = network(), [a, c, d, n] = ['A', 'C', 'D', 'N'].map((name) => net.add(name));
  await net.pair(c, a); await net.pair(d, c); // in pairs: A and D are not linked
  for (const m of [a, c, d]) await m.links.broadcastSync();
  await quiet();
  await n.links.startRequest(a.origin);
  await until('C shows it', () => c.links.groupView().asks.length === 1);
  assert.deepEqual(c.links.groupView().asks[0].linked, [], 'A is linked with C alone, so D is not among them');
});

test('more newer removals than one message holds do not hold back one a machine is owed', async () => {
  const { a, b, c } = await group();
  b.off = true;
  await a.links.group.remove(c.id, [], 'desktop');
  for (let i = 0; i < 70; i++) {
    const id = randomUUID();
    a.db.prepare("INSERT INTO machine_links (machine_id, name, state, created, updated) VALUES (?, 'x', 'unlinked', 1, 1)").run(id);
    a.db.prepare('INSERT INTO link_removed (machine_id, marks, at) VALUES (?, ?, ?)').run(id, JSON.stringify([{ mark: randomUUID(), order: 1, kept: [] }]), Date.now() + 1000 + i);
  }
  assert.ok(a.links.group.send(a.row(b)).removed.some((r) => r.id === c.id));
  b.off = false;
  await b.links.broadcastSync();
  await until('C is off B', () => b.row(c).state === 'unlinked');
});

test('one machine brings in at most 16 others a day, whichever way they come', async () => {
  const { net, a, b, n } = await group();
  const put = b.db.prepare("INSERT INTO machine_links (machine_id, name, state, created, updated, introduced_by) VALUES (?, 'x', 'unlinked', ?, 1, ?)");
  for (let i = 0; i < 15; i++) put.run(randomUUID(), Date.now(), a.id); // C is the 16th
  // Asked for by the other one,
  const first = b.links.receiveRequest(expect(a, b, n));
  assert.equal(first.status, 201);
  assert.equal(b.links.completeRequest(first.requestId, { claimSecret: 'secret', tokenForPeer: 'x'.repeat(43) }).status, 404);
  // approved on it,
  const asked = await n.links.startRequest(b.origin);
  await until('A shows it', () => a.links.groupView().asks.length === 1);
  assert.equal((await a.links.answerRequest(asked.requestId, 'approve', 'desktop')).status, 200);
  assert.equal((await n.links.finishRequest(asked.requestId, 'desktop')).status, 404);
  // or asked for from here.
  const from = net.wire.length;
  assert.equal((await b.links.startRequest(n.origin, { claimSecret: 'own', by: a.id, id: n.id, level: 'tasks' })).status, 429);
  assert.equal(net.wire.length, from, 'nobody is asked');
  assert.equal(b.row(n), undefined);
  // Another one's introductions, and the owner's own approval, still link.
  assert.equal((await net.pair(n, b)).status, 200);
});

test('a link made since the removal is left alone by a later approval: its level, and its place with machines the card did not name', async () => {
  const net = network(), [a, b, c, d, n] = ['A', 'B', 'C', 'D', 'N'].map((name) => net.add(name));
  await net.pair(b, a); await net.pair(c, a, [b]);
  await until('A, B and C are linked', () => net.linked(a, b, c));
  await net.pair(d, c, [b]);
  await until('A and D each have B and C', () => net.linked(a, b, c) && net.linked(d, b, c));
  await quiet();
  await b.links.group.remove(c.id, [], 'desktop');
  await until('C is off all of them', () => [a, b, d].every((m) => m.row(c)?.state === 'unlinked'));
  await net.pair(c, b); await net.pair(d, c); await net.pair(c, a);
  for (const m of [a, b, c, d]) await m.links.broadcastSync();
  await quiet();
  a.links.setLevel(c.id, 'full'); b.links.setLevel(c.id, 'full'); d.links.setLevel(c.id, 'full');
  assert.equal(a.row(d)?.state === 'active', false, 'A and D are not linked, so D is not on the card');
  assert.equal((await net.pair(n, a, [b, c])).status, 200);
  await until('N joined', () => net.linked(n, a, b, c));
  for (let i = 0; i < 3; i++) { for (const m of [a, b, c, d, n]) await m.links.broadcastSync(); await quiet(); }
  assert.deepEqual([a, b, d].map((m) => [m.row(c).state, m.links.levelOf(c.id)]), [a, b, d].map(() => ['active', 'full']));
});

test('a removal pressed between the approval and the finish wins, on the machine that was asked and on the new one', async () => {
  for (const onNew of [false, true]) {
    const { net, a, b, c, n } = await group();
    if (onNew) { await net.pair(n, c); await quiet(); }
    b.off = true;
    const asked = await n.links.startRequest(a.origin);
    assert.equal(a.links.approveRequest(asked.requestId, 'desktop', [b.id, c.id]).status, 200);
    await (onNew ? n : a).links.group.remove(c.id, [], 'desktop');
    assert.deepEqual(await n.links.finishRequest(asked.requestId, 'desktop').then((r) => [r.status, r.error]), [404, 'removed-meanwhile']);
    assert.equal(n.links.outcome(asked.requestId), 'removed-meanwhile');
    assert.deepEqual(a.db.prepare('SELECT state FROM link_requests WHERE id = ?').get(asked.requestId).state, 'refused', 'the machine that was asked waits no longer');
    assert.notEqual(n.row(a)?.state, 'active');
    b.off = false;
    for (let i = 0; i < 3; i++) { for (const m of [a, b, c, n]) await m.links.broadcastSync(); await quiet(); }
    assert.notEqual(n.row(c)?.state, 'active');
    if (!onNew) assert.deepEqual([a, b].map((m) => m.row(c).state), ['unlinked', 'unlinked']);
    // Asked and approved again, it links with the ones the card names now.
    assert.equal((await net.pair(n, a, [b])).status, 200);
    await until('N is linked with A and B', () => net.linked(n, a, b));
    await quiet();
    assert.notEqual(n.row(c)?.state, 'active');
  }
});

const rounds = async (...all) => { for (let i = 0; i < 4; i++) { for (const m of all) { await m.links.broadcastSync(); m.links.group.tick(); } await quiet(); } };

test('a machine that hears the removal before the approval, from one that was off too, is linked again', async () => {
  const net = network(), [a, b, c, d] = ['A', 'B', 'C', 'D'].map((name) => net.add(name));
  await net.pair(b, a); await net.pair(c, a, [b]);
  await until('A, B and C are linked', () => net.linked(a, b, c));
  await net.pair(d, a, [b, c]);
  await until('all four are linked', () => net.linked(a, b, c, d));
  await quiet();
  b.off = true;
  await a.links.group.remove(c.id, [], 'desktop');
  await until('D heard it', () => d.row(c).state === 'unlinked');
  d.off = true;
  assert.equal((await net.pair(c, a, [b, d])).status, 200);
  await quiet();
  a.off = true; b.off = false; d.off = false;
  await rounds(d, b);
  assert.equal(b.row(c).state, 'unlinked', 'B heard the removal from D');
  a.off = false;
  await rounds(a, b, c, d);
  await until('all four are linked again', () => net.linked(a, b, c, d));
  await until('nothing waits', () => !a.links.groupView().joining.length);
});

test('Only link with ends no other link: not on the new machine, not in the group that was asked', async () => {
  const net = network(), [a, c, n] = ['A', 'C', 'N'].map((name) => net.add(name));
  await net.pair(c, a);
  await a.links.group.remove(c.id, [], 'desktop');
  await net.pair(n, c);
  n.links.setLevel(c.id, 'full');
  assert.equal((await net.pair(n, a)).status, 200);
  await rounds(a, n, c);
  assert.ok(net.linked(n, c) && net.linked(n, a));
  assert.equal(n.links.levelOf(c.id), 'full');
  assert.notEqual(a.row(c)?.state, 'active', 'and it links no more than was asked');

  const two = network(), [A, B, D, N] = ['A', 'B', 'D', 'N'].map((name) => two.add(name));
  await two.pair(N, B);
  await N.links.group.remove(B.id, [], 'desktop');
  await two.pair(B, A); await two.pair(D, A, [B]);
  await until('A, B and D are linked', () => two.linked(A, B, D));
  await quiet();
  A.links.setLevel(B.id, 'full'); D.links.setLevel(B.id, 'full');
  assert.equal((await two.pair(N, A)).status, 200);
  await rounds(A, B, D, N);
  assert.ok(two.linked(A, B, D));
  assert.deepEqual([A, D].map((m) => m.links.levelOf(B.id)), ['full', 'full']);
  // Link them works although N holds the higher number, and a removal pressed later reaches N.
  assert.equal((await A.links.group.connect(N.id, [B.id])).status, 200);
  await until('N and B are linked', () => two.linked(N, B));
  await rounds(A, B, D, N);
  assert.ok(two.linked(A, B, D) && two.linked(A, B, N));
  await A.links.group.remove(B.id, [], 'desktop');
  await rounds(A, D, N);
  assert.deepEqual([A, D, N].map((m) => m.row(B).state), ['unlinked', 'unlinked', 'unlinked']);
});

test('a machine removed on the new one while the approval waits stays off it, also when only the approval names it', async () => {
  const { net, a, b, c, n } = await group();
  const asked = await n.links.startRequest(a.origin);
  await net.pair(n, c);
  await n.links.group.remove(c.id, [], 'desktop');
  assert.equal(a.links.approveRequest(asked.requestId, 'desktop', [b.id, c.id]).status, 200);
  assert.deepEqual(await n.links.finishRequest(asked.requestId, 'desktop').then((r) => [r.status, r.error]), [404, 'removed-meanwhile']);
  await until('A ended its half at once', () => a.row(n)?.state === 'unlinked');
  await rounds(a, b, c, n);
  assert.deepEqual([a, b, c].filter((m) => n.row(m)?.state === 'active'), []);
  assert.ok(net.linked(a, b, c));
});

test('an approval\'s names go before older ones when a removal carries as many as it can', async () => {
  const { a, b, c, n } = await group();
  await a.links.group.remove(c.id, [], 'desktop');
  a.db.prepare('UPDATE link_removed SET marks = ? WHERE machine_id = ?').run(JSON.stringify([{ mark: randomUUID(), order: 1, kept: Array.from({ length: 32 }, () => randomUUID()) }]), c.id);
  a.links.group.lift([a.id, b.id, c.id, n.id]);
  const [{ kept }] = a.links.group.removals().find((r) => r.id === c.id).marks;
  assert.deepEqual([kept.length, ...kept.slice(0, 4)], [32, a.id, b.id, c.id, n.id]);
});

test('a removal pressed two links away from an older one reaches every machine', async () => {
  for (const wait of [false, true]) {
    const net = network(), [a, c, d, n] = ['A', 'C', 'D', 'N'].map((name) => net.add(name));
    await net.pair(d, n); await net.pair(c, n, [d]);
    await until('C, D and N are linked', () => net.linked(c, d, n));
    await net.pair(c, a);
    await a.links.group.remove(c.id, [], 'desktop'); await quiet();
    await net.pair(c, a);
    d.off = !wait; // off: it has not heard the older one
    await net.pair(n, a);
    await rounds(a, c, n, ...(wait ? [d] : []));
    assert.ok(net.linked(a, c, n));
    await d.links.group.remove(c.id, [], 'desktop');
    d.off = false;
    await rounds(a, c, d, n);
    assert.deepEqual([a, d, n].map((m) => m.row(c).state), ['unlinked', 'unlinked', 'unlinked'], 'heard: ' + wait);
    await net.pair(c, a);
    await rounds(a, c, d, n);
    assert.ok(net.linked(a, c), 'and it ends the new link no more');
  }
});

test('Link them ends no link a third machine has', async () => {
  const net = network(), [a, c, d, n] = ['A', 'C', 'D', 'N'].map((name) => net.add(name));
  await net.pair(c, a); await net.pair(c, d); await net.pair(n, d);
  d.links.setLevel(c.id, 'full');
  await a.links.group.remove(c.id, [], 'desktop'); await quiet();
  await net.pair(c, a);
  await net.pair(n, a);
  assert.equal((await a.links.group.connect(n.id, [c.id])).status, 200);
  await rounds(a, c, d, n);
  assert.ok(net.linked(c, d) && net.linked(n, c) && net.linked(a, c) && net.linked(a, n));
  assert.equal(d.links.levelOf(c.id), 'full');
});

test('a removal a machine that was off had yet to hear reaches it when the two are unlinked and linked again', async () => {
  const { net, a, b, c } = await group();
  b.off = true;
  await a.links.group.remove(c.id, [], 'desktop');
  await a.links.removeLink(b.id, 'desktop');
  b.off = false;
  await b.links.broadcastSync();
  assert.deepEqual([b.row(a).state, b.row(c).state], ['unlinked', 'active']);
  await net.pair(b, a);
  await rounds(a, b, c);
  assert.deepEqual([b.row(a).state, b.row(c).state], ['active', 'unlinked']);
});

test('a machine that was off hears a removal although it heard of it first from one that is new', async () => {
  const { net, a, b, c, n } = await group();
  await net.pair(n, b);
  await quiet();
  b.off = true;
  await a.links.group.remove(c.id, [], 'desktop');
  await until('C is off A', () => a.row(c).state === 'unlinked');
  await net.pair(n, a);
  a.off = true; b.off = false;
  await n.links.broadcastSync(); await quiet();
  assert.deepEqual([b.row(c).state, marksOn(b, c.id)], ['active', []], 'what a new one heard at its own link is not passed on');
  a.off = false;
  await rounds(a, b, n);
  assert.equal(b.row(c).state, 'unlinked');
});

test('a removal pressed while two others are being linked, when one of them holds an older one, ends their links too', async () => {
  const net = network(), [a, b, c, d] = ['A', 'B', 'C', 'D'].map((name) => net.add(name));
  await net.pair(b, c); await net.pair(d, a); await net.pair(a, c); await quiet();
  await b.links.group.remove(c.id, [], 'desktop'); await quiet();
  await net.pair(c, b); await quiet();
  await net.pair(d, b, [c]);
  await a.links.group.remove(c.id, [], 'desktop');
  await rounds(a, b, c, d);
  assert.equal(c.peers(), '');
});

test('a machine that is linked again does not take its own old removal for a new one, which would refuse the next approval', async () => {
  for (const asks of [true, false]) {
    const net = network(), [b, c] = ['B', 'C'].map((name) => net.add(name));
    await net.pair(c, b);
    await b.links.group.remove(c.id, [], 'desktop'); await quiet();
    const since = Date.now();
    assert.equal((await (asks ? net.pair(c, b) : net.pair(b, c))).status, 200);
    await rounds(b, c);
    assert.equal(c.links.group.removedSince([c.id], since), false);
    assert.ok(net.linked(b, c));
  }
});

test('two machines that were removed and are added back one after the other stay linked, whichever way each asks', async () => {
  for (const [first, last] of [[0, 0], [0, 1], [1, 0], [1, 1]]) {
    const { net, a, b, c } = await group();
    await b.links.group.remove(c.id, [], 'desktop'); await quiet();
    await b.links.group.remove(a.id, [], 'desktop'); await quiet();
    assert.equal((await (first ? net.pair(b, a) : net.pair(a, b))).status, 200); await quiet();
    assert.equal((await (last ? net.pair(a, c) : net.pair(c, a, [b]))).status, 200);
    await rounds(a, b, c);
    assert.ok(net.linked(a, c) && net.linked(a, b), `${first} ${last}`);
    if (!last) assert.ok(net.linked(b, c));
    // Back on B first, C then asks A.
    const other = await group();
    await other.b.links.group.remove(other.c.id, [], 'desktop'); await quiet();
    await other.b.links.group.remove(other.a.id, [], 'desktop'); await quiet();
    await other.net.pair(...(first ? [other.b, other.c] : [other.c, other.b])); await quiet();
    await other.net.pair(...(last ? [other.a, other.c] : [other.c, other.a])); await quiet();
    await rounds(other.a, other.b, other.c);
    assert.ok(other.net.linked(other.a, other.c) && other.net.linked(other.b, other.c), `C first ${first} ${last}`);
  }
});

test('a removal passes a machine in the middle that holds another one of the same machine', async () => {
  const net = network(), [a, b, c, d] = ['A', 'B', 'C', 'D'].map((name) => net.add(name));
  await net.pair(b, a); await net.pair(d, b); await net.pair(c, a); await net.pair(c, d); await quiet();
  d.off = true;
  await a.links.group.remove(c.id, [], 'desktop'); await quiet();
  await net.pair(c, a); await quiet();
  await d.links.group.remove(c.id, [], 'desktop');
  d.off = false;
  await rounds(a, b, c, d);
  assert.deepEqual([a.row(c).state, d.row(c).state], ['unlinked', 'unlinked']);
});

test('Full does not survive a removal, also when a machine that was off hears of it first from one that is new', async () => {
  const { net, a, b, c, n } = await group();
  await net.pair(n, b);
  b.links.setLevel(c.id, 'full');
  b.off = true;
  await a.links.group.remove(c.id, [], 'desktop'); await quiet();
  await net.pair(c, a, [b]); await net.pair(n, a);
  a.off = true; b.off = false;
  await n.links.broadcastSync(); await quiet();
  a.off = false;
  await rounds(a, b, c, n);
  assert.ok(net.linked(a, b, c));
  assert.equal(b.links.levelOf(c.id), 'tasks');
});

test('a removal pressed on a machine that was off through many others still reaches everyone', async () => {
  const { net, a, b, c } = await group();
  b.off = true;
  await a.links.group.remove(c.id, [], 'desktop'); await quiet();
  a.db.prepare('UPDATE link_removed SET marks = ? WHERE machine_id = ?').run(JSON.stringify([9, 8, 7, 6, 5, 4, 3, 2].map((order) => ({ mark: randomUUID(), order, kept: [] }))), c.id);
  await net.pair(c, a); await quiet();
  await b.links.group.remove(c.id, [], 'desktop');
  b.off = false;
  await rounds(a, b, c);
  assert.deepEqual([a.row(c).state, b.row(c).state, marksOn(a, c.id).length], ['unlinked', 'unlinked', 8]);
  await net.pair(c, a, [b]);
  await rounds(a, b, c);
  assert.ok(net.linked(a, b, c), 'and an approval after it holds');
});

test('a removal only noted at a first link takes the names a later approval gives it', async () => {
  const net = network(), [a, b, c, d] = ['A', 'B', 'C', 'D'].map((name) => net.add(name));
  await net.pair(b, a); await net.pair(b, d); await net.pair(c, d); await quiet();
  await a.links.group.remove(b.id, [], 'desktop'); await quiet();
  await net.pair(d, a); await quiet();
  assert.ok(net.linked(b, d));
  const [{ mark }] = marksOn(a, b.id);
  await net.pair(b, a, [d]);
  await rounds(a, b, d);
  says(c, d, { removed: [{ id: b.id, marks: [{ mark, order: 1 }] }] }); // C has it from before that approval
  await rounds(a, b, d);
  assert.ok(net.linked(a, b, d));
});

test('a machine added back on one that only noted its removal stays linked with one that was off', async () => {
  const net = network(), [a, b, c, d] = ['A', 'B', 'C', 'D'].map((name) => net.add(name));
  await net.pair(a, d); await net.pair(c, d, [a]);
  await until('A, C and D are linked', () => net.linked(a, c, d));
  await quiet();
  a.off = true;
  await d.links.group.remove(c.id, [], 'desktop'); await quiet();
  await net.pair(b, d, [a]); await quiet();
  await net.pair(c, b, [d, a]);
  await rounds(b, c, d);
  a.off = false;
  await rounds(a, b, c, d);
  await until('all four are linked', () => net.linked(a, b, c, d));
  await until('nothing waits', () => !b.links.groupView().joining.length);
});

test('a removal beats an older introduction that comes through a machine that only noted it', async () => {
  const net = network(), [a, c, d, n] = ['A', 'C', 'D', 'N'].map((name) => net.add(name));
  await net.pair(c, a); await net.pair(d, a, [c]);
  await until('A, C and D are linked', () => net.linked(a, c, d));
  await quiet();
  c.off = true;
  await net.pair(n, a, [c]); await quiet();
  a.off = true; c.off = false;
  await d.links.group.remove(c.id, [], 'desktop'); await quiet();
  await net.pair(n, d); await quiet();
  d.off = true; a.off = false;
  await rounds(a, c, n);
  d.off = false;
  await rounds(d, a, c, n);
  assert.deepEqual([a, d, n].map((m) => m.row(c)?.state === 'active'), [false, false, false]);
});

test('an introducer names no removal it only noted, so its older introduction loses where that one is known', async () => {
  const net = network(), [a, b, n, x] = ['A', 'B', 'N', 'X'].map((name) => net.add(name));
  await net.pair(b, a); await net.pair(x, a, [b]);
  await until('A, B and X are linked', () => net.linked(a, b, x));
  await b.links.removeLink(x.id, 'desktop');
  await net.pair(x, n); await net.pair(b, n); await quiet();
  b.off = true;
  await n.links.group.connect(x.id, [b.id]); await quiet();
  await a.links.group.remove(x.id, [], 'desktop'); await quiet();
  await net.pair(n, a); await quiet();
  const [{ mark }] = marksOn(a, x.id), said = n.links.group.send(n.row(b)).expect.find((t) => t.id === x.id);
  assert.ok(marksOn(n, x.id).some((m) => m.mark === mark), 'N noted it');
  assert.ok(said?.hash && !said.marks.includes(mark));
  says(a, b, { removed: [{ id: x.id, marks: [{ mark, order: 1 }] }] });
  says(n, b, { expect: [said] });
  assert.equal(b.db.prepare('SELECT count(*) AS n FROM link_expected WHERE by = ?').get(n.id).n, 0);
});

test('an introduction still waiting ends when a removal is heard that names its introducer and not both ends', async () => {
  const { a, b, c, n, net } = await group();
  await net.pair(n, a); await quiet();
  c.off = true;
  await a.links.group.connect(n.id, [c.id, b.id]);
  c.off = true; await quiet();
  const waits = () => a.links.groupView().joining.filter((j) => [j.a, j.b].includes(c.id)).length;
  assert.equal(waits(), 1);
  says(b, a, { removed: [pressed(c.id, 1, { kept: [a.id, b.id, c.id] })] });
  assert.deepEqual([a.row(c).state, waits()], ['active', 0]);
});

test('a removal behind eight newer ones of the same machine is pressed again, also when the one in the middle has it off', async () => {
  const net = network(), [a, b, c, d] = ['A', 'B', 'C', 'D'].map((name) => net.add(name));
  await net.pair(b, a); await net.pair(d, b); await net.pair(c, a); await net.pair(c, d); await quiet();
  d.off = true;
  await a.links.group.remove(c.id, [], 'desktop'); await quiet();
  a.db.prepare('UPDATE link_removed SET marks = ? WHERE machine_id = ?').run(JSON.stringify([9, 8, 7, 6, 5, 4, 3, 2].map((order) => ({ mark: randomUUID(), order, kept: [] }))), c.id);
  await rounds(a, b);
  await net.pair(c, a);
  await rounds(a, b, c);
  await d.links.group.remove(c.id, [], 'desktop');
  d.off = false;
  await rounds(a, b, c, d);
  assert.deepEqual([a.row(c).state, d.row(c).state], ['unlinked', 'unlinked']);
});

test('a removal that finds no room is answered with the ones that fill it, however many others there are', async () => {
  const { a, b, c } = await group();
  const full = (id, order) => ({ id, marks: Array.from({ length: 8 }, () => ({ mark: randomUUID(), order, kept: [b.id, ...Array.from({ length: 31 }, () => randomUUID())] })) });
  says(a, b, { removed: [full(c.id, 5)] });
  for (let i = 0; i < 12; i++) {
    const other = randomUUID();
    b.db.prepare("INSERT INTO machine_links (machine_id, name, state, created, updated) VALUES (?, 'old', 'unlinked', 1, 1)").run(other);
    b.db.prepare('INSERT INTO link_removed (machine_id, marks, at) VALUES (?, ?, ?)').run(other, JSON.stringify(full(other, 5).marks), Date.now() + 1000 + i);
  }
  const sends = () => b.links.group.send(b.row(a)).removed.some((r) => r.id === c.id);
  assert.equal(sends(), false, 'cut off at the size a message may have');
  says(a, b, { removed: [pressed(c.id, 1)] });
  assert.equal(sends(), true);
});

test('a pair with a machine the new one never got linked with stops waiting when its introducer ends', async () => {
  for (const how of ['the introducer is removed', 'the introducer stops']) {
    const net = network(), [a, b, c, d] = ['A', 'B', 'C', 'D'].map((name) => net.add(name));
    await net.pair(d, c); await net.pair(a, b); await quiet();
    c.off = true;
    await net.pair(a, d, [b, c]); await quiet();
    const blank = () => a.links.groupView().joining.filter((j) => j.names.includes(null)).length;
    const waits = () => a.db.prepare('SELECT count(*) AS n FROM link_joins').get().n;
    assert.ok(waits() > 0, 'B waits for C');
    if (how === 'the introducer is removed') await a.links.removeLink(d.id, 'desktop');
    else {
      await d.links.group.remove(c.id, [], 'desktop');
      for (const t of [0, 11 * 60_000]) { const real = Date.now; Date.now = () => real() + t; try { await rounds(a, b, d); } finally { Date.now = real; } }
    }
    await quiet();
    assert.deepEqual([how, waits(), blank()], [how, 0, 0]);
  }
});

test('a removal still goes along when large ones before it fill the message', async () => {
  const { a, b, c } = await group();
  const big = () => Array.from({ length: 8 }, () => ({ mark: randomUUID(), order: 5, kept: Array.from({ length: 32 }, () => randomUUID()) }));
  await a.links.group.remove(c.id, [], 'desktop'); await quiet();
  for (let i = 0; i < 12; i++) {
    const other = randomUUID();
    a.db.prepare("INSERT INTO machine_links (machine_id, name, state, created, updated) VALUES (?, 'old', 'unlinked', 1, 1)").run(other);
    a.db.prepare('INSERT INTO link_removed (machine_id, marks, at) VALUES (?, ?, ?)').run(other, JSON.stringify(big()), Date.now() + 1000 + i);
  }
  const { removed } = a.links.group.send(a.row(b));
  assert.ok(removed.length < 13 && JSON.stringify(removed).length < 110_000, 'the large ones are cut');
  assert.ok(removed.some((r) => r.id === c.id));
});

test('Only unlink ends what that machine was approved for and has not finished', async () => {
  const net = network(), [a, n] = ['A', 'N'].map((name) => net.add(name));
  const ask = async () => { const r = await n.links.startRequest(a.origin); assert.equal(r.status, 201); assert.equal(a.links.approveRequest(r.requestId, 'desktop', []).status, 200); return r.requestId; };
  const first = await ask(), second = await ask();
  assert.equal((await n.links.finishRequest(first, 'desktop')).status, 200);
  await a.links.removeLink(n.id, 'desktop'); await quiet();
  assert.notEqual((await n.links.finishRequest(second, 'desktop')).status, 200);
  assert.notEqual(a.row(n).state, 'active');
});

test('a malformed answer does not stop what came with it', async () => {
  const { a, b, c } = await group();
  assert.doesNotThrow(() => says(b, a, { got: [{ id: c.id, hash: { toString: 1 } }] }));
});

// B and N each linked with D only; D removes N; then A links with both, so A only noted the removal B knows.
async function removedElsewhere() {
  const net = network(), [a, b, d, n] = ['A', 'B', 'D', 'N'].map((name) => net.add(name));
  await net.pair(b, d); await net.pair(n, d); await net.pair(n, a); await quiet();
  await d.links.group.remove(n.id, [], 'desktop'); await quiet();
  await net.pair(a, b); await rounds(a, b, n);
  return { net, a, b, n, joins: () => a.db.prepare('SELECT count(*) AS n FROM link_joins').get().n };
}

test('Link them pressed on a machine the other one knows as removed is refused, and nothing waits', async () => {
  const { net, a, b, n, joins } = await removedElsewhere();
  assert.deepEqual([b.row(n)?.state === 'active', a.row(n).state], [false, 'active']);
  await n.links.group.connect(n.id, [b.id]); await rounds(a, b, n);
  assert.deepEqual([b.row(n)?.state === 'active', joins()], [false, 0]);
  assert.equal(n.links.groupView().gaps.length, 0);
  assert.equal((await n.links.group.connect(n.id, [b.id])).error, 'removed-there');
  // One that asks anyway gets nothing either.
  says(n, a, { members: [], wants: [{ id: b.id, marks: marksOn(b, n.id).map((m) => m.mark) }] });
  assert.equal(joins(), 0);
  // On the machine that knows the removal, the same press works.
  assert.equal((await b.links.group.connect(n.id, [b.id])).status, 200);
  await rounds(a, b, n);
  await until('B and N are linked', () => net.linked(a, b, n));
  await until('nothing waits', () => joins() === 0);
});

test('Link them pressed on the machine linked with both works too', async () => {
  const { net, a, b, n, joins } = await removedElsewhere();
  assert.equal((await a.links.group.connect(n.id, [b.id])).status, 200);
  await rounds(a, b, n);
  await until('B and N are linked', () => net.linked(a, b, n) && joins() === 0);
});

test('a machine that was unlinked or removed cannot have itself introduced again', async () => {
  for (const how of ['unlinked', 'removed']) {
    const net = network(), [a, b, x] = ['A', 'B', 'X'].map((name) => net.add(name));
    await net.pair(b, a); await net.pair(x, a, [b]);
    await until('A, B and X are linked', () => net.linked(a, b, x));
    await quiet();
    if (how === 'unlinked') await b.links.removeLink(x.id, 'desktop');
    else { await a.links.group.remove(x.id, [], 'desktop'); await quiet(); await net.pair(x, a); }
    await rounds(a, b, x);
    assert.equal(a.row(x).state, 'active');
    says(x, a, { members: [{ id: a.id, name: 'A', marks: [] }], wants: [{ id: b.id, marks: [] }] });
    assert.equal(a.db.prepare('SELECT count(*) AS n FROM link_joins').get().n, 0, how);
    await rounds(a, b, x);
    assert.equal(b.row(x).state, 'unlinked', how);
  }
});

test('a press loses to a removal of the other machine that it had yet to hear of', async () => {
  const { a, b, n, net } = await group();
  await net.pair(n, a); await quiet();
  a.db.prepare('INSERT INTO link_removed (machine_id, marks, at) VALUES (?, ?, 1)').run(n.id, JSON.stringify([{ mark: randomUUID(), order: 1, kept: [a.id, b.id, n.id] }]));
  says(b, a, { wants: [{ id: n.id, marks: [] }] });
  assert.equal(a.db.prepare('SELECT count(*) AS n FROM link_joins').get().n, 0);
});

test('an approval links what its card named, whichever of the two had unlinked the other', async () => {
  for (const by of ['B', 'D']) {
    const net = network(), [b, c, d] = ['B', 'C', 'D'].map((name) => net.add(name));
    await net.pair(b, d); await net.pair(d, c); await quiet();
    await (by === 'B' ? b : d).links.removeLink((by === 'B' ? d : b).id, 'desktop'); await quiet();
    if (by === 'D') await rounds(c, d); // C hears of it; B can tell only once it is linked
    await net.pair(b, c, [d]); await rounds(b, c, d);
    await until(`B and D are linked, unlinked by ${by}`, () => net.linked(b, c, d));
  }
});

test('a removed machine cannot add names to its own removal at a first link', async () => {
  const { net, a, b, n } = await group();
  await net.pair(n, a, [b]);
  await until('A, B and N are linked', () => net.linked(a, b, n));
  await quiet();
  await a.links.group.remove(n.id, [], 'desktop'); await quiet();
  await net.pair(n, a); await quiet(); // only with A: N hears its own removal there
  const [{ mark, order }] = JSON.parse(a.db.prepare('SELECT marks FROM link_removed WHERE machine_id = ?').get(n.id).marks);
  a.links.group.learn(n.id, [{ id: n.id, marks: [{ mark, order, kept: [b.id] }] }], true);
  assert.deepEqual(JSON.parse(a.db.prepare('SELECT marks FROM link_removed WHERE machine_id = ?').get(n.id).marks).flatMap((m) => m.kept), []);
  says(n, a, { wants: [{ id: b.id, marks: [] }] });
  assert.equal(a.db.prepare('SELECT count(*) AS n FROM link_joins').get().n, 0);
});

test('a press skipped for a removal its machine never heard of is dropped there, and one on the machine linked with both works', async () => {
  const { net, a, b, n } = await group();
  await net.pair(n, a); await quiet();
  a.db.prepare('INSERT INTO link_removed (machine_id, marks, at) VALUES (?, ?, 1)').run(b.id, JSON.stringify([{ mark: randomUUID(), order: 1, kept: [a.id, b.id, n.id] }]));
  says(n, a, { wants: [{ id: b.id, marks: [] }] });
  assert.deepEqual(a.links.group.send(a.row(n)).barred, [b.id], 'N hears that it is not done from there');
  assert.equal((await a.links.group.connect(n.id, [b.id])).status, 200);
  await rounds(a, b, n);
  await until('B and N are linked', () => net.linked(a, b, n));
});

test('a machine whose every answer asks for another round is not called without a pause', async () => {
  const { a, b } = await group();
  let calls = 0;
  b.links.receiveSync = () => { calls++; return { status: 200, group: { expect: [{ id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', origin: 'https://x.tail1234.ts.net', level: 'tasks', marks: [], hash: HASH(randomUUID()) }] } }; };
  a.links.group.poke([b.id]);
  await new Promise((r) => setTimeout(r, 600));
  assert.ok(calls > 5 && calls <= 21, `${calls} calls`);
});

test('two machines that keep asking for each other\'s next round are not called without a pause', async () => {
  const { net, a, b, n } = await group();
  await net.pair(n, a); await quiet();
  let calls = 0;
  n.links.receiveSync = () => { calls++; return { status: 200, group: { claims: [{ id: b.id, hash: HASH(randomUUID()) }] } }; };
  says(n, a, { wants: [{ id: b.id, marks: [] }] });
  a.links.group.poke([n.id]);
  await new Promise((r) => setTimeout(r, 900));
  assert.ok(calls > 5 && calls <= 21, `${calls} calls`);
});
