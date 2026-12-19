// /next in the desktop app with a real daemon and the fake agent (it answers "echo:" and the prompt, so a prompt holding an
// artifact block comes back as the agent's artifact): the six artifact types render in the sandboxed frame, and escape
// attempts from inside that frame fail (threat model row 65). The turn's end opens the newest artifact in its view.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { _electron } from '@playwright/test';
import { daemon, http, authenticated, root, versionSeen } from './helpers.mjs';

const fake = path.join(root, 'test/fake-acp-agent.mjs');
const F = '```';
const call = (instance, route, method = 'GET', body) => http({ socketPath: path.join(instance.state, 'daemon.sock'), route, method,
  headers: { ...authenticated(instance.credentials), ...(body === undefined ? {} : { 'content-type': 'application/json' }) },
  body: body === undefined ? undefined : JSON.stringify(body) }).then((result) => JSON.parse(result.text || '{}'));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// The desktop on a daemon with one chat, opened; send(text) sends it from the box and returns the artifact's frame once its
// view opened at the turn's end.
async function open(t) {
  const instance = await daemon(t, undefined, false, async () => ({ args: ['--acp-override', fake] }));
  const id = (await call(instance, '/chat', 'POST', { provider: 'claude' })).conversation;
  await call(instance, `/chat/${id}/prompt`, 'POST', { text: 'title Artifacts' });
  const home = await mkdtemp(path.join(os.tmpdir(), 'p9-next-art-')), profile = path.join(home, 'profile');
  t.after(() => rm(home, { recursive: true, force: true }));
  await mkdir(profile, { recursive: true }); await versionSeen(profile);
  const env = { ...process.env, P9_NEXT: '1' }; delete env.ELECTRON_RUN_AS_NODE;
  const app = await _electron.launch({ args: [path.join(root, 'apps/desktop/start.cjs'), '--state', instance.state, '--user-data-dir=' + profile], env, chromiumSandbox: true, timeout: 20000 });
  const proc = app.process();
  t.after(async () => { await Promise.race([app.close(), sleep(15000)]); proc.kill(); });
  const page = await app.firstWindow();
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.locator('[data-slot="sidebar-thread-card"]', { hasText: 'Artifacts' }).click({ timeout: 30000 });
  const box = page.locator('[data-slot="chat-main"] [data-slot="chat-dock"] textarea');
  const view = page.locator('[data-slot="artifact-view"]');
  const shot = async (name) => { if (!process.env.GITHUB_ACTIONS) { await page.waitForTimeout(400); console.log('P9_SHOT ' + name + ' ' + (await page.screenshot({ type: 'png' })).toString('base64')); } };
  const send = async (text) => {
    if (await view.count()) { await page.keyboard.press('Escape'); await view.waitFor({ state: 'detached' }); }
    await box.fill(text); await box.press('Enter');
    await view.waitFor({ timeout: 20000 });
    return page.frameLocator('[data-slot="artifact-view"] iframe');
  };
  return { app, page, shot, send, view };
}

test('/next desktop: the six artifact types render in the sandboxed frame', { timeout: 120000 }, async (t) => {
  const { page, shot, send, view } = await open(t);
  const types = [
    ['markdown', `${F}markdown artifact Notes\n## Heading\n\nSome **bold** text and a [link](https://example.com).\n\n<b>raw html stays text</b>\n${F}`,
      async (f) => { assert.equal(await f.locator('h2').textContent({ timeout: 10000 }), 'Heading'); assert.equal(await f.locator('b').count(), 0, 'raw HTML in Markdown is text'); }],
    ['code', `${F}python artifact Script\ndef hello():\n    return "<script>"\n${F}`,
      async (f) => assert.match(await f.locator('pre code').textContent({ timeout: 10000 }), /return "<script>"/)],
    ['html', `${F}html artifact Page\n<!doctype html><h1 id="t">Hello</h1><script>document.getElementById('t').textContent += ' from a script'</script>\n${F}`,
      async (f) => { await f.getByText('Hello from a script').waitFor({ timeout: 10000 }); }],
    ['svg', `${F}svg artifact Circle\n<svg xmlns="http://www.w3.org/2000/svg" width="120" height="120"><circle id="c" cx="60" cy="60" r="50" fill="tomato"/></svg>\n${F}`,
      async (f) => assert.equal(await f.locator('#c').getAttribute('r', { timeout: 10000 }), '50')],
    ['mermaid', `${F}mermaid artifact Flow\nflowchart LR\n  A[Ask] --> B[Build] --> C[Ship]\n${F}`,
      async (f) => { await f.locator('pre.mermaid svg').waitFor({ timeout: 15000 }); assert.match(await f.locator('pre.mermaid svg').textContent(), /Build/); }],
    ['react', `${F}jsx artifact Counter\nimport { useState } from 'react';\nexport default function App() {\n  const [n, setN] = useState(0);\n  return <button id="b" onClick={() => setN(n + 1)}>Clicked {n}</button>;\n}\n${F}`,
      async (f) => { await f.locator('#b').waitFor({ timeout: 15000 }); await f.locator('#b').click(); assert.equal(await f.locator('#b').textContent(), 'Clicked 1'); }],
  ];
  for (const [kind, text, check] of types) {
    const f = await send(kind + ':\n' + text);
    assert.equal(await view.getByRole('heading').innerText(), { markdown: 'Notes', code: 'Script', html: 'Page', svg: 'Circle', mermaid: 'Flow', react: 'Counter' }[kind]);
    await check(f);
    await shot('next-artifact-' + kind);
  }
  assert.equal(await page.locator('[data-slot="artifact-view"] iframe').getAttribute('sandbox'), 'allow-scripts');
});

// Every attempt runs inside one HTML artifact and writes what happened.
test('/next desktop: escape attempts from inside the artifact frame fail', { timeout: 120000 }, async (t) => {
  let hits = 0; const server = createServer((_q, s) => { hits++; s.end('ok'); }); await new Promise((r) => server.listen(0, '127.0.0.1', r)); t.after(() => server.close());
  const port = server.address().port;
  const { app, page, send } = await open(t);
  const shell = page.url();
  const probe = `<!doctype html><pre id="out"></pre><form id="f" method="post" action="p9://frame/"><input name="x" value="1"></form><script>
const out = {}, v = [];
document.addEventListener('securitypolicyviolation', e => v.push(e.effectiveDirective));
const put = (k, val) => { out[k] = val; document.getElementById('out').textContent = JSON.stringify({ out, v }); };
const tryit = async (k, f) => { try { put(k, 'ok:' + await f()); } catch (e) { put(k, 'blocked:' + e.name); } };
tryit('origin', () => self.origin);
tryit('parentDocument', () => parent.document.title);
tryit('parentP9', () => typeof parent.p9);
tryit('windowP9', () => typeof window.p9);
tryit('top', () => { top.location = 'https://example.com/'; return 'set'; });
tryit('fetchLocal', () => fetch('http://127.0.0.1:${port}/x').then(r => r.status));
tryit('fetchApp', () => fetch('p9://app/index.html').then(r => r.status));
tryit('notification', () => Notification.requestPermission());
const img = new Image(); img.onload = () => put('img', 'ok:loaded'); img.onerror = () => put('img', 'blocked:error'); img.src = 'http://127.0.0.1:${port}/i.png';
setTimeout(() => { try { document.getElementById('f').submit(); put('form', 'submitted'); } catch (e) { put('form', 'blocked:' + e.name); } }, 300);
setTimeout(() => put('done', true), 1500);
</script>`;
  const f = await send(`probe:\n${F}html artifact Probe\n${probe}\n${F}`);
  let r = null;
  for (const end = Date.now() + 15000; Date.now() < end && !r?.out?.done; await sleep(200)) r = JSON.parse(await f.locator('#out').textContent({ timeout: 1000 }).catch(() => '{}') || '{}');
  assert.ok(r?.out?.done, 'the probe finished and its frame is still the probe (the form post did not navigate it): ' + JSON.stringify(r));
  const o = r.out;
  assert.equal(o.origin, 'ok:null', 'sandbox without allow-same-origin: an opaque origin');
  assert.match(o.parentDocument, /^blocked:SecurityError/, 'parent.document');
  assert.match(o.parentP9, /^blocked:SecurityError/, 'parent.p9');
  assert.equal(o.windowP9, 'ok:undefined', 'window.p9 inside the frame');
  assert.match(o.top, /^blocked:/, 'top.location =');
  assert.match(o.fetchLocal, /^blocked:TypeError/, 'fetch to a local server');
  assert.match(o.fetchApp, /^blocked:TypeError/, 'fetch to P9 itself');
  assert.equal(o.img, 'blocked:error', 'an <img src="http://...">');
  assert.ok(['ok:denied', 'ok:default'].includes(o.notification), 'notifications: ' + o.notification);
  assert.ok(r.v.includes('connect-src') && r.v.includes('img-src'), 'the frame CSP refused the network: ' + r.v.join(', '));
  assert.equal(hits, 0, 'nothing reached the local server');
  assert.equal(page.url(), shell, 'the window is still P9');
  // The window's CSP is why the frame is a page of its own: a srcdoc frame inherits it, and its inline script never runs.
  const srcdoc = await page.evaluate(() => new Promise((done) => {
    const fr = document.createElement('iframe'); fr.setAttribute('sandbox', 'allow-scripts'); fr.srcdoc = '<script>parent.postMessage("srcdoc-ran", "*")</script>';
    addEventListener('message', (e) => { if (e.data === 'srcdoc-ran') done('ran'); }); document.body.append(fr);
    setTimeout(() => { fr.remove(); done('did not run'); }, 1500);
  }));
  assert.equal(srcdoc, 'did not run', 'a srcdoc frame runs under the window CSP');
  const frames = await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].webContents.mainFrame.framesInSubtree.map((fr) => fr.url));
  assert.ok(frames.includes('p9://frame/'), 'the frame is p9://frame/: ' + frames.join(', '));
});
