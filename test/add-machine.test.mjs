// Add a machine in one press (Settings > Your machines). Real daemons and a stand-in tailscale.
import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { createServer } from 'node:https';
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { mkdtemp } from 'node:fs/promises';
import os from 'node:os';
import { start, call } from './delegate-helpers.mjs';
import { fakeTailscale, HOST, STATUS } from './fake-tailscale.mjs';
import { createAddMachine } from '../apps/server/add-machine.mjs';

const skip = process.platform === 'win32'; // the stand-in is a shell script

test('a running P9 turns its address on and its next link request carries it, with no restart', { timeout: 60000, skip }, async (t) => {
  const name = 'other.tail1234.ts.net', dir = await mkdtemp(path.join(os.tmpdir(), 'p9-test-add-')), pem = (file) => path.join(dir, file);
  execFileSync('openssl', ['req', '-x509', '-newkey', 'ec', '-pkeyopt', 'ec_paramgen_curve:prime256v1', '-nodes', '-days', '2', '-subj', '/CN=' + name,
    '-addext', 'subjectAltName=DNS:' + name, '-keyout', pem('key.pem'), '-out', pem('cert.pem')], { stdio: 'ignore' });
  const seen = [];
  const there = createServer({ key: readFileSync(pem('key.pem')), cert: readFileSync(pem('cert.pem')) }, (req, res) => {
    let body = '';
    req.on('data', (chunk) => { body += chunk; }).on('end', () => {
      if (req.url === '/machines/link') seen.push(JSON.parse(body));
      const [status, answer] = req.url === '/machines/link' ? [201, { requestId: randomUUID(), code: '123456', name: 'Other', machineId: randomUUID() }] : [403, { error: 'approval-required' }];
      res.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(answer));
    });
  });
  await new Promise((resolve) => there.listen(0, '127.0.0.1', resolve));
  t.after(() => { there.closeAllConnections(); there.close(); });
  const tailscale = await fakeTailscale();
  await tailscale.status({ ...STATUS, Peer: { key: { DNSName: name + '.', TailscaleIPs: ['127.0.0.1'] } } });
  const p9 = await start(t, { ...tailscale.env, NODE_EXTRA_CA_CERTS: pem('cert.pem') });
  const ask = () => call(p9, '/machines/links/request', 'POST', { origin: `https://${name}:${there.address().port}` });

  assert.equal((await call(p9, '/machines/address')).body.on, false);
  assert.equal((await ask()).status, 201);
  const on = await call(p9, '/machines/address', 'POST', { on: true });
  assert.deepEqual([on.status, on.body.origin], [200, 'https://' + HOST]);
  assert.equal((await ask()).status, 201);
  assert.deepEqual(seen.map((request) => request.origin), [null, 'https://' + HOST], 'without the address the other machine has no way back');
});

// The one press, with stand-ins for Tailscale, the address and the links.
function press({ on = { on: true, origin: 'https://new.tail1234.ts.net' }, reach = ['here'], machines = ['a', 'b'], p9 = ['a', 'b'], linked = [], asked = {} } = {}) {
  const calls = [], says = { outcome: 'waiting', on, reach: [...reach], p9 }, at = (name) => name + '.tail1234.ts.net';
  const add = createAddMachine({ reachMs: 40, retryMs: 5,
    tailnet: async () => ({ machines: machines.map((name) => ({ name, address: at(name), online: name !== 'off' })) }),
    address: { state: async () => ({ on: false }), on: async () => { calls.push('on'); return says.on; } },
    links: {
      activeOrigins: () => linked.map((name) => 'https://' + at(name) + ':8443'), listPeers: () => linked,
      findP9: async (origin) => (says.p9.some((name) => origin === 'https://' + at(name)) ? origin + ':8443' : null),
      reach: async () => (says.reach.length > 1 ? says.reach.shift() : says.reach[0]),
      askToLink: async (origin, by) => { calls.push(['ask', origin, by]); return { status: 201, requestId: 'r' + calls.length, code: '519408', peerMachineId: 'm', ...asked }; },
      cancelRequest: async (id) => { calls.push(['cancel', id]); }, outcome: () => says.outcome, isLinkActive: () => Boolean(says.active),
    } });
  const until = async (phase) => { for (const end = Date.now() + 3000; Date.now() < end; await new Promise((r) => setTimeout(r, 3))) if (add.state().phase === phase) return add.state(); assert.fail(`waited for ${phase}, is ${JSON.stringify(add.state())}`); };
  return { add, calls, says, until };
}

test('one press turns the address on, asks a machine where P9 answers, shows its code, and ends when it is approved', async () => {
  const { add, calls, says, until } = press({ machines: ['off', 'nop9', 'a', 'b'], reach: ['silent', 'silent', 'here'] });
  assert.equal((await add.start({}, 'desktop')).status, 202);
  const waiting = await until('waiting');
  assert.deepEqual([waiting.on, waiting.code, waiting.others], ['a', '519408', [{ name: 'b', address: 'b.tail1234.ts.net' }]]);
  assert.deepEqual(calls, ['on', ['ask', 'https://a.tail1234.ts.net:8443', 'desktop']]);
  says.outcome = 'linked';
  assert.deepEqual([add.state().phase, add.state().on], ['done', 'a']);
});

test('a link made while nobody looked is not called a code that ran out', async () => {
  const { add, says, until } = press();
  await add.start({}, 'desktop');
  await until('waiting');
  Object.assign(says, { outcome: 'expired', active: true });
  assert.equal(add.state().phase, 'done');
});

test('a first certificate that is slow or never comes says so, asks nobody, and can be tried again', async () => {
  const { add, calls, says, until } = press({ reach: ['silent'] });
  await add.start({}, 'desktop');
  assert.equal((await until('failed')).error, 'address-slow');
  assert.deepEqual(calls, ['on']);
  says.reach = ['here'];
  assert.equal((await add.start({}, 'desktop')).status, 202);
  await until('waiting');
});

test('one press names what is missing: a Tailscale step, no P9 found, everything linked already, a refusal', async () => {
  const step = press({ on: { on: false, error: 'no-operator', command: 'sudo tailscale set --operator=me' } });
  await step.add.start({}, 'desktop');
  assert.equal((await step.until('step')).command, 'sudo tailscale set --operator=me');
  const none = press({ p9: [] });
  await none.add.start({}, 'desktop');
  const said = await none.until('failed');
  assert.deepEqual([said.error, said.names], ['none-found', ['a', 'b']]);
  const all = press({ linked: ['a', 'b'] });
  await all.add.start({}, 'desktop');
  assert.equal((await all.until('failed')).error, 'all-linked');
  const refused = press();
  await refused.add.start({}, 'desktop');
  await refused.until('waiting');
  refused.says.outcome = 'refused';
  assert.equal(refused.add.state().error, 'refused');
});

test('cancel and asking another machine both take the first request back; a body it does not know is refused', async () => {
  const { add, calls, until } = press();
  await add.start({}, 'desktop');
  await until('waiting');
  await add.start({ to: 'b.tail1234.ts.net' }, 'desktop');
  assert.equal((await until('waiting')).on, 'b');
  await add.cancel();
  assert.equal(add.state().phase, 'idle');
  assert.deepEqual(calls.filter(([what]) => what === 'cancel').length, 2);
  for (const body of [{ to: 3 }, { origin: 'https://x' }]) assert.equal((await add.start(body, 'desktop')).status, 400);
});
