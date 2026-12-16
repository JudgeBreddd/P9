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
import { daemon, restart, http, authenticated, root, openFiles, shellReady, userBus } from './helpers.mjs';
import { execFile, execFileSync } from 'node:child_process';
import { DatabaseSync } from 'node:sqlite';
import { createHash, randomUUID } from 'node:crypto';
import { createReadStream, existsSync } from 'node:fs';
import { createServer, request } from 'node:http';
import { connectServer, forwardPath, restartServer, sshHosts, sweepAsks, READ, REREAD } from '../apps/desktop/remote.mjs';
import { askPreview, previewProxy, previewSock } from '../apps/server/preview-sock.mjs';
import net from 'node:net';
import { daemonRequest } from '../scripts/teh.mjs';
import { failureWords } from '../apps/desktop/server-update.mjs';
import { EDITOR_COMMIT, EDITOR_DOWNLOADS } from '../apps/desktop/editor-host.mjs';
import { editorFor } from './editor-fixture.mjs';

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
// connection only to a saved macro's exact preview host and port; the desktop's SOCKS5 proxy (set on the preview's own
// session) carries that one address there and listens on nothing saved.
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
test('Server mode macro preview: pv.sock is 0600 and joins only a saved host and port; the proxy carries only its address, only for this user, and its close cuts every connection', { skip: linuxOnly, timeout: 60000 }, async (t) => {
  const instance = await daemon(t), s = await stage(instance);
  let pageCut;
  const cut = new Promise(resolve => { pageCut = resolve; });
  const big = 8 << 20;
  const page = createServer((req, res) => { if (req.url === '/big') return res.end(Buffer.alloc(big, 97)); if (req.url !== '/hold') return res.end('page ' + req.url + ' ' + req.headers.host); req.socket.once('close', pageCut); res.write('held'); });
  await new Promise(resolve => page.listen(0, '127.0.0.1', resolve));
  t.after(() => { page.closeAllConnections(); page.close(); });
  const port = page.address().port, call = macroCall(instance);
  const project = (await call('/projects', 'POST', { name: 'Site', work: { kind: 'p9' } })).body.project.id;
  assert.equal(await mode(path.join(instance.state, 'pv.sock')), 0o600, 'pv.sock is not owner-only');
  const server = await connectServer({ host: 'test-host', ssh: s.ssh, runtime: s.local });
  t.after(() => server.close());
  const sock = forwardPath(server.state, 'pv');
  assert.equal(await askPreview(sock, '127.0.0.1', port), 'refused', 'a port before any macro names it');
  const put = await call(`/projects/${project}/macros/${randomUUID()}`, 'PUT', { name: 'Serve', kind: 'command', command: 'true', url: `http://127.0.0.1:${port}/app` });
  assert.equal(put.status, 200, JSON.stringify(put.body));
  assert.equal(await askPreview(sock, '127.0.0.1', port), 'ok');
  // The exact pair. The same port on the other loopback or under localhost is not that macro's; nor is port 0.
  for (const [host, p] of [['::1', port], ['localhost', port], ['127.0.0.1', port === 65535 ? 1 : port + 1], ['127.0.0.1', 0]])
    assert.equal(await askPreview(sock, host, p), 'refused', host + ' ' + p);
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
  console.log('PASS remote preview: 0600, the exact pair, the proxy\'s own address and user, close cuts carried connections, split handshake');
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
    res.setHeader('content-type', 'text/html'); res.end('<title>Shop</title><h1>Shop ' + req.url + '</h1>');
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
  const id = (await call('/chat', 'POST', { provider: 'claude', project })).body.conversation;
  const profile = path.join(s.directory, 'profile');
  await mkdir(profile);
  await writeFile(path.join(profile, 'p9-server.json'), JSON.stringify({ host: 'test-host' }));
  const env = { ...process.env, P9_SSH: s.ssh, XDG_RUNTIME_DIR: s.local }; delete env.ELECTRON_RUN_AS_NODE;
  const app = await _electron.launch({ args: [path.join(root, 'apps/desktop/start.cjs'), '--state', local.state, '--user-data-dir=' + profile], env, chromiumSandbox: true, timeout: 20000 });
  const proc = app.process();
  t.after(async () => { await Promise.race([app.close(), new Promise(resolve => setTimeout(resolve, 15000))]); proc.kill(); });
  const page = await app.firstWindow();
  await page.locator('#daemonStatus', { hasText: 'Connected to test-host' }).waitFor({ timeout: 30000 });
  await page.addStyleTag({ content: '#toasts{display:none!important}' }); // the setup toast would cover the line in the shot
  const size = (w, h) => app.evaluate(({ BrowserWindow }, [w, h]) => { const b = BrowserWindow.getAllWindows()[0]; b.setMinimumSize(360, 500); b.setContentSize(w, h); }, [w, h]);
  await size(1400, 900);
  const view = () => app.evaluate(({ BrowserWindow }, o) => BrowserWindow.getAllWindows()[0].contentView.children.find(c => c.webContents?.getURL().startsWith(o))?.webContents.getURL() ?? null, url);
  const until = async (fn, what, ms = 15000) => { for (const end = Date.now() + ms; ; await new Promise(r => setTimeout(r, 100))) { const v = await fn(); if (v) return v; if (Date.now() > end) assert.fail(what); } };
  // A close while an open still waits on the server lands at once, and the server never joins the page.
  let gate = hold();
  const before = joins, opening = page.evaluate(u => window.p9.preview({ visible: true, url: u, x: 0, y: 0, width: 300, height: 300 }), url);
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
  const card = page.locator('.pane[data-id="' + id + '"] > .pcard');
  await card.locator('[data-pc-menu]').click({ timeout: 30000 });
  await page.locator(`.lp-menu.pc-menu [data-pc-preview="${macro}"]`).click();
  await until(async () => (await view()) === url, 'the saved address did not load as itself');
  const inView = (u, js) => app.evaluate(({ webContents }, [u, js]) => webContents.getAllWebContents().find(w => w.getURL().startsWith(u)).executeJavaScript(js, true), [u, js]);
  await until(async () => (await inView(url, 'document.body.innerText')).includes('Shop /'), 'the view showed this computer\'s port, not the server\'s page');
  assert.ok(hosts.length && hosts.every(h => h === 'localhost:' + saved), JSON.stringify(hosts));
  await new Promise(resolve => taken.close(resolve));
  // Nothing listens on the saved address here while the preview is open, so a browser there reaches nothing.
  await assert.rejects(fetch(url), 'the saved address answered on this computer while the preview was open');
  assert.equal(await page.locator('#side .pv-note').isVisible(), false);
  await size(390, 844);
  await page.waitForFunction(() => innerWidth === 390, null, { timeout: 10000 });
  await page.waitForTimeout(400);
  if (process.env.CI !== 'true') console.log('P9_SHOT macro-preview-remote-phone ' + (await page.screenshot()).toString('base64'));
  await size(1400, 900);
  await page.waitForFunction(() => innerWidth === 1400, null, { timeout: 10000 });
  await app.evaluate(({ webContents }, u) => webContents.getAllWebContents().find(w => w.getURL().startsWith(u)).executeJavaScript('location.href = "/go"; 1'), url);
  await until(async () => (await view()) === url + 'landed', 'an absolute redirect back to the saved address was blocked');
  // A port-less address (port 80) opens as itself; nothing here listens on 80. Its server is not up yet (as with
  // Open preview on run): the view asks again until it is.
  target = await freePort();
  await page.evaluate(() => window.p9.preview({ visible: true, url: 'http://localhost/', x: 0, y: 0, width: 300, height: 300 }));
  await page.waitForTimeout(1500);
  target = 0;
  await until(async () => (await inView('http://localhost/', 'document.body.innerText').catch(() => '')).includes('Shop /'), 'http://localhost/ did not open');
  assert.equal(hosts.at(-1), 'localhost');
  // A reload of the window while a Reload still waits on the server's address check: no view once the check answers.
  gate = hold();
  await page.locator('#side [data-pv-reload]').click();
  await gate.inside;
  await page.reload();
  gate.release();
  await page.waitForTimeout(2000);
  assert.equal(await view(), null, 'a view opened after the window reloaded');
  // An open the old page asks for while it unloads (its redraws still run until the new page commits): no view either.
  gate = hold();
  await page.evaluate(u => addEventListener('pagehide', () => { window.p9.preview({ visible: true, url: u, x: 0, y: 0, width: 300, height: 300 }); }), url);
  await page.reload();
  gate.release();
  await page.waitForTimeout(2000);
  assert.equal(await view(), null, 'an open the unloading page asked for opened a view');
  // A machine switch while a Reload still waits on the server's address check: once the check answers, no view opens.
  await page.locator('#daemonStatus', { hasText: 'Connected to test-host' }).waitFor({ timeout: 30000 });
  await page.evaluate(u => window.p9.preview({ visible: true, url: u, x: 0, y: 0, width: 300, height: 300 }), url);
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

test('Server mode: a start removes askpass files left over an hour by a stopped window, and nothing else', async (t) => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'p9-sweep-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const old = ['ask-0a1b', 'ask-0a1b.js', 'ask-0a1b.cmd', 'ask-22cc.log'], fresh = ['ask-3d4e', 'ask-3d4e.js'], other = ['ctl-host', 'ask-notes.txt'];
  for (const name of [...old, ...fresh, ...other]) await writeFile(path.join(dir, name), '');
  const hours = (n) => new Date(Date.now() - n * 3600_000);
  for (const name of [...old, ...other]) await utimes(path.join(dir, name), hours(2), hours(2));
  assert.deepEqual((await sweepAsks(dir)).sort(), [...old].sort());
  assert.deepEqual((await readdir(dir)).sort(), [...fresh, ...other].sort(), 'a fresh ask or a file not P9\'s was removed');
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
  await page.locator('#rChat').waitFor();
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
  await page.locator('#serverBadge', { hasText: 'Remote · test-host' }).waitFor();
  // The files panel has no Send files to remote in Remote mode: the files are the remote's already.
  await page.setViewportSize({ width: 1280, height: 800 });
  await openFiles(page);
  await page.locator('#tree').waitFor({ state: 'visible', timeout: 20000 });
  await page.waitForTimeout(1500);
  if (process.env.CI !== 'true') console.log('P9_SHOT remote-files ' + (await page.screenshot()).toString('base64'));
  assert.equal(await page.locator('#xferBtn').isVisible(), false, 'no Send files to remote in Remote mode');
  // This computer's service is not touched from Server mode, and the IPC takes only a host name ssh cannot read as an option.
  assert.deepEqual(await page.evaluate(async () => [await window.p9.repairService(), await window.p9.workspaceChange(), await window.p9.pickFolder(),
    await window.p9.server('-oProxyCommand=x').then(() => 'taken', e => e.message.includes('ipc-sender-refused')),
    await window.p9.pickVault()]),
  [{ error: 'server-mode-local-only' }, { error: 'server-mode-local-only' }, { remote: true }, true,
    { status: 409, body: { error: 'server-mode-local-only' } }]);
  // U4: New chat's Choose folder... opens a folder dialog over the remote's own folders (before, no
  // window opened; a plain file picker beats clicking ".."). With File protection on it walks the workspace
  // and says why it cannot go higher; a click selects, a double click opens, a breadcrumb goes back.
  await mkdir(path.join(remote.workspace, 'proj', 'sub'), { recursive: true });
  const dlg = page.locator('#folderDlg'), row = name => dlg.locator('#folderList [data-fdir]', { hasText: new RegExp('^' + name + '$') });
  const choose = async () => { if (!await page.locator('.pane [data-chat-folder]').isVisible()) await page.click('#newBtn'); await page.locator('.pane [data-chat-folder]').click(); };
  await choose();
  await dlg.locator('#folderWhy', { hasText: 'agent lock or File protection is on' }).waitFor({ timeout: 10000 });
  assert.equal(await dlg.locator('#folderUp').isDisabled(), true, 'the workspace top: Up is off, and the dialog says why');
  await row('proj').dblclick({ timeout: 10000 });
  await row('sub').click({ timeout: 10000 });
  assert.equal(await row('sub').getAttribute('aria-selected'), 'true', 'one click selects, it does not open');
  await dlg.locator('#folderAt', { hasText: 'Start in: proj/sub' }).waitFor({ timeout: 5000 });
  if (process.env.CI !== 'true') console.log('P9_SHOT remote-folder ' + (await page.screenshot()).toString('base64'));
  await row('sub').dblclick();
  await dlg.locator('#folderCrumbs [aria-current]', { hasText: /^sub$/ }).waitFor({ timeout: 10000 });
  assert.deepEqual(await dlg.locator('#folderCrumbs button').allTextContents(), ['Workspace', 'proj', 'sub']);
  // A breadcrumb goes back up; Up goes one folder up.
  await dlg.locator('#folderCrumbs button', { hasText: /^Workspace$/ }).click();
  await row('proj').waitFor({ timeout: 10000 });
  await row('proj').dblclick(); await row('sub').waitFor({ timeout: 10000 });
  await dlg.locator('#folderUp').click();
  await row('proj').waitFor({ timeout: 10000 });
  await row('proj').dblclick(); await row('sub').waitFor({ timeout: 10000 });
  await dlg.locator('button[value="yes"]').click();
  await page.locator('.pane [data-chat-folder]').filter({ hasText: path.join(remote.workspace, 'proj') }).waitFor({ timeout: 10000 });
  // Cancel keeps the folder picked before.
  await choose();
  await row('proj').dblclick({ timeout: 10000 }); await row('sub').click({ timeout: 10000 });
  await dlg.locator('button[value="no"]').click();
  await dlg.waitFor({ state: 'hidden', timeout: 5000 });
  assert.match(await page.locator('.pane [data-chat-folder]').innerText(), /proj/, 'Cancel changes nothing');
  // In Unrestricted mode the walk starts at the workspace's full path and goes up past it (a picker
  // that clicks in and out of folders); a folder outside it goes as its full path.
  await http({ socketPath: path.join(remote.state, 'daemon.sock'), route: '/file-protection', method: 'POST',
    headers: { ...authenticated(remote.credentials), 'content-type': 'application/json' }, body: JSON.stringify({ on: false }) });
  await mkdir(path.join(path.dirname(remote.workspace), 'outside-ws'), { recursive: true });
  await choose();
  await dlg.locator('#folderCrumbs [aria-current]', { hasText: new RegExp('^' + path.basename(remote.workspace) + '$') }).waitFor({ timeout: 10000 });
  assert.equal(await dlg.locator('#folderWhy').isVisible(), false, 'no limit to explain');
  const top = await dlg.locator('#folderPath').inputValue();
  await dlg.locator('#folderUp').click();
  await row('outside-ws').click({ timeout: 10000 });
  if (process.env.CI !== 'true') console.log('P9_SHOT remote-folder-loose ' + (await page.screenshot()).toString('base64'));
  await row('outside-ws').dblclick();
  await page.waitForFunction(top => document.querySelector('#folderPath').value === top.replace(/[^/]+$/, 'outside-ws'), top, { timeout: 10000 });
  // Typed path: Enter goes there (trailing slash dropped); a missing folder stays put and says why; "/" is a breadcrumb.
  await dlg.locator('#folderPath').fill(path.join(remote.workspace, 'proj') + '/');
  await dlg.locator('#folderPath').press('Enter');
  await row('sub').waitFor({ timeout: 10000 });
  await dlg.locator('#folderPath').fill(path.join(remote.workspace, 'missing'));
  await dlg.locator('#folderPath').press('Enter');
  await dlg.locator('#folderWhy', { hasText: 'There is no folder at' }).waitFor({ timeout: 10000 });
  assert.equal(await row('sub').isVisible(), true, 'a refused folder leaves the list where it was');
  await dlg.locator('#folderCrumbs button', { hasText: /^\/$/ }).click();
  await page.waitForFunction(() => document.querySelector('#folderPath').value === '/', null, { timeout: 10000 });
  assert.equal(await dlg.locator('#folderUp').isDisabled(), true, '"/" has no parent');
  await dlg.locator('#folderPath').fill(path.join(path.dirname(remote.workspace), 'outside-ws'));
  await dlg.locator('#folderPath').press('Enter');
  await dlg.locator('#folderCrumbs [aria-current]', { hasText: /^outside-ws$/ }).waitFor({ timeout: 10000 });
  await dlg.locator('button[value="yes"]').click();
  await page.locator('.pane [data-chat-folder]').filter({ hasText: 'outside-ws' }).waitFor({ timeout: 10000 });
  await page.keyboard.press('Escape');
  // The badge's menu says the remote in use is connected; This computer switches to Local: the window reloads onto this
  // computer's daemon and the forward closes.
  await page.locator('#serverBadge').click();
  await page.locator('#serverPop [data-server-go="test-host"] .muted', { hasText: 'Connected' }).waitFor({ timeout: 10000 });
  await page.locator('#serverPop [data-server-go=""]').click();
  await page.locator('#serverBadge', { hasText: 'Local' }).waitFor();
  await status({ status: 'ok' });
  assert.equal(await page.evaluate(() => window.p9.agents.local), true, 'back on this computer: local');
  assert.ok(await gone(forward));
  assert.deepEqual(JSON.parse(await readFile(path.join(profile, 'p9-server.json'), 'utf8')), { host: null, last: 'test-host', remotes: [], keep: {}, noKey: [], agents: {}, devPorts: {} });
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
  await page.locator('#rChat').waitFor({ timeout: 20000 });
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
  const line = (text) => page.locator('#keepNote:not([hidden]) #keepText', { hasText: text }).waitFor({ timeout: 15000 });
  // The question, once: Temporary without Do not ask again stores nothing. No password login, so no key checkbox.
  await page.locator('#keepDlg[open]').waitFor({ timeout: 15000 });
  assert.equal(await page.locator('#keepT').textContent(), 'How should P9 run on test-host?');
  assert.deepEqual(await page.locator('#keepDlg .dlg-foot button:visible').allTextContents(), ['Temporary', 'Always on']);
  assert.deepEqual(await page.locator('#keepDlg dt').allTextContents(), ['Temporary', 'Always on']);
  assert.equal(await page.locator('#keepKeyRow').isVisible(), false, 'no key checkbox without a password login');
  await shot('c34-keep-modal-event-horizon-prime', page.locator('#keepDlg'));
  await set({ background: true, ask: true });
  await page.locator('#keepDlg button[value="no"]').click();
  for (const end = Date.now() + 5000; Date.now() < end && !(await calls()).length;) await page.waitForTimeout(100);
  assert.deepEqual(await calls(), [['keep', false, false]]);
  // Background mode: the line says P9 there is temporary, with Make it always on; the question is not asked again this run.
  await line('P9 on test-host is temporary: it stops when you disconnect');
  assert.equal(await page.locator('#keepBtn').textContent(), 'Make it always on');
  await shot('c34-keep-line-event-horizon-prime', page.locator('.statusbar'));
  await set({ background: true, ask: false, keeping: { action: 'keep', phase: 'refused', command } });
  await page.locator('#keepBtn').click();
  await line('Always on for test-host needs an admin password');
  assert.equal((await calls()).at(-1).join(), 'keep,true,false');
  assert.equal(await page.locator('#keepDlg').evaluate((d) => d.open), false, 'asked once per run');
  // Use admin password: the window names the remote and the exact command; the field is emptied when it closes.
  await page.locator('#keepBtn', { hasText: 'Use admin password' }).click();
  await page.locator('#adminDlg[open]').waitFor();
  assert.equal(await page.locator('#adminCmd').textContent(), command);
  assert.equal(await page.locator('#adminL').textContent(), 'Admin password for your account on test-host');
  // The confirming button is the filled one in both windows (a button without a variant draws as plain text).
  assert.deepEqual([await page.locator('#adminOk').getAttribute('data-variant'), await page.locator('#keepDlg button[value="yes"]').getAttribute('data-variant')], ['default', 'default']);
  await page.fill('#adminPw', 'typed here');
  await shot('c34-admin-dlg-event-horizon-prime', page.locator('#adminDlg'));
  await set({ background: false, ask: false, keeping: { action: 'keep', phase: 'ok' } });
  await page.locator('#adminOk').click();
  for (const end = Date.now() + 5000; Date.now() < end && (await calls()).at(-1)[0] !== 'admin';) await page.waitForTimeout(100);
  assert.deepEqual((await calls()).at(-1), ['admin', 'typed here']);
  assert.equal(await page.locator('#adminPw').inputValue(), '');
  await page.locator('#keepNote').waitFor({ state: 'hidden', timeout: 15000 });
  // Settings > Remote: each remote's choice, Stops for the one answered No with Do not ask again.
  const settings = async (theme) => {
    await page.click('#setBtn'); await page.locator('#setDlg[open]').waitFor(); await page.click('[data-set-page="Remote Connect"]');
    assert.equal(await page.locator('[data-remote-keep="small-board"]').inputValue(), 'stop');
    assert.equal(await page.locator('[data-remote-keep="test-host"]').inputValue(), '');
    // O274: one step in the page, not a wait for a node: Settings draws itself again when a late read lands (O47), and a
    // scroll waiting on the old #setRemote failed as no longer in the page.
    await page.evaluate(() => document.getElementById('setRemote').scrollIntoView({ block: 'nearest' }));
    await shot('c34-settings-keep-' + theme, page.locator('#setRemote'));
    await page.keyboard.press('Escape');
  };
  await settings('event-horizon-prime');
  // The same pieces in the light theme.
  await page.click('#themeBtn'); await page.click('[data-theme-pick="daylight"]'); await page.keyboard.press('Escape');
  await set({ background: true, ask: false });
  await line('P9 on test-host is temporary: it stops when you disconnect');
  await shot('c34-keep-line-daylight', page.locator('.statusbar'));
  await set({ background: true, ask: false, keeping: { action: 'keep', phase: 'wrong-password', command } });
  await line('That admin password did not work on test-host');
  await page.locator('#keepBtn').click();
  await page.locator('#adminDlg[open] #adminErr:not([hidden])', { hasText: 'That password did not work.' }).waitFor();
  await shot('c34-admin-dlg-daylight', page.locator('#adminDlg'));
  await page.locator('#adminDlg button[value="cancel"]').click();
  assert.equal((await calls()).filter((c) => c[0] === 'admin').length, 1, 'Cancel sends nothing');
  await page.evaluate(() => document.getElementById('keepDlg').showModal());
  await shot('c34-keep-modal-daylight', page.locator('#keepDlg'));
  await page.keyboard.press('Escape');
  await settings('daylight');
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
  await page.locator('#daemonStatus', { hasText: 'Connected to test-host' }).waitFor({ timeout: 30000 });
  const open = (p, line) => page.evaluate(([p, line]) => window.p9.openInDev(p, line), [p, line]);
  const ws = remote.workspace, focus = () => page.evaluate(() => document.querySelector('.shell').dataset.focus);
  for (const [p, line] of [[path.join(ws, 'proj', 'gone.md'), 1], [path.join(ws, 'proj'), 1], [path.join(ws, 'proj', 'link.md'), 1], ['/etc/hostname', 1], [path.join(ws, 'proj', 'kept.md'), 0], [ws + '/proj/../../x', 1], ['proj/kept.md', 1]])
    assert.deepEqual(await open(p, line), { ok: false }, JSON.stringify([p, line]));
  assert.equal(await focus(), 'chat');
  assert.deepEqual(await open(path.join(ws, 'proj', 'kept.md'), 3), { ok: true, name: 'proj/kept.md', line: 3 });
  // Round 2: a chat in proj reporting ./kept.md; the page joins it as it was written.
  assert.deepEqual(await open(ws + '/proj/./kept.md', 2), { ok: true, name: 'proj/kept.md', line: 2 });
  await page.waitForFunction(() => document.querySelector('.shell').dataset.focus === 'dev', null, { timeout: 10000 });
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
  await page.locator('#daemonStatus', { hasText: 'Connected to test-host' }).waitFor({ timeout: 30000 });
  const hist = page.locator('.hist').filter({ hasText: 'answer 300.' }).first();
  await hist.waitFor({ timeout: 30000 });
  const text = () => hist.evaluate((h) => h.textContent);
  // The newest 200 blocks: question 201 on; nothing before, and Show earlier without a count (the rest is still on the remote).
  assert.match(await text(), /question 201\./);
  assert.doesNotMatch(await text(), /question 200\./);
  assert.equal((await hist.locator('[data-earlier]').textContent()).trim(), 'Show earlier');
  const png = await app.evaluate(async ({ BrowserWindow }) => (await BrowserWindow.getAllWindows()[0].capturePage()).toPNG().toString('base64'));
  if (process.env.CI !== 'true') console.log('P9_SHOT desk-tail ' + png);
  for (let clicks = 0; await hist.locator('[data-earlier]').count(); clicks++) {
    assert.ok(clicks < 5, 'Show earlier reaches the first message');
    const before = (await text()).length;
    await hist.locator('[data-earlier]').click();
    await page.waitForFunction(([n]) => [...document.querySelectorAll('.hist')].some((h) => h.textContent.includes('answer 300.') && h.textContent.length > n), [before], { timeout: 15000 });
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
  const layer = page.locator('dialog#connecting[open]'), progress = page.locator('#connProgress:not([hidden])'), retry = page.locator('#connRetry');
  await layer.waitFor({ timeout: 20000 });
  assert.equal(await page.locator('#connT').textContent(), 'Connecting to test-host');
  // U6: no Install, no Start, no question: the black hole, one plain line and the progress.
  await page.locator('#connStep', { hasText: "Installing the web app's packages" }).waitFor({ timeout: 20000 });
  assert.equal(await page.locator('#connWhy').textContent(), 'Setting up P9 on test-host. The first time takes a few minutes.');
  assert.deepEqual(await page.locator('#connecting button:visible').allTextContents(), ['Use this computer instead'], 'no button but the way out');
  await page.waitForTimeout(1200);
  assert.match(await page.locator('#connTime').textContent(), /^0:0[1-9]$/);
  await evidence(page, 'u6-connecting');
  await page.reload();
  await progress.waitFor({ timeout: 10000 });
  // A failed set-up shows its last lines and Try again, and waits: it is not retried on a timer.
  await page.locator('#connLog:not([hidden])', { hasText: 'no space left on device' }).waitFor({ timeout: 20000 });
  assert.equal(await retry.textContent(), 'Try again'); assert.equal(await retry.isVisible(), true); assert.equal(await retry.isDisabled(), false);
  assert.equal(await progress.count(), 0);
  assert.equal(await page.locator('#connWhy').textContent(), 'Setting up P9 on test-host stopped. Its last lines are below. Press Try again.');
  assert.equal(await page.locator('#toasts .toast').count(), 0, 'no chat setup toast under the connecting screen');
  await evidence(page, 'u6-failed');
  await page.waitForTimeout(3000);
  assert.equal((await readFile(tries, 'utf8')).trim(), '1', 'no second install without Try again');
  await retry.click();
  await page.locator('#connStep', { hasText: 'Ready' }).waitFor({ timeout: 30000 });
  assert.match(await page.locator('#connWhy').textContent(), /^P9 is ready on test-host\. Connecting/);
  assert.equal(await retry.isVisible(), false);
  await evidence(page, 'u6-done');
  assert.ok((await stat(path.join(s.directory, 'sent.tgz'))).size > 1000, 'the source went over ssh');
  // The start came first each time (nothing to start in this home), then the install: two of each, no more.
  const ran = await s.calls(), count = (word) => ran.filter((c) => c.argv.some((a) => a.includes(word))).length;
  assert.deepEqual([count('P9_START'), count('P9_INSTALL')], [2, 2], JSON.stringify(ran.map((c) => c.argv.at(-1)?.slice(0, 40))));
  // P9 starts on the remote: the next try connects, the layer goes, the window is on the remote.
  await symlink(remote.state, path.join(s.server, 'p9-foundation'));
  await page.locator('#serverBadge', { hasText: 'Remote · test-host' }).waitFor({ timeout: 45000 });
  await page.locator('dialog#connecting[open]').waitFor({ state: 'detached', timeout: 45000 });
  assert.equal(await page.locator('dialog#connecting[open]').count(), 0);
  await evidence(page, 'd20-connected');
  console.log('PASS remote connecting: set up on its own, Try again after a failure, then on the remote');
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
  await page.locator('#rChat').waitFor({ timeout: 20000 });
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setContentSize(1400, 900));
  // The one click: Connect in the machine menu.
  await page.locator('#serverBadge').click();
  await page.locator('#serverPop [data-server-go="test-host"]').click();
  await page.locator('#connStep', { hasText: 'Building P9' }).waitFor({ timeout: 30000 });
  assert.equal(await page.locator('#connWhy').textContent(), 'Setting up P9 on test-host. The first time takes a few minutes.');
  await evidence(page, 'u6-fresh-connecting');
  // No other click: the window connects and asks the one question.
  await page.locator('#keepDlg[open]').waitFor({ timeout: 60000 });
  await page.locator('#serverBadge', { hasText: 'Remote · test-host' }).waitFor({ timeout: 15000 });
  assert.equal(await page.locator('#keepT').textContent(), 'How should P9 run on test-host?');
  assert.deepEqual(await page.locator('#keepDlg .dlg-foot button:visible').allTextContents(), ['Temporary', 'Always on']);
  assert.equal(await page.locator('#keepKeyRow').isVisible(), false, 'a key login: no key checkbox');
  await page.waitForTimeout(400);
  await evidence(page, 'u6-keep');
  const ran = await s.calls();
  assert.equal(ran.filter((c) => c.argv.some((a) => a.includes('P9_INSTALL'))).length, 1, 'installed once');
  // U8: a remote not Always on gets the slim P9 into the hidden folder, never ~/p9: the built daemon, not the source.
  const install = ran.find((c) => c.argv.some((a) => a.includes('P9_INSTALL'))).argv.at(-1);
  assert.ok(install.includes('--slim "$d"') && install.includes('d="$s/remote"'), 'the slim install');
  const sent = await new Promise((resolve) => execFile('tar', ['-tzf', path.join(s.directory, 'sent.tgz')], { maxBuffer: 1 << 26 }, (error, out) => resolve(error ? '' : out)));
  const files = sent.split('\n');
  assert.ok(files.includes('agents.json') && files.includes('apps/server/main.mjs'), sent.slice(0, 400));
  assert.ok(!files.some((f) => /^(p9\/|README\.md|AGENTS\.md|apps\/web\/)/.test(f)), 'no source tree');
  assert.ok(ran.every((c) => !c.argv.length || c.argv.includes('StrictHostKeyChecking=accept-new')), 'trust on first use on every ssh');
  // Temporary: the status line says so, with Make it always on.
  await page.locator('#keepDlg button[value="no"]').click();
  await page.locator('#keepNote:not([hidden]) #keepText', { hasText: 'P9 on test-host is temporary: it stops when you disconnect' }).waitFor({ timeout: 15000 });
  assert.equal(await page.locator('#keepBtn').textContent(), 'Make it always on');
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
  await page.locator('#connStep', { hasText: 'Starting P9' }).waitFor({ timeout: 20000 });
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
  await page.locator('#connStep', { hasText: 'Starting P9' }).waitFor({ timeout: 20000 });
  // Disconnect, then Connect to the same machine, before the start in flight has ended.
  await call(() => { void window.p9.serverOff(); void window.p9.server('test-host'); });
  await page.waitForTimeout(9000); // both starts (3 s each) end, and a stop would have come after them
  assert.doesNotMatch(await read(), /stop/, 'stopped by the older Disconnect');
  assert.equal(JSON.parse(await readFile(path.join(profile, 'p9-server.json'), 'utf8')).host, 'test-host', 'on the remote, as last asked');
});

test('O8 FIX1 Connect while that remote\'s stop is still running: the Connect waits for it, then P9 starts there again', { skip, timeout: 90000 }, async (t) => {
  const { page, read, call, until } = await offApp(t, (asked) => '[ "$1" = stop ] && sleep 5\necho "$1" >> ' + asked + '\nexit 0\n');
  await page.locator('#connStep', { hasText: 'Starting P9' }).waitFor({ timeout: 20000 });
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
      await page.locator('#connStep', { hasText: 'Starting P9' }).waitFor({ timeout: 20000 });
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
  await page.locator('#connStep', { hasText: 'Starting P9' }).waitFor({ timeout: 20000 });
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
  const retry = page.locator('#connRetry');
  await page.locator('dialog#connecting[open]').waitFor({ timeout: 20000 });
  await page.locator('#connStep', { hasText: 'Starting P9' }).waitFor({ timeout: 20000 });
  const why = 'Setting up P9 on test-host stopped: P9 started there but did not answer. Press Try again.';
  await page.locator('#connWhy', { hasText: why }).waitFor({ timeout: 100000 });
  assert.equal(await retry.isVisible(), true); assert.equal(await retry.isDisabled(), false);
  assert.equal(await page.locator('#connProgress:not([hidden])').count(), 0, 'no progress line once it stopped');
  await evidence(page, 'u6-start-not-answering');
  const ran = await s.calls(), count = (word) => ran.filter((c) => c.argv.some((a) => a.includes(word))).length;
  assert.deepEqual([count('P9_START'), count('P9_INSTALL')], [1, 0], 'started once, never installed over');
  await retry.click();
  // Try again first waits out connectServer's ready loop on the dead daemon (60 checks, one ssh each: 15 s or more), then the 5 s status poll.
  await page.locator('#connStep', { hasText: 'Starting P9' }).waitFor({ timeout: 60000 });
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
  await page.locator('#rChat').waitFor({ timeout: 20000 });
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setContentSize(1400, 900));
  await page.locator('#serverBadge', { hasText: 'Remote · test-host' }).waitFor({ timeout: 30000 });
  const disconnect = page.locator('#disconnectBtn:not([hidden])');
  await disconnect.waitFor({ timeout: 15000 });
  assert.equal(await disconnect.textContent(), 'Disconnect');
  assert.equal(await disconnect.getAttribute('title'), 'Back to this computer, and turns P9 off on test-host until you connect again or it restarts.');
  // The full P9 there: Mission Control is offered.
  assert.equal(await page.locator('#rMission').isVisible(), true);
  await evidence(page, 'u9-disconnect-remote');
  // The machine menu says it too.
  await page.locator('#serverBadge').click();
  await page.locator('#serverPop #serverDisconnect', { hasText: 'Disconnect and turn off P9 on test-host' }).waitFor({ timeout: 10000 });
  await page.keyboard.press('Escape');
  assert.equal(await readFile(asked, 'utf8').catch(() => ''), '', 'nothing stopped before the press');
  await disconnect.click();
  await page.locator('#serverBadge', { hasText: 'Local' }).waitFor({ timeout: 30000 });
  await page.locator('#disconnectBtn').waitFor({ state: 'hidden', timeout: 15000 });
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
  // Ctrl K offers Mission before slim (the control for the check after it).
  const missionCmds = async () => { await page.keyboard.press('Control+k'); await page.fill('#palIn', 'mission'); const names = await page.locator('#palList li[data-i]').allTextContents(); await page.keyboard.press('Escape'); return names; };
  assert.ok((await missionCmds()).some((n) => n.includes('Mission Control')), 'Ctrl K offers Mission Control on a full P9');
  await page.reload();
  await page.locator('#rChat').waitFor({ timeout: 20000 });
  await page.locator('#keepNote:not([hidden]) #keepText', { hasText: 'P9 on test-host is temporary (no Mission Control): it stops when you disconnect' }).waitFor({ timeout: 15000 });
  await page.locator('#rMission').waitFor({ state: 'hidden', timeout: 10000 });
  assert.equal(await page.locator('#rChat').isVisible(), true);
  assert.equal(await disconnect.getAttribute('title'), 'Back to this computer, and turns P9 off on test-host.', 'O8: Temporary is turned off too');
  // The footer and Ctrl K do not claim Mission Control there.
  await page.locator('#dataNote', { hasText: 'Chat live' }).waitFor({ timeout: 10000 });
  assert.doesNotMatch(await page.locator('#dataNote').textContent(), /Mission/);
  assert.deepEqual(await missionCmds(), [], 'Ctrl K offers no Mission command on the slim P9');
  await evidence(page, 'u8-slim-no-mission');
  // The agents question, in the same window after connecting, when main says it is due (agentsAsk);
  // the boxes go to p9:remote-agents, and the download's phase shows on the status line, Try again when it failed.
  await app.evaluate(({ ipcMain }) => {
    const k = globalThis.slimTest, base = { status: 'ok', mode: 'server', host: 'test-host', background: true, slim: true, ask: false };
    // agentsCan: the catalog's downloadable agents, a stand-in third one (Later) among them; said: the job's short names.
    const agentsCan = [{ id: 'claude', name: 'Claude' }, { id: 'codex', name: 'Codex' }, { id: 'later', name: 'Later' }];
    k.status = { ...base, agentsAsk: [], agentsCan }; k.agents = [];
    ipcMain.removeHandler('p9:get-status'); ipcMain.handle('p9:get-status', () => k.status);
    ipcMain.removeHandler('p9:remote-agents'); ipcMain.handle('p9:remote-agents', (_, names) => { k.agents.push(names); k.status = names ? { ...base, agents: { phase: 'running', names, said: names.map(n => agentsCan.find(a => a.id === n).name) } } : { ...base, agentsAsk: ['claude'], agentsCan }; return { ok: true }; });
  });
  await page.evaluate(() => dispatchEvent(new Event('p9:status-now')));
  await page.locator('#keepDlg[open]').waitFor({ timeout: 10000 });
  assert.equal(await page.locator('#keepT').textContent(), 'Connected to test-host');
  assert.equal(await page.locator('#keepAgentsRow').isVisible(), true);
  // One box per downloadable catalog agent, named as main names it, a third one included; the others are installed by hand.
  assert.deepEqual(await page.locator('#keepAgentList label').allInnerTexts(), ['Claude', 'Codex', 'Later']);
  assert.match(await page.locator('#keepAgentsRow').innerText(), /Other agents have no download: install them on that machine yourself/);
  assert.deepEqual(await page.locator('#keepAgentList input').evaluateAll(b => b.map(x => x.checked)), [false, false, false]);
  assert.deepEqual(await page.locator('#keepDlg .dlg-foot button:visible').allTextContents(), ['Done']);
  await page.locator('#keepAgentList input[data-agent="claude"]').check();
  await evidence(page, 'agents-ask');
  await page.click('#keepDone');
  await page.locator('#keepNote:not([hidden]) #keepText', { hasText: 'Downloading Claude on test-host… the editor and terminal work meanwhile' }).waitFor({ timeout: 10000 });
  assert.deepEqual(await app.evaluate(() => globalThis.slimTest.agents), [['claude']]);
  await app.evaluate(() => { const k = globalThis.slimTest; k.status = { ...k.status, agents: { phase: 'failed', names: ['claude'], said: ['Claude'], error: 'agents-not-fetched' } }; });
  await page.evaluate(() => dispatchEvent(new Event('p9:status-now')));
  await page.locator('#keepNote:not([hidden]) #keepText', { hasText: 'Claude could not be downloaded on test-host (agents-not-fetched)' }).waitFor({ timeout: 10000 });
  assert.equal(await page.locator('#keepBtn').textContent(), 'Try again');
  await page.click('#keepBtn');
  for (const end = Date.now() + 5000; Date.now() < end && (await app.evaluate(() => globalThis.slimTest.agents.length)) < 2;) await page.waitForTimeout(100);
  assert.deepEqual(await app.evaluate(() => globalThis.slimTest.agents), [['claude'], ['claude']]);
  assert.equal(await page.locator('#keepDlg[open]').count(), 0, 'answered: not asked again');
  // The machine menu asks again, at once, with the stored choice ticked; Esc stores nothing.
  await page.locator('#serverBadge').click();
  await page.locator('#serverPop #serverAgents', { hasText: 'AI agents on test-host…' }).click();
  await page.locator('#keepDlg[open]').waitFor({ timeout: 5000 });
  assert.deepEqual(await page.locator('#keepAgentList input').evaluateAll(b => b.map(x => x.checked)), [true, false, false]);
  await page.keyboard.press('Escape');
  await page.locator('#keepDlg').waitFor({ state: 'hidden', timeout: 5000 });
  assert.deepEqual(await app.evaluate(() => globalThis.slimTest.agents), [['claude'], ['claude'], null]);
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
  await page.locator('#rChat').waitFor({ timeout: 20000 });
  await page.click('#setBtn'); await page.locator('#setDlg[open]').waitFor(); await page.click('[data-set-page="Remote Connect"]');
  const listed = () => page.locator('#setRemote li strong').allTextContents();
  assert.deepEqual(await listed(), ['from-config'], 'only the ~/.ssh/config Host, nothing built in');
  await page.fill('#setRemoteName', '-oProxyCommand=x'); await page.locator('#setRemoteAdd button').click();
  await page.locator('#setRemoteErr:not([hidden])').waitFor();
  assert.deepEqual(await listed(), ['from-config']);
  await page.fill('#setRemoteName', 'test-host'); await page.locator('#setRemoteAdd button').click();
  await page.locator('#setRemote li', { hasText: 'test-host' }).locator('text=Added here').waitFor({ timeout: 10000 });
  assert.deepEqual(JSON.parse(await readFile(path.join(profile, 'p9-server.json'), 'utf8')).remotes, ['test-host']);
  // O278: as O274 (the test above): Settings draws itself again when a late read lands; a scroll waiting on the old #setRemote
  // failed as no longer in the page (CI). The scroll is one step inside the page.
  await page.evaluate(() => document.getElementById('setRemote').scrollIntoView({ block: 'nearest' }));
  await evidence(page, 'd3-remote-list');
  await page.locator('[data-remote-remove="test-host"]').click();
  await page.locator('#setRemote li', { hasText: 'test-host' }).waitFor({ state: 'detached', timeout: 10000 });
  assert.deepEqual(JSON.parse(await readFile(path.join(profile, 'p9-server.json'), 'utf8')).remotes, []);
  // K1: a remote before 0.1.6 (main's p9:server-update too-old): a dialog with the steps by hand, at once.
  await page.keyboard.press('Escape');
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].webContents.send('p9:server-update', { phase: 'too-old', host: 'test-host', server: '0.1.5', app: '0.1.6' }));
  await page.locator('#mdlBody ol.steps').waitFor({ timeout: 10000 });
  assert.match(await page.locator('#mdlBody').innerText(), /P9 on test-host runs 0\.1\.5, too old to update itself\. Update it once by hand/);
  assert.deepEqual(await page.locator('#mdlBody ol.steps li').allTextContents(), ['git pull', 'pnpm install --frozen-lockfile', 'pnpm build', 'bash scripts/install.sh', 'systemctl --user restart p9-foundation']);
  assert.doesNotMatch(await page.locator('#mdlBody').innerText(), /In the real app/);
  await page.evaluate(() => Promise.allSettled(document.getAnimations().filter((a) => a.effect?.getTiming().iterations !== Infinity).map((a) => a.finished)));
  await evidence(page, 'k1-too-old');
  // A failed update says what happened and what to do, never a bare code (the words: server-update.mjs failureWords).
  await page.keyboard.press('Escape');
  const failedEvent = (version, error) => ({ phase: 'failed', host: 'test-host', version, error, ...failureWords({ host: 'test-host', error }) });
  await app.evaluate(({ BrowserWindow }, event) => BrowserWindow.getAllWindows()[0].webContents.send('p9:server-update', event), failedEvent('0.1.9-beta.27', 'version-mismatch'));
  await page.locator('#toasts .toast', { hasText: 'was not updated to 0.1.9-beta.27' }).click();
  await page.locator('#mdl[open] #mdlBody .start').waitFor({ timeout: 10000 });
  const failText = await page.locator('#mdlBody').innerText();
  assert.match(failText, /was not updated to 0\.1\.9-beta\.27: the release's files name another version inside/);
  assert.match(failText, /Where to start: The release is at fault, not test-host: nothing to do there\. The next release fixes it/);
  assert.doesNotMatch(failText, /\(version-mismatch\)|In the real app/);
  await evidence(page, 'remote-update-failed');
  // A failed build is not sent again on connect (the server keeps the failed try): the card says to restart P9 there first.
  await page.keyboard.press('Escape');
  await app.evaluate(({ BrowserWindow }, event) => BrowserWindow.getAllWindows()[0].webContents.send('p9:server-update', event), failedEvent('0.1.9-beta.28', 'build-failed'));
  await page.locator('#toasts .toast', { hasText: 'was not updated to 0.1.9-beta.28' }).click();
  await page.locator('#mdl[open] #mdlBody', { hasText: 'beta.28' }).waitFor({ timeout: 10000 });
  assert.match(await page.locator('#mdlBody').innerText(), /To try again, restart P9 on test-host \(systemctl --user restart p9-foundation there\), then connect again/);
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
  const pane = page.locator('.pane[data-id="' + id + '"]');
  const button = pane.locator('[data-send-away]');
  await button.waitFor({ timeout: 20000 });
  assert.match(await button.getAttribute('title'), /test-host/);
  await button.hover();
  await shot('send-to-server-button');
  await button.click();
  await pane.getByText('Moved to test-host').first().waitFor({ timeout: 30000 });
  assert.equal(await pane.locator('textarea').isDisabled(), true);
  assert.equal(await pane.locator('[data-send]').isDisabled(), true);
  assert.equal(await pane.locator('[data-send-away]').count(), 0);
  await shot('send-to-server-moved');
  // #610 round 1 finding 2: a moved chat takes no messages here, so its Changes rows offer no Send to chat (Copy path stays).
  // A DOM click: the moved pane is still redrawing after the move (Playwright reads it as not stable).
  await pane.locator('.ptool [data-chat-files]').evaluate(b => b.click());
  await page.locator('#side .cf-tabs [role=tab]').nth(1).evaluate(b => b.click());
  await page.locator('#side li [data-cf-copy]').first().waitFor({ timeout: 8000 });
  assert.equal(await page.locator('#side [data-cf-send]').count(), 0, 'no Send to chat on a moved chat');
  assert.equal((await call(remote, '/chat')).conversations.find(c => c.id === id)?.state, 'stopped');
});

// Sprint tracker (#35) in the window, in Server mode: the tile and its window read the server's status file, not this
// computer's; a sprint script asks first and runs there; switching to Local (no file here) takes the tile away.
test('Sprint in the window: the server\'s status file draws the tile and rings, scripts ask first, Local has none', { skip, timeout: 60000 }, async (t) => {
  const settings = async (paths) => {
    for (const dir of ['hub', 'projects', 'waiting']) await mkdir(path.join(paths.workspace, dir), { recursive: true });
    await writeFile(path.join(paths.workspace, 'hub', 'registry.json'), JSON.stringify({ scripts: [
      { id: 'sprint-start', title: 'Sprint start', group: 'Sprint', cmd: [process.execPath, '-e', 'console.log("start-" + "ok")'], confirm: true }], apps: [], pages: [] }));
    await writeFile(path.join(paths.workspace, 'projects', 'AGENTS.md'), '# Projects\n');
    await writeFile(path.join(paths.directory, 'settings.json'), JSON.stringify({ registry: 'hub/registry.json', primary: 'projects/AGENTS.md', waiting: 'waiting' }));
    return { args: ['--settings', path.join(paths.directory, 'settings.json')] };
  };
  const local = await daemon(t, undefined, false, settings), remote = await daemon(t, undefined, false, settings), s = await stage(remote);
  const status = path.join(remote.directory, '.local', 'state', 'sprint', 'status.json');
  await mkdir(path.dirname(status), { recursive: true });
  await writeFile(status, JSON.stringify({ sprint: 'Window sprint', updatedAt: new Date().toISOString(), cutoff: new Date(Date.now() + 86400000).toISOString(), overall: 70, chunks: [
    { id: 'c1', title: 'Settings rows', state: 'merged', percent: 100, steps: '8/8', activity: 'done' }, { id: 'c2', title: 'Installer', state: 'running', percent: 40, steps: '3/8', activity: 'testing' },
    { id: 'c3', title: 'Phone layout', state: 'waiting', percent: 70, waitingOn: 'test run 4f2a in the queue', steps: '5/12', activity: 'needs you' },
    { id: 'c4', title: 'Rebuild', state: 'running', percent: 10, steps: '1/9', activity: 'building' }, { id: 'c5', title: 'Tests', state: 'waiting', percent: 0, steps: '0/4', activity: 'in line' },
    { id: 'c6', title: 'Docs', state: 'running', percent: 0, activity: 'idle' }] }));
  const profile = path.join(s.directory, 'profile');
  await mkdir(profile);
  await writeFile(path.join(profile, 'p9-server.json'), JSON.stringify({ host: 'test-host' }));
  const env = { ...process.env, P9_SSH: s.ssh, XDG_RUNTIME_DIR: s.local }; delete env.ELECTRON_RUN_AS_NODE;
  const app = await _electron.launch({ args: [path.join(root, 'apps/desktop/start.cjs'), '--state', local.state, '--user-data-dir=' + profile], env, chromiumSandbox: true, timeout: 20000 });
  const proc = app.process();
  t.after(async () => { await Promise.race([app.close(), new Promise(resolve => setTimeout(resolve, 15000))]); proc.kill(); });
  const page = await app.firstWindow();
  await page.setViewportSize({ width: 1280, height: 800 });
  const shot = async name => { if (process.env.CI !== 'true') console.log('P9_SHOT ' + name + ' ' + (await page.screenshot()).toString('base64')); };
  await page.locator('#serverBadge', { hasText: 'Remote · test-host' }).waitFor({ timeout: 20000 });
  await page.locator('#rMission').click();
  const tile = page.locator('#fMission [data-sprint]');
  await tile.waitFor({ timeout: 15000 });
  assert.match(await tile.innerText(), /Sprint status\s+1\/6/);
  await shot('desktop-sprint-tile');
  await tile.click();
  const modal = page.locator('#mdl [data-sprint-body]');
  await modal.waitFor({ timeout: 5000 });
  assert.match(await page.locator('#mdlT').innerText(), /Window sprint/);
  await modal.locator('.spr').nth(5).waitFor({ timeout: 10000 }); // O293: evaluateAll does not wait; the rows draw after the body (#619 linux (0) read [])
  assert.deepEqual(await modal.locator('.spr').evaluateAll(rows => rows.map(r => [r.dataset.state, r.querySelector('.ring b').textContent])),
    [['merged', '100%'], ['running', '40%'], ['waiting', '70%'], ['running', '10%'], ['waiting', '0%'], ['running', '0%']]);
  assert.match(await modal.innerText(), /Waiting on: test run 4f2a in the queue/);
  assert.match(await modal.innerText(), /1 of 6 merged/);
  // The feed's fields: the whole-sprint ring, every activity word with the steps count, and times a person can read.
  assert.deepEqual(await modal.locator('.spall .ring').evaluate(ring => [ring.querySelector('b').textContent, ring.style.getPropertyValue('--p')]), ['70%', '70']);
  assert.deepEqual(await modal.locator('.spr').evaluateAll(rows => rows.map(r => [r.querySelector('[data-activity]').textContent, r.querySelector('[data-steps]')?.textContent ?? null])),
    [['done', '8/8'], ['testing', '3/8'], ['needs you', '5/12'], ['building', '1/9'], ['in line', '0/4'], ['idle', null]]);
  const times = await modal.locator('[data-sprint-times]').innerText();
  assert.match(times, /^Updated \d{1,2}:\d{2}\D*(AM|PM)? · cutoff \d{1,2}:\d{2}\D*(AM|PM)? tomorrow$/i);
  assert.doesNotMatch(times, /\d{4}-\d\d-\d\d|T\d\d:/);
  const colours = await modal.locator('.spr').evaluateAll(rows => rows.map(r => getComputedStyle(r.querySelector('.ring')).getPropertyValue('--ring-c').trim()));
  assert.equal(new Set(colours).size, 3, 'merged, running and waiting each their own colour: ' + colours);
  // No sprint-close or sprint-heavy in this registry: those buttons are off and say what is missing.
  assert.equal(await page.locator('#mdlFoot [data-sprint-run="sprint-close"]').getAttribute('title'), 'Add a sprint-close button to the registry');
  await shot('desktop-sprint-modal');
  await page.setViewportSize({ width: 390, height: 844 });
  const tmuxBox = await page.locator('#mdlFoot [data-sprint-tmux]').boundingBox();
  assert.ok(tmuxBox && tmuxBox.x + tmuxBox.width <= 390, 'Open tmux off the edge at 390 wide: ' + JSON.stringify(tmuxBox));
  await shot('desktop-sprint-modal-narrow');
  await page.setViewportSize({ width: 1280, height: 800 });
  // Sprint start: the script window, Run arms it, Confirm run runs it on the server.
  await page.locator('#mdlFoot [data-sprint-run="sprint-start"]').click();
  await page.locator('#mdlFoot [data-run]', { hasText: 'Run' }).click();
  await page.locator('#mdlFoot [data-run]', { hasText: 'Confirm run' }).click();
  await page.locator('#mdl', { hasText: 'start-ok' }).waitFor({ timeout: 15000 });
  await shot('desktop-sprint-ran');
  await page.keyboard.press('Escape');
  // Local: no status file on this computer, so no tile.
  await page.locator('#serverBadge').click();
  await page.locator('#serverPop [data-server-go=""]').click();
  await page.locator('#serverBadge', { hasText: 'Local' }).waitFor({ timeout: 20000 });
  await page.locator('#rMission').click();
  await page.locator('#fMission [data-idea]').waitFor({ timeout: 15000 });
  assert.equal(await page.locator('#fMission [data-sprint]').count(), 0, 'a Sprint tile in Local with no status file here');
  console.log('PASS desktop sprint: tile and rings from the server file, start confirmed and ran there, no tile in Local');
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
  const dialog = page.locator('#xferDlg'), title = page.locator('#xferT');
  const send = async () => { await page.click('#xferBtn'); await dialog.waitFor({ timeout: 20000 }); };
  await openFiles(page);
  await page.locator('#fileScope').waitFor({ state: 'visible', timeout: 20000 });
  await page.selectOption('#fileScope', 'workspace');
  await page.locator('#xferBtn').waitFor({ timeout: 20000 });
  assert.match(await page.locator('#xferBtn').getAttribute('title'), /test-host/);

  // First send: nothing recorded, two files differ; one choice for the list, and no "Keep the server's".
  await send();
  assert.equal(await title.innerText(), 'First send to test-host');
  const asked = await page.locator('[data-xfer-asked]').innerText();
  assert.match(asked, /2 files differ between the two/);
  assert.match(asked, /1 newer on the laptop, 1 newer on the remote/);
  assert.match(asked, /docs\/a\.md different on the two; the remote's copy is newer \([^)]*1:40[^)]*\) than the laptop's \([^)]*11:02[^)]*\)/);
  assert.deepEqual(await dialog.locator('[data-xfer-choice]').allInnerTexts(), ['Laptop wins', 'Keep the newer of each']);
  assert.equal(await dialog.locator('[data-xfer-syncthing]').count(), 0);
  await shot('xfer-first-send');
  await dialog.locator('[data-xfer-choice="newer"]').click();
  for (const end = Date.now() + 20000; (await title.innerText()) !== 'Sent'; await new Promise((resolve) => setTimeout(resolve, 100))) assert.ok(Date.now() < end, 'sent: ' + await dialog.innerText());
  assert.match(await page.locator('#xferP').innerText(), /2 sent, 1 taken from the remote, 2 old copies kept in recovery/);
  const read = (box, name) => readFile(path.join(box.workspace, name), 'utf8');
  assert.deepEqual([await read(laptop, 'docs/a.md'), await read(server, 'docs/plan.md'), await read(server, 'src/new.js')], ['# A, the server\'s', 'plan, laptop', 'new']);
  await dialog.locator('[data-xfer-close]').click();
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
  assert.match(await page.locator('[data-xfer-asked]').innerText(),
    /docs\/a\.md changed on both since your last send; the remote's copy is newer \([^)]*1:40[^)]*\) than the laptop's \([^)]*11:02[^)]*\)/);
  assert.match(await page.locator('[data-xfer-asked]').innerText(), /0 newer on the laptop, 1 newer on the remote/);
  assert.match(await page.locator('[data-xfer-deletes]').innerText(), /Delete on the remote too\s*1 file was deleted on the laptop since your last send/);
  assert.match(await page.locator('[data-xfer-syncthing]').innerText(), /Syncthing already syncs this folder.*docs \(server\)/s);
  assert.deepEqual(await dialog.locator('[data-xfer-choice]').allInnerTexts(), ['Keep the laptop\'s', 'Keep the remote\'s', 'Keep the newer of each']);
  await page.check('#xferDel');
  await shot('xfer-conflict');
  await dialog.locator('[data-xfer-choice="server"]').click();
  for (const end = Date.now() + 20000; (await title.innerText()) !== 'Sent'; await new Promise((resolve) => setTimeout(resolve, 100))) assert.ok(Date.now() < end, 'sent: ' + await dialog.innerText());
  assert.match(await page.locator('#xferP').innerText(), /1 taken from the remote, 1 deleted on the remote, 2 old copies kept in recovery/);
  assert.equal(await read(laptop, 'docs/a.md'), '# A, server edit');
  await assert.rejects(stat(path.join(server.workspace, 'src/new.js')));
  await dialog.locator('[data-xfer-close]').click();
  console.log('PASS xfer window conflict: asked with the delete box and the Syncthing warning; keep the server\'s and the delete landed');

  // A limit: 1 MiB a file, a 2 MiB file. Refused before anything is copied; Open Settings lands on that limit.
  await page.evaluate(() => window.p9.getSettings().then((s) => window.p9.setSettings({ ...s, xfer: { ...s.xfer, fileMiB: 1 } })));
  await rm(path.join(server.workspace, 'docs/.stfolder'), { recursive: true });
  await writeFile(path.join(laptop.workspace, 'docs/big.bin'), Buffer.alloc(2 * 1024 * 1024, 1));
  await send();
  for (const end = Date.now() + 20000; (await title.innerText()) !== 'Not sent'; await new Promise((resolve) => setTimeout(resolve, 100))) assert.ok(Date.now() < end, 'refused: ' + await dialog.innerText());
  assert.match(await page.locator('#xferP').innerText(), /docs\/big\.bin is 2\.0 MiB; the limit is 1 MiB a file\. Change it in Settings, Largest file to send\./);
  await shot('xfer-limit');
  await page.click('#xferSetting');
  await page.locator('#setXfer-fileMiB').waitFor({ timeout: 10000 });
  assert.equal(await page.evaluate(() => document.activeElement?.id), 'setXfer-fileMiB');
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
  const dialog = page.locator('#xferDlg'), read = (box, name) => readFile(path.join(box.workspace, name), 'utf8');
  const press = async (id) => {
    await page.locator('#nav .row[data-chat="' + id + '"]').click({ timeout: 20000 });
    await page.locator('.pane[data-id="' + id + '"] [data-send-away]').click({ timeout: 20000 });
  };

  // docs/a.md differs and nothing was sent before: the first-send prompt, with the chat still runnable here.
  const id = await chat('edit moved-notes.md');
  await press(id);
  await dialog.waitFor({ timeout: 20000 });
  assert.equal(await page.locator('#xferT').innerText(), 'First send to test-host');
  assert.match(await page.locator('#xferP').innerText(), /The chat moves once they are there\./);
  assert.deepEqual(await dialog.locator('[data-xfer-choice]').allInnerTexts(), ['Laptop wins', 'Keep the newer of each']);
  assert.notEqual((await listed(laptop, id)).state, 'moving', 'frozen before the choice');
  await shot('xfer-move-ask');
  await dialog.locator('[data-xfer-close]').click();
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
  await page.locator('#moveDlg[open]').waitFor({ timeout: 20000 });
  await page.click('#moveNo');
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

// U4: a chat started outside the workspace. Its folder there: no question. Not there: the remote folder
// picker opens before anything freezes; Cancel keeps the chat here, a picked folder gets the files and the chat.
test('Send to remote from outside the workspace in the window: the same folder needs no question, else the picker; Cancel keeps it here', { skip, timeout: 90000 }, async (t) => {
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
  for (const d of [laptop, server]) assert.equal((await call(d, '/file-protection', 'POST', { on: false })).status, 200);
  const chat = async (folder) => {
    await mkdir(folder, { recursive: true });
    const id = (await call(laptop, '/chat', 'POST', { provider: 'claude', folder })).conversation;
    assert.equal((await call(laptop, '/chat/' + id + '/prompt', 'POST', { text: 'edit notes.md' })).status, 202);
    await until(async () => (await call(laptop, '/chat/events?after=0&only=' + id)).events.some((e) => e.type === 'turn-end'), 'the edit answered');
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
  const picker = page.locator('#folderDlg');
  const press = async (id) => {
    await page.locator('#nav .row[data-chat="' + id + '"]').click({ timeout: 20000 });
    await page.locator('.pane[data-id="' + id + '"] [data-send-away]').click({ timeout: 20000 });
  };
  const moved = async (id) => {
    await until(async () => (await listed(laptop, id))?.state === 'moved', 'the chat moved');
    await page.locator('#moveDlg[open]').waitFor({ timeout: 20000 });
    await page.click('#moveNo');
  };

  // The same folder is on the remote (one computer plays both): it goes there, no picker.
  const same = path.join(laptop.directory, 'experiments'), first = await chat(same);
  await press(first);
  await moved(first);
  assert.equal(await picker.isVisible(), false, 'no picker when the folder is there');
  assert.equal((await listed(server, first)).folder, same);
  console.log('PASS outside window: the same folder on the remote took the chat with no question');

  // Not usable there (inside the remote's own recovery folder): the picker, saying why, before anything freezes.
  const outside = path.join(server.recovery, 'experiments'), id = await chat(outside);
  await press(id);
  await picker.waitFor({ timeout: 20000 });
  assert.equal(await page.locator('#folderT').innerText(), 'Choose where the chat goes on the remote');
  assert.match(await page.locator('#folderWhy').innerText(), /Pick where the chat goes there\./);
  await shot('outside-picker');
  await picker.getByRole('button', { name: 'Cancel' }).click();
  await page.waitForTimeout(800);
  assert.notEqual((await listed(laptop, id)).state, 'moving', 'Cancel froze it');
  assert.notEqual((await listed(laptop, id)).state, 'moved');
  assert.ok(!(await call(laptop, '/chat/events?after=0&only=' + id)).events.some((e) => e.type === 'moving'), 'Cancel froze it for a moment');
  assert.equal(await listed(server, id), undefined);
  console.log('PASS outside window: Cancel in the picker kept the chat here');
  const landing = path.join(server.directory, 'landing');
  await mkdir(landing);
  await press(id);
  await picker.waitFor({ timeout: 20000 });
  await page.fill('#folderPath', landing);
  await page.press('#folderPath', 'Enter');
  await until(async () => (await page.locator('#folderAt').innerText()) === 'Lands in: ' + landing, 'the picker went to ' + landing);
  await picker.getByRole('button', { name: 'Select' }).click();
  await moved(id);
  assert.equal((await listed(server, id)).folder, landing);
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
  await shell.locator('#daemonStatus', { hasText: 'Connected to test-host' }).waitFor({ timeout: 30000 }); // not the badge: a window that asked while the tunnel came up reloads once it answers (shell-start.ts), and a key pressed before that is lost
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
  await shell.locator('#daemonStatus', { hasText: 'Connected to test-host' }).waitFor({ timeout: 30000 });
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
  await shell.locator('#daemonStatus', { hasText: 'Connected to test-host' }).waitFor({ timeout: 30000 });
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
  await shell.locator('#daemonStatus', { hasText: 'Connected to test-host' }).waitFor({ timeout: 30000 });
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
  await shell.locator('#daemonStatus', { hasText: 'Connected to test-host' }).waitFor({ timeout: 30000 });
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
  await shellReady(shell);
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
  const proc = app.process();
  t.after(async () => { await Promise.race([app.close(), new Promise((resolve) => setTimeout(resolve, 15000))]); proc.kill(); });
  const page = await app.firstWindow();
  await page.locator('#mdlBody .review.news').waitFor({ timeout: 20000 });
  assert.equal(await page.locator('#mdlT').innerText(), 'Updated to ' + version);
  assert.match(await page.locator('#mdlBody').innerText(), new RegExp('P9 went from 0\\.1\\.5 to ' + version.replace(/\./g, '\\.') + '\\. What changed:'));
  const { WHATS_NEW } = await import('../apps/web/src/whats-new.mjs');
  assert.deepEqual(await page.locator('#mdlBody .review.news li').allTextContents(), WHATS_NEW.changes);
  await page.evaluate(() => Promise.allSettled(document.getAnimations().filter((a) => a.effect?.getTiming().iterations !== Infinity).map((a) => a.finished)));
  await evidence(page, 'd13-whats-new');
  await page.locator('#mdlFoot [data-full]').click();
  for (const end = Date.now() + 10000; Date.now() < end && !existsSync(opened); await new Promise((resolve) => setTimeout(resolve, 100)));
  assert.equal((await readFile(opened, 'utf8')).trim(), 'https://github.com/JudgeBreddd/p9/releases/tag/v' + version);
  await page.locator('#mdlFoot [data-dismiss]').click();
  await page.locator('#mdl[open]').waitFor({ state: 'detached', timeout: 5000 }).catch(() => {});
  assert.equal(await page.evaluate(() => document.querySelector('#mdl').open), false);
  assert.equal(await readFile(path.join(profile, 'p9-version.txt'), 'utf8'), version);
  await page.reload();
  await page.locator('#rChat').waitFor();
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
  await page.locator('#rChat').waitFor({ timeout: 20000 });
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setContentSize(1400, 900));
  const shot = async (name) => { if (process.env.CI !== 'true') console.log('P9_SHOT ' + name + ' ' + (await page.screenshot({ animations: 'disabled' })).toString('base64')); };
  const want = { 'no-p9-box': 'P9 not running', 'test-host': 'P9 running', 'unreachable-box': 'Unreachable' };
  // A config-only host is never checked, so it says nothing (not "Not connected", which read as P9 down there).
  const settled = async () => {
    for (const [h, say] of Object.entries(want)) await page.locator('#serverPop [data-server-go="' + h + '"] .muted', { hasText: say }).waitFor({ timeout: 15000 });
    assert.equal(await page.locator('#serverPop [data-server-go="from-config"] .muted').textContent(), '');
  };
  const probes = async () => (await s.calls()).filter((c) => c.argv.includes('ConnectTimeout=4')).map((c) => c.argv.at(-2)).sort();
  for (const theme of ['event-horizon-prime', 'daylight']) {
    await page.click('#themeBtn'); await page.click('[data-theme-pick="' + theme + '"]'); await page.keyboard.press('Escape');
    await page.locator('#serverBadge').click();
    await settled();
    await shot('c23-machine-probe-' + theme);
    await page.keyboard.press('Escape');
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
  await page.locator('#rChat').waitFor();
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
  await shellReady(page, { timeout: 20000 });
  await until(status, (u) => u?.status === 'ok');
  const drops = async () => {
    await page.keyboard.press('Control+Shift+N');
    await page.locator('#mdlT', { hasText: 'Notification Center' }).waitFor({ timeout: 5000 });
    // Each row's text, and whether its level dot says bad.
    const said = await page.locator('#mdlBody .mlist li', { hasText: 'Lost the connection to test-host' }).evaluateAll((rows) => rows.map((row) => [row.innerText, !!row.querySelector('.lvl[data-l="bad"]')]));
    await page.keyboard.press('Escape');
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
    if (on) await shell.locator('#daemonStatus', { hasText: 'Connected to ' + on }).waitFor({ timeout: 30000 });
    else await shellReady(shell, { timeout: 30000 });
  };
  const badge = text => shell.locator('#serverBadge', { hasText: text }).waitFor({ timeout: 30000 });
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
  await shell.locator('#serverBadge').click();
  await shell.locator('#serverPop [data-server-go=""]').click();
  await badge('Local');
  await shell.locator('#serverBadge').click();
  await shell.locator('#serverPop [data-server-go="test-host"]').click();
  await badge('Remote · test-host');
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
  await shell.locator('#serverBadge').click();
  await shell.locator('#serverPop [data-server-go=""]').click();
  await badge('Local');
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
