// Server mode (threat model row 50, apps/desktop/remote.mjs): the window reaches a P9 daemon on another machine through ssh.
// A stand-in ssh (test/fake-ssh.mjs) runs remote.mjs's real remote command against a real daemon's runtime folder and
// forwards a Unix socket the way OpenSSH's -L does, so everything but the network hop is the real thing.
import test from 'node:test';
import assert from 'node:assert/strict';
import { chmod, mkdir, mkdtemp, readdir, readFile, rm, stat, symlink, utimes, writeFile } from 'node:fs/promises';
import { once } from 'node:events';
import os from 'node:os';
import path from 'node:path';
import { _electron } from '@playwright/test';
import { closeApp, daemon, restart, http, authenticated, root, openFiles, userBus } from './helpers.mjs';
import { execFile, execFileSync, spawnSync } from 'node:child_process';
import { DatabaseSync } from 'node:sqlite';
import { createHash, randomUUID } from 'node:crypto';
import { createReadStream, existsSync } from 'node:fs';
import { createServer, request } from 'node:http';
import { connectServer, forwardPath, restartServer, sshHosts, sweepAsks, READ, REREAD } from '../apps/desktop/remote.mjs';
import { askPreview, previewProxy, previewSock } from '../apps/server/preview-sock.mjs';
import dns from 'node:dns';
import net from 'node:net';
import { daemonRequest } from '../scripts/teh.mjs';
import { failureWords } from '../apps/server/update.mjs';
import { EDITOR_COMMIT, EDITOR_DOWNLOADS } from '../apps/desktop/editor-host.mjs';
import { editorFor } from './editor-fixture.mjs';
const reEsc = (x) => x.replace(/[\\^$.*+?()[\]{}|-]/g, '\\$&');

// Every window here is the new screen (/next): main opens it in a source checkout when P9_NEXT is 1.
process.env.P9_NEXT = '1';
const skip = process.platform === 'win32' ? 'Unix sockets and sh; Windows OpenSSH is checked on a Windows desktop' : false;
// p9:server answers, then reloads the window on the next tick (main.mjs), so the reload can land before evaluate's answer
// comes back. Wait for that load; a lost answer is only ever the navigation's (anything else still fails).
async function switchServer(page, host) {
  const loaded = page.waitForEvent('load', { timeout: 20000 });
  await page.evaluate((h) => window.p9.server(h), host).catch((e) => { if (/Execution context was destroyed/.test(e.message)) return; loaded.catch(() => {}); throw e; });
  await loaded;
}
// The preview's proxy checks the connecting socket's owner in /proc/net/tcp, so remote preview runs on Linux only.
const linuxOnly = process.platform === 'linux' ? false : 'remote preview is Linux only (its proxy reads /proc/net/tcp)';
const mode = async file => (await stat(file)).mode & 0o777;
const gone = async (folder, ms = 3000) => {
  for (const end = Date.now() + ms; Date.now() < end; await new Promise(resolve => setTimeout(resolve, 50))) if (!await stat(folder).catch(() => null)) return true;
  return false;
};

// server: this side's view of the server's $XDG_RUNTIME_DIR, its p9-foundation a link to the daemon's state folder.
// local: this machine's runtime folder. ssh: a wrapper that runs the stand-in; log: one line per ssh call.
async function stage(instance) {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'p9-remote-'));
  const server = path.join(directory, 'server'), local = path.join(directory, 'local'), log = path.join(directory, 'ssh.log');
  await mkdir(server); await mkdir(local, { mode: 0o700 });
  if (instance) await symlink(instance.state, path.join(server, 'p9-foundation'));
  const ssh = path.join(directory, 'ssh'), q = s => "'" + s + "'";
  await writeFile(ssh, '#!/bin/sh\nFAKE_RUNTIME=' + q(server) + ' FAKE_SSH_LOG=' + q(log) + ' exec ' + q(process.execPath) + ' ' + q(path.join(root, 'test/fake-ssh.mjs')) + ' "$@"\n');
  await chmod(ssh, 0o755);
  const calls = () => readFile(log, 'utf8').then(text => text.trim().split('\n').map(line => JSON.parse(line)), () => []);
  return { directory, server, local, log, ssh, calls };
}

// A window under 1400 px at start opens /next with the side cards closed (the workspace card, Files): the header button opens them.
const cardsOn = async (page) => { const cards = page.getByRole('button', { name: 'Toggle side cards' }); if (await cards.getAttribute('aria-pressed') !== 'true') await cards.click(); };

test('Server mode: the forward, its files and the ssh it runs', { skip }, async (t) => {
  const instance = await daemon(t), s = await stage(instance);
  let dropped = false;
  const server = await connectServer({ host: 'test-host', ssh: s.ssh, runtime: s.local, onDrop: () => { dropped = true; } });
  t.after(() => server.close());
  assert.equal(server.state, path.join(s.local, 'p9-server', 'test-host'));
  const saved = JSON.parse(await readFile(path.join(server.state, 'desktop.json'), 'utf8'));
  assert.deepEqual(saved, { cookie: instance.credentials.cookie, csrf: instance.credentials.csrf, socketPath: path.join(server.state, 'daemon.sock') });
  assert.equal((await server.check()).status, 'ok');
  // Through the forward the server's own desktop check applies: its cookie gets in, another does not.
  assert.equal((await http({ socketPath: saved.socketPath, headers: authenticated(saved) })).status, 200);
  assert.equal((await http({ socketPath: saved.socketPath, headers: authenticated({ ...saved, cookie: 'x'.repeat(saved.cookie.length) }) })).status, 401);
  // Owner-only: the folders 0700, the credentials and the forwarded socket 0600.
  assert.deepEqual([await mode(path.dirname(server.state)), await mode(server.state), await mode(path.join(server.state, 'desktop.json')), await mode(saved.socketPath)],
    [0o700, 0o700, 0o600, 0o600]);
  // Fixed argv, BatchMode and trust on first use (U6: accept-new, a changed key still refuses) on every call; the tunnel
  // forwards exactly the server daemon's socket.
  const calls = await s.calls();
  assert.ok(calls.length >= 2 && calls.every(c => c.argv.includes('BatchMode=yes') && c.argv.includes('StrictHostKeyChecking=accept-new') && c.argv.includes('test-host')), JSON.stringify(calls));
  const tunnel = calls.find(c => c.argv.includes('-L'));
  assert.equal(tunnel.argv[tunnel.argv.indexOf('-L') + 1], saved.socketPath + ':' + path.join(s.server, 'p9-foundation', 'daemon.sock'));
  assert.ok(tunnel.argv.includes('StreamLocalBindMask=0177') && tunnel.argv.includes('ExitOnForwardFailure=yes'));
  // No socket name, here or on the server, is longer than editor.sock's: a state folder that fit the Unix socket
  // path limit before the preview still fits, and ExitOnForwardFailure does not take the whole tunnel down.
  const names = [...tunnel.argv.flatMap((arg, i) => arg === '-L' ? tunnel.argv[i + 1].split(':') : []), ...await readdir(instance.state)].map(n => path.basename(n)).filter(n => n.endsWith('.sock'));
  assert.ok(names.length >= 4 && names.every(n => n.length <= 'editor.sock'.length), JSON.stringify(names));
  // close() removes the folder and is not a drop.
  await server.close();
  assert.ok(await gone(server.state));
  assert.equal(dropped, false);
  // editor: false (the move's tunnel) forwards the daemon's socket only.
  const move = await connectServer({ host: 'test-host', ssh: s.ssh, runtime: path.join(s.local, 'move'), editor: false });
  t.after(() => move.close());
  const moved = (await s.calls()).filter(c => c.argv.includes('-L')).at(-1);
  assert.deepEqual(moved.argv.filter(arg => arg === '-L').length, 1, JSON.stringify(moved.argv));
});

test('Server mode, Windows forward: loopback ports to the server sockets, a relay at socketPath, ended on close', { skip }, async (t) => {
  const instance = await daemon(t), s = await stage(instance);
  const server = await connectServer({ host: 'test-host', ssh: s.ssh, runtime: s.local, tcp: true });
  t.after(() => server.close());
  const saved = JSON.parse(await readFile(path.join(server.state, 'desktop.json'), 'utf8'));
  assert.equal((await server.check()).status, 'ok');
  assert.equal((await http({ socketPath: saved.socketPath, headers: authenticated(saved) })).status, 200);
  assert.equal((await http({ socketPath: saved.socketPath, headers: authenticated({ ...saved, cookie: 'x'.repeat(saved.cookie.length) }) })).status, 401);
  // Windows OpenSSH cannot listen on a Unix socket: every -L is 127.0.0.1:<port>:<the server's socket>.
  const tunnel = (await s.calls()).find(c => c.argv.includes('-L'));
  const ls = tunnel.argv.flatMap((arg, i) => arg === '-L' ? [tunnel.argv[i + 1]] : []);
  assert.deepEqual(ls.map(l => l.replace(/:\d+:/, ':P:')), ['127.0.0.1:P:' + path.join(s.server, 'p9-foundation', 'daemon.sock'),
    '127.0.0.1:P:' + path.join(s.server, 'p9-foundation', 'editor.sock')], 'no preview forward on the Windows loopback port');
  assert.equal(forwardPath('C:\\Users\\a\\p9-server\\h', 'daemon', true), forwardPath('c:\\users\\a\\p9-server\\h', 'daemon', true));
  assert.match(forwardPath('C:\\x', 'editor', true), /^\\\\\.\\pipe\\p9-remote-[0-9a-f]{20}-editor$/);
  await server.close();
  assert.ok(await gone(server.state));
  await assert.rejects(http({ socketPath: saved.socketPath, headers: authenticated(saved) }), 'the relay ends with the tunnel');
});

// U11 macro preview (SECURITY.md § Macros S9): the tunnel's third forward carries the server daemon's pv.sock, which joins a
// connection only to a port of the server itself, never P9's own; the desktop's SOCKS5 proxy (set on the preview's own
// session) carries the one opened address there and listens on nothing opened.
// socks(proxy, host, port): a SOCKS5 CONNECT the way Chromium sends it (the host as a name); the reply code, and the socket.
const socks = (proxy, host, port) => new Promise(resolve => {
  const c = net.connect(proxy, '127.0.0.1'), name = Buffer.from(host);
  let got = Buffer.alloc(0);
  c.on('error', () => {}).on('close', () => resolve({ code: null, c }));
  c.write(Buffer.from([5, 1, 0]));
  c.on('data', function data(d) {
    got = Buffer.concat([got, d]);
    if (got.length === 2) c.write(Buffer.concat([Buffer.from([5, 1, 0, 3, name.length]), name, Buffer.from([port >> 8, port & 255])]));
    if (got.length >= 12) { c.off('data', data); c.removeAllListeners('close'); resolve({ code: got[3], c, rest: got.subarray(12) }); }
  });
});
const freePort = () => new Promise(resolve => { const l = net.createServer().listen(0, '127.0.0.1', () => { const p = l.address().port; l.close(() => resolve(p)); }); });
const macroCall = instance => (route, method = 'GET', body) => http({ socketPath: path.join(instance.state, 'daemon.sock'), route, method, body: body && JSON.stringify(body),
  headers: { ...authenticated(instance.credentials), 'content-type': 'application/json', 'x-p9-op': randomUUID() } }).then(r => ({ status: r.status, body: JSON.parse(r.text) }));
// Where a daemon's tools server listens: its own note of it, beside p9.db.
const mcpPort = async (instance) => { const dir = instance.directory, file = (await readdir(dir, { recursive: true })).find(f => path.basename(f) === 'mcp-port'); return Number(await readFile(path.join(dir, file), 'utf8')); };
// A daemon with its phone listener on, on instance.phone.
const withPhone = async (t, more = async () => ({})) => {
  const phone = await freePort();
  return Object.assign(await daemon(t, undefined, false, async (paths) => ({ args: ['--remote-port', String(phone), '--remote-origin', `http://pv.p9.localhost:${phone}`, ...(await more(paths)).args ?? []] })), { phone });
};
test('Server mode preview: pv.sock is 0600 and joins any port of the server but P9\'s own, and no other host; the proxy carries only its address, only for this user, and its close cuts every connection', { skip: linuxOnly, timeout: 60000 }, async (t) => {
  const instance = await withPhone(t), s = await stage(instance);
  let pageCut;
  const cut = new Promise(resolve => { pageCut = resolve; });
  const big = 8 << 20;
  const page = createServer((req, res) => { if (req.url === '/big') return res.end(Buffer.alloc(big, 97)); if (req.url !== '/hold') { res.setHeader('content-type', 'text/plain'); return res.end('page ' + req.url + ' ' + req.headers.host); } req.socket.once('close', pageCut); res.write('held'); });
  await new Promise(resolve => page.listen(0, '127.0.0.1', resolve));
  t.after(() => { page.closeAllConnections(); page.close(); });
  const port = page.address().port;
  assert.equal(await mode(path.join(instance.state, 'pv.sock')), 0o600, 'pv.sock is not owner-only');
  const server = await connectServer({ host: 'test-host', ssh: s.ssh, runtime: s.local });
  t.after(() => server.close());
  const sock = forwardPath(server.state, 'pv');
  // Any port of the server itself, with no macro naming it; one where nothing listens is down.
  for (const host of ['127.0.0.1', 'localhost']) assert.equal(await askPreview(sock, host, port), 'ok', host);
  assert.equal(await askPreview(sock, '127.0.0.1', await freePort()), 'down');
  // P9's own listeners there, by every name: the tools server and the phone's.
  const own = { mcp: await mcpPort(instance), phone: instance.phone };
  for (const [name, p] of Object.entries(own)) {
    await new Promise((resolve, reject) => { const c = net.connect(p, '127.0.0.1', () => { c.destroy(); resolve(); }).on('error', reject); });
    for (const host of ['127.0.0.1', 'localhost', '::1']) assert.equal(await askPreview(sock, host, p), 'refused', name + ' as ' + host);
  }
  // Never another host, the server's own other addresses and names included; nor port 0.
  const lan = Object.values(os.networkInterfaces()).flat().find(i => i.family === 'IPv4' && !i.internal)?.address ?? '192.168.0.1';
  for (const host of ['127.0.0.2', '0.0.0.0', '::', '::ffff:127.0.0.1', '2130706433', lan, os.hostname(), 'x.localhost', 'LOCALHOST', 'example.com'])
    assert.equal(await askPreview(sock, host, port), 'refused', host);
  assert.equal(await askPreview(sock, '127.0.0.1', 0), 'refused', 'port 0');
  // The proxy, through a pv.sock (the real previewSock) whose connect reaches the page: here the page and the proxy share
  // one machine, so port 80, which nothing here listens on, stands for the saved one.
  const saved = 80, file = path.join(s.directory, 'pv.sock');
  const stand = previewSock(file, async (h, p) => h === 'localhost' && p === saved, () => net.connect(port, '127.0.0.1'));
  t.after(() => stand.close());
  await once(stand, 'listening');
  const proxy = await previewProxy(file, 'localhost', saved);
  t.after(() => proxy.close());
  const ask = async (host, p, route) => {
    const { code, c, rest } = await socks(proxy.port, host, p);
    if (code !== 0) { c.destroy(); return code; }
    let text = String(rest);
    c.on('data', d => { text += d; }).write(`GET ${route} HTTP/1.0\r\nHost: localhost\r\n\r\n`);
    await once(c, 'close');
    return text;
  };
  assert.match(await ask('localhost', saved, '/app'), /^HTTP\/1\.1 200 [\s\S]*page \/app localhost$/);
  // Only its own address: another port or the other loopback name is not allowed (2), even one the server would join.
  assert.equal(await ask('localhost', port, '/'), 2);
  assert.equal(await ask('127.0.0.1', saved, '/'), 2);
  // A page that sends a large body and closes at once: every byte reaches a slow reader.
  const { c: slow } = await socks(proxy.port, 'localhost', saved);
  t.after(() => slow.destroy());
  slow.pause();
  slow.write('GET /big HTTP/1.0\r\nHost: localhost\r\n\r\n');
  await new Promise(resolve => setTimeout(resolve, 1000));
  let bytes = 0, head = '';
  // Read slowly throughout, so the proxy and the daemon still hold bytes for this reader when the page's end reaches them.
  slow.on('data', d => {
    if (!head.includes('\r\n\r\n')) { head += d.toString('latin1'); bytes = head.includes('\r\n\r\n') ? head.length - head.indexOf('\r\n\r\n') - 4 : 0; } else bytes += d.length;
    slow.pause(); setTimeout(() => slow.resume(), 3);
  }).resume();
  await once(slow, 'close');
  assert.equal(bytes, big, 'the end of a large body was lost when the page closed');
  // Only this OS user. A proxy that expects another user's socket drops this one before any reply.
  const theirs = await previewProxy(file, 'localhost', saved, process.getuid() + 1);
  t.after(() => theirs.close());
  assert.equal((await socks(theirs.port, 'localhost', saved)).code, null, 'a socket of another user was answered');
  // No pv.sock behind it (the tunnel gone): refused, nothing carried.
  const lost = await previewProxy(path.join(s.directory, 'none.sock'), 'localhost', saved);
  t.after(() => lost.close());
  assert.notEqual((await socks(lost.port, 'localhost', saved)).code, 0, 'a proxy with no tunnel said ok');
  // Close cuts a connection already carried, here and at the page, not only new ones.
  const { code, c: held } = await socks(proxy.port, 'localhost', saved);
  t.after(() => held.destroy());
  assert.equal(code, 0);
  held.write('GET /hold HTTP/1.1\r\nHost: x\r\n\r\n');
  await once(held, 'data');
  const ended = once(held, 'close');
  proxy.close();
  const late = ms => new Promise((_, reject) => setTimeout(reject, ms, new Error('a carried connection outlived the close')));
  await Promise.race([Promise.all([ended, cut]), late(3000)]);
  // The handshake. A peer that leaves mid-line costs nothing; a first line split across writes, the page's bytes
  // in its last chunk, still joins.
  const quit = net.connect(file);
  quit.write('127.0.'); quit.destroy();
  const raw = net.connect(file);
  t.after(() => raw.destroy());
  raw.write('localhost ');
  await new Promise(resolve => setTimeout(resolve, 100));
  raw.write('80\nGET /split HTTP/1.0\r\n\r\n');
  let text = '';
  raw.on('data', d => { text += d; });
  await once(raw, 'close');
  assert.match(text, /^ok\nHTTP\/1\.1 200 [\s\S]*page \/split/);
  console.log('PASS remote preview: 0600, any port but P9\'s own, no other host, the proxy\'s own address and user, close cuts carried connections, split handshake');
});

// The daemon keeps watching the connection while it checks the address and connects: one that closes meanwhile
// never reaches the page, not even the bytes it sent with its first line.
test('Server mode macro preview: a connection that closes while pv.sock checks its address never reaches the page', { skip, timeout: 30000 }, async (t) => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'p9-pv-')), file = path.join(directory, 'pv.sock');
  t.after(() => rm(directory, { recursive: true, force: true }));
  let joins = 0, release;
  const gate = new Promise(resolve => { release = resolve; });
  const stand = previewSock(file, async () => { await gate; return true; }, (port, host) => { joins++; return net.connect(port, host); });
  t.after(() => stand.close());
  await once(stand, 'listening');
  const quit = net.connect(file);
  t.after(() => quit.destroy());
  quit.write('127.0.0.1 9\nGET / HTTP/1.0\r\n\r\n');
  await new Promise(resolve => setTimeout(resolve, 200));
  quit.destroy();
  await new Promise(resolve => setTimeout(resolve, 200));
  release();
  await new Promise(resolve => setTimeout(resolve, 300));
  assert.equal(joins, 0, 'a connection closed during the check still reached the page');
  // The check ends in the turn between the server dropping its count and the socket's close event.
  const file2 = path.join(directory, 'pv2.sock'), count = () => new Promise(resolve => late.getConnections((e, n) => resolve(e ? -1 : n)));
  const late = previewSock(file2, async () => { while (await count() !== 0) await new Promise(resolve => setImmediate(resolve)); return true; }, (port, host) => { joins++; return net.connect(port, host); });
  t.after(() => late.close());
  await once(late, 'listening');
  const gap = net.connect(file2);
  gap.write('127.0.0.1 9\nGET / HTTP/1.0\r\n\r\n');
  await new Promise(resolve => setTimeout(resolve, 100));
  gap.destroy();
  await new Promise(resolve => setTimeout(resolve, 300));
  assert.equal(joins, 0, 'a connection the server no longer counted still reached the page');
});

// In the window: the view loads the saved address itself through its session's proxy, so the
// page's Host and an absolute redirect back to it work, a port this computer uses does not matter, nothing listens on the
// saved address here, and a port-less address opens; a close, a reload or a machine switch landing while an open still
// waits on the tunnel leaves no view. The page and the desktop share this machine, so the server's pv.sock is swapped for
// one (the real previewSock) whose connect reaches the page's own port.
test('Server mode macro preview in the window: the saved address through the proxy, a port-less address, a close, a reload and a switch while it opens', { skip: linuxOnly, timeout: 120000 }, async (t) => {
  const markers = async ({ workspace }) => {
    for (const marker of ['uuid-sessions', 'claude-home']) await writeFile(path.join(workspace, marker), '');
    return { args: ['--acp-override', path.join(root, 'test/fake-acp-agent.mjs')] };
  };
  const local = await daemon(t), remote = await daemon(t, undefined, false, markers), s = await stage(remote), call = macroCall(remote);
  // A program here on the saved port, held from the start: a port picked free and bound later was taken in between in a full run.
  const taken = createServer((req, res) => res.end('this computer'));
  await new Promise(resolve => taken.listen(0, '127.0.0.1', resolve));
  t.after(() => taken.close(() => {}));
  const saved = taken.address().port, url = `http://localhost:${saved}/`, hosts = [];
  const site = createServer((req, res) => {
    hosts.push(req.headers.host);
    if (req.url === '/go') { res.writeHead(302, { location: url + 'landed' }); return res.end(); }
    res.setHeader('content-type', 'text/html'); res.end('<title>Shop</title><h1>Shop ' + req.url.replace(/[<>&"']/g, (c) => '&#' + c.charCodeAt(0) + ';') + '</h1>');
  });
  await new Promise(resolve => site.listen(0, '127.0.0.1', resolve));
  t.after(() => { site.closeAllConnections(); site.close(); });
  let held = null, entered = () => {}, joins = 0, target = 0; // target: where the server's page is, 0 for the page's own port
  // hold(): the next address checks wait until release(); inside settles once the daemon is checking one.
  const hold = () => { let release; held = new Promise(r => { release = r; }); const inside = new Promise(r => { entered = r; }); return { inside, release: () => { held = null; release(); } }; };
  // O339/O351 (a): when, and in what order, pv.sock was asked and joined, printed if the server joins after the close.
  const pvTrace = [], pv0 = Date.now(), pvMark = (what) => pvTrace.push((Date.now() - pv0) + ' ms ' + what);
  const stand = previewSock(path.join(remote.state, 'pv.sock'), async (h, p) => { pvMark('ask ' + h + ':' + p + (held ? ' held' : '')); if (held) { entered(); await held; } return h === 'localhost' && (p === saved || p === 80); },
    () => { joins++; pvMark('join'); return net.connect(target || site.address().port, '127.0.0.1'); });
  t.after(() => stand.close());
  const project = (await call('/projects', 'POST', { name: 'Shop', work: { kind: 'p9' } })).body.project.id, macro = randomUUID();
  assert.equal((await call(`/projects/${project}/macros/${macro}`, 'PUT', { name: 'Serve', kind: 'command', command: 'true', url })).status, 200);
  await call('/chat', 'POST', { provider: 'claude', project }); // the chat whose project's macros the workspace card lists
  const profile = path.join(s.directory, 'profile');
  await mkdir(profile);
  await writeFile(path.join(profile, 'p9-server.json'), JSON.stringify({ host: 'test-host' }));
  const env = { ...process.env, P9_SSH: s.ssh, XDG_RUNTIME_DIR: s.local }; delete env.ELECTRON_RUN_AS_NODE;
  const app = await _electron.launch({ args: [path.join(root, 'apps/desktop/start.cjs'), '--state', local.state, '--user-data-dir=' + profile], env, chromiumSandbox: true, timeout: 20000 });
  const proc = app.process();
  t.after(async () => { await Promise.race([app.close(), new Promise(resolve => setTimeout(resolve, 15000))]); proc.kill(); });
  const page = await app.firstWindow();
  await page.locator('[data-slot="daemon-status"]', { hasText: 'Connected to test-host' }).waitFor({ timeout: 30000 });
  await page.addStyleTag({ content: '[data-slot="toast"]{display:none!important}' }); // the setup toast would cover the line in the shot
  const size = (w, h) => app.evaluate(({ BrowserWindow }, [w, h]) => { const b = BrowserWindow.getAllWindows()[0]; b.setMinimumSize(360, 500); b.setContentSize(w, h); }, [w, h]);
  await size(1400, 900);
  const view = () => app.evaluate(({ BrowserWindow }, o) => BrowserWindow.getAllWindows()[0].contentView.children.find(c => c.webContents?.getURL().startsWith(o))?.webContents.getURL() ?? null, url);
  const until = async (fn, what, ms = 15000) => { for (const end = Date.now() + ms; ; await new Promise(r => setTimeout(r, 100))) { const v = await fn(); if (v) return v; if (Date.now() > end) assert.fail(what); } };
  // A close while an open still waits on the server lands at once, and the server never joins the page.
  let gate = hold();
  const before = joins, opening = page.evaluate(u => window.p9.preview({ visible: true, reload: true, url: u, x: 0, y: 0, width: 300, height: 300 }), url);
  await gate.inside;
  const asked = Date.now();
  await page.evaluate(() => window.p9.preview({ url: null })); pvMark('closed');
  assert.ok(Date.now() - asked < 800, 'the close waited behind the open (' + (Date.now() - asked) + ' ms)');
  // The close cuts the app's end at once; the ssh forward carries that to pv.sock a moment later.
  await until(() => new Promise(r => stand.getConnections((e, n) => r(!e && n === 0))), 'the closed ask never left pv.sock');
  pvMark('no connection'); gate.release();
  await opening;
  await page.waitForTimeout(1500);
  assert.equal(await view(), null, 'a view opened after the close');
  assert.equal(joins, before, 'the server joined the page after the close: ' + pvTrace.join(', '));
  // The program held on the saved port since the start is not the page, and does not stop the preview (the "in use" line is gone).
  // The chat's project macro row (the workspace card's Macros), its Open preview.
  await cardsOn(page);
  await page.locator(`[data-macro-id="${macro}"] [data-slot="macro-preview"]`).click({ timeout: 30000 });
  await until(async () => (await view()) === url, 'the saved address did not load as itself');
  const inView = (u, js) => app.evaluate(({ webContents }, [u, js]) => webContents.getAllWebContents().find(w => w.getURL().startsWith(u)).executeJavaScript(js, true), [u, js]);
  await until(async () => (await inView(url, 'document.body.innerText')).includes('Shop /'), 'the view showed this computer\'s port, not the server\'s page');
  assert.ok(hosts.length && hosts.every(h => h === 'localhost:' + saved), JSON.stringify(hosts));
  await new Promise(resolve => taken.close(resolve));
  // Nothing listens on the saved address here while the preview is open, so a browser there reaches nothing.
  await assert.rejects(fetch(url), 'the saved address answered on this computer while the preview was open');
  assert.equal(await page.locator('[data-slot="preview-note"]').count(), 0, 'no refusal line over the preview');
  await size(390, 844);
  await page.waitForFunction(() => innerWidth === 390, null, { timeout: 10000 });
  await page.waitForTimeout(400);
  if (process.env.CI !== 'true') console.log('P9_SHOT macro-preview-remote-phone ' + (await page.screenshot()).toString('base64'));
  await size(1400, 900);
  await page.waitForFunction(() => innerWidth === 1400, null, { timeout: 10000 });
  // The phone layout has no preview, so the view was hidden at 390. With the room back its tab is there again, on its page.
  await until(async () => (await view()) === url, 'the preview was not there again at 1400');
  await app.evaluate(({ webContents }, u) => webContents.getAllWebContents().find(w => w.getURL().startsWith(u)).executeJavaScript('location.href = "/go"; 1'), url);
  await until(async () => (await view()) === url + 'landed', 'an absolute redirect back to the saved address was blocked');
  // A port-less address (port 80) opens as itself; nothing here listens on 80. Its server is not up yet (as with
  // Open preview on run): the view asks again until it is.
  target = await freePort();
  await page.evaluate(() => window.p9.preview({ visible: true, reload: true, url: 'http://localhost/', x: 0, y: 0, width: 300, height: 300 }));
  await page.waitForTimeout(1500);
  target = 0;
  await until(async () => (await inView('http://localhost/', 'document.body.innerText').catch(() => '')).includes('Shop /'), 'http://localhost/ did not open');
  assert.equal(hosts.at(-1), 'localhost');
  // Its tab is closed first: a tab kept over the reload would rightly load its page again.
  assert.equal(await page.getByRole('button', { name: 'Open in browser' }).count(), 0, 'on a remote the address is the server\'s, not this computer\'s');
  await page.locator('[data-slot="side-tab"]', { hasText: 'Serve' }).locator('[data-slot="side-tab-close"]').click();
  // A reload of the window while a Reload still waits on the server's address check: no view once the check answers.
  gate = hold();
  const reload = page.evaluate(u => window.p9.preview({ visible: true, url: u, reload: true, x: 0, y: 0, width: 300, height: 300 }), url).catch(() => {});
  await gate.inside;
  await page.reload(); await reload;
  gate.release();
  await page.waitForTimeout(2000);
  assert.equal(await view(), null, 'a view opened after the window reloaded');
  // An open the old page asks for while it unloads (its redraws still run until the new page commits): no view either.
  gate = hold();
  await page.evaluate(u => addEventListener('pagehide', () => { window.p9.preview({ visible: true, reload: true, url: u, x: 0, y: 0, width: 300, height: 300 }); }), url);
  await page.reload();
  gate.release();
  await page.waitForTimeout(2000);
  assert.equal(await view(), null, 'an open the unloading page asked for opened a view');
  // A machine switch while a Reload still waits on the server's address check: once the check answers, no view opens.
  await page.locator('[data-slot="daemon-status"]', { hasText: 'Connected to test-host' }).waitFor({ timeout: 30000 });
  await page.evaluate(u => window.p9.preview({ visible: true, reload: true, url: u, x: 0, y: 0, width: 300, height: 300 }), url);
  await until(async () => (await view()) === url, 'the page did not open again');
  gate = hold();
  const reopening = page.evaluate(u => window.p9.preview({ visible: true, url: u, reload: true, x: 0, y: 0, width: 300, height: 300 }), url);
  await gate.inside;
  await switchServer(page, null);
  gate.release();
  await reopening.catch(() => {});
  await page.waitForTimeout(1500);
  assert.equal(await view(), null, 'the waiting Reload opened a view after the switch');
});

// localhost is the server itself whatever its hosts file or DNS says, and either loopback answers for it.
test('Server mode preview: localhost is never looked up, and reaches a page on either loopback', { skip, timeout: 30000 }, async (t) => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'p9-pv-')), file = path.join(directory, 'pv.sock'), looked = [], real = dns.lookup;
  const watched = (name, options, done) => { looked.push(name); (done ?? options)(Object.assign(new Error('looked up'), { code: 'ENOTFOUND' })); };
  t.after(() => { dns.lookup = real; return rm(directory, { recursive: true, force: true }); });
  const stand = previewSock(file, async () => true);
  t.after(() => stand.close());
  await once(stand, 'listening');
  for (const address of ['127.0.0.1', '::1']) {
    const page = net.createServer(c => c.destroy()), up = await new Promise(resolve => page.once('error', () => resolve(false)).listen(0, address, () => resolve(true)));
    if (!up) { t.diagnostic('no ' + address + ' on this machine'); continue; }
    t.after(() => page.close());
    dns.lookup = watched; // not while the page starts to listen, which asks it too
    assert.equal(await askPreview(file, 'localhost', page.address().port), 'ok', address);
    dns.lookup = real;
  }
  assert.deepEqual(looked, []);
});

// The whole way, nothing swapped: an address typed in the window, the tunnel, the server's own pv.sock, a page there that
// tries every way it has to another port of that machine and to P9 there.
test('Server mode preview in the window: a typed address opens; its page reaches no other port there, nor P9', { skip: linuxOnly, timeout: 120000 }, async (t) => {
  const local = await daemon(t), remote = await withPhone(t, async ({ workspace }) => {
    for (const marker of ['uuid-sessions', 'claude-home']) await writeFile(path.join(workspace, marker), '');
    return { args: ['--acp-override', path.join(root, 'test/fake-acp-agent.mjs')] };
  }), s = await stage(remote), call = macroCall(remote), mcp = await mcpPort(remote);
  const hits = [], other = createServer((req, res) => { hits.push(req.headers.host + req.url); res.setHeader('access-control-allow-origin', '*'); res.end('secret'); });
  await new Promise(resolve => other.listen(0, '0.0.0.0', resolve)); // on this computer's network too
  const lan = Object.values(os.networkInterfaces()).flat().find(i => i.family === 'IPv4' && !i.internal)?.address ?? '0.0.0.0'; // a box with no network: not loopback to the page either
  const secret = other.address().port, page0 = createServer((req, res) => {
    if (req.url === '/away') { res.writeHead(302, { location: `http://localhost:${secret}/redirect` }); return res.end(); }
    if (req.url === '/frame') { res.writeHead(302, { location: `http://127.0.0.1:${secret}/frame-redirect` }); return res.end(); }
    res.setHeader('content-type', 'text/html'); res.end('<title>Dev</title><h1>Dev page</h1>');
  });
  await new Promise(resolve => page0.listen(0, '127.0.0.1', resolve));
  t.after(() => { for (const x of [other, page0]) { x.closeAllConnections(); x.close(); } });
  const port = page0.address().port, url = `http://localhost:${port}/`;
  const project = (await call('/projects', 'POST', { name: 'Dev', work: { kind: 'p9' } })).body.project.id;
  await call('/chat', 'POST', { provider: 'claude', project });
  const profile = path.join(s.directory, 'profile');
  await mkdir(profile);
  await writeFile(path.join(profile, 'p9-server.json'), JSON.stringify({ host: 'test-host' }));
  const env = { ...process.env, P9_SSH: s.ssh, XDG_RUNTIME_DIR: s.local }; delete env.ELECTRON_RUN_AS_NODE;
  const app = await _electron.launch({ args: [path.join(root, 'apps/desktop/start.cjs'), '--state', local.state, '--user-data-dir=' + profile], env, chromiumSandbox: true, timeout: 20000 });
  const proc = app.process();
  t.after(async () => { await Promise.race([app.close(), new Promise(resolve => setTimeout(resolve, 15000))]); proc.kill(); });
  const page = await app.firstWindow();
  await page.locator('[data-slot="daemon-status"]', { hasText: 'Connected to test-host' }).waitFor({ timeout: 30000 });
  await page.addStyleTag({ content: '[data-slot="toast"]{display:none!important}' });
  await app.evaluate(({ BrowserWindow }) => { const b = BrowserWindow.getAllWindows()[0]; b.setMinimumSize(360, 500); b.setContentSize(1400, 900); });
  await page.waitForFunction(() => innerWidth === 1400, null, { timeout: 10000 });
  const until = async (fn, what, ms = 15000) => { for (const end = Date.now() + ms; ; await new Promise(r => setTimeout(r, 100))) { if (await fn()) return; if (Date.now() > end) assert.fail(what); } };
  const at = (u) => app.evaluate(({ webContents }, u) => webContents.getAllWebContents().some(w => w.getURL() === u), u);
  const inView = (js) => app.evaluate(({ webContents }, [u, js]) => webContents.getAllWebContents().find(w => w.getURL().startsWith(u)).executeJavaScript(js, true), [url, js]);
  const type = async (text) => {
    await page.keyboard.press('Control+k');
    await page.getByRole('combobox', { name: 'Search commands and chats' }).fill('Open a localhost page');
    await page.locator('[data-slot="command-item"]', { hasText: 'Open a localhost page' }).click();
    const box = page.getByLabel('Port or address on test-host');
    await box.waitFor(); await box.fill(text); await box.press('Enter');
  };
  await type(String(port));
  await until(() => at(url), 'the typed port did not open');
  assert.equal(await inView('document.body.innerText'), 'Dev page');
  if (process.env.CI !== 'true') { await page.waitForTimeout(400); console.log('P9_SHOT local-page-remote ' + (await page.screenshot()).toString('base64')); }
  // Its own port answers; no other does, by any name, nor P9's two.
  assert.equal(await inView(`fetch('/x').then(r => r.status)`), 200);
  const tries = [secret, mcp, remote.phone].flatMap(p => ['localhost', '127.0.0.1', '[::1]', 'foo.localhost', '127.0.0.2', '0.0.0.0', lan, os.hostname()].map(h => `http://${h}:${p}/`));
  const got = await inView(`Promise.all(${JSON.stringify(tries)}.flatMap(u => [
    fetch(u + 'fetch', { mode: 'no-cors', signal: AbortSignal.timeout(4000) }).then(() => 'reached ' + u, () => null),
    fetch(u + 'post', { method: 'POST', mode: 'no-cors', body: '{}', signal: AbortSignal.timeout(4000) }).then(() => 'posted ' + u, () => null),
    new Promise(done => { const w = new WebSocket(u.replace('http', 'ws') + 'ws'); w.onopen = () => done('socket ' + u); w.onerror = () => done(null); setTimeout(done, 4000, null); }),
    new Promise(done => { const f = document.createElement('iframe'); f.src = u + 'iframe'; f.onload = () => done(null); document.body.append(f); setTimeout(done, 4000, null); }),
  ]).concat(new Promise(done => { const f = document.createElement('iframe'); f.src = '/frame'; document.body.append(f); setTimeout(done, 3000, null); })))`);
  assert.deepEqual(got.filter(Boolean), [], 'the page reached another port');
  // The page itself moves nowhere else, by a redirect or by its own script.
  await inView(`location.href = '/away'; 1`); await page.waitForTimeout(1500);
  await inView(`location.href = 'http://localhost:${secret}/moved'; 1`); await page.waitForTimeout(1500);
  assert.ok(await at(url), 'the page left its address');
  assert.deepEqual(hits, [], 'another service there was asked');
  // A macro's page, whose address the user saved, still loads this computer's network (a dev page's own API there).
  await page.evaluate(u => window.p9.preview({ visible: true, reload: true, url: u, macro: true, x: 700, y: 100, width: 300, height: 300 }), url);
  await until(async () => (await inView('document.body.innerText').catch(() => '')) === 'Dev page', 'the macro\'s page did not open');
  assert.equal(await inView(`fetch('http://${lan}:${secret}/api').then(r => r.text(), () => 'nothing')`), 'secret');
  assert.deepEqual(hits, [lan + ':' + secret + '/api']);
  // Closed: its proxy stays until the page's storage is cleared and its service workers are gone.
  assert.deepEqual(await app.evaluate(async ({ webContents, BrowserWindow }, u) => {
    const net = process.getBuiltinModule('node:net'), s = webContents.getAllWebContents().find(w => w.getURL() === u).session, clear = s.clearStorageData.bind(s);
    const port = Number((await s.resolveProxy(u)).split(':')[1]), free = () => new Promise(done => { const x = net.createServer().once('error', () => done(false)).listen(port, '127.0.0.1', () => x.close(() => done(true))); });
    let go; s.clearStorageData = async () => { await new Promise(r => { go = r; }); await clear(); };
    await BrowserWindow.getAllWindows()[0].webContents.executeJavaScript('window.p9.preview({ url: null })');
    await new Promise(r => setTimeout(r, 300)); const during = await free(); go();
    for (const end = Date.now() + 5000; Date.now() < end; await new Promise(r => setTimeout(r, 50))) if (await free()) return [port > 0, during, true];
    return [port > 0, during, false];
  }, url), [true, false, true], 'the preview\'s port: held while it is cleared, free after');
  // P9's own port, typed: refused in words, no view.
  await type('127.0.0.1:' + mcp + '/mcp');
  await page.locator('[data-slot="preview-note"]', { hasText: 'one of P9\'s own' }).waitFor({ timeout: 15000 });
  assert.equal(await at(`http://127.0.0.1:${mcp}/mcp`), false);
  if (process.env.CI !== 'true') { await page.waitForTimeout(400); console.log('P9_SHOT local-page-own-port ' + (await page.screenshot()).toString('base64')); }
});

test('Server mode: a start removes askpass files left over an hour by a stopped window, and nothing else', async (t) => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'p9-sweep-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const old = ['ask-0a1b', 'ask-0a1b.js', 'ask-0a1b.cmd', 'ask-22cc.log'], fresh = ['ask-3d4e', 'ask-3d4e.js'], other = ['ctl-host', 'ask-notes.txt'];
  for (const name of [...old, ...fresh, ...other]) await writeFile(path.join(dir, name), '');
  const hours = (n) => new Date(Date.now() - n * 3600_000);
  for (const name of [...old, ...other]) await utimes(path.join(dir, name), hours(2), hours(2));
  // A link job's folder goes with its process, however new it is; a running one's stays.
  const ended = spawnSync(process.execPath, ['-e', '']).pid, dead = 'link-' + ended + '-0a1b2c3d', running = 'link-' + process.pid + '-0a1b2c3d';
  for (const name of [dead, running]) { await mkdir(path.join(dir, name)); await writeFile(path.join(dir, name, 'desktop.json'), '{}'); }
  assert.deepEqual((await sweepAsks(dir)).sort(), [...old, dead].sort());
  assert.deepEqual((await readdir(dir)).sort(), [...fresh, ...other, running].sort(), 'a fresh ask or a file not P9\'s was removed');
  assert.deepEqual(await sweepAsks(path.join(dir, 'none')), [], 'a missing folder is nothing to do');
});

test('Server mode: host names ssh would read as options are refused before ssh runs', { skip }, async () => {
  const s = await stage();
  for (const host of ['-oProxyCommand=touch pwned', 'a b', 'a;b', '$(id)', '', 'a\nb', 'x'.repeat(254)]) {
    await assert.rejects(connectServer({ host, ssh: s.ssh, runtime: s.local }), /server-host-refused/, JSON.stringify(host));
    assert.equal(await restartServer(host, s.ssh), false);
  }
  assert.deepEqual(await s.calls(), []);
  // A server that answers but runs no P9, and one ssh cannot reach, say so apart.
  await assert.rejects(connectServer({ host: 'test-host', ssh: s.ssh, runtime: s.local }), /server-no-p9/);
  // No ssh program at all names itself, apart from a remote ssh cannot reach.
  await assert.rejects(connectServer({ host: 'test-host', ssh: path.join(s.directory, 'no-ssh'), runtime: s.local }), /ssh-missing/);
});

// A non-tty ssh session can come without $XDG_RUNTIME_DIR (a home server, 2026-10-26); the read falls back to systemd's /run/user/<uid>.
test('Server mode: the server read works without $XDG_RUNTIME_DIR', { skip }, () => {
  const env = { ...process.env }; delete env.XDG_RUNTIME_DIR;
  assert.equal(execFileSync('sh', ['-c', READ], { env, encoding: 'utf8' }).split('\n')[0], '/run/user/' + process.getuid());
});

test('Server mode: a lost tunnel is a drop, and a restarted server daemon is found again', { skip }, async (t) => {
  const instance = await daemon(t), s = await stage(instance);
  let drop;
  const dropped = new Promise(resolve => { drop = resolve; });
  const server = await connectServer({ host: 'test-host', ssh: s.ssh, runtime: s.local, onDrop: drop });
  t.after(() => server.close());
  // The server daemon restarts (new boot, new credentials) under the same runtime path; the forward stays up.
  instance.child.kill('SIGTERM');
  await once(instance.child, 'exit');
  const second = await restart(t, instance, 'state-2');
  await rm(path.join(s.server, 'p9-foundation'));
  await symlink(second.state, path.join(s.server, 'p9-foundation'));
  assert.notEqual(second.credentials.cookie, instance.credentials.cookie);
  assert.equal((await server.check()).status, 'ok');
  assert.equal(JSON.parse(await readFile(path.join(server.state, 'desktop.json'), 'utf8')).cookie, second.credentials.cookie);
  // #517 review 5: that 401's re-read is REREAD, which starts no P9 there (remote-keep.test.mjs runs it on a stopped one), so
  // a Disconnect and turn off landing while it runs stays off. The connect's own read is READ.
  const scripts = (await s.calls()).map(c => c.argv.at(-1));
  assert.deepEqual([scripts.filter(a => a === READ).length, scripts.filter(a => a === REREAD).length], [1, 1], 'one READ at the connect, one REREAD at the 401');
  // The ssh process ends (lid closed, network gone): onDrop runs and the folder goes.
  process.kill((await s.calls()).find(c => c.argv.includes('-L')).pid, 'SIGTERM');
  await Promise.race([dropped, new Promise((_, reject) => setTimeout(() => reject(new Error('no onDrop')), 5000))]);
  assert.ok(await gone(server.state));
});

test('Server mode: ~/.ssh/config hosts for the Settings list', { skip }, async () => {
  const s = await stage(), file = path.join(s.directory, 'config');
  await writeFile(file, 'Host homebox laptop\n  HostName 192.0.2.1\nHost *.example !bad -evil\nInclude other\n  host Lower\nMatch all\nHost homebox\n');
  assert.deepEqual(await sshHosts(file), ['homebox', 'laptop', 'Lower']);
  assert.deepEqual(await sshHosts(path.join(s.directory, 'none')), []);
});

test('Server mode in the window: badge, status, local-only actions, switch back', { skip }, async (t) => {
  const local = await daemon(t), remote = await daemon(t), s = await stage(remote);
  const profile = path.join(s.directory, 'profile'), forward = path.join(s.local, 'p9-server', 'test-host');
  await mkdir(profile);
  await writeFile(path.join(profile, 'p9-server.json'), JSON.stringify({ host: 'test-host' }));
  const env = { ...process.env, P9_SSH: s.ssh, XDG_RUNTIME_DIR: s.local }; delete env.ELECTRON_RUN_AS_NODE;
  const app = await _electron.launch({ args: [path.join(root, 'apps/desktop/start.cjs'), '--state', local.state, '--user-data-dir=' + profile], env, chromiumSandbox: true, timeout: 20000 });
  const proc = app.process();
  t.after(async () => { await Promise.race([app.close(), new Promise((resolve) => setTimeout(resolve, 15000))]); proc.kill(); });
  const page = await app.firstWindow();
  await page.locator('[data-slot="daemon-status"]').waitFor();
  const status = async want => {
    let last;
    for (const end = Date.now() + 20000; Date.now() < end; await new Promise(resolve => setTimeout(resolve, 250))) {
      last = await page.evaluate(() => window.p9.getStatus()).catch(error => error.message);
      if (JSON.stringify(last) === JSON.stringify(want)) return;
    }
    assert.deepEqual(last, want);
  };
  await status({ status: 'ok', mode: 'server', host: 'test-host', background: false, ask: false });
  // Before F10 and O12 (was a text check of main.mjs): the catalog main hands a window on a remote is not this computer's own.
  assert.equal(await page.evaluate(() => window.p9.agents.local), false, 'on a remote: not local');
  assert.equal(JSON.parse(await readFile(path.join(forward, 'desktop.json'), 'utf8')).cookie, remote.credentials.cookie);
  await page.locator('[data-slot="daemon-status"]', { hasText: 'Connected to test-host' }).waitFor();
  // The files panel has no Send files to remote in Remote mode: the files are the remote's already.
  await page.setViewportSize({ width: 1280, height: 800 });
  await openFiles(page);
  await page.waitForTimeout(1500);
  if (process.env.CI !== 'true') console.log('P9_SHOT remote-files ' + (await page.screenshot()).toString('base64'));
  assert.equal(await page.locator('[data-slot="files-send"]').count(), 0, 'no Send files to remote in Remote mode');
  // This computer's service is not touched from Server mode, the IPC takes only a host name ssh cannot read as an option.
  assert.deepEqual(await page.evaluate(async () => [await window.p9.repairService(), await window.p9.workspaceChange(), await window.p9.pickFolder(),
    await window.p9.server('-oProxyCommand=x').then(() => 'taken', e => e.message.includes('ipc-sender-refused'))]),
  [{ error: 'server-mode-local-only' }, { error: 'server-mode-local-only' }, { remote: true }, true]);
  // U4: the owner browses folders on the server with File protection on. A click selects, a double click opens,
  // and a breadcrumb goes back. Any needed approval happens when the owner selects the working folder.
  await mkdir(path.join(remote.workspace, 'proj', 'sub'), { recursive: true });
  const dlg = page.locator('[data-slot="remote-folders"]'), row = name => dlg.locator('[data-fdir]', { hasText: new RegExp('^' + name + '$') });
  const folder = page.locator('[data-slot="chat-folder"] button'), why = dlg.locator('[data-slot="dialog-description"]'), up = dlg.getByRole('button', { name: 'Up', exact: true });
  const bar = dlg.getByLabel('Folder path'), crumbs = dlg.locator('nav[aria-label="Folder"]');
  const choose = async () => { if (!await folder.isVisible()) await page.getByRole('button', { name: 'New chat', exact: true }).click(); await folder.click(); };
  await choose();
  const workspaceCrumb = crumbs.getByRole('button', { name: path.basename(remote.workspace), exact: true });
  await workspaceCrumb.waitFor({ timeout: 10000 });
  assert.equal(await up.isEnabled(), true, 'the owner can browse above the workspace');
  assert.equal(await why.isVisible(), false);
  await row('proj').dblclick({ timeout: 10000 });
  await row('sub').click({ timeout: 10000 });
  assert.equal(await row('sub').getAttribute('aria-pressed'), 'true', 'one click selects, it does not open');
  await dlg.locator('[data-slot="folder-at"]', { hasText: /: proj\/sub$/ }).waitFor({ timeout: 5000 });
  if (process.env.CI !== 'true') console.log('P9_SHOT remote-folder ' + (await page.screenshot()).toString('base64'));
  await row('sub').dblclick();
  await crumbs.locator('[aria-current]', { hasText: /^sub$/ }).waitFor({ timeout: 10000 });
  assert.deepEqual((await crumbs.locator('button').allTextContents()).slice(-3), [path.basename(remote.workspace), 'proj', 'sub']);
  // A breadcrumb goes back up; Up goes one folder up.
  await workspaceCrumb.click();
  await row('proj').waitFor({ timeout: 10000 });
  await row('proj').dblclick(); await row('sub').waitFor({ timeout: 10000 });
  await up.click();
  await row('proj').waitFor({ timeout: 10000 });
  await row('proj').dblclick(); await row('sub').waitFor({ timeout: 10000 });
  await dlg.getByRole('button', { name: 'Select', exact: true }).click();
  await folder.filter({ hasText: path.join(remote.workspace, 'proj') }).waitFor({ timeout: 10000 });
  // Cancel keeps the folder picked before.
  await choose();
  await row('proj').dblclick({ timeout: 10000 }); await row('sub').click({ timeout: 10000 });
  await dlg.getByRole('button', { name: 'Cancel', exact: true }).click();
  await dlg.waitFor({ state: 'hidden', timeout: 5000 });
  assert.match(await folder.innerText(), /proj/, 'Cancel changes nothing');
  // Outside the workspace, Select confirms the exact folder on the server. File protection stays on.
  const protection = await http({ socketPath: path.join(remote.state, 'daemon.sock'), route: '/file-protection',
    headers: authenticated(remote.credentials) });
  assert.equal(JSON.parse(protection.text).on, true);
  await mkdir(path.join(path.dirname(remote.workspace), 'outside-ws'), { recursive: true });
  await choose();
  await crumbs.locator('[aria-current]', { hasText: new RegExp('^' + path.basename(remote.workspace) + '$') }).waitFor({ timeout: 10000 });
  assert.equal(await why.isVisible(), false, 'no limit to explain');
  const top = await bar.inputValue();
  await up.click();
  await row('outside-ws').click({ timeout: 10000 });
  if (process.env.CI !== 'true') console.log('P9_SHOT remote-folder-loose ' + (await page.screenshot()).toString('base64'));
  await row('outside-ws').dblclick();
  await page.waitForFunction(top => document.querySelector('[data-slot="remote-folders"] [aria-label="Folder path"]').value === top.replace(/[^/]+$/, 'outside-ws'), top, { timeout: 10000 });
  // Typed path: Enter goes there (trailing slash dropped); a missing folder stays put and says why; "/" is a breadcrumb.
  await bar.fill(path.join(remote.workspace, 'proj') + '/');
  await bar.press('Enter');
  await row('sub').waitFor({ timeout: 10000 });
  await bar.fill(path.join(remote.workspace, 'missing'));
  await bar.press('Enter');
  await why.filter({ hasText: 'There is no folder at' }).waitFor({ timeout: 10000 });
  assert.equal(await row('sub').isVisible(), true, 'a refused folder leaves the list where it was');
  await crumbs.locator('button', { hasText: /^\/$/ }).click();
  await page.waitForFunction(() => document.querySelector('[data-slot="remote-folders"] [aria-label="Folder path"]').value === '/', null, { timeout: 10000 });
  assert.equal(await up.isDisabled(), true, '"/" has no parent');
  await bar.fill(path.join(path.dirname(remote.workspace), 'outside-ws'));
  await bar.press('Enter');
  await crumbs.locator('[aria-current]', { hasText: /^outside-ws$/ }).waitFor({ timeout: 10000 });
  await dlg.getByRole('button', { name: 'Select', exact: true }).click();
  await folder.filter({ hasText: 'outside-ws' }).waitFor({ timeout: 10000 });
  await page.keyboard.press('Escape');
  // The badge's menu says the remote in use is connected; This computer switches to Local: the window reloads onto this
  // computer's daemon and the forward closes.
  await cardsOn(page);
  await page.locator('[data-slot="workspace-server"]').click();
  await page.locator('[data-slot="server-row"]', { hasText: 'test-host' }).getByText('Connected', { exact: true }).waitFor({ timeout: 10000 });
  await page.locator('[data-slot="server-row"]').first().click();
  await page.locator('[data-slot="daemon-status"]', { hasText: 'Daemon connected' }).waitFor();
  await status({ status: 'ok' });
  assert.equal(await page.evaluate(() => window.p9.agents.local), true, 'back on this computer: local');
  assert.ok(await gone(forward));
  assert.deepEqual(JSON.parse(await readFile(path.join(profile, 'p9-server.json'), 'utf8')), { host: null, last: 'test-host', remotes: [], keep: {}, noKey: [], devPorts: {} });
});

// Rows I1 and I2 in the window: the Temporary or Always on question (U6), the status line with Make it always on, the admin password window
// it opens when the remote needs one, and the Settings choice, in both themes. Main's status, keep and admin answers are
// replayed here (remote-keep.test.mjs and remote-admin.test.mjs test what they run).
test('Temporary or Always on in the window: the question, the status line, the admin password window, the Settings choice', { skip, timeout: 120000 }, async (t) => {
  const local = await daemon(t), remote = await daemon(t), s = await stage(remote);
  const profile = path.join(s.directory, 'profile');
  await mkdir(profile);
  await writeFile(path.join(profile, 'p9-server.json'), JSON.stringify({ host: 'test-host', remotes: ['test-host', 'small-board'], keep: { 'small-board': false } }));
  const env = { ...process.env, P9_SSH: s.ssh, XDG_RUNTIME_DIR: s.local }; delete env.ELECTRON_RUN_AS_NODE;
  const app = await _electron.launch({ args: [path.join(root, 'apps/desktop/start.cjs'), '--state', local.state, '--user-data-dir=' + profile], env, chromiumSandbox: true, timeout: 20000 });
  const proc = app.process();
  t.after(async () => { await Promise.race([app.close(), new Promise((resolve) => setTimeout(resolve, 15000))]); proc.kill(); });
  const page = await app.firstWindow();
  await page.locator('[data-slot="daemon-status"]').waitFor({ timeout: 20000 });
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setContentSize(1400, 900));
  const shot = async (name, what = page) => { await page.waitForTimeout(300); if (process.env.CI !== 'true') console.log('P9_SHOT ' + name + ' ' + (await what.screenshot({ animations: 'disabled' })).toString('base64')); };
  const command = 'sudo loginctl enable-linger "$(id -un)"';
  const set = (state) => app.evaluate((_, st) => { globalThis.keepTest.state = { status: 'ok', mode: 'server', host: 'test-host', ...st }; }, state);
  await app.evaluate(({ ipcMain }) => {
    const k = globalThis.keepTest = { calls: [], state: { status: 'ok', mode: 'server', host: 'test-host', background: true, ask: true } };
    ipcMain.removeHandler('p9:get-status'); ipcMain.handle('p9:get-status', () => k.state);
    ipcMain.removeHandler('p9:remote-keep'); ipcMain.handle('p9:remote-keep', (_, ...a) => { k.calls.push(['keep', ...a]); return {}; });
    ipcMain.removeHandler('p9:remote-admin'); ipcMain.handle('p9:remote-admin', (_, ...a) => { k.calls.push(['admin', ...a]); return {}; });
  });
  const calls = () => app.evaluate(() => globalThis.keepTest.calls);
  const line = (text) => page.locator('[data-slot="keep-note"] [role="status"]', { hasText: text }).waitFor({ timeout: 15000 });
  // The question, once: Temporary without Do not ask again stores nothing. No password login, so no key checkbox.
  await page.locator('[data-slot="keep-ask"]').waitFor({ timeout: 15000 });
  assert.equal(await page.locator('[data-slot="keep-ask"] [data-slot="dialog-title"]').textContent(), 'How should P9 run on test-host?');
  assert.deepEqual(await page.locator('[data-slot="keep-ask"] [data-slot="dialog-footer"] button').allTextContents(), ['Temporary', 'Always on']);
  assert.deepEqual(await page.locator('[data-slot="keep-ask"] dt').allTextContents(), ['Temporary', 'Always on']);
  assert.equal(await page.locator('[data-slot="keep-ask"] label', { hasText: 'Log in without a password' }).isVisible(), false, 'no key checkbox without a password login');
  await shot('c34-keep-modal', page.locator('[data-slot="keep-ask"]'));
  await set({ background: true, ask: true });
  await page.locator('[data-slot="keep-ask"] button', { hasText: 'Temporary' }).click();
  for (const end = Date.now() + 5000; Date.now() < end && !(await calls()).length;) await page.waitForTimeout(100);
  assert.deepEqual(await calls(), [['keep', false, false]]);
  // Background mode: the line says P9 there is temporary, with Make it always on; the question is not asked again this run.
  await line('P9 on test-host is temporary: it stops when you disconnect');
  assert.equal(await page.locator('[data-slot="keep-note"] button').textContent(), 'Make it always on');
  await shot('c34-keep-line', page.locator('[data-slot="keep-note"]'));
  await set({ background: true, ask: false, keeping: { action: 'keep', phase: 'refused', command } });
  await page.locator('[data-slot="keep-note"] button').click();
  await line('Always on for test-host needs an admin password');
  assert.equal((await calls()).at(-1).join(), 'keep,true,false');
  assert.equal(await page.locator('[data-slot="keep-ask"]').count(), 0, 'asked once per run');
  // Use admin password: the window names the remote and the exact command; the field is emptied when it closes.
  await page.locator('[data-slot="keep-note"] button', { hasText: 'Use admin password' }).click();
  const admin = page.locator('[data-slot="admin-ask"]'), pw = admin.locator('input[type="password"]');
  await admin.waitFor();
  assert.equal(await admin.locator('pre').textContent(), command);
  assert.equal(await admin.locator('label').textContent(), 'Admin password for your account on test-host');
  await pw.fill('typed here');
  await shot('c34-admin-dlg', admin);
  await set({ background: false, ask: false, keeping: { action: 'keep', phase: 'ok' } });
  await admin.locator('button[type="submit"]').click();
  for (const end = Date.now() + 5000; Date.now() < end && (await calls()).at(-1)[0] !== 'admin';) await page.waitForTimeout(100);
  assert.deepEqual((await calls()).at(-1), ['admin', 'typed here']);
  await page.locator('[data-slot="keep-note"]').waitFor({ state: 'hidden', timeout: 15000 });
  // Settings > Remote Connect: each remote's choice, Stops for the one answered No with Do not ask again.
  await page.locator('[data-slot="sidebar-footer-settings"]').click();
  const sw = page.locator('[data-slot="settings-window"]');
  await sw.locator('nav').getByRole('button', { name: 'Remote Connect', exact: true }).click();
  assert.equal(await sw.getByRole('button', { name: 'P9 on small-board when you disconnect' }).getAttribute('data-value'), 'stop');
  assert.equal(await sw.getByRole('button', { name: 'P9 on test-host when you disconnect' }).getAttribute('data-value'), '');
  await shot('c34-settings-keep', sw.locator('[data-slot="settings-remote"]'));
  await page.keyboard.press('Escape');
  await sw.waitFor({ state: 'detached' });
  // A wrong admin password: the line says so, the window opens again with the error and an empty field; Cancel sends nothing.
  await set({ background: true, ask: false, keeping: { action: 'keep', phase: 'wrong-password', command } });
  await line('That admin password did not work on test-host');
  await page.locator('[data-slot="keep-note"] button').click();
  await admin.locator('[role="alert"]', { hasText: 'That password did not work.' }).waitFor();
  assert.equal(await pw.inputValue(), '', 'the field was emptied when it closed');
  await shot('c34-admin-dlg-wrong', admin);
  await admin.getByRole('button', { name: 'Cancel' }).click();
  assert.equal((await calls()).filter((c) => c[0] === 'admin').length, 1, 'Cancel sends nothing');
});

// D20: while the remote is not answering yet the window shows the connecting layer, not a blank page; once it answers the
// layer goes and the window is on the remote.
// P20 on the desktop: over the remote's ssh link a long open chat loads its newest 200 blocks, not its whole history;
// Show earlier reads the blocks before them, in order, until the first message.
// F10 PR B on a remote: Changes > Open in Dev asks the remote's daemon for the file (in its workspace, a file, not a folder) and
// opens it in Dev there; main refused every remote file.
test('F10 B on a remote: Open in Dev opens a file of the remote workspace; a missing file, a folder, a link, line 0 and a path outside do not', { skip, timeout: 90000 }, async (t) => {
  const local = await daemon(t), remote = await daemon(t), s = await stage(remote);
  await mkdir(path.join(remote.workspace, 'proj'), { recursive: true });
  await writeFile(path.join(remote.workspace, 'proj', 'kept.md'), 'one\ntwo\nthree\n');
  // A link the remote's listing does not follow, though its target is a file of the workspace: here both daemons share one
  // disk, so this is what shows the remote was asked and not this computer's real-path check.
  await symlink('kept.md', path.join(remote.workspace, 'proj', 'link.md'));
  const profile = path.join(s.directory, 'profile');
  await mkdir(profile);
  await writeFile(path.join(profile, 'p9-server.json'), JSON.stringify({ host: 'test-host' }));
  const env = { ...process.env, P9_SSH: s.ssh, XDG_RUNTIME_DIR: s.local }; delete env.ELECTRON_RUN_AS_NODE;
  const app = await _electron.launch({ args: [path.join(root, 'apps/desktop/start.cjs'), '--state', local.state, '--user-data-dir=' + profile], env, chromiumSandbox: true, timeout: 20000 });
  const proc = app.process();
  t.after(async () => { await Promise.race([app.close(), new Promise((resolve) => setTimeout(resolve, 15000))]); proc.kill(); });
  const page = await app.firstWindow();
  await page.locator('[data-slot="daemon-status"]', { hasText: 'Connected to test-host' }).waitFor({ timeout: 30000 });
  const open = (p, line) => page.evaluate(([p, line]) => window.p9.openInDev(p, line), [p, line]);
  // The desktop's answer, and on ok main's p9:focus puts the window on Dev.
  const ws = remote.workspace;
  for (const [p, line] of [[path.join(ws, 'proj', 'gone.md'), 1], [path.join(ws, 'proj'), 1], [path.join(ws, 'proj', 'link.md'), 1], ['/etc/hostname', 1], [path.join(ws, 'proj', 'kept.md'), 0], [ws + '/proj/../../x', 1], ['proj/kept.md', 1]])
    assert.deepEqual(await open(p, line), { ok: false }, JSON.stringify([p, line]));
  assert.deepEqual(await open(path.join(ws, 'proj', 'kept.md'), 3), { ok: true, name: 'proj/kept.md', line: 3 });
  await page.locator('[data-slot="focus-switcher"] button[aria-pressed="true"]', { hasText: 'Dev' }).waitFor({ timeout: 10000 });
  // Round 2: a chat in proj reporting ./kept.md; the page joins it as it was written.
  assert.deepEqual(await open(ws + '/proj/./kept.md', 2), { ok: true, name: 'proj/kept.md', line: 2 });
});

test('Remote mode: a long chat loads its newest blocks over the ssh link; Show earlier reads the rest in order', { skip, timeout: 120000 }, async (t) => {
  const local = await daemon(t), remote = await daemon(t), s = await stage(remote), id = randomUUID();
  const db = new DatabaseSync(path.join(remote.directory, '.local', 'state', 'p9-foundation', 'p9.db'), { timeout: 5000 });
  db.prepare('INSERT INTO conversations (id, provider, title, state, created) VALUES (?, ?, ?, ?, ?)').run(id, 'claude', 'Long chat', 'idle', Date.now());
  const add = db.prepare('INSERT INTO events (conversation, type, data, at) VALUES (?, ?, ?, ?)');
  add.run(id, 'created', JSON.stringify({ provider: 'claude', title: 'Long chat', folder: '' }), Date.now());
  for (let i = 1; i <= 300; i++) { // 600 blocks: a message and a reply each
    add.run(id, 'user', JSON.stringify({ text: `question ${i}.` }), Date.now());
    add.run(id, 'update', JSON.stringify({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: `answer ${i}.` } }), Date.now());
    add.run(id, 'turn-end', JSON.stringify({ stopReason: 'end_turn' }), Date.now());
  }
  db.close();
  const profile = path.join(s.directory, 'profile');
  await mkdir(profile);
  await writeFile(path.join(profile, 'p9-server.json'), JSON.stringify({ host: 'test-host' }));
  const env = { ...process.env, P9_SSH: s.ssh, XDG_RUNTIME_DIR: s.local }; delete env.ELECTRON_RUN_AS_NODE;
  const app = await _electron.launch({ args: [path.join(root, 'apps/desktop/start.cjs'), '--state', local.state, '--user-data-dir=' + profile], env, chromiumSandbox: true, timeout: 20000 });
  const proc = app.process();
  t.after(async () => { await Promise.race([app.close(), new Promise((resolve) => setTimeout(resolve, 15000))]); proc.kill(); });
  const page = await app.firstWindow();
  // A status poll that answered not-ok arms one reload for the first ok poll (a window that loaded before the forward
  // answered loads once more, so its content comes from the remote). The history itself can already be up before that
  // reload lands, so read only past the title-bar label: it is set in the same poll that connects, and after it no
  // reload armed by the initial status poll can land below (it does not guard the desktop's other reloads).
  await page.locator('[data-slot="daemon-status"]', { hasText: 'Connected to test-host' }).waitFor({ timeout: 30000 });
  await page.locator('[data-slot="sidebar-thread-card"]', { hasText: 'Long chat' }).click({ timeout: 30000 });
  const hist = page.locator('[data-slot="thread-scroll"]').filter({ hasText: 'answer 300.' }), earlier = hist.locator('[data-slot="show-earlier"]');
  await hist.waitFor({ timeout: 30000 });
  const text = () => hist.evaluate((h) => h.textContent);
  // The newest 200 blocks: question 201 on; nothing before, and Show earlier without a count (the rest is still on the remote).
  assert.match(await text(), /question 201\./);
  assert.doesNotMatch(await text(), /question 200\./);
  assert.equal((await earlier.textContent()).trim(), 'Show earlier');
  const png = await app.evaluate(async ({ BrowserWindow }) => (await BrowserWindow.getAllWindows()[0].capturePage()).toPNG().toString('base64'));
  if (process.env.CI !== 'true') console.log('P9_SHOT desk-tail ' + png);
  for (let clicks = 0; await earlier.count(); clicks++) {
    assert.ok(clicks < 5, 'Show earlier reaches the first message');
    const before = (await text()).length;
    await earlier.click();
    await page.waitForFunction(([n]) => [...document.querySelectorAll('[data-slot="thread-scroll"]')].some((h) => h.textContent.includes('answer 300.') && h.textContent.length > n), [before], { timeout: 15000 });
  }
  // Everything once, in order.
  const all = await text(), at = (n) => all.indexOf(`question ${n}.`);
  assert.ok(at(1) >= 0 && at(1) < at(2) && at(199) < at(200) && at(200) < at(201) && at(299) < at(300), 'in order');
  assert.equal(all.split('question 150.').length, 2, 'no block twice');
});

test('Remote mode connecting: a turning black hole and one line while P9 is set up there on its own, Try again after a failure, then the remote', { skip, timeout: 120000 }, async (t) => {
  const local = await daemon(t), remote = await daemon(t), s = await stage(null), home = path.join(s.directory, 'home');
  const profile = path.join(s.directory, 'profile');
  await mkdir(profile); await mkdir(home);
  await writeFile(path.join(profile, 'p9-server.json'), JSON.stringify({ host: 'test-host' }));
  // D15a: the stand-in install reads the source sent, prints two steps, waits, then fails the first time and finishes the next.
  // FAKE_HOME: the remote's home has nothing to start, so the set-up goes straight to the install.
  const fakeInstall = path.join(s.directory, 'install.sh'), tries = path.join(s.directory, 'tries');
  await writeFile(fakeInstall, 'cat > ' + JSON.stringify(path.join(s.directory, 'sent.tgz')) + '\nn=$(cat ' + JSON.stringify(tries) + ' 2>/dev/null || echo 0); echo $((n+1)) > ' + JSON.stringify(tries)
    + '\necho "P9_INSTALL unpacked"; echo "Installing the web app\'s packages"; sleep 9\nif [ "$n" = 0 ]; then echo "npm ERR! code ENOSPC"; echo "npm ERR! no space left on device"; exit 1; fi\necho "Building P9"; sleep 3; echo "P9_INSTALL done"\n');
  const env = { ...process.env, P9_SSH: s.ssh, XDG_RUNTIME_DIR: s.local, FAKE_INSTALL: fakeInstall, FAKE_HOME: home }; delete env.ELECTRON_RUN_AS_NODE;
  const app = await _electron.launch({ args: [path.join(root, 'apps/desktop/start.cjs'), '--state', local.state, '--user-data-dir=' + profile], env, chromiumSandbox: true, timeout: 20000 });
  const proc = app.process();
  t.after(async () => { await Promise.race([app.close(), new Promise((resolve) => setTimeout(resolve, 15000))]); proc.kill(); });
  const page = await app.firstWindow();
  const layer = page.locator('[data-slot="connecting"]'), progress = page.locator('[data-slot="conn-progress"]'), retry = page.locator('[data-slot="connecting"] button', { hasText: 'Try again' });
  await layer.waitFor({ timeout: 20000 });
  assert.equal(await page.locator('[data-slot="connecting"] [data-slot="dialog-title"]').textContent(), 'Connecting to test-host');
  // U6: no Install, no Start, no question: the black hole, one plain line and the progress.
  await page.locator('[data-slot="conn-progress"]', { hasText: "Installing the web app's packages" }).waitFor({ timeout: 20000 });
  assert.equal(await page.locator('[data-slot="connecting"] [data-slot="dialog-description"]').textContent(), 'Setting up P9 on test-host. The first time takes a few minutes.');
  assert.deepEqual(await page.locator('[data-slot="connecting"] button:visible').allTextContents(), ['Use this computer instead'], 'no button but the way out');
  await page.waitForTimeout(1200);
  assert.match(await page.locator('[data-slot="conn-progress"] .tabular-nums').textContent(), /^0:0[1-9]$/);
  await evidence(page, 'u6-connecting');
  await page.reload();
  await progress.waitFor({ timeout: 10000 });
  // A failed set-up shows its last lines and Try again, and waits: it is not retried on a timer.
  await page.locator('[data-slot="conn-log"]', { hasText: 'no space left on device' }).waitFor({ timeout: 20000 });
  assert.equal(await retry.textContent(), 'Try again'); assert.equal(await retry.isVisible(), true); assert.equal(await retry.isDisabled(), false);
  assert.equal(await progress.count(), 0);
  assert.equal(await page.locator('[data-slot="connecting"] [data-slot="dialog-description"]').textContent(), 'Setting up P9 on test-host stopped. Its last lines are below. Press Try again.');
  assert.equal(await page.locator('[data-slot="toast"]').count(), 0, 'no chat setup toast under the connecting screen');
  await evidence(page, 'u6-failed');
  await page.waitForTimeout(3000);
  assert.equal((await readFile(tries, 'utf8')).trim(), '1', 'no second install without Try again');
  await retry.click();
  await page.locator('[data-slot="conn-progress"]', { hasText: 'Ready' }).waitFor({ timeout: 30000 });
  assert.match(await page.locator('[data-slot="connecting"] [data-slot="dialog-description"]').textContent(), /^P9 is ready on test-host\. Connecting/);
  assert.equal(await retry.isVisible(), false);
  await evidence(page, 'u6-done');
  assert.ok((await stat(path.join(s.directory, 'sent.tgz'))).size > 1000, 'the source went over ssh');
  // The start came first each time (nothing to start in this home), then the install: two of each, no more.
  const ran = await s.calls(), count = (word) => ran.filter((c) => c.argv.some((a) => a.includes(word))).length;
  assert.deepEqual([count('P9_START'), count('P9_INSTALL')], [2, 2], JSON.stringify(ran.map((c) => c.argv.at(-1)?.slice(0, 40))));
  // P9 starts on the remote: the next try connects, the layer goes, the window is on the remote.
  await symlink(remote.state, path.join(s.server, 'p9-foundation'));
  await page.locator('[data-slot="daemon-status"]', { hasText: 'Connected to test-host' }).waitFor({ timeout: 45000 });
  await page.locator('[data-slot="connecting"]').waitFor({ state: 'detached', timeout: 45000 });
  assert.equal(await page.locator('[data-slot="connecting"]').count(), 0);
  await evidence(page, 'd20-connected');
  console.log('PASS remote connecting: set up on its own, Try again after a failure, then on the remote');
});

// P9 on a Mac is the app: nothing is installed there over ssh, and the window says what to do on the Mac.
test('Remote mode on a Mac: with no P9 running there the window says to open it there, and Try again connects once it runs', { skip, timeout: 120000 }, async (t) => {
  const local = await daemon(t), remote = await daemon(t), s = await stage(null), home = path.join(s.directory, 'home'), profile = path.join(s.directory, 'profile');
  await mkdir(profile);
  // A power cut there left the last P9's runtime file behind, so it looks started and does not answer.
  const left = path.join(home, '.p9', 'p9-foundation');
  await mkdir(left, { recursive: true });
  await writeFile(path.join(left, 'desktop.json'), await readFile(path.join(remote.state, 'desktop.json')));
  await writeFile(path.join(profile, 'p9-server.json'), JSON.stringify({ host: 'darwin-mini' }));
  const env = { ...process.env, P9_SSH: s.ssh, XDG_RUNTIME_DIR: s.local, FAKE_HOME: home }; delete env.ELECTRON_RUN_AS_NODE;
  const app = await _electron.launch({ args: [path.join(root, 'apps/desktop/start.cjs'), '--state', local.state, '--user-data-dir=' + profile], env, chromiumSandbox: true, timeout: 20000 });
  const proc = app.process();
  t.after(async () => { await Promise.race([app.close(), new Promise((resolve) => setTimeout(resolve, 15000))]); proc.kill(); });
  const page = await app.firstWindow(), retry = page.locator('[data-slot="connecting"] button', { hasText: 'Try again' });
  await retry.waitFor({ timeout: 60000 });
  assert.equal(await page.locator('[data-slot="connecting"] [data-slot="dialog-description"]').textContent(),
    'P9 isn\'t running on darwin-mini. On that Mac, log in as tester and open P9, then press Try again.');
  assert.equal(await page.locator('[data-slot="conn-log"]').count(), 0, 'no log lines of an install that never ran');
  assert.ok(!existsSync(path.join(home, 'p9')) && !existsSync(path.join(home, '.local')), 'nothing installed there');
  for (const dark of [false, true]) {
    await page.evaluate((d) => document.documentElement.classList.toggle('dark', d), dark);
    await page.waitForTimeout(500);
    await evidence(page, 'o765-mac-none-' + (dark ? 'dark' : 'light'));
  }
  // The window also connects by itself once P9 is there, and then Try again is gone. So it is pressed first; only a press,
  // never that timer, asks the Mac to start P9 again.
  const starts = async () => (await s.calls()).filter((c) => c.argv.some((a) => a.includes('P9_START'))).length;
  assert.equal(await starts(), 1, 'no second start without Try again');
  await rm(left, { recursive: true });
  await retry.click();
  for (const end = Date.now() + 20000; Date.now() < end && await starts() < 2; await page.waitForTimeout(250));
  assert.equal(await starts(), 2, 'Try again asks the Mac again');
  await symlink(remote.state, path.join(home, '.p9', 'p9-foundation'));
  await page.locator('[data-slot="daemon-status"]', { hasText: 'Connected to darwin-mini' }).waitFor({ timeout: 45000 });
  await page.locator('[data-slot="connecting"]').waitFor({ state: 'detached', timeout: 45000 });
  await evidence(page, 'o765-mac-connected');
});

// U6 (threat model row 50 U6): a fresh remote. Connect is the only click: P9 is installed there (in background mode, as the
// install does without keep), the window connects, and the one question is Temporary or Always on.
test('U6: a fresh remote goes Connect, install, the Temporary or Always on question, with no other click', { skip, timeout: 120000 }, async (t) => {
  const local = await daemon(t), remote = await daemon(t), s = await stage(null), home = path.join(s.directory, 'home');
  const profile = path.join(s.directory, 'profile'), run = path.join(home, '.local/share/p9/run');
  await mkdir(profile); await mkdir(home);
  await writeFile(path.join(profile, 'p9-server.json'), JSON.stringify({ host: null, last: 'test-host', remotes: ['test-host'] }));
  // The stand-in install leaves what the real one does in background mode: the marker, a start script, P9's runtime folder.
  const fakeInstall = path.join(s.directory, 'install.sh');
  await writeFile(fakeInstall, 'cat > ' + JSON.stringify(path.join(s.directory, 'sent.tgz')) + '\necho "P9_INSTALL unpacked"; echo "Building P9"; sleep 4\nmkdir -p ' + JSON.stringify(run) + '; touch ' + JSON.stringify(path.join(run, 'background'))
    + '; printf "exit 0\\n" > ' + JSON.stringify(path.join(run, 'start')) + '; ln -s ' + JSON.stringify(remote.state) + ' ' + JSON.stringify(path.join(run, 'p9-foundation')) + '\necho "P9_INSTALL done"\n');
  const env = { ...process.env, P9_SSH: s.ssh, XDG_RUNTIME_DIR: s.local, FAKE_INSTALL: fakeInstall, FAKE_HOME: home }; delete env.ELECTRON_RUN_AS_NODE;
  const app = await _electron.launch({ args: [path.join(root, 'apps/desktop/start.cjs'), '--state', local.state, '--user-data-dir=' + profile], env, chromiumSandbox: true, timeout: 20000 });
  const proc = app.process();
  t.after(async () => { await Promise.race([app.close(), new Promise((resolve) => setTimeout(resolve, 15000))]); proc.kill(); });
  const page = await app.firstWindow();
  await page.locator('[data-slot="daemon-status"]').waitFor({ timeout: 20000 });
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setContentSize(1400, 900));
  await cardsOn(page);
  // The one click: Connect in the machine menu.
  await page.locator('[data-slot="workspace-server"]').click();
  await page.locator('[data-slot="server-row"]', { hasText: 'test-host' }).click();
  await page.locator('[data-slot="conn-progress"]', { hasText: 'Building P9' }).waitFor({ timeout: 30000 });
  assert.equal(await page.locator('[data-slot="connecting"] [data-slot="dialog-description"]').textContent(), 'Setting up P9 on test-host. The first time takes a few minutes.');
  await evidence(page, 'u6-fresh-connecting');
  // No other click: the window connects and asks the one question.
  await page.locator('[data-slot="keep-ask"]').waitFor({ timeout: 60000 });
  await page.locator('[data-slot="daemon-status"]', { hasText: 'Connected to test-host' }).waitFor({ timeout: 15000 });
  assert.equal(await page.locator('[data-slot="keep-ask"] [data-slot="dialog-title"]').textContent(), 'How should P9 run on test-host?');
  assert.deepEqual(await page.locator('[data-slot="keep-ask"] [data-slot="dialog-footer"] button').allTextContents(), ['Temporary', 'Always on']);
  assert.equal(await page.locator('[data-slot="keep-ask"] label', { hasText: 'Log in without a password' }).isVisible(), false, 'a key login: no key checkbox');
  await page.waitForTimeout(400);
  await evidence(page, 'u6-keep');
  const ran = await s.calls();
  assert.equal(ran.filter((c) => c.argv.some((a) => a.includes('P9_INSTALL'))).length, 1, 'installed once');
  // U8: a remote not Always on gets the slim P9 into the hidden folder, never ~/p9: the built daemon, not the source.
  const install = ran.find((c) => c.argv.some((a) => a.includes('P9_INSTALL'))).argv.at(-1);
  assert.ok(install.includes('--slim "$d"') && install.includes('d="$s/remote"'), 'the slim install');
  const sent = await new Promise((resolve) => execFile('tar', ['-tzf', path.join(s.directory, 'sent.tgz')], { maxBuffer: 1 << 26 }, (error, out) => resolve(error ? '' : out)));
  const files = sent.split('\n');
  assert.ok(files.includes('NOTICES.md') && files.includes('apps/server/main.mjs') && !files.includes('agents.json'), sent.slice(0, 400));
  assert.ok(!files.some((f) => /^(p9\/|README\.md|AGENTS\.md|apps\/web\/)/.test(f)), 'no source tree');
  assert.ok(ran.every((c) => !c.argv.length || c.argv.includes('StrictHostKeyChecking=accept-new')), 'trust on first use on every ssh');
  // Temporary: the status line says so, with Make it always on.
  await page.locator('[data-slot="keep-ask"] button', { hasText: 'Temporary' }).click();
  await page.locator('[data-slot="keep-note"] [role="status"]', { hasText: 'P9 on test-host is temporary: it stops when you disconnect' }).waitFor({ timeout: 15000 });
  assert.equal(await page.locator('[data-slot="keep-note"] button').textContent(), 'Make it always on');
  console.log('PASS U6 fresh remote: Connect, install, the keep question, no other click');
});

// U6 gap a: P9 there starts (its start script says ok and leaves desktop.json) but its daemon never answers. The connecting
// screen does not sit on "Starting P9" forever: about 30 s after the start, a plain line and Try again; nothing is installed
// over it; Try again starts it again.
// O8 rule 3b: Disconnect while P9 there is still being started (setUp's startServer in flight). The stop waits for that
// start, so the start cannot land after it and leave P9 on there.
test('O8 Disconnect while P9 there is still starting: the stop comes after the start, not before it', { skip, timeout: 90000 }, async (t) => {
  const local = await daemon(t), s = await stage(null), home = path.join(s.directory, 'home');
  const profile = path.join(s.directory, 'profile'), run = path.join(home, '.local/share/p9/run'), asked = path.join(s.directory, 'asked');
  await mkdir(profile); await mkdir(run, { recursive: true });
  await writeFile(path.join(profile, 'p9-server.json'), JSON.stringify({ host: 'test-host' }));
  // The start takes 3 s and writes what it was asked when it ends; a stop writes at once.
  // This stop does not work, so the window says so (a dialog: the window has reloaded on this computer by then).
  await writeFile(path.join(run, 'start'), '[ "$1" = up ] && sleep 3\necho "$1" >> ' + JSON.stringify(asked) + '\n[ "$1" = stop ] && exit 1\nexit 0\n');
  const env = { ...process.env, P9_SSH: s.ssh, XDG_RUNTIME_DIR: s.local, FAKE_HOME: home }; delete env.ELECTRON_RUN_AS_NODE;
  const app = await _electron.launch({ args: [path.join(root, 'apps/desktop/start.cjs'), '--state', local.state, '--user-data-dir=' + profile], env, chromiumSandbox: true, timeout: 20000 });
  const proc = app.process();
  t.after(async () => { await Promise.race([app.close(), new Promise((resolve) => setTimeout(resolve, 15000))]); proc.kill(); });
  const page = await app.firstWindow();
  await app.evaluate(({ dialog }) => { globalThis.told = []; dialog.showMessageBox = async (w, o) => { globalThis.told.push(o.title + ' | ' + o.message); return { response: 0 }; }; });
  await page.locator('[data-slot="conn-progress"]', { hasText: 'Starting P9' }).waitFor({ timeout: 20000 });
  assert.equal(await readFile(asked, 'utf8').catch(() => ''), '', 'the start is still running');
  await page.evaluate(() => { void window.p9.serverOff(); }); // Disconnect's own call
  for (const end = Date.now() + 20000; Date.now() < end && !(await readFile(asked, 'utf8').catch(() => '')).includes('stop'); await new Promise((r) => setTimeout(r, 100)));
  await new Promise((r) => setTimeout(r, 3500)); // a start still running after a stop would write after it
  assert.equal(await readFile(asked, 'utf8'), 'up\nstop\n');
  assert.equal(JSON.parse(await readFile(path.join(profile, 'p9-server.json'), 'utf8')).host, null, 'back on this computer');
  assert.deepEqual(await app.evaluate(() => globalThis.told), ['P9 is still on test-host | P9 could not turn itself off on test-host.']);
});

// O8 FIX1: a window on a remote with no running P9 (so U6 starts it there), whose start script is start(asked, dir): it
// writes each action it was asked to the file asked when it ends. Main's dialogs are recorded, not shown.
async function offApp(t, start, saved = { host: 'test-host' }) {
  const local = await daemon(t), s = await stage(null), home = path.join(s.directory, 'home');
  const profile = path.join(s.directory, 'profile'), run = path.join(home, '.local/share/p9/run'), asked = path.join(s.directory, 'asked');
  await mkdir(profile); await mkdir(run, { recursive: true });
  await writeFile(path.join(profile, 'p9-server.json'), JSON.stringify(saved));
  await writeFile(path.join(run, 'start'), start(JSON.stringify(asked), JSON.stringify(s.directory)));
  const env = { ...process.env, P9_SSH: s.ssh, XDG_RUNTIME_DIR: s.local, FAKE_HOME: home }; delete env.ELECTRON_RUN_AS_NODE;
  const app = await _electron.launch({ args: [path.join(root, 'apps/desktop/start.cjs'), '--state', local.state, '--user-data-dir=' + profile], env, chromiumSandbox: true, timeout: 20000 });
  const proc = app.process();
  t.after(async () => { await Promise.race([app.close(), new Promise((resolve) => setTimeout(resolve, 15000))]); proc.kill(); });
  const page = await app.firstWindow();
  await app.evaluate(({ dialog }) => { globalThis.told = []; dialog.showMessageBox = async (w, o) => { globalThis.told.push(o.title); return { response: 0 }; }; });
  const read = () => readFile(asked, 'utf8').catch(() => '');
  // A window call, retried while the window reloads after a switch.
  const call = async (fn, arg) => { for (const end = Date.now() + 20000; ; await page.waitForTimeout(200)) { try { return await page.evaluate(fn, arg); } catch (error) { if (Date.now() > end) throw error; } } };
  const until = async (check, ms = 20000) => { for (const end = Date.now() + ms; Date.now() < end && !(await check()); await page.waitForTimeout(100)); };
  return { app, page, read, call, until, profile };
}

test('O8 FIX1 Connect again while Disconnect waits for a start: the newer Connect wins, and P9 there is not stopped', { skip, timeout: 90000 }, async (t) => {
  const { page, read, call, profile } = await offApp(t, (asked) => '[ "$1" = up ] && sleep 3\necho "$1" >> ' + asked + '\nexit 0\n');
  await page.locator('[data-slot="conn-progress"]', { hasText: 'Starting P9' }).waitFor({ timeout: 20000 });
  // Disconnect, then Connect to the same machine, before the start in flight has ended.
  await call(() => { void window.p9.serverOff(); void window.p9.server('test-host'); });
  await page.waitForTimeout(9000); // both starts (3 s each) end, and a stop would have come after them
  assert.doesNotMatch(await read(), /stop/, 'stopped by the older Disconnect');
  assert.equal(JSON.parse(await readFile(path.join(profile, 'p9-server.json'), 'utf8')).host, 'test-host', 'on the remote, as last asked');
});

test('O8 FIX1 Connect while that remote\'s stop is still running: the Connect waits for it, then P9 starts there again', { skip, timeout: 90000 }, async (t) => {
  const { page, read, call, until } = await offApp(t, (asked) => '[ "$1" = stop ] && sleep 5\necho "$1" >> ' + asked + '\nexit 0\n');
  await page.locator('[data-slot="conn-progress"]', { hasText: 'Starting P9' }).waitFor({ timeout: 20000 });
  await until(async () => (await read()) === 'up\n');
  await call(() => { void window.p9.serverOff(); });
  await page.waitForTimeout(1500); // the stop is running there (5 s)
  assert.equal(await read(), 'up\n', 'the stop has not ended yet');
  await call(() => { void window.p9.server('test-host'); });
  await until(async () => (await read()).split('\n').length > 3);
  await page.waitForTimeout(1000);
  assert.equal(await read(), 'up\nstop\nup\n', 'started again after the stop, not before it');
});

test('O8 FIX2 a Connect held by that remote\'s stop gives way to a newer ask: Switch to another machine, or This computer', { skip, timeout: 150000 }, async (t) => {
  for (const [to, want, saved] of [['other-host', 'up\nup\nstop\n', 'other-host'], [null, 'up\nstop\n', null]]) {
    await t.test(String(to), async (t) => {
      const { page, read, call, until, profile } = await offApp(t, (asked) => '[ "$1" = stop ] && sleep 5\necho "$1" >> ' + asked + '\nexit 0\n',
        { host: 'test-host', remotes: ['test-host', 'other-host'] });
      await page.locator('[data-slot="conn-progress"]', { hasText: 'Starting P9' }).waitFor({ timeout: 20000 });
      await until(async () => (await read()) === 'up\n');
      await call(() => { void window.p9.serverOff(); });
      await page.waitForTimeout(1500); // the stop is running there (5 s)
      // Connect to it (held by the stop), then a newer ask while the stop still runs.
      await call((to) => { void window.p9.server('test-host'); void window.p9.server(to); }, to);
      await until(async () => /stop/.test(await read()));
      await page.waitForTimeout(4000); // a held Connect would start P9 there again by now
      assert.equal(await read(), want, 'P9 not started again on test-host after its stop');
      assert.equal(JSON.parse(await readFile(path.join(profile, 'p9-server.json'), 'utf8')).host ?? null, saved, 'the window is where the newer ask put it');
    });
  }
});

test('O8 FIX1 Disconnect waits for every start there still running, also one begun before a switch to another machine', { skip, timeout: 120000 }, async (t) => {
  // The first start takes 8 s; the others (other-host's, then test-host's again) end at once.
  const { page, read, call, until } = await offApp(t, (asked, dir) => 'if [ "$1" = up ] && mkdir ' + JSON.stringify(JSON.parse(dir) + '/slow') + ' 2>/dev/null; then sleep 8; fi\necho "$1" >> ' + asked + '\nexit 0\n',
    { host: 'test-host', remotes: ['test-host', 'other-host'] });
  await page.locator('[data-slot="conn-progress"]', { hasText: 'Starting P9' }).waitFor({ timeout: 20000 });
  await call(() => { void window.p9.server('other-host'); });
  await until(async () => (await read()) === 'up\n');
  await call(() => { void window.p9.server('test-host'); });
  await until(async () => (await read()) === 'up\nup\n');
  await call(() => { void window.p9.serverOff(); });
  await until(async () => /stop/.test(await read()), 20000);
  await page.waitForTimeout(1000);
  assert.equal(await read(), 'up\nup\nup\nstop\n', 'the stop came after the first start, which ended last');
});

test('U6: a remote P9 that starts but never answers stops with a plain line and Try again, not Starting P9 forever', { skip, timeout: 150000 }, async (t) => {
  const local = await daemon(t), s = await stage(null), home = path.join(s.directory, 'home');
  const profile = path.join(s.directory, 'profile'), run = path.join(home, '.local/share/p9/run'), dead = path.join(s.server, 'p9-foundation');
  await mkdir(profile); await mkdir(run, { recursive: true });
  await writeFile(path.join(profile, 'p9-server.json'), JSON.stringify({ host: 'test-host' }));
  // The start leaves the credentials file of a daemon that is not there: no daemon.sock behind the forward.
  await writeFile(path.join(run, 'start'), 'mkdir -p ' + JSON.stringify(dead) + '; printf %s ' + JSON.stringify(JSON.stringify({ cookie: 'c', csrf: 'x' })) + ' > ' + JSON.stringify(path.join(dead, 'desktop.json')) + '\nexit 0\n');
  const env = { ...process.env, P9_SSH: s.ssh, XDG_RUNTIME_DIR: s.local, FAKE_HOME: home }; delete env.ELECTRON_RUN_AS_NODE;
  const app = await _electron.launch({ args: [path.join(root, 'apps/desktop/start.cjs'), '--state', local.state, '--user-data-dir=' + profile], env, chromiumSandbox: true, timeout: 20000 });
  const proc = app.process();
  t.after(async () => { await Promise.race([app.close(), new Promise((resolve) => setTimeout(resolve, 15000))]); proc.kill(); });
  const page = await app.firstWindow();
  const retry = page.locator('[data-slot="connecting"] button', { hasText: 'Try again' });
  await page.locator('[data-slot="connecting"]').waitFor({ timeout: 20000 });
  await page.locator('[data-slot="conn-progress"]', { hasText: 'Starting P9' }).waitFor({ timeout: 20000 });
  const why = 'Setting up P9 on test-host stopped: P9 started there but did not answer. Press Try again.';
  await page.locator('[data-slot="connecting"] [data-slot="dialog-description"]', { hasText: why }).waitFor({ timeout: 100000 });
  assert.equal(await retry.isVisible(), true); assert.equal(await retry.isDisabled(), false);
  assert.equal(await page.locator('[data-slot="conn-progress"]').count(), 0, 'no progress line once it stopped');
  await evidence(page, 'u6-start-not-answering');
  const ran = await s.calls(), count = (word) => ran.filter((c) => c.argv.some((a) => a.includes(word))).length;
  assert.deepEqual([count('P9_START'), count('P9_INSTALL')], [1, 0], 'started once, never installed over');
  await retry.click();
  // Try again first waits out connectServer's ready loop on the dead daemon (60 checks, one ssh each: 15 s or more), then the 5 s status poll.
  await page.locator('[data-slot="conn-progress"]', { hasText: 'Starting P9' }).waitFor({ timeout: 60000 });
  for (const end = Date.now() + 20000; Date.now() < end && count('P9_START') < 2; await page.waitForTimeout(250)) ran.splice(0, Infinity, ...await s.calls());
  assert.equal(count('P9_START'), 2, 'Try again starts it again');
  // Quitting while that start's forward still waits for /health ends the forward too: no ssh is left running on its own.
  const tunnel = () => ran.slice(ran.findLastIndex((c) => c.argv.some((a) => a.includes('P9_START')))).find((c) => c.argv.includes('-L'));
  for (const end = Date.now() + 20000; Date.now() < end && !tunnel(); await page.waitForTimeout(250)) ran.splice(0, Infinity, ...await s.calls());
  const { pid } = tunnel();
  await Promise.race([app.close(), new Promise((resolve) => setTimeout(resolve, 15000))]);
  const alive = () => { try { process.kill(pid, 0); return true; } catch { return false; } };
  for (const end = Date.now() + 5000; Date.now() < end && alive(); await new Promise((resolve) => setTimeout(resolve, 100)));
  const left = alive();
  if (left) process.kill(pid, 'SIGKILL'); // without the fix, so the file ends instead of hanging on it
  assert.equal(left, false, 'the forward is ended when P9 quits mid-connect');
  console.log('PASS U6 start that never answers: a plain line and Try again');
});

// U9: Disconnect beside the remote label goes back to this computer (p9:server(null)), and U8: on the slim Temporary P9 the
// window has no Mission Control button and the status line says it comes with Always on.
test('U9 Disconnect on the remote label goes back to this computer and O8 turns P9 off there; U8 the slim Temporary P9 hides Mission Control', { skip, timeout: 120000 }, async (t) => {
  const local = await daemon(t), remote = await daemon(t), s = await stage(remote);
  const profile = path.join(s.directory, 'profile');
  await mkdir(profile);
  await writeFile(path.join(profile, 'p9-server.json'), JSON.stringify({ host: 'test-host', remotes: ['test-host'] }));
  // O8: the remote's home has a start script that writes what it was asked (stopServer's Temporary branch), and no unit, so
  // the stop never reaches this machine's own systemctl.
  const home = path.join(s.directory, 'home'), run = path.join(home, '.local/share/p9/run'), asked = path.join(s.directory, 'asked');
  await mkdir(run, { recursive: true });
  await writeFile(path.join(run, 'start'), 'echo "$1" >> \'' + asked + '\'\n');
  const env = { ...process.env, P9_SSH: s.ssh, XDG_RUNTIME_DIR: s.local, FAKE_HOME: home }; delete env.ELECTRON_RUN_AS_NODE;
  const app = await _electron.launch({ args: [path.join(root, 'apps/desktop/start.cjs'), '--state', local.state, '--user-data-dir=' + profile], env, chromiumSandbox: true, timeout: 20000 });
  const proc = app.process();
  t.after(async () => { await Promise.race([app.close(), new Promise((resolve) => setTimeout(resolve, 15000))]); proc.kill(); });
  const page = await app.firstWindow();
  await page.locator('[data-slot="daemon-status"]').waitFor({ timeout: 20000 });
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setContentSize(1400, 900));
  await page.locator('[data-slot="daemon-status"]', { hasText: 'Connected to test-host' }).waitFor({ timeout: 30000 });
  const disconnect = page.getByRole('button', { name: 'Disconnect', exact: true }), bento = page.locator('[data-slot="focus-switcher"] button', { hasText: 'Bento' });
  await disconnect.waitFor({ timeout: 15000 });
  assert.equal(await disconnect.textContent(), 'Disconnect');
  assert.equal(await disconnect.getAttribute('title'), 'Back to this computer, and turns P9 off on test-host until you connect again or it restarts.');
  // The full P9 there: Bento (Mission Control's place on this screen) is offered.
  assert.equal(await bento.isVisible(), true);
  await evidence(page, 'u9-disconnect-remote');
  // The machine menu says it too.
  await cardsOn(page);
  await page.locator('[data-slot="workspace-server"]').click();
  await page.getByRole('menuitem', { name: 'Disconnect and turn off P9 on test-host' }).waitFor({ timeout: 10000 });
  await page.keyboard.press('Escape');
  await page.locator('[role="menu"]').waitFor({ state: 'detached' });
  assert.equal(await readFile(asked, 'utf8').catch(() => ''), '', 'nothing stopped before the press');
  await disconnect.click();
  await page.locator('[data-slot="daemon-status"]', { hasText: 'Daemon connected' }).waitFor({ timeout: 30000 });
  await disconnect.waitFor({ state: 'detached', timeout: 15000 });
  assert.equal(JSON.parse(await readFile(path.join(profile, 'p9-server.json'), 'utf8')).host, null, 'remembered: this computer');
  // O8: then P9 there was told to stop, once, after this window had left it.
  for (const end = Date.now() + 10000; Date.now() < end && !(await readFile(asked, 'utf8').catch(() => '')); await new Promise((r) => setTimeout(r, 100)));
  assert.equal(await readFile(asked, 'utf8'), 'stop\n');
  await evidence(page, 'u9-disconnected-local');
  // U8: main's answers for a slim Temporary P9 there, replayed (remote-keep.test.mjs runs what makes them).
  await app.evaluate(({ ipcMain }) => {
    const k = globalThis.slimTest = { calls: [] };
    ipcMain.removeHandler('p9:get-status'); ipcMain.handle('p9:get-status', () => ({ status: 'ok', mode: 'server', host: 'test-host', background: true, slim: true, ask: false }));
    ipcMain.removeHandler('p9:server-off'); ipcMain.handle('p9:server-off', () => { k.calls.push(['off']); return { ok: true }; });
    ipcMain.removeHandler('p9:server'); ipcMain.handle('p9:server', (_, ...a) => { k.calls.push(a); return a.length ? { ok: true } : { host: 'test-host', last: 'test-host', connected: true, slim: true, error: null, hosts: [], remotes: ['test-host'], keep: {}, noKey: [] }; });
  });
  // Ctrl K offers Bento before slim (the control for the check after it).
  const missionCmds = async () => {
    await page.keyboard.press('Control+k');
    await page.getByRole('combobox', { name: 'Search commands and chats' }).fill('bento');
    await page.waitForTimeout(300);
    const names = await page.locator('[data-slot="command-item"]').allTextContents();
    await page.keyboard.press('Escape');
    return names.filter((n) => /^Bento/.test(n));
  };
  assert.equal((await missionCmds()).length, 1, 'Ctrl K offers Bento on a full P9');
  await page.reload();
  await page.locator('[data-slot="daemon-status"]').waitFor({ timeout: 20000 });
  await page.locator('[data-slot="keep-note"] [role="status"]', { hasText: 'P9 on test-host is temporary (no Mission Control): it stops when you disconnect' }).waitFor({ timeout: 15000 });
  await bento.waitFor({ state: 'detached', timeout: 10000 });
  assert.equal(await page.locator('[data-slot="focus-switcher"] button', { hasText: 'Chat' }).isVisible(), true);
  assert.equal(await disconnect.getAttribute('title'), 'Back to this computer, and turns P9 off on test-host.', 'O8: Temporary is turned off too');
  // Ctrl K does not offer it there either.
  await page.locator('[data-slot="chat-feed"]', { hasText: 'Chat live' }).waitFor({ timeout: 10000 });
  assert.deepEqual(await missionCmds(), [], 'Ctrl K offers no Bento on the slim P9');
  // Ctrl 3 pressed inside the editor comes from main as p9:focus mission: no Bento there either.
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].webContents.send('p9:focus', 'mission'));
  await page.waitForTimeout(500);
  assert.equal(await page.locator('[data-slot="focus-switcher"] button[aria-pressed="true"]', { hasText: 'Chat' }).count(), 1, 'Ctrl 3 from the editor opens no Bento on the slim P9');
  assert.equal(await bento.count(), 0);
  await evidence(page, 'u8-slim-no-mission');
  await disconnect.click();
  for (const end = Date.now() + 5000; Date.now() < end && !(await app.evaluate(() => globalThis.slimTest.calls.some((c) => c.length)));) await page.waitForTimeout(100);
  assert.deepEqual((await app.evaluate(() => globalThis.slimTest.calls)).filter((c) => c.length), [['off']], 'O8: Disconnect is p9:server-off');
});

// D3: Settings > Remote lists only what this person has: the remotes added here and their own ~/.ssh/config Hosts, none built
// in. Add remote takes a name ssh cannot read as an option; Remove takes it off again, in p9-server.json too.
test('Remote list in Settings: nothing built in, Add remote refuses an option, adds, removes', { skip, timeout: 60000 }, async (t) => {
  const local = await daemon(t), s = await stage(null);
  const profile = path.join(s.directory, 'profile'), home = path.join(s.directory, 'home');
  await mkdir(profile); await mkdir(path.join(home, '.ssh'), { recursive: true });
  await writeFile(path.join(home, '.ssh', 'config'), 'Host from-config\n  HostName 192.0.2.1\n');
  const env = { ...process.env, HOME: home, P9_SSH: s.ssh, XDG_RUNTIME_DIR: s.local }; delete env.ELECTRON_RUN_AS_NODE;
  const app = await _electron.launch({ args: [path.join(root, 'apps/desktop/start.cjs'), '--state', local.state, '--user-data-dir=' + profile], env, chromiumSandbox: true, timeout: 20000 });
  const proc = app.process();
  t.after(async () => { await Promise.race([app.close(), new Promise((resolve) => setTimeout(resolve, 15000))]); proc.kill(); });
  const page = await app.firstWindow();
  await page.locator('[data-slot="daemon-status"]').waitFor({ timeout: 20000 });
  await page.locator('[data-slot="sidebar-footer-settings"]').click();
  const sw = page.locator('[data-slot="settings-window"]'), list = sw.locator('[data-slot="settings-remote"]');
  await sw.locator('nav').getByRole('button', { name: 'Remote Connect', exact: true }).click();
  const box = list.getByLabel('Remote to add'), addBtn = list.getByRole('button', { name: 'Add remote', exact: true });
  const listed = async () => { await list.getByRole('button', { name: 'Add remote' }).waitFor(); return list.locator('button[aria-label^="Connect to "]').evaluateAll((b) => b.map((x) => x.getAttribute('aria-label').slice(11))); };
  assert.deepEqual(await listed(), ['from-config'], 'only the ~/.ssh/config Host, nothing built in');
  await box.fill('-oProxyCommand=x'); await addBtn.click();
  await list.locator('[role="alert"]').waitFor();
  assert.deepEqual(await listed(), ['from-config']);
  await box.fill('test-host'); await addBtn.click();
  await list.locator('> div', { hasText: 'test-host' }).getByText('Added here').waitFor({ timeout: 10000 });
  assert.deepEqual(JSON.parse(await readFile(path.join(profile, 'p9-server.json'), 'utf8')).remotes, ['test-host']);
  await evidence(page, 'd3-remote-list');
  await list.getByRole('button', { name: 'Remove test-host' }).click();
  await list.locator('> div', { hasText: 'test-host' }).waitFor({ state: 'detached', timeout: 10000 });
  assert.deepEqual(JSON.parse(await readFile(path.join(profile, 'p9-server.json'), 'utf8')).remotes, []);
  // K1: a remote before 0.1.6 (main's p9:server-update too-old): a dialog with the steps by hand, at once.
  await page.keyboard.press('Escape');
  await sw.waitFor({ state: 'detached' });
  const win = page.locator('[data-slot="alert-window"]');
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].webContents.send('p9:server-update', { phase: 'too-old', host: 'test-host', server: '0.1.5', app: '0.1.6' }));
  await win.locator('[data-slot="alert-steps"]').waitFor({ timeout: 10000 });
  assert.match(await win.innerText(), /P9 on test-host runs 0\.1\.5, too old to update itself\. Update it once by hand/);
  assert.deepEqual(await win.locator('[data-slot="alert-steps"] li').allTextContents(), ['git pull', 'pnpm install --frozen-lockfile', 'pnpm build', 'bash scripts/install.sh', 'systemctl --user restart p9-foundation']);
  assert.doesNotMatch(await win.innerText(), /In the real app/);
  await page.evaluate(() => Promise.allSettled(document.getAnimations().filter((a) => a.effect?.getTiming().iterations !== Infinity).map((a) => a.finished)));
  await evidence(page, 'k1-too-old');
  await page.keyboard.press('Escape');
  await win.waitFor({ state: 'detached' });
  // A failed update says what happened and what to do, never a bare code (the words: update.mjs failureWords).
  const failedEvent = (version, error) => ({ phase: 'failed', host: 'test-host', version, error, ...failureWords({ host: 'test-host', error }) });
  await app.evaluate(({ BrowserWindow }, event) => BrowserWindow.getAllWindows()[0].webContents.send('p9:server-update', event), failedEvent('0.1.9-beta.27', 'version-mismatch'));
  await page.locator('[data-slot="toast"]', { hasText: 'was not updated to 0.1.9-beta.27' }).getByRole('button', { name: 'Open', exact: true }).click();
  await win.getByText('Where to start:').waitFor({ timeout: 10000 });
  const failText = await win.innerText();
  assert.match(failText, /was not updated to 0\.1\.9-beta\.27: the release's files name another version inside/);
  assert.match(failText, /Where to start: The release is at fault, not test-host: nothing to do there\. The next release fixes it/);
  assert.doesNotMatch(failText, /\(version-mismatch\)|In the real app/);
  await evidence(page, 'remote-update-failed');
  await page.keyboard.press('Escape');
  await win.waitFor({ state: 'detached' });
  // A failed build is not sent again on connect (the server keeps the failed try): the card says to restart P9 there first.
  await app.evaluate(({ BrowserWindow }, event) => BrowserWindow.getAllWindows()[0].webContents.send('p9:server-update', event), failedEvent('0.1.9-beta.28', 'build-failed'));
  await page.locator('[data-slot="toast"]', { hasText: 'was not updated to 0.1.9-beta.28' }).getByRole('button', { name: 'Open', exact: true }).click();
  await page.locator('[data-slot="alert-window"]', { hasText: 'beta.28' }).waitFor({ timeout: 10000 });
  assert.match(await win.innerText(), /To try again, restart P9 on test-host \(systemctl --user restart p9-foundation there\), then connect again/);
  console.log('PASS remote list: nothing built in, an option refused, added and removed; too-old shows the steps');
});

// Send to server (D14) in the window: the button beside Hand off, then the pane frozen as moved. Screenshots go to the log (P9_SHOT).
test('Send to server in the window: the button, then Moved to the server', { skip, timeout: 60000 }, async (t) => {
  const markers = async ({ workspace }) => {
    for (const marker of ['uuid-sessions', 'claude-home']) await writeFile(path.join(workspace, marker), '');
    return { args: ['--acp-override', path.join(root, 'test/fake-acp-agent.mjs')] };
  };
  const local = await daemon(t, undefined, false, markers), remote = await daemon(t, undefined, false, markers), s = await stage(remote);
  const call = (instance, route, method = 'GET', body) => http({ socketPath: path.join(instance.state, 'daemon.sock'), route, method,
    headers: { ...authenticated(instance.credentials), ...(body === undefined ? {} : { 'content-type': 'application/json' }) },
    body: body === undefined ? undefined : JSON.stringify(body) }).then(result => JSON.parse(result.text));
  const id = (await call(local, '/chat', 'POST', { provider: 'claude' })).conversation;
  await call(local, '/chat/' + id + '/prompt', 'POST', { text: 'v2 diff out' }  /* #610: files changed, for its Changes tab once moved */);
  for (const end = Date.now() + 15000; !(await call(local, '/chat/events?after=0&only=' + id)).events.some(e => e.type === 'turn-end'); await new Promise(resolve => setTimeout(resolve, 100)))
    assert.ok(Date.now() < end, 'the first turn ended');
  const profile = path.join(s.directory, 'profile');
  await mkdir(profile);
  await writeFile(path.join(profile, 'p9-server.json'), JSON.stringify({ host: null, last: 'test-host' }));
  const env = { ...process.env, P9_SSH: s.ssh, XDG_RUNTIME_DIR: s.local }; delete env.ELECTRON_RUN_AS_NODE;
  const app = await _electron.launch({ args: [path.join(root, 'apps/desktop/start.cjs'), '--state', local.state, '--user-data-dir=' + profile], env, chromiumSandbox: true, timeout: 20000 });
  const proc = app.process();
  t.after(async () => { await Promise.race([app.close(), new Promise(resolve => setTimeout(resolve, 15000))]); proc.kill(); });
  const page = await app.firstWindow();
  await page.setViewportSize({ width: 1280, height: 800 });
  const shot = async name => { if (process.env.CI !== 'true') console.log('P9_SHOT ' + name + ' ' + (await page.screenshot()).toString('base64')); };
  const button = page.locator('[data-slot="send-remote"]'), box = page.locator('[data-slot="composer"] textarea');
  await page.locator('[data-slot="sidebar-thread-card"]').first().click({ timeout: 20000 });
  await button.waitFor({ timeout: 20000 });
  assert.match(await button.getAttribute('title'), /test-host/);
  await button.hover();
  await shot('send-to-server-button');
  await button.click();
  await page.locator('[data-slot="away-label"]', { hasText: 'Moved to test-host' }).waitFor({ timeout: 30000 });
  assert.equal(await box.isDisabled(), true);
  assert.equal(await page.locator('[data-slot="composer"] button[aria-label="Send"]').isDisabled(), true);
  assert.equal(await button.count(), 0);
  await shot('send-to-server-moved');
  // #610 round 1 finding 2: a moved chat takes no messages here, so its Changes rows offer no Send to chat (Copy path stays).
  // The move asks whether to open the chat on the remote; staying keeps this window here.
  await page.getByRole('button', { name: 'Stay here', exact: true }).click({ timeout: 15000 });
  await cardsOn(page);
  await page.getByRole('button', { name: /^Artifacts \(/ }).click();
  await page.locator('[data-slot="artifacts-panel"]').getByRole('tab', { name: /^Changes/ }).click();
  await page.getByRole('button', { name: 'Copy path', exact: true }).first().waitFor({ timeout: 8000 });
  assert.equal(await page.getByRole('button', { name: 'Send to chat', exact: true }).count(), 0, 'no Send to chat on a moved chat');
  assert.equal((await call(remote, '/chat')).conversations.find(c => c.id === id)?.state, 'stopped');
});


// Send files (item 23) in the window (Local mode, a server chosen before): the files panel's button, the first-send prompt, the conflict prompt
// with the delete box and the Syncthing warning, and a limit refusal that opens its Setting. The pictures go out in
// the log as "P9_SHOT <name> <base64>" (the dev space keeps no files; not on GitHub).
test('xfer window: the first-send and conflict prompts ask in words, and a limit refusal opens its Setting', { skip, timeout: 60000 }, async (t) => {
  const at = (hhmm) => new Date('2026-10-27T' + hhmm + ':00Z'); // the window runs at TZ=UTC
  // Mission's settings (the page goes live, and the files panel with it, once Mission answers), the same on both sides,
  // so those files are "same" in the plan.
  const fill = (files) => async ({ workspace, directory }) => {
    files = { ...files, 'hub/registry.json': JSON.stringify({ scripts: [], apps: [], pages: [] }), 'projects/AGENTS.md': '# Projects\n' };
    for (const [name, text] of Object.entries(files)) { await mkdir(path.dirname(path.join(workspace, name)), { recursive: true }); await writeFile(path.join(workspace, name), text); }
    await mkdir(path.join(workspace, 'waiting'));
    await writeFile(path.join(directory, 'settings.json'), JSON.stringify({ registry: 'hub/registry.json', primary: 'projects/AGENTS.md', waiting: 'waiting' }));
    return { args: ['--settings', path.join(directory, 'settings.json')] };
  };
  const laptop = await daemon(t, undefined, false, fill({ 'docs/a.md': '# A, the laptop\'s', 'docs/plan.md': 'plan, laptop', 'src/new.js': 'new' }));
  const server = await daemon(t, undefined, false, fill({ 'docs/a.md': '# A, the server\'s', 'docs/plan.md': 'plan, server' }));
  await utimes(path.join(laptop.workspace, 'docs/a.md'), at('11:02'), at('11:02'));
  await utimes(path.join(server.workspace, 'docs/a.md'), at('13:40'), at('13:40'));
  await utimes(path.join(laptop.workspace, 'docs/plan.md'), at('16:20'), at('16:20'));
  await utimes(path.join(server.workspace, 'docs/plan.md'), at('09:15'), at('09:15'));
  const s = await stage(server), profile = path.join(s.directory, 'profile');
  await mkdir(profile);
  await writeFile(path.join(profile, 'p9-server.json'), JSON.stringify({ host: null, last: 'test-host' }));
  const env = { ...process.env, P9_SSH: s.ssh, XDG_RUNTIME_DIR: s.local, TZ: 'UTC' }; delete env.ELECTRON_RUN_AS_NODE;
  const app = await _electron.launch({ args: [path.join(root, 'apps/desktop/start.cjs'), '--state', laptop.state, '--user-data-dir=' + profile], env, chromiumSandbox: true, timeout: 20000 });
  const proc = app.process();
  t.after(async () => { await Promise.race([app.close(), new Promise((resolve) => setTimeout(resolve, 15000))]); proc.kill(); });
  const page = await app.firstWindow();
  await page.setViewportSize({ width: 1280, height: 800 });
  const shot = async (name) => { if (process.env.CI !== 'true') console.log('P9_SHOT ' + name + ' ' + (await page.screenshot()).toString('base64')); };
  const dialog = page.locator('[data-slot="xfer-ask"]'), title = dialog.locator('[data-slot="dialog-title"]'), said = dialog.locator('[data-slot="dialog-description"]');
  const sendBtn = page.locator('[data-slot="files-send"]');
  // The dialog opens on "Checking the workspace…" and asks once the plan is read.
  const send = async () => { await sendBtn.click(); await dialog.waitFor({ timeout: 20000 }); await page.waitForFunction(() => !/^Checking/.test(document.querySelector('[data-slot="xfer-ask"] [data-slot="dialog-title"]')?.textContent ?? 'Checking'), null, { timeout: 20000 }); };
  await openFiles(page);
  await page.getByRole('group', { name: 'Which files' }).getByText('Workspace', { exact: true }).click();
  await sendBtn.waitFor({ timeout: 20000 });
  assert.match(await sendBtn.getAttribute('title'), /test-host/);

  // First send: nothing recorded, two files differ; one choice for the list, and no "Keep the server's".
  await send();
  assert.equal(await title.innerText(), 'First send to test-host');
  const asked = await dialog.locator('[data-xfer-asked]').innerText();
  assert.match(asked, /2 files differ between the two/);
  assert.match(asked, /1 newer on the laptop, 1 newer on the remote/);
  assert.match(asked, /docs\/a\.md different on the two; the remote's copy is newer \([^)]*1:40[^)]*\) than the laptop's \([^)]*11:02[^)]*\)/);
  assert.deepEqual(await dialog.locator('[data-xfer-choice]').allInnerTexts(), ['Laptop wins', 'Keep the newer of each']);
  assert.equal(await dialog.locator('[data-xfer-syncthing]').count(), 0);
  await shot('xfer-first-send');
  await dialog.locator('[data-xfer-choice="newer"]').click();
  for (const end = Date.now() + 20000; (await title.innerText()) !== 'Sent'; await new Promise((resolve) => setTimeout(resolve, 100))) assert.ok(Date.now() < end, 'sent: ' + await dialog.innerText());
  assert.equal(await said.innerText(), "2 sent, 1 protected file skipped, 1 taken from the remote, 2 old copies kept in recovery.");
  const read = (box, name) => readFile(path.join(box.workspace, name), 'utf8');
  assert.deepEqual([await read(laptop, 'docs/a.md'), await read(server, 'docs/plan.md'), await read(server, 'src/new.js')], ['# A, the server\'s', 'plan, laptop', 'new']);
  await dialog.getByRole('button', { name: 'Close', exact: true }).click(); await dialog.waitFor({ state: 'detached' });
  console.log('PASS xfer window first send: asked in words with the summary line; keep the newer settled each file');

  // Since: docs/a.md changed on both, src/new.js deleted here, and the server's docs is a Syncthing folder.
  await writeFile(path.join(laptop.workspace, 'docs/a.md'), '# A, laptop edit');
  await writeFile(path.join(server.workspace, 'docs/a.md'), '# A, server edit');
  await utimes(path.join(laptop.workspace, 'docs/a.md'), at('11:02'), at('11:02'));
  await utimes(path.join(server.workspace, 'docs/a.md'), at('13:40'), at('13:40'));
  await rm(path.join(laptop.workspace, 'src/new.js'));
  await mkdir(path.join(server.workspace, 'docs/.stfolder'));
  await send();
  assert.equal(await title.innerText(), 'Files changed on both sides');
  assert.match(await dialog.locator('[data-xfer-asked]').innerText(),
    /docs\/a\.md changed on both since your last send; the remote's copy is newer \([^)]*1:40[^)]*\) than the laptop's \([^)]*11:02[^)]*\)/);
  assert.match(await dialog.locator('[data-xfer-asked]').innerText(), /0 newer on the laptop, 1 newer on the remote/);
  assert.match(await dialog.locator('[data-xfer-deletes]').innerText(), /Delete on the remote too\s*1 file was deleted on the laptop since your last send/);
  assert.match(await dialog.locator('[data-xfer-syncthing]').innerText(), /Syncthing already syncs this folder.*docs \(server\)/s);
  assert.deepEqual(await dialog.locator('[data-xfer-choice]').allInnerTexts(), ['Keep the laptop\'s', 'Keep the remote\'s', 'Keep the newer of each']);
  await page.locator('[data-slot="xfer-ask"] [data-xfer-deletes] [role="checkbox"]').click();
  await shot('xfer-conflict');
  await dialog.locator('[data-xfer-choice="server"]').click();
  for (const end = Date.now() + 20000; (await title.innerText()) !== 'Sent'; await new Promise((resolve) => setTimeout(resolve, 100))) assert.ok(Date.now() < end, 'sent: ' + await dialog.innerText());
  assert.match(await said.innerText(), /1 taken from the remote, 1 deleted on the remote, 2 old copies kept in recovery/);
  assert.equal(await read(laptop, 'docs/a.md'), '# A, server edit');
  await assert.rejects(stat(path.join(server.workspace, 'src/new.js')));
  await dialog.getByRole('button', { name: 'Close', exact: true }).click(); await dialog.waitFor({ state: 'detached' });
  console.log('PASS xfer window conflict: asked with the delete box and the Syncthing warning; keep the server\'s and the delete landed');

  // A limit: 1 MiB a file, a 2 MiB file. Refused before anything is copied; Open Settings lands on that limit.
  await page.evaluate(() => window.p9.getSettings().then((s) => window.p9.setSettings({ ...s, xfer: { ...s.xfer, fileMiB: 1 } })));
  await rm(path.join(server.workspace, 'docs/.stfolder'), { recursive: true });
  await writeFile(path.join(laptop.workspace, 'docs/big.bin'), Buffer.alloc(2 * 1024 * 1024, 1));
  await send();
  for (const end = Date.now() + 20000; (await title.innerText()) !== 'Not sent'; await new Promise((resolve) => setTimeout(resolve, 100))) assert.ok(Date.now() < end, 'refused: ' + await dialog.innerText());
  assert.match(await said.innerText(), /docs\/big\.bin is 2\.0 MiB; the limit is 1 MiB a file\. Change it in Settings, Largest file to send\./);
  await shot('xfer-limit');
  await dialog.getByRole('button', { name: 'Open Settings', exact: true }).click();
  await page.locator('[data-slot="settings-window"] #xfer-fileMiB').waitFor({ timeout: 10000 });
  for (const end = Date.now() + 5000; await page.evaluate(() => document.activeElement?.id) !== 'xfer-fileMiB'; await new Promise((resolve) => setTimeout(resolve, 100)))
    assert.ok(Date.now() < end, 'Open Settings focused Largest file to send');
  await assert.rejects(stat(path.join(server.workspace, 'docs/big.bin')));
  console.log('PASS xfer window limit: refused before sending, named Largest file to send, and Open Settings focused it');
});

// Send to server with the chat's folder (item 23): a folder that needs a choice shows the Send files prompt
// before the chat is frozen ("Same prompt first"); Cancel freezes nothing, a choice sends the folder and then the chat. A
// Syncthing folder sends no files and keeps the wait ("Keep today's wait").
test('xfer window move: the prompt comes before the freeze, the folder goes first; a Syncthing folder sends no files', { skip, timeout: 60000 }, async (t) => {
  const fill = (files) => async ({ workspace, directory }) => {
    files = { ...files, 'hub/registry.json': JSON.stringify({ scripts: [], apps: [], pages: [] }), 'projects/AGENTS.md': '# Projects\n', 'uuid-sessions': '', 'claude-home': '' };
    for (const [name, text] of Object.entries(files)) { await mkdir(path.dirname(path.join(workspace, name)), { recursive: true }); await writeFile(path.join(workspace, name), text); }
    await mkdir(path.join(workspace, 'waiting'));
    await writeFile(path.join(directory, 'settings.json'), JSON.stringify({ registry: 'hub/registry.json', primary: 'projects/AGENTS.md', waiting: 'waiting' }));
    return { args: ['--settings', path.join(directory, 'settings.json'), '--acp-override', path.join(root, 'test/fake-acp-agent.mjs')] };
  };
  const laptop = await daemon(t, undefined, false, fill({ 'docs/a.md': 'laptop' }));
  const server = await daemon(t, undefined, false, fill({ 'docs/a.md': 'server' }));
  const call = (instance, route, method = 'GET', body) => http({ socketPath: path.join(instance.state, 'daemon.sock'), route, method,
    headers: { ...authenticated(instance.credentials), ...(body === undefined ? {} : { 'content-type': 'application/json' }) },
    body: body === undefined ? undefined : JSON.stringify(body) }).then((result) => ({ status: result.status, ...(result.status === 404 ? {} : JSON.parse(result.text)) }));
  const until = async (check, what, ms = 20000) => {
    for (const end = Date.now() + ms; Date.now() < end; await new Promise((resolve) => setTimeout(resolve, 100))) if (await check()) return;
    assert.fail('timed out: ' + what);
  };
  const listed = async (instance, id) => (await call(instance, '/chat')).conversations.find((c) => c.id === id);
  const chat = async (text) => {
    const id = (await call(laptop, '/chat', 'POST', { provider: 'claude' })).conversation;
    assert.equal((await call(laptop, '/chat/' + id + '/prompt', 'POST', { text })).status, 202);
    await until(async () => (await call(laptop, '/chat/events?after=0&only=' + id)).events.some((e) => e.type === 'turn-end'), text + ' answered');
    assert.equal((await call(laptop, '/chat/' + id + '/rename', 'POST', { title: 'chat ' + id })).status, 200); // the sidebar card to press
    return id;
  };
  const s = await stage(server), profile = path.join(s.directory, 'profile');
  await mkdir(profile);
  await writeFile(path.join(profile, 'p9-server.json'), JSON.stringify({ host: null, last: 'test-host' }));
  const env = { ...process.env, P9_SSH: s.ssh, XDG_RUNTIME_DIR: s.local, TZ: 'UTC' }; delete env.ELECTRON_RUN_AS_NODE;
  const app = await _electron.launch({ args: [path.join(root, 'apps/desktop/start.cjs'), '--state', laptop.state, '--user-data-dir=' + profile], env, chromiumSandbox: true, timeout: 20000 });
  const proc = app.process();
  t.after(async () => { await Promise.race([app.close(), new Promise((resolve) => setTimeout(resolve, 15000))]); proc.kill(); });
  const page = await app.firstWindow();
  await page.setViewportSize({ width: 1280, height: 800 });
  const shot = async (name) => { if (process.env.CI !== 'true') console.log('P9_SHOT ' + name + ' ' + (await page.screenshot()).toString('base64')); };
  const dialog = page.locator('[data-slot="xfer-ask"]'), read = (box, name) => readFile(path.join(box.workspace, name), 'utf8');
  const press = async (id) => {
    await page.locator('[data-slot="sidebar-thread-card"]', { has: page.locator('[data-slot="thread-title"]', { hasText: 'chat ' + id }) }).click({ timeout: 20000 });
    await page.locator('[data-slot="send-remote"]').click({ timeout: 20000 });
  };

  // docs/a.md differs and nothing was sent before: the first-send prompt, with the chat still runnable here.
  const id = await chat('edit moved-notes.md');
  await press(id);
  await dialog.waitFor({ timeout: 20000 });
  assert.equal(await dialog.locator('[data-slot="dialog-title"]').innerText(), 'First send to test-host');
  assert.match(await dialog.locator('[data-slot="dialog-description"]').innerText(), /The chat moves once they are there\./);
  assert.deepEqual(await dialog.locator('[data-xfer-choice]').allInnerTexts(), ['Laptop wins', 'Keep the newer of each']);
  assert.notEqual((await listed(laptop, id)).state, 'moving', 'frozen before the choice');
  await shot('xfer-move-ask');
  await dialog.getByRole('button', { name: 'Cancel', exact: true }).click();
  await dialog.waitFor({ state: 'detached' });
  await page.waitForTimeout(500);
  assert.notEqual((await listed(laptop, id)).state, 'moving', 'Cancel froze it');
  assert.equal(await listed(server, id), undefined);
  // Laptop wins: the folder goes, then the chat; no Syncthing wait. Every label the move shows is kept, to check the uploading words.
  const said = () => page.evaluate(() => window.__said.splice(0));
  await page.evaluate(() => { window.__said = []; new MutationObserver(() => window.__said.push(document.querySelector('#moveWhat').textContent)).observe(document.querySelector('#moveWhat'), { childList: true, characterData: true, subtree: true }); });
  await press(id);
  await dialog.waitFor({ timeout: 20000 });
  await dialog.locator('[data-xfer-choice="laptop"]').click();
  await until(async () => (await listed(laptop, id))?.state === 'moved', 'the chat moved');
  assert.ok(await listed(server, id));
  assert.deepEqual([await read(server, 'docs/a.md'), await read(server, 'moved-notes.md')], ['laptop', await read(laptop, 'moved-notes.md')]);
  const ask = page.locator('[data-slot="move-ask"]');
  await ask.waitFor({ timeout: 20000 });
  await ask.getByRole('button', { name: 'Stay here', exact: true }).click();
  const words = await said();
  assert.ok(words.includes('Sending the files and the chat to test-host'), words.join(' | '));
  assert.ok(!words.includes('Waiting for the files…'), words.join(' | '));
  console.log('PASS xfer window move: the prompt came before the freeze, Cancel froze nothing, Laptop wins sent the folder and then the chat');

  // A Syncthing folder: no prompt and no files, though docs/a.md differs again; the chat moves once the server has its file.
  await writeFile(path.join(laptop.workspace, 'docs/a.md'), 'laptop again');
  await mkdir(path.join(laptop.workspace, '.stfolder'));
  const synced = await chat('edit synced.md');
  await writeFile(path.join(server.workspace, 'synced.md'), await read(laptop, 'synced.md')); // as Syncthing would
  await press(synced);
  await until(async () => (await listed(laptop, synced))?.state === 'moved', 'the Syncthing chat moved');
  assert.equal(await dialog.isVisible(), false, 'no prompt for a Syncthing folder');
  assert.equal(await read(server, 'docs/a.md'), 'laptop', 'no files sent into a Syncthing folder');
  assert.ok((await said()).includes('Sending the chat to test-host'));
  console.log('PASS xfer window move: a Syncthing folder moved with no prompt and no files');
});

// U4: a Bypass chat can move to the same folder without asking. A Manual chat with no usable destination
// opens the picker before freezing, then gets a confirmation for the exact outside folder.
test('Send to remote from outside the workspace in the window: Bypass uses the same folder; Manual can cancel or approve a different destination', { skip, timeout: 90000 }, async (t) => {
  const fill = async ({ workspace, directory }) => {
    const files = { 'hub/registry.json': JSON.stringify({ scripts: [], apps: [], pages: [] }), 'projects/AGENTS.md': '# Projects\n', 'uuid-sessions': '', 'claude-home': '' };
    for (const [name, text] of Object.entries(files)) { await mkdir(path.dirname(path.join(workspace, name)), { recursive: true }); await writeFile(path.join(workspace, name), text); }
    await mkdir(path.join(workspace, 'waiting'));
    await writeFile(path.join(directory, 'settings.json'), JSON.stringify({ registry: 'hub/registry.json', primary: 'projects/AGENTS.md', waiting: 'waiting' }));
    return { args: ['--settings', path.join(directory, 'settings.json'), '--acp-override', path.join(root, 'test/fake-acp-agent.mjs')] };
  };
  const laptop = await daemon(t, undefined, false, fill), server = await daemon(t, undefined, false, fill);
  const call = (instance, route, method = 'GET', body) => http({ socketPath: path.join(instance.state, 'daemon.sock'), route, method,
    headers: { ...authenticated(instance.credentials), ...(body === undefined ? {} : { 'content-type': 'application/json' }) },
    body: body === undefined ? undefined : JSON.stringify(body) }).then((result) => ({ status: result.status, ...(result.status === 404 ? {} : JSON.parse(result.text)) }));
  const until = async (check, what, ms = 20000) => {
    for (const end = Date.now() + ms; Date.now() < end; await new Promise((resolve) => setTimeout(resolve, 100))) if (await check()) return;
    assert.fail('timed out: ' + what);
  };
  const listed = async (instance, id) => (await call(instance, '/chat')).conversations.find((c) => c.id === id);
  for (const d of [laptop, server]) assert.equal((await call(d, '/file-protection')).on, true);
  const chat = async (folder, mode) => {
    await mkdir(folder, { recursive: true });
    const empty = await call(laptop, '/chat', 'POST', { provider: 'claude' });
    assert.equal(empty.status, 201, JSON.stringify(empty));
    const check = { chat: empty.conversation, path: folder };
    const preview = await call(laptop, '/chat-folder', 'POST', { ...check, check: true });
    assert.equal(preview.status, 200, JSON.stringify(preview));
    const approved = await call(laptop, '/chat-folder', 'POST', { ...check, token: preview.token });
    assert.equal(approved.status, 200, JSON.stringify(approved));
    const made = await call(laptop, '/chat', 'POST', { provider: 'claude', folder, replaces: empty.conversation });
    assert.equal(made.status, 201, JSON.stringify(made));
    const id = made.conversation;
    assert.equal((await call(laptop, '/chat/' + id + '/prompt', 'POST', { text: 'edit notes.md', mode })).status, 202);
    await until(async () => (await call(laptop, '/chat/events?after=0&only=' + id)).events.some((e) => e.type === 'turn-end'), 'the edit answered');
    assert.equal((await call(laptop, '/chat/' + id + '/rename', 'POST', { title: 'chat ' + id })).status, 200); // the sidebar card to press
    return id;
  };
  const s = await stage(server), profile = path.join(s.directory, 'profile');
  await mkdir(profile);
  await writeFile(path.join(profile, 'p9-server.json'), JSON.stringify({ host: null, last: 'test-host' }));
  const env = { ...process.env, P9_SSH: s.ssh, XDG_RUNTIME_DIR: s.local, TZ: 'UTC', GTK_THEME: 'Adwaita:dark' }; delete env.ELECTRON_RUN_AS_NODE;
  const app = await _electron.launch({ args: [path.join(root, 'apps/desktop/start.cjs'), '--state', laptop.state, '--user-data-dir=' + profile], env, chromiumSandbox: true, timeout: 20000 });
  const proc = app.process();
  t.after(async () => { await Promise.race([app.close(), new Promise((resolve) => setTimeout(resolve, 15000))]); proc.kill(); });
  const page = await app.firstWindow();
  await app.evaluate(({ dialog, desktopCapturer }) => {
    globalThis.folderApprovals = [];
    globalThis.wideReview = null;
    globalThis.wideShot = null;
    const original = dialog.showMessageBox.bind(dialog);
    dialog.showMessageBox = async (win, options) => {
      if (options.message.startsWith('Open all of / on ')) {
        globalThis.wideReview = options;
        if (process.platform === 'linux' && !process.env.GITHUB_ACTIONS) {
          const stop = new AbortController();
          const displayed = original(win, { ...options, signal: stop.signal });
          try {
            await new Promise((resolve) => setTimeout(resolve, 400));
            const [source] = await desktopCapturer.getSources({ types: ['screen'], thumbnailSize: { width: 1280, height: 1024 } });
            globalThis.wideShot = source?.thumbnail.toPNG().toString('base64');
          } catch {} finally { stop.abort(); await displayed; }
        }
        return { response: 1 };
      }
      if (options.message !== 'Use these folders outside the workspace?') return original(win, options);
      globalThis.folderApprovals.push(options.detail);
      return { response: 1 };
    };
  });
  const approvals = () => app.evaluate(() => globalThis.folderApprovals);
  await page.setViewportSize({ width: 1280, height: 800 });
  const shot = async (name) => { if (process.env.CI !== 'true') console.log('P9_SHOT ' + name + ' ' + (await page.screenshot()).toString('base64')); };
  const picker = page.locator('[data-slot="remote-folders"]');
  const press = async (id) => {
    await page.locator('[data-slot="sidebar-thread-card"]', { has: page.locator('[data-slot="thread-title"]', { hasText: 'chat ' + id }) }).click({ timeout: 20000 });
    await page.locator('[data-slot="send-remote"]').click({ timeout: 20000 });
  };
  const moved = async (id) => {
    await until(async () => (await listed(laptop, id))?.state === 'moved', 'the chat moved');
    const ask = page.locator('[data-slot="move-ask"]');
    await ask.waitFor({ timeout: 20000 });
    await ask.getByRole('button', { name: 'Stay here', exact: true }).click();
    await ask.waitFor({ state: 'detached' });
  };

  // The same folder is on the remote (one computer plays both): it goes there, no picker.
  const same = path.join(laptop.directory, 'experiments'), first = await chat(same, 'Bypass permissions');
  await press(first);
  await moved(first);
  assert.equal(await picker.isVisible(), false, 'no picker when the folder is there');
  assert.equal((await listed(server, first)).folder, same);
  assert.deepEqual(await approvals(), [], 'Bypass did not ask');
  console.log('PASS outside window: the same folder on the remote took the chat with no question');

  // Not usable there (inside the remote's own recovery folder): the picker, saying why, before anything freezes.
  const outside = path.join(server.recovery, 'experiments'), id = await chat(outside, 'Manual');
  await press(id);
  await picker.waitFor({ timeout: 20000 });
  assert.equal(await picker.locator('[data-slot="dialog-title"]').innerText(), 'Choose where the chat goes on the remote');
  await picker.getByText('Choose an existing folder on the remote.', { exact: true }).waitFor({ timeout: 10000 });
  await shot('outside-picker');
  await picker.getByRole('button', { name: 'Cancel' }).click();
  await page.waitForTimeout(800);
  assert.notEqual((await listed(laptop, id)).state, 'moving', 'Cancel froze it');
  assert.notEqual((await listed(laptop, id)).state, 'moved');
  assert.ok(!(await call(laptop, '/chat/events?after=0&only=' + id)).events.some((e) => e.type === 'moving'), 'Cancel froze it for a moment');
  assert.equal(await listed(server, id), undefined);
  console.log('PASS outside window: Cancel in the picker kept the chat here');
  // The native Send files/Send to remote review offers a narrower destination before comparing a whole drive.
  const wider = await page.evaluate(({ source, chatId }) => window.p9.xferPlan(source, '/', chatId), { source: outside, chatId: id });
  assert.deepEqual([wider.error, wider.chooseAgain], ['pick-folder', true]);
  const wide = await app.evaluate(() => globalThis.wideReview);
  assert.deepEqual(wide.buttons, ['Cancel', 'Choose a folder instead', 'Open whole drive']);
  assert.equal(wide.defaultId, 0);
  assert.equal(wide.cancelId, 0);
  assert.match(wide.detail, /The agent works in this whole drive[\s\S]*keys and saved logins/);
  assert.ok(wide.detail.includes('From: ' + outside + ' on ') && wide.detail.includes('\nTo: / on '), wide.detail);
  const wideShot = await app.evaluate(() => globalThis.wideShot);
  if (wideShot) console.log('P9_SHOT o787-native-transfer-wide-dark ' + wideShot);
  const landing = path.join(server.directory, 'landing');
  await mkdir(landing);
  await press(id);
  await picker.waitFor({ timeout: 20000 });
  await picker.getByLabel('Folder path').fill(landing);
  await picker.getByLabel('Folder path').press('Enter');
  await until(async () => (await picker.locator('[data-slot="folder-at"]').innerText()) === 'Lands in: ' + landing, 'the picker went to ' + landing);
  await picker.getByRole('button', { name: 'Select' }).click();
  await moved(id);
  assert.equal((await listed(server, id)).folder, landing);
  const confirmed = await approvals();
  assert.equal(confirmed.length, 1);
  assert.ok(confirmed[0].startsWith('From: ' + outside + ' on ') && confirmed[0].includes('\nTo: ' + landing + ' on '), confirmed[0]);
  assert.equal(await readFile(path.join(landing, 'notes.md'), 'utf8'), await readFile(path.join(outside, 'notes.md'), 'utf8'));
  console.log('PASS outside window: the picked folder got the files and the chat');
});

// ---- Item 33: Dev Focus in Server mode (threat model row 50). The server's daemon starts its editor server on editor.sock;
// the tunnel's second forward carries it, and a loopback relay on the laptop hands it to the same Dev Focus page as Local's.
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
// A screenshot: saved under P9_EVIDENCE, else printed into the log (the dev space keeps no files).
const evidence = async (page, name) => {
  const png = await page.screenshot();
  if (process.env.P9_EVIDENCE) { await mkdir(process.env.P9_EVIDENCE, { recursive: true }); await writeFile(path.join(process.env.P9_EVIDENCE, name + '.png'), png); }
  else if (process.env.CI !== 'true') console.log('P9_SHOT ' + name + ' ' + png.toString('base64'));
};
// GET over a Unix socket, answering the status (the REH's token check: 403 without the token).
const socketGet = (socketPath, route) => new Promise((resolve, reject) => {
  const req = request({ socketPath, path: route, headers: { host: 'localhost' }, timeout: 10000 }, res => { res.resume(); resolve(res.statusCode); });
  req.on('error', reject); req.on('timeout', () => req.destroy(new Error('timeout'))); req.end();
});
const refused = async (socketPath, ms = 15000) => {
  for (const end = Date.now() + ms; Date.now() < end; await sleep(100)) if (await socketGet(socketPath, '/').then(() => false, () => true)) return true;
  return false;
};
// A daemon set up as the server: the editor server (the fixture, or the real one) on its PATH and P9_EDITOR_HOST.
const editorDaemon = (t, editor, env = { P9_EDITOR_HOST: editor.host }) => daemon(t, undefined, false, async () => ({ path: editor.path, env: { ...userBus(), ...env } }));

test('Server mode Dev Focus: the server\'s daemon runs one editor on editor.sock, the tunnel forwards it, the daemon\'s stop ends it', { skip, timeout: 120000 }, async (t) => {
  const editor = await editorFor();
  if (!editor) return t.skip('needs the editor server (P9_EDITOR_HOST, or the fixtures reh.tar.gz)');
  const instance = await editorDaemon(t, editor), s = await stage(instance);
  const server = await connectServer({ host: 'test-host', ssh: s.ssh, runtime: s.local });
  t.after(() => server.close());
  // One ssh, three forwards: the daemon's socket, the editor's and the macro preview's, all into the owner-only folder.
  const tunnel = (await s.calls()).find(c => c.argv.includes('-L'));
  assert.deepEqual(tunnel.argv.flatMap((arg, i) => (arg === '-L' ? [tunnel.argv[i + 1]] : [])), [
    path.join(server.state, 'daemon.sock') + ':' + path.join(s.server, 'p9-foundation', 'daemon.sock'),
    path.join(server.state, 'editor.sock') + ':' + path.join(s.server, 'p9-foundation', 'editor.sock'),
    path.join(server.state, 'pv.sock') + ':' + path.join(s.server, 'p9-foundation', 'pv.sock')]);
  // Desktop only and exact: the route takes {} and nothing else.
  assert.equal((await daemonRequest(server.state, 'POST', '/dev/editor', { path: '/' })).status, 400);
  const started = await daemonRequest(server.state, 'POST', '/dev/editor', {}, undefined, 60000);
  assert.equal(started.status, 200, JSON.stringify(started.body));
  assert.equal(started.body.commit, EDITOR_COMMIT);
  assert.match(started.body.token, /^[0-9a-f]{64}$/);
  assert.equal(await mode(path.join(instance.state, 'editor.sock')), 0o600, 'the editor socket on the server is owner-only');
  // Through the forward, the editor's own token check: refused without it, served with it.
  const forwarded = path.join(server.state, 'editor.sock');
  assert.equal(await socketGet(forwarded, '/'), 403);
  assert.notEqual(await socketGet(forwarded, '/?tkn=' + started.body.token), 403);
  // One editor per daemon: asking again gets the same one; Install is refused while it runs.
  assert.equal((await daemonRequest(server.state, 'POST', '/dev/editor', {}, undefined, 60000)).body.token, started.body.token);
  assert.equal((await daemonRequest(server.state, 'POST', '/dev/editor/install', {})).status, 409);
  // The dev view's writes into the editor's data folder are checked on the server: inside it yes, the workspace no.
  const writable = (file, kind = 'write') => daemonRequest(server.state, 'POST', '/dev/editor/writable', { path: file, kind }).then(r => r.body.ok);
  assert.equal(await writable(path.join(started.body.data, 'settings.json')), true);
  assert.equal(await writable(path.join(instance.workspace, 'note.txt')), false);
  assert.equal((await daemonRequest(server.state, 'POST', '/dev/editor/writable', { path: '/x', kind: 'write', more: 1 })).status, 400);
  // The editor runs as its own systemd service, so it would outlive the daemon: the daemon's stop ends it.
  instance.child.kill('SIGTERM');
  await once(instance.child, 'exit');
  assert.ok(await refused(path.join(instance.state, 'editor.sock')), 'the editor server still answers after the daemon stopped');
  console.log('PASS server editor: three forwards, one editor on a 0600 socket, token checked through the tunnel, writable checked there, ended with the daemon');
});

test('Dev Focus in Server mode, in the window: the unavailable page names the server, Install there, then the server\'s files open and save', { skip, timeout: 300000 }, async (t) => {
  const editor = await editorFor(), tarball = path.join(root, '_private', 'fixtures', 'reh.tar.gz');
  if (!editor || !existsSync(tarball) || process.arch !== 'x64') return t.skip('needs the fixtures reh.tar.gz (x64) and the editor server');
  // The download Install fetches, from loopback: the pinned x64 file itself.
  const files = createServer((req, res) => createReadStream(tarball).pipe(res)).listen(0, '127.0.0.1');
  await once(files, 'listening');
  t.after(() => files.close());
  // The server has no editor server yet (no P9_EDITOR_HOST: its own ~/.local/share/p9/codium-server, which is missing).
  const remote = await editorDaemon(t, editor, { P9_EDITOR_SERVER_URL: 'http://127.0.0.1:' + files.address().port + '/reh.tar.gz', P9_EDITOR_SERVER_SHA256: EDITOR_DOWNLOADS.x64[1] });
  const local = await daemon(t), s = await stage(remote);
  const profile = path.join(s.directory, 'profile');
  await mkdir(profile);
  await writeFile(path.join(profile, 'p9-server.json'), JSON.stringify({ host: 'test-host' }));
  await writeFile(path.join(remote.workspace, 'on-server.txt'), 'before\n');
  // This computer's editor server would be "missing" too: a Dev Focus that worked here could only be the server's.
  const env = { ...process.env, P9_SSH: s.ssh, XDG_RUNTIME_DIR: s.local, HOME: s.directory, P9_EDITOR_HOST: path.join(s.directory, 'no-editor-here') };
  delete env.ELECTRON_RUN_AS_NODE;
  const app = await _electron.launch({ args: [path.join(root, 'apps/desktop/start.cjs'), '--state', local.state, '--user-data-dir=' + profile], env, chromiumSandbox: true, timeout: 20000 });
  const proc = app.process();
  t.after(async () => { await Promise.race([app.close(), sleep(15000)]); proc.kill(); });
  const shell = await app.firstWindow();
  await shell.locator('[data-slot="daemon-status"]', { hasText: 'Connected to test-host' }).waitFor({ timeout: 30000 }); // not the badge: a window that asked while the tunnel came up reloads once it answers (shell-start.ts), and a key pressed before that is lost
  const devPage = () => app.waitForEvent('window', { predicate: page => page.url().startsWith('p9://dev/'), timeout: 60000 });
  let opened = devPage();
  await shell.keyboard.press('Control+2');
  let dev = await opened;
  // Missing on the server: the page says where, and Install acts there.
  await dev.locator('#cause').waitFor({ timeout: 60000 });
  assert.match(await dev.locator('#cause').textContent(), /not installed on the remote test-host\. It belongs in .*\.local\/share\/p9\/codium-server\./);
  assert.equal(await dev.locator('#install').textContent(), 'Install the editor server on the remote');
  await evidence(dev, 'c10-server-unavailable');
  opened = devPage();
  await dev.locator('#install').click();
  dev = await opened;
  const errors = []; dev.on('pageerror', error => errors.push(error.stack ?? error.message));
  await dev.waitForFunction(() => window.devFocusReady || document.querySelector('#cause')?.textContent, null, { timeout: 120000 });
  assert.equal(await dev.locator('#cause').count(), 0, await dev.locator('#cause').textContent().catch(() => ''));
  const config = await dev.evaluate(() => window.p9dev.config());
  assert.equal(config.server, 'test-host');
  assert.equal(config.workspace, remote.workspace);
  assert.ok(existsSync(path.join(remote.directory, '.local', 'share', 'p9', 'codium-server', 'product.json')), 'installed in the server\'s ~/.local/share/p9');
  // The server's file opens, and Ctrl+S saves it on the server, through the guarded save over the tunnel.
  await dev.evaluate(async () => {
    const { v, open } = window.devFocus, editor = await open('on-server.txt');
    await editor.edit(edit => edit.insert(new v.Position(0, 0), 'typed '));
  });
  await dev.evaluate(() => window.devFocus.v.commands.executeCommand('workbench.action.focusActiveEditorGroup'));
  await dev.keyboard.press('Control+s');
  const saved = path.join(remote.workspace, 'on-server.txt');
  for (let i = 0; i < 60 && (await readFile(saved, 'utf8')) === 'before\n'; i++) await sleep(250);
  assert.equal(await readFile(saved, 'utf8'), 'typed before\n', 'Ctrl+S saved the server\'s file');
  await evidence(dev, 'c10-server-dev-focus');
  assert.deepEqual(errors.filter(error => !/EAI_AGAIN|ENOTFOUND|ECONNREFUSED/.test(error)), []);
  // The server's daemon restarts (an update, a reboot, an idle stop) and its stop ends the editor, while the tunnel stays up.
  // An unsaved edit first: the page's hot-exit backup holds it (written about a second after the edit).
  await dev.evaluate(async () => {
    const { v, open } = window.devFocus, editor = await open('on-server.txt');
    await editor.edit(edit => edit.insert(new v.Position(0, 0), 'unsaved '));
  });
  await sleep(2500);
  await shell.keyboard.press('Control+1');
  remote.child.kill('SIGTERM');
  await once(remote.child, 'exit');
  assert.ok(await refused(path.join(remote.state, 'editor.sock')), 'the daemon\'s stop ended its editor');
  const second = await restart(t, remote, 'state-2');
  await rm(path.join(s.server, 'p9-foundation'), { recursive: true, force: true });
  await symlink(second.state, path.join(s.server, 'p9-foundation'));
  // Back to Dev Focus: the window asks the new daemon, gets a new editor and reloads the page onto it.
  opened = devPage();
  await shell.keyboard.press('Control+2');
  dev = await opened;
  await dev.waitForFunction(() => window.devFocusReady || document.querySelector('#cause')?.textContent, null, { timeout: 120000 });
  assert.equal(await dev.locator('#cause').count(), 0, await dev.locator('#cause').textContent().catch(() => ''));
  assert.notEqual((await dev.evaluate(() => window.p9dev.config())).token, config.token, 'a new editor, not the dead one');
  const kept = await dev.evaluate(async () => { const editor = await window.devFocus.open('on-server.txt'); return [editor.document.getText(), editor.document.isDirty]; });
  assert.deepEqual(kept, ['unsaved typed before\n', true], 'the unsaved edit came back, still unsaved');
  assert.equal(await readFile(saved, 'utf8'), 'typed before\n', 'nothing was saved on the server');
  await evidence(dev, 'c10-server-dev-focus-after-restart');
  console.log('PASS server Dev Focus in the window: missing names the server, Install there, the server\'s file opened and saved; after a server daemon restart a new editor, the unsaved edit kept');
});

test('O19 Dev Focus left open on a remote that went away and came back: the editor reloads onto the new one by itself', { skip, timeout: 240000 }, async (t) => {
  const editor = await editorFor();
  if (!editor) return t.skip('needs the editor server (P9_EDITOR_HOST, or the fixtures reh.tar.gz)');
  const remote = await editorDaemon(t, editor), local = await daemon(t), s = await stage(remote);
  const profile = path.join(s.directory, 'profile');
  await mkdir(profile);
  await writeFile(path.join(profile, 'p9-server.json'), JSON.stringify({ host: 'test-host' }));
  const env = { ...process.env, P9_SSH: s.ssh, XDG_RUNTIME_DIR: s.local, HOME: s.directory, P9_EDITOR_HOST: path.join(s.directory, 'no-editor-here') };
  delete env.ELECTRON_RUN_AS_NODE;
  const app = await _electron.launch({ args: [path.join(root, 'apps/desktop/start.cjs'), '--state', local.state, '--user-data-dir=' + profile], env, chromiumSandbox: true, timeout: 20000 });
  const proc = app.process();
  t.after(async () => { await Promise.race([app.close(), sleep(15000)]); proc.kill(); });
  const shell = await app.firstWindow();
  await shell.locator('[data-slot="daemon-status"]', { hasText: 'Connected to test-host' }).waitFor({ timeout: 30000 });
  const devPage = (timeout = 60000) => app.waitForEvent('window', { predicate: page => page.url().startsWith('p9://dev/'), timeout });
  const ready = async dev => {
    await dev.waitForFunction(() => window.devFocusReady || document.querySelector('#cause')?.textContent, null, { timeout: 120000 });
    assert.equal(await dev.locator('#cause').count(), 0, await dev.locator('#cause').textContent().catch(() => ''));
    return (await dev.evaluate(() => window.p9dev.config())).token;
  };
  let opened = devPage();
  await shell.keyboard.press('Control+2');
  let dev = await opened;
  const first = await ready(dev);
  const drop = async () => { for (const call of (await s.calls()).filter(c => c.argv.includes('-L'))) try { process.kill(call.pid, 'SIGTERM'); } catch {} };
  // A blip first: the tunnel drops and comes back, the remote's P9 and editor keep running. The page stays (no reload, so
  // nothing open is lost) and its editor answers again through the same local port.
  let reloaded = false; app.on('window', page => { if (page.url().startsWith('p9://dev/')) reloaded = true; });
  await drop();
  await shell.waitForFunction(() => window.p9.getStatus().then(s => s.status === 'ok'), null, { timeout: 60000, polling: 500 });
  await writeFile(path.join(remote.workspace, 'blip.txt'), 'after the blip\n');
  assert.equal(await dev.evaluate(async () => (await window.devFocus.open('blip.txt')).document.getText()), 'after the blip\n', 'the same page reads the remote again');
  assert.equal(reloaded, false, 'a blip does not reload the editor');
  // The remote goes away while Dev Focus stays open: its P9 stops (ending its editor) and the tunnel drops. Then it comes back,
  // with a new P9 (new credentials, a new editor when asked). Nothing is pressed here.
  remote.child.kill('SIGTERM');
  await once(remote.child, 'exit');
  const second = await restart(t, remote, 'state-2');
  await rm(path.join(s.server, 'p9-foundation'), { recursive: true, force: true });
  await symlink(second.state, path.join(s.server, 'p9-foundation'));
  opened = devPage(90000);
  await drop();
  const token = await ready(await opened);
  assert.notEqual(token, first, 'a new editor, not the dead one');
  console.log('PASS O19: the editor left open came back by itself after the remote went away and came back');
});

test('O19 Dev Focus opened while the remote is away says so, then opens by itself when the remote is back', { skip, timeout: 240000 }, async (t) => {
  const editor = await editorFor();
  if (!editor) return t.skip('needs the editor server (P9_EDITOR_HOST, or the fixtures reh.tar.gz)');
  const remote = await editorDaemon(t, editor), local = await daemon(t), s = await stage(remote);
  const profile = path.join(s.directory, 'profile');
  await mkdir(profile);
  await writeFile(path.join(profile, 'p9-server.json'), JSON.stringify({ host: 'test-host' }));
  const env = { ...process.env, P9_SSH: s.ssh, XDG_RUNTIME_DIR: s.local, HOME: s.directory, P9_EDITOR_HOST: path.join(s.directory, 'no-editor-here') };
  delete env.ELECTRON_RUN_AS_NODE;
  const app = await _electron.launch({ args: [path.join(root, 'apps/desktop/start.cjs'), '--state', local.state, '--user-data-dir=' + profile], env, chromiumSandbox: true, timeout: 20000 });
  const proc = app.process();
  t.after(async () => { await Promise.race([app.close(), sleep(15000)]); proc.kill(); });
  const shell = await app.firstWindow();
  await shell.locator('[data-slot="daemon-status"]', { hasText: 'Connected to test-host' }).waitFor({ timeout: 30000 });
  const devPage = (timeout = 60000) => app.waitForEvent('window', { predicate: page => page.url().startsWith('p9://dev/'), timeout });
  // The remote goes away (its P9 stops, the tunnel drops), then Dev Focus is opened: its page says it cannot reach it.
  remote.child.kill('SIGTERM');
  await once(remote.child, 'exit');
  for (const call of (await s.calls()).filter(c => c.argv.includes('-L'))) try { process.kill(call.pid, 'SIGTERM'); } catch {}
  await shell.waitForFunction(() => window.p9.getStatus().then(s => s.status !== 'ok'), null, { timeout: 30000, polling: 250 });
  let opened = devPage();
  await shell.keyboard.press('Control+2');
  const down = await opened;
  await down.locator('#cause').waitFor({ timeout: 60000 });
  // It comes back. Dev Focus is still the one shown, and nothing is pressed.
  const second = await restart(t, remote, 'state-2');
  await rm(path.join(s.server, 'p9-foundation'), { recursive: true, force: true });
  await symlink(second.state, path.join(s.server, 'p9-foundation'));
  opened = devPage(120000);
  const dev = await opened;
  await dev.waitForFunction(() => window.devFocusReady || document.querySelector('#cause')?.textContent, null, { timeout: 120000 });
  assert.equal(await dev.locator('#cause').count(), 0, await dev.locator('#cause').textContent().catch(() => ''));
  assert.equal((await dev.evaluate(() => window.p9dev.config())).server, 'test-host');
  console.log('PASS O19: Dev Focus opened while the remote was away opened by itself when it came back');
});

test('O19 FIX1 Dev Focus whose failed open is still loading when the remote comes back opens by itself once it ends', { skip, timeout: 240000 }, async (t) => {
  const editor = await editorFor();
  if (!editor) return t.skip('needs the editor server (P9_EDITOR_HOST, or the fixtures reh.tar.gz)');
  const remote = await editorDaemon(t, editor), local = await daemon(t), s = await stage(remote);
  const profile = path.join(s.directory, 'profile');
  await mkdir(profile);
  await writeFile(path.join(profile, 'p9-server.json'), JSON.stringify({ host: 'test-host' }));
  const env = { ...process.env, P9_SSH: s.ssh, XDG_RUNTIME_DIR: s.local, HOME: s.directory, P9_EDITOR_HOST: path.join(s.directory, 'no-editor-here') };
  delete env.ELECTRON_RUN_AS_NODE;
  const app = await _electron.launch({ args: [path.join(root, 'apps/desktop/start.cjs'), '--state', local.state, '--user-data-dir=' + profile], env, chromiumSandbox: true, timeout: 20000 });
  const proc = app.process();
  t.after(async () => { await Promise.race([app.close(), sleep(15000)]); proc.kill(); });
  const shell = await app.firstWindow();
  await shell.locator('[data-slot="daemon-status"]', { hasText: 'Connected to test-host' }).waitFor({ timeout: 30000 });
  // The remote goes away (its P9 stops, the tunnel drops).
  remote.child.kill('SIGTERM');
  await once(remote.child, 'exit');
  for (const call of (await s.calls()).filter(c => c.argv.includes('-L'))) try { process.kill(call.pid, 'SIGTERM'); } catch {}
  await shell.waitForFunction(() => window.p9.getStatus().then(s => s.status !== 'ok'), null, { timeout: 30000, polling: 250 });
  // The next Dev Focus page load is held in main: the open has already failed, its error page is still loading.
  await app.evaluate(({ webContents }) => {
    const proto = Object.getPrototypeOf(webContents.getAllWebContents()[0]), load = proto.loadURL;
    proto.loadURL = function (url, ...rest) {
      if (!url.startsWith('p9://dev/') || globalThis.p9Held) return load.call(this, url, ...rest);
      globalThis.p9Held = 'held';
      return new Promise(resolve => { globalThis.p9Release = resolve; }).then(() => load.call(this, url, ...rest));
    };
  });
  await shell.keyboard.press('Control+2');
  for (let i = 0; i < 120 && await app.evaluate(() => globalThis.p9Held) !== 'held'; i++) await sleep(250);
  assert.equal(await app.evaluate(() => globalThis.p9Held), 'held', 'the failed open reached its page load');
  // It comes back while that open is still running, and the window is connected again before the page finishes.
  const second = await restart(t, remote, 'state-2');
  await rm(path.join(s.server, 'p9-foundation'), { recursive: true, force: true });
  await symlink(second.state, path.join(s.server, 'p9-foundation'));
  await shell.waitForFunction(() => window.p9.getStatus().then(s => s.status === 'ok'), null, { timeout: 60000, polling: 250 });
  await sleep(1000);
  await app.evaluate(() => globalThis.p9Release());
  // Nothing is pressed: the editor opens on the remote that came back, and only that page is left.
  const devPages = () => app.windows().filter(page => page.url().startsWith('p9://dev/'));
  let ready = null;
  for (let i = 0; i < 480 && !ready; i++) {
    for (const page of devPages()) if (await page.evaluate(() => !!window.devFocusReady).catch(() => false)) ready = page;
    if (!ready) await sleep(250);
  }
  assert.ok(ready, 'the editor opened by itself: ' + await Promise.all(devPages().map(page => page.locator('#cause').textContent().catch(() => '')))); 
  assert.equal(await ready.locator('#cause').count(), 0);
  assert.equal((await ready.evaluate(() => window.p9dev.config())).server, 'test-host');
  await sleep(3000);
  assert.equal(devPages().length, 1, 'one Dev Focus page, no stale error page left');
  console.log('PASS O19 FIX1: a failed open still loading when the remote came back ended, then the editor opened by itself');
});

test('O19 FIX2 an older Dev Focus open still running while a newer one is shown: a reconnect waits for it, and it changes nothing', { skip, timeout: 240000 }, async (t) => {
  const editor = await editorFor();
  if (!editor) return t.skip('needs the editor server (P9_EDITOR_HOST, or the fixtures reh.tar.gz)');
  const remote = await editorDaemon(t, editor), local = await daemon(t), s = await stage(remote);
  const profile = path.join(s.directory, 'profile');
  await mkdir(profile);
  await writeFile(path.join(profile, 'p9-server.json'), JSON.stringify({ host: 'test-host' }));
  const env = { ...process.env, P9_SSH: s.ssh, XDG_RUNTIME_DIR: s.local, HOME: s.directory, P9_EDITOR_HOST: path.join(s.directory, 'no-editor-here') };
  delete env.ELECTRON_RUN_AS_NODE;
  const app = await _electron.launch({ args: [path.join(root, 'apps/desktop/start.cjs'), '--state', local.state, '--user-data-dir=' + profile], env, chromiumSandbox: true, timeout: 20000 });
  const proc = app.process();
  t.after(async () => { await Promise.race([app.close(), sleep(15000)]); proc.kill(); });
  const shell = await app.firstWindow();
  await shell.locator('[data-slot="daemon-status"]', { hasText: 'Connected to test-host' }).waitFor({ timeout: 30000 });
  // Open A: its page load is held in main, so A is still running.
  await app.evaluate(({ webContents }) => {
    const proto = Object.getPrototypeOf(webContents.getAllWebContents()[0]), load = proto.loadURL;
    proto.loadURL = function (url, ...rest) {
      if (!url.startsWith('p9://dev/') || globalThis.p9Held) return load.call(this, url, ...rest);
      globalThis.p9Held = this;
      return new Promise(resolve => { globalThis.p9Release = resolve; }).then(() => load.call(this, url, ...rest));
    };
  });
  await shell.keyboard.press('Control+2');
  for (let i = 0; i < 120 && !await app.evaluate(() => !!globalThis.p9Held); i++) await sleep(250);
  assert.ok(await app.evaluate(() => !!globalThis.p9Held), 'open A reached its page load');
  // A's page crashes (the renderer-gone path), so the next show starts open B while A is still running. B opens the editor.
  const opened = app.waitForEvent('window', { predicate: page => page.url().startsWith('p9://dev/'), timeout: 90000 });
  await app.evaluate(() => globalThis.p9Held.emit('render-process-gone', {}, { reason: 'crashed', exitCode: 1 }));
  await shell.keyboard.press('Control+1');
  await shell.keyboard.press('Control+2');
  const dev = await opened;
  await dev.waitForFunction(() => window.devFocusReady || document.querySelector('#cause')?.textContent, null, { timeout: 120000 });
  assert.equal(await dev.locator('#cause').count(), 0, await dev.locator('#cause').textContent().catch(() => ''));
  const token = (await dev.evaluate(() => window.p9dev.config())).token;
  // The tunnel drops and comes back (the remote's P9 and editor keep running) while A is still held.
  let reloaded = 0; app.on('window', page => { if (page.url().startsWith('p9://dev/')) reloaded++; });
  const tunnels = async () => (await s.calls()).filter(c => c.argv.includes('-L'));
  const before = (await tunnels()).length;
  for (const call of await tunnels()) try { process.kill(call.pid, 'SIGTERM'); } catch {}
  for (let i = 0; i < 120 && (await tunnels()).length === before; i++) await sleep(250);
  await shell.waitForFunction(() => window.p9.getStatus().then(s => s.status === 'ok'), null, { timeout: 60000, polling: 500 });
  await sleep(1000);
  // Main still answers (no endless wait on B's finished open), and A ends.
  const answered = await Promise.race([app.evaluate(() => { globalThis.p9Release(); return 'answered'; }), sleep(20000).then(() => 'main did not answer')]);
  assert.equal(answered, 'answered');
  await sleep(3000);
  // A, ended late, changed nothing: B's page is the one shown, on the same editor, and nothing reloaded.
  const pages = app.windows().filter(page => page.url().startsWith('p9://dev/'));
  assert.ok(pages.length === 1 && pages[0] === dev, 'only B\'s page is left: ' + pages.length);
  assert.equal(await dev.evaluate(() => !!window.devFocusReady), true);
  assert.equal(await dev.locator('#cause').count(), 0);
  assert.equal((await dev.evaluate(() => window.p9dev.config())).token, token, 'the same editor');
  assert.equal(reloaded, 0, 'no reload');
  console.log('PASS O19 FIX2: a reconnect with an older open still running waited for it; it ended without touching the page shown');
});

test('Dev Focus\'s page when the editor server cannot start: no systemd user session says what to do', { skip, timeout: 120000 }, async (t) => {
  const editor = await editorFor();
  if (!editor) return t.skip('needs the editor server (P9_EDITOR_HOST, or the fixtures reh.tar.gz)');
  const local = await daemon(t), dir = await mkdtemp(path.join(os.tmpdir(), 'p9-nobus-'));
  // What systemd-run prints with no user manager to talk to (su, sudo, an ssh login on a server without lingering).
  await writeFile(path.join(dir, 'systemd-run'), '#!/bin/sh\necho "Failed to connect to user scope bus via local transport: $DBUS_SESSION_BUS_ADDRESS and $XDG_RUNTIME_DIR not defined" >&2\nexit 1\n', { mode: 0o755 });
  const env = { ...process.env, HOME: dir, PATH: dir + ':' + process.env.PATH, P9_EDITOR_HOST: editor.host };
  delete env.ELECTRON_RUN_AS_NODE;
  const app = await _electron.launch({ args: [path.join(root, 'apps/desktop/start.cjs'), '--state', local.state, '--user-data-dir=' + path.join(dir, 'profile')], env, chromiumSandbox: true, timeout: 20000 });
  const proc = app.process();
  t.after(async () => { await Promise.race([app.close(), sleep(15000)]); proc.kill(); });
  const shell = await app.firstWindow();
  await shell.locator('[data-slot="bell"]').waitFor();
  const opened = app.waitForEvent('window', { predicate: page => page.url().startsWith('p9://dev/'), timeout: 60000 });
  await shell.keyboard.press('Control+2');
  const dev = await opened;
  await dev.locator('#cause').waitFor({ timeout: 60000 });
  const cause = await dev.locator('#cause').textContent();
  assert.match(cause, /this computer has no systemd user session/);
  assert.match(cause, /loginctl enable-linger/);
  assert.equal(await dev.locator('#install').count(), 0, 'Install would not fix a missing user session');
  await evidence(dev, 'c10-no-user-session');
  console.log('PASS unavailable page: no user session named, with what to do, and no Install button');
});

// D13: the first start after an update says so: the version, one line per change, and the full list's link (the release
// commit). Close closes it and a reload does not bring it back.
test('What is new: after an update the window lists the changes and links the full list', { skip, timeout: 90000 }, async (t) => {
  const local = await daemon(t), directory = await mkdtemp(path.join(os.tmpdir(), 'p9-news-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const profile = path.join(directory, 'profile'), opened = path.join(directory, 'opened');
  const { version } = JSON.parse(await readFile(path.join(root, 'package.json'), 'utf8'));
  await mkdir(profile);
  await writeFile(path.join(profile, 'p9-version.txt'), '0.1.5');
  await writeFile(path.join(directory, 'open'), '#!/bin/sh\necho "$1" > ' + JSON.stringify(opened) + '\n', { mode: 0o755 });
  const env = { ...process.env, P9_OPEN_URL: path.join(directory, 'open') }; delete env.ELECTRON_RUN_AS_NODE;
  const app = await _electron.launch({ args: [path.join(root, 'apps/desktop/start.cjs'), '--state', local.state, '--user-data-dir=' + profile], env, chromiumSandbox: true, timeout: 20000 });
  local.beforeStop(() => closeApp(app)); // before the folder goes: hooks run in registration order
  const page = await app.firstWindow();
  const news = page.locator('[data-slot="whats-new"]');
  await news.waitFor({ timeout: 20000 });
  assert.equal(await news.locator('[data-slot="dialog-title"]').innerText(), 'Updated to ' + version);
  assert.match(await news.innerText(), new RegExp('P9 went from 0\\.1\\.5 to ' + reEsc(version) + '\\. What changed:'));
  const { WHATS_NEW } = await import('../apps/web/src/whats-new.mjs');
  assert.deepEqual(await news.locator('li').allTextContents(), WHATS_NEW.changes);
  await page.evaluate(() => Promise.allSettled(document.getAnimations().filter((a) => a.effect?.getTiming().iterations !== Infinity).map((a) => a.finished)));
  await evidence(page, 'd13-whats-new');
  await news.getByRole('button', { name: 'Full list of changes', exact: true }).click();
  for (const end = Date.now() + 10000; Date.now() < end && !existsSync(opened); await new Promise((resolve) => setTimeout(resolve, 100)));
  assert.equal((await readFile(opened, 'utf8')).trim(), 'https://github.com/JudgeBreddd/p9/releases/tag/v' + version);
  await news.getByRole('button', { name: 'Close', exact: true }).click();
  await news.waitFor({ state: 'detached', timeout: 5000 });
  assert.equal(await readFile(path.join(profile, 'p9-version.txt'), 'utf8'), version);
  await page.reload();
  await page.locator('[data-slot="daemon-status"]').waitFor();
  assert.equal(await page.evaluate(() => window.p9.whatsNew()), null);
});

// The machine menu's live state (threat model row 50, c23 adds): remotes saved here and the last one used are probed over ssh
// as the menu opens, at most once per 30 s each; a ~/.ssh/config host never saved or used is not, and the IPC refuses it.
test('Machine menu probes: saved remotes read P9 running, P9 not running or Unreachable; config-only hosts are not asked', { skip, timeout: 90000 }, async (t) => {
  const local = await daemon(t), remote = await daemon(t), s = await stage(remote);
  const profile = path.join(s.directory, 'profile'), home = path.join(s.directory, 'home');
  await mkdir(profile); await mkdir(path.join(home, '.ssh'), { recursive: true });
  await writeFile(path.join(home, '.ssh', 'config'), 'Host from-config\n  HostName 192.0.2.1\n');
  await writeFile(path.join(profile, 'p9-server.json'), JSON.stringify({ host: null, last: 'no-p9-box', remotes: ['test-host', 'unreachable-box'] }));
  const env = { ...process.env, HOME: home, P9_SSH: s.ssh, XDG_RUNTIME_DIR: s.local }; delete env.ELECTRON_RUN_AS_NODE;
  const app = await _electron.launch({ args: [path.join(root, 'apps/desktop/start.cjs'), '--state', local.state, '--user-data-dir=' + profile], env, chromiumSandbox: true, timeout: 20000 });
  const proc = app.process();
  t.after(async () => { await Promise.race([app.close(), new Promise((resolve) => setTimeout(resolve, 15000))]); proc.kill(); });
  const page = await app.firstWindow();
  await page.locator('[data-slot="daemon-status"]').waitFor({ timeout: 20000 });
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setContentSize(1400, 900));
  const shot = async (name) => { if (process.env.CI !== 'true') console.log('P9_SHOT ' + name + ' ' + (await page.screenshot({ animations: 'disabled' })).toString('base64')); };
  const want = { 'no-p9-box': 'P9 not running', 'test-host': 'P9 running', 'unreachable-box': 'Unreachable' };
  // A config-only host is never checked, so it says nothing (not "Not connected", which read as P9 down there).
  const settled = async () => {
    const row = (h) => page.getByRole('menuitem').filter({ has: page.locator('span.truncate', { hasText: new RegExp('^' + reEsc(h) + '$') }) });
    for (const [h, say] of Object.entries(want)) await row(h).locator('span.text-xs', { hasText: say }).waitFor({ timeout: 15000 });
    assert.equal(await row('from-config').locator('span.text-xs').count(), 0);
  };
  const probes = async () => (await s.calls()).filter((c) => c.argv.includes('ConnectTimeout=4')).map((c) => c.argv.at(-2)).sort();
  await cardsOn(page);
  for (const open of ['first', 'again']) {
    await page.locator('[data-slot="workspace-server"]').click();
    await settled();
    await shot('c23-machine-probe-' + open);
    await page.keyboard.press('Escape');
    await page.locator('[role="menu"]').waitFor({ state: 'detached' });
  }
  // Three probes in all: the second open, within 30 s, used the cached answers; from-config was never asked.
  assert.deepEqual(await probes(), ['no-p9-box', 'test-host', 'unreachable-box']);
  assert.deepEqual(await page.evaluate(() => Promise.all(['from-config', 'somewhere-else', '-oProxyCommand=x'].map((h) => window.p9.remoteState(h).then(() => 'taken', (e) => e.message.includes('ipc-sender-refused'))))), [true, true, true]);
  console.log('PASS machine menu probes');
});

// Review 2 M2: ssh shares a login only through our own real folder; anything else at that path (here a file, as another
// user's folder would be) means ControlPath=none, so no socket there can answer as the server.
test('M2: the control folder is used only when it is our own folder', { skip: process.platform === 'win32' }, async (t) => {
  const run = await mkdtemp(path.join(os.tmpdir(), 'p9-control-')), uid = process.getuid();
  t.after(() => rm(run, { recursive: true, force: true }));
  const options = () => JSON.parse(execFileSync(process.execPath, ['--input-type=module', '-e',
    'import { sshOptions } from "./apps/desktop/remote.mjs"; console.log(JSON.stringify(sshOptions()))'], { cwd: root, env: { ...process.env, XDG_RUNTIME_DIR: run } }));
  const dir = path.join(run, 'p9-ssh-' + uid);
  assert.ok(options().includes('ControlPath=' + dir + '/%C'), 'made and used');
  assert.equal((await stat(dir)).mode & 0o777, 0o700);
  await chmod(dir, 0o755);
  assert.ok(options().includes('ControlPath=' + dir + '/%C'), 'ours, mode put back');
  assert.equal((await stat(dir)).mode & 0o777, 0o700);
  await rm(dir, { recursive: true }); await writeFile(dir, '');
  assert.ok(options().includes('ControlPath=none'), 'not a folder: no sharing');
  console.log('PASS M2: own folder used (0700), a file at that path gives ControlPath=none');
});

// No ssh program on this computer is said as ssh-missing (with how to install it), not as an unreachable
// remote, and is not retried on a timer. A connection that drops on its own is a notification; a disconnect or a quit is not.
test('ssh-missing, and a dropped connection is a notification', { timeout: 10000 }, async () => {
  const runtime = await mkdtemp(path.join(os.tmpdir(), 'p9-nossh-'));
  await assert.rejects(connectServer({ host: 'remote-a', ssh: path.join(runtime, 'no-such-ssh'), runtime }), { message: 'ssh-missing' });
  // In the window: the next test (Before F10 and O12; these were text checks of main.mjs and controller.mjs).
  const shell = await readFile(path.join(root, 'apps/web/src/daemon-label.mjs'), 'utf8'); // the words both status bars share
  assert.match(shell, /'ssh-missing': 'This computer has no ssh program[^']*Try again\.'/);
  await rm(runtime, { recursive: true, force: true });
  console.log('PASS ssh-missing: a missing ssh program names itself; drops notify');
});

// The same in the real app. No ssh program is not tried again on a timer: an ssh that appears later runs only on Try again.
// A tunnel that drops and comes back at once says nothing (D20); one still down 30 s later is an alert, kept in the
// Notification Center. The test shortens main's 30 s timer to 8 s (the delay main asks for is checked).
test('Server mode in the window: ssh-missing waits for Try again; a blip is quiet, a drop still down is an alert', { skip, timeout: 180000 }, async (t) => {
  const local = await daemon(t), remote = await daemon(t), s = await stage(remote);
  const profile = path.join(s.directory, 'profile'), ssh = path.join(s.directory, 'ssh-later'), down = path.join(s.directory, 'down'), q = (v) => "'" + v + "'";
  await mkdir(profile);
  await writeFile(path.join(profile, 'p9-server.json'), JSON.stringify({ host: 'test-host' }));
  const env = { ...process.env, P9_SSH: ssh, XDG_RUNTIME_DIR: s.local }; delete env.ELECTRON_RUN_AS_NODE;
  const app = await _electron.launch({ args: [path.join(root, 'apps/desktop/start.cjs'), '--state', local.state, '--user-data-dir=' + profile], env, chromiumSandbox: true, timeout: 20000 });
  const proc = app.process();
  t.after(async () => { await Promise.race([app.close(), new Promise((resolve) => setTimeout(resolve, 15000))]); proc.kill(); });
  const page = await app.firstWindow();
  await page.locator('[data-slot="daemon-status"]').waitFor();
  const until = async (what, ok, ms = 20000) => {
    let last;
    for (const end = Date.now() + ms; Date.now() < end; await new Promise((resolve) => setTimeout(resolve, 250))) if (ok(last = await what().catch((error) => error.message))) return last;
    assert.fail(JSON.stringify(last));
  };
  const status = () => page.evaluate(() => window.p9.getStatus());
  await until(status, (u) => u?.error === 'ssh-missing');
  await writeFile(ssh, '#!/bin/sh\n[ -e ' + q(down) + ' ] && exit 255\nexec ' + q(s.ssh) + ' "$@"\n');
  await chmod(ssh, 0o755);
  await new Promise((resolve) => setTimeout(resolve, 31000)); // timed retries double up to 30 s apart, so one would run in any 31 s
  assert.deepEqual(await s.calls(), [], 'no timed retry');
  await switchServer(page, 'test-host'); // Try again (the window reloads onto the remote)
  await page.locator('[data-slot="bell"]').waitFor({ timeout: 20000 });
  await until(status, (u) => u?.status === 'ok');
  const drops = async () => {
    await page.keyboard.press('Control+Shift+N');
    const center = page.locator('[data-slot="notification-center"]');
    await center.waitFor({ timeout: 5000 });
    // Each row's text, and whether its level says bad.
    const said = await center.locator('[data-slot="center-notice"]', { hasText: 'Lost the connection to test-host' }).evaluateAll((rows) => rows.map((row) => [row.innerText, row.dataset.level === 'bad']));
    await page.keyboard.press('Escape');
    await center.waitFor({ state: 'detached' });
    return said;
  };
  // main's dropped events to the window, counted (the window reloads on a switch; its webContents stays).
  await app.evaluate(({ BrowserWindow }) => {
    const wc = BrowserWindow.getAllWindows()[0].webContents, send = wc.send.bind(wc);
    globalThis.__dropped = 0; wc.send = (channel, u, ...rest) => { if (channel === 'p9:server-update' && u?.phase === 'dropped') globalThis.__dropped++; return send(channel, u, ...rest); };
  });
  await app.evaluate(() => { const set = globalThis.setTimeout; globalThis.__asked = 0; globalThis.setTimeout = (f, ms, ...a) => { if (ms === 30000) { globalThis.__asked++; ms = 8000; } return set(f, ms, ...a); }; });
  const tunnel = async () => (await s.calls()).findLast((c) => c.argv.includes('-L')).pid;
  // A blip: the tunnel ends and the next one connects at once. Nothing is said, also after the 30 s.
  const first = await tunnel();
  process.kill(first, 'SIGTERM');
  await until(async () => [await tunnel(), (await status()).status], ([pid, up]) => pid !== first && up === 'ok');
  assert.equal(await app.evaluate(() => globalThis.__asked), 1, 'a drop waits 30 s before it says anything');
  await new Promise((resolve) => setTimeout(resolve, 9000));
  assert.deepEqual(await drops(), [], 'a blip says nothing');
  // Down for good: ssh cannot reach it any more. After the 30 s it is an alert.
  await writeFile(down, '');
  process.kill(await tunnel(), 'SIGTERM');
  const said = await until(drops, (d) => d?.length === 1);
  assert.ok(said[0][0].includes('Lost the connection to test-host for 30 seconds. P9 keeps trying to connect again.') && said[0][1], JSON.stringify(said));
  // Back up, down again, and a switch to This computer before the 30 s: that drop is not told (the switch starts a new attempt).
  await rm(down);
  await until(status, (u) => u?.status === 'ok', 40000);
  await writeFile(down, '');
  process.kill(await tunnel(), 'SIGTERM');
  await until(status, (u) => u?.status !== 'ok');
  await switchServer(page, null);
  await new Promise((resolve) => setTimeout(resolve, 9000));
  assert.equal(await app.evaluate(() => globalThis.__dropped), 1, 'one dropped event for the drop, none later, none after the switch');
  console.log('PASS drop in the window: ssh-missing waits for Try again; a blip is quiet, a drop still down is an alert');
});

// O250: the editor keeps its place. Files open and a folder expanded in the server's Dev Focus are still there after time in
// Chat focus, after going to This computer and back to the remote (not closed), after P9 there restarts (an update, an idle
// stop), and after P9 here restarts: the workbench keeps them per workspace, and the workspace is the same each time.
// O258: the same for this computer's own editor through a restart of P9 here.
test('O250 Dev Focus on a remote keeps its open files and file tree through Chat focus, This computer and back, and restarts; O258 on this computer too', { skip, timeout: 540000 }, async (t) => {
  const editor = await editorFor();
  if (!editor) return t.skip('needs the editor server (P9_EDITOR_HOST, or the fixtures reh.tar.gz)');
  const remote = await editorDaemon(t, editor), local = await editorDaemon(t, editor), s = await stage(remote); // O258 opens Dev here too: the local daemon needs the user bus
  const profile = path.join(s.directory, 'profile');
  await mkdir(profile); await mkdir(path.join(remote.workspace, 'sub'));
  await writeFile(path.join(profile, 'p9-server.json'), JSON.stringify({ host: 'test-host', remotes: ['test-host'] }));
  for (const name of ['a.txt', 'b.txt', 'sub/inner.txt']) await writeFile(path.join(remote.workspace, name), name + '\n');
  // PATH: this computer's editor (O258) starts through the same systemd-run as the remote's (a stand-in in the dev space).
  const env = { ...process.env, PATH: editor.path, P9_SSH: s.ssh, XDG_RUNTIME_DIR: s.local, HOME: s.directory, P9_EDITOR_HOST: editor.host };
  delete env.ELECTRON_RUN_AS_NODE;
  // The desktop's runtime folder is the stand-in ssh's (s.local), where systemd-run --user looks for the user manager first:
  // this computer's editor (O258) finds the real bus and manager there through links (CI; a desktop login has its own).
  const runtime = userBus().XDG_RUNTIME_DIR;
  for (const name of ['bus', 'systemd']) if (runtime && existsSync(path.join(runtime, name))) await symlink(path.join(runtime, name), path.join(s.local, name));
  let app, shell;
  // The port the remote's name picks is taken by something else at the first open, then freed: the restart below still
  // opens on the port the editor first got (review: a fallback port given back at the next start lost the place).
  const holder = createServer().listen(20000 + createHash('sha256').update('test-host').digest().readUInt16BE(0) % 12000, '127.0.0.1');
  await once(holder, 'listening');
  t.after(() => holder.close());
  // on: the machine P9 opens on, '' for this computer.
  const launch = async (on = 'test-host') => {
    app = await _electron.launch({ args: [path.join(root, 'apps/desktop/start.cjs'), '--state', local.state, '--user-data-dir=' + profile], env, chromiumSandbox: true, timeout: 20000 });
    const mine = app, proc = app.process();
    t.after(async () => { await Promise.race([mine.close(), sleep(15000)]); proc.kill(); });
    shell = await app.firstWindow();
    // Connected, not the badge: a window that asked while the tunnel came up reloads once it answers, and eats a key pressed before.
    if (on) await shell.locator('[data-slot="daemon-status"]', { hasText: 'Connected to ' + on }).waitFor({ timeout: 30000 });
    else await shell.locator('[data-slot="bell"]').waitFor({ timeout: 30000 });
  };
  const badge = (host) => shell.locator('[data-slot="daemon-status"]', { hasText: host ? 'Connected to ' + host : 'Daemon connected' }).waitFor({ timeout: 30000 });
  // Dev Focus shown, on the remote's editor (or this computer's, '') and ready (not the page it replaces, nor the unavailable page).
  const devFocus = async (want = 'test-host') => {
    await shell.keyboard.press('Control+2');
    for (let i = 0; ; i++) {
      const dev = app.windows().find(page => page.url().startsWith('p9://dev/'));
      const on = await dev?.evaluate(async () => window.devFocusReady ? (await window.p9dev.config()).server ?? '' : null).catch(() => null);
      if (on === want) return dev;
      if (i === 240) assert.fail('Dev Focus did not open on ' + (want || 'this computer') + ': ' + await dev?.locator('#cause').textContent().catch(() => ''));
      await sleep(500);
    }
  };
  const openSome = d => d.evaluate(async () => {
    const { v, open, root } = window.devFocus;
    await open('a.txt'); await open('b.txt');
    await v.commands.executeCommand('workbench.view.explorer');
    await v.commands.executeCommand('revealInExplorer', v.Uri.joinPath(v.Uri.parse(root.toString()), 'sub', 'inner.txt'));
  });
  // What the editor shows: its tabs, and the file tree's rows (inner.txt only while sub is expanded).
  const place = d => d.evaluate(() => ({ tabs: window.devFocus.v.window.tabGroups.all.flatMap(g => g.tabs.map(tab => tab.label)).sort(),
    tree: [...document.querySelectorAll('.explorer-folders-view .monaco-list-row')].map(row => row.textContent.trim()).filter(Boolean) }));
  const want = { tabs: ['a.txt', 'b.txt'], tree: ['a.txt', 'b.txt', 'note.txt', 'sub', 'inner.txt'] };
  const kept = async (d, what) => {
    let got;
    for (let i = 0; i < 60; i++) { got = await place(d).catch(() => null); if (got && want.tabs.every(x => got.tabs.includes(x)) && want.tree.every(x => got.tree.includes(x))) return; await sleep(500); }
    assert.fail(what + ': the editor lost its place, it shows ' + JSON.stringify(got));
  };
  await launch();
  let dev = await devFocus();
  await openSome(dev);
  await kept(dev, 'before');
  const first = (await dev.evaluate(() => window.p9dev.config())).port;
  assert.notEqual(first, holder.address().port, 'the taken port is passed over');
  holder.close();
  // Chat focus for a while, then back.
  await shell.keyboard.press('Control+1');
  await sleep(10000);
  await kept(dev = await devFocus(), 'after Chat focus');
  // This computer, then the remote again (it was left running, not closed).
  await shell.keyboard.press('Control+1');
  await cardsOn(shell);
  await shell.locator('[data-slot="workspace-server"]').click();
  await shell.locator('[data-slot="server-row"]').first().click();
  await badge();
  await cardsOn(shell);
  await shell.locator('[data-slot="workspace-server"]').click();
  await shell.locator('[data-slot="server-row"]', { hasText: 'test-host' }).click();
  await badge('test-host');
  await kept(dev = await devFocus(), 'after This computer and back');
  // P9 there restarts while Chat focus is shown (its stop ends the editor); back in Dev Focus the page loads onto the new editor.
  const port = (await dev.evaluate(() => window.p9dev.config())).port;
  await shell.keyboard.press('Control+1');
  remote.child.kill('SIGTERM');
  await once(remote.child, 'exit');
  const second = await restart(t, remote, 'state-2');
  await rm(path.join(s.server, 'p9-foundation'), { recursive: true, force: true });
  await symlink(second.state, path.join(s.server, 'p9-foundation'));
  const fresh = app.waitForEvent('window', { predicate: page => page.url().startsWith('p9://dev/'), timeout: 120000 });
  await devFocus(); // shown again: it asks P9 there for its editor, and a new one loads a new page
  dev = await fresh;
  await dev.waitForFunction(() => window.devFocusReady || document.querySelector('#cause')?.textContent, null, { timeout: 120000 });
  await kept(dev, 'after P9 on the remote restarted');
  // P9 here restarts (an install, a reboot).
  await app.close();
  await launch();
  dev = await devFocus();
  const now = (await dev.evaluate(() => window.p9dev.config())).port;
  await kept(dev, 'after P9 here restarted (editor port ' + port + ', now ' + now + ')');
  assert.equal(now, first, 'the editor port the remote first got, though the one its name picks is free now');
  // O258: this computer's editor, on its own port picked the same way (from '', its fixed name), taken at the first start
  // and freed, as above: P9 here restarts, and the editor opens on the port it first got, with its place.
  await mkdir(path.join(local.workspace, 'sub'));
  for (const name of ['a.txt', 'b.txt', 'sub/inner.txt']) await writeFile(path.join(local.workspace, name), name + '\n');
  const here = createServer().listen(20000 + createHash('sha256').update('').digest().readUInt16BE(0) % 12000, '127.0.0.1');
  await once(here, 'listening');
  t.after(() => here.close());
  await shell.keyboard.press('Control+1');
  await cardsOn(shell);
  await shell.locator('[data-slot="workspace-server"]').click();
  await shell.locator('[data-slot="server-row"]').first().click();
  await badge();
  dev = await devFocus('');
  await openSome(dev);
  await kept(dev, 'this computer, before');
  const mine = (await dev.evaluate(() => window.p9dev.config())).port;
  assert.notEqual(mine, here.address().port, 'the taken port is passed over');
  assert.notEqual(mine, first, 'not the remote\'s kept port');
  here.close();
  // Quit 1 s after the open (the open files are saved 100 ms after they change, then written): no shutdown code is involved.
  await sleep(1000);
  await app.close();
  await launch('');
  dev = await devFocus('');
  const again = (await dev.evaluate(() => window.p9dev.config())).port;
  await kept(dev, 'this computer, after P9 here restarted (editor port ' + mine + ', now ' + again + ')');
  assert.equal(again, mine, 'the editor port this computer first got, though the one its name picks is free now');
  console.log('PASS O250 and O258: the editor keeps its place on the remote and on this computer, editor ports ' + first + ' and ' + mine);
});
