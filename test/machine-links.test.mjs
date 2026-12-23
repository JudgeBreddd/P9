// Pair-once across linked machines: tailnet-wide passkey RP ID with legacy host fallback, 6-digit link approval
// handshake, hashed link tokens, device sync (revoked wins), single-use bounded passes, linked-origin CORS, and unlink.
import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import net from 'node:net';
import { randomUUID } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { chromium } from '@playwright/test';
import { tailnetRpId, parsePeerOrigin } from '../packages/protocol/machine.mjs';
import { createAuth, SESSION_MAX_MS, PASS_MS } from '../apps/server/auth.mjs';
import { openLedger } from '../apps/server/ledger.mjs';
import { daemon, http, authenticated, passkeyDevice, enrollDevice, remoteSession, fixture, ledgerPath } from './helpers.mjs';

const freePort = () => new Promise((resolve, reject) => {
  const s = net.createServer();
  s.once('error', reject);
  s.listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => resolve(port)); });
});

async function startPeer(t, label) {
  let port, origin, host, instance;
  for (let attempt = 0; ; attempt++) {
    port = await freePort();
    origin = `http://${label}.p9.localhost:${port}`;
    host = `${label}.p9.localhost:${port}`;
    const tmux = 'p9t-' + randomUUID().slice(0, 8);
    try {
      instance = await daemon(t, undefined, false, async () => ({
        args: ['--remote-port', String(port), '--remote-origin', origin, '--tmux-socket', tmux],
      }));
      break;
    } catch (error) {
      const lostPort = /^Error: daemon-exit-/.test(String(error)) && String(error).includes('P9_START_FAILED_CODE EADDRINUSE');
      if (attempt >= 2 || !lostPort) throw error;
    }
  }
  const desk = async (route, method = 'GET', body) => {
    const result = await http({
      socketPath: instance.credentials.socketPath,
      route,
      method,
      headers: { ...authenticated(instance.credentials), ...(body === undefined ? {} : { 'content-type': 'application/json' }) },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    let parsed;
    try { parsed = JSON.parse(result.text); } catch {}
    return { ...result, body: parsed };
  };
  instance.beforeStop(() => desk('/stop-all', 'POST').catch(() => {}));
  const remote = async (route, { method = 'GET', session, body, headers = {}, omitOrigin = false } = {}) => {
    const base = {
      host,
      ...(omitOrigin ? {} : { origin }),
      ...(body === undefined ? {} : { 'content-type': 'application/json' }),
      ...(session ? { cookie: 'p9s=' + session.token, 'x-p9-csrf': session.csrf } : {}),
      ...headers,
    };
    const result = await http({ port, route, method, headers: base, body: body === undefined ? undefined : JSON.stringify(body) });
    let parsed;
    try { parsed = JSON.parse(result.text); } catch {}
    return { ...result, body: parsed };
  };
  return { ...instance, port, origin, host, desk, remote };
}

test('tailnetRpId and parsePeerOrigin enforce tailnet PSL and origin rules', () => {
  assert.equal(tailnetRpId('server.tail1234.ts.net'), 'tail1234.ts.net');
  assert.equal(tailnetRpId('LAPTOP.Tail1234.TS.NET.'), 'tail1234.ts.net');
  // *.c.ts.net is itself a public suffix, so it must not collapse to c.ts.net.
  assert.equal(tailnetRpId('box.c.ts.net'), 'box.c.ts.net');
  assert.equal(tailnetRpId('ts.net'), 'ts.net');
  assert.equal(tailnetRpId('app.p9.localhost'), 'app.p9.localhost');
  assert.equal(tailnetRpId('p9.example.com'), 'p9.example.com');

  assert.equal(parsePeerOrigin('https://server.tail1234.ts.net/'), 'https://server.tail1234.ts.net');
  assert.equal(parsePeerOrigin('http://a.p9.localhost:8443'), 'http://a.p9.localhost:8443');
  assert.equal(parsePeerOrigin('http://server.tail1234.ts.net'), null);
  assert.equal(parsePeerOrigin('https://server.tail1234.ts.net/chat'), null);
  assert.equal(parsePeerOrigin('https://user:pass@server.tail1234.ts.net'), null);
  assert.equal(parsePeerOrigin('javascript:alert(1)'), null);
});

test('tailnet RP ID registers under tailnet, accepts legacy host passkey, and enforces pass bounds & revoke-wins merge', async () => {
  const { workspace } = await fixture();
  let clock = 1_700_000_000_000;
  const ledgerA = openLedger(path.join(workspace, 'a.db'));
  const ledgerB = openLedger(path.join(workspace, 'b.db'));
  try {
    const activeLinks = new Set(['link-a']);
    const fakeVerify = {
      registration: async ({ expectedRPID }) => ({
        verified: true,
        registrationInfo: { credential: { id: 'cred-' + expectedRPID, publicKey: new Uint8Array([1, 2, 3, 4]), counter: 1 } },
      }),
      authentication: async ({ response, expectedRPID, expectedChallenge }) => ({
        verified: response.rpID === expectedRPID && expectedChallenge(response.challenge),
        authenticationInfo: { newCounter: 2 },
      }),
    };
    const authA = createAuth({
      ledger: ledgerA,
      rpID: 'tail1234.ts.net',
      legacyRpID: 'a.tail1234.ts.net',
      origin: 'https://a.tail1234.ts.net',
      now: () => clock,
      verify: fakeVerify,
    });
    const authB = createAuth({
      ledger: ledgerB,
      rpID: 'tail1234.ts.net',
      legacyRpID: 'b.tail1234.ts.net',
      origin: 'https://b.tail1234.ts.net',
      now: () => clock,
      isLinkActive: (id) => activeLinks.has(id),
      verify: fakeVerify,
    });

    // Seed a pre-migration legacy device (no device_meta row) on A; loginOptions defaults to legacy host RP ID when only legacy devices exist.
    const legacyId = randomUUID();
    ledgerA.db.prepare("INSERT INTO devices VALUES (?, 'Old Phone', 'cred-legacy', ?, 0, 'active', ?)")
      .run(legacyId, Buffer.from([9, 8, 7]), clock);
    const onlyLegacyOpts = await authA.loginOptions();
    assert.equal(onlyLegacyOpts.options.rpId, 'a.tail1234.ts.net');
    const legacyLogin = await authA.loginVerify({ id: 'cred-legacy', rpID: 'a.tail1234.ts.net', challenge: onlyLegacyOpts.options.challenge });
    assert.equal(legacyLogin.status, 200);

    // Enroll a new phone on A -> uses tailnet RP ID, and loginOptions now defaults to tailnet with legacyAvailable: true.
    const ask = authA.request({ name: 'New Phone' });
    authA.approve(ask.enrollment);
    const regOpts = await authA.enrollOptions(ask.enrollment);
    assert.equal(regOpts.options.rp.id, 'tail1234.ts.net');
    const enrolled = await authA.enrollVerify(ask.enrollment, {});
    assert.equal(enrolled.status, 201);
    const mixedOpts = await authA.loginOptions();
    assert.equal(mixedOpts.options.rpId, 'tail1234.ts.net');
    assert.equal(mixedOpts.legacyAvailable, true);
    const forcedLegacy = await authA.loginOptions({ legacy: true });
    assert.equal(forcedLegacy.options.rpId, 'a.tail1234.ts.net');

    // Sync A's devices to B -> New Phone can log in directly on B using the same tailnet passkey even when A is offline.
    authB.mergeDevices(authA.exportDevices(), 'Machine A');
    assert.equal(authB.list().devices.find((d) => d.id === enrolled.device)?.via, 'Machine A');
    const directOpts = await authB.loginOptions();
    assert.equal(directOpts.options.rpId, 'tail1234.ts.net');
    const directLogin = await authB.loginVerify({ id: 'cred-tail1234.ts.net', rpID: 'tail1234.ts.net', challenge: directOpts.options.challenge });
    assert.equal(directLogin.status, 200);

    // Single-use pass respects 2-min TTL, 7-day cap from first login, and device revoke before redemption.
    const nearCap = clock - (SESSION_MAX_MS - 60_000);
    const pass1 = authB.mintPass({ kind: 'device', deviceId: enrolled.device, linkId: 'link-a', sessionCreated: nearCap });
    assert.equal(pass1.status, 200);
    const redeemed1 = authB.redeemPass(pass1.pass);
    assert.equal(redeemed1.status, 200);
    assert.equal(redeemed1.expires, clock + 60_000, 'redeemed session capped at first login + 7 days');
    assert.equal(authB.redeemPass(pass1.pass).status, 401, 'replayed pass is refused');

    // Expired pass refused.
    const passExp = authB.mintPass({ kind: 'device', deviceId: enrolled.device, linkId: 'link-a', sessionCreated: clock });
    clock += PASS_MS + 1;
    assert.equal(authB.redeemPass(passExp.pass).status, 401);

    // Revoking device cancels any already-minted pass and always wins over a stale active record on merge.
    const passPreRevoke = authB.mintPass({ kind: 'device', deviceId: enrolled.device, linkId: 'link-a', sessionCreated: clock });
    const staleActive = authA.exportDevices();
    authB.revoke(enrolled.device);
    assert.equal(authB.redeemPass(passPreRevoke.pass).status, 401);
    authB.mergeDevices(staleActive.map((d) => ({ ...d, updated: clock + 10000 })), 'Stale A');
    assert.equal(authB.list().devices.find((d) => d.id === enrolled.device)?.state, 'revoked');
  } finally {
    ledgerA.db.close();
    ledgerB.db.close();
  }
});

test('two real daemons: link approval, pair once with real passkey, silent cross-machine pass + CORS, desktop vouch, and revoke everywhere', { timeout: 120000 }, async (t) => {
  const a = await startPeer(t, 'alpha');
  const b = await startPeer(t, 'beta');
  await a.desk('/machine', 'POST', { name: 'Alpha Server', kind: 'server' });
  await b.desk('/machine', 'POST', { name: 'Beta Rig', kind: 'desktop' });
  const idA = (await a.desk('/machine')).body.id;
  const idB = (await b.desk('/machine')).body.id;

  // 1. Daemon-to-daemon link routes refuse requests carrying an Origin header (browsers cannot touch them).
  assert.equal((await b.remote('/machines/link', { method: 'POST', body: { machineId: idA, name: 'X', origin: a.origin, claimHash: '0'.repeat(64) } })).status, 403);
  assert.equal((await b.remote('/machines/sync', { method: 'POST', body: { devices: [] } })).status, 403);
  assert.equal((await b.remote('/machines/pass', { method: 'POST', body: {} })).status, 403);
  assert.equal((await b.remote('/machines/unlink', { method: 'POST', body: {} })).status, 403);
  // Missing bearer token without Origin is 401.
  assert.equal((await b.remote('/machines/sync', { method: 'POST', body: { devices: [] }, omitOrigin: true })).status, 401);

  // 2. Link A <-> B via 6-digit desktop approval.
  const started = await a.desk('/machines/links/request', 'POST', { origin: b.origin });
  assert.equal(started.status, 201, JSON.stringify(started.body));
  assert.match(started.body.code, /^\d{6}$/);
  assert.equal(started.body.peerName, 'Beta Rig');

  // Completing before B approves is refused.
  assert.equal((await a.desk('/machines/links/complete', 'POST', { requestId: started.body.requestId })).status, 403);

  // B sees the pending request with the matching 6-digit code and approves it.
  const pendingB = (await b.desk('/machines/links')).body.requests;
  assert.equal(pendingB.length, 1);
  assert.equal(pendingB[0].code, started.body.code);
  assert.equal((await b.desk('/machines/links/requests/' + pendingB[0].id + '/approve', 'POST')).status, 200);

  // Wrong claimSecret directly against B is refused and does not burn the approved request.
  const badClaim = await b.remote('/machines/link/' + started.body.requestId + '/complete', {
    method: 'POST',
    omitOrigin: true,
    body: { claimSecret: 'wrong-secret', tokenForPeer: 'x'.repeat(40) },
  });
  assert.equal(badClaim.status, 403);

  // A completes the link; both sides now hold active links, and B stores only the SHA-256 hash of A's token.
  const finished = await a.desk('/machines/links/complete', 'POST', { requestId: started.body.requestId });
  assert.equal(finished.status, 200, JSON.stringify(finished.body));
  assert.equal(finished.body.link.machineId, idB);
  assert.equal((await a.desk('/machines/links')).body.links.length, 1);
  assert.equal((await b.desk('/machines/links')).body.links.length, 1);

  const dbA = new DatabaseSync(ledgerPath(a), { readOnly: true });
  const dbB = new DatabaseSync(ledgerPath(b), { readOnly: true });
  try {
    const rowA = dbA.prepare('SELECT outbound_token, inbound_hash FROM machine_links WHERE machine_id = ?').get(idB);
    const rowB = dbB.prepare('SELECT outbound_token, inbound_hash FROM machine_links WHERE machine_id = ?').get(idA);
    assert.ok(rowA.outbound_token && rowA.outbound_token.length >= 32);
    assert.match(rowB.inbound_hash, /^[0-9a-f]{64}$/);
    assert.notEqual(rowB.inbound_hash, rowA.outbound_token);
  } finally {
    dbA.close();
    dbB.close();
  }

  // 3. Pair phone ONCE on A with a real Chromium virtual authenticator passkey -> synced automatically to B.
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const phone = await passkeyDevice(browser, a, 'my-phone');
  const phoneSessA = await enrollDevice(a, phone);
  assert.ok(phoneSessA.token && phoneSessA.csrf);

  // Wait briefly for the fire-and-forget sync after enrollment (or trigger sync) and verify B lists the phone "via Alpha Server".
  await a.desk('/machines/links/sync', 'POST');
  const devOnB = (await b.desk('/devices')).body.devices.find((d) => d.id === phoneSessA.device);
  assert.ok(devOnB, 'enrolled device synced to B');
  assert.equal(devOnB.via, 'Alpha Server');

  // 4. Phone signed in to A discovers B via GET /machines/peers, asks A for a pass, and redeems cross-origin at B with CORS.
  const peersRes = await a.remote('/machines/peers', { session: phoneSessA });
  assert.equal(peersRes.status, 200);
  assert.equal(peersRes.body.peers.length, 1);
  assert.equal(peersRes.body.peers[0].origin, b.origin);

  const passRes = await a.remote('/machines/pass-for', { method: 'POST', session: phoneSessA, body: { machineId: idB } });
  assert.equal(passRes.status, 200, JSON.stringify(passRes.body));
  assert.ok(passRes.body.pass);

  // Preflight OPTIONS from linked origin A succeeds with credentials; foreign origin is refused.
  const preflightOk = await b.remote('/auth/pass', { method: 'OPTIONS', headers: { origin: a.origin } });
  assert.equal(preflightOk.status, 204);
  assert.equal(preflightOk.headers['access-control-allow-origin'], a.origin);
  assert.equal(preflightOk.headers['access-control-allow-credentials'], 'true');
  const preflightEvil = await b.remote('/auth/pass', { method: 'OPTIONS', headers: { origin: 'https://evil.example' } });
  assert.notEqual(preflightEvil.status, 204);

  // Foreign Origin cannot redeem a valid pass.
  const evilRedeem = await b.remote('/auth/pass', { method: 'POST', headers: { origin: 'https://evil.example' }, body: { pass: passRes.body.pass } });
  assert.equal(evilRedeem.status, 403);

  // Linked origin A redeems the pass and gets B's own session cookie + CSRF token + CORS headers.
  const redeemed = await b.remote('/auth/pass', { method: 'POST', headers: { origin: a.origin }, body: { pass: passRes.body.pass } });
  assert.equal(redeemed.status, 200, JSON.stringify(redeemed.body));
  assert.equal(redeemed.headers['access-control-allow-origin'], a.origin);
  assert.equal(redeemed.headers['access-control-allow-credentials'], 'true');
  const phoneSessB = remoteSession(redeemed);
  assert.ok(phoneSessB.token && phoneSessB.csrf);
  // CSP on A includes B's exact origin in connect-src.
  const healthA = await a.remote('/health', { session: phoneSessA });
  assert.ok(healthA.headers['content-security-policy'].includes(`connect-src 'self' ${b.origin}`));

  // Phone reads and writes B cross-origin with B's session + CSRF, no second Face ID prompt.
  const readB = await b.remote('/machine', { session: phoneSessB, headers: { origin: a.origin } });
  assert.equal(readB.status, 200);
  assert.equal(readB.body.name, 'Beta Rig');
  const writeB = await b.remote('/machine', { method: 'POST', session: phoneSessB, headers: { origin: a.origin, 'x-p9-op': randomUUID() }, body: { hold: true } });
  assert.equal(writeB.status, 200);
  assert.equal(writeB.body.hold, true);
  // Reusing the same pass fails.
  assert.equal((await b.remote('/auth/pass', { method: 'POST', headers: { origin: a.origin }, body: { pass: passRes.body.pass } })).status, 401);

  // 5. Revoking the phone on A revokes it on B immediately (sessions killed, 401 on B).
  assert.equal((await a.desk('/devices/' + phoneSessA.device + '/revoke', 'POST')).status, 200);
  await a.desk('/machines/links/sync', 'POST');
  assert.equal((await b.remote('/machine', { session: phoneSessB, headers: { origin: a.origin } })).status, 401);
  assert.equal((await b.desk('/devices')).body.devices.find((d) => d.id === phoneSessA.device)?.state, 'revoked');

  // 6. Desktop vouching: A's desktop gets a pass to B over its Unix socket; unlinking B kills that session on B at once.
  const deskPass = await a.desk('/machines/links/' + idB + '/pass', 'POST');
  assert.equal(deskPass.status, 200, JSON.stringify(deskPass.body));
  const deskRedeem = await b.remote('/auth/pass', { method: 'POST', body: { pass: deskPass.body.pass } });
  assert.equal(deskRedeem.status, 200);
  const deskSessB = remoteSession(deskRedeem);
  assert.equal((await b.remote('/machine', { session: deskSessB })).status, 200);

  // Unlink on A ends the link on both A and B and revokes A's desktop session on B immediately.
  assert.equal((await a.desk('/machines/links/' + idB + '/unlink', 'POST')).status, 200);
  assert.equal((await a.desk('/machines/links')).body.links.length, 0);
  assert.equal((await b.desk('/machines/links')).body.links.length, 0);
  assert.equal((await b.remote('/machine', { session: deskSessB })).status, 401);
});
