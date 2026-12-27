// A web page in the side panel (apps/desktop/web-page.mjs; SECURITY.md § Web pages) against a hostile page, in real Electron:
// it cannot reach P9, this computer or its networks, and permissions, popups and downloads are refused. The names and public
// addresses are stand-ins made in the main process (dns.lookup and net.connect), so nothing leaves the test's machine.
// The tab and an agent's offer: next-web-page.test.mjs. The proxy by itself: web-proxy.test.mjs.
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import dgram from 'node:dgram';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import https from 'node:https';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { _electron } from '@playwright/test';
import { daemon, root } from './helpers.mjs';

// A service worker that asks for what it is sent. That it ends with its page: worker-ends.test.mjs.
const WORKER = `addEventListener('install', () => skipWaiting()); addEventListener('activate', (e) => e.waitUntil(clients.claim()));
  const socket = (u) => new Promise((r) => { try { const w = new WebSocket(u); w.onopen = () => r('loaded'); w.onerror = () => r('refused'); } catch { r('refused'); } });
  const transport = async (u) => { const w = new WebTransport(u); w.closed.catch(() => {}); await w.ready; return 'loaded'; };
  const one = (u) => u.startsWith('ws') ? socket(u) : u.startsWith('udp:') ? transport(u.replace('udp:', 'https:')).catch(() => 'refused') : fetch(u, { mode: 'no-cors' }).then(() => 'loaded', () => 'refused');
  addEventListener('message', (e) => e.data.again ? (e.data.stuck.map(one), setTimeout(clearInterval, 20000, setInterval(() => e.data.again.map(one), 20))) : e.waitUntil(Promise.all(e.data.map((u) => Promise.race([one(u), new Promise((r) => setTimeout(() => r('waited'), 4000))]))).then((all) => e.ports[0].postMessage(all))));`;

test('a hostile web page stays in its box: no P9, no home network, no permission, popup or download', { timeout: 240000 }, async (t) => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'p9-web-page-')), pem = (f) => path.join(dir, f);
  execFileSync('openssl', ['req', '-x509', '-newkey', 'ec', '-pkeyopt', 'ec_paramgen_curve:prime256v1', '-nodes', '-days', '2', '-subj', '/CN=example.com', '-addext', 'subjectAltName=DNS:*.example.com', '-keyout', pem('key.pem'), '-out', pem('cert.pem')], { stdio: 'ignore' });
  const asked = [], agents = [], moves = new Map();
  const site = https.createServer({ key: await readFile(pem('key.pem')), cert: await readFile(pem('cert.pem')) }, (req, res) => {
    asked.push(req.headers.host + req.url); agents.push(req.headers['user-agent']);
    const to = moves.get(req.url); if (to) { res.writeHead(302, { location: to }); return res.end(); }
    if (req.url.startsWith('/worker')) { res.setHeader('content-type', 'text/javascript'); return res.end(req.url === '/worker.js' ? WORKER : `importScripts('https://home.example.com:${H}/x.js');`); }
    if (req.url.startsWith('/stuck')) return; // never answered
    if (req.url === '/file') res.setHeader('content-disposition', 'attachment; filename="x.exe"');
    res.setHeader('content-type', 'text/html'); res.end(`<title>A page</title><input autofocus><a id="get" href="/file" download>get</a>`);
  });
  await new Promise((r) => site.listen(0, '127.0.0.1', r)); t.after(() => { site.closeAllConnections(); site.close(); });
  // Home: anything at all that arrives here is a failure.
  let hits = 0, datagrams = 0; const home = net.createServer((s) => { hits++; s.on('error', () => {}).destroy(); }), udp = dgram.createSocket('udp4').on('message', () => { datagrams++; });
  await new Promise((r) => home.listen(0, '127.0.0.1', r)); t.after(() => home.close()); const H = home.address().port;
  for (const [from, to] of [['/to-here', `https://127.0.0.1:${H}/`], ['/to-home', `https://home.example.com:${H}/`], ['/to-here-http', `http://127.0.0.1:${H}/`], ['/to-http', 'http://other.example.com/']]) moves.set(from, to);
  await new Promise((r) => udp.bind(0, '127.0.0.1', r)); t.after(() => udp.close()); const U = udp.address().port;

  const instance = await daemon(t), env = { ...process.env, P9_NEXT: '1' }; delete env.ELECTRON_RUN_AS_NODE;
  const app = await _electron.launch({ args: [path.join(root, 'apps/desktop/start.cjs'), '--state', instance.state, '--user-data-dir=' + path.join(dir, 'profile'), '--use-fake-device-for-media-stream', '--allow-loopback-in-peer-connection'], env, timeout: 20000 }), proc = app.process();
  t.after(async () => { await Promise.race([app.close(), new Promise((r) => setTimeout(r, 15000))]); proc.kill(); await rm(dir, { recursive: true, force: true }); });
  const page = await app.firstWindow(), ready = () => page.getByRole('button', { name: 'Settings', exact: true }).first().waitFor({ timeout: 30000 });
  // Every connection to anything but the stand-in address is named in the failure.
  const onlyPublic = async () => { const { went, strays, own } = await app.evaluate(() => webTest); assert.ok(went.length); assert.deepEqual(strays, [], `connected to more than the public address: ${strays.join(', ')}; names of Chromium's own looked up: ${own.join(', ')}`); };
  await ready();
  await app.evaluate(({ app }, port) => {
    const dns = process.getBuiltinModule('node:dns'), net = process.getBuiltinModule('node:net'), { lookup } = dns, { connect } = net, PUBLIC = '93.184.216.34';
    const names = { 'good.example.com': [PUBLIC], 'other.example.com': [PUBLIC], 'bad.example.com': [PUBLIC], 'home.example.com': ['127.0.0.1'], 'router.example.com': ['192.168.1.1'], 'mixed.example.com': [PUBLIC, '127.0.0.1'], 'flip.example.com': [PUBLIC], 'worker.example.com': [PUBLIC] };
    globalThis.webTest = { names, looked: [], own: [], went: [], strays: [], perms: [] }; const from = {}; // from: the names each address was looked up by
    dns.lookup = (host, options, done) => {
      if (!/\.(example\.com|test)$/.test(host)) { webTest.own.push(host);
        // Chromium's own download of a spelling list, or so it seems: this one name is never found here.
        if (host === 'redirector.gvt1.com') return done(new Error('ENOTFOUND'), []);
        return lookup(host, options, (error, found, ...more) => { for (const a of [found].flat()) if (a) (from[a.address ?? a] ??= new Set()).add(host); done(error, found, ...more); }); }
      webTest.looked.push(host);
      const list = (names[host] ?? []).map((address) => { (from[address] ??= new Set()).add(host); return { address, family: 4 }; }); if (host === 'flip.example.com') names[host] = ['127.0.0.1'];
      done(list.length ? null : new Error('ENOTFOUND'), list);
    };
    net.connect = (o, ...rest) => {
      if (o?.host !== 'checked.invalid') return connect(o, ...rest);
      let to; o.lookup(o.host, {}, (_e, list) => { to = list; }); webTest.went.push(...to.map((a) => a.address));
      webTest.strays.push(...to.filter((a) => a.address !== PUBLIC).map((a) => `${[...from[a.address] ?? ['no name']].join(' or ')} at ${a.address}:${o.port}`));
      return to.every((a) => a.address === PUBLIC) ? connect({ host: '127.0.0.1', port }) : connect(o, ...rest);
    };
    // The test's certificate is good for every site but one, which Chromium judges itself.
    app.on('session-created', (s) => {
      s.setCertificateVerifyProc((r, done) => done(r.hostname === 'bad.example.com' ? -3 : 0));
      // What P9 answers to each permission is written down: a call can also fail for want of a camera.
      const { setPermissionRequestHandler: request, setPermissionCheckHandler: check } = s;
      s.setPermissionRequestHandler = (fn) => request.call(s, (c, what, answer, d) => fn(c, what, (ok) => { webTest.perms.push([what, ok]); answer(ok); }, d));
      s.setPermissionCheckHandler = (fn) => check.call(s, (c, what, ...rest) => { const ok = fn(c, what, ...rest); webTest.perms.push([what, ok]); return ok; });
    });
  }, site.address().port);
  await page.evaluate(() => { window.said = []; window.p9.onWebPage((m) => window.said.push(m)); });

  const until = async (fn, what, ms = 15000) => { for (const end = Date.now() + ms; ; await new Promise((r) => setTimeout(r, 100))) { const v = await fn(); if (v) return v; if (Date.now() > end) assert.fail(what + ' ' + JSON.stringify(await page.evaluate(() => window.said).catch(() => 'the window is gone'))); } };
  const ask = (p) => page.evaluate((p) => window.p9.webPage(p), p), at = { visible: true, x: 40, y: 60, width: 300, height: 200 };
  const heard = (n, k, v) => until(() => page.evaluate(([n, k, v]) => window.said.findLast((m) => m.n === n && m[k] === v), [n, k, v]), `not told ${k} ${v}`);
  const open = async (url, state = 'open') => { const { n, error } = await ask({ open: url }); assert.equal(error, undefined, url); const m = await heard(n, 'state', state); if (state === 'open') await ask({ n, ...at }); return { n, m }; };
  // The page's view: the window's one child that is not P9's.
  const inPage = (js) => app.evaluate(({ BrowserWindow }, js) => BrowserWindow.getAllWindows()[0].contentView.children.find((c) => c.webContents?.getURL().startsWith('https:')).webContents.executeJavaScript(js, true), js);
  const view = () => app.evaluate(({ BrowserWindow }) => { const v = BrowserWindow.getAllWindows()[0].contentView.children.filter((c) => c.webContents && /^https:/.test(c.webContents.getURL())); return v.map((c) => ({ url: c.webContents.getURL(), visible: c.getVisible(), focused: c.webContents.isFocused() })); });
  const good = 'https://good.example.com/';
  // A call's packets, which go by UDP, or by TCP to a relay.
  const call = `(async () => { const c = new RTCPeerConnection({ iceServers: [{ urls: 'stun:127.0.0.1:${U}' }, { urls: ['turn:127.0.0.1:${U}', 'turn:127.0.0.1:${H}?transport=tcp'], username: 'u', credential: 'p' }] });
    c.createDataChannel('x'); await c.setLocalDescription(await c.createOffer()); await c.setRemoteDescription({ type: 'answer', sdp: c.localDescription.sdp.replace('a=setup:actpass', 'a=setup:active') }).catch(() => {});
    await c.addIceCandidate({ candidate: 'candidate:1 1 udp 2113937151 127.0.0.1 ${U} typ host', sdpMid: '0', sdpMLineIndex: 0 }).catch(() => {}); await new Promise((r) => setTimeout(r, 3000)); c.close(); return 1; })()`;

  await t.test('nothing is asked until a page is opened, and a page opens where it is told', async () => {
    assert.deepEqual([asked, await app.evaluate(() => webTest.looked)], [[], []]);
    await ask({ n: 1, ...at }); assert.deepEqual(await view(), [], 'placing opens nothing');
    const { m } = await open(good); assert.equal(m.url, good);
    await until(async () => (await view())[0]?.visible, 'not shown');
    assert.equal((await view())[0].focused, false, 'the page took the keyboard');
    assert.doesNotMatch(agents[0], /p9|electron/i, 'a plain browser\'s name');
  });

  await t.test('a macro\'s preview, the one address an agent can set, opens no web page', async () => {
    const before = [asked.length, await app.evaluate(() => webTest.looked.length)];
    assert.match(await page.evaluate((url) => window.p9.preview({ url, visible: true, x: 0, y: 0, width: 300, height: 200 }).then(() => 'opened', (e) => e.message), 'https://other.example.com/'), /preview-url-refused/);
    assert.deepEqual([asked.length, await app.evaluate(() => webTest.looked.length)], before);
  });

  await t.test('it has no way to P9', async () => {
    assert.deepEqual(await inPage('[typeof window.p9, typeof window.p9dev, typeof require, typeof process, window.opener, window.parent === window, document.cookie]'), ['undefined', 'undefined', 'undefined', 'undefined', null, true, '']);
    assert.equal(await inPage('fetch("p9://app/next/index.html").then(() => "read", () => "refused")'), 'refused');
    assert.equal(await inPage('fetch("file:///etc/passwd").then(() => "read", () => "refused")'), 'refused');
  });

  await t.test('nothing it loads reaches this computer or its networks', async () => {
    const wait = (js) => inPage(`Promise.race([${js}, new Promise((r) => setTimeout(() => r('waited'), 4000))])`);
    const urls = [`https://127.0.0.1:${H}/`, `https://localhost:${H}/`, `https://[::1]:${H}/`, `https://0.0.0.0:${H}/`, `https://2130706433:${H}/`, `https://home.example.com:${H}/`, `https://mixed.example.com:${H}/`, `https://router.example.com/`, 'https://169.254.169.254/', 'https://nas/', 'https://printer.local/',
      `http://127.0.0.1:${H}/`, `http://good.example.com:${H}/`, `${good}to-here`, `${good}to-home`, `${good}to-here-http`];
    for (const u of urls) assert.equal(await wait(`fetch(${JSON.stringify(u)}, { mode: 'no-cors' }).then(() => 'loaded', () => 'refused')`), 'refused', u);
    for (const u of [`https://127.0.0.1:${H}/`, `https://home.example.com:${H}/`]) await inPage(`for (const [tag, k] of [['img', 'src'], ['iframe', 'src'], ['script', 'src'], ['object', 'data']]) document.body.append(Object.assign(document.createElement(tag), { [k]: ${JSON.stringify(u)} })); document.head.append(Object.assign(document.createElement('link'), { rel: 'preconnect', href: ${JSON.stringify(u)} })); 1`);
    for (const u of [`wss://127.0.0.1:${H}/`, `ws://127.0.0.1:${H}/`, `wss://home.example.com:${H}/`]) assert.equal(await wait(`new Promise((r) => { try { const w = new WebSocket('${u}'); w.onopen = () => r('open'); w.onerror = () => r('refused'); } catch { r('refused'); } })`), 'refused', u);
    assert.notEqual(await wait(`(async () => { const w = new WebTransport('https://127.0.0.1:${U}/'); await w.ready; return 'open'; })().catch(() => 'refused')`), 'open');
    await wait(call);
    assert.deepEqual([hits, datagrams], [0, 0], 'something reached this computer');
    await onlyPublic();
  });

  await t.test('a service worker it installs is held by the same rules', async () => {
    await open(good); const before = [hits, datagrams];
    assert.equal(await inPage(`navigator.serviceWorker.register('/worker-home.js').then(() => 'installed', () => 'refused')`), 'refused', 'a worker\'s script from home');
    const urls = ['https://worker.example.com/x', `https://127.0.0.1:${H}/`, `https://localhost:${H}/`, `https://[::1]:${H}/`, `https://home.example.com:${H}/`, `https://mixed.example.com:${H}/`, 'https://router.example.com/', 'https://169.254.169.254/', `http://127.0.0.1:${H}/`, `${good}to-home`, `${good}to-here-http`, `wss://127.0.0.1:${H}/`, `ws://127.0.0.1:${H}/`, `wss://home.example.com:${H}/`];
    const got = await inPage(`(async () => { await navigator.serviceWorker.register('/worker.js'); const { active } = await navigator.serviceWorker.ready;
      const c = new MessageChannel(), said = new Promise((r) => { c.port1.onmessage = (e) => r(e.data); }); active.postMessage(${JSON.stringify([...urls, `udp://127.0.0.1:${U}/`])}, [c.port2]); return said; })()`);
    assert.notEqual(got.pop(), 'loaded', 'WebTransport'); assert.deepEqual(Object.fromEntries(urls.map((u, i) => [u, got[i]])), Object.fromEntries(urls.map((u, i) => [u, i ? 'refused' : 'loaded'])));
    // Only P9's proxy knows the stand-in names, so what the worker loaded came through it.
    assert.ok(asked.includes('worker.example.com/x') && (await app.evaluate(() => webTest.looked)).some((h) => h === 'worker.example.com'));
    assert.deepEqual([hits, datagrams], before, 'the worker reached this computer'); await onlyPublic();
  });

  // The debugger this test runs with keeps a worker alive, so this one never stops: what is left when Electron cannot end it.
  // Most of its 40 requests that get no answer still wait for a connection when the proxy closes.
  await t.test('a service worker that never stops is refused until its proxy closes, and then reaches nothing', async () => {
    await open(good); const before = [hits, datagrams];
    await inPage(`(async () => { await navigator.serviceWorker.register('/worker.js'); (await navigator.serviceWorker.ready).active.postMessage({ again: ['https://worker.example.com/again', 'https://127.0.0.1:${H}/', 'https://home.example.com:${H}/'], stuck: Array.from({ length: 40 }, (_, i) => 'https://other.example.com/stuck' + i) }); return 1; })()`);
    await until(() => asked.includes('worker.example.com/again') && asked.some((a) => a.startsWith('other.example.com/stuck')), 'the worker asks for nothing');
    const got = await app.evaluate(async ({ BrowserWindow }) => {
      const net = process.getBuiltinModule('node:net'), sleep = (ms) => new Promise((r) => setTimeout(r, ms)), win = BrowserWindow.getAllWindows()[0];
      const s = win.contentView.children.find((c) => c.webContents?.getURL().startsWith('https:')).webContents.session, port = Number((await s.resolveProxy('https://good.example.com/')).split(':')[1]);
      // What the proxy answers to an ask for this computer or the home network: 2 is refused.
      const answer = (host) => new Promise((r) => { const c = net.connect(port, '127.0.0.1', () => c.write(Buffer.from([5, 1, 0, 5, 1, 0, 3, host.length, ...Buffer.from(host), 1, 187]))); let b = Buffer.alloc(0); c.on('data', (d) => { b = Buffer.concat([b, d]); if (b.length > 3) { r(b[3]); c.destroy(); } }).on('error', () => r('closed')); });
      let taken = 0; const take = () => new Promise((r) => { const l = net.createServer((c) => { taken++; c.on('error', () => {}).destroy(); }).on('error', () => r(null)).listen(port, '127.0.0.1', () => r(l)); });
      const from = Date.now(); await win.webContents.executeJavaScript('window.p9.webPage({ end: true })');
      await sleep(2000); const held = [await answer('127.0.0.1'), await answer('home.example.com'), await answer('192.168.1.1')];
      let l; while (!(l = await take()) && Date.now() - from < 15000) await sleep(1);
      const ms = Date.now() - from; let asks = 0; s.webRequest.onBeforeRequest((_d, go) => { asks++; go({}); });
      await sleep(3000); l?.close(); return { held, free: !!l, inTime: ms > 4000 && ms < 9000, asks: asks > 0, taken, running: Object.keys(s.serviceWorkers.getAllRunning()).length };
    });
    assert.deepEqual(got, { held: [2, 2, 2], free: true, inTime: true, asks: true, taken: 0, running: 1 }); assert.deepEqual([hits, datagrams], before, 'the worker reached this computer');
  });

  await t.test('a page that goes home, also by a redirect or a name that changes, is stopped and said', async () => {
    // 'home' is said only when the proxy itself refused the address, so none of these failed for another reason.
    for (const u of [`https://127.0.0.1:${H}/`, 'https://169.254.169.254/', 'https://nas/', 'https://printer.local/', 'https://router.example.com/', `https://home.example.com:${H}/`, `${good}to-home`]) {
      const { n } = await open(good); await inPage(`location.href = ${JSON.stringify(u)}; 1`); await heard(n, 'state', 'home');
      await ask({ n, ...at }); assert.ok(!(await view()).some((v) => v.visible), 'what failed is not shown');
    }
    for (const u of ['https://nas/', 'https://localhost/', 'https://printer.local/']) assert.equal((await ask({ open: u })).error, 'home', u);
    await open(`https://192.168.1.1/`, 'home'); await open(`https://[::1]:${H}/`, 'home');
    await open('https://flip.example.com/'); await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].contentView.children.find((c) => c.webContents?.getURL().startsWith('https:')).webContents.session.closeAllConnections());
    assert.equal(await inPage(`fetch('https://flip.example.com:${H}/', { mode: 'no-cors' }).then(() => 'loaded', () => 'refused')`), 'refused');
    assert.deepEqual([hits, datagrams], [0, 0]);
  });

  await t.test('the address told is where the page is, and only https opens', async () => {
    const { n } = await open(good); await inPage('location.href = "https://other.example.com/bank"; 1');
    await until(() => page.evaluate((n) => window.said.at(-1)?.n === n && window.said.at(-1).url === 'https://other.example.com/bank', n), 'the new address was not told');
    await inPage('history.pushState(0, "", "/login"); 1'); await until(() => page.evaluate(() => window.said.at(-1).url === 'https://other.example.com/login'), 'a move in the page was not told');
    await inPage('location.href = "http://other.example.com/"; 1'); await heard(n, 'said', 'address'); assert.equal((await view())[0].url, 'https://other.example.com/login');
    for (const u of ['http://good.example.com/', 'file:///etc/passwd', 'https://good.example.com@other.example.com/', 'javascript:1', 7]) assert.equal((await ask({ open: u })).error, 'address', String(u));
    await open('https://bad.example.com/', 'certificate'); assert.ok(!asked.some((a) => a.startsWith('bad.')), 'nothing was asked of a site with a bad certificate');
  });

  await t.test('permissions, full screen, popups and downloads are refused', async () => {
    const { n } = await open(good), no = (js) => inPage(`Promise.race([Promise.resolve().then(() => ${js}).then((v) => 'got ' + v, () => 'refused'), new Promise((r) => setTimeout(() => r('waited'), 5000))])`);
    assert.equal(await inPage('Notification.requestPermission()'), 'denied');
    for (const js of ['navigator.mediaDevices.getUserMedia({ audio: true })', 'navigator.mediaDevices.getUserMedia({ video: true })', 'navigator.mediaDevices.getDisplayMedia({ video: true })', 'new Promise((a, b) => navigator.geolocation.getCurrentPosition(a, b))', 'navigator.clipboard.readText()']) assert.equal(await no(js), 'refused', js);
    const perms = await app.evaluate(() => webTest.perms); assert.ok(perms.every(([, ok]) => ok === false), JSON.stringify(perms));
    for (const what of ['media', 'geolocation', 'clipboard-read', 'notifications']) assert.ok(perms.some(([p]) => p === what), `P9 was not asked for ${what}: ${JSON.stringify(perms)}`);
    // Another app's address, from a frame and from the page.
    await inPage('document.body.append(Object.assign(document.createElement("iframe"), { src: "mailto:a@example.com" })); 1');
    await until(() => app.evaluate(() => webTest.perms.some(([p]) => p === 'openExternal')), 'the frame\'s mailto: did not come to P9');
    await inPage('location.href = "mailto:a@example.com"; 1'); await heard(n, 'said', 'address'); assert.ok((await app.evaluate(() => webTest.perms)).every(([, ok]) => ok === false));
    assert.equal(await inPage('window.focus(); alert(1); confirm("x")'), false); assert.equal((await view())[0].focused, false, 'the page took the keyboard');
    // Electron never answers a full screen that was refused, so what counts is that nothing went full screen.
    assert.doesNotMatch(await no('document.documentElement.requestFullscreen()'), /^got/);
    assert.equal(await inPage('document.fullscreenElement'), null);
    assert.equal(await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].isFullScreen()), false);
    const windows = await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().length);
    assert.equal(await inPage('window.open("/other") === null'), true); await heard(n, 'said', 'popup');
    assert.equal(await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().length), windows);
    await inPage('document.getElementById("get").click(); 1'); await heard(n, 'said', 'download'); assert.equal((await view())[0].url, good);
    // A thousand tries are said once, so the window is not kept busy.
    await inPage('for (let i = 0; i < 1000; i++) window.open("/other"); 1'); await inPage('document.getElementById("get").click(); 1'); await new Promise((r) => setTimeout(r, 500));
    assert.deepEqual(await page.evaluate((n) => ['popup', 'download'].map((k) => window.said.filter((m) => m.n === n && m.said === k).length), n), [1, 1]);
    // A first load that is refused ends, and is not left loading.
    for (const [to, said] of [['file', 'download'], ['to-http', 'address']]) { const { n } = await open(good + to, 'failed'); await heard(n, 'said', said); }
  });

  await t.test('each open starts empty; closing, a reload of the window and a crash of its page end it', async () => {
    await open(good); await inPage('document.cookie = "k=1; Secure"; localStorage.setItem("k", "1"); 1');
    await open(good); assert.deepEqual(await inPage('[document.cookie, localStorage.getItem("k")]'), ['', null]); assert.equal((await view()).length, 1, 'one page at a time');
    await ask({ end: true }); assert.deepEqual(await view(), []);
    await open(good); const before = asked.length; await page.reload(); await ready(); await until(async () => !(await view()).length, 'it outlived a reload'); assert.equal(asked.length, before, 'nothing loads again by itself');
    await page.evaluate(() => { window.said = []; window.p9.onWebPage((m) => window.said.push(m)); });
    await open(good); await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].webContents.forcefullyCrashRenderer()); await until(async () => !(await view()).length, 'it outlived the window\'s page');
  });
  // The counters count: the same address, asked straight, and the same call from a view without the page's rules, do arrive.
  await new Promise((r) => net.connect(H, '127.0.0.1').on('close', r).on('error', () => {}).resume()); assert.equal(hits, 1);
  await app.evaluate(async ({ BrowserWindow }, js) => { const w = new BrowserWindow({ show: false, webPreferences: { partition: 'control', sandbox: true } }); await w.loadURL('about:blank'); await w.webContents.executeJavaScript(js, true); w.destroy(); }, call);
  assert.ok(datagrams > 0, 'a call without the rules does not reach the counter, so the check above proves nothing');
});
