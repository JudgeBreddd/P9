// A page's service worker ends with the page: a script that can run behind it, here one written never to stop. For the side
// panel's web page and live preview (apps/desktop/web-page.mjs, preview-ipc.mjs), however the page ends. P9 starts with no
// debugger: one, Playwright's too, keeps every worker alive. What a worker may ask for: web-page.test.mjs.
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import http from 'node:http';
import https from 'node:https';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { daemon, root } from './helpers.mjs';

const WORKER = `addEventListener('install', () => skipWaiting()); addEventListener('activate', (e) => e.waitUntil(clients.claim()));
  addEventListener('message', (e) => { setInterval(() => fetch('/beat', { cache: 'no-store' }).catch(() => {}), 100); e.waitUntil(new Promise(() => {})); });`;
// Loaded before P9 in its main process; the test's only hand in it. The public name and address are stand-ins, as in web-page.test.mjs.
const HOOK = String.raw`const { app, BrowserWindow, webContents } = require('electron'), dns = require('node:dns'), net = require('node:net');
const { lookup } = dns, { connect } = net, sleep = (ms) => new Promise((r) => setTimeout(r, ms));
dns.lookup = (h, o, done) => h === 'good.example.com' ? done(null, [{ address: '93.184.216.34', family: 4 }]) : lookup(h, o, done);
net.connect = (o, ...rest) => o?.host === 'checked.invalid' ? connect({ host: '127.0.0.1', port: +process.env.T_HTTPS }) : connect(o, ...rest);
app.on('session-created', (s) => s.setCertificateVerifyProc((_r, done) => done(0)));
const say = (o) => process.stdout.write('HOOK ' + JSON.stringify(o) + '\n');
// Each try has a limit: what is asked of a window that is going away is never answered.
const until = async (fn, what) => { for (const to = Date.now() + 30000; Date.now() < to; ) { const v = await Promise.race([Promise.resolve().then(fn).catch(() => 0), sleep(5000)]); if (v) return v; await sleep(100); } throw new Error('no ' + what); };
const win = () => BrowserWindow.getAllWindows()[0], js = (c) => win().webContents.executeJavaScript(c, true);
const URLS = { preview: process.env.T_HTTP, web: 'https://good.example.com/' }, at = { visible: true, x: 40, y: 60, width: 300, height: 200 };
const ready = () => until(() => js("!!window.p9?.webPage && [...document.querySelectorAll('button')].some((b) => /Settings/.test(b.ariaLabel || b.textContent))"), 'window');
const open = async (kind) => {
  await js(kind === 'web' ? 'window.p9.webPage(' + JSON.stringify({ open: URLS.web }) + ')' : 'window.p9.preview(' + JSON.stringify({ url: URLS.preview, reload: true, ...at }) + ')');
  const w = await until(() => webContents.getAllWebContents().find((w) => w.getURL() === URLS[kind] && !w.isLoading()), kind + ' page');
  await until(() => w.executeJavaScript("(async () => { await navigator.serviceWorker.register('/w.js'); (await navigator.serviceWorker.ready).active.postMessage(1); return true; })()"), kind + ' worker');
  return w;
};
const go = () => new Promise((r) => process.stdin.once('data', r)); // the test has heard the workers at work
const end = (kind) => js(kind === 'web' ? 'window.p9.webPage({ end: true })' : 'window.p9.preview({ url: null })');
// A crash is the process killed: forcefullyCrashRenderer can leave it running while its crash is written down, for good on some machines.
const crash = (w) => { const gone = new Promise((r) => w.once('render-process-gone', r)); process.kill(w.getOSProcessId(), 'SIGKILL'); return gone; };
const ends = { closed: end, reload: () => win().webContents.reload(), 'window crash': () => crash(win().webContents), 'page crash': async (kind, w) => { await crash(w); await sleep(300); await end(kind); } };
// Counts what is still asked of the proxy's port once the proxy has closed.
const taker = (port) => new Promise((done, fail) => { const t = { hits: 0 }; t.server = net.createServer((s) => { t.hits++; s.on('error', () => {}).destroy(); }).on('error', fail).listen(port, '127.0.0.1', () => done(t)); });
app.whenReady().then(async () => { try {
  await until(win, 'window'); await ready();
  if (webContents.getAllWebContents().some((w) => w.debugger.isAttached())) throw new Error('a debugger is attached');
  const last = process.env.T_LAST;
  if (last) { await open('preview'); await open('web'); say({ open: true }); await go(); if (last === 'quit') app.quit(); else win().close(); return; }
  for (const kind of ['preview', 'web']) for (const how of Object.keys(ends)) {
    const w = await open(kind), s = w.session, port = +(await s.resolveProxy(URLS.web)).split(':')[1], running = () => Object.keys(s.serviceWorkers.getAllRunning()).length;
    say({ kind, how, at: 'open' }); await go(); say({ kind, how, at: 'end', running: running() });
    const ending = ends[how](kind, w); if (how === 'window crash') await ending;
    const from = Date.now(); let t = null, early = null, ms = 0;
    for (const to = Date.now() + 10000; port && !t; ) { t = await taker(port).catch(() => null); if (t) { early = running(); ms = Date.now() - from; } else if (Date.now() > to) throw new Error('the port is never free'); else await sleep(1); }
    await ending;
    await sleep(1000); say({ kind, how, at: 'ended' }); await sleep(2000);
    say({ kind, how, at: 'after', running: running(), hits: t?.hits ?? null, early, slow: ms > 4000 }); t?.server.close();
    if (how === 'window crash') win().webContents.reload();
    await ready();
  }
} catch (e) { say({ error: e.stack }); } if (!process.env.T_LAST) app.exit(0); });`;

test('a page\'s service worker ends with it: closed, window reloaded, a crash, the window closed, P9 quit', { timeout: 240000 }, async (t) => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'p9-worker-')), pem = (f) => path.join(dir, f);
  execFileSync('openssl', ['req', '-x509', '-newkey', 'ec', '-pkeyopt', 'ec_paramgen_curve:prime256v1', '-nodes', '-days', '2', '-subj', '/CN=good.example.com', '-keyout', pem('key.pem'), '-out', pem('cert.pem')], { stdio: 'ignore' });
  let beats = 0; const answer = (q, a) => { if (q.url === '/beat') beats++; a.setHeader('content-type', q.url === '/w.js' ? 'text/javascript' : 'text/html'); a.end(q.url === '/w.js' ? WORKER : '<title>x</title>'); };
  const plain = http.createServer(answer), site = https.createServer({ key: await readFile(pem('key.pem')), cert: await readFile(pem('cert.pem')) }, answer);
  for (const s of [plain, site]) { await new Promise((r) => s.listen(0, '127.0.0.1', r)); t.after(() => { s.closeAllConnections(); s.close(); }); }
  await writeFile(path.join(dir, 'hook.cjs'), HOOK);
  const instance = await daemon(t), electron = createRequire(import.meta.url)('electron'); t.after(() => rm(dir, { recursive: true, force: true, maxRetries: 5 }));
  let was = 0, error, step = 'its start'; const got = {};
  const run = (last, hear) => new Promise((done) => {
    const env = { ...process.env, P9_NEXT: '1', T_HTTP: `http://localhost:${plain.address().port}/`, T_HTTPS: String(site.address().port), T_LAST: last }; delete env.ELECTRON_RUN_AS_NODE;
    const p = spawn(electron, ['-r', path.join(dir, 'hook.cjs'), path.join(root, 'apps/desktop/start.cjs'), '--state', instance.state, '--user-data-dir=' + path.join(dir, 'profile' + last)], { env, stdio: ['pipe', 'pipe', 'inherit'] });
    let rest = ''; p.stdout.on('data', (d) => { const l = (rest + d).split('\n'); rest = l.pop(); for (const x of l) if (x.startsWith('HOOK ')) hear(step = JSON.parse(x.slice(5)), p); });
    const cap = setTimeout(() => { error ??= 'stopped after ' + JSON.stringify(step); p.kill('SIGKILL'); }, 150000);
    p.on('exit', () => { clearTimeout(cap); done(); }); t.after(() => p.kill('SIGKILL'));
  });
  // The workers ask every 100 ms once they run; how soon that is depends on the machine.
  const atWork = async (p) => { const from = beats; for (const end = Date.now() + 30000; beats - from <= 2 && Date.now() < end;) await new Promise((r) => setTimeout(r, 50)); p.stdin.write('go\n'); };
  await run('', (m, p) => {
    if (m.error) { error = m.error; return; }
    const g = got[`${m.kind}, ${m.how}`] ??= {};
    if (m.at === 'open' || m.at === 'ended') was = beats;
    if (m.at === 'open') void atWork(p);
    if (m.at === 'end') g.before = m.running > 0 && beats - was > 2 ? 'at work' : `${m.running} running, ${beats - was} asked`;
    if (m.at === 'after') Object.assign(g, { running: m.running, asked: beats - was, oldPort: m.hits, early: m.early, slow: m.slow });
  });
  assert.equal(error, undefined);
  // early: the workers still running when the proxy closed; oldPort: what was asked of its port after; slow: it waited out the limit, not the workers. A preview of this computer has no proxy.
  const all = (kind, oldPort) => ['closed', 'reload', 'window crash', 'page crash'].map((how) => [`${kind}, ${how}`, { before: 'at work', running: 0, asked: 0, oldPort, early: oldPort, slow: false }]);
  assert.deepEqual(got, Object.fromEntries([...all('preview', null), ...all('web', 0)]));
  for (const last of ['quit', 'close']) {
    let asked = 0; const opened = beats;
    await run(last, (m, p) => { if (m.error) { error = m.error; p.kill(); } if (m.open) void atWork(p).then(() => { asked = beats - opened; }); });
    assert.equal(error, undefined); assert.ok(asked > 2, 'the workers were at work');
    await new Promise((r) => setTimeout(r, 1000)); const at = beats; await new Promise((r) => setTimeout(r, 1000)); assert.equal(beats, at, `${last}: still asks`);
    // Not one process of that P9 is left to run a worker in.
    if (process.platform === 'linux') { const left = []; for (const pid of await readdir('/proc')) if (/^\d+$/.test(pid) && (await readFile(`/proc/${pid}/cmdline`, 'utf8').catch(() => '')).includes(path.join(dir, 'profile' + last))) left.push(pid); assert.deepEqual(left, [], last); }
  }
});
