// Link a machine over ssh (apps/server/link-over-ssh.mjs): the daemon logs in with ssh and approves its own link request on the
// other machine's P9. Two real daemons, with test/fake-ssh.mjs as `ssh` first on the asking one's PATH.
import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import os from 'node:os';
import { createServer } from 'node:http';
import { DatabaseSync } from 'node:sqlite';
import { createHash, randomUUID } from 'node:crypto';
import { chmod, mkdir, mkdtemp, readFile, readdir, symlink, writeFile } from 'node:fs/promises';
import { chatRoutes } from '../apps/desktop/chat-routes.mjs';
import { createMachineLinks } from '../apps/server/machine-links.mjs';
import { openLedger } from '../apps/server/ledger.mjs';
import { tailnet } from '../apps/server/tailnet.mjs';
import { fakeTailscale, HOST } from './fake-tailscale.mjs';
import { daemon, http, authenticated, ledgerPath, remoteDaemon, root } from './helpers.mjs';

const PASSWORD = 'correct horse battery';
const skip = process.platform === 'win32';

// The other machine as ssh sees it: its $XDG_RUNTIME_DIR, holding the state folder of the daemon that runs there.
async function sshTo(state = null) {
  const top = await mkdtemp(path.join(os.tmpdir(), 'p9-ls-')), runtime = path.join(top, 'there'), bin = path.join(top, 'bin'), log = path.join(top, 'ssh.log'), install = path.join(top, 'install');
  await mkdir(runtime); await mkdir(bin);
  if (state) await symlink(state, path.join(runtime, 'p9-foundation'));
  await writeFile(path.join(bin, 'ssh'), `#!/bin/sh\nFAKE_RUNTIME='${runtime}' FAKE_SSH_LOG='${log}' FAKE_PASSWORD='${PASSWORD}' FAKE_INSTALL='${install}' FAKE_HOME='${top}' exec '${process.execPath}' '${path.join(root, 'test/fake-ssh.mjs')}' "$@"\n`);
  await chmod(path.join(bin, 'ssh'), 0o755);
  return { bin, runtime, env: { PATH: bin + path.delimiter + process.env.PATH },
    install: (script) => writeFile(install, script),
    calls: async () => (await readFile(log, 'utf8').catch(() => '')).trim().split('\n').filter(Boolean).map((line) => JSON.parse(line)) };
}
const deskOf = (d) => async (route, method = 'GET', body) => {
  const r = await http({ socketPath: d.credentials.socketPath, route, method, body: body && JSON.stringify(body), timeout: 20000,
    headers: { ...authenticated(d.credentials), ...(body ? { 'content-type': 'application/json' } : {}) } });
  return { status: r.status, body: JSON.parse(r.text) };
};
const tmux = async () => ({ args: ['--tmux-socket', 'p9t-' + randomUUID().slice(0, 8)] });
// Starts the link and waits for its end; every state it was seen in comes along.
async function link(desk, body) {
  const started = await desk('/machines/links/ssh', 'POST', body);
  assert.equal(started.status, 202, JSON.stringify(started.body));
  const seen = [];
  for (const end = Date.now() + 90000; Date.now() < end;) {
    const { body: state } = await desk('/machines/links/ssh');
    seen.push(state);
    if (!['connecting', 'installing', 'updating', 'address', 'linking'].includes(state.phase)) return { ...state, seen };
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  assert.fail('the link did not end: ' + JSON.stringify(seen.at(-1)));
}
const linked = async (desk) => (await desk('/machines/links')).body;
const passes = async (desk, id) => (await desk('/machines/links/' + id + '/pass', 'POST')).status;

test('Link over ssh approves only its own request, both machines hold working tokens, and Link again changes nothing', { timeout: 120000, skip }, async (t) => {
  const b = await remoteDaemon(t), ssh = await sshTo(b.state), a = await remoteDaemon(t, { setup: () => ({ env: ssh.env }) });
  // Another machine's request is already waiting there.
  const other = await http({ port: b.port, route: '/machines/link', method: 'POST', headers: { host: new URL(b.origin).host, 'content-type': 'application/json' },
    body: JSON.stringify({ machineId: randomUUID(), name: 'Other', origin: null, claimHash: createHash('sha256').update('x').digest('hex') }) });
  assert.equal(other.status, 201, other.text);
  assert.equal((await a.desk('/machines/links/ssh')).body.phase, 'idle');

  const done = await link(a.desk, { ssh: 'machine-b' });
  assert.equal(done.phase, 'done', JSON.stringify(done));
  const [atA, atB] = [await linked(a.desk), await linked(b.desk)];
  assert.deepEqual(atA.links.map((l) => [l.machineId, l.origin]), [[done.machineId, b.origin]]);
  assert.deepEqual(atB.links.map((l) => l.origin), [a.origin]);
  assert.deepEqual(atB.requests.map((r) => [r.id, r.state]), [[JSON.parse(other.text).requestId, 'pending']], 'the other request still waits');
  assert.equal(await passes(a.desk, atA.links[0].machineId), 200);
  assert.equal(await passes(b.desk, atB.links[0].machineId), 200);

  const again = await link(a.desk, { ssh: 'machine-b' });
  assert.equal(again.phase, 'done');
  assert.deepEqual([(await linked(a.desk)).links, (await linked(b.desk)).links], [atA.links, atB.links], 'the link there already is kept');

  // Half a link: the other machine forgot this one. Link ends this side's half and makes a whole one.
  const db = new DatabaseSync(ledgerPath(b));
  db.prepare("UPDATE machine_links SET state = 'unlinked', inbound_hash = NULL, outbound_token = NULL").run(); db.close();
  assert.equal((await link(a.desk, { ssh: 'machine-b' })).phase, 'done');
  assert.equal(await passes(a.desk, atA.links[0].machineId), 200);
  assert.equal(await passes(b.desk, atB.links[0].machineId), 200);
  // The ssh forward and its folder are gone.
  const control = (await ssh.calls()).flatMap((call) => call.argv).find((arg) => arg.startsWith('ControlPath=/')).slice('ControlPath='.length);
  assert.deepEqual((await readdir(path.dirname(control)).catch(() => [])).filter((name) => name.startsWith('link-')), []);
});

test('Link over ssh asks for the password once it is needed, and the password is in no row, log line, argument or state', { timeout: 120000, skip }, async (t) => {
  const b = await remoteDaemon(t), ssh = await sshTo(b.state), a = await remoteDaemon(t, { setup: () => ({ env: ssh.env }) });
  let logged = ''; a.child.stderr.on('data', (chunk) => { logged += chunk; }); a.child.stdout.on('data', (chunk) => { logged += chunk; });
  const first = await link(a.desk, { ssh: 'password-b' });
  assert.deepEqual([first.phase, first.error], ['password', 'ssh-login-needed']);
  const wrong = await link(a.desk, { ssh: 'password-b', password: 'not the one' });
  assert.deepEqual([wrong.phase, wrong.error], ['password', 'wrong-password']);
  assert.equal((await ssh.calls()).filter((call) => 'askpass' in call && call.askpass === 0).length, 1, 'a wrong password goes to ssh once');
  assert.deepEqual((await linked(a.desk)).links, []);
  const right = await link(a.desk, { ssh: 'password-b', password: PASSWORD });
  assert.equal(right.phase, 'done', JSON.stringify(right));
  const calls = await ssh.calls();
  assert.ok(calls.every((call) => !(call.leaked ?? []).length), 'no environment variable of ssh holds it');
  for (const [where, text] of [['ssh arguments', JSON.stringify(calls)], ['states', JSON.stringify([first, wrong, right])], ['daemon log', logged],
    ['ledger', (await Promise.all(['', '-wal'].map((end) => readFile(ledgerPath(a) + end).catch(() => Buffer.alloc(0))))).map((file) => file.toString('latin1')).join('')]]) {
    for (const secret of [PASSWORD, 'not the one']) assert.ok(!text.includes(secret), where);
  }
});

test('Link over ssh says what stopped it: a changed host key, no answer, a refused body, a second link at once', { timeout: 60000, skip }, async (t) => {
  const ssh = await sshTo(), a = await remoteDaemon(t, { setup: () => ({ env: ssh.env }) });
  const changed = await link(a.desk, { ssh: 'changed-b' });
  assert.deepEqual([changed.phase, changed.error], ['failed', 'ssh-host-key-changed']);
  assert.match(changed.knownHosts.file, /known_hosts$/);
  const unreachable = await link(a.desk, { ssh: 'unreachable-b' });
  assert.deepEqual([unreachable.phase, unreachable.error], ['failed', 'server-unreachable']);
  for (const body of [{}, { ssh: '-oProxyCommand=x' }, { ssh: 'a b' }, { ssh: 'b', password: 7 }, { ssh: 'b', password: 'two\nlines' }, { ssh: 'b', update: 'yes' }, { ssh: 'b', more: 1 }]) {
    assert.equal((await a.desk('/machines/links/ssh', 'POST', body)).status, 400, JSON.stringify(body));
  }
  const [one, two] = await Promise.all([a.desk('/machines/links/ssh', 'POST', { ssh: 'unreachable-1' }), a.desk('/machines/links/ssh', 'POST', { ssh: 'unreachable-2' })]);
  assert.deepEqual([one.status, two.status].sort(), [202, 409]);
  // The page's side: only these shapes reach the daemon.
  const route = chatRoutes(['claude']).machineLink;
  assert.deepEqual(route({ ssh: null }), ['GET', '/machines/links/ssh']);
  assert.deepEqual(route({ ssh: 'b', password: 'x' }), ['POST', '/machines/links/ssh', { ssh: 'b', password: 'x' }]);
  assert.equal(route({ ssh: 'b', origin: 'https://b.example' }), false);
  assert.equal(route({ ssh: null, password: 'x' }), false);
});

test('Link over ssh installs P9 where there is none, and says what an admin has to do first', { timeout: 120000, skip }, async (t) => {
  const b = await remoteDaemon(t), ssh = await sshTo(), a = await remoteDaemon(t, { setup: () => ({ env: ssh.env }) });
  await ssh.install('cat > /dev/null; echo "P9_ADMIN need tmux (keeps the terminals)"; echo "P9_ADMIN command apt install -y tmux"; exit 5\n');
  const admin = await link(a.desk, { ssh: 'machine-b' });
  assert.deepEqual([admin.phase, admin.error, admin.where, admin.command], ['step', 'needs-admin', 'there', 'sudo apt install -y tmux'], JSON.stringify(admin));
  await ssh.install('cat > /dev/null; echo "no room left"; exit 1\n');
  const failed = await link(a.desk, { ssh: 'machine-b' });
  assert.deepEqual([failed.phase, failed.error], ['failed', 'install-failed'], JSON.stringify(failed));
  await ssh.install(`cat > /dev/null; echo "P9_INSTALL unpacked"; ln -s '${b.state}' '${path.join(ssh.runtime, 'p9-foundation')}'; echo "P9_INSTALL done"\n`);
  const done = await link(a.desk, { ssh: 'machine-b' });
  assert.equal(done.phase, 'done', JSON.stringify(done));
  assert.ok(done.seen.some((state) => state.phase === 'installing'));
  assert.equal((await linked(b.desk)).links.length, 1);
});

test('Link over ssh to a P9 from before private addresses says too old, and links nothing', { timeout: 60000, skip }, async (t) => {
  const state = await mkdtemp(path.join(os.tmpdir(), 'p9-old-')), socketPath = path.join(state, 'daemon.sock'), asked = [];
  const old = createServer((req, res) => {
    asked.push(req.method + ' ' + req.url);
    const body = { '/health': { status: 'ok' }, '/machine': { id: randomUUID(), name: 'Old Box', version: '0.1.9' } }[req.url];
    res.writeHead(body ? 200 : 404, { 'content-type': 'application/json' }).end(JSON.stringify(body ?? { error: 'not-found' }));
  });
  await new Promise((resolve) => old.listen(socketPath, resolve));
  t.after(() => new Promise((resolve) => { old.close(resolve); old.closeAllConnections(); }));
  await writeFile(path.join(state, 'desktop.json'), JSON.stringify({ socketPath, cookie: 'a'.repeat(64), csrf: 'b'.repeat(64) }));
  const ssh = await sshTo(state), a = await remoteDaemon(t, { setup: () => ({ env: ssh.env }) });
  const end = await link(a.desk, { ssh: 'machine-b' });
  assert.deepEqual([end.phase, end.error, end.version, end.name], ['old', 'too-old', '0.1.9', 'Old Box'], JSON.stringify(end));
  assert.deepEqual(asked.filter((line) => !line.startsWith('GET')), [], 'nothing was changed there');
});

test('Link over ssh names the machine a missing Tailscale step is on, and turns nothing else on', { timeout: 60000, skip }, async (t) => {
  const there = await fakeTailscale(), b = await daemon(t, undefined, false, async () => ({ ...(await tmux()), env: there.env }));
  const ssh = await sshTo(b.state), here = await fakeTailscale();
  const a = await daemon(t, undefined, false, async () => ({ ...(await tmux()), env: { PATH: ssh.bin + path.delimiter + here.env.PATH } })), desk = deskOf(a);
  await there.refuse('denied');
  const operator = await link(desk, { ssh: 'machine-b' });
  assert.deepEqual([operator.phase, operator.error, operator.where], ['step', 'no-operator', 'there'], JSON.stringify(operator));
  assert.match(operator.command, /^sudo tailscale set --operator/);
  assert.equal((await desk('/machines/address')).body.on, false, 'this machine is not touched before the other one is ready');
  await there.refuse(null); await here.refuse('enable');
  const certificates = await link(desk, { ssh: 'machine-b' });
  assert.deepEqual([certificates.phase, certificates.error, certificates.where], ['step', 'no-certificates', 'here'], JSON.stringify(certificates));
  assert.match(certificates.link, /^https:\/\/login\.tailscale\.com\//);
  assert.equal((await deskOf(b)('/machines/address')).body.origin, 'https://' + HOST, 'the step that worked stays');
});

test('the list has only this person\'s own computers, with those unseen for 30 days marked older', { skip }, async (t) => {
  const fake = await fakeTailscale(), day = 24 * 3600_000, now = Date.now(), seen = (days) => new Date(now - days * day).toISOString(), before = process.env.PATH;
  process.env.PATH = fake.env.PATH; t.after(() => { process.env.PATH = before; });
  const peer = (name, extra = {}) => ({ HostName: name, DNSName: name + '.tail1234.ts.net.', OS: 'linux', UserID: 1, Online: true, LastSeen: '0001-01-01T00:00:00Z', ...extra });
  await fake.status({ BackendState: 'Running', MagicDNSSuffix: 'tail1234.ts.net', Self: { DNSName: HOST + '.', UserID: 1 }, Peer: Object.fromEntries([
    peer('my-laptop'), peer('my-tower', { OS: 'windows', Online: false, LastSeen: seen(3) }), peer('my-mac', { OS: 'macOS' }),
    peer('my-attic', { Online: false, LastSeen: seen(31) }), peer('my-phone', { OS: 'iOS' }), peer('my-tv', { OS: 'android' }),
    peer('their-server', { UserID: 2 }), peer('the-ci', { Tags: ['tag:ci'] }), peer('nameless', { DNSName: '' }), peer('odd', { DNSName: '-x$(id).ts.net.' }),
  ].map((entry, i) => ['key' + i, entry])) });
  const { suffix, machines, error } = await tailnet({ hosts: ['My-Laptop', 'other'], now });
  assert.deepEqual([suffix, error], ['tail1234.ts.net', undefined]);
  assert.deepEqual(machines.map((m) => [m.name, m.os, m.online, m.older, m.host]), [
    ['my-laptop', 'linux', true, false, 'My-Laptop'], ['my-mac', 'macos', true, false, 'my-mac.tail1234.ts.net'],
    ['my-attic', 'linux', false, true, 'my-attic.tail1234.ts.net'], ['my-tower', 'windows', false, false, 'my-tower.tail1234.ts.net']]);
  await fake.status({ BackendState: 'Stopped', MagicDNSSuffix: 'tail1234.ts.net' });
  assert.deepEqual(await tailnet(), { suffix: 'tail1234.ts.net', machines: [], error: 'tailscale-off' });
  process.env.PATH = path.join(os.tmpdir(), 'no-such-folder');
  assert.equal((await tailnet()).error, 'no-tailscale');
});

test('a linked machine\'s new address is taken over at the next sync, and only one that can be its own', async () => {
  const made = (id, origin) => {
    const db = openLedger(':memory:').db, sent = [];
    const links = createMachineLinks({ db, machine: { read: () => ({ id, name: 'Here' }) }, remote: { origin }, now: () => 1, fetch: async (url, init) => { sent.push([url, JSON.parse(init.body)]); return answer(); } });
    return { db, links, sent };
  };
  let answer = () => Response.json({ devices: [] });
  const here = made(randomUUID(), 'https://here.tail1234.ts.net');
  const add = here.db.prepare("INSERT INTO machine_links (machine_id, name, origin, outbound_token, inbound_hash, state, created, updated) VALUES (?, ?, ?, 'token', 'hash', 'active', 1, 1)");
  add.run('peer', 'Peer', 'https://peer.tail1234.ts.net'); add.run('third', 'Third', 'https://third.tail1234.ts.net');
  const row = () => here.db.prepare("SELECT * FROM machine_links WHERE machine_id = 'peer'").get();
  const told = (origin) => { here.links.receiveSync(row(), { devices: [], origin }); return row().origin; };
  assert.equal(told('https://peer.tail1234.ts.net:8443'), 'https://peer.tail1234.ts.net:8443');
  for (const refused of [null, undefined, 7, 'http://peer.tail1234.ts.net', 'https://peer.tail9999.ts.net', 'https://evil.example', 'https://here.tail1234.ts.net', 'https://third.tail1234.ts.net', 'https://x@peer.tail1234.ts.net']) {
    assert.equal(told(refused), 'https://peer.tail1234.ts.net:8443', String(refused));
  }
  // The other way round: the answer to this machine's own sync says it too, and each sync tells this machine's address.
  answer = () => Response.json({ devices: [], origin: 'https://peer-new.tail1234.ts.net' });
  await here.links.broadcastSync('third');
  assert.deepEqual(here.sent, [['https://peer.tail1234.ts.net:8443/machines/sync', { devices: [], origin: 'https://here.tail1234.ts.net' }]]);
  assert.equal(row().origin, 'https://peer-new.tail1234.ts.net');
});
