// Link a machine over ssh (apps/server/link-over-ssh.mjs): the daemon logs in with ssh and approves its own link request on the
// other machine's P9. Two real daemons, with test/fake-ssh.mjs as `ssh` first on the asking one's PATH.
import test, { describe } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import os from 'node:os';
import { connect } from 'node:net';
import { execFile, spawn } from 'node:child_process';
import { existsSync, readdirSync } from 'node:fs';
import { createServer } from 'node:http';
import { DatabaseSync } from 'node:sqlite';
import { createHash, randomUUID } from 'node:crypto';
import { chmod, mkdir, mkdtemp, readFile, readdir, rename, rm, stat, symlink, unlink, writeFile } from 'node:fs/promises';
import { chatRoutes } from '../apps/desktop/chat-routes.mjs';
import { CONTROL_DIR, connectServer, remoteDeps, remoteMode, sshCall } from '../apps/desktop/remote.mjs';
import { connectWindows, powershell, START } from '../apps/desktop/remote-windows.mjs';
import { asksPassword, createLinkOverSsh } from '../apps/server/link-over-ssh.mjs';
import { createMachineLinks } from '../apps/server/machine-links.mjs';
import { openLedger } from '../apps/server/ledger.mjs';
import { tailnet, tailscale } from '../apps/server/tailnet.mjs';
import { fakeTailscale, HOST } from './fake-tailscale.mjs';
import { daemon, http, authenticated, ledgerPath, remoteDaemon, root } from './helpers.mjs';
import { jump, openDist } from './next-live-shared.mjs';

const PASSWORD = 'correct horse battery';
const skip = process.platform === 'win32';

// The other machine as ssh sees it: its $XDG_RUNTIME_DIR, holding the state folder of the daemon that runs there.
async function sshTo(state = null) {
  const top = await mkdtemp(path.join(os.tmpdir(), 'p9-ls-')), runtime = path.join(top, 'there'), bin = path.join(top, 'bin'), log = path.join(top, 'ssh.log'), install = path.join(top, 'install'), start = path.join(top, 'start');
  await mkdir(runtime); await mkdir(bin);
  if (state) await symlink(state, path.join(runtime, 'p9-foundation'));
  await writeFile(path.join(bin, 'ssh'), `#!/bin/sh\nFAKE_RUNTIME='${runtime}' FAKE_SSH_LOG='${log}' FAKE_PASSWORD='${PASSWORD}' FAKE_INSTALL='${install}' FAKE_START='${start}' FAKE_HOME='${top}' exec '${process.execPath}' '${path.join(root, 'test/fake-ssh.mjs')}' "$@"\n`);
  await chmod(path.join(bin, 'ssh'), 0o755);
  return { bin, top, runtime, env: { PATH: bin + path.delimiter + process.env.PATH },
    install: (script) => writeFile(install, script), start: (script) => writeFile(start, script),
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
  return ended(desk);
}
async function ended(desk) {
  const seen = [];
  for (const end = Date.now() + 90000; Date.now() < end;) {
    const { body: state } = await desk('/machines/links/ssh');
    seen.push(state);
    if (!['connecting', 'installing', 'updating', 'address', 'linking'].includes(state.phase)) return { ...state, seen };
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  assert.fail('the link did not end: ' + JSON.stringify(seen.at(-1)));
}
// The folders a daemon's links left in the one all daemons here share; its process id is in their names.
const linkFolders = async (d, dir) => { assert.ok(d.child.pid > 0); return (await readdir(dir)).filter((name) => name.startsWith(`link-${d.child.pid}-`)); };
const linked = async (desk) => (await desk('/machines/links')).body;
const passes = async (desk, id) => (await desk('/machines/links/' + id + '/pass', 'POST')).status;

// Each test has daemons of its own. The tests after these set this process's own PATH, so they run one by one.
describe('Link over ssh', { concurrency: 3 }, () => {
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
  // The other machine has this one at an address it no longer has.
  const moved = new DatabaseSync(ledgerPath(b));
  moved.prepare("UPDATE machine_links SET origin = 'http://gone.p9.localhost:9' WHERE state = 'active'").run(); moved.close();
  assert.equal((await link(a.desk, { ssh: 'machine-b' })).phase, 'done');
  assert.deepEqual((await linked(b.desk)).links.map((l) => l.origin), [a.origin]);
  assert.equal(await passes(a.desk, atA.links[0].machineId), 200);
  assert.equal(await passes(b.desk, atB.links[0].machineId), 200);
  // The ssh forward and its folder are gone.
  const control = (await ssh.calls()).flatMap((call) => call.argv).find((arg) => arg.startsWith('ControlPath=/')).slice('ControlPath='.length);
  assert.deepEqual(await linkFolders(a, path.dirname(control)), []);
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

test('Link over ssh finds the P9 on a Mac, turns its address on, and never says a Mac has none', { timeout: 120000, skip }, async (t) => {
  const b = await remoteDaemon(t), ssh = await sshTo(), a = await remoteDaemon(t, { setup: () => ({ env: ssh.env }) });
  const home = path.join(ssh.top, '.p9');
  const none = await link(a.desk, { ssh: 'darwin-b' });
  assert.deepEqual([none.phase, none.error, typeof none.user], ['failed', 'mac-not-found', 'string'], JSON.stringify(none));
  // Files that can't be read there are the same to P9: it does not know, so it does not say there is none.
  await mkdir(path.join(home, 'p9-foundation'), { recursive: true });
  await writeFile(path.join(home, 'p9-foundation', 'desktop.json'), 'not json');
  assert.equal((await link(a.desk, { ssh: 'darwin-b' })).error, 'mac-not-found');
  await rm(home, { recursive: true });
  await mkdir(home);
  await symlink(b.state, path.join(home, 'p9-foundation'));
  // The same files on a machine that is no Mac are not P9's.
  await ssh.install('cat > /dev/null; exit 1\n');
  assert.equal((await link(a.desk, { ssh: 'machine-b' })).error, 'install-failed');
  const done = await link(a.desk, { ssh: 'darwin-b' });
  assert.equal(done.phase, 'done', JSON.stringify(done));
  assert.ok(!done.seen.some((state) => state.phase === 'installing'));
  assert.deepEqual((await linked(b.desk)).links.map((l) => l.origin), [a.origin]);
  // Remote Connect finds the same one.
  const window = await connectServer({ host: 'darwin-b', ssh: path.join(ssh.bin, 'ssh'), runtime: ssh.top });
  assert.equal((await window.check()).status, 'ok');
  assert.equal(window.background, false);
  await window.close();
});

test('Link over ssh says which user name ssh used, from the ssh config, this account or the one typed', { timeout: 60000, skip }, async (t) => {
  const ssh = await sshTo(), a = await remoteDaemon(t, { setup: () => ({ env: ssh.env }) });
  for (const [host, user] of [['password-config', 'configured'], ['password-name', 'tester'], ['sam@password-name', 'sam']]) {
    const asks = await link(a.desk, { ssh: host });
    assert.deepEqual([asks.phase, asks.error, asks.user], ['password', 'ssh-login-needed', user]);
    const wrong = await link(a.desk, { ssh: host, password: 'not the one' });
    assert.deepEqual([wrong.phase, wrong.error, wrong.user], ['password', 'wrong-password', user]);
  }
  const refused = await link(a.desk, { ssh: 'sam@keysonly' });
  assert.deepEqual([refused.phase, refused.error, refused.user], ['failed', 'ssh-refused', 'sam']);
});

test('Link over ssh to a machine that takes only keys says which user name it refused, and links with the right one', { timeout: 120000, skip }, async (t) => {
  const b = await remoteDaemon(t), ssh = await sshTo(b.state), a = await remoteDaemon(t, { setup: () => ({ env: ssh.env }) });
  const wrong = await link(a.desk, { ssh: 'keysonly-sam' });
  assert.deepEqual([wrong.phase, wrong.error, wrong.user], ['failed', 'ssh-refused', 'tester'], JSON.stringify(wrong));
  // What is typed is a user name and nothing else: never an option, a second word or another machine.
  for (const name of ['-oProxyCommand=x', 'sam x', '@']) {
    assert.equal((await a.desk('/machines/links/ssh', 'POST', { ssh: name + '@keysonly-sam' })).status, 400, name);
  }
  // A domain account has an @ of its own; the machine is what follows the last one.
  const domain = await link(a.desk, { ssh: 'sam@corp.example@keysonly-sam' });
  assert.deepEqual([domain.error, domain.user], ['ssh-refused', 'sam@corp.example']);
  const right = await link(a.desk, { ssh: 'sam@keysonly-sam' });
  assert.equal(right.phase, 'done', JSON.stringify(right));
  assert.ok((await ssh.calls()).every((call) => !('askpass' in call)), 'no password is asked for');
});

test('Link over ssh with an ssh too old to ask for a password says which user name a machine refused, too', { timeout: 60000, skip }, async (t) => {
  const ssh = await sshTo(), file = path.join(ssh.bin, 'ssh');
  await writeFile(file, (await readFile(file, 'utf8')).replace(' exec ', " FAKE_SSH_VERSION='OpenSSH_for_Windows_7.7p1' exec "));
  const a = await remoteDaemon(t, { setup: () => ({ env: { ...ssh.env, P9_SSH_NO_MASTER: '1' } }) });
  const wrong = await link(a.desk, { ssh: 'keysonly-sam' });
  assert.deepEqual([wrong.phase, wrong.error, wrong.user], ['failed', 'ssh-refused', 'tester'], JSON.stringify(wrong));
  // One that would take a password is another matter: this ssh can't give it.
  assert.equal((await link(a.desk, { ssh: 'password-b' })).error, 'ssh-key-needed');
});

test('Link over ssh gives the password to the machine it was typed for, never to a jump host on the way', { timeout: 60000, skip }, async (t) => {
  const b = await remoteDaemon(t), ssh = await sshTo(b.state), a = await remoteDaemon(t, { setup: () => ({ env: ssh.env }) });
  const asked = await link(a.desk, { ssh: 'password-via-asking', password: PASSWORD });
  assert.deepEqual((await ssh.calls()).filter((call) => 'jump' in call).map((call) => call.jump), [''], 'the jump host asked and got nothing');
  assert.deepEqual([asked.phase, asked.error], ['failed', 'ssh-jump-password'], JSON.stringify(asked));
  // A jump host that a key opens: only the machine itself asks.
  assert.equal((await link(a.desk, { ssh: 'password-via-key', password: PASSWORD })).phase, 'done');
});

test('a password question is answered only when it is that machine\'s', () => {
  const at = { user: 'sam', host: 'b.example', proxied: true };
  for (const prompt of ["sam@b.example's password: ", '(sam@b.example) Password: ', "(sam@b.example) sam@b.example's password: "]) assert.equal(asksPassword(prompt, at), true, prompt);
  for (const prompt of ["sam@jump's password: ", 'Password: ', "(sam@jump) sam@b.example's password: ", '(sam@b.example) Verification code: ', "Enter passphrase for key '~/.ssh/id_ed25519': "]) assert.equal(asksPassword(prompt, at), false, prompt);
  // No machine on the way: an older ssh leaves the name out of some questions.
  assert.equal(asksPassword('Password: ', { ...at, proxied: false }), true);
  assert.equal(asksPassword('(sam@password-box) Verification code: ', { user: 'sam', host: 'password-box', proxied: false }), false);
});

test('Link over ssh offers P9\'s own ssh key, so a machine that has it asks for no password', { timeout: 60000, skip }, async (t) => {
  const b = await remoteDaemon(t), ssh = await sshTo(b.state), config = path.join(ssh.top, 'config'), key = path.join(config, 'p9', 'ssh', 'p9_ed25519');
  const a = await remoteDaemon(t, { setup: () => ({ env: { ...ssh.env, XDG_CONFIG_HOME: config } }) });
  assert.equal((await link(a.desk, { ssh: 'password-key' })).phase, 'password');
  // Made in Remote Connect while this daemon runs.
  await mkdir(path.dirname(key), { recursive: true }); await mkdir(path.join(ssh.top, '.ssh'));
  await writeFile(key, 'x'); await writeFile(key + '.pub', 'ssh-ed25519 AAAA p9'); await writeFile(path.join(ssh.top, '.ssh', 'authorized_keys'), 'ssh-ed25519 AAAA p9\n');
  const done = await link(a.desk, { ssh: 'password-key' });
  assert.equal(done.phase, 'done', JSON.stringify(done));
});

test('Link over ssh approves only the request it sent, and says when a failed link ended the old one', { timeout: 120000, skip }, async (t) => {
  const b = await remoteDaemon(t), id = (await b.desk('/machine')).body.id;
  // Who answers at the https address the other machine names. It hands back that machine's id with a request of its own, made
  // from the one it was sent.
  let says = null, asked = null, swap = null, claimed = false;
  const front = createServer((req, res) => {
    void (async () => {
      let text = ''; for await (const chunk of req) text += chunk;
      if (says === 'many') return [201, { requestId: randomUUID(), code: '123456', name: 'B', machineId: id }];
      if (says !== 'swap' && (says !== 'claim-limit' || req.url !== '/machines/link')) return [429, { error: 'rate-limited' }];
      if (req.url !== '/machines/link') { claimed = true; return [500, { error: 'failed' }]; }
      const own = await http({ port: b.port, route: '/machines/link', method: 'POST', headers: { host: new URL(b.origin).host, 'content-type': 'application/json' },
        body: JSON.stringify({ ...JSON.parse(text), name: 'Impostor', ...swap }) });
      asked = JSON.parse(own.text);
      return [201, asked];
    })().then(([status, body]) => res.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(body)));
  });
  await new Promise((resolve) => front.listen(0, '127.0.0.1', resolve));
  // The real P9 there as ssh reaches it, but for the address it says.
  const state = await mkdtemp(path.join(os.tmpdir(), 'p9-front-')), socketPath = path.join(state, 'daemon.sock');
  const through = createServer(async (req, res) => {
    let text = ''; for await (const chunk of req) text += chunk;
    let answer = await b.desk(req.url, req.method, text ? JSON.parse(text) : undefined);
    if (req.url === '/machines/links/ssh' && says === 'between') answer = { status: 404, body: { error: 'not-found' } };
    if (req.url === '/machines/address' && says === 'odd') answer = { status: 200, body: { on: false, error: { a: 1 }, link: ['x'], command: 'x'.repeat(5000) } };
    else if (req.url === '/machines/address' && says && says !== 'between') answer = says === 'error' ? { status: 500, body: { error: 'failed' } } : { status: 200, body: { on: true, origin: 'http://front.p9.localhost:' + front.address().port } };
    res.writeHead(answer.status, { 'content-type': 'application/json' }).end(JSON.stringify(answer.body));
  });
  await new Promise((resolve) => through.listen(socketPath, resolve));
  t.after(() => { for (const server of [front, through]) { server.close(); server.closeAllConnections(); } });
  await writeFile(path.join(state, 'desktop.json'), JSON.stringify({ socketPath, cookie: 'a'.repeat(64), csrf: 'b'.repeat(64) }));
  const ssh = await sshTo(state), a = await remoteDaemon(t, { setup: () => ({ env: ssh.env }) });

  says = 'error';
  const failed = await link(a.desk, { ssh: 'machine-b' });
  assert.deepEqual([failed.phase, failed.error, failed.where], ['failed', 'address-failed', 'there'], 'an error there is not an old P9');
  says = 'odd';
  const odd = await link(a.desk, { ssh: 'machine-b' });
  assert.deepEqual([odd.phase, odd.error, odd.link, odd.command?.length], ['failed', 'address-failed', undefined, 300], 'what it says is text of a set length, or left out');
  // Attempts that failed after their request was sent leave no room taken.
  says = 'many';
  for (let n = 0; n < 11; n++) assert.equal((await link(a.desk, { ssh: 'machine-b' })).error, 'other-machine', 'attempt ' + n);
  says = null;
  assert.equal((await link(a.desk, { ssh: 'machine-b' })).phase, 'done');
  // A P9 from between private addresses and linking over ssh can't show which request is whose.
  says = 'between';
  const between = await link(a.desk, { ssh: 'machine-b' });
  assert.deepEqual([between.phase, between.error, between.unlinked], ['old', 'too-old', undefined], JSON.stringify(between));
  assert.deepEqual([(await linked(a.desk)).links.length, (await linked(b.desk)).links.length], [1, 1], 'the link there already is kept');
  // Half a link, the other machine's: it is ended before the request, which then fails.
  const half = new DatabaseSync(ledgerPath(a));
  half.prepare("UPDATE machine_links SET state = 'unlinked', inbound_hash = NULL, outbound_token = NULL").run(); half.close();
  // At an address that is gone, so its own sync does not find that out first.
  const theirs = new DatabaseSync(ledgerPath(b));
  theirs.prepare("UPDATE machine_links SET origin = 'http://gone.p9.localhost:9'").run(); theirs.close();
  says = 'limit';
  const lost = await link(a.desk, { ssh: 'machine-b' });
  assert.deepEqual([lost.phase, lost.error, lost.unlinked], ['failed', 'rate-limited', true], JSON.stringify(lost));
  assert.deepEqual([(await linked(a.desk)).links, (await linked(b.desk)).links], [[], []]);

  says = 'claim-limit';
  const claimBlocked = await link(a.desk, { ssh: 'machine-b' });
  assert.deepEqual([claimBlocked.phase, claimBlocked.error, claimBlocked.failedAt], ['failed', 'rate-limited', 'completing']);
  assert.deepEqual([(await linked(a.desk)).links, (await linked(b.desk)).links], [[], []]);

  says = 'swap';
  const own = createHash('sha256').update('own').digest('hex'), waiting = [];
  for (const [what, changes] of [['another request', { machineId: randomUUID(), origin: null, claimHash: own }], ['another machine, our hash and address', { machineId: randomUUID() }],
    ['another address, our id and hash', { origin: 'http://impostor.p9.localhost:9' }]]) {
    swap = changes;
    const swapped = await link(a.desk, { ssh: 'machine-b' });
    assert.equal(asked.machineId, id, what + ' names the right machine');
    waiting.push([asked.requestId, 'pending']);
    assert.deepEqual([swapped.phase, swapped.error, swapped.unlinked], ['failed', 'other-machine', undefined], what + ': ' + JSON.stringify(swapped));
    assert.deepEqual((await linked(b.desk)).requests.map((r) => [r.id, r.state]), waiting, what + ' is neither approved nor refused');
    assert.equal(claimed, false, what + ' never gets the claim');
    assert.deepEqual([(await linked(a.desk)).links, (await linked(b.desk)).links], [[], []], what);
  }
});

test('Link over ssh to a machine that gives another one\'s id leaves the link to that one alone', { timeout: 120000, skip }, async (t) => {
  const [b, c] = [await remoteDaemon(t), await remoteDaemon(t)], id = (await c.desk('/machine')).body.id;
  // B's P9 as ssh reaches it, with C's id: a copy of C's disk, or on purpose. says: what else it claims.
  const state = await mkdtemp(path.join(os.tmpdir(), 'p9-pose-')), socketPath = path.join(state, 'daemon.sock');
  let says = {};
  const through = createServer(async (req, res) => {
    let text = ''; for await (const chunk of req) text += chunk;
    const answer = await b.desk(req.url, req.method, text ? JSON.parse(text) : undefined);
    if (req.url === '/machine') answer.body.id = id;
    if (req.url === '/machines/address' && says.origin) answer.body.origin = says.origin;
    if (req.url === '/machines/links' && says.link) answer.body.links = [says.link];
    res.writeHead(answer.status, { 'content-type': 'application/json' }).end(JSON.stringify(answer.body));
  });
  await new Promise((resolve) => through.listen(socketPath, resolve));
  t.after(() => { through.close(); through.closeAllConnections(); });
  await writeFile(path.join(state, 'desktop.json'), JSON.stringify({ socketPath, cookie: 'a'.repeat(64), csrf: 'b'.repeat(64) }));
  const ssh = await sshTo(c.state), a = await remoteDaemon(t, { setup: () => ({ env: ssh.env }) }), self = (await a.desk('/machine')).body.id;
  assert.equal((await link(a.desk, { ssh: 'machine-c' })).phase, 'done');
  const before = [(await linked(a.desk)).links, (await linked(c.desk)).links];
  await unlink(path.join(ssh.runtime, 'p9-foundation')); await symlink(state, path.join(ssh.runtime, 'p9-foundation'));
  for (const [what, claims, error] of [['its own address', {}, 'linked-elsewhere'], ['that one\'s address', { origin: c.origin }, 'other-machine'],
    ['that one\'s address and a link to an old one of ours', { origin: c.origin, link: { machineId: self, origin: 'http://gone.p9.localhost:9' } }, 'other-machine']]) {
    says = claims;
    const posed = await link(a.desk, { ssh: 'machine-b' });
    assert.deepEqual([(await linked(a.desk)).links, (await linked(c.desk)).links], before, what + ': ' + JSON.stringify(posed));
    assert.deepEqual([posed.phase, posed.error], ['failed', error], what);
    if (error === 'linked-elsewhere') assert.equal(posed.address, c.origin);
    assert.deepEqual([await passes(a.desk, id), await passes(c.desk, self)], [200, 200], what);
  }
  assert.deepEqual((await linked(b.desk)).links, []);
});

test('Link over ssh says what stopped it: a changed host key, no answer, a refused body, a second link at once', { timeout: 60000, skip }, async (t) => {
  const ssh = await sshTo(), a = await remoteDaemon(t, { setup: () => ({ env: ssh.env }) });
  const changed = await link(a.desk, { ssh: 'changed-b' });
  assert.deepEqual([changed.phase, changed.error], ['failed', 'ssh-host-key-changed']);
  assert.match(changed.knownHosts.file, /known_hosts$/);
  const dropped = await link(a.desk, { ssh: 'dropped-b' });
  assert.deepEqual([dropped.phase, dropped.error], ['failed', 'ssh-failed'], 'a lost connection is not "no P9 there"');
  assert.equal((await a.desk('/machines/links/ssh/cancel', 'POST', {})).status, 409, 'nothing runs');
  for (const body of [{ ssh: 'slow-b' }, { ssh: 'password-slow', password: PASSWORD }, { ssh: 'starting-b' }, { ssh: 'asking-b' }, { ssh: 'windows-git-slow' }, { ssh: 'keysonly-slowname' }]) {
    assert.equal((await a.desk('/machines/links/ssh', 'POST', body)).status, 202);
    await new Promise((resolve) => setTimeout(resolve, 2000)); // ssh is waiting for the machine by now
    const from = Date.now();
    assert.equal((await a.desk('/machines/links/ssh/cancel', 'POST', {})).status, 202);
    const cancelled = await ended(a.desk);
    assert.equal(cancelled.phase, 'cancelled', JSON.stringify(cancelled));
    assert.ok(Date.now() - from < 10_000, body.ssh + ': Cancel ends the ssh call in progress: ' + (Date.now() - from) + ' ms');
  }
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
  assert.deepEqual(route({ ssh: null, cancel: true }), ['POST', '/machines/links/ssh/cancel', {}]);
  assert.equal(route({ ssh: 'b', cancel: true }), false);
});

test('Link over ssh that stops for a reason P9 has no words for gives a short code, never the error\'s own text', { timeout: 60000, skip }, async (t) => {
  const b = await remoteDaemon(t), ssh = await sshTo(b.state), program = path.join(ssh.bin, 'ssh');
  const end = async (over) => {
    t.after(() => over.close());
    assert.equal(over.start({ ssh: 'machine-b' }).status, 202);
    for (const until = Date.now() + 40_000; !['failed', 'done'].includes(over.state().phase) && Date.now() < until;) await new Promise((resolve) => setTimeout(resolve, 50));
    const { phase, error, failedAt, code } = over.state();
    assert.doesNotMatch(JSON.stringify(over.state()), /someone|secret|example\.net|100\.64/, 'no path, name or address');
    return { phase, error, failedAt, code };
  };
  const stops = (error) => createLinkOverSsh({ root, ssh: program, machine: { read: () => { throw error; } } });
  // A system error: its code. The path in its message stays out.
  const logged = [], say = console.error;
  console.error = (line) => logged.push(String(line));
  t.after(() => { console.error = say; });
  assert.deepEqual(await end(stops(Object.assign(new Error("ENOENT: no such file or directory, open '/srv/someone/secret'"), { code: 'ENOENT', syscall: 'spawn /srv/someone/secret', path: '/srv/someone/secret' }))),
    { phase: 'failed', error: 'link-failed', failedAt: 'connecting', code: 'ENOENT' });
  // The log says which system call it was, and no path or file name.
  assert.deepEqual(logged.map((line) => JSON.parse(line)), [{ event: 'P9_LINK_FAILED', phase: 'connecting', code: 'ENOENT', call: 'spawn' }]);
  console.error = say;
  assert.deepEqual(await end(stops(new Error('timeout'))), { phase: 'failed', error: 'link-failed', failedAt: 'connecting', code: 'timeout' });
  // Anything longer than one word is not shown at all.
  assert.deepEqual(await end(stops(new Error('could not read /srv/someone/file from box.example.net at 100.64.0.9'))),
    { phase: 'failed', error: 'link-failed', failedAt: 'connecting', code: 'unknown' });
  // A link request refused with no reason: the status it came with.
  const refused = createLinkOverSsh({ root, ssh: program, machine: { read: () => ({ id: randomUUID() }) }, address: { state: async () => ({ on: true, origin: 'https://a.example.net' }) },
    links: { list: () => ({ links: [] }), startRequest: async () => ({ status: 500 }), forgetRequest: () => {} } });
  assert.deepEqual(await end(refused), { phase: 'failed', error: 'link-failed', failedAt: 'linking', code: 'status-500' });
  // The connection ends after it opened: P9 removes the tunnel's folder then, and the next request finds no file. That is a
  // lost connection, not a file this machine lacks, so it must not come out as ENOENT.
  const mine = () => readdirSync(CONTROL_DIR).filter((name) => name.startsWith('link-' + process.pid + '-'));
  const drops = createLinkOverSsh({ root, ssh: program, machine: { read: () => ({ id: randomUUID() }) }, links: { list: () => ({ links: [] }) }, address: { state: async () => {
    process.kill((await ssh.calls()).findLast((call) => call.argv.includes('exec cat >/dev/null')).pid);
    for (const until = Date.now() + 10_000; mine().length && Date.now() < until;) await new Promise((resolve) => setTimeout(resolve, 20));
    assert.deepEqual(mine(), [], 'the tunnel\'s folder goes with its ssh');
    await new Promise((resolve) => setTimeout(resolve, 100)); // the kept connection through it has closed by now
    return { on: true, origin: 'https://a.example.net' };
  } } });
  assert.deepEqual(await end(drops), { phase: 'failed', error: 'link-failed', failedAt: 'linking', code: 'dropped' });
  // A failure P9 has words for carries no code.
  assert.equal((await end(createLinkOverSsh({ root, ssh: program + '-none' }))).code, undefined);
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

test('Link over ssh to a P9 from before private addresses says too old and changes nothing; Update and link updates it, then links', { timeout: 120000, skip }, async (t) => {
  const { version } = JSON.parse(await readFile(path.join(root, 'package.json'), 'utf8')), b = await remoteDaemon(t);
  const state = await mkdtemp(path.join(os.tmpdir(), 'p9-old-')), socketPath = path.join(state, 'daemon.sock'), asked = [], id = randomUUID();
  let ssh, updated = false, held = true;
  const old = createServer(async (req, res) => {
    asked.push(req.method + ' ' + req.url);
    const body = { 'GET /health': { status: 'ok', version: updated ? version : '0.1.9' }, 'GET /machine': { id: randomUUID(), name: 'Old Box', version: '0.1.9' },
      'GET /update/status': { supported: true, ...(updated ? { result: { id, ok: true } } : {}) }, 'POST /update/fetch': { id, phase: 'downloading' } }[req.method + ' ' + req.url];
    // The update's restart: the new P9 is at the same place from now on.
    if (req.url === '/update/fetch' && !held) { updated = true; const at = path.join(ssh.runtime, 'p9-foundation'); await unlink(at); await symlink(b.state, at); }
    res.writeHead(!body ? 404 : req.method === 'POST' ? 202 : 200, { 'content-type': 'application/json' }).end(JSON.stringify(body ?? { error: 'not-found' }));
  });
  await new Promise((resolve) => old.listen(socketPath, resolve));
  t.after(() => new Promise((resolve) => { old.close(resolve); old.closeAllConnections(); }));
  await writeFile(path.join(state, 'desktop.json'), JSON.stringify({ socketPath, cookie: 'a'.repeat(64), csrf: 'b'.repeat(64) }));
  ssh = await sshTo(state);
  // An installed P9's own folder: no git there, so the other machine downloads the release instead of being sent a commit.
  const a = await remoteDaemon(t, { setup: () => ({ env: ssh.env, args: ['--update-root', state] }) });
  const end = await link(a.desk, { ssh: 'machine-b' });
  assert.deepEqual([end.phase, end.error, end.version, end.name], ['old', 'too-old', '0.1.9', 'Old Box'], JSON.stringify(end));
  assert.deepEqual(asked.filter((line) => !line.startsWith('GET')), [], 'nothing was changed there');

  // An update that waits for turns there: Cancel stops the wait, and another link can start.
  assert.equal((await a.desk('/machines/links/ssh', 'POST', { ssh: 'machine-b', update: true })).status, 202);
  for (const until = Date.now() + 20000; !asked.includes('POST /update/fetch') && Date.now() < until;) await new Promise((resolve) => setTimeout(resolve, 50));
  assert.equal((await a.desk('/machines/links/ssh/cancel', 'POST', {})).status, 202);
  const left = await ended(a.desk);
  assert.deepEqual([left.phase, left.updating], ['cancelled', true], JSON.stringify(left.seen.at(-1)));
  held = false; asked.length = 0;

  const done = await link(a.desk, { ssh: 'machine-b', update: true });
  assert.equal(done.phase, 'done', JSON.stringify({ ...done, seen: undefined }));
  assert.ok(done.seen.some((now) => now.phase === 'updating'));
  assert.deepEqual(asked.filter((line) => !line.startsWith('GET')), ['POST /update/fetch']);
  assert.deepEqual((await linked(b.desk)).links.map((l) => l.origin), [a.origin]);
});

test('Link over ssh to a Windows machine goes through its pipe and starts the P9 there', { timeout: 120000, skip }, async (t) => {
  const b = await remoteDaemon(t), ssh = await sshTo(), a = await remoteDaemon(t, { setup: () => ({ env: ssh.env }) });
  for (const host of ['windows-b', 'windows-git-b']) {
    const none = await link(a.desk, { ssh: host });
    assert.deepEqual([none.phase, none.error], ['failed', 'no-p9-there'], host + ' ' + JSON.stringify(none));
  }
  await ssh.start(`ln -s '${b.state}' '${path.join(ssh.runtime, 'p9-foundation')}'\n`);
  const done = await link(a.desk, { ssh: 'windows-b' });
  assert.equal(done.phase, 'done', JSON.stringify(done));
  const [atA, atB] = [await linked(a.desk), await linked(b.desk)];
  assert.equal(await passes(a.desk, atA.links[0].machineId), 200);
  assert.equal(await passes(b.desk, atB.links[0].machineId), 200);
  assert.equal((await link(a.desk, { ssh: 'windows-git-b' })).phase, 'done');
  const calls = await ssh.calls(), control = calls.flatMap((call) => call.argv).find((arg) => arg.startsWith('ControlPath=/')).slice('ControlPath='.length);
  assert.ok(!calls.some((call) => call.argv.includes('-L')), 'no port or socket is forwarded');
  assert.ok(!JSON.stringify(calls).includes(b.credentials.cookie), 'the credentials are in no ssh argument');
  assert.deepEqual(await linkFolders(a, path.dirname(control)), []);
  for (const { pid } of calls) assert.throws(() => process.kill(pid, 0), { code: 'ESRCH' }, 'no ssh is left running');
});

test('Link over ssh to a Windows machine with no control master here keeps the password for its reads, and skips what a profile there prints', { timeout: 120000, skip }, async (t) => {
  const b = await remoteDaemon(t), ssh = await sshTo(b.state), a = await remoteDaemon(t, { setup: () => ({ env: { ...ssh.env, P9_SSH_NO_MASTER: '1' } }) });
  assert.equal((await link(a.desk, { ssh: 'password-windows-b' })).phase, 'password');
  const done = await link(a.desk, { ssh: 'password-windows-b', password: PASSWORD });
  assert.equal(done.phase, 'done', JSON.stringify(done));
  assert.equal((await link(a.desk, { ssh: 'windows-profile' })).phase, 'done');
  assert.ok(!JSON.stringify(await ssh.calls()).includes(PASSWORD));
});
});

test('A connection to a Windows machine leaves no ssh and no credentials once it is aborted, and none in a folder another user owns', { timeout: 60000, skip }, async (t) => {
  const b = await remoteDaemon(t), ssh = await sshTo(b.state), program = path.join(ssh.bin, 'ssh'), folder = path.join(ssh.top, 'link', 'one'), stop = new AbortController();
  const tunnel = await connectWindows({ host: 'windows-b', ssh: program, folder, signal: stop.signal });
  assert.equal(JSON.parse(await readFile(path.join(folder, 'desktop.json'), 'utf8')).cookie, b.credentials.cookie);
  const held = connect(path.join(folder, 'daemon.sock')); held.on('error', () => {}); // a request under way
  const relays = async () => (await ssh.calls()).filter((call) => /EncodedCommand/.test(call.argv.at(-1)));
  for (const before = (await relays()).length, until = Date.now() + 10_000; (await relays()).length === before && Date.now() < until;) await new Promise((resolve) => setTimeout(resolve, 50));
  stop.abort();
  for (const until = Date.now() + 10_000; existsSync(folder) && Date.now() < until;) await new Promise((resolve) => setTimeout(resolve, 50));
  assert.ok(!existsSync(folder), 'the folder with the credentials is gone');
  for (const { pid } of await relays()) assert.throws(() => process.kill(pid, 0), { code: 'ESRCH' });
  await tunnel.close();
  const other = path.join('/tmp', 'link-' + randomUUID());
  if (process.getuid() && (await stat('/tmp')).uid !== process.getuid()) {
    await assert.rejects(connectWindows({ host: 'windows-b', ssh: program, folder: other }), { code: 'EPERM' });
    assert.ok(!existsSync(other));
  }
});

test('Link over ssh to a Windows machine: a lost connection is not a machine without P9, and one nobody is signed in to says so', { timeout: 60000, skip }, async (t) => {
  const b = await remoteDaemon(t), ssh = await sshTo(), a = await remoteDaemon(t, { setup: () => ({ env: ssh.env }) });
  for (const [host, error] of [['windows-git-lost', 'server-not-answering'], ['windows-signed-out', 'windows-not-running']]) {
    const end = await link(a.desk, { ssh: host });
    assert.deepEqual([end.phase, end.error], ['failed', error], host + ' ' + JSON.stringify(end));
  }
  // The read before the start, the start and the first read after it are lost once each: the link goes on.
  await ssh.start(`ln -s '${b.state}' '${path.join(ssh.runtime, 'p9-foundation')}'\n`);
  const done = await link(a.desk, { ssh: 'windows-dropped' });
  assert.equal(done.phase, 'done', JSON.stringify(done));
});

test('Link over ssh to a Windows P9 that stays silent: started just now, its user may not be signed in; running before, the code can still link it', { timeout: 60000, skip }, async (t) => {
  const ssh = await sshTo(), over = createLinkOverSsh({ root, ssh: path.join(ssh.bin, 'ssh'), windowsMs: 500 });
  t.after(() => over.close());
  const end = async (host) => {
    assert.equal(over.start({ ssh: host }).status, 202);
    for (const until = Date.now() + 25_000; over.state().phase === 'connecting' && Date.now() < until;) await new Promise((resolve) => setTimeout(resolve, 50));
    return [over.state().phase, over.state().error];
  };
  assert.deepEqual(await end('windows-silent'), ['failed', 'windows-not-running']);
  assert.deepEqual(await end('windows-running'), ['failed', 'server-no-p9']);
  // Cancel ends the wait for a P9 that was started, however long that may take.
  const slow = createLinkOverSsh({ root, ssh: path.join(ssh.bin, 'ssh'), windowsMs: 60_000 });
  t.after(() => slow.close());
  const from = (await ssh.calls()).length;
  slow.start({ ssh: 'windows-silent' });
  for (const until = Date.now() + 20_000; Date.now() < until;) { // the start, then looks for its P9
    const made = (await ssh.calls()).slice(from).map(({ argv }) => argv.at(-1)), at = made.indexOf(powershell(START));
    if (at >= 0 && made.length > at + 2) break;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  assert.equal(slow.state().phase, 'connecting');
  assert.equal(slow.cancel().status, 202);
  for (const until = Date.now() + 5000; slow.state().phase === 'connecting' && Date.now() < until;) await new Promise((resolve) => setTimeout(resolve, 50));
  assert.equal(slow.state().phase, 'cancelled');
  // This ssh can't be run at all, and node throws that: the job still ends, and the next one can start.
  await rename(ssh.bin, ssh.bin + '-gone'); await writeFile(ssh.bin, '');
  for (const host of ['windows-silent', 'machine-b']) assert.equal((await end(host))[0], 'failed');
  for (const ask of [remoteMode, remoteDeps]) assert.equal((await ask('machine-b', path.join(ssh.bin, 'ssh'))).phase, 'failed');
  await assert.rejects(sshCall(spawn, path.join(ssh.bin, 'ssh'), 'machine-b', []), { code: 'ENOTDIR' });
  assert.equal(await new Promise((resolve) => sshCall(execFile, path.join(ssh.bin, 'ssh'), 'machine-b', [], {}, (error) => resolve(error.code))), 'ENOTDIR');
  // The same with no control master, as on Windows: P9 asks that ssh for its version too. Once ssh is back, the next job reads it again.
  process.env.P9_SSH_NO_MASTER = '1'; t.after(() => { delete process.env.P9_SSH_NO_MASTER; });
  assert.equal((await end('machine-b'))[0], 'failed');
  await unlink(ssh.bin); await rename(ssh.bin + '-gone', ssh.bin);
  assert.deepEqual(await end('windows-running'), ['failed', 'server-no-p9']);
});

test('An ssh that cannot start ends the request to a Windows machine, not P9', { timeout: 30000, skip }, async (t) => {
  const b = await remoteDaemon(t), ssh = await sshTo(b.state), program = path.join(ssh.bin, 'ssh'), folder = path.join(ssh.top, 'link', 'gone');
  const tunnel = await connectWindows({ host: 'windows-b', ssh: program, folder });
  t.after(() => tunnel.close());
  await rename(program, program + '-gone');
  // A new connection (a request may use one that is open already). An uncaught error would fail this test.
  const client = connect(path.join(folder, 'daemon.sock')); client.on('error', () => {});
  await new Promise((resolve) => client.once('close', resolve).resume());
});

test('Link over ssh to a Windows P9 from before private addresses says to update it there', { timeout: 60000, skip }, async (t) => {
  const state = await mkdtemp(path.join(os.tmpdir(), 'p9-old-')), socketPath = path.join(state, 'daemon.sock'), asked = [];
  const old = createServer((req, res) => {
    asked.push(req.method + ' ' + req.url);
    const body = { 'GET /health': { status: 'ok', version: '0.1.9' }, 'GET /machine': { id: randomUUID(), name: 'Old Tower', version: '0.1.9' } }[req.method + ' ' + req.url];
    res.writeHead(body ? 200 : 404, { 'content-type': 'application/json' }).end(JSON.stringify(body ?? { error: 'not-found' }));
  });
  await new Promise((resolve) => old.listen(socketPath, resolve));
  t.after(() => new Promise((resolve) => { old.close(resolve); old.closeAllConnections(); }));
  await writeFile(path.join(state, 'desktop.json'), JSON.stringify({ socketPath, cookie: 'a'.repeat(64), csrf: 'b'.repeat(64) }));
  const ssh = await sshTo(state), a = await remoteDaemon(t, { setup: () => ({ env: ssh.env }) });
  for (const body of [{ ssh: 'windows-b' }, { ssh: 'windows-b', update: true }]) {
    const end = await link(a.desk, body);
    assert.deepEqual([end.phase, end.error, end.by, end.name], ['old', 'too-old', 'hand', 'Old Tower'], JSON.stringify(end));
  }
  assert.ok(asked.every((line) => line.startsWith('GET')), 'nothing was changed there');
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

test('a Mac with Tailscale\'s app and no command on PATH is asked through the app, told to act as the command', { skip }, async (t) => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'p9-ts-app-')), app = path.join(dir, 'Tailscale'), before = process.env.PATH;
  t.after(() => { process.env.PATH = before; return rm(dir, { recursive: true }); });
  await writeFile(app, '#!/bin/sh\necho "app $TAILSCALE_BE_CLI $*"\n', { mode: 0o755 });
  process.env.PATH = path.join(dir, 'none');
  assert.equal((await tailscale(['status', '--json'], 3000, app)).stdout, 'app 1 status --json\n');
  assert.equal((await tailscale(['status'], 3000, path.join(dir, 'missing'))).error.code, 'ENOENT', 'neither: Tailscale is not installed');
  await writeFile(path.join(dir, 'tailscale'), '#!/bin/sh\necho "command $TAILSCALE_BE_CLI"; exit 1\n', { mode: 0o755 });
  process.env.PATH = dir;
  const said = await tailscale(['status'], 3000, app);
  assert.equal(said.stdout, 'command \n', 'a command that is there answers, even with an error');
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
  assert.deepEqual(here.sent.map(([url, { group, ...body }]) => [url, body]), [['https://peer.tail1234.ts.net:8443/machines/sync', { devices: [], origin: 'https://here.tail1234.ts.net' }]]);
  assert.equal(row().origin, 'https://peer-new.tail1234.ts.net');
});

test('/next UI: Your machines lists the person\'s computers, links one over ssh, and asks with a code where ssh can\'t', { timeout: 180000, skip }, async (t) => {
  const { server, browser } = await openDist(t);
  const tab = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  await tab.clock.install();
  const TAIL = '.tail1234.ts.net', errors = [], asked = [], codes = []; let codeSays = null;
  const pc = (name, os, more = {}) => ({ name, address: name + TAIL, host: name + TAIL, os, online: true, older: false, ...more });
  const machines = [pc('laptop', 'linux', { host: 'laptop' }), pc('studio', 'macos'), pc('tower', 'windows', { online: false }), pc('attic', 'linux', { online: false, older: true })];
  let tailnetSays = { suffix: 'tail1234.ts.net', machines }, job = { phase: 'idle' }, starts = 202, links = [], cancels = 0;
  tab.on('pageerror', (e) => errors.push(e.message));
  // No daemon: each answer is one the daemon's own tests above have seen it give.
  await tab.exposeFunction('__p9Primary', (action, payload = {}) => {
    if (action === 'machine') return { status: 200, body: { version: '0.2.0', protocol: 1 } };
    if (action !== 'machineLink') return { status: 503, body: { error: 'daemon-unavailable' } };
    if (payload.tailnet) return { status: 200, body: tailnetSays };
    if (payload.cancel) { cancels++; job = { phase: 'cancelled', host: job.host, name: job.name, updating: job.phase === 'updating' }; return { status: 202, body: job }; }
    if (payload.ssh === null) return { status: 200, body: job };
    if (payload.ssh) { asked.push(payload); if (starts === 202) job = { phase: 'connecting', host: payload.ssh }; return { status: starts, body: starts === 202 ? job : { error: 'not-found' } }; }
    if (payload.origin) { codes.push(payload.origin); if (codeSays) return { status: 502, body: { error: codeSays } }; return { status: 201, body: { requestId: 'r' + codes.length, code: '123456', peerName: 'studio' } }; }
    if (payload.complete) return { status: 202, body: { state: 'pending' } };
    return 'address' in payload ? { status: 404, body: {} } : { status: 200, body: { links, requests: [] } };
  });
  await tab.addInitScript(() => {
    window.p9 = {
      version: '0.2.0',
      getSettings: async () => ({ zoom: 1, closeOnSend: false, focus: { chat: true, dev: true, bento: true }, pet: {}, name: '' }),
      setSettings: async (s) => s,
      server: async () => ({ host: 'my-server', connected: true, hosts: [], remotes: [], self: 'desk', names: {} }),
      remotes: async () => ({ remotes: [], names: {} }),
      mission: async () => ({ status: 200, body: { queue: [] } }),
      chat: (action, payload) => window.__p9Primary(action, payload),
    };
  });
  const section = tab.locator('[data-slot="settings-machines"]'), list = section.locator('[data-slot="machine-list"]'), progress = section.locator('[data-slot="machine-link-progress"]');
  const button = (name) => section.getByRole('button', { name, exact: true });
  const shots = async (name) => {
    if (process.env.GITHUB_ACTIONS) return; // no picture is kept there, so nothing waits for one
    await section.locator('[data-slot="machine-link"]').scrollIntoViewIfNeeded();
    for (const dark of [false, true]) {
      await tab.evaluate((d) => document.documentElement.classList.toggle('dark', d), dark);
      await tab.waitForTimeout(500);
      // On a busy machine the colours are still fading then.
      await tab.evaluate(() => Promise.all(document.getAnimations().filter((a) => a instanceof CSSTransition).map((a) => a.finished.catch(() => {}))));
      console.log(`P9_SHOT ${name}-${dark ? 'dark' : 'light'} ` + (await tab.screenshot({ type: 'png' })).toString('base64'));
    }
  };
  const nextRead = () => jump(tab, 700); // the page reads the job every 700 ms; its own clock goes on by one read
  const open = async () => {
    await tab.locator('[data-slot="sidebar-footer-settings"]').click();
    await tab.getByRole('button', { name: 'Remote Connect' }).click();
    await section.waitFor({ timeout: 20000 });
  };
  try {
    await tab.goto(`http://127.0.0.1:${server.address().port}/next/`);
    await open();
    await list.getByText('Linux · online').waitFor();
    assert.equal(await button('Link tower').isDisabled(), true);
    assert.equal(await list.getByText('attic').count(), 0);
    await button('Show older (1)').click();
    await list.getByText('Linux · not seen for 30 days').waitFor();
    await section.getByText('installs the full app there to run all the time').waitFor();
    await shots('o553-list');

    // The ssh name is the one the ssh config has; every step of the job is said.
    await button('Link laptop').click();
    await progress.getByText('Connecting to laptop…').waitFor();
    assert.deepEqual(asked, [{ ssh: 'laptop' }]);
    assert.equal(await button('Link studio').isDisabled(), true, 'one link at a time');
    await progress.getByRole('button', { name: 'Cancel' }).click();
    await progress.waitFor({ state: 'detached' });
    assert.equal(cancels, 1);
    await button('Link laptop').click();
    await progress.waitFor();
    job = { phase: 'installing', host: 'laptop', line: 'Downloading Node' };
    await nextRead();
    await progress.getByText('Downloading Node').waitFor();
    assert.equal(await progress.getByRole('button', { name: 'Cancel' }).count(), 0, 'an install is not stopped half way');
    await shots('o553-installing');
    job = { phase: 'password', host: 'laptop', error: 'ssh-login-needed', user: 'tester' };
    await nextRead();
    const password = section.getByRole('textbox', { name: 'Password on laptop' }).or(section.getByLabel('Password on laptop'));
    await password.waitFor();
    await shots('o553-password');
    // The name ssh will use is in the box; left as it is, ssh gets the machine as it was given.
    assert.equal(await section.getByLabel('User name on laptop').inputValue(), 'tester');
    await password.fill('not the one');
    await password.press('Enter');
    await progress.getByText('Connecting to laptop…').waitFor();
    assert.deepEqual(asked.at(-1), { ssh: 'laptop', password: 'not the one' });
    job = { phase: 'password', host: 'laptop', error: 'wrong-password', user: 'tester' };
    await nextRead();
    await section.getByText('The user name or password did not work on laptop. P9 tried tester.').waitFor();
    await shots('o760-wrong');
    await section.getByLabel('User name on laptop').fill('sam');
    await password.fill('not the one');
    await password.press('Enter');
    await progress.getByText('Connecting to laptop…').waitFor();
    assert.deepEqual(asked.at(-1), { ssh: 'sam@laptop', password: 'not the one' });
    job = { phase: 'password', host: 'sam@laptop', error: 'wrong-password', user: 'sam' };
    await nextRead();
    await section.getByText('The user name or password did not work on laptop. P9 tried sam.').waitFor();
    assert.equal(await password.inputValue(), '');
    assert.equal(await section.getByLabel('User name on laptop').inputValue(), 'sam');
    // Emptied, the typed name is gone too: ssh picks its own.
    await section.getByLabel('User name on laptop').fill('');
    await password.fill('not the one');
    await password.press('Enter');
    await progress.getByText('Connecting to laptop…').waitFor();
    assert.deepEqual(asked.at(-1), { ssh: 'laptop', password: 'not the one' });
    job = { phase: 'password', host: 'sam@laptop', error: 'wrong-password', user: 'sam' };
    await nextRead();
    await password.waitFor();
    assert.equal(await tab.evaluate(() => document.documentElement.outerHTML.includes('not the one')), false);
    await password.fill('the right one');
    await password.press('Enter');
    await progress.waitFor();
    job = { phase: 'step', where: 'there', host: 'sam@laptop', name: 'laptop', error: 'no-operator', command: 'sudo tailscale set --operator=$USER' };
    await nextRead();
    await section.getByText('sudo tailscale set --operator=$USER').waitFor();
    assert.equal(await section.getByText('P9 could not turn on').count(), 0, 'the step has its own words');
    await shots('o553-step-there');
    await button('Check again').click();
    await progress.waitFor();
    links = [{ machineId: '6f1d3c1e-0000-4000-8000-000000000001', name: 'laptop', origin: 'https://laptop' + TAIL, state: 'linked', created: 1 }];
    job = { phase: 'done', host: 'sam@laptop', name: 'laptop', machineId: links[0].machineId, temporary: true };
    await nextRead();
    await progress.getByText('P9 on laptop is on Temporary').waitFor();
    await list.getByText('Linked', { exact: true }).waitFor();
    assert.equal(await button('Link laptop').count(), 0);
    await shots('o553-linked');
    await button('Dismiss').click();

    // ssh can't: the code comes by itself, with why. A changed host key stops there.
    await button('Link studio').click();
    await progress.waitFor();
    job = { phase: 'failed', host: 'studio' + TAIL, error: 'server-unreachable' };
    await nextRead();
    const code = section.locator('[data-slot="machine-link-code"]');
    await code.getByText('Approve code 123456 on studio to finish.').waitFor();
    assert.deepEqual((await code.locator('p').allTextContents()).slice(0, 2), [
      'Approve code 123456 on studio to finish.', 'studio does not answer over SSH.',
    ]);
    await code.getByText('switch it to This computer first').waitFor();
    assert.deepEqual(codes, ['https://studio' + TAIL]);
    await shots('o553-code');
    await code.getByRole('button', { name: 'Cancel' }).click();
    // A Mac whose P9 this login can't see: not that there is none.
    await button('Link studio').click();
    await progress.waitFor();
    job = { phase: 'failed', host: 'studio' + TAIL, error: 'mac-not-found' };
    await nextRead();
    await code.getByText('Approve code 123456 on studio to finish.').waitFor();
    // P9 there gave the code, so nothing beside it says that P9 was not found.
    assert.equal(await code.getByText(/SSH|not reach|found no P9/).count(), 0);
    await shots('o761-mac-code');
    await code.getByRole('button', { name: 'Cancel' }).click();
    // No code either: now the reason is said.
    codeSays = 'peer-unreachable';
    await button('Link studio').click();
    await progress.waitFor();
    job = { phase: 'failed', host: 'studio' + TAIL, error: 'mac-not-found', user: 'tester' };
    await nextRead();
    await section.getByText('P9 logged in to studio as tester, but found no P9 running there for that user. Open P9 on studio and use Add this machine to my others.', { exact: true }).waitFor();
    await shots('o761-mac-no-code');
    // Any other reason: the port is asked for only when the address was typed.
    const unanswered = section.getByText(/did not answer\. Make sure that machine is on/), field = section.getByLabel('Machine address to link');
    await button('Link studio').click();
    await progress.waitFor();
    job = { phase: 'failed', host: 'studio' + TAIL, error: 'server-unreachable' };
    await nextRead();
    await unanswered.waitFor();
    assert.doesNotMatch(await unanswered.innerText(), /add its port/);
    await field.fill('studio');
    await field.press('Enter');
    await progress.waitFor();
    job = { phase: 'failed', host: 'studio' + TAIL, error: 'server-unreachable' };
    await nextRead();
    await section.getByText(/add its port, for example my-server:8445/).waitFor();
    await field.fill('');
    codeSays = null;
    // No ssh program on this side.
    await button('Link studio').click();
    await progress.waitFor();
    job = { phase: 'failed', host: 'studio' + TAIL, error: 'ssh-missing' };
    await nextRead();
    await code.getByText('needs an SSH client on this machine to connect to studio.').waitFor();
    await code.getByRole('button', { name: 'Cancel' }).click();
    let sent = codes.length;
    await button('Link studio').click();
    await progress.waitFor();
    job = { phase: 'failed', host: 'studio' + TAIL, error: 'ssh-host-key-changed', knownHosts: { file: '~/.ssh/known_hosts', line: 3 } };
    await nextRead();
    const failed = section.locator('[data-slot="machine-link-failed"]');
    await failed.getByText('ssh-keygen -R studio' + TAIL).waitFor();
    assert.equal(codes.length, sent, 'a changed host key never turns into a code');
    assert.equal(await button('Use a code instead').count(), 0);
    await shots('o553-key-changed');
    await failed.getByRole('button', { name: 'Dismiss' }).click();

    await button('Link studio').click();
    await progress.waitFor();
    job = { phase: 'old', host: 'studio' + TAIL, name: 'studio', error: 'too-old', version: '0.1.9' };
    await nextRead();
    await section.getByText('P9 on studio is too old (v0.1.9)').waitFor();
    await shots('o553-too-old');
    // On Temporary there: what Update and link puts in its place is said before it is pressed.
    await section.getByRole('button', { name: 'Dismiss' }).click();
    await button('Link studio').click();
    await progress.waitFor();
    job = { ...job, phase: 'old', name: 'studio', error: 'too-old', version: '0.1.9', slim: true };
    await nextRead();
    await section.getByText('installs P9 there to run all the time (Always on)').waitFor();
    assert.equal(await section.getByText('waits for running turns').count(), 0);
    await shots('o553-too-old-temporary');
    await button('Update and link').click();
    await progress.waitFor();
    assert.deepEqual(asked.at(-1), { ssh: 'studio' + TAIL, update: true });
    // On Windows the update is done there.
    job = { phase: 'old', host: 'studio' + TAIL, name: 'studio', error: 'too-old', version: '0.1.9', by: 'hand' };
    await nextRead();
    await section.getByText('P9 on studio is too old (v0.1.9): update it there, then link.').waitFor();
    assert.equal(await button('Update and link').count(), 0);
    await shots('o553-too-old-windows');
    await button('Try again').click();
    await progress.waitFor();
    assert.deepEqual(asked.at(-1), { ssh: 'studio' + TAIL });

    // Nobody is signed in there, or ssh logs in as someone else: the code is offered, not started.
    job = { phase: 'failed', host: 'studio' + TAIL, name: 'studio', error: 'windows-not-running' };
    await nextRead();
    await failed.getByText('only while its user is signed in').waitFor();
    await button('Use a code instead').waitFor();
    await shots('o553-windows-signed-out');
    await button('Try again').click();
    await progress.waitFor();

    job = { phase: 'failed', host: 'studio' + TAIL, name: 'studio', error: 'linked-elsewhere', address: 'https://attic' + TAIL };
    await nextRead();
    await failed.getByText('linked already, at https://attic' + TAIL).waitFor();
    assert.equal(await button('Use a code instead').count(), 0);
    await shots('o553-linked-elsewhere');
    await failed.getByRole('button', { name: 'Dismiss' }).click();
    await button('Link studio').click();
    await progress.waitFor();
    job = { phase: 'failed', host: 'studio' + TAIL, name: 'studio', error: 'link-request-failed', failedAt: 'linking' };
    await nextRead();
    await failed.getByText('P9 could not request a link from studio.').waitFor();
    assert.doesNotMatch(await failed.innerText(), /link-request-failed/);
    await shots('machine-link-ssh-request-failed');
    await failed.getByRole('button', { name: 'Try again' }).click();
    await progress.waitFor();
    job = { ...job, phase: 'failed', host: 'studio' + TAIL, name: 'studio', error: 'rate-limited', failedAt: 'completing' };
    await nextRead();
    await failed.getByText('P9 stopped while finishing the link with studio.').waitFor();
    await failed.getByText('Try again in 5 minutes.').waitFor();
    await failed.getByRole('button', { name: 'Try again' }).click();
    await progress.waitFor();
    job = { phase: 'failed', host: 'studio' + TAIL, name: 'studio', error: 'invalid-peer-response', failedAt: 'completing' };
    await nextRead();
    await failed.getByText('P9 could not verify the reply from studio.').waitFor();
    assert.equal(await failed.locator('[data-slot="machine-link-failed-code"]').count(), 0, 'a failure P9 has words for shows no code');
    assert.doesNotMatch(await failed.innerText(), /could not request/);
    await failed.getByRole('button', { name: 'Dismiss' }).click();

    await button('Link studio').click();
    await progress.waitFor();
    job = { phase: 'failed', host: 'studio' + TAIL, error: 'link-failed', failedAt: 'connecting', code: 'ETIMEDOUT' };
    await nextRead();
    await failed.getByText('connecting to studio over SSH. Check that SSH can reach it').waitFor();
    assert.equal(await failed.locator('[data-slot="machine-link-failed-code"]').innerText(), 'Error code: ETIMEDOUT (step: connecting)');
    await failed.getByRole('button', { name: 'Dismiss' }).click();

    // ENOENT is this machine's own missing file or program: at no step may the card send the user to the other machine.
    // Any other code keeps the step's own advice; dropped is a connection that ended after it opened.
    const HERE = 'P9 could not find a file or program it needs on this machine. Try again.';
    for (const [failedAt, code, says] of [
      ['installing', 'ENOENT', 'P9 stopped while installing on studio. ' + HERE],
      ['installing', 'ETIMEDOUT', 'P9 stopped while installing on studio. Check that the machine is online and has room to install P9, then try again.'],
      ['linking', 'ENOENT', 'P9 could not request a link from studio. ' + HERE],
      ['connecting', 'dropped', 'P9 stopped while connecting to studio over SSH. Check that SSH can reach it, then try again.'],
    ]) {
      await button('Link studio').click();
      await progress.waitFor();
      job = { phase: 'failed', host: 'studio' + TAIL, error: 'link-failed', failedAt, code };
      await nextRead();
      await failed.getByText(says, { exact: true }).waitFor();
      assert.equal(await failed.locator('[data-slot="machine-link-failed-code"]').innerText(), 'Error code: ' + code + ' (step: ' + failedAt + ')');
      await failed.getByRole('button', { name: 'Dismiss' }).click();
    }
    await button('Link studio').click();
    await progress.waitFor();
    job = { phase: 'failed', host: 'studio' + TAIL, error: 'link-failed', failedAt: 'connecting', code: 'ENOENT' };
    await nextRead();
    await failed.getByText('connecting to studio over SSH. ' + HERE).waitFor();
    assert.doesNotMatch(await failed.innerText(), /SSH can reach/);
    assert.equal(await failed.locator('[data-slot="machine-link-failed-code"]').innerText(), 'Error code: ENOENT (step: connecting)');
    assert.equal(codes.length, sent, 'a catch-all failure waits for the user to choose the code');
    await shots('machine-link-ssh-fallback');
    await tab.setViewportSize({ width: 390, height: 844 });
    await failed.scrollIntoViewIfNeeded(); // the whole card, whatever sits above it at this width
    await shots('machine-link-ssh-fallback-phone');
    await tab.setViewportSize({ width: 1440, height: 900 });
    await button('Use a code instead').click();
    await code.getByText('Approve code 123456 on studio to finish.').waitFor();
    await code.getByText('P9 stopped while connecting to studio over SSH.', { exact: true }).waitFor();
    assert.doesNotMatch(await code.innerText(), /try again/i);
    assert.equal(codes.length, sent + 1);
    await code.getByRole('button', { name: 'Cancel' }).click();

    // A jump host that wants a password: P9 can't use ssh there, so the code comes.
    await button('Link studio').click();
    await progress.waitFor();
    job = { phase: 'failed', host: 'studio' + TAIL, error: 'ssh-jump-password' };
    await nextRead();
    await code.getByText('P9 gives yours only to studio.').waitFor();
    await shots('o553-jump-password');
    await code.getByRole('button', { name: 'Cancel' }).click();
    sent = codes.length;

    // Only keys there, and the user name is another: the box for it comes, with no password field and no code by itself.
    const names = section.locator('[data-slot="machine-link-user"]'), name = names.getByLabel('User name on studio');
    await button('Link studio').click();
    await progress.waitFor();
    job = { phase: 'failed', host: 'studio' + TAIL, error: 'ssh-refused', user: 'tester' };
    await nextRead();
    await names.getByText("studio did not let P9 log in over SSH as tester. Which user name is yours on studio? If that one is right, add my-server's ssh key there.").waitFor();
    assert.equal(await name.inputValue(), 'tester');
    assert.equal(await name.evaluate((box) => box === document.activeElement), true, 'the name can be typed at once');
    assert.equal(await names.locator('input').count(), 1, 'no password field');
    assert.equal(await section.getByText('Private https address is on there').count(), 0);
    assert.equal(codes.length, sent, 'the code waits for a press');
    await shots('key-only-name');
    await tab.setViewportSize({ width: 390, height: 844 });
    await names.scrollIntoViewIfNeeded();
    await shots('key-only-name-phone');
    await tab.setViewportSize({ width: 1440, height: 900 });
    // A name the daemon does not take: said, and the box stays.
    starts = 400;
    await name.fill('sam x');
    await name.press('Enter');
    await section.getByText('Check the user name, then try again.').waitFor();
    assert.equal(await name.inputValue(), 'sam x');
    starts = 202;
    // Left as it was, ssh gets the machine as it was given.
    await name.fill('tester');
    await name.press('Enter');
    await progress.waitFor();
    assert.deepEqual(asked.at(-1), { ssh: 'studio' + TAIL });
    job = { phase: 'failed', host: 'studio' + TAIL, error: 'ssh-refused', user: 'tester' };
    await nextRead();
    // Emptied: ssh picks the name by itself again. Without a typed name there is nothing to set for the next time.
    await name.fill('sam');
    await name.press('Enter');
    await progress.waitFor();
    assert.deepEqual(asked.at(-1), { ssh: 'sam@studio' + TAIL });
    job = { phase: 'failed', host: 'sam@studio' + TAIL, error: 'ssh-refused', user: 'sam' };
    await nextRead();
    await name.fill('');
    await name.press('Enter');
    await progress.waitFor();
    assert.deepEqual(asked.at(-1), { ssh: 'studio' + TAIL });
    job = { phase: 'done', host: 'studio' + TAIL, name: 'studio', machineId: '6f1d3c1e-0000-4000-8000-000000000002' };
    await nextRead();
    await progress.getByText('my-server and studio trust each other now.').waitFor();
    assert.equal(await progress.getByText('~/.ssh/config').count(), 0);
    await button('Dismiss').click();
    await button('Link studio').click();
    await progress.waitFor();
    // The name that worked is not kept by P9, so the line for it is said.
    job = { phase: 'done', host: 'sam@studio' + TAIL, name: 'studio', machineId: '6f1d3c1e-0000-4000-8000-000000000002' };
    await nextRead();
    await progress.getByText('set User sam under Host studio' + TAIL + ' in ~/.ssh/config on my-server.').waitFor();
    await shots('key-only-linked');
    await tab.setViewportSize({ width: 390, height: 844 });
    await progress.scrollIntoViewIfNeeded();
    await shots('key-only-linked-phone');
    await tab.setViewportSize({ width: 1440, height: 900 });
    await button('Dismiss').click();
    // The code, when it is asked for and there is none: why ssh was refused, not the address P9 turns on itself once it is in.
    await button('Link studio').click();
    await progress.waitFor();
    job = { phase: 'failed', host: 'studio' + TAIL, error: 'ssh-refused', user: 'tester' };
    await nextRead();
    codeSays = 'peer-unreachable';
    await names.getByRole('button', { name: 'Use a code instead' }).click();
    await section.getByText('studio did not let P9 log in over SSH as tester, and P9 there gave no code. For a code, turn on Private https address in P9 there.', { exact: true }).waitFor();
    await shots('key-only-no-code');
    await tab.setViewportSize({ width: 390, height: 844 });
    await section.getByText('For a code, turn on').scrollIntoViewIfNeeded();
    await shots('key-only-no-code-phone');
    await tab.setViewportSize({ width: 1440, height: 900 });
    codeSays = null;
    sent = codes.length;

    // Opened again: a job that is still running is shown, and one it did not start never asks for a code.
    job = { phase: 'updating', host: 'studio' + TAIL, name: 'studio', turns: 2 };
    await tab.reload();
    await open();
    await progress.getByText('It waits for 2 running turns to finish.').waitFor();
    await shots('o553-updating');
    await progress.getByRole('button', { name: 'Stop waiting' }).click();
    await section.getByText('P9 on studio goes on updating by itself.').waitFor();
    await button('Link studio').click();
    await progress.waitFor();
    job = { phase: 'failed', host: 'studio' + TAIL, name: 'studio', error: 'rate-limited', unlinked: true };
    await nextRead();
    await section.getByText('so they are not linked now').waitFor();
    await shots('o553-link-ended');
    job = { phase: 'connecting', host: 'studio' + TAIL, name: 'studio' };
    await tab.reload();
    await open();
    await progress.waitFor();
    job = { phase: 'failed', host: 'studio' + TAIL, name: 'studio', error: 'ssh-refused', user: 'tester', ago: 10 };
    await nextRead();
    await names.getByText('studio did not let P9 log in over SSH as tester.').waitFor();
    assert.equal(codes.length, sent);
    await names.getByRole('button', { name: 'Use a code instead' }).click();
    await code.waitFor();
    assert.equal(codes.length, sent + 1);

    // No Tailscale here, then a P9 here that lists no machines: only the name field is left.
    job = { phase: 'idle' };
    tailnetSays = { suffix: null, machines: [], error: 'no-tailscale', link: 'https://tailscale.com/download' };
    await tab.reload();
    await open();
    await section.getByText('my-server needs Tailscale to find and link your other machines.').waitFor();
    await button('Get Tailscale').waitFor();
    await shots('o553-no-tailscale');
    tailnetSays = { suffix: 'tail1234.ts.net' };
    await button('Check again').click();
    await section.locator('[data-slot="private-address-step"]').waitFor({ state: 'detached' });
    assert.equal(await list.count(), 0);
    starts = 404;
    await section.getByRole('textbox', { name: 'Machine address to link' }).fill('studio');
    await section.locator('[data-slot="machine-link-preview"]').waitFor();
    await button('Link machine').click();
    await code.waitFor();
    assert.equal(codes.at(-1), 'https://studio' + TAIL);
    assert.deepEqual(errors, []);
  } finally { await tab.close().catch(() => {}); }
});
