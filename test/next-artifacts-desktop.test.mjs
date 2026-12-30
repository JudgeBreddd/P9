// /next in the desktop app with a real daemon and the fake agent (it answers "echo:" and the prompt, so a prompt holding an
// artifact block comes back as the agent's artifact): the six artifact types render in the sandboxed frame, and escape
// attempts from inside that frame fail (threat model row 65). The turn's end opens the newest artifact in its view.
import test, { describe } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdir, mkdtemp, rename, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { _electron } from '@playwright/test';
import { closeApp, daemon, http, authenticated, root, versionSeen } from './helpers.mjs';
import { putAway } from './next-live-shared.mjs';

const fake = path.join(root, 'test/fake-acp-agent.mjs');
const F = '```';
const call = (instance, route, method = 'GET', body) => http({ socketPath: path.join(instance.state, 'daemon.sock'), route, method,
  headers: { ...authenticated(instance.credentials), ...(body === undefined ? {} : { 'content-type': 'application/json' }) },
  body: body === undefined ? undefined : JSON.stringify(body) }).then((result) => JSON.parse(result.text || '{}'));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// The desktop on a daemon with one chat, opened; send(text) sends it from the box and returns the artifact's frame once its
// view opened at the turn's end.
// turns: [prompt, the reply that ends it] sent from the daemon before the window opens, in a chat on the folder proj.
async function open(t, turns = [], before) {
  const instance = await daemon(t, undefined, false, async ({ workspace }) => { await mkdir(path.join(workspace, 'proj')); return { args: ['--acp-override', fake] }; });
  const id = (await call(instance, '/chat', 'POST', { provider: 'claude', folder: 'proj' })).conversation;
  await call(instance, `/chat/${id}/prompt`, 'POST', { text: 'title Artifacts' });
  // turn: a prompt sent to a chat (this one unless named) from the daemon, back once its reply came.
  // replies: the texts of a chat's updates, oldest first.
  const replies = async (chat = id) => {
    const out = [];
    for (let after = 0, pg; (pg = await call(instance, `/chat/events?after=${after}&only=${chat}`)).events.length; after = pg.cursor)
      for (const e of pg.events) if (e.type === 'update' && typeof e.data.content?.text === 'string') out.push(e.data.content.text);
    return out;
  };
  const said = async (chat, text) => (await replies(chat)).some((r) => r.startsWith(text));
  const turn = async (text, reply, chat = id) => {
    await call(instance, `/chat/${chat}/prompt`, 'POST', { text });
    for (const end = Date.now() + 20000; !await said(chat, reply); await sleep(200)) assert.ok(Date.now() < end, 'timed out: ' + reply);
  };
  for (const [text, reply] of turns) await turn(text, reply);
  const extra = await before?.(instance);
  const home = await mkdtemp(path.join(os.tmpdir(), 'p9-next-art-')), profile = path.join(home, 'profile');
  t.after(() => rm(home, { recursive: true, force: true }));
  await mkdir(profile, { recursive: true }); await versionSeen(profile);
  const env = { ...process.env, P9_NEXT: '1' }; delete env.ELECTRON_RUN_AS_NODE;
  const app = await _electron.launch({ args: [path.join(root, 'apps/desktop/start.cjs'), '--state', instance.state, '--user-data-dir=' + profile], env, chromiumSandbox: true, timeout: 20000 });
  instance.beforeStop(() => closeApp(app)); // before the folder goes: hooks run in registration order
  const page = await app.firstWindow();
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.locator('[data-slot="sidebar-thread-card"]', { hasText: 'Artifacts' }).click({ timeout: 30000 });
  const box = page.locator('[data-slot="chat-main"] [data-slot="chat-dock"] textarea');
  const view = page.locator('[data-slot="artifact-view"]');
  const shot = async (name) => { if (!process.env.GITHUB_ACTIONS) { await page.waitForTimeout(400); console.log('P9_SHOT ' + name + ' ' + (await page.screenshot({ type: 'png' })).toString('base64')); } };
  const send = async (text) => {
    if (await view.count()) { await putAway(page, 'artifact-view'); }
    await box.fill(text.startsWith(F) ? 'Here:\n' + text : text); await box.press('Enter'); // the echo's fence starts a line
    // A miss says what the daemon did with the send: the chat's events after the last reply (user, held, steer-lost, ...).
    await view.waitFor({ timeout: 20000 }).catch(async (e) => {
      const all = [];
      for (let after = 0, pg; (pg = await call(instance, `/chat/events?after=${after}&only=${id}`)).events.length; after = pg.cursor) all.push(...pg.events);
      const tail = all.slice(-12).map((x) => x.type + ' ' + JSON.stringify(x.data).slice(0, 160));
      throw new Error('send ' + JSON.stringify(text.slice(0, 40)) + ': box ' + JSON.stringify(await box.inputValue()) + ', events ' + JSON.stringify(tail) + ': ' + e.message);
    });
    return page.frameLocator('[data-slot="artifact-view"] iframe');
  };
  const list = async () => { // the button opens and closes the panel
    const panel = page.locator('[data-slot="artifacts-panel"]');
    if (!(await panel.isVisible())) await page.getByRole('button', { name: /^Artifacts \(\d+\)$/ }).click();
    return panel;
  };
  return { app, page, shot, send, view, list, turn, extra, replies, instance, id };
}

describe('artifacts in the desktop app', { concurrency: 2 }, () => {
test('/next desktop: the six artifact types render in the sandboxed frame', { timeout: 120000 }, async (t) => {
  const { page, shot, send, view } = await open(t);
  const types = [
    ['markdown', `${F}markdown artifact panel Notes\n## Heading\n\nSome **bold** text and a [link](https://example.com).\n\n<b>raw html stays text</b>\n${F}`,
      async (f) => { assert.equal(await f.locator('h2').textContent({ timeout: 10000 }), 'Heading'); assert.equal(await f.locator('b').count(), 0, 'raw HTML in Markdown is text'); }],
    ['code', `${F}python artifact panel Script\ndef hello():\n    return "<script>"\n${F}`,
      async (f) => assert.match(await f.locator('pre code').textContent({ timeout: 10000 }), /return "<script>"/)],
    ['html', `${F}html artifact panel Page\n<!doctype html><h1 id="t">Hello</h1><script>document.getElementById('t').textContent += ' from a script'</script>\n${F}`,
      async (f) => { await f.getByText('Hello from a script').waitFor({ timeout: 10000 }); }],
    ['svg', `${F}svg artifact panel Circle\n<svg xmlns="http://www.w3.org/2000/svg" width="120" height="120"><circle id="c" cx="60" cy="60" r="50" fill="tomato"/></svg>\n${F}`,
      async (f) => assert.equal(await f.locator('#c').getAttribute('r', { timeout: 10000 }), '50')],
    ['mermaid', `${F}mermaid artifact panel Flow\nflowchart LR\n  A[Ask] --> B[Build] --> C[Ship]\n${F}`,
      async (f) => { await f.locator('pre.mermaid svg').waitFor({ timeout: 15000 }); assert.match(await f.locator('pre.mermaid svg').textContent(), /Build/); }],
    ['react', `${F}jsx artifact panel Counter\nimport { useState } from 'react';\nexport default function App() {\n  const [n, setN] = useState(0);\n  return <button id="b" onClick={() => setN(n + 1)}>Clicked {n}</button>;\n}\n${F}`,
      async (f) => { await f.locator('#b').waitFor({ timeout: 15000 }); await f.locator('#b').click(); assert.equal(await f.locator('#b').textContent(), 'Clicked 1'); }],
  ];
  for (const [kind, text, check] of types) {
    const f = await send(kind + ':\n' + text);
    assert.equal(await view.getByRole('heading').innerText(), { markdown: 'Notes', code: 'Script', html: 'Page', svg: 'Circle', mermaid: 'Flow', react: 'Counter' }[kind]);
    await check(f);
    await shot('next-artifact-' + kind);
  }
  assert.equal(await page.locator('[data-slot="artifact-view"] iframe').getAttribute('sandbox'), 'allow-scripts');
  // A gantt chart is drawn for the panel's width, not drawn wider and shrunk until its text is too small to read.
  const gantt = (await send(`${F}mermaid artifact panel Plan\ngantt\n  dateFormat YYYY-MM-DD\n  Code :a1, 2026-12-01, 10d\n  Review :after a1, 5d\n${F}`)).locator('pre.mermaid svg');
  await gantt.waitFor({ timeout: 15000 });
  const [drawn, shown] = await gantt.evaluate((el) => [el.viewBox.baseVal.width, el.getBoundingClientRect().width]);
  assert.ok(shown > 0 && drawn <= shown * 1.1, `drawn ${drawn} px wide, shown ${shown}`);
});

test('/next desktop: a Mermaid diagram takes P9\'s colours, and label tags Mermaid would show as typed are taken out', { timeout: 120000 }, async (t) => {
  const { page, send } = await open(t);
  // The colours drawn in a diagram, as the browser computes them, for fills and strokes.
  const colours = (f) => f.locator('pre.mermaid svg').evaluate((el) => [...new Set([...el.querySelectorAll('*')].flatMap((n) => [getComputedStyle(n).fill, getComputedStyle(n).stroke]))]);
  const draw = async (text) => { const f = await send(text); await f.locator('pre.mermaid svg').waitFor({ timeout: 15000 }); return f; };
  const css = (f, value) => f.locator('body').evaluate((el, v) => { const d = document.createElement('i'); d.style.color = v; el.append(d); const c = getComputedStyle(d).color; d.remove(); return c; }, value);
  for (const dark of [true, false]) {
    const mode = dark ? 'dark' : 'light';
    await page.emulateMedia({ colorScheme: mode }); await page.evaluate((on) => document.documentElement.classList.toggle('dark', on), dark);
    const gantt = await draw(`${mode} plan:\n${F}mermaid artifact panel Plan ${mode}\ngantt\n  dateFormat YYYY-MM-DD\n  Code :done, a1, 2026-12-01, 10d\n  Review :active, after a1, 5d\n${F}`);
    const seen = await colours(gantt);
    for (const want of ['var(--p9-blue)', `color-mix(in srgb, var(--p9-blue) ${dark ? '40%, black' : '35%, white'})`]) assert.ok(seen.includes(await css(gantt, want)), `${mode} gantt: ${want} in ${seen}`);
    if (dark) { // the lightest --ring a dark theme has: the bar's label still reads on it
      await page.evaluate(() => document.documentElement.style.setProperty('--ring', '#c0d6f3'));
      const pale = await draw(`pale plan:\n${F}mermaid artifact panel Plan pale\ngantt\n  dateFormat YYYY-MM-DD\n  Code :done, a1, 2026-12-01, 10d\n  Review :active, after a1, 5d\n${F}`);
      await page.evaluate(() => document.documentElement.style.removeProperty('--ring'));
      const [bar, label] = await pale.locator('pre.mermaid svg').evaluate((el) => [el.querySelector('rect[class*="active"]'), [...el.querySelectorAll('text')].find((n) => n.textContent.trim() === 'Review')].map((n) => getComputedStyle(n).fill));
      assert.equal(bar, await css(pale, 'color-mix(in srgb, #c0d6f3 40%, black)'));
      const light = (c) => c.match(/[\d.]+/g).slice(0, 3).map((v) => c.startsWith('rgb') ? v / 255 : +v).map((v) => v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4).reduce((sum, v, i) => sum + v * [0.2126, 0.7152, 0.0722][i], 0);
      const ratio = (light(label) + 0.05) / (light(bar) + 0.05);
      assert.ok(ratio >= 4.5, `label ${label} on ${bar}: ${ratio}`);
    }
    const er = await draw(`${mode} data:\n${F}mermaid artifact panel Data ${mode}\nerDiagram\n  CHAT ||--o{ MESSAGE : has\n${F}`);
    assert.deepEqual(await er.locator('pre.mermaid svg circle').evaluateAll((all) => [...new Set(all.map((c) => getComputedStyle(c).fill))]), [dark ? 'rgb(31, 32, 32)' : 'rgb(236, 236, 255)']);
    const pie = await colours(await draw(`${mode} time:\n${F}mermaid artifact panel Time ${mode}\npie\n  "Build" : 60\n  "Test" : 40\n${F}`));
    assert.equal(pie.includes('rgb(85, 91, 99)'), dark); assert.ok(!pie.includes('rgb(11, 0, 0)'));
  }
  const tags = await draw(`tags:\n${F}mermaid artifact panel Tags\nflowchart LR\n  A["<span style='color:red'>One</span> <code>two()</code>"] --> B["Steps<ul><li>first</li><li>second</li></ul>"]\n${F}`);
  const said = await tags.locator('pre.mermaid svg').textContent();
  assert.match(said, /One two\(\).*Steps.*first.*second/s); assert.doesNotMatch(said, /[<>]|firstsecond.*li/);
  // A label that names a tag keeps it, and the diagram still draws.
  const named = await draw(`named:\n${F}mermaid artifact panel Named\nflowchart TD\n  U["<ul>"] --> L["<li>"] --> V["</ul>"] --> E["<code></code>"]\n  E --> G[<ol>] --> H[</ol>]\n${F}`);
  assert.match(await named.locator('pre.mermaid svg').textContent(), /<ul>.*<li>.*<\/ul>.*<code><\/code>.*<ol>.*<\/ol>/s);
  const login = await draw(`login:\n${F}mermaid artifact panel Login\nsequenceDiagram\n  App->>Server: GET /callback?code=<code>\n  Server->>App: done\n${F}`);
  assert.match(await login.locator('pre.mermaid svg').textContent(), /code=<code>/);
  const types = await draw(`types:\n${F}mermaid artifact panel Types\nclassDiagram\n  class Chat {\n    +List<String> names\n  }\n${F}`);
  assert.match(await types.locator('pre.mermaid svg').textContent(), /List<String> names/);
});

test('/next desktop: the dates under a gantt chart never touch, at panel and phone width', { timeout: 120000 }, async (t) => {
  const { page, send, shot } = await open(t);
  await page.emulateMedia({ colorScheme: 'dark' });
  const charts = {
    days: ['', 'Code :a1, 2026-12-01, 2d', 'Review :after a1, 2d'],
    weeks: ['', 'Code :a1, 2026-12-01, 12d', 'Review :after a1, 9d'],
    months: ['', 'Code :a1, 2026-08-01, 100d', 'Review :after a1, 90d'],
    own: ['axisFormat %A %e %B', 'Code :a1, 2026-12-01, 12d', 'Review :after a1, 9d'],
    top: ['topAxis', 'Code :a1, 2026-12-01, 12d', 'Review :after a1, 9d'],
    night: ['dateFormat YYYY-MM-DD HH:mm', 'Code :a1, 2026-12-01 21:00, 12h', 'Review :after a1, 12h'],
  };
  const bad = [];
  for (const [size, width, height] of [['panel', 1440, 900], ['phone', 390, 844]]) {
    await page.setViewportSize({ width, height });
    for (const [name, lines] of Object.entries(charts)) {
      const f = await send(`${size} ${name}:\n${F}mermaid artifact panel Plan ${size} ${name}\ngantt\n  dateFormat YYYY-MM-DD\n  ${lines.filter(Boolean).join('\n  ')}\n${F}`);
      await f.locator('pre.mermaid svg').waitFor({ timeout: 15000 });
      // Each axis' dates that show, left to right: which, and the smallest gap between two.
      const axes = await f.locator('pre.mermaid svg').evaluate((el) => [...el.querySelectorAll('g.grid')].map((axis) => {
        const dates = [...axis.querySelectorAll('text')].filter((n) => getComputedStyle(n).display !== 'none'), boxes = dates.map((n) => n.getBoundingClientRect());
        return { dates: dates.map((n) => n.textContent), ticks: axis.querySelectorAll('line').length, gap: Math.min(...boxes.slice(1).map((b, i) => b.left - boxes[i].right)) };
      }));
      await shot(`gantt-${size}-${name}`);
      // Mermaid draws a line at noon too here: the dates shown are the midnight lines', every second one on a phone.
      if (name === 'days') assert.deepEqual(axes[0].dates, (size === 'phone' ? [1, 3, 5] : [1, 2, 3, 4, 5]).map((d) => '2026-12-0' + d));
      if (axes.length !== (name === 'top' ? 2 : 1) || axes.some((a) => a.dates.length < 2 || a.gap <= 0)) bad.push(`${size} ${name} ${JSON.stringify(axes)}`);
    }
    // A class may carry the style name Mermaid gives the axis: its members are no dates, and all of them show.
    const f = await send(`${size} class:\n${F}mermaid artifact panel Class ${size}\nclassDiagram\n  class Layout:::grid {\n    +int columns\n    +int rows\n    +draw()\n  }\n  classDef grid fill:#eef\n${F}`);
    await f.locator('pre.mermaid svg g.grid').first().waitFor({ timeout: 15000 });
    const hidden = await f.locator('pre.mermaid svg').evaluate((el) => [...el.querySelectorAll('text')].filter((n) => getComputedStyle(n).display === 'none').map((n) => n.textContent));
    if (hidden.length) bad.push(`${size} class: hidden ${hidden}`);
    await shot(`gantt-${size}-class`);
  }
  assert.deepEqual(bad, [], 'at least two dates on every axis, with a gap between them, and no text of a class hidden');
});

// The frame's CSP lets inline scripts run (an HTML artifact needs them), so what keeps a diagram's text from running code is
// Mermaid itself, at the securityLevel P9 sets. The diagram below asks for a looser one twice.
test('/next desktop: a Mermaid diagram cannot run code or loosen its own security level', { timeout: 120000 }, async (t) => {
  const { send } = await open(t);
  const f = await send(`flow:\n${F}mermaid artifact panel Hostile
---
config:
  securityLevel: loose
---
%%{init: {"securityLevel": "loose", "htmlLabels": true, "flowchart": {"htmlLabels": true}}}%%
flowchart LR
  A["Ask <img src=x onerror='window.ran=1'><script>window.ran=1</script>"] --> B[Build] --> C[Check] --> D[Docs]
  A --> E["<iframe srcdoc='<script>parent.ran=1</script>'></iframe>End"]
  D --> F["<scr<span>ipt>window.ran=1</span></scr<span>ipt>Then</span><im<code>g src=x onerror='window.ran=1'>Last</code>"]
  click B "javascript:window.ran=1"
  click C call pwn()
  click D href "https://example.com/docs"
${F}`);
  const svg = f.locator('pre.mermaid svg');
  await svg.waitFor({ timeout: 15000 });
  assert.match(await svg.textContent(), /Ask.*Build.*Check.*Docs/s, 'the diagram itself is drawn');
  await f.locator('body').evaluate(() => { window.pwn = () => { window.ran = 1; }; }); // what the click callback names
  const found = await svg.evaluate((el) => ({ bad: [...el.querySelectorAll('script, iframe, object, embed')].map((n) => n.tagName),
    handlers: [...el.querySelectorAll('*')].flatMap((n) => n.getAttributeNames()).filter((n) => /^on/i.test(n)),
    links: [...el.querySelectorAll('a')].map((a) => a.getAttribute('href') ?? a.getAttribute('xlink:href') ?? '').filter((h) => /^\s*(javascript|data|vbscript):/i.test(h)) }));
  assert.deepEqual(found, { bad: [], handlers: [], links: [] });
  for (const name of ['Build', 'Check']) await svg.getByText(name, { exact: true }).first().click();
  await sleep(500);
  assert.equal(await f.locator('body').evaluate(() => window.ran), undefined, 'nothing in the diagram ran');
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
  const f = await send(`probe:\n${F}html artifact panel Probe\n${probe}\n${F}`);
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

// The Changes tab on a chat's edit calls: newest first, lines counted over a file's finished writes (a failed one is left
// out), what its newest write did; a v2 deleted file stays Deleted after a status-only completion and a later update for
// another file; a renamed one says where it came from. The diff is read-only and steps through every write.
test('/next desktop: the Changes tab counts, labels and shows each changed file read-only', { timeout: 120000 }, async (t) => {
  const { page, shot, list, view } = await open(t, [['mc13 writes', 'mc13 done'], ['v2 kinds', 'v2 kinds done'], ['v2 delete then done', 'v2 delete done']]);
  const panel = await list();
  const changes = panel.getByRole('tab', { name: /^Changes/ });
  assert.equal(await panel.getByText(/^Files changed through the shell/).count(), 0, 'the shell note is not on the Artifacts tab');
  await changes.click();
  const rows = panel.locator('[data-slot="changes-list"] > div > button');
  await rows.first().waitFor({ timeout: 15000 });
  // other.md and gone.md come from one edit call, so their order between them is not asserted.
  const texts = await rows.allInnerTexts().then((l) => l.map((r) => r.replace(/\s+/g, ' ').trim()));
  assert.deepEqual([...texts.slice(0, 2).sort(), ...texts.slice(2)], [
    'Diff gone.md +0 -2 Deleted', 'Diff other.md +1 -1 Edited', 'Diff moved.md +1 -1 Edited',
    'Diff redo.md +4 -2 Created, edited ×1', 'Diff notes.md +2 -1 Edited ×2', 'Diff new.md +4 -1 Created, edited ×1']);
  assert.equal(await rows.filter({ hasText: 'new.md' }).locator('[title$="in this chat"]').getAttribute('title'), '4 lines added, 1 removed, over 2 writes in this chat');
  const colour = (sel) => rows.filter({ hasText: 'notes.md' }).locator(sel).evaluate((e) => getComputedStyle(e).color);
  assert.notEqual(await colour('.text-success'), await colour('.text-destructive'), 'added and removed in different colours');
  assert.equal(await panel.getByText(/^Files changed through the shell are listed only/).isVisible(), true, 'the shell note is under the list');
  // A deleted file opens no Dev and goes to no chat.
  const tools = (name) => rows.filter({ hasText: name }).locator('xpath=following-sibling::span[1]').getByRole('button').allInnerTexts();
  assert.deepEqual(await tools('gone.md'), ['Copy path']);
  assert.ok((await tools('moved.md')).includes('Send to chat'));
  await shot('next-changes');
  const diff = async (name) => { await rows.filter({ hasText: name }).click(); await view.waitFor(); return page.frameLocator('[data-slot="artifact-view"] iframe').locator('pre'); };
  const pre = await diff('new.md');
  assert.match(await pre.innerText({ timeout: 15000 }), /@@ Edit 1 of 2 @@[\s\S]*@@ Edit 2 of 2 @@/, 'the diff view steps through both writes');
  assert.equal(await view.locator('iframe').getAttribute('sandbox'), 'allow-scripts');
  assert.equal(await page.frameLocator('[data-slot="artifact-view"] iframe').locator('[contenteditable], textarea, input').count(), 0, 'nothing in the diff is editable');
  assert.equal(await view.getByRole('button', { name: /Apply/ }).count(), 0, 'no Apply');
  await shot('next-changes-diff');
  await putAway(page, 'artifact-view');
  if (!await rows.first().isVisible()) { await list(); await changes.click(); }
  assert.match(await (await diff('moved.md')).innerText({ timeout: 15000 }), /^Renamed from was\.md\n@@ -1 \+1 @@\n- a\n\+ b/);
});

// A chat's artifact stays listed after the chat compacts and works on past what a reload loads, and it still opens.
test('/next desktop: an artifact is still listed after its chat compacts and the window reloads', { timeout: 150000 }, async (t) => {
  const { page, shot, list, turn, view } = await open(t, [[`Here:\n${F}markdown artifact panel Release notes\n# Shipped\n\nThe list works.\n${F}`, 'echo:Here']]);
  await page.getByRole('button', { name: 'Artifacts (1)' }).waitFor({ timeout: 15000 });
  await turn('compact', 'after compact');
  await turn('many steps', 'All steps done.');
  await page.reload();
  await page.locator('[data-slot="sidebar-thread-card"]', { hasText: 'Artifacts' }).click({ timeout: 30000 });
  await page.getByText('All steps done.').first().waitFor({ timeout: 15000 });
  assert.equal(await page.getByText('The list works.').count(), 0, 'the artifact\'s reply is not loaded');
  const panel = await list();
  const row = panel.getByRole('tabpanel').getByRole('button', { name: /Release notes/ });
  assert.equal(await row.count(), 1);
  await shot('next-artifacts-after-compact');
  await row.click();
  await view.waitFor();
  await page.frameLocator('[data-slot="artifact-view"] iframe').getByRole('heading', { name: 'Shipped' }).waitFor({ timeout: 15000 });
});

// One row per title with its version count, opening the newest; a re-sent older version becomes the newest; the same text
// as another type is another version.
test('/next desktop: the list shows one row per title with its versions; a re-sent one is the newest', { timeout: 150000 }, async (t) => {
  const { page, shot, send, list, view, turn } = await open(t);
  const md = (title, body) => `${F}markdown artifact panel ${title}\n${body}\n${F}`;
  // The same artifact sent again opens nothing by itself (each opens once), so it goes from the daemon; r1, r2 tell the replies apart.
  const again = async (n, text) => { if (await view.count()) { await putAway(page, 'artifact-view'); } await turn(n + '\n' + text, `echo:${n}\n`); await page.getByText(`echo:${n}`).waitFor(); }; // on screen: the list has re-sorted
  await send(md('P9 checklist', '# One')); await again('r1', md('P9 checklist', '# One')); await send(md('P9 checklist', '# Two')); await send(md('Other notes', '# Other'));
  const frame = page.frameLocator('[data-slot="artifact-view"] iframe');
  const pick = async (title) => {
    if (await view.count()) { await putAway(page, 'artifact-view'); }
    const rows = (await list()).getByRole('tabpanel').getByRole('button').filter({ hasText: title });
    await rows.first().waitFor({ timeout: 10000 });
    const texts = await rows.allInnerTexts();
    await rows.first().click(); await view.waitFor();
    return texts.map((r) => r.replace(/\s+/g, ' ').trim());
  };
  assert.deepEqual(await pick('P9 checklist'), ['P9 checklist · 2 versions Markdown'], 'one row for the title, with its two different versions');
  await shot('next-artifact-versions-row');
  assert.equal(await view.getByRole('heading').innerText(), 'P9 checklist · version 2 of 2');
  await frame.getByRole('heading', { name: 'Two' }).waitFor({ timeout: 15000 });
  await view.getByRole('button', { name: 'Older version' }).click();
  await frame.getByRole('heading', { name: 'One' }).waitFor({ timeout: 15000 });
  await again('r2', md('P9 checklist', '# One'));
  assert.deepEqual(await pick('P9 checklist'), ['P9 checklist · 2 versions Markdown'], 'a re-sent older version: still one row');
  assert.equal(await view.getByRole('heading').innerText(), 'P9 checklist · version 2 of 2');
  await frame.getByRole('heading', { name: 'One' }).waitFor({ timeout: 15000 });
  await send(`${F}html artifact panel Same text\n<b>same</b>\n${F}`); await send(md('Same text', '<b>same</b>'));
  await pick('Same text');
  assert.equal(await view.getByRole('heading').innerText(), 'Same text · version 2 of 2', 'the same text as another type is another version');
  await view.getByRole('button', { name: 'Older version' }).click();
  await view.getByRole('heading', { name: 'Same text · version 1 of 2' }).waitFor();
});

// An open artifact stays open through replies in its chat and another, and through a new version while a comment is being
// typed on it; its tab stays through a turn's end, takes the version the agent sends again, and is there after a trip to
// another chat, where it is not shown.
test('/next desktop: an open artifact stays through replies, and its tab shows only in its own chat', { timeout: 150000 }, async (t) => {
  const { page, shot, send, view, turn, extra: other } = await open(t, [], async (instance) => {
    const other = (await call(instance, '/chat', 'POST', { provider: 'claude' })).conversation;
    await call(instance, `/chat/${other}/prompt`, 'POST', { text: 'title Other' }); // no reply; the card shows the title
    return other;
  });
  await send(`${F}html artifact panel Box stays\n<h1>Panel</h1>\n${F}`);
  await turn('more words', 'echo:more words');
  await turn('other chat words', 'echo:other chat words', other);
  await sleep(1500);
  assert.equal(await view.isVisible(), true, 'still open after replies here and in another chat');
  // A comment being typed holds the open version: a new one of the same title waits, and the typed text stays.
  const comment = view.getByRole('textbox', { name: 'Comment' });
  await comment.fill('Half typed');
  const typed = `Typed:\n${F}html artifact panel Box stays\n<h1>Panel, newer</h1>\n${F}`;
  await turn(typed, 'echo:' + typed);
  await sleep(1500);
  assert.equal(await comment.inputValue(), 'Half typed', 'the typed comment is kept');
  await page.frameLocator('[data-slot="artifact-view"] iframe').getByRole('heading', { name: 'Panel', exact: true }).waitFor({ timeout: 5000 });
  await comment.fill('');
  await turn('a turn without an artifact', 'echo:a turn');
  assert.equal(await view.isVisible(), true, 'still open after a turn ends');
  const again = `Again:\n${F}html artifact panel Box stays\n<h1>Panel, again</h1>\n${F}`;
  await turn(again, 'echo:' + again);
  await page.frameLocator('[data-slot="artifact-view"] iframe').getByRole('heading', { name: 'Panel, again' }).waitFor({ timeout: 15000 });
  assert.equal(await page.locator('[data-slot="side-tab"]').count(), 1, 'its new version is the same tab');
  await page.locator('[data-slot="sidebar-thread-card"]', { hasText: 'Other' }).click();
  await view.waitFor({ state: 'detached' });
  await shot('next-tab-other-chat');
  await page.locator('[data-slot="sidebar-thread-card"]', { hasText: 'Artifacts' }).click();
  await view.waitFor();
  await shot('next-tab-back');
  assert.match(await view.getByRole('heading').innerText(), /^Box stays/);
});

// Send to chat puts a changed file in the box as a chip of its name (its path on hover, no reply to jump to, the box
// focused), once; × removes only that chip; the message carries the path and the typed text. Create PR asks the agent once
// for a double click, and leaves the box's text and chip alone.
test('/next desktop: Send to chat adds a file chip once; Create PR asks once and leaves the box alone', { timeout: 120000 }, async (t) => {
  const { page, shot, list, replies, instance, id } = await open(t, [['mc13 writes', 'mc13 done']]);
  const panel = await list();
  await panel.getByRole('tab', { name: /^Changes/ }).click();
  const rows = panel.locator('[data-slot="changes-list"] > div');
  const sendTo = (name) => rows.filter({ hasText: name }).getByRole('button', { name: 'Send to chat' });
  const dock = page.locator('[data-slot="chat-main"] [data-slot="chat-dock"]'), box = dock.locator('textarea'), chips = dock.locator('[data-slot="quote-chip"]');
  await sendTo('notes.md').click();
  await chips.first().waitFor({ timeout: 5000 });
  assert.equal((await chips.first().innerText()).trim(), 'notes.md', 'the chip shows the file name');
  assert.match(await chips.first().locator('[title$="notes.md"]').getAttribute('title'), /notes\.md$/, 'its path on hover');
  assert.equal(await chips.first().getByRole('button', { name: 'Show the quoted reply' }).count(), 0, 'a file chip has no reply to jump to');
  await page.waitForFunction(() => document.activeElement?.closest('[data-slot="chat-dock"]'), null, { timeout: 3000 }); // the box has focus
  await sendTo('notes.md').click(); await sleep(300);
  assert.equal(await chips.count(), 1, 'the same file is in the box once');
  await sendTo('new.md').click();
  await chips.nth(1).waitFor({ timeout: 5000 });
  await chips.nth(1).getByRole('button', { name: 'Remove quote' }).click();
  await chips.nth(1).waitFor({ state: 'detached' });
  assert.deepEqual(await chips.allInnerTexts().then((l) => l.map((x) => x.trim())), ['notes.md'], '× removes only its chip');
  await box.fill('my own words');
  await shot('next-send-to-chat');
  const asks = async () => (await replies()).filter((r) => r.startsWith('echo:Create a pull request')).length;
  await panel.getByRole('button', { name: 'Create PR' }).dblclick();
  for (const end = Date.now() + 15000; !(await asks()); await sleep(200)) assert.ok(Date.now() < end, 'Create PR reached the agent');
  await sleep(1500);
  assert.equal(await asks(), 1, 'two clicks: one request');
  assert.equal(await box.inputValue(), 'my own words', 'the box keeps its text');
  assert.equal(await chips.count(), 1, 'and its chip');
  await box.press('Enter');
  let sent;
  for (const end = Date.now() + 15000; !(sent = (await replies()).find((r) => r.startsWith('echo:') && r.includes('my own words'))); await sleep(200)) assert.ok(Date.now() < end, 'sent');
  assert.ok(sent.includes('notes.md'), sent);
  assert.ok(!sent.includes('new.md'), 'the removed chip is not sent');
  await chips.first().waitFor({ state: 'detached', timeout: 5000 }); // the chip went with the message
  // A turn running from elsewhere (the daemon would refuse Create PR, turn-running): the button is off, and nothing more is asked.
  await call(instance, `/chat/${id}/prompt`, 'POST', { text: 'tool-echo slow' });
  const running = async () => { for (let after = 0, pg; (pg = await call(instance, `/chat/events?after=${after}&only=${id}`)).events.length; after = pg.cursor) if (pg.events.some((e) => e.data?.toolCallId === 'echo-1')) return true; return false; };
  for (const end = Date.now() + 15000; !(await running()); await sleep(200)) assert.ok(Date.now() < end, 'the slow turn started');
  assert.equal(await panel.getByRole('button', { name: 'Create PR' }).isDisabled(), true);
  assert.equal(await asks(), 1, 'nothing more was sent');
});

// Open in Dev on a changed file: offered only for an absolute path inside the workspace; it asks main for the file's absolute
// path at its first changed line (from the hunk, a whole-file text, or the line the agent reported), a backslash in a Linux
// name kept. Main refuses an outside path, a relative one, line 0 and a folder. Dev off in Settings: no button.
test('/next desktop: Open in Dev asks for the first changed line; main refuses what p9 edit refuses; Dev off hides it', { timeout: 120000 }, async (t) => {
  const { app, page, shot, list, extra: ws } = await open(t, [['v2 diff out', 'v2 edited']], async (instance) => instance.workspace);
  const panel = await list();
  await panel.getByRole('tab', { name: /^Changes/ }).click();
  const rows = panel.locator('[data-slot="changes-list"] > div');
  const dev = (name) => rows.filter({ hasText: name }).getByRole('button', { name: 'Open in Dev' });
  await dev('kept.md').waitFor({ timeout: 15000 });
  assert.equal(await rows.filter({ hasText: 'p9-outside.md' }).count(), 1);
  assert.equal(await dev('p9-outside.md').count(), 0, 'a file outside the workspace has no Open in Dev');
  assert.equal(await rows.filter({ hasText: 'rel.md' }).count(), 1);
  assert.equal(await dev('rel.md').count(), 0, 'a relative path has no Open in Dev');
  for (const [p, line] of [['/etc/hostname', 1], ['proj/kept.md', 1], [path.join(ws, 'proj', 'kept.md'), 0], [path.join(ws, 'proj'), 1]])
    assert.deepEqual(await page.evaluate(([p, line]) => window.p9.openInDev(p, line), [p, line]), { ok: false }, JSON.stringify([p, line]));
  await app.evaluate(({ ipcMain }) => { globalThis.asked = []; ipcMain.removeHandler('p9:open-in-dev'); ipcMain.handle('p9:open-in-dev', (_e, a) => { globalThis.asked.push(a); return { ok: false }; }); });
  const ask = async (name) => {
    const n = await app.evaluate(() => globalThis.asked.length);
    await dev(name).click();
    for (const end = Date.now() + 5000; (await app.evaluate(() => globalThis.asked.length)) === n; await sleep(100)) assert.ok(Date.now() < end, 'asked for ' + name);
    return app.evaluate(() => globalThis.asked.at(-1));
  };
  assert.deepEqual(await ask('kept.md'), { path: path.join(ws, 'proj', 'kept.md'), line: 4 }, 'the hunk starts at 3 with one context row');
  assert.equal((await ask('whole.md')).line, 5, 'whole-file text: the first changed line');
  assert.equal((await ask('whole2.md')).line, 5, 'whole-file text with a reported line: that line');
  assert.equal((await ask('frag.md')).line, 40, 'an edited piece: the reported line');
  assert.equal((await ask('b.md')).path, path.join(ws, 'proj', 'a\\b.md'), 'the name as the agent wrote it');
  await shot('next-open-in-dev');
  await page.getByRole('button', { name: 'Settings', exact: true }).first().click();
  const win = page.locator('[data-slot="settings-window"]');
  await win.getByRole('navigation', { name: 'Settings pages' }).getByRole('button', { name: 'Dev Focus' }).click();
  await win.getByRole('checkbox', { name: 'Dev Focus' }).click();
  await page.waitForFunction(() => document.querySelector('[role="checkbox"][aria-label="Dev Focus"]')?.getAttribute('aria-checked') === 'false', null, { timeout: 10000 });
  await page.keyboard.press('Escape'); await win.waitFor({ state: 'detached' });
  const panel2 = await list();
  if (!(await panel2.locator('[data-slot="changes-list"]').count())) await panel2.getByRole('tab', { name: /^Changes/ }).click();
  await rows.filter({ hasText: 'kept.md' }).waitFor();
  assert.equal(await panel2.getByRole('button', { name: 'Open in Dev' }).count(), 0, 'Dev off: no Open in Dev');
});

// Comments on the Plan view: picked text and a comment go back as one message under "Plan"; a comment is text, never HTML;
// the comments and an unsent draft are kept when the plan is closed and opened again.
test('/next desktop: the plan bar opens the Plan; its comments are text, kept on reopen with the draft, sent as one message', { timeout: 120000 }, async (t) => {
  const { page, shot, view, replies } = await open(t);
  const box = page.locator('[data-slot="chat-main"] [data-slot="chat-dock"] textarea');
  await box.fill('plan'); await box.press('Enter');
  await page.locator('[data-slot="goal-bar"]').waitFor({ timeout: 20000 });
  const frame = page.frameLocator('[data-slot="artifact-view"] iframe'), notes = view.locator('[data-slot="artifact-notes"]');
  const openPlan = async () => {
    if (!(await page.locator('[data-slot="goal-bar-plan"]').isVisible())) await page.locator('[data-slot="goal-bar"]').getByRole('button').first().click();
    await page.locator('[data-slot="goal-bar-plan"]').click();
    await view.getByRole('heading', { name: 'Plan' }).waitFor({ timeout: 10000 });
    await frame.locator('s', { hasText: 'Read the chat ledger' }).waitFor({ timeout: 15000 });
  };
  await openPlan();
  await frame.locator('li', { hasText: 'Pin the plan' }).evaluate((li) => { const r = document.createRange(); r.selectNodeContents(li); getSelection().removeAllRanges(); getSelection().addRange(r); });
  await view.locator('[data-slot="artifact-pick"]').waitFor({ timeout: 5000 });
  const comment = view.getByRole('textbox', { name: 'Comment' });
  await comment.fill('Do <b>this</b> first.');
  await view.getByRole('button', { name: 'Add comment' }).click();
  await notes.locator('li').first().waitFor();
  assert.equal(await notes.locator('b').count(), 0, 'a comment is text');
  assert.match(await notes.locator('li').first().innerText(), /Do <b>this<\/b> first\./);
  await comment.fill('Kept draft.');
  await putAway(page, 'artifact-view');
  await openPlan();
  assert.deepEqual([await notes.locator('li').count(), await comment.inputValue()], [1, 'Kept draft.'], 'the comment and the draft are kept on reopen');
  await shot('next-plan-comments');
  await comment.fill('');
  await view.getByRole('button', { name: 'Send comments' }).click();
  let got;
  for (const end = Date.now() + 20000; !(got = (await replies()).find((r) => r.startsWith('echo:Comments on'))); await sleep(200)) assert.ok(Date.now() < end, 'the comments were sent');
  assert.match(got, /^echo:Comments on "Plan":\n\n> Pin the plan above the composer[^\n]*\n\nDo <b>this<\/b> first\.$/, got);
});

// A block with no mode word is a visual reply: drawn in the reply at the chat's width, in the same sandboxed frame, with P9's
// type and colours put in. A tall one stops at the cap until Show all; full screen opens the artifact view and Esc comes back.
// A Markdown table's number columns align right, in the reply and in a visual. Light, dark and a narrow window are shot.
test('/next desktop: a visual reply draws inline with Show all and full screen; tables align their numbers', { timeout: 150000 }, async (t) => {
  const table = '| Step | Time | Share |\n|---|---|---|\n| Install | 1,240 ms | 12% |\n| Build | 8.1 s | 80% |\n| Test | 820 ms | 8% |';
  const tall = `<h2>Build log</h2><div style="height:900px;border-left:2px solid var(--p9-line)"></div><p id="end">end of the log</p>`;
  const chart = `<table><tr><th>Day</th><th>Runs</th><th>Failed</th></tr><tr><td>Mon</td><td data-num>12</td><td data-num>1</td></tr><tr><td>Tue</td><td data-num>9</td><td data-num>0</td></tr></table><p>Read <a id="a" href="#">more</a></p>`;
  const reply = `Here:\n\n${table}\n\n${F}html artifact Week\n${chart}\n${F}\n\n${F}html artifact Tall log\n${tall}\n${F}\n\n${F}html artifact Broken\n<script>throw new Error('boom')</script>\n${F}\n`;
  const { page, shot, view } = await open(t, [[reply, 'echo:Here']]);
  const errors = []; page.on('pageerror', (e) => errors.push(e.message));
  const visuals = page.locator('[data-slot="visual"]');
  const week = visuals.filter({ hasText: 'Week' }), log = visuals.filter({ hasText: 'Tall log' });
  await week.frameLocator('iframe').locator('#a').waitFor({ timeout: 20000 });
  await log.frameLocator('iframe').locator('#end').waitFor({ state: 'attached', timeout: 20000 });
  assert.equal(await visuals.count(), 3, 'each block is drawn in the reply');
  assert.equal(await view.count(), 0, 'nothing opens over the chat');
  for (const f of await visuals.locator('iframe').all()) assert.equal(await f.getAttribute('sandbox'), 'allow-scripts');
  // Full width of the reply, and the height follows the content: a short one is short, a tall one stops at the cap.
  const md = await page.locator('[data-md]').filter({ hasText: 'Install' }).boundingBox();
  const wb = await week.locator('iframe').boundingBox(), lb = () => log.locator('iframe').boundingBox();
  assert.ok(wb.width >= md.width - 2, `full width: ${wb.width} of ${md.width}`);
  assert.ok(wb.height < 300, `a short visual is short: ${wb.height}`);
  await page.waitForFunction(() => [...document.querySelectorAll('[data-slot="visual"]')].some((v) => v.textContent.includes('Show all')), null, { timeout: 10000 });
  assert.ok((await lb()).height <= 642, `capped: ${(await lb()).height}`);
  await shot('next-visual-inline-dark');
  await log.getByRole('button', { name: 'Show all' }).click();
  await page.waitForFunction(() => [...document.querySelectorAll('[data-slot="visual"] iframe')].some((f) => f.getBoundingClientRect().height > 900), null, { timeout: 5000 });
  await log.getByRole('button', { name: 'Show less' }).click();
  // The theme is P9's: the kit's type, the blue for links, and numbers right in a visual's table.
  const inFrame = await week.frameLocator('iframe').locator('body').evaluate((b) => ({ font: getComputedStyle(b).fontFamily,
    link: getComputedStyle(b.querySelector('#a')).color, num: getComputedStyle(b.querySelector('[data-num]')).textAlign }));
  assert.match(inFrame.font, /Inter/, 'the frame has P9\'s type');
  assert.equal(inFrame.num, 'right');
  const ring = 'rgb(140, 166, 236)'; // P9's starlight blue: the dark theme's --ring
  assert.equal(inFrame.link, ring, 'a link in a visual is P9\'s blue');
  // A Markdown table in the reply: the Time and Share columns are numbers, the Step column is not.
  const cells = await page.locator('[data-md] table').first().evaluate((tb) => [...tb.querySelectorAll('th, td')].map((c) => [c.textContent.trim(), c.getAttribute('align') === 'right', getComputedStyle(c).textAlign]));
  assert.deepEqual(cells.filter((c) => c[1]).map((c) => c[0]), ['Time', 'Share', '1,240 ms', '12%', '8.1 s', '80%', '820 ms', '8%']);
  assert.ok(cells.every((c) => (c[2] === 'right') === c[1]), JSON.stringify(cells));
  // A visual that fails says so in red under its frame.
  await visuals.filter({ hasText: 'Broken' }).getByRole('alert').filter({ hasText: 'boom' }).waitFor({ timeout: 10000 });
  // Full screen opens the artifact view over the window; Esc comes back to the reply.
  await log.getByRole('button', { name: 'Full screen: Tall log' }).click();
  await page.locator('[data-slot="artifact-view"][data-full]').waitFor({ timeout: 10000 });
  await page.frameLocator('[data-slot="artifact-view"] iframe').locator('#end').waitFor({ timeout: 15000 });
  await putAway(page, 'artifact-view');
  assert.equal(await visuals.count(), 3, 'still in the reply');
  // Light: the page's theme switch re-themes the drawn frames in place.
  await page.evaluate(() => document.documentElement.classList.remove('dark'));
  await page.waitForTimeout(500); // the theme's colour fade
  await page.locator('[data-md]').filter({ hasText: 'Install' }).scrollIntoViewIfNeeded();
  await shot('next-visual-inline-light');
  assert.equal(await week.frameLocator('iframe').locator('#a').evaluate((a) => getComputedStyle(a).color), 'rgb(58, 95, 200)', 'the frame took the light theme in place: links blue, not the light theme\'s grey --ring');
  await page.evaluate(() => document.documentElement.classList.add('dark'));
  await page.waitForTimeout(500);
  await page.setViewportSize({ width: 390, height: 844 });
  await week.scrollIntoViewIfNeeded();
  await shot('next-visual-inline-narrow');
  assert.deepEqual(errors.filter((e) => e !== 'boom'), [], 'only the Broken visual\'s own error, which its frame reports');
});

test('/next desktop: a visual that streams in draws once its block closes, in one frame; a page that fills the window does not grow', { timeout: 150000 }, async (t) => {
  const { page, turn } = await open(t);
  const errors = []; page.on('pageerror', (e) => errors.push(e.message));
  // Every frame and every error line added to the chat from here on.
  await page.evaluate(() => { window.made = 0; window.alerts = 0; new MutationObserver((ms) => { for (const m of ms) for (const n of m.addedNodes) if (n.nodeType === 1) {
    if (n.matches('[data-slot="visual"] iframe') || n.querySelector('[data-slot="visual"] iframe')) window.made++;
    if (n.matches('[data-slot="visual"] [role="alert"]') || n.querySelector('[data-slot="visual"] [role="alert"]')) window.alerts++;
  } }).observe(document.body, { childList: true, subtree: true }); });
  // Mermaid, 12 characters at a time: a half-written graph is not drawn (it would fail), and the text after it re-draws nothing.
  const flow = `${F}mermaid artifact Flow\ngraph TD\n  Start --> Build\n  Build --> Test\n  Test --> Ship\n${F}`;
  await turn(`slow 12\nHere:\n\n${flow}\n\nThat is the whole pipeline, from the first commit to the release.`, 'Here');
  const visual = page.locator('[data-slot="visual"]').filter({ hasText: 'Flow' });
  await page.locator('[data-reply]').filter({ hasText: 'to the release.' }).waitFor({ timeout: 20000 });
  await visual.frameLocator('iframe').locator('svg').first().waitFor({ timeout: 20000 });
  await page.waitForTimeout(500);
  assert.deepEqual(await page.evaluate(() => ({ made: window.made, alerts: window.alerts })), { made: 1, alerts: 0 }, 'one frame, drawn once, and no error on the way');
  // A page whose body is the window's height: its frame reports its own height plus the margins, so following it would
  // grow without end. It settles short, with no Show all.
  await turn(`Here:\n\n${F}html artifact Window page\n<style>body{min-height:100vh}</style><p id="x">One line</p>\n${F}\n`, 'echo:Here');
  const full = page.locator('[data-slot="visual"]').filter({ hasText: 'Window page' });
  await full.frameLocator('iframe').locator('#x').waitFor({ timeout: 20000 });
  await page.waitForTimeout(1000);
  const h1 = (await full.locator('iframe').boundingBox()).height;
  await page.waitForTimeout(1500);
  const h2 = (await full.locator('iframe').boundingBox()).height;
  assert.equal(h2, h1, `it settled: ${h1} then ${h2}`);
  assert.ok(h1 < 640, `short: ${h1}`);
  assert.equal(await full.getByRole('button', { name: 'Show all' }).count(), 0);
  // A page that really grows in equal steps (a row per click) keeps growing: only an overshoot that answers the frame's own
  // resize at once is the window-tall loop.
  const rows = `<button id="add">Add</button><div id="list"></div><script>document.getElementById('add').onclick = () => document.getElementById('list').insertAdjacentHTML('beforeend', '<div style="height:30px">row</div>')</script>`;
  await turn(`Here:\n\n${F}html artifact Rows\n${rows}\n${F}\n`, 'echo:Here');
  const list = page.locator('[data-slot="visual"]').filter({ hasText: 'Rows' });
  await list.frameLocator('iframe').locator('#add').waitFor({ timeout: 20000 });
  await list.frameLocator('iframe').locator('#add').click(); // past the box's 64 px floor first
  await page.waitForTimeout(1000);
  const r0 = (await list.locator('iframe').boundingBox()).height;
  for (let n = 0; n < 3; n++) { await list.frameLocator('iframe').locator('#add').click(); await page.waitForTimeout(700); }
  const r3 = (await list.locator('iframe').boundingBox()).height;
  assert.ok(Math.abs(r3 - r0 - 90) <= 4, `three 30 px rows: ${r0} then ${r3}`);
  assert.deepEqual(errors, []);
});
test('/next desktop: a visual draws a d3 chart with p9:charts; one that fails tells the agent once, and a reply to that never does', { timeout: 150000 }, async (t) => {
  const FAILED = 'A visual in your reply failed to draw. Fix it and send it again:';
  // The window opens on a reply to a failure report that fails again: it shows its error and sends nothing (no loop).
  const again = `${FAILED} "Old"\n${F}html artifact Again\n<script>throw new Error('again')</script>\n${F}\n`;
  const { page, shot, turn, replies } = await open(t, [[again, 'echo:A visual']]);
  const errors = []; page.on('pageerror', (e) => errors.push(e.message));
  const visuals = page.locator('[data-slot="visual"]');
  await visuals.filter({ hasText: 'Again' }).getByRole('alert').filter({ hasText: 'again' }).waitFor({ timeout: 20000 });
  await page.waitForTimeout(3000);
  const reports = async () => (await replies()).filter((r) => r.startsWith('echo:' + FAILED)).length;
  assert.equal(await reports(), 1, 'the reply to a report sends no report of its own');
  // A new turn: a d3 bar chart and a broken visual. The chart draws with window.d3 in P9's blue; the broken one reports once.
  const bars = `<script src="p9:charts"></script><div id="c"></div><script>
d3.select('#c').append('svg').attr('width', 300).attr('height', 120).selectAll('rect').data([3, 7, 5]).join('rect')
  .attr('x', (d, i) => i * 40).attr('y', (d) => 120 - d * 15).attr('width', 30).attr('height', (d) => d * 15).style('fill', 'var(--p9-blue)');
</script>`;
  await turn(`Here:\n\n${F}html artifact Runs chart\n${bars}\n${F}\n\n${F}html artifact Broken\n<script>throw new Error('boom')</script>\n${F}\n`, 'echo:Here');
  const chart = visuals.filter({ hasText: 'Runs chart' }).frameLocator('iframe');
  await chart.locator('svg rect').nth(2).waitFor({ timeout: 20000 });
  const drawn = await chart.locator('body').evaluate((b) => ({ d3: window.d3?.version, n: b.querySelectorAll('rect').length, fill: getComputedStyle(b.querySelector('rect')).fill }));
  assert.deepEqual(drawn, { d3: drawn.d3, n: 3, fill: 'rgb(140, 166, 236)' });
  assert.match(drawn.d3 ?? '', /^7\./, 'window.d3 is d3 7');
  assert.equal(await visuals.filter({ hasText: 'Runs chart' }).getByRole('alert').count(), 0, 'the refused p9:charts tag is no error');
  await visuals.filter({ hasText: 'Broken' }).getByRole('alert').filter({ hasText: 'boom' }).waitFor({ timeout: 10000 });
  for (const end = Date.now() + 20000; await reports() < 2; await page.waitForTimeout(200)) assert.ok(Date.now() < end, 'the failure was reported');
  const sent = (await replies()).filter((r) => r.startsWith('echo:' + FAILED)).at(-1);
  assert.match(sent, /"Broken": .*boom/, sent);
  await visuals.filter({ hasText: 'Runs chart' }).scrollIntoViewIfNeeded();
  await shot('next-visual-chart-dark');
  await page.evaluate(() => document.documentElement.classList.remove('dark'));
  await page.waitForTimeout(500); // the theme's colour fade
  assert.equal(await chart.locator('rect').first().evaluate((r) => getComputedStyle(r).fill), 'rgb(58, 95, 200)', 'the bars take the light blue in place');
  await shot('next-visual-chart-light');
  await page.waitForTimeout(3000);
  assert.equal(await reports(), 2, 'one report, not one per draw');
  assert.deepEqual(errors.filter((e) => e !== 'again' && e !== 'boom'), [], 'only the two broken visuals\' own errors, which their frames report');
});
test('/next desktop: a visual shows a local picture from the chat\'s folder, copied at the turn\'s end, and nothing from outside it', { timeout: 120000 }, async (t) => {
  const { page, shot, turn, extra: ws } = await open(t, [], async (instance) => instance.workspace);
  const errors = []; page.on('pageerror', (e) => errors.push(e.message));
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');
  const inside = path.join(ws, 'proj', 'pic.png'), outside = path.join(ws, 'out.png');
  await writeFile(inside, png); await writeFile(outside, png);
  await turn(`Here:\n\n${F}html artifact Photo\n<img id="in" src="${inside}" style="width:120px;height:80px"> <img id="out" src="${outside}" style="width:120px;height:80px">\n${F}\n`, 'echo:Here');
  // The copy is made at the turn's end: the file can go and the picture stays.
  await rename(inside, inside + '.moved');
  const frame = page.locator('[data-slot="visual"]').filter({ hasText: 'Photo' }).frameLocator('iframe');
  await frame.locator('#in').waitFor({ timeout: 20000 });
  for (const end = Date.now() + 15000; !await frame.locator('#in').evaluate((i) => i.complete && i.naturalWidth > 0); await page.waitForTimeout(200)) assert.ok(Date.now() < end, 'the chat folder\'s picture drew from its copy');
  assert.match(await frame.locator('#in').getAttribute('src'), /^data:image\/png;base64,/);
  assert.equal(await frame.locator('#out').getAttribute('src'), outside, 'a picture outside the chat\'s folders is not read');
  assert.equal(await frame.locator('#out').evaluate((i) => i.naturalWidth), 0);
  await page.locator('[data-slot="visual"]').filter({ hasText: 'Photo' }).evaluate((v) => v.scrollIntoView({ block: 'center' }));
  await shot('next-visual-picture');
  assert.deepEqual(errors, []);
});
});
