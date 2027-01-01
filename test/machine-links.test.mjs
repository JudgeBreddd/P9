// Pair-once across linked machines: tailnet-wide passkey RP ID with legacy host fallback, 6-digit link approval
// handshake, hashed link tokens, device sync (revoked wins), single-use bounded passes, linked-origin CORS, and unlink.
import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import dns from 'node:dns';
import tls from 'node:tls';
import { createServer } from 'node:https';
import { request } from 'node:http';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { createHash, randomUUID } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { chromium } from '@playwright/test';
import { tailnetRpId, parsePeerOrigin } from '../packages/protocol/machine.mjs';
import { createAuth, SESSION_MAX_MS, PASS_MS } from '../apps/server/auth.mjs';
import { createMachineLinks } from '../apps/server/machine-links.mjs';
import { authority } from '../apps/server/authority.mjs';
import { createPeerChat } from '../apps/desktop/peer-chat.mjs';
import { fakeTailscale, STATUS } from './fake-tailscale.mjs';
import { openLedger } from '../apps/server/ledger.mjs';
import { linkPeers, startPeer } from './link-peers.mjs';
import { daemon, http, authenticated, passkeyDevice, enrollDevice, remoteSession, fixture, ledgerPath, stopChild } from './helpers.mjs';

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

    // A machine whose own phones all predate the tailnet sign-in keeps asking for their passkeys first after linking:
    // a phone synced in under another machine's own name cannot sign in here, so it does not count.
    const ledgerOld = openLedger(path.join(workspace, 'old.db'));
    try {
      const authOld = createAuth({ ledger: ledgerOld, rpID: 'tail1234.ts.net', legacyRpID: 'c.tail1234.ts.net', origin: 'https://c.tail1234.ts.net', now: () => clock, verify: fakeVerify });
      ledgerOld.db.prepare("INSERT INTO devices VALUES (?, 'C Phone', 'cred-c', ?, 0, 'active', ?)").run(randomUUID(), Buffer.from([7, 7, 7]), clock);
      authOld.mergeDevices(authA.exportDevices().filter((d) => d.id === legacyId), 'Machine A');
      const cOpts = await authOld.loginOptions();
      assert.equal(cOpts.options.rpId, 'c.tail1234.ts.net');
      assert.equal(cOpts.legacyAvailable, undefined);
    } finally {
      ledgerOld.db.close();
    }

    // Sync A's devices to B -> New Phone can log in directly on B using the same tailnet passkey even when A is offline.
    authB.mergeDevices(authA.exportDevices(), 'Machine A');
    assert.equal(authB.list().devices.find((d) => d.id === enrolled.device)?.via, 'Machine A');
    const directOpts = await authB.loginOptions();
    assert.equal(directOpts.options.rpId, 'tail1234.ts.net');
    const directLogin = await authB.loginVerify({ id: 'cred-tail1234.ts.net', rpID: 'tail1234.ts.net', challenge: directOpts.options.challenge });
    assert.equal(directLogin.status, 200);

    // A check outside an answer (a waiting link asks every 2 s) never moves the session's end: no cookie could carry it.
    clock += 7 * 3600_000;
    const looked = authB.session(directLogin.token, false);
    assert.deepEqual([looked.status, looked.expires, looked.renewed], [0, directLogin.expires, undefined]);
    assert.equal(authB.session(directLogin.token).renewed, true);
    clock -= 7 * 3600_000;

    // Single-use pass respects 2-min TTL, 7-day cap from first login, per-device cap, reset cleanup, and unlock-sync session drop.
    const nearCap = clock - (SESSION_MAX_MS - 60_000);
    const pass1 = authB.mintPass({ kind: 'device', deviceId: enrolled.device, linkId: 'link-a', sessionCreated: nearCap });
    assert.equal(pass1.status, 200);
    const redeemed1 = authB.redeemPass(pass1.pass);
    assert.equal(redeemed1.status, 200);
    assert.equal(redeemed1.expires, clock + 60_000, 'redeemed session capped at first login + 7 days');
    assert.equal(authB.redeemPass(pass1.pass).status, 401, 'replayed pass is refused');

    // Lock then unlock on A and sync to B: pre-lock session on B must be deleted (401), never resurrected as 200.
    clock += 1000;
    assert.equal(authA.lock(enrolled.device, 'desktop').status, 200);
    authB.mergeDevices(authA.exportDevices(), 'Machine A');
    assert.equal(authB.session(redeemed1.token).status, 423);
    clock += 1000;
    const unlockOpts = await authA.loginOptions();
    const unlockedA = await authA.loginVerify({ id: 'cred-tail1234.ts.net', rpID: 'tail1234.ts.net', challenge: unlockOpts.options.challenge });
    assert.equal(unlockedA.status, 200);
    authB.mergeDevices(authA.exportDevices(), 'Machine A');
    assert.equal(authB.session(redeemed1.token).status, 401, 'pre-lock session on B is deleted on unlock-sync');

    // Per-device pending pass cap returns 429 on the 9th concurrent pass.
    const burst = [];
    for (let i = 0; i < 8; i++) burst.push(authB.mintPass({ kind: 'device', deviceId: enrolled.device, linkId: 'link-a', sessionCreated: clock }));
    assert.ok(burst.every((p) => p.status === 200));
    assert.equal(authB.mintPass({ kind: 'device', deviceId: enrolled.device, linkId: 'link-a', sessionCreated: clock }).status, 429);

    // auth.reset() closes linked desktop sessions too and clears pending passes.
    const closed = [];
    authB.onClose((id) => closed.push(id));
    const deskP = authB.mintPass({ kind: 'desktop', linkId: 'link-a' });
    assert.equal(deskP.status, 200);
    const deskS = authB.redeemPass(deskP.pass);
    assert.equal(deskS.status, 200);
    const pendingPass = authB.mintPass({ kind: 'desktop', linkId: 'link-a' });
    assert.equal(pendingPass.status, 200);
    authB.reset();
    assert.ok(closed.includes('link:link-a'), 'reset() closes link:<id> sockets');
    assert.equal(authB.redeemPass(pendingPass.pass).status, 401, 'reset() clears pending passes');

    // Re-enroll on A and check expired pass + revoke-wins merge on fresh authB.
    const ledgerC = openLedger(path.join(workspace, 'c.db'));
    try {
      const authC = createAuth({
        ledger: ledgerC, rpID: 'tail1234.ts.net', legacyRpID: 'c.tail1234.ts.net', origin: 'https://c.tail1234.ts.net',
        now: () => clock, isLinkActive: (id) => activeLinks.has(id), verify: fakeVerify,
      });
      authC.mergeDevices(authA.exportDevices(), 'Machine A');
      // A browser signed in here already keeps its session: the pass is spent, its token comes back, and no cookie. A browser
      // whose session is no use here (none, unknown, locked, removed, a linked machine's app) gets a new one.
      const tablet = { ...authA.exportDevices().find((d) => d.id === enrolled.device), id: randomUUID(), credential: 'cred-tablet' };
      authC.mergeDevices([tablet], 'Machine A');
      const pass = (deviceId, kind = 'device') => authC.mintPass({ kind, deviceId, linkId: 'link-a', sessionCreated: clock }).pass;
      const own = authC.redeemPass(pass(tablet.id)), spent = pass(enrolled.device);
      assert.deepEqual(authC.redeemPass(spent, own.token), { status: 200, device: tablet.id, csrf: own.csrf });
      assert.deepEqual(authC.list().audit.map((a) => [a.event, a.device, a.detail]).find(([event]) => event === 'pass-redeemed'), ['pass-redeemed', enrolled.device, 'kept the session of ' + tablet.id]);
      for (const no of [spent, 'x', '', undefined]) assert.deepEqual(authC.redeemPass(no, own.token), { status: 401, error: 'login-refused' }, 'the cookie alone gets no token');
      const app = authC.redeemPass(pass(undefined, 'desktop'));
      const anew = (held) => { const got = authC.redeemPass(pass(enrolled.device), held); assert.ok(got.token && got.csrf && got.csrf !== own.csrf && got.csrf !== app.csrf); assert.equal(got.device, enrolled.device); };
      for (const held of [undefined, 'x'.repeat(43), app.token]) anew(held);
      assert.ok(authC.redeemPass(pass(undefined, 'desktop'), own.token).token, 'a linked machine\'s app always gets its own');
      authC.lock(tablet.id); anew(own.token);
      authC.revoke(tablet.id); anew(own.token);

      const passExp = authC.mintPass({ kind: 'device', deviceId: enrolled.device, linkId: 'link-a', sessionCreated: clock });
      clock += PASS_MS + 1;
      assert.equal(authC.redeemPass(passExp.pass).status, 401);

      const passPreRevoke = authC.mintPass({ kind: 'device', deviceId: enrolled.device, linkId: 'link-a', sessionCreated: clock });
      const staleActive = authA.exportDevices();
      authC.revoke(enrolled.device);
      assert.equal(authC.redeemPass(passPreRevoke.pass).status, 401);
      authC.mergeDevices(staleActive.map((d) => ({ ...d, updated: clock + 10000 })), 'Stale A');
      assert.equal(authC.list().devices.find((d) => d.id === enrolled.device)?.state, 'revoked');

      // peerPost passes redirect: 'error', caps response size, and startRequest/finishRequest validate peer fields.
      let seenRedirect = null;
      const selfId = randomUUID();
      const mockMachine = { read: () => ({ id: selfId, name: 'Self' }) };
      const linksMock = createMachineLinks({
        db: ledgerC.db,
        machine: mockMachine,
        remote: { origin: 'https://self.tail1234.ts.net' },
        auth: authC,
        fetch: async (_url, init) => {
          seenRedirect = init.redirect;
          return { status: 201, text: async () => 'x'.repeat(300 * 1024) };
        },
      });
      const huge = await linksMock.startRequest('https://peer.tail1234.ts.net');
      assert.equal(seenRedirect, 'error');
      assert.equal(huge.status, 502);
      assert.equal(huge.error, 'response-too-large');

      // Self-link machineId and short tokenForPeer are rejected.
      let step = 0;
      const reqId = randomUUID();
      const peerId = randomUUID();
      const linksBad = createMachineLinks({
        db: ledgerC.db,
        machine: mockMachine,
        remote: { origin: 'https://self.tail1234.ts.net' },
        auth: authC,
        fetch: async () => {
          step++;
          if (step === 1) return { status: 201, text: async () => JSON.stringify({ requestId: reqId, code: '123456', machineId: selfId, name: 'Bad' }) };
          if (step === 2) return { status: 201, text: async () => JSON.stringify({ requestId: reqId, code: '123456', machineId: peerId, name: 'Peer' }) };
          return { status: 200, text: async () => JSON.stringify({ machineId: peerId, name: 'Peer', tokenForPeer: 'short' }) };
        },
      });
      assert.equal((await linksBad.startRequest('https://peer.tail1234.ts.net')).status, 502);
      assert.equal((await linksBad.startRequest('https://peer.tail1234.ts.net')).status, 201);
      assert.equal((await linksBad.finishRequest(reqId)).status, 502);
    } finally {
      ledgerC.db.close();
    }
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
  // Missing bearer token without Origin is 401 (checked before JSON parsing), >256 KiB payload is 413, bad URI is 400.
  assert.equal((await b.remote('/machines/sync', { method: 'POST', headers: { 'content-type': 'text/plain' }, omitOrigin: true })).status, 401);
  assert.equal((await b.remote('/machines/link/%ZZ/complete', { method: 'POST', body: {}, omitOrigin: true })).status, 400);
  const bigRes = await http({
    port: b.port, route: '/machines/link', method: 'POST',
    headers: { host: b.host, 'content-type': 'application/json' },
    body: JSON.stringify({ pad: 'a'.repeat(270 * 1024) }),
  });
  assert.equal(bigRes.status, 413);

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

  // A machine unlinked while its call is still coming in: the rest of the call counts for nothing.
  {
    const again = async () => {
      const { requestId } = (await a.desk('/machines/links/request', 'POST', { origin: b.origin })).body;
      assert.equal((await b.desk('/machines/links/requests/' + requestId + '/approve', 'POST')).status, 200);
      assert.equal((await a.desk('/machines/links/complete', 'POST', { requestId })).status, 200);
    };
    const kept = new DatabaseSync(ledgerPath(a), { readOnly: true });
    const token = kept.prepare('SELECT outbound_token FROM machine_links WHERE machine_id = ?').get(idB).outbound_token;
    kept.close();
    const calls = ['sync', 'pass', 'answer', 'update', 'chats'].map((route) => {
      const req = request({ port: b.port, path: '/machines/' + route, method: 'POST', headers: { host: b.host, 'content-type': 'application/json', authorization: 'Bearer ' + token } });
      const status = new Promise((resolve, reject) => { req.on('error', reject); req.on('response', (res) => { res.resume(); resolve([route, res.statusCode]); }); });
      req.write('{"devices":');
      return { req, status };
    });
    await new Promise((r) => setTimeout(r, 300));
    assert.equal((await b.desk('/machines/links/' + idA + '/unlink', 'POST')).status, 200);
    for (const { req } of calls) req.end('[]}');
    for (const { status } of calls) { const [route, code] = await status; assert.equal(code, 401, route); }
    await again();
  }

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

  // Preflight OPTIONS from linked origin A succeeds with full allowed methods and credentials; foreign origin is refused.
  const preflightOk = await b.remote('/files', { method: 'OPTIONS', headers: { origin: a.origin } });
  assert.equal(preflightOk.status, 204);
  assert.equal(preflightOk.headers['access-control-allow-origin'], a.origin);
  assert.equal(preflightOk.headers['access-control-allow-credentials'], 'true');
  for (const m of ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS']) {
    assert.ok(preflightOk.headers['access-control-allow-methods']?.includes(m), 'CORS allows ' + m);
  }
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
  // A page of A from before reads asked for a token says where to update.
  const olderA = await b.remote('/machine', { headers: { origin: a.origin, cookie: 'p9s=' + phoneSessB.token } }), update = 'update the P9 you opened this page on, then open it again';
  assert.deepEqual([olderA.status, olderA.body], [403, { error: update, reason: update }]);
  const writeB = await b.remote('/machine', { method: 'POST', session: phoneSessB, headers: { origin: a.origin, 'x-p9-op': randomUUID() }, body: { hold: true } });
  assert.equal(writeB.status, 200);
  assert.equal(writeB.body.hold, true);
  // The routes a signed-in phone may use (SECURITY.md § Phone) answer a session that came from a pass the same way.
  const addSkill = { method: 'POST', body: { folder: b.directory } }, deskSkill = await b.desk('/skills', 'POST', addSkill.body);
  const skillB = await b.remote('/skills', { ...addSkill, session: phoneSessB, headers: { origin: a.origin } });
  assert.deepEqual([skillB.status, skillB.body], [deskSkill.status, deskSkill.body]);
  // Reusing the same pass fails.
  assert.equal((await b.remote('/auth/pass', { method: 'POST', headers: { origin: a.origin }, body: { pass: passRes.body.pass } })).status, 401);

  // 5. Star topology (A <-> B <-> C): revoke on A propagates past 1 hop through B to C automatically.
  const c = await startPeer(t, 'gamma');
  await c.desk('/machine', 'POST', { name: 'Gamma Laptop', kind: 'laptop' });
  const linkBC = await b.desk('/machines/links/request', 'POST', { origin: c.origin });
  assert.equal(linkBC.status, 201);
  assert.equal((await c.desk('/machines/links/requests/' + linkBC.body.requestId + '/approve', 'POST')).status, 200);
  assert.equal((await b.desk('/machines/links/complete', 'POST', { requestId: linkBC.body.requestId })).status, 200);
  // C now has the synced phone from B.
  assert.equal((await c.desk('/devices')).body.devices.find((d) => d.id === phoneSessA.device)?.state, 'active');

  // Revoking the phone on A revokes it on B immediately AND propagates through B to C.
  assert.equal((await a.desk('/devices/' + phoneSessA.device + '/revoke', 'POST')).status, 200);
  await a.desk('/machines/links/sync', 'POST');
  assert.equal((await b.remote('/machine', { session: phoneSessB, headers: { origin: a.origin } })).status, 401);
  assert.equal((await b.desk('/devices')).body.devices.find((d) => d.id === phoneSessA.device)?.state, 'revoked');
  // Wait briefly for B's multi-hop broadcastSync to reach C.
  let stateOnC = 'active';
  for (let i = 0; i < 30; i++) {
    stateOnC = (await c.desk('/devices')).body.devices.find((d) => d.id === phoneSessA.device)?.state;
    if (stateOnC === 'revoked') break;
    await new Promise((r) => setTimeout(r, 100));
  }
  assert.equal(stateOnC, 'revoked', 'revoke propagated past 1 hop from A -> B -> C');

  // 6. Desktop vouching: A's desktop gets a pass to B over its Unix socket (with x-p9-op); raw passes are NEVER stored in operations.
  const deskPassRes = await http({
    socketPath: a.credentials.socketPath,
    route: '/machines/links/' + idB + '/pass',
    method: 'POST',
    headers: { ...authenticated(a.credentials), 'content-type': 'application/json', 'x-p9-op': randomUUID() },
    body: '{}',
  });
  const deskPass = { status: deskPassRes.status, body: JSON.parse(deskPassRes.text) };
  assert.equal(deskPass.status, 200, JSON.stringify(deskPass.body));
  const opsDbA = new DatabaseSync(ledgerPath(a), { readOnly: true });
  try {
    const ops = opsDbA.prepare('SELECT body FROM operations').all();
    assert.ok(!ops.some((r) => String(r.body).includes(deskPass.body.pass)), 'desktop pass is never stored in operations ledger');
    assert.ok(!ops.some((r) => String(r.body).includes(passRes.body.pass)), 'phone pass is never stored in operations ledger');
  } finally {
    opsDbA.close();
  }
  const deskRedeem = await b.remote('/auth/pass', { method: 'POST', body: { pass: deskPass.body.pass } });
  assert.equal(deskRedeem.status, 200);
  const deskSessB = remoteSession(deskRedeem);
  assert.equal((await b.remote('/machine', { session: deskSessB })).status, 200);
  // A request made on Beta waits: Beta's own desktop hears of it, Alpha's window there does not.
  const lone = await startPeer(t, 'lone');
  assert.equal((await b.desk('/machines/links/request', 'POST', { origin: lone.origin })).status, 201);
  assert.equal((await b.desk('/machines/links')).body.outbound.length, 1);
  assert.deepEqual((await b.remote('/machines/links', { session: deskSessB })).body.outbound, []);
  assert.equal((await b.remote('/skills', { ...addSkill, session: deskSessB })).status, deskSkill.status);
  // Alerts, and the press that updates every machine, belong to a paired device; a linked machine's window is none.
  for (const [route, method, body] of [['/push', 'GET'], ['/push/save', 'POST', { asks: false }], ['/push/off', 'POST', {}], ['/push/test', 'POST', {}],
    ['/machines/updates', 'POST', { product: 'p9' }]]) {
    const refused = await b.remote(route, { method, body, session: deskSessB });
    assert.deepEqual([refused.status, refused.body], [403, { error: 'device-required' }], route);
  }

  // A revoke that never reached a linked machine (it was off, or the push failed) arrives with the next timed sync.
  // The direct ledger write stands in for that missed push: it changes A without telling B.
  const tablet = await passkeyDevice(browser, a, 'old-tablet');
  const tabletSessA = await enrollDevice(a, tablet);
  await a.desk('/machines/links/sync', 'POST');
  assert.equal((await b.desk('/devices')).body.devices.find((d) => d.id === tabletSessA.device)?.state, 'active');
  const writeA = new DatabaseSync(ledgerPath(a));
  try { writeA.prepare("UPDATE devices SET state = 'revoked' WHERE id = ?").run(tabletSessA.device); } finally { writeA.close(); }
  let tabletOnB = 'active';
  for (let i = 0; i < 50 && tabletOnB !== 'revoked'; i++) {
    await new Promise((r) => setTimeout(r, 100));
    tabletOnB = (await b.desk('/devices')).body.devices.find((d) => d.id === tabletSessA.device)?.state;
  }
  assert.equal(tabletOnB, 'revoked', 'the timed link sync carries a missed revoke');

  // Unlink on A ends the link on both A and B and revokes A's desktop session on B immediately.
  const unlinked = await a.desk('/machines/links/' + idB + '/unlink', 'POST');
  assert.equal(unlinked.status, 200);
  assert.equal(unlinked.body.peerNotified, true);
  assert.equal((await a.desk('/machines/links')).body.links.length, 0);
  assert.equal((await b.desk('/machines/links')).body.links.length, 1); // B still linked to C
  assert.equal((await b.remote('/machine', { session: deskSessB })).status, 401);
  assert.equal((await b.remote('/skills', { ...addSkill, session: deskSessB })).status, 401);

  // Unlinking when peer is unreachable still succeeds locally and reports peerNotified: false.
  const idC = (await c.desk('/machine')).body.id;
  await stopChild(c.child);
  const offlineUnlink = await b.desk('/machines/links/' + idC + '/unlink', 'POST');
  assert.equal(offlineUnlink.status, 200);
  assert.equal(offlineUnlink.body.peerNotified, false);
});

test('one browser with a page of each of two linked machines stays signed in to both', { timeout: 120000 }, async (t) => {
  const a = await startPeer(t, 'two-a'), b = await startPeer(t, 'two-b');
  assert.equal((await linkPeers(a, b)).status, 200);
  const browser = await chromium.launch(); t.after(() => browser.close());
  const phone = await passkeyDevice(browser, a, 'one-browser', { viewport: { width: 390, height: 844 } }), { context } = phone;
  const inA = await enrollDevice(a, phone); await a.desk('/machines/links/sync', 'POST');
  const machineId = (await b.desk('/machine')).body.id;
  await context.addInitScript(() => { Object.defineProperty(navigator, 'onLine', { get: () => true, configurable: true }); });
  const open = async (peer, session) => {
    const page = await context.newPage();
    await page.goto(peer.origin + '/login');
    await context.addCookies([{ name: 'p9s', value: session.token, url: peer.origin, httpOnly: true, secure: true, sameSite: 'Strict' }]);
    await page.evaluate((token) => localStorage.setItem('p9-csrf', JSON.stringify({ token, at: Date.now() })), session.csrf);
    await page.goto(peer.origin + '/next/');
    return page;
  };
  const vouched = await a.remote('/machines/pass-for', { method: 'POST', session: inA, body: { machineId } });
  // Signed in to B with A's word, then as a device B enrolled itself.
  const sessions = [remoteSession(await b.remote('/auth/pass', { method: 'POST', body: { pass: vouched.body.pass } })), await enrollDevice(b, await passkeyDevice(browser, b, 'enrolled-at-b'))];
  for (const inB of sessions) {
    const passes = [], seen = (r) => { if (r.url().endsWith('/auth/pass')) passes.push(r); };
    context.on('response', seen);
    const pageB = await open(b, inB), pageA = await open(a, inA);
    const at = () => [pageA, pageB].map((page) => page.url()), end = Date.now() + 30000;
    while (Date.now() < end && !passes.some((r) => r.url().startsWith(b.origin)) && !at().some((url) => url.endsWith('/login'))) await pageA.waitForTimeout(100);
    await pageA.waitForTimeout(3000);
    assert.deepEqual(at(), [a.origin + '/next/', b.origin + '/next/']);
    context.off('response', seen);
    assert.ok(passes.some((r) => r.url().startsWith(b.origin)), 'A\'s page asked B');
    for (const pass of passes) assert.deepEqual([pass.status(), (await pass.allHeaders())['set-cookie']], [200, undefined], pass.url());
    assert.equal((await context.cookies(b.origin)).find((c) => c.name === 'p9s').value, inB.token);
    assert.equal(await pageB.evaluate(async (token) => (await fetch('/chat', { headers: { 'x-p9-csrf': token } })).status, inB.csrf), 200);
    await pageA.close(); await pageB.close();
  }
});

test('link requests count toward the rate limit, and a machine already linked cannot be linked again over its link', () => {
  let clock = 1_700_000_000_000;
  const db = new DatabaseSync(':memory:');
  const self = { id: randomUUID(), name: 'Home Server' };
  const links = createMachineLinks({ db, machine: { read: () => self }, remote: null, now: () => clock });
  const ask = (machineId = randomUUID()) => links.receiveRequest({ machineId, name: 'Laptop', origin: null, claimHash: 'a'.repeat(64) });
  // Refusing each request frees its pending slot, so only the rate limit stops a flood of them.
  const statuses = [];
  for (let i = 0; i < 12; i++) {
    const r = ask();
    statuses.push(r.status);
    if (r.requestId) links.refuseRequest(r.requestId);
  }
  assert.deepEqual(statuses.slice(0, 10), Array(10).fill(201));
  assert.equal(statuses[10], 429, 'the 11th request in 5 minutes is refused');
  clock += 5 * 60 * 1000 + 1;

  // A linked machine's id asking again would replace the link's tokens and origin on approval: refused until unlinked.
  const peer = randomUUID();
  const first = ask(peer);
  assert.equal(first.status, 201);
  links.approveRequest(first.requestId);
  assert.equal(links.completeRequest(first.requestId, { claimSecret: 'x' }).status, 403);
  const db2 = db.prepare("UPDATE link_requests SET claim_hash = ? WHERE id = ?");
  db2.run(createHash('sha256').update('secret').digest('hex'), first.requestId);
  assert.equal(links.completeRequest(first.requestId, { claimSecret: 'secret' }).status, 200);
  assert.ok(links.isLinkActive(peer));
  const again = ask(peer);
  assert.equal(again.status, 409);
  assert.equal(again.error, 'already-linked');
});

test('waiting for approval never trips the rate limit, a refusal ends the wait, and a second approved request cannot replace a live link', () => {
  let clock = 1_700_000_000_000;
  const db = new DatabaseSync(':memory:');
  const self = { id: randomUUID(), name: 'Home Server' };
  const links = createMachineLinks({ db, machine: { read: () => self }, remote: null, now: () => clock });
  const secret = 'claim-secret';
  const claimHash = createHash('sha256').update(secret).digest('hex');
  const ask = (machineId) => links.receiveRequest({ machineId, name: 'Laptop', origin: null, claimHash });
  const peer = randomUUID();

  // The asking machine checks every 2 s while the owner walks to the other machine.
  const a = ask(peer), b = ask(peer);
  for (let i = 0; i < 30; i++) assert.equal(links.completeRequest(a.requestId, { claimSecret: secret }).error, 'approval-required');
  assert.equal(ask(randomUUID()).status, 201, 'polling did not use up the limit');

  // Wrong claims still count, but they cannot lock the owner's own completion out.
  for (let i = 0; i < 12; i++) links.completeRequest(a.requestId, { claimSecret: 'guess' + i });
  assert.equal(links.completeRequest(a.requestId, { claimSecret: 'guess' }).status, 429);
  links.approveRequest(a.requestId);
  assert.equal(links.completeRequest(a.requestId, { claimSecret: secret }).status, 200);
  assert.ok(links.isLinkActive(peer));
  clock += 5 * 60 * 1000 + 1;

  // A request from the same machine that was waiting before the link went active cannot replace it.
  assert.equal(links.approveRequest(b.requestId).status, 409);
  db.prepare("UPDATE link_requests SET state = 'approved', approved = ? WHERE id = ?").run(clock, b.requestId);
  assert.equal(links.completeRequest(b.requestId, { claimSecret: secret }).status, 409);

  // A refused request tells the asker to stop instead of looking like it is still waiting.
  const c = ask(randomUUID());
  links.refuseRequest(c.requestId);
  assert.equal(links.completeRequest(c.requestId, { claimSecret: secret }).status, 404);
});

test('a peer that no longer knows the link ends it here, and a finished link cannot take over another live link', async () => {
  const db = new DatabaseSync(':memory:');
  const self = { id: randomUUID(), name: 'Home Server' };
  const laptop = randomUUID();
  let answer = () => ({ status: 500, body: {} });
  const fetch = async (url, init) => {
    const r = answer(new URL(url), JSON.parse(init.body));
    return new Response(JSON.stringify(r.body), { status: r.status });
  };
  const links = createMachineLinks({ db, machine: { read: () => self }, remote: null, fetch });
  const link = async (origin, reportedId) => {
    const requestId = randomUUID();
    answer = (u) => (u.pathname === '/machines/link'
      ? { status: 201, body: { requestId, code: '123456', name: 'Laptop' } }
      : { status: 200, body: { machineId: reportedId, name: 'Laptop', tokenForPeer: 't'.repeat(43) } });
    assert.equal((await links.startRequest(origin)).status, 201);
    return links.finishRequest(requestId);
  };
  const active = () => links.list().links.filter((l) => l.state === 'active');

  // A real daemon (https or no remote origin) never links to a plain-http local address.
  assert.equal((await links.startRequest('http://evil.localhost:8080')).error, 'invalid-origin');
  assert.equal((await link('https://laptop.tail1.ts.net', laptop)).status, 200);
  // A second machine whose answer names the laptop's id cannot replace the laptop's address and token.
  const other = await link('https://other.tail1.ts.net', laptop);
  assert.equal(other.status, 409);
  assert.equal(other.error, 'already-linked');
  assert.deepEqual(active().map((l) => [l.machineId, l.origin]), [[laptop, 'https://laptop.tail1.ts.net']]);

  // The laptop unlinked while this machine was off: its next sync answers 401, and the link ends here too.
  answer = () => ({ status: 401, body: { error: 'unauthorized' } });
  await links.broadcastSync();
  assert.deepEqual(active(), []);

  // This machine's own address is off (no auth here): ending the link still ends that machine's sessions, and only those.
  db.exec("CREATE TABLE sessions (hash TEXT PRIMARY KEY, device TEXT NOT NULL); INSERT INTO sessions VALUES ('a', 'link:" + laptop + "'), ('b', 'phone')");
  assert.equal((await link('https://laptop.tail1.ts.net', laptop)).status, 200);
  answer = () => ({ status: 401, body: { error: 'unauthorized' } });
  await links.broadcastSync();
  assert.deepEqual(db.prepare('SELECT device FROM sessions').all().map((s) => s.device), ['phone']);
});

const until = async (what, ready, ms = 20000) => {
  for (const end = Date.now() + ms; ;) {
    const got = await ready();
    if (got) return got;
    assert.ok(Date.now() < end, 'timed out: ' + what);
    await new Promise((r) => setTimeout(r, 200));
  }
};

test('an approved link completes with nobody asking for it, and a name with no port finds P9 on the port it uses', { timeout: 120000 }, async (t) => {
  const a = await startPeer(t, 'gamma');
  const b = await startPeer(t, 'delta', 8445);
  const idA = (await a.desk('/machine')).body.id, idB = (await b.desk('/machine')).body.id;

  // The page asks by name alone, then closes: from here on nothing calls /machines/links/complete.
  const asked = await a.desk('/machines/links/request', 'POST', { origin: 'http://delta.p9.localhost' });
  assert.equal(asked.status, 201, JSON.stringify(asked.body));
  assert.equal(asked.body.peerOrigin, b.origin);
  const waiting = (await a.desk('/machines/links')).body.outbound;
  assert.deepEqual(waiting.map((w) => [w.id, w.code, w.peerOrigin]), [[asked.body.requestId, asked.body.code, b.origin]], 'a page opened later can show the code again');
  assert.ok(!JSON.stringify(waiting).includes('laim'), 'no secret in the list');

  assert.equal((await b.desk(`/machines/links/requests/${asked.body.requestId}/approve`, 'POST')).status, 200);
  const [link] = await until('the link here', async () => { const { links } = (await a.desk('/machines/links')).body; return links.length && links; });
  assert.deepEqual([link.machineId, link.origin], [idB, b.origin]);
  const there = (await b.desk('/machines/links')).body;
  assert.deepEqual([there.links.map((l) => l.machineId), there.requests], [[idA], []]);
  assert.deepEqual((await a.desk('/machines/links')).body.outbound, []);
  // A page that was still open hears the same answer, however often it asks.
  for (let i = 0; i < 2; i++) assert.equal((await a.desk('/machines/links/complete', 'POST', { requestId: asked.body.requestId })).status, 200);

  // Cancelled: approving it there afterwards links nothing.
  assert.equal((await a.desk(`/machines/links/${idB}/unlink`, 'POST')).status, 200);
  const dropped = await a.desk('/machines/links/request', 'POST', { origin: b.origin });
  assert.equal(dropped.status, 201, JSON.stringify(dropped.body));
  assert.equal((await a.desk(`/machines/links/requests/${dropped.body.requestId}/cancel`, 'POST')).status, 200);
  assert.deepEqual((await a.desk('/machines/links')).body.outbound, []);
  assert.equal((await b.desk(`/machines/links/requests/${dropped.body.requestId}/approve`, 'POST')).status, 200);
  await new Promise((r) => setTimeout(r, 5000)); // two of the checks that would have finished it
  assert.deepEqual((await a.desk('/machines/links')).body.links, []);
});

test('finding the port: https on 8445 behind another site on 443, an old P9, a port as typed, and nothing there', async () => {
  const peer = randomUUID();
  let sites = {}, calls = [];
  const fetch = async (url, init) => {
    const { origin } = new URL(url);
    calls.push(init.method + ' ' + origin);
    const site = sites[origin];
    if (!site) throw new TypeError('fetch failed');
    if (init.method === 'GET') return Response.json(site.body, { status: site.status });
    return site.status === 405
      ? Response.json({ requestId: randomUUID(), code: '123456', name: 'Server', machineId: peer }, { status: 201 })
      : Response.json(site.body, { status: site.status });
  };
  const db = new DatabaseSync(':memory:');
  const links = createMachineLinks({ db, machine: { read: () => ({ id: randomUUID(), name: 'Laptop' }) }, remote: null, fetch });
  const host = 'https://server.tail1234.ts.net', p9 = { status: 405, body: { error: 'request-refused' } };
  const ask = async (origin) => { calls = []; const r = await links.askToLink(origin, 'desktop'); return [r.status, r.peerOrigin ?? r.error, calls.filter((c) => c.startsWith('POST'))]; };

  sites = { [host]: { status: 200, body: { hello: 'another site' } }, [host + ':8445']: p9 };
  assert.deepEqual(await ask(host), [201, host + ':8445', ['POST ' + host + ':8445']], 'only P9 is sent a request');
  sites = { [host]: p9, [host + ':8445']: p9 };
  assert.equal((await ask(host))[1], host, '443 first');
  sites = { [host + ':8443']: { status: 401, body: { error: 'login-required' } } };
  assert.deepEqual((await ask(host)).slice(0, 2), [502, 'login-required'], 'a P9 too old to link is found, and says so');
  sites = { [host]: p9 };
  assert.deepEqual(await ask(host + ':8445'), [503, 'peer-unreachable', ['POST ' + host + ':8445']]);
  assert.deepEqual(calls, ['POST ' + host + ':8445'], 'a port that was typed is the only one asked');
  sites = {};
  assert.deepEqual((await ask(host)).slice(0, 2), [503, 'peer-unreachable']);
  assert.deepEqual([(await links.askToLink('http://server.localhost', 'desktop')).error, calls.length > 0], ['invalid-origin', true]);
});

test('a phone signed out while its link request waits: no page finishes it, and one signed out during the port search sends none', async () => {
  const peer = randomUUID(), origin = 'https://laptop.tail1.ts.net:8445', requestId = randomUUID();
  let signedIn = true, posts = [], during = () => {};
  const fetch = async (url, init) => {
    const { pathname } = new URL(url);
    if (init.method === 'GET') { during(); return Response.json({ error: 'request-refused' }, { status: 405 }); }
    posts.push(pathname);
    if (pathname === '/machines/link') return Response.json({ requestId, code: '123456', name: 'Laptop', machineId: peer }, { status: 201 });
    during();
    return Response.json({ machineId: peer, name: 'Laptop', tokenForPeer: 't'.repeat(43) });
  };
  const start = () => createMachineLinks({ db: new DatabaseSync(':memory:'), machine: { read: () => ({ id: randomUUID(), name: 'Server' }) }, remote: null, fetch });
  const asPhone = (work) => authority.run(() => signedIn, work);

  // The desktop's page has the code on screen and keeps asking after the phone was removed.
  let links = start();
  assert.equal((await asPhone(() => links.askToLink(origin, 'phone'))).status, 201);
  assert.deepEqual([links.waiting(), links.list().outbound.map((o) => o.id)], [true, [requestId]], 'a Temporary P9 stays up for it');
  signedIn = false;
  assert.deepEqual([links.waiting(), links.list().outbound], [false, []]);
  posts = [];
  assert.equal((await links.finishRequest(requestId, 'desktop')).status, 404);
  assert.deepEqual([posts, links.list().links], [[], []]);

  // Removed while the desktop page's call is on its way.
  links = start(); signedIn = true;
  await asPhone(() => links.askToLink(origin, 'phone'));
  during = () => { signedIn = false; };
  assert.equal((await links.finishRequest(requestId, 'desktop')).status, 404);
  assert.deepEqual(links.list().links, []);

  // Removed while P9 looks for the port.
  links = start(); signedIn = true; posts = [];
  await assert.rejects(asPhone(() => links.askToLink('https://laptop.tail1.ts.net', 'phone')), /session-ended/);
  assert.deepEqual(posts, []);
});

test("linking prefers the tailnet address over a public DNS answer and checks the certificate against the name", { skip: process.platform === 'win32' && 'the stand-in tailscale is a shell script' }, async (t) => {
  const fake = await fakeTailscale(), { workspace: dir } = await fixture(), before = process.env.PATH, trusted = tls.getCACertificates();
  const name = 'server.tail1234.ts.net', pem = (file) => path.join(dir, file);
  execFileSync('openssl', ['req', '-x509', '-newkey', 'ec', '-pkeyopt', 'ec_paramgen_curve:prime256v1', '-nodes', '-days', '2', '-subj', '/CN=' + name, '-addext', 'subjectAltName=DNS:' + name, '-keyout', pem('key.pem'), '-out', pem('cert.pem')], { stdio: 'ignore' });
  const cert = readFileSync(pem('cert.pem'), 'utf8'), peer = randomUUID(), seen = [];
  const site = createServer({ key: readFileSync(pem('key.pem')), cert }, (req, res) => {
    let body = '';
    req.on('data', (chunk) => { body += chunk; }).on('end', () => {
      // The first link waits for its approval, and P9 checks on it every 2 s by itself: not a call this test makes.
      if (!req.url.endsWith('/complete')) seen.push([req.method, req.url, req.headers.host, body.length > 0]);
      const answer = (status, value, headers = {}) => res.writeHead(status, { 'content-type': 'application/json', ...headers }).end(JSON.stringify(value));
      if (req.url.endsWith('/complete')) return answer(200, { machineId: peer, name: 'Server', tokenForPeer: 'p'.repeat(32) });
      if (req.url === '/machines/link') return answer(201, { requestId: randomUUID(), code: '123456', name: 'Server', machineId: peer });
      if (req.url === '/auth/pass') return answer(200, { csrf: 'c' }, { 'set-cookie': ['other=1', 'p9s=token; HttpOnly'] });
      if (req.url === '/odd') return answer(999, {});
      if (req.url === '/away') return answer(302, {}, { location: 'https://elsewhere.example' });
      return answer(200, { cookie: req.headers.cookie });
    });
  });
  await new Promise((resolve) => site.listen(0, '127.0.0.1', resolve));
  const { port } = site.address(), at = (host) => `https://${host}:${port}`;
  process.env.PATH = fake.env.PATH; tls.setDefaultCACertificates([...trusted, cert]);
  t.after(() => { process.env.PATH = before; tls.setDefaultCACertificates(trusted); site.closeAllConnections(); site.close(); });
  const peers = (...hosts) => fake.status({ ...STATUS, Peer: Object.fromEntries(hosts.map((host, i) => ['key' + i, { DNSName: host + '.', TailscaleIPs: ['127.0.0.1'] }])) });
  const links = createMachineLinks({ db: new DatabaseSync(':memory:'), machine: { read: () => ({ id: randomUUID(), name: 'Laptop' }) } });
  const ask = async (origin) => { const r = await links.askToLink(origin, 'desktop'); return [r.status, r.error]; };

  await peers(name, 'impostor.tail1234.ts.net', 'shared.tail9999.ts.net');
  // Stand in for system DNS giving a public address with no listener in the test network.
  const lookup = dns.lookup;
  const publicLookups = t.mock.method(dns, 'lookup', (host, options, callback) => {
    if (host !== name) return lookup(host, options, callback);
    const address = '203.0.113.42';
    queueMicrotask(() => options.all ? callback(null, [{ address, family: 4 }]) : callback(null, address, 4));
  });
  const requested = await links.askToLink(at(name), 'desktop');
  assert.equal(requested.status, 201, requested.error);
  assert.deepEqual(seen, [['POST', '/machines/link', name + ':' + port, true]]);
  const completed = await links.finishRequest(requested.requestId, 'desktop');
  assert.equal(completed.status, 200, completed.error);
  assert.equal(completed.link.machineId, peer);
  assert.ok(publicLookups.mock.calls.every(({ arguments: [host] }) => host !== name), 'system DNS is bypassed for the known peer');

  // The desktop window's own calls to a linked machine get there too, with its cookie, and follow no redirect.
  const chat = createPeerChat({ daemonRequest: async () => ({ status: 200, body: { pass: 'p', origin: at(name) } }) });
  assert.deepEqual(await chat.request('state', peer, 'GET', '/machine', undefined, undefined, 5000), { status: 200, body: { cookie: 'p9s=token' } });
  assert.equal(readFileSync(path.join(fake.env.PATH.split(path.delimiter)[0], 'args'), 'utf8').split('\n').filter((call) => call.startsWith('status')).length, 1, 'three calls to one machine ask tailscale once');
  for (const route of ['/away', '/odd']) assert.equal((await chat.request('state', peer, 'GET', route, undefined, undefined, 5000)).status, 503, route);

  seen.length = 0;
  assert.deepEqual(await ask(at('impostor.tail1234.ts.net')), [503, 'peer-unreachable'], 'the certificate is for another name');
  assert.deepEqual(await ask(at('shared.tail9999.ts.net')), [503, 'name-not-found'], 'a machine of another tailnet');
  const calls = () => readFileSync(path.join(fake.env.PATH.split(path.delimiter)[0], 'args'), 'utf8').split('\n').filter((call) => call.startsWith('status')).length;
  const beforeMiss = calls();
  assert.deepEqual(await ask(at('nobody.tail1234.ts.net')), [503, 'name-not-found']);
  assert.deepEqual(await ask('https://nobody.tail1234.ts.net'), [503, 'name-not-found'], 'said the same with no port typed');
  assert.equal(calls() - beforeMiss, 1, 'repeated calls to an unlisted peer share one Tailscale lookup');
  assert.deepEqual(seen, []);
  await new Promise((resolve) => { site.closeAllConnections(); site.close(resolve); });
  assert.deepEqual(await ask(at(name)), [503, 'peer-unreachable'], 'a known name with nothing there did not answer');
});
