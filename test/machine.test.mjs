// Daemon machine identity, version check and hold switch: GET/POST /machine, persistence across restarts,
// protocol compatibility checks and remote listener access.
import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { chromium } from '@playwright/test';
import { daemon, restart, remoteDaemon, passkeyDevice, enrollDevice, http, authenticated, stopChild } from './helpers.mjs';
import { MULTI_MACHINE_PROTOCOL, MACHINE_KINDS, MACHINE_KIND_ICON, MACHINE_ICONS, checkMachineVersion, parseMachinePatch } from '../packages/protocol/index.mjs';
import { chatRoutes, NEXT_ACTIONS } from '../apps/desktop/chat-routes.mjs';

const req = async (instance, route, method = 'GET', body) => {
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

test('protocol version check and machine patch validation', () => {
  assert.equal(MULTI_MACHINE_PROTOCOL, 1);
  assert.deepEqual(MACHINE_KINDS, ['server', 'desktop', 'laptop']);
  assert.equal(MACHINE_KIND_ICON.server, 'server');
  assert.equal(MACHINE_KIND_ICON.desktop, 'monitor');
  assert.equal(MACHINE_KIND_ICON.laptop, 'laptop');
  for (const icon of Object.values(MACHINE_KIND_ICON)) assert.ok(MACHINE_ICONS.includes(icon));

  // Missing, null or lower protocol reports too old.
  for (const old of [null, undefined, {}, { version: '0.1.9' }, { protocol: 0, version: '0.1.10' }]) {
    const r = checkMachineVersion(old);
    assert.equal(r.ok, false);
    assert.equal(r.reason, 'too-old');
    assert.equal(r.message, 'too old: update first, then connect');
  }
  assert.deepEqual(checkMachineVersion({ protocol: MULTI_MACHINE_PROTOCOL, version: '0.2.0' }), { ok: true, protocol: MULTI_MACHINE_PROTOCOL, version: '0.2.0' });
  assert.deepEqual(checkMachineVersion({ protocol: MULTI_MACHINE_PROTOCOL + 1, version: '0.3.0' }), { ok: true, protocol: MULTI_MACHINE_PROTOCOL + 1, version: '0.3.0' });

  // Patch validation accepts valid fields and rejects unknown keys or bad values.
  assert.deepEqual(parseMachinePatch({ hold: true }), { hold: true });
  assert.deepEqual(parseMachinePatch({ name: '  Studio Box  ', kind: 'desktop', icon: 'rocket', hold: false }), { name: 'Studio Box', kind: 'desktop', icon: 'rocket', hold: false });
  assert.deepEqual(parseMachinePatch({ name: '', icon: '' }), { name: '', icon: '' });
  for (const bad of [null, [], {}, { extra: 1 }, { hold: 'yes' }, { kind: 'phone' }, { icon: 'not-an-icon' }, { name: 'a'.repeat(65) }, { name: 'bad\nname' }]) {
    assert.equal(parseMachinePatch(bad), null, 'refuses ' + JSON.stringify(bad));
  }

  assert.ok(NEXT_ACTIONS.includes('machine'));
  const routes = chatRoutes([]);
  assert.deepEqual(routes.machine({}), ['GET', '/machine']);
  assert.deepEqual(routes.machine({ hold: true }), ['POST', '/machine', { hold: true }]);
  assert.equal(routes.machine({ extra: true }), false);
});

test('daemon GET/POST /machine keeps stable id, name, kind, icon and hold across restarts', { timeout: 90000 }, async (t) => {
  const first = await daemon(t);
  const initial = await req(first, '/machine');
  assert.equal(initial.status, 200, JSON.stringify(initial.body));
  assert.match(initial.body.id, /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/);
  assert.equal(initial.body.protocol, MULTI_MACHINE_PROTOCOL);
  assert.equal(typeof initial.body.version, 'string');
  assert.equal(initial.body.hold, false);
  assert.ok(MACHINE_KINDS.includes(initial.body.kind));
  assert.equal(initial.body.icon, MACHINE_KIND_ICON[initial.body.kind]);
  assert.equal(initial.body.name, initial.body.hostname);
  assert.equal(checkMachineVersion(initial.body).ok, true);

  // Invalid patches are refused without changing state.
  assert.equal((await req(first, '/machine', 'POST', { kind: 'tablet' })).status, 400);
  assert.equal((await req(first, '/machine', 'POST', { hold: 'on' })).status, 400);
  assert.equal((await req(first, '/machine', 'POST', {})).status, 400);

  // Valid update persists across restart while keeping the same machine id.
  const updated = await req(first, '/machine', 'POST', { name: 'Build Box', kind: 'laptop', icon: 'terminal', hold: true });
  assert.equal(updated.status, 200, JSON.stringify(updated.body));
  assert.equal(updated.body.id, initial.body.id);
  assert.equal(updated.body.name, 'Build Box');
  assert.equal(updated.body.customName, 'Build Box');
  assert.equal(updated.body.kind, 'laptop');
  assert.equal(updated.body.icon, 'terminal');
  assert.equal(updated.body.customIcon, 'terminal');
  assert.equal(updated.body.hold, true);

  await stopChild(first.child);
  const second = await restart(t, first, 'state-2');
  const after = await req(second, '/machine');
  assert.equal(after.status, 200);
  assert.equal(after.body.id, initial.body.id);
  assert.equal(after.body.name, 'Build Box');
  assert.equal(after.body.kind, 'laptop');
  assert.equal(after.body.icon, 'terminal');
  assert.equal(after.body.hold, true);

  // Clearing custom name and icon falls back to hostname and kind default.
  const reset = await req(second, '/machine', 'POST', { name: '', icon: '', hold: false });
  assert.equal(reset.status, 200);
  assert.equal(reset.body.name, reset.body.hostname);
  assert.equal(reset.body.icon, MACHINE_KIND_ICON.laptop);
  assert.equal(reset.body.hold, false);
});

test('remote listener requires auth for /machine, allows signed-in read/update and leaks no workspace path', { timeout: 90000 }, async (t) => {
  const srv = await remoteDaemon(t);
  assert.equal((await srv.remote('/machine')).status, 401);
  assert.equal((await srv.remote('/machine', { method: 'POST', body: { hold: true }, headers: { 'x-p9-op': randomUUID() } })).status, 401);

  const browser = await chromium.launch();
  t.after(() => browser.close());
  const phone = await passkeyDevice(browser, srv, 'Phone');
  const session = await enrollDevice(srv, phone);

  const read = await srv.remote('/machine', { session });
  assert.equal(read.status, 200, JSON.stringify(read.body));
  assert.equal(read.body.protocol, MULTI_MACHINE_PROTOCOL);
  assert.equal(read.body.hold, false);
  assert.equal('workspace' in read.body, false);
  assert.equal('from' in read.body, false);

  // Missing CSRF on a remote write is refused.
  const noCsrf = await srv.remote('/machine', { method: 'POST', body: { hold: true }, headers: { cookie: 'p9s=' + session.token } });
  assert.equal(noCsrf.status, 403);

  // Signed-in write with CSRF updates hold and is visible on the desktop socket too.
  const held = await srv.remote('/machine', { method: 'POST', session, body: { hold: true } });
  assert.equal(held.status, 200, JSON.stringify(held.body));
  assert.equal(held.body.hold, true);
  assert.equal((await srv.desk('/machine')).body.hold, true);
});
