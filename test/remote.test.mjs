// Server mode (threat model row 50, apps/desktop/remote.mjs): the window reaches a P9 daemon on another machine through ssh.
// A stand-in ssh (test/fake-ssh.mjs) runs remote.mjs's real remote command against a real daemon's runtime folder and
// forwards a Unix socket the way OpenSSH's -L does, so everything but the network hop is the real thing.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readdir, readFile, rm, stat, symlink, utimes, writeFile } from 'node:fs/promises';
import { once } from 'node:events';
import os from 'node:os';
import path from 'node:path';
import { _electron } from '@playwright/test';
import { closeApp, daemon, restart, http, authenticated, root, openFiles } from './helpers.mjs';
import { execFile, execFileSync, spawnSync } from 'node:child_process';
import { DatabaseSync } from 'node:sqlite';
import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { createServer } from 'node:http';
import { connectServer, forwardPath, restartServer, sshHosts, sweepAsks, READ, REREAD } from '../apps/desktop/remote.mjs';
import { askPreview, previewProxy, previewSock } from '../apps/server/preview-sock.mjs';
import dns from 'node:dns';
import net from 'node:net';
import { skip, switchServer, mode, waitedOut, holdFor, stage, cardsOn, evidence } from './remote-fixture.mjs';

// The preview's proxy checks the connecting socket's owner in /proc/net/tcp, so remote preview runs on Linux only.
const linuxOnly = process.platform === 'linux' ? false : 'remote preview is Linux only (its proxy reads /proc/net/tcp)';
const gone = async (folder, ms = 3000) => {
  for (const end = Date.now() + ms; Date.now() < end; await new Promise(resolve => setTimeout(resolve, 50))) if (!await stat(folder).catch(() => null)) return true;
  return false;
};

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
  local.beforeStop(() => closeApp(app));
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
  local.beforeStop(() => closeApp(app));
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
  local.beforeStop(() => closeApp(app));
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
  local.beforeStop(() => closeApp(app));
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
  local.beforeStop(() => closeApp(app));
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
  local.beforeStop(() => closeApp(app));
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
  // D15a: the stand-in install reads the source sent, prints two steps, waits for the test's go, then fails the first time and finishes the next.
  // FAKE_HOME: the remote's home has nothing to start, so the set-up goes straight to the install.
  const fakeInstall = path.join(s.directory, 'install.sh'), tries = path.join(s.directory, 'tries'), go = path.join(s.directory, 'go');
  await writeFile(fakeInstall, 'cat > ' + JSON.stringify(path.join(s.directory, 'sent.tgz')) + '\nn=$(cat ' + JSON.stringify(tries) + ' 2>/dev/null || echo 0); echo $((n+1)) > ' + JSON.stringify(tries)
    + '\necho "P9_INSTALL unpacked"; echo "Installing the web app\'s packages"; ' + holdFor(go) + '\nif [ "$n" = 0 ]; then echo "npm ERR! code ENOSPC"; echo "npm ERR! no space left on device"; exit 1; fi\necho "Building P9"; echo "P9_INSTALL done"\n');
  const env = { ...process.env, P9_SSH: s.ssh, XDG_RUNTIME_DIR: s.local, FAKE_INSTALL: fakeInstall, FAKE_HOME: home }; delete env.ELECTRON_RUN_AS_NODE;
  const app = await _electron.launch({ args: [path.join(root, 'apps/desktop/start.cjs'), '--state', local.state, '--user-data-dir=' + profile], env, chromiumSandbox: true, timeout: 20000 });
  local.beforeStop(() => closeApp(app));
  const page = await app.firstWindow();
  const layer = page.locator('[data-slot="connecting"]'), progress = page.locator('[data-slot="conn-progress"]'), retry = page.locator('[data-slot="connecting"] button', { hasText: 'Try again' });
  await layer.waitFor({ timeout: 20000 });
  assert.equal(await page.locator('[data-slot="connecting"] [data-slot="dialog-title"]').textContent(), 'Connecting to test-host');
  // U6: no Install, no Start, no question: the black hole, one plain line and the progress.
  await page.locator('[data-slot="conn-progress"]', { hasText: "Installing the web app's packages" }).waitFor({ timeout: 20000 });
  assert.equal(await page.locator('[data-slot="connecting"] [data-slot="dialog-description"]').textContent(), 'Setting up P9 on test-host. The first time takes a few minutes.');
  assert.deepEqual(await page.locator('[data-slot="connecting"] button:visible').allTextContents(), ['Use this computer instead'], 'no button but the way out');
  // Its clock runs: a time, then a later one. How far it is by now depends on the machine.
  const clock = async () => { const at = await page.locator('[data-slot="conn-progress"] .tabular-nums').textContent(); assert.match(at, /^\d+:[0-5]\d$/); const [m, s] = at.split(':').map(Number); return m * 60 + s; };
  const first = await clock();
  for (const end = Date.now() + 10000; await clock() <= first; await page.waitForTimeout(200)) assert.ok(Date.now() < end, 'the set-up clock stands still');
  await evidence(page, 'u6-connecting');
  await page.reload();
  await progress.waitFor({ timeout: 10000 });
  await writeFile(go, '');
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
  local.beforeStop(() => closeApp(app));
  const page = await app.firstWindow(), retry = page.locator('[data-slot="connecting"] button', { hasText: 'Try again' });
  await waitedOut(app, s, 15000);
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
  local.beforeStop(() => closeApp(app));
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
