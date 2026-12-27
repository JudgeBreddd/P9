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
