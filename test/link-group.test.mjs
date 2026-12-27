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
    add(name, { old = false } = {}) {
      const db = new DatabaseSync(':memory:'), me = { id: randomUUID(), name }, origin = `https://${name.toLowerCase()}.tail1234.ts.net`;
      const m = { name, id: me.id, origin, db, off: false, old };
      m.start = () => { m.links = createMachineLinks({ db, machine: { read: () => me }, remote: { origin }, fetch: (url, init) => send(m, url, init) }); };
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
