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
  b.links.group.receive(b.row(a), { expect: [{ id: n.id, origin: n.origin, level: 'tasks', epoch: 0, hash: HASH(secret) }] });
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
const epochOn = (m, id) => m.links.group.epoch(id);

test('made-up removals from one machine never crowd out a real one, nor raise a number to where it cannot rise', async () => {
  const { net, a, b, c, n } = await group();
  await net.pair(n, a, [b, c]);
  await until('all four are linked', () => net.linked(a, b, c, n));
  await quiet();
  for (let i = 0; i < 5; i++) says(n, b, { removed: Array.from({ length: 64 }, () => ({ id: randomUUID(), epoch: 1 })) });
  assert.ok(b.db.prepare('SELECT count(*) AS n FROM link_removed').get().n <= 20, 'few are kept');
  says(n, b, { removed: [{ id: c.id, epoch: 1e15 }] });
  assert.ok(epochOn(b, c.id) <= Date.now() / 1000);
  await quiet();
  const from = net.wire.length;
  assert.equal((await b.links.group.remove(n.id, [], 'desktop')).status, 200);
  await until('gone everywhere', () => ![a, b, c].some((m) => m.row(n)?.state === 'active'));
  for (const { body, answer } of net.wire.slice(from)) for (const said of [body.group, answer.group]) if (said) assert.ok(said.removed.length <= 64);
  // More real removals than one message holds: the newest are the ones that go out.
  for (let i = 0; i < 70; i++) {
    const old = randomUUID();
    b.db.prepare("INSERT INTO machine_links (machine_id, name, state, created, updated) VALUES (?, 'old', 'unlinked', 1, 1)").run(old);
    b.db.prepare('INSERT INTO link_removed VALUES (?, 1, NULL, ?)').run(old, i);
  }
  const sent = b.links.group.removals();
  assert.deepEqual([sent.length, sent.some((r) => r.id === n.id)], [64, true]);
});

test('a number pushed as high as it goes ends a link once, and a later removal still counts', async () => {
  const { net, a, b, c, n } = await group();
  await net.pair(n, a);
  for (let i = 0; i < 50; i++) says(n, a, { removed: [{ id: c.id, epoch: 1e15 }] });
  await until('C is off both', () => [a, b].every((m) => m.row(c).state === 'unlinked'));
  await a.links.group.remove(n.id, [], 'desktop');
  await net.pair(c, a, [b]);
  await until('C is back on both', () => net.linked(a, b, c));
  for (let i = 0; i < 4; i++) { for (const m of [a, b, c]) await m.links.broadcastSync(); await quiet(); }
  assert.ok(net.linked(a, b, c), 'an old number does not end the new link');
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

test('with clocks that differ, a number pushed high ends a link once and a removal still counts', async () => {
  const net = network(), [a, b, n, x] = [['A', 3_600_000], ['B', 0], ['N', 0], ['X', 0]].map(([name, skew]) => net.add(name, { skew }));
  await net.pair(b, a); await net.pair(n, a);
  says(n, a, { removed: [{ id: x.id, epoch: 1e15 }] });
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

test('one machine introduces at most 16 different ones a day, however they end, and a number pushed high is not kept with one', async () => {
  const { a, b, n } = await group();
  const statuses = [];
  for (let i = 0; i < 20; i++) {
    statuses.push(b.links.receiveRequest(expect(a, b, { ...n, id: randomUUID() }, 'secret ' + i)).status);
    b.db.exec('DELETE FROM link_expected'); // as when the introducer stops naming it, or unlinks and links again
  }
  assert.equal(statuses.filter((s) => s === 201).length, 15); // A introduced C to B in the setup: that is the 16th
  says(a, b, { expect: [{ id: n.id, origin: n.origin, level: 'tasks', epoch: 1e15, hash: HASH('other') }] });
  assert.equal(b.db.prepare('SELECT epoch FROM link_expected WHERE machine_id = ?').get(n.id).epoch, epochOn(b, n.id));
});

test('a removal heard while linking ends the link made under the lower number', async () => {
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
  b.links.group.receive(row, { removed: [{ id: c.id, epoch: 5 }], expect: [{ id: n.id, origin: n.origin, level: 'tasks', epoch: 0, hash: HASH('late') }] });
  await quiet();
  assert.equal(b.row(c).state, 'active');
  assert.equal(epochOn(b, c.id), 0);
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
  says(c, b, { expect: Array.from({ length: 40 }, () => ({ id: randomUUID(), origin: 'https://x.tail1234.ts.net', level: 'tasks', epoch: 0, hash: HASH('x') })) });
  says(c, b, { expect: [{ id: n.id, origin: n.origin, level: 'tasks', epoch: 0, hash: HASH('theirs') }], join: [{ id: n.id, origin: n.origin, level: 'tasks', epoch: 0, ready: null }] });
  says(a, b, { join: [{ id: n.id, origin: n.origin, level: 'tasks', epoch: 0, ready: null }] });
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
  assert.deepEqual(b.links.group.send(b.row(a)).wants, [far]);
  b.links.group.forget(far);
  assert.deepEqual(b.links.group.send(b.row(a)).wants, []);
  assert.ok(c);
});
