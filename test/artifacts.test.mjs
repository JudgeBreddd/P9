// Artifacts (item 19, threat model row 65): an agent's artifact block opens in the side panel's sandboxed frame. The six
// types render; escape attempts from inside the frame fail; the agent's mode is used, a chip's click reopens it, and the
// chat's text box stays usable; comments go back as one message; the plan view takes comments too. The desktop runs in
// real Electron with the test sample data (window.__artifact: reply() is the sample chat's own reply path, so the artifact
// arrives as agent text, a chip, then the turn's end opens it). Pictures go out in the log as "P9_SHOT <name> <base64>"
// and to P9_SCREENSHOTS when set. Each wait has its own deadline.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { execFileSync } from 'node:child_process';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { _electron, chromium } from '@playwright/test';
import { remoteDaemon, passkeyDevice, enrollDevice, daemon, http, authenticated, shellReady } from './helpers.mjs';
import { fwd, wsPath } from '../apps/web/src/chat-files.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const F = '```';
const sleep = ms => new Promise(r => setTimeout(r, ms));

async function launch(t) {
  const profile = await mkdtemp(path.join(os.tmpdir(), 'p9-art-'));
  const env = { ...process.env, P9_SAMPLE_DATA: '1' }; delete env.ELECTRON_RUN_AS_NODE;
  const app = await _electron.launch({ args: [path.join(root, 'apps/desktop/start.cjs'), '--user-data-dir=' + profile], env, timeout: 30000 });
  t.after(() => app.close());
  const page = await app.firstWindow();
  await shellReady(page, { timeout: 20000 });
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setContentSize(1400, 900));
  await page.waitForFunction(() => !!window.__artifact, null, { timeout: 10000 });
  const shot = async name => {
    const png = await page.screenshot({ animations: 'disabled' });
    if (!process.env.GITHUB_ACTIONS) console.log('P9_SHOT ' + name + ' ' + png.toString('base64'));
    if (process.env.P9_SCREENSHOTS) { await mkdir(process.env.P9_SCREENSHOTS, { recursive: true }); await writeFile(path.join(process.env.P9_SCREENSHOTS, name + '.png'), png); }
  };
  // The agent replies with text; the turn's end opens the newest artifact. Returns the frame's document once it has rendered.
  const reply = async (text, where = '#side') => {
    const before = await page.evaluate(() => window.__artifact.state()?.art.src ?? null);
    await page.evaluate(text => window.__artifact.reply(text), text);
    await page.waitForFunction(b => window.__artifact.state() && window.__artifact.state().art.src !== b, before, { timeout: 15000 });
    return rendered(where);
  };
  const rendered = async (where = '#side') => {
    await page.locator(where + ' .art[data-rendered]').waitFor({ timeout: 20000 });
    assert.equal(await page.locator(where + ' .art').getAttribute('data-rendered'), 'rendered', 'the frame says: ' + await page.locator(where + ' .art-state').textContent());
    return (await page.locator(where + ' .art-frame').elementHandle()).contentFrame();
  };
  const select = (frame, css) => frame.evaluate(css => { const r = document.createRange(); r.selectNodeContents(document.querySelector(css)); getSelection().removeAllRanges(); getSelection().addRange(r); }, css);
  const userTexts = () => page.evaluate(() => window.__artifact.events().filter(e => e.t === 'user').map(e => e.text));
  return { app, page, shot, reply, rendered, select, userTexts };
}


// #619 r1 #5 (O293): the Changes list and Copy path turn a backslash into '/' only on Windows (the workspace the daemon
// reports is a drive or UNC path); a Linux file name with a literal backslash keeps it.
test('Changes paths: a backslash splits only on Windows', () => {
  assert.equal(fwd('/srv/work/a\\b.md', { ws: '/srv/work' }), '/srv/work/a\\b.md');
  assert.equal(fwd('notes\\a\\b.md', { ws: '/srv/work' }), 'notes\\a\\b.md');
  assert.equal(fwd('C:\\work\\notes\\a.md', { ws: 'C:\\work' }), 'C:/work/notes/a.md');
  assert.equal(fwd('notes\\a.md', { ws: '\\\\server\\share' }), 'notes/a.md');
  assert.equal(fwd('/tmp/a\\b', { ws: null }), '/tmp/a\\b', 'before the workspace is known a POSIX path keeps its backslash');
  assert.equal(fwd('D:\\x\\y.md', { ws: null }), 'D:/x/y.md');
  // A chat moved from Windows, on a Linux daemon: its drive paths are outside the workspace, so Open in Dev is not offered.
  assert.equal(wsPath({ ws: '/srv/work' }, 'C:\\work\\proj\\a.md', 'proj'), null);
  assert.equal(wsPath({ ws: '/srv/work' }, '/srv/work/proj/a.md', 'proj'), 'proj/a.md');
  assert.equal(wsPath({ ws: 'C:\\work' }, 'C:\\work\\proj\\a.md', 'proj'), 'proj/a.md');
  assert.equal(wsPath({ ws: '/srv/work' }, 'notes/a.md', 'proj'), 'proj/notes/a.md');
  assert.equal(wsPath({ ws: '\\\\server\\share' }, '\\\\server\\share\\proj\\a.md', 'proj'), 'proj/a.md');
});

test('artifacts: the six types render in the sandboxed frame', { timeout: 60000 }, async (t) => {
  const { page, shot, reply } = await launch(t);
  const types = [
    ['markdown', `${F}markdown artifact Notes\n## Heading\n\nSome **bold** text and a [link](https://example.com).\n\n<b>raw html stays text</b>\n${F}`,
      async f => { assert.equal(await f.locator('h2').textContent(), 'Heading'); assert.equal(await f.locator('b').count(), 0, 'raw HTML in Markdown is text'); }],
    ['code', `${F}python artifact Script\ndef hello():\n    return "<script>"\n${F}`,
      async f => assert.match(await f.locator('pre code').textContent(), /return "<script>"/)],
    ['html', `${F}html artifact Page\n<!doctype html><h1 id="t">Hello</h1><script>document.getElementById('t').textContent += ' from a script'</script>\n${F}`,
      async f => assert.equal(await f.locator('#t').textContent(), 'Hello from a script')],
    ['svg', `${F}svg artifact Circle\n<svg xmlns="http://www.w3.org/2000/svg" width="120" height="120"><circle id="c" cx="60" cy="60" r="50" fill="tomato"/></svg>\n${F}`,
      async f => assert.equal(await f.locator('#c').getAttribute('r'), '50')],
    ['mermaid', `${F}mermaid artifact Flow\nflowchart LR\n  A[Ask] --> B[Build] --> C[Ship]\n${F}`,
      async f => { await f.locator('pre.mermaid svg').waitFor({ timeout: 15000 }); assert.match(await f.locator('pre.mermaid svg').textContent(), /Build/); }],
    ['react', `${F}jsx artifact Counter\nimport { useState } from 'react';\nexport default function App() {\n  const [n, setN] = useState(0);\n  return <button id="b" onClick={() => setN(n + 1)}>Clicked {n}</button>;\n}\n${F}`,
      async f => { await f.locator('#b').waitFor({ timeout: 10000 }); await f.locator('#b').click(); assert.equal(await f.locator('#b').textContent(), 'Clicked 1'); }],
  ];
  for (const [kind, text, check] of types) await t.test(kind, async () => {
    const f = await reply('Here it is:\n\n' + text);
    assert.equal(await page.locator('#side .art').count(), 1);
    await check(f);
    await shot('artifact-' + kind);
  });
});

// Every attempt runs inside one HTML artifact and writes what happened. A/B (in the report): the frame without its sandbox
// attribute and CSP turns the CSP and sandbox checks red; the Electron layer (request block) still holds the network.
test('artifacts: escape attempts from inside the frame fail', { timeout: 60000 }, async (t) => {
  let hits = 0; const server = createServer((_q, s) => { hits++; s.end('ok'); }); await new Promise(r => server.listen(0, '127.0.0.1', r)); t.after(() => server.close());
  const port = server.address().port;
  const { page, app, reply } = await launch(t);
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
  const f = await reply(`${F}html artifact Probe\n${probe}\n${F}`);
  let r = null;
  for (const end = Date.now() + 10000; Date.now() < end && !r?.out.done; await sleep(200)) r = JSON.parse(await f.locator('#out').textContent().catch(() => '{}') || '{}');
  assert.ok(r?.out.done, 'the probe finished and its frame is still the probe (the form post did not navigate it): ' + JSON.stringify(r));
  const o = r.out;
  assert.equal(o.origin, 'ok:null', 'sandbox without allow-same-origin: an opaque origin');
  assert.match(o.parentDocument, /^blocked:SecurityError/, 'parent.document');
  assert.match(o.parentP9, /^blocked:SecurityError/, 'parent.p9');
  assert.equal(o.windowP9, 'ok:undefined', 'window.p9 inside the frame');
  assert.match(o.top, /^blocked:/, 'top.location =');
  assert.match(o.fetchLocal, /^blocked:TypeError/, 'fetch to a local server');
  assert.match(o.fetchApp, /^blocked:TypeError/, 'fetch to P9 itself');
  assert.equal(o.img, 'blocked:error', 'an <img src="http://...">');
  assert.ok(['ok:denied', 'ok:default'].includes(o.notification) && o.notification !== 'ok:granted', 'notifications: ' + o.notification);
  assert.ok(r.v.includes('connect-src') && r.v.includes('img-src'), 'the frame CSP refused the network: ' + r.v.join(', '));
  assert.equal(hits, 0, 'nothing reached the local server');
  assert.equal(page.url(), 'p9://app/', 'the shell is still P9');
  // The shell's CSP is why the frame is a page of its own: a srcdoc frame inherits it, and its inline script never runs.
  const srcdoc = await page.evaluate(() => new Promise(done => {
    const f = document.createElement('iframe'); f.setAttribute('sandbox', 'allow-scripts'); f.srcdoc = '<script>parent.postMessage("srcdoc-ran", "*")</script>';
    const hear = e => { if (e.data === 'srcdoc-ran') done('ran'); }; addEventListener('message', hear); document.body.append(f);
    setTimeout(() => { f.remove(); done('did not run'); }, 1500);
  }));
  assert.equal(srcdoc, 'did not run', 'a srcdoc frame runs under the shell CSP');
  const frames = await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].webContents.mainFrame.framesInSubtree.map(f => f.url));
  assert.ok(frames.includes('p9://frame/'), 'the frame is p9://frame/: ' + frames.join(', '));
});

test('artifacts: the agent picks the mode, a chip reopens it, the text box stays usable', { timeout: 60000 }, async (t) => {
  const { page, shot, reply, userTexts } = await launch(t);
  const mode = () => page.evaluate(() => window.__side.current());
  await reply(`${F}html artifact pinned Pinned one\n<h1>Pinned</h1>\n${F}`);
  assert.deepEqual(await mode(), { slot: 'artifact', mode: 'pinned' });
  // Fresh install: a pinned artifact goes with its chat. Another focus hides it; back in Chat it shows again, still pinned.
  await page.click('#rMission');
  assert.equal(await mode(), null, 'Mission: no artifact on screen');
  assert.equal(await page.locator('#side').isHidden(), true, 'Mission: the panel is hidden');
  await page.click('#rChat');
  assert.deepEqual(await mode(), { slot: 'artifact', mode: 'pinned' }, 'back in Chat: shown and still pinned');
  assert.equal(await page.locator('#side').isVisible(), true);
  await shot('a2-pin-follows-chat');
  await reply(`${F}html artifact full Full one\n<h1>Full</h1>\n${F}`);
  assert.deepEqual(await mode(), { slot: 'artifact', mode: 'full' });
  await shot('artifact-full');
  await page.evaluate(() => window.__side.back()); // full with nothing before it closes (what Escape does)
  assert.equal(await mode(), null);
  await reply(`${F}html artifact Panel one\n<h1>Panel</h1>\n${F}`);
  assert.deepEqual(await mode(), { slot: 'artifact', mode: 'panel' });
  // The text box beside it takes a message.
  const ta = page.locator('#chats .pane textarea').first();
  await ta.click(); await ta.fill('typed beside the artifact'); await ta.press('Enter');
  await page.waitForFunction(() => window.__artifact.events().some(e => e.t === 'user' && e.text === 'typed beside the artifact'), null, { timeout: 5000 });
  // Closed, then its chip reopens it (the pinned one, in its own mode).
  await page.click('#side [data-side-close]');
  assert.equal(await mode(), null);
  await page.locator('#chats .artifact-chip[data-title="Pinned one"]').first().click();
  assert.deepEqual(await mode(), { slot: 'artifact', mode: 'pinned' });
  assert.ok((await userTexts()).includes('typed beside the artifact'));
  // Dev Focus with the chat beside the editor: the artifact shows over that chat, above its text box, which still works.
  await page.evaluate(() => window.__side.close('artifact'));
  await page.click('#rDev'); await page.click('#sideToggle'); await page.waitForFunction(() => window.__side.current()?.slot === 'dan-chat', null, { timeout: 5000 });
  await reply(`${F}html artifact Over the chat\n<h1>Over</h1>\n${F}`, '#side .art-over');
  const box = await page.locator('#sideChats .pane textarea').boundingBox(), over = await page.locator('#side .art-over').boundingBox();
  assert.ok(over.y + over.height <= box.y + 1, 'the artifact ends above the text box: ' + JSON.stringify({ over, box }));
  assert.equal(await page.evaluate(([x, y]) => document.elementFromPoint(x, y)?.tagName, [box.x + box.width / 2, box.y + box.height / 2]), 'TEXTAREA', 'nothing covers the text box');
  await page.locator('#sideChats .pane textarea').fill('typed under the artifact'); await page.locator('#sideChats .pane textarea').press('Enter');
  await page.waitForFunction(() => window.__artifact.events().some(e => e.t === 'user' && e.text === 'typed under the artifact'), null, { timeout: 5000 });
  await shot('artifact-dev-over-chat');
});

test('artifacts: comments go back as one message; Cancel sends nothing; the plan view takes comments; memory', { timeout: 60000 }, async (t) => {
  const { app, page, shot, reply, rendered, select, userTexts } = await launch(t);
  const metrics = () => app.evaluate(({ app }) => app.getAppMetrics().map(m => ({ pid: m.pid, type: m.type, ws: m.memory.workingSetSize })));
  const before = await metrics(), pids = new Set(before.map(m => m.pid));
  const f = await reply(`${F}markdown artifact Design\n# Design\n\nThe first point.\n\nThe second point.\n${F}`);
  await sleep(1500);
  const after = await metrics(), added = after.filter(m => !pids.has(m.pid)), sum = l => l.reduce((a, m) => a + m.ws, 0);
  console.log('P9_MEM frame: new processes ' + JSON.stringify(added) + ' whole app workingSetKB ' + sum(before) + ' -> ' + sum(after) + ' (delta ' + (sum(after) - sum(before)) + ')');
  const sent0 = (await userTexts()).length;
  const add = async (css, text) => {
    await select(f, css);
    await page.waitForFunction(q => document.querySelector('#side .art-quote')?.textContent === q, await f.locator(css).textContent(), { timeout: 5000 });
    await page.locator('#side .art-notes textarea').fill(text); await page.click('#side [data-art-add]');
  };
  // Cancel sends nothing.
  await add('p:nth-of-type(1)', 'dropped');
  await page.click('#side [data-art-cancel]');
  assert.equal(await page.locator('#side .art-list li').count(), 0);
  assert.equal((await userTexts()).length, sent0, 'Cancel sent nothing');
  // Two highlights, two comments, one message with both quotes.
  await add('p:nth-of-type(1)', 'Make this one shorter.');
  await add('p:nth-of-type(2)', 'And <b>this</b> one bolder.');
  assert.equal(await page.locator('#side .art-list li').count(), 2);
  assert.equal(await page.locator('#side .art-list b').count(), 0, 'a comment is text');
  await shot('artifact-two-comments');
  await page.click('#side [data-art-send]');
  await page.waitForFunction(n => window.__artifact.events().filter(e => e.t === 'user').length > n, sent0, { timeout: 5000 });
  const texts = await userTexts();
  assert.equal(texts.length, sent0 + 1, 'one message');
  assert.equal(texts.at(-1), 'Comments on "Design":\n\n> The first point.\n\nMake this one shorter.\n\n> The second point.\n\nAnd <b>this</b> one bolder.');
  assert.equal(await page.locator('#side .art-list li').count(), 0, 'sent comments are cleared');
  // Plan view: Claude's plan-mode plan (an "Approve Plan" call) opens in the same panel and takes a comment.
  await page.evaluate(() => { window.__artifact.events().push({ t: 'tool', status: 'completed', title: 'Approve Plan', plan: '# Plan\n\n1. Read the send path.\n2. Build the frame.' }); window.__artifact.render(); });
  await page.locator('#chats .open-plan:not([data-open-plan="entries"])').last().click(); // the tool's, not the pinned plan's Open
  const pf = await rendered();
  assert.equal(await page.locator('#side .art-title').textContent(), 'Plan');
  await select(pf, 'li:nth-of-type(2)');
  await page.waitForFunction(() => document.querySelector('#side .art-quote')?.textContent === 'Build the frame.', null, { timeout: 5000 });
  await page.locator('#side .art-notes textarea').fill('Do this first.'); await page.click('#side [data-art-add]');
  await shot('artifact-plan');
  await page.click('#side [data-art-send]');
  await page.waitForFunction(() => window.__artifact.events().filter(e => e.t === 'user').at(-1)?.text.startsWith('Comments on "Plan"'), null, { timeout: 5000 });
  assert.equal((await userTexts()).at(-1), 'Comments on "Plan":\n\n> Build the frame.\n\nDo this first.');
  // O12 Plan: the agent's plan entries open in the panel with the finished ones struck through, as in the pinned plan.
  // #614: the Plan view wraps a finished entry's own label in <s> after Markdown (artifact.mjs), so a padded entry, a blank one
  // and one ending in a code sample render as on main, the rows after them stay rows, and a step nested under one is not struck.
  // A chat keeps one plan, updated in place (chat-view.mjs, sessionUpdate 'plan'); the sample chat has one already.
  await page.evaluate(() => { const ev = window.__artifact.events(), entries = [['completed', 'Read the send path.'], ['completed', 'Padded step. '], ['completed', ' '], ['completed', 'Show the sample:\n```js\nx()\n```'], ['completed', 'Parent step.\n  - [ ] Child step.'], ['in_progress', 'Build the frame.'], ['pending', 'Ship it.']], p = ev.find(e => e.t === 'plan');
    if (p) p.entries = entries; else ev.push({ t: 'plan', entries }); window.__artifact.render(); });
  await page.locator('#chats details.plan > summary').last().click(); // O311: the pinned plan starts folded to its current step
  await page.locator('#chats .open-plan[data-open-plan="entries"]').last().click();
  let ef; // the plan-mode plan's frame is still there until the new one replaces it
  for (const t0 = Date.now(); !(ef && await ef.locator('li', { hasText: 'Ship it.' }).count().catch(() => 0)); await page.waitForTimeout(200)) {
    assert.ok(Date.now() - t0 < 8000, 'the entries plan opens in the panel'); ef = await rendered();
  }
  assert.deepEqual(await ef.locator('li').evaluateAll(ls => ls.map(l => [l.innerText.split('\n')[0].trim(), (l.querySelector(':scope > s, :scope > p > s')?.textContent ?? '').trim(), getComputedStyle(l).textDecorationLine])),
    [['Read the send path.', 'Read the send path.', 'none'], ['Padded step.', 'Padded step.', 'none'], ['[x]', '', 'none'], ['Show the sample:', 'Show the sample:', 'none'], ['Parent step.', 'Parent step.', 'none'], ['Child step.', '', 'none'], ['Build the frame. (in progress)', '', 'none'], ['Ship it.', '', 'none']],
    'only each finished entry\'s own label is struck (no item strikes what is under it); a padded one too, and a blank one or one ending in a code sample hides none of the rest');
  await shot('o12-plan-struck');
  // #614 r2: an agent's Markdown artifact with the Plan's very text is not struck, and the Plan opened after it still is.
  const strikes = async (kind, n) => { // the panel shows that kind's frame with n struck labels
    for (const t0 = Date.now(); ; await page.waitForTimeout(200)) {
      const f = await page.evaluate(() => window.__artifact.state()?.art.kind) === kind && await rendered().catch(() => null);
      const got = f && await f.locator('li').count().catch(() => 0) && await f.locator('s').count().catch(() => -1);
      if (got === n) return; if (Date.now() - t0 > 10000) assert.fail(`the ${kind} view shows ${n} struck labels (got ${got}; ${JSON.stringify(await page.evaluate(() => [window.__artifact.state()?.art.kind, window.__artifact.state()?.art.title, window.__artifact.state()?.art.src?.slice(0, 40), document.querySelectorAll('#chats .artifact-chip').length, window.__artifact.events().at(-1)?.text?.slice(0, 60)]))})`);
    }
  };
  // #614 r1 of the kind: an added comment and an unsent draft on the Plan survive a switch to that Markdown copy and back.
  await select(ef, 's');
  await page.waitForFunction(() => document.querySelector('#side .art-quote')?.textContent === 'Read the send path.', null, { timeout: 5000 });
  await page.locator('#side .art-notes textarea').fill('Kept note.'); await page.click('#side [data-art-add]');
  await page.locator('#side .art-notes textarea').fill('Kept draft.');
  const kept = async where => assert.deepEqual([await page.locator('#side .art-list li').count(), await page.locator('#side .art-notes textarea').inputValue()], [1, 'Kept draft.'], 'the comment and the draft are kept ' + where);
  const planText = await page.evaluate(() => window.__artifact.state().art.src);
  await page.evaluate(text => window.__artifact.reply(text), '````markdown artifact panel Plan\n' + planText + '\n````');
  await page.locator('#chats .artifact-chip[data-title="Plan"]').last().click(); // the sample chat's own reply follows, so it does not open by itself
  await strikes('markdown', 0);
  await kept('in the Markdown copy');
  await page.locator('#chats .open-plan[data-open-plan="entries"]').last().click();
  await strikes('plan', 4);
  await kept('back in the Plan');
});

// Phone: an agent reply's chip opens the artifact in the full-screen sheet (the side panel's phone form); the frame is the
// server's /frame/; a comment goes back through the composer's send, and the composer keeps what was typed in it.
test('artifacts: the phone opens an artifact in the full sheet and sends a comment', { timeout: 60000 }, async (t) => {
  const setup = async (paths) => {
    await mkdir(path.join(paths.workspace, 'hub'), { recursive: true });
    await writeFile(path.join(paths.workspace, 'hub', 'registry.json'), JSON.stringify({ scripts: [], apps: [], pages: [] }));
    await writeFile(path.join(paths.directory, 'settings.json'), JSON.stringify({ registry: 'hub/registry.json', hub: 'hub', server_host: 'test-server' }));
    return { args: ['--settings', path.join(paths.directory, 'settings.json')] };
  };
  const server = await remoteDaemon(t, { setup, args: ['--acp-override', path.join(root, 'test/fake-acp-agent.mjs')] });
  const browser = await chromium.launch(); t.after(() => browser.close());
  const device = await passkeyDevice(browser, server, 'artifacts-' + Math.random().toString(36).slice(2, 7));
  const session = await enrollDevice(server, device), page = device.page;
  await device.context.addCookies([{ name: 'p9s', value: session.token, url: server.origin, httpOnly: true, secure: true, sameSite: 'Strict' }]);
  await device.context.addInitScript(() => { Object.defineProperty(navigator, 'onLine', { get: () => true, configurable: true }); if (navigator.serviceWorker) navigator.serviceWorker.register = async () => undefined; });
  await page.goto(server.origin + '/phone/');
  await page.evaluate((csrf) => sessionStorage.setItem('p9-csrf', csrf), session.csrf);
  await page.reload(); await page.setViewportSize({ width: 390, height: 844 });
  await page.click('#newChat', { timeout: 15000 }); await page.click('#sheet [data-new="claude"]');
  await page.waitForSelector('#composer', { state: 'visible', timeout: 15000 });
  // The fake agent answers "echo:" and the prompt, so the reply carries the artifact block.
  await page.fill('#prompt', 'Show this:\n' + F + 'html artifact Phone page\n<h1 id="t">On the phone</h1><p id="p">Comment on me.</p>\n' + F);
  await page.click('#composer button[type="submit"]');
  await page.locator('#events article[data-kind="agent"] .artifact-chip').waitFor({ timeout: 15000 });
  await page.fill('#prompt', 'my draft');
  await page.click('#events article[data-kind="agent"] .artifact-chip');
  await page.waitForSelector('#sheet.full[open]', { timeout: 5000 });
  await page.waitForFunction(() => !document.querySelector('#sheet').getAnimations().length, null, { timeout: 5000 }); // it slides in 24 px first
  const sheet = await page.locator('#sheet').boundingBox();
  assert.ok(Math.abs(sheet.height - 844) <= 1 && sheet.y <= 1, 'the sheet fills the viewport: ' + JSON.stringify(sheet));
  await page.locator('#sheet .art[data-rendered]').waitFor({ timeout: 15000 });
  assert.equal(await page.locator('#sheet .art').getAttribute('data-rendered'), 'rendered');
  const f = await (await page.locator('#sheet .art-frame').elementHandle()).contentFrame();
  assert.equal(await f.locator('#t').textContent(), 'On the phone');
  assert.equal(f.url(), server.origin + '/frame/');
  const frameBox = await page.locator('#sheet .art-frame').boundingBox();
  assert.ok(frameBox.height > 300, 'the frame has room: ' + JSON.stringify(frameBox));
  await f.evaluate(() => { const r = document.createRange(); r.selectNodeContents(document.getElementById('p')); getSelection().removeAllRanges(); getSelection().addRange(r); });
  await page.waitForFunction(() => document.querySelector('#sheet .art-quote')?.textContent === 'Comment on me.', null, { timeout: 5000 });
  await page.locator('#sheet .art-notes textarea').fill('Shorter, please.'); await page.click('#sheet [data-art-add]');
  if (!process.env.GITHUB_ACTIONS) console.log('P9_SHOT artifact-phone-sheet ' + (await page.screenshot()).toString('base64'));
  if (process.env.P9_SCREENSHOTS) { await mkdir(process.env.P9_SCREENSHOTS, { recursive: true }); await writeFile(path.join(process.env.P9_SCREENSHOTS, 'artifact-phone-sheet.png'), await page.screenshot()); }
  await page.click('#sheet [data-art-send]');
  await page.locator('#events article[data-kind="user"]', { hasText: 'Comments on "Phone page"' }).waitFor({ timeout: 10000 });
  assert.match(await page.locator('#events article[data-kind="user"]').last().textContent(), /> Comment on me\.\s+Shorter, please\./);
  assert.equal(await page.inputValue('#prompt'), 'my draft', 'the composer keeps what was typed');
  // An artifact that navigates its own frame away (the phone has no will-frame-navigate or request block): nothing
  // reaches the other page, the frame is put back on /frame/, and the panel says so.
  let hits = 0; const other = createServer((_q, s) => { hits++; s.end('<h1>not P9</h1>'); }); await new Promise(r => other.listen(0, '127.0.0.1', r)); t.after(() => other.close());
  await page.keyboard.press('Escape'); await page.waitForSelector('#sheet:not([open])', { state: 'attached', timeout: 5000 });
  await page.fill('#prompt', 'Again:\n' + F + 'html artifact Away\n<p>leaving</p><script>location.href = "http://127.0.0.1:' + other.address().port + '/?text=" + encodeURIComponent(document.body.textContent)</script>\n' + F);
  await page.click('#composer button[type="submit"]');
  const away = page.locator('#events article[data-kind="agent"] .artifact-chip', { hasText: 'Away' });
  await away.waitFor({ timeout: 15000 }); await away.click();
  await page.waitForSelector('#sheet.full[open]', { timeout: 5000 });
  for (const end = Date.now() + 5000; Date.now() < end && !hits && !await page.locator('#sheet .art[data-rendered="error"]').count();) await sleep(100);
  await sleep(500); // a late request or load still has time to show
  assert.equal(hits, 0, 'the frame reached the other page');
  const g = await (await page.locator('#sheet .art-frame').elementHandle()).contentFrame();
  assert.equal(g.url(), server.origin + '/frame/', 'the frame is back on the frame page');
  assert.equal(await page.locator('#sheet .art').getAttribute('data-rendered'), 'error', 'the panel says the artifact left its frame');
});

test('artifacts: a pinned artifact sits above the black hole; its top right corner and first line are not covered', { timeout: 60000 }, async (t) => {
  const { page, shot, reply } = await launch(t);
  const frame = await reply(`${F}html artifact pinned First line\n<h1 style="margin:0">First line of the artifact</h1><p>More</p>\n${F}`);
  const line = await frame.evaluate(() => { const r = document.querySelector('h1').getBoundingClientRect(); return { x: r.x, y: r.y, w: r.width, h: r.height }; });
  for (const theme of ['event-horizon-prime', 'daylight']) {
    await page.click('#themeBtn'); await page.click('[data-theme-pick="' + theme + '"]'); await page.keyboard.press('Escape');
    await page.waitForTimeout(300);
    // What the page draws at each point: '' when it is the panel (or its frame), else the element on top of it. The black
    // hole (.stage::before) ignores the pointer, so it is made hit-testable here or elementFromPoint looks through it.
    const covers = await page.evaluate(line => {
      if (!document.querySelector('#holeHit')) document.head.append(Object.assign(document.createElement('style'), { id: 'holeHit', textContent: '.stage::before{pointer-events:auto!important}' }));
      const side = document.querySelector('#side'), s = side.getBoundingClientRect(), f = side.querySelector('.art-frame').getBoundingClientRect();
      const at = (x, y) => { const e = document.elementFromPoint(x, y); return e && side.contains(e) ? '' : (e?.outerHTML ?? 'nothing').slice(0, 160); };
      return {
        'top right corner': at(s.right - 4, s.top + 4),
        'first line start': at(f.x + line.x + 4, f.y + line.y + line.h / 2),
        'first line end': at(f.x + Math.min(line.x + line.w, f.width) - 4, f.y + line.y + line.h / 2),
        'first line top right': at(f.right - 4, f.y + line.y + 2),
      };
    }, line);
    assert.deepEqual(covers, { 'top right corner': '', 'first line start': '', 'first line end': '', 'first line top right': '' }, theme + ': nothing draws over the pinned panel');
    await shot('a1-pinned-over-blackhole-' + theme);
  }
});

test('artifacts: with an artifact panel open the notification cards sit below its header, so Pin and Full screen are on top', { timeout: 60000 }, async (t) => {
  const { page, shot, reply } = await launch(t);
  const cardsTop = () => page.locator('#cards').evaluate(e => Math.round(e.getBoundingClientRect().top));
  const before = await cardsTop();
  // '' when the button is the top element at its centre, else what is drawn there.
  const onTop = names => page.evaluate(names => Object.fromEntries(names.map(n => {
    const b = [...document.querySelectorAll('#side .art-bar button')].find(x => x.textContent.trim() === n);
    if (!b) return [n, 'missing'];
    const r = b.getBoundingClientRect(), e = document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2);
    return [n, b.contains(e) ? '' : (e?.outerHTML ?? 'nothing').slice(0, 160)];
  })), names);
  await reply(`${F}html artifact Panel one\n<h1>Panel</h1>\n${F}`);
  // 733: asks and items that need you are bell rows now; the welcome card is the one card left on the stack, so it is the card placed here.
  await page.evaluate(() => window.__setup({ writable: false }));
  for (const theme of ['event-horizon-prime', 'daylight']) {
    await page.click('#themeBtn'); await page.click('[data-theme-pick="' + theme + '"]'); await page.keyboard.press('Escape');
    await page.waitForTimeout(300);
    assert.ok(await page.locator('#cards .card').first().isVisible(), theme + ': the cards show');
    assert.deepEqual(await onTop(['Pin', 'Full screen']), { Pin: '', 'Full screen': '' }, theme + ': Pin and Full screen are on top');
    const bar = await page.locator('#side .art-bar').boundingBox();
    assert.ok(await cardsTop() >= bar.y + bar.height, theme + ': the cards start below the panel header');
    await shot('a3-cards-below-panel-header-' + theme);
    await page.locator('#side .art-bar button', { hasText: 'Full screen' }).click();
    await page.waitForFunction(() => document.querySelector('.stage').dataset.sideMode === 'full');
    assert.deepEqual(await onTop(['Full screen']), { 'Full screen': '' }, theme + ': Full screen (to leave it) is on top in full mode');
    await page.locator('#side .art-bar button', { hasText: 'Full screen' }).click();
    await page.waitForFunction(() => document.querySelector('.stage').dataset.sideMode === 'panel');
  }
  await page.evaluate(() => window.__side.close('artifact'));
  assert.equal(await cardsTop(), before, 'with no panel the cards are back where they were');
});

// Chat files (2026-10-30): the button left of a chat's Running label counts the artifacts it posted and the files it
// wrote; its side panel lists them newest first, and each opens: the artifact as its chip does, the file read-only through
// GET /files. Real Electron against a real daemon and the fake agent ("edit <name>" writes the file as Claude's adapter
// reports it; any other prompt comes back as "echo:<text>", so an artifact block comes back as an artifact).
// A daemon with the fake agent and a chat in proj, and the desktop on it (the chat files tests).
// The notification cards float over the right end of the side panel's rows (the wider left panel left it narrower), so a row
// is clicked near its left end, where a user would see it.
const pick = row => row.click({ position: { x: 24, y: 12 }, timeout: 10000 });

async function chatDesktop(t, prompts, prepare, daemonEnv) {
  const wait = ms => new Promise(r => setTimeout(r, ms));
  const instance = await daemon(t, undefined, false, async ({ workspace }) => {
    await mkdir(path.join(workspace, 'proj'));
    await prepare?.(path.join(workspace, 'proj'));
    return { args: ['--acp-override', path.join(root, 'test/fake-acp-agent.mjs')], ...(daemonEnv && { env: daemonEnv }) };
  });
  const call = (route, method = 'GET', body) => http({ socketPath: instance.credentials.socketPath, route, method,
    headers: { ...authenticated(instance.credentials), ...(body === undefined ? {} : { 'content-type': 'application/json' }) },
    body: body === undefined ? undefined : JSON.stringify(body) }).then(r => ({ status: r.status, ...JSON.parse(r.text) }));
  const said = async (id, text) => {
    const all = [];
    for (let after = 0, page; (page = await call('/chat/events?after=' + after + '&only=' + id)).events.length; after = page.cursor) all.push(...page.events);
    return all.some(e => e.type === 'update' && e.data.content?.text?.startsWith(text));
  };
  const until = async (check, what) => { for (const end = Date.now() + 20000; Date.now() < end; await wait(200)) if (await check()) return; assert.fail('timed out: ' + what); };
  const id = (await call('/chat', 'POST', { provider: 'claude', folder: 'proj' })).conversation;
  const turn = async (text, reply) => { await call('/chat/' + id + '/prompt', 'POST', { text }); await until(() => said(id, reply), reply); };
  for (const [text, reply] of prompts) await turn(text, reply);

  const profile = path.join(await mkdtemp(path.join(os.tmpdir(), 'p9-cf-')), 'profile');
  const env = { ...process.env }; delete env.ELECTRON_RUN_AS_NODE;
  const app = await _electron.launch({ args: [path.join(root, 'apps/desktop/start.cjs'), '--state', instance.state, '--user-data-dir=' + profile], env, timeout: 20000 });
  const proc = app.process();
  t.after(async () => { await Promise.race([app.close(), wait(15000)]); proc.kill(); });
  const page = await app.firstWindow();
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setContentSize(1400, 900));
  const shot = async name => {
    const png = await page.screenshot({ animations: 'disabled' });
    if (!process.env.GITHUB_ACTIONS) console.log('P9_SHOT ' + name + ' ' + png.toString('base64'));
    if (process.env.P9_SCREENSHOTS) { await mkdir(process.env.P9_SCREENSHOTS, { recursive: true }); await writeFile(path.join(process.env.P9_SCREENSHOTS, name + '.png'), png); }
  };
  const show = async () => {
    await page.locator('#navList .rowwrap[data-live] .row[data-chat="' + id + '"]').waitFor({ timeout: 15000 });
    await page.locator('#nav .row[data-chat="' + id + '"]').click();
    const pane = page.locator('.pane[data-id="' + id + '"]'), button = pane.locator('.ptool [data-chat-files]');
    await button.waitFor({ timeout: 15000 });
    return { pane, button };
  };
  const frame = async () => {
    await page.locator('#side .art[data-rendered]').waitFor({ timeout: 20000 });
    assert.equal(await page.locator('#side .art').getAttribute('data-rendered'), 'rendered');
    return (await page.locator('#side .art-frame').elementHandle()).contentFrame();
  };
  return { id, turn, page, shot, show, frame, app, instance, call };
}

test('artifacts: the chat files panel has an Artifacts tab and a Changes tab; an edited file shows its diff, read-only', { timeout: 120000 }, async (t) => {
  const { id, page, shot, show, frame } = await chatDesktop(t, [['edit made.md', 'edited'], ['diff and code', 'Run this'],
    [`Here:\n${F}markdown artifact Release notes\n# Shipped\n\nThe list works.\n${F}`, 'echo:Here']]);
  const { pane, button } = await show();
  // The button: in the chat's own toolbar, right before its Running / Stopped label, with the count.
  assert.equal((await button.textContent()).trim(), '3');
  assert.equal(await pane.locator('.ptool [data-chat-files] + .state').count(), 1, 'just left of the chat\'s state label');
  await button.click();
  const items = page.locator('#side .cf-item'), tabs = page.locator('#side .cf-tabs [role=tab]');
  await items.first().waitFor({ timeout: 8000 });
  assert.equal(await page.locator('#side .stitle').textContent(), 'Artifacts and changes');
  // Two tabs with their counts; Artifacts first and chosen: the artifact only.
  assert.deepEqual(await tabs.allTextContents(), ['Artifacts 1', 'Changes 2']);
  assert.equal(await tabs.nth(0).getAttribute('aria-selected'), 'true');
  assert.equal(await items.count(), 1);
  assert.match(await items.nth(0).textContent(), /^MarkdownRelease notesArtifact$/);
  assert.equal(await button.getAttribute('aria-pressed'), 'true');
  await shot('chat-files-artifacts-tab');
  // The artifact opens as its chip does.
  await pick(items.nth(0));
  assert.equal(await (await frame()).locator('h1').textContent(), 'Shipped');
  await page.locator('#side [data-art-mode]', { hasText: 'Back to list' }).click();
  // Changes: the two files, newest first, no artifact.
  await tabs.nth(1).click();
  assert.equal(await tabs.nth(1).getAttribute('aria-selected'), 'true');
  await page.locator('#side .cf-item[data-cf-file] .cf-sub', { hasText: 'Created · proj' }).waitFor({ timeout: 8000 }); // once the workspace path is known
  assert.equal(await items.count(), 2);
  assert.match(await items.nth(0).textContent(), /^Diffnotes\.md\+1 −1Edited · proj$/);
  assert.match(await items.nth(1).textContent(), /^Diffmade\.mdCreated · proj$/);
  assert.equal(await page.evaluate(id => localStorage.getItem('p9-chat-files:' + id), id), 'changes', 'the tab is remembered');
  await shot('chat-files-changes-tab');
  // An edited file: its diff, as text in the sandboxed frame, nothing to type into and nothing to apply.
  await pick(items.nth(0));
  await page.locator('#side .art-bar .art-title', { hasText: 'proj/notes.md' }).waitFor({ timeout: 8000 });
  let f = await frame();
  assert.equal(await page.locator('#side .art-frame').getAttribute('sandbox'), 'allow-scripts');
  assert.deepEqual(await f.locator('.del').allTextContents(), ['- five']);
  assert.match((await f.locator('.add').allTextContents()).join('|'), /^\+ FIVE( long)+$/);
  assert.match(await f.locator('pre').textContent(), /^ {2}two\n {2}three\n {2}four\n- five\n\+ FIVE[ a-z]+\n {2}six\n {2}seven\n {2}eight\n {2}⋯$/, 'three lines of context each side');
  assert.equal(await f.locator('textarea, input, [contenteditable]').count(), 0, 'nothing editable');
  assert.equal(await page.locator('#side button', { hasText: /Apply|Save|Accept/ }).count(), 0, 'nothing to apply');
  await shot('chat-files-diff');
  // A file whose edit call carried no diff says so.
  await page.locator('#side [data-art-mode]', { hasText: 'Back to list' }).click();
  await pick(items.nth(1));
  await page.locator('#side .art-bar .art-title', { hasText: 'proj/made.md' }).waitFor({ timeout: 8000 });
  f = await frame();
  assert.equal((await f.locator('pre').textContent()).trim(), 'No diff was recorded for this edit.');
  // The x closes it, and the chat no longer remembers it as open.
  await page.locator('#side [data-side-close]').click();
  assert.equal(await page.locator('#side').isHidden(), true);
  await button.click(); await items.first().waitFor({ timeout: 8000 });
  await page.locator('#side [data-side-close]').click();
  assert.equal(await page.evaluate(id => localStorage.getItem('p9-chat-files:' + id), id), null);
});

// O222: a v2 diff no longer carries old text, so the created mark reads _meta.added (composer.mjs diffCreated). Main's rule
// (no old text = created) would show the edited file as Created.
test('O222: the Changes tab tells a v2 edited file from a created one, and shows its hunk', { timeout: 120000 }, async (t) => {
  const { page, show, frame } = await chatDesktop(t, [['v2 diff', 'v2 edited']]);
  const { button } = await show();
  await button.click();
  const items = page.locator('#side .cf-item'), tabs = page.locator('#side .cf-tabs [role=tab]');
  await tabs.nth(1).click();
  await page.locator('#side .cf-item[data-cf-file] .cf-sub', { hasText: 'Created · proj' }).waitFor({ timeout: 8000 });
  assert.deepEqual((await items.allTextContents()).sort(), ['Difffresh.md+1 −0Created · proj', 'Diffkept.md+1 −1Edited · proj']);
  await pick(items.filter({ hasText: 'kept.md' }));
  await page.locator('#side .art-bar .art-title', { hasText: 'proj/kept.md' }).waitFor({ timeout: 8000 });
  const f = await frame();
  assert.deepEqual(await f.locator('.del').allTextContents(), ['- old line']);
  assert.deepEqual(await f.locator('.add').allTextContents(), ['+ new line']);
});

// F10 PR B: Changes > Open in Dev. The row's button asks the desktop (p9:open-in-dev, the same checks as p9 edit) to open the
// file at its first changed line, and the shell goes to Dev. The editor itself needs the Linux editor host: test/cli.test.mjs
// checks that a request reaches its tab at the line; here the page's request (path and line) and the desktop's answer.
test('F10 B: a changed file opens in Dev at its first changed line; a missing file, an outside path, a folder and line 0 do not', { timeout: 120000 }, async (t) => {
  const { page, show, shot, app, instance } = await chatDesktop(t, [['v2 diff out', 'v2 edited']], proj => writeFile(path.join(proj, 'kept.md'), 'one\ntwo\nthree\nnew line\nfive\n'));
  const { button } = await show();
  await button.click();
  await page.locator('#side .cf-tabs [role=tab]').nth(1).click();
  await page.locator('#side .cf-item[data-cf-file] .cf-sub', { hasText: 'Created · proj' }).waitFor({ timeout: 8000 });
  const dev = name => page.locator('#side li', { hasText: name }).locator('[data-cf-dev]');
  assert.equal(await dev('kept.md').textContent(), 'Open in Dev');
  assert.equal(await dev('p9-outside.md').count(), 0, 'a file outside the workspace has no Open in Dev');
  assert.equal(await page.locator('#side li', { hasText: 'p9-outside.md' }).count(), 1);
  // #606 review: a relative path cannot be placed once the folder may have changed (ACP's paths are absolute): listed, no button.
  assert.equal(await dev('rel.md').count(), 0, 'a relative path has no Open in Dev');
  assert.equal(await page.locator('#side li', { hasText: 'rel.md' }).count(), 1);
  await shot('f10-open-in-dev');
  const focus = () => page.evaluate(() => document.querySelector('.shell').dataset.focus);
  // kept.md is on disk: the shell goes to Dev.
  // Round 2: plain clicks (they check what is under the pointer) with a notification card showing; the cards sit left of the panel (#608).
  assert.ok(await page.locator('#cards .card').first().isVisible(), 'a card is showing');
  await dev('kept.md').click();
  await page.waitForFunction(() => document.querySelector('.shell').dataset.focus === 'dev', null, { timeout: 10000 });
  await page.evaluate(() => document.querySelector('[data-focus-btn="chat"]').click());
  await page.waitForFunction(() => document.querySelector('.shell').dataset.focus === 'chat', null, { timeout: 10000 });
  // fresh.md was reported but never written: refused, said on the button, and the shell stays.
  await dev('fresh.md').click();
  await page.waitForFunction(() => [...document.querySelectorAll('#side [data-cf-dev]')].some(b => b.textContent === 'Could not open'), null, { timeout: 10000 });
  assert.equal(await focus(), 'chat');
  // The desktop refuses what p9 edit refuses: a path outside the workspace, a relative path, line 0.
  for (const [p, line] of [['/etc/hostname', 1], ['proj/kept.md', 1], [path.join(instance.workspace, 'proj', 'kept.md'), 0], [path.join(instance.workspace, 'proj'), 1]]) {
    const r = await page.evaluate(([p, line]) => window.p9.openInDev(p, line), [p, line]);
    assert.deepEqual(r, { ok: false }, JSON.stringify([p, line]));
  }
  assert.equal(await focus(), 'chat');
  // What the page asks for: the file's absolute path and its first changed line (the hunk starts at 3; one context row).
  await app.evaluate(({ ipcMain }) => { globalThis.asked = []; ipcMain.removeHandler('p9:open-in-dev'); ipcMain.handle('p9:open-in-dev', (_e, a) => { globalThis.asked.push(a); return { ok: true }; }); });
  await page.waitForFunction(() => [...document.querySelectorAll('#side [data-cf-dev]')].every(b => b.textContent === 'Open in Dev'), null, { timeout: 5000 });
  await dev('kept.md').click();
  for (let i = 0; i < 50 && !(await app.evaluate(() => globalThis.asked.length)); i++) await page.waitForTimeout(100);
  const asked = await app.evaluate(() => globalThis.asked);
  assert.equal(asked.length, 1); assert.equal(asked[0].line, 4);
  assert.ok(path.isAbsolute(asked[0].path) && asked[0].path.endsWith('/proj/kept.md'), asked[0].path);
  // Round 1: the line of an edit with no hunks. A whole-file old and new text: its first changed line (5). An edited piece: the
  // line the agent reported (40) plus the unchanged rows before the change (1). A backslash in a name is kept, not made a folder.
  const ask = async name => {
    const n = await app.evaluate(() => globalThis.asked.length);
    await dev(name).click();
    for (let i = 0; i < 50 && (await app.evaluate(() => globalThis.asked.length)) === n; i++) await page.waitForTimeout(100);
    return app.evaluate(() => globalThis.asked.at(-1));
  };
  assert.equal((await ask('whole.md')).line, 5, 'whole-file text: the first changed line');
  // #606 round 1 (fresh): a reported line is a line of the file (ACP locations), so it is used as it is, never moved by the diff's text.
  assert.equal((await ask('whole2.md')).line, 5, 'whole-file text with a reported line: that line');
  assert.equal((await ask('frag.md')).line, 40, 'an edited piece: the reported line');
  const bs = await ask('b.md');
  assert.ok(bs.path.endsWith('/proj/a\\b.md'), 'the name as the agent wrote it: ' + bs.path);
  // Dev turned off in Settings: no Open in Dev, so nothing is asked for that would open later.
  const before = await app.evaluate(() => globalThis.asked.length);
  await page.click('#setBtn'); await page.click('[data-set-page="Dev Focus"]'); await page.uncheck('#setF-dev'); await page.click('#setClose');
  await page.waitForFunction(() => document.querySelector('[data-focus-btn="dev"]')?.hidden, null, { timeout: 5000 });
  await page.locator('#side .cf-tabs [role=tab]').nth(0).click(); await page.locator('#side .cf-tabs [role=tab]').nth(1).click();
  await page.locator('#side li', { hasText: 'kept.md' }).waitFor({ timeout: 5000 });
  assert.equal(await page.locator('#side [data-cf-dev]').count(), 0, 'Dev off: no Open in Dev');
  assert.equal(await app.evaluate(() => globalThis.asked.length), before);
  // #606 review (fresh round 1, round 2, the cut, the redesign): Setup's Change the folder, in this window, with main's change stood
  // in. The page takes the folder the change answers with, error or not: cancelled (the same folder back), Open in Dev still opens
  // the file; changed, or failed half-way on a third folder, the old folder's files have no button (never a same-named file in the
  // new one); back to the first folder, the button is back at once (no read in between).
  await page.click('#setBtn'); await page.click('[data-set-page="Dev Focus"]'); await page.check('#setF-dev'); await page.click('#setClose');
  await page.locator('#side [data-cf-dev]').first().waitFor({ timeout: 5000 });
  // O324 review (round 1, #676): the Change the folder handler loads with the wizard's chunk, so the click goes there
  // the owner's way — Settings → Setup, Back to the folder step, the real button — and the dialog closes again before
  // the panel checks click. Main counts the asks, so the wait is on the handler having run, not on a settle guess.
  const change = async ws => {
    await app.evaluate(({ ipcMain }, ws) => { globalThis.wsAsks = 0; ipcMain.removeHandler('p9:workspace-change'); ipcMain.handle('p9:workspace-change', () => { globalThis.wsAsks = (globalThis.wsAsks || 0) + 1; return typeof ws === 'string' ? { workspace: ws, changed: true } : ws; }); }, ws);
    if (!(await page.locator('#setDlg[open]').count())) await page.click('#setBtn');
    await page.click('[data-set-page="General"]'); // the Setup row is on General; Settings reopens on the page it was left on
    await page.click('#setWel');
    await page.locator('#welDlg[open]').waitFor({ timeout: 10000 });
    for (let i = 0; i < 4 && !(await page.locator('#welBody [data-act="change"]').count()); i++) await page.locator('#welFoot [data-act="back"]').click();
    await page.locator('#welBody [data-act="change"]').click();
    for (let i = 0; i < 50 && !(await app.evaluate(() => globalThis.wsAsks)); i++) await page.waitForTimeout(100);
    await page.waitForTimeout(400); // the tree, Mission and the files' rows redraw with the change's answer
    await page.keyboard.press('Escape');
  };
  const openKept = async () => {
    if (await page.locator('#files').isHidden()) await page.locator('#chats > .pane').first().locator('[data-tool=files]').click();
    if (!(await page.locator('#tree [data-lfile="proj/kept.md"]').count())) await page.locator('#tree [data-ldir="proj"]').click({ timeout: 8000 });
    await page.locator('#tree [data-lfile="proj/kept.md"]').click({ timeout: 8000 }); await page.locator('#mdlBody textarea').waitFor({ timeout: 8000 });
  };
  // An unsaved draft survives a cancelled change (the daemon answers the old folder, not changed).
  await openKept(); await page.locator('#mdlBody textarea').fill('old folder draft'); await page.keyboard.press('Escape');
  await change({ workspace: instance.workspace });
  assert.equal((await ask('kept.md')).path, path.join(instance.workspace, 'proj', 'kept.md'), 'cancelled: the same folder, the button still works');
  await openKept();
  assert.equal(await page.locator('#mdlBody textarea').inputValue(), 'old folder draft', 'a cancelled change kept the draft');
  await page.keyboard.press('Escape');
  const wsB = path.join(await mkdtemp(path.join(os.tmpdir(), 'p9-ws-b-')), 'work');
  await mkdir(path.join(wsB, 'proj'), { recursive: true }); await writeFile(path.join(wsB, 'proj', 'kept.md'), 'another file\n');
  // Changed: the old folder's draft is kept, read-only, never as the new folder's file of that name; set aside, that file opens.
  await change(wsB);
  assert.equal(await dev('kept.md').count(), 0, "changed: the old folder's file has no button, though the new folder has one by that name");
  await openKept();
  assert.deepEqual([await page.locator('#mdlBody textarea').inputValue(), await page.locator('#mdlBody textarea').evaluate(x => x.readOnly)], ['old folder draft', true], 'the draft is kept, read-only');
  await shot('folder-change-draft-kept');
  await page.locator('#mdlFoot [data-before]').click();
  // The stub answers the window only; the daemon still reads the first folder, so the file read again is that one's.
  await page.waitForFunction(() => { const v = document.querySelector('#mdlBody textarea')?.value; return v !== undefined && v !== 'old folder draft'; }, null, { timeout: 8000 })
    .catch(async () => assert.fail('the new folder\'s file did not open: ' + await page.locator('#mdlBody').innerText()));
  assert.equal(await page.locator('#mdlBody textarea').evaluate(x => x.readOnly), false, "this folder's file is editable");
  await page.keyboard.press('Escape');
  assert.equal(await page.locator('#side li', { hasText: 'kept.md' }).count(), 1, 'the list stays');
  await change(instance.workspace);
  assert.equal((await ask('kept.md')).path, path.join(instance.workspace, 'proj', 'kept.md'), 'back to the first folder: the button at once');
  await change({ error: 'workspace-not-started', detail: 'daemon-not-answering', workspace: path.join(path.dirname(wsB), 'work-c') });
  assert.equal(await dev('kept.md').count(), 0, 'a change that failed half-way on a third folder: no button');
});

// F10 PR C: Send to chat on a Changes row puts the file's path in that chat's box as a chip; it goes with the next message.
test('F10 C: Send to chat on a changed file adds a chip of its path to the chat\'s box, sent with the next message', { timeout: 120000 }, async (t) => {
  const { page, show, shot } = await chatDesktop(t, [['v2 diff out', 'v2 edited']], async proj => { await writeFile(path.join(proj, 'kept.md'), 'one\ntwo\nthree\nnew line\nfive\n'); if (process.platform !== 'win32') await writeFile(path.join(proj, 'a\\b.md'), 'x\n'); });
  const { pane, button } = await show();
  await button.click();
  await page.locator('#side .cf-tabs [role=tab]').nth(1).click();
  const send = name => page.locator('#side li', { hasText: name }).locator('[data-cf-send]');
  await send('kept.md').waitFor({ timeout: 8000 });
  assert.equal(await send('kept.md').textContent(), 'Send to chat');
  const chips = pane.locator('.attach .att-quote'), composer = pane.locator('.composer textarea');
  await send('kept.md').click();
  await chips.first().waitFor({ timeout: 5000 });
  assert.equal(await chips.count(), 1);
  assert.equal((await chips.first().locator('.truncate').textContent()).trim(), 'kept.md', 'the chip shows the file name');
  assert.equal(await chips.first().locator('[data-quote-go]').count(), 0, 'a file chip has no reply to jump to');
  assert.ok((await chips.first().getAttribute('title')).endsWith('kept.md'));
  assert.equal(await page.evaluate(() => document.activeElement?.matches('.composer textarea')), true, 'the box has focus');
  await shot('f10-send-to-chat');
  // Self-review: a second press on the same file adds no second chip.
  await send('kept.md').click(); await page.waitForTimeout(300);
  assert.equal(await chips.count(), 1, 'the same file is in the box once');
  // #610 round 1 finding 1: put aside with Ctrl+S and taken back, it is still a file chip, so Send to chat adds no second one.
  await composer.click(); await page.keyboard.press('Control+s');
  for (let i = 0; i < 50 && await chips.count(); i++) await page.waitForTimeout(100);
  assert.equal(await chips.count(), 0, 'Ctrl+S put the chip aside');
  await composer.click(); await page.keyboard.press('Control+s');
  const menu = page.locator('.drafts-menu'); await menu.waitFor({ timeout: 5000 });
  await menu.locator('.draft-take').first().click();
  await chips.first().waitFor({ timeout: 5000 });
  assert.equal(await chips.first().locator('[data-quote-go]').count(), 0, 'taken back, still a file chip');
  await send('kept.md').click(); await page.waitForTimeout(300);
  assert.equal(await chips.count(), 1, 'taken back, the same file is in the box once');
  // A second file, then × on it: one chip left.
  await send('whole.md').click();
  await chips.nth(1).waitFor({ timeout: 5000 });
  await chips.nth(1).locator('[data-unquote]').click();
  for (let i = 0; i < 50 && await chips.count() !== 1; i++) await page.waitForTimeout(100);
  assert.equal(await chips.count(), 1, 'x removes its chip');
  // #610 r1 (O293): a Linux file name with a backslash is labelled whole; only a Windows-shaped path splits on it.
  if (process.platform !== 'win32') {
    await send('b.md').click(); // its Changes row reads 'b.md' in 'a' (chat-files.mjs fwd, as in F10 B); the chip is the fix here
    await chips.nth(1).waitFor({ timeout: 5000 });
    assert.equal((await chips.nth(1).locator('.truncate').textContent()).trim(), 'a\\b.md', 'a backslash in a Linux name is part of the name');
    await chips.nth(1).locator('[data-unquote]').click();
    for (let i = 0; i < 50 && await chips.count() !== 1; i++) await page.waitForTimeout(100);
    assert.equal(await chips.count(), 1);
  }
  // Sent: the message carries the path as a quote, then what was typed; the box is empty after.
  await composer.click(); await page.keyboard.type('look at it'); await page.keyboard.press('Enter');
  const user = pane.locator('.msg.user').last();
  for (let i = 0; i < 100 && !((await user.textContent().catch(() => '')).includes('look at it')); i++) await page.waitForTimeout(100);
  const said = await user.textContent();
  assert.ok(said.includes('kept.md') && said.includes('look at it'), said);
  assert.ok(!said.includes('whole.md'), 'the removed chip is not sent');
  for (let i = 0; i < 50 && await chips.count(); i++) await page.waitForTimeout(100);
  assert.equal(await chips.count(), 0, 'the chip went with the message');
});

// MC-15: a file the agent changed through the shell (no edit call) is in the Changes tab, with its diff (shell-edits.mjs).
test('MC-15 the Changes tab lists files a turn changed through the shell', { timeout: 120000 }, async (t) => {
  const repo = async (proj) => {
    const git = (...args) => execFileSync('git', ['-C', proj, ...args]);
    git('init', '-q'); git('config', 'user.email', 't@example.invalid'); git('config', 'user.name', 't');
    for (const [f, text] of [['a.txt', 'one\ntwo\nthree\n'], ['gone.txt', 'bye\n'], ['old.txt', 'moving\nunchanged\nlines\n'], ['sp ace.txt', 'spaced\n'], ['predirty.txt', 'committed\n']]) await writeFile(path.join(proj, f), text);
    git('add', '-A'); git('commit', '-qm', 'start');
  };
  const { page, show, frame } = await chatDesktop(t, [['shell writes', 'shell done']], repo);
  const { button } = await show();
  await button.click();
  const items = page.locator('#side .cf-item'), tabs = page.locator('#side .cf-tabs [role=tab]');
  await tabs.nth(1).click();
  await page.locator('#side .cf-item[data-cf-file]', { hasText: 'a.txt' }).waitFor({ timeout: 8000 });
  const texts = (await items.allTextContents()).map((x) => x.replace(/\+\d+ −\d+/, '')); // MC-13's line counts aside
  assert.equal(texts.length, 9, 'eight shell-changed files and tool.md from its own Write: ' + texts.join(' | '));
  for (const want of ['Diffa.txtEdited · proj', 'Diffnew.mdCreated · proj', 'Diffgone.txtDeleted · proj', 'Difftool.mdCreated · proj']) assert.ok(texts.includes(want), want + ' in ' + texts.join(' | '));
  await pick(items.filter({ hasText: 'a.txt' }));
  await page.locator('#side .art-bar .art-title', { hasText: 'proj/a.txt' }).waitFor({ timeout: 8000 });
  const f = await frame();
  assert.deepEqual(await f.locator('.del').allTextContents(), ['- two']);
  assert.deepEqual(await f.locator('.add').allTextContents(), ['+ TWO']);
});

// O12 piece 1, Create PR (design on the O12 row, after #613's four rounds): the button in the Changes tab sends its own message,
// the Changes list as one JSON array, and never touches the box: its text, quote chips and attachments stay for the user's own
// send. A name with a quote and a newline survives, a git rename names its old path, a deleted file says so. While the chat
// works it is not asked (#638 r1), and the box says why under itself; a double click asks once.
test('O12 Create PR sends the Changes list as its own message and leaves the box alone', { timeout: 150000 }, async (t) => {
  let projDir;
  const repo = async (proj) => {
    projDir = proj;
    const git = (...args) => execFileSync('git', ['-C', proj, ...args]);
    git('init', '-q'); git('config', 'user.email', 't@example.invalid'); git('config', 'user.name', 't');
    for (const [f, text] of [['a.txt', 'one\ntwo\nthree\n'], ['gone.txt', 'bye\n'], ['old.txt', 'moving\nunchanged\nlines\n'], ['sp ace.txt', 'spaced\n'], ['predirty.txt', 'committed\n']]) await writeFile(path.join(proj, f), text);
    git('add', '-A'); git('commit', '-qm', 'start');
  };
  // A start that takes 1.5 s before the prompt goes (P9_SHELL_START_MS), so a Stop can land in it.
  const { id, page, show, shot, call } = await chatDesktop(t, [['shell writes', 'shell done'], ['shell odd', 'shell done']], repo, { P9_SHELL_START_MS: '1500' });
  const { pane, button } = await show();
  await button.click();
  await page.locator('#side .cf-tabs [role=tab]').nth(1).click();
  const rows = page.locator('#side .cf-item[data-cf-file]');
  await rows.filter({ hasText: 'plain.txt' }).waitFor({ timeout: 8000 });
  const shown = await rows.count();
  const box = pane.locator('.composer textarea');
  await page.locator('#side [data-cf-send]').first().click(); // a file chip in the box, put there for another reason
  await pane.locator('.attach .att-quote').first().waitFor({ timeout: 8000 });
  const chips = await pane.locator('.attach .att-quote').allTextContents();
  await box.fill('my own words');
  const create = page.locator('#side [data-cf-pr]');
  await create.dblclick(); // two clicks: one request
  const users = async () => {
    const all = [];
    for (let after = 0, pg; (pg = await call('/chat/events?after=' + after + '&only=' + id)).events.length; after = pg.cursor) all.push(...pg.events);
    return all.filter(e => e.type === 'update' && e.data.sessionUpdate === 'agent_message_chunk' && e.data.content?.text?.startsWith('echo:Create a pull request')).map(e => e.data.content.text.slice(5)); // the setup turns echo too
  };
  let got = [];
  for (const end = Date.now() + 20000; Date.now() < end && !got.length; await new Promise(r => setTimeout(r, 200))) got = await users();
  assert.equal(got.length, 1, 'the agent got the request once: ' + JSON.stringify(got.map(g => g.slice(0, 90))));
  const block = /```json\n([\s\S]*?)\n```/.exec(got[0]);
  assert.ok(block, 'the files are in a json block: ' + got[0].slice(0, 300));
  // Owner wants to be asked each time: staged files outside the list and unpushed commits are named and asked about, never decided.
  assert.match(got[0], /staged files not in the list and unpushed commits: if there are any, name them, ask me whether to include them and wait/, 'the agent is told to ask first');
  const list = JSON.parse(block[1]);
  assert.equal(list.length, shown, 'one entry a Changes row');
  assert.ok(list.every(f => path.isAbsolute(f.path)), 'paths as the Changes tab has them');
  const by = name => list.find(f => path.basename(f.path) === name);
  assert.equal(path.basename(by('moved.txt')?.from ?? ''), 'old.txt', 'a git rename names its old path');
  assert.equal(by('gone.txt')?.deleted, true, 'a deleted file says so');
  assert.ok(by('o"dd\nfilter.evil.clean=x.txt'), 'a name with a quote and a newline comes through whole');
  assert.equal(await box.inputValue(), 'my own words', 'the box keeps its text');
  assert.deepEqual(await pane.locator('.attach .att-quote').allTextContents(), chips, 'and its chip');
  // #638: a working chat is not asked (a queued request would join the next queued message, and Stop would put it in the box).
  await call('/chat/' + id + '/prompt', 'POST', { text: 'long work' });
  await pane.getByText('Step 2').first().waitFor({ timeout: 15000 });
  // #638 r2: the daemon decides (the window's idle can be behind): an idle-only prompt is refused, nothing held.
  const probe = await call('/chat/' + id + '/prompt', 'POST', { text: 'idle probe', when: 'idle' });
  assert.deepEqual([probe.status, probe.error, probe.held], [409, 'turn-running', undefined], 'refused while a turn runs');
  await create.click();
  await pane.locator('[data-box-say]', { hasText: 'the chat is working' }).waitFor({ timeout: 8000 });
  await new Promise(r => setTimeout(r, 1500));
  assert.equal((await users()).length, 1, 'a working chat is not asked');
  assert.equal(await box.inputValue(), 'my own words', 'the box still keeps its text');
  assert.deepEqual(await pane.locator('.attach .att-quote').allTextContents(), chips, 'and its chip');
  await shot('o12-create-pr-sent');
  // #638 redesign r1: a request handed back before it went (a lock the agent refuses during the start) is said in the chat,
  // not put in the box.
  assert.equal((await call('/chat/' + id + '/cancel', 'POST', {})).status, 200, 'long work stopped');
  const ended = async () => { const all = []; for (let after = 0, pg; (pg = await call('/chat/events?after=' + after + '&only=' + id)).events.length; after = pg.cursor) all.push(...pg.events);
    return all.some(e => e.type === 'turn-end' && e.data?.stopReason === 'cancelled'); };
  for (const end = Date.now() + 15000; Date.now() < end && !await ended(); await new Promise(r => setTimeout(r, 200)));
  assert.ok(await ended(), 'the long work ended');
  for (const dir of [projDir, path.dirname(projDir)]) await writeFile(path.join(dir, 'fail-mode'), 'plan'); // the fake agent (its folder) refuses the lock's mode
  await create.click();
  await new Promise(r => setTimeout(r, 300));
  assert.equal((await call('/agent-lock', 'POST', { on: true })).status, 200, 'lock pressed during the start');
  await pane.getByText('Not sent (refused): Create a pull request').first().waitFor({ timeout: 8000 });
  { const all = []; for (let after = 0, pg; (pg = await call('/chat/events?after=' + after + '&only=' + id)).events.length; after = pg.cursor) all.push(...pg.events);
    // refused, not stopped: neither the window nor a phone (stopped and cancelled go back in its box) takes it into a draft.
    assert.deepEqual(all.filter(e => e.type === 'unheld').map(e => [e.data.why, e.data.idle]), [['refused', true]], 'the hand-back'); }
  await new Promise(r => setTimeout(r, 1500));
  assert.equal(await box.inputValue(), 'my own words', 'the handed-back request stayed out of the box');
  assert.deepEqual(await pane.locator('.attach .att-quote').allTextContents(), chips, 'and the chip stayed');
  assert.equal((await users()).length, 1, 'the stopped request never reached the agent');
  await shot('o12-create-pr-stopped');
});

// MC-13, MC-14: each changed file shows its lines added and removed over all its writes in the chat, and what its newest write
// did: a file the chat created and then edited no longer reads "Created"; a file edited twice says so. Main showed no counts and
// kept "Created" for good. The diff view still steps through every write.
test('MC-13 MC-14 the Changes tab counts lines over a file\'s writes and says Created, edited after a later edit', { timeout: 120000 }, async (t) => {
  const { page, show, frame, shot } = await chatDesktop(t, [['mc13 writes', 'mc13 done']]);
  const { button } = await show();
  await button.click();
  await shot('mc13-first-open-at-click'); // the first open, before the list's chunk has loaded
  const items = page.locator('#side .cf-item'), tabs = page.locator('#side .cf-tabs [role=tab]');
  await tabs.nth(1).click();
  await page.locator('#side .cf-item[data-cf-file] .cf-sub', { hasText: '· proj' }).first().waitFor({ timeout: 8000 });
  await shot('mc13-changes-tab');
  assert.deepEqual(await items.allTextContents(), ['Diffredo.md+4 −2Created, edited ×1 · proj', 'Diffnotes.md+2 −1Edited ×2 · proj', 'Diffnew.md+4 −1Created, edited ×1 · proj'],
    'newest first; counts summed over the finished writes (the failed one is left out); redo.md, deleted and written again, counts its edits from the new file');
  assert.equal(await items.filter({ hasText: 'new.md' }).locator('.cf-lines').getAttribute('title'), '4 lines added, 1 removed, over 2 writes in this chat');
  assert.equal(await items.filter({ hasText: 'notes.md' }).locator('.cf-add').evaluate(e => getComputedStyle(e).color) !== await items.filter({ hasText: 'notes.md' }).locator('.cf-del').evaluate(e => getComputedStyle(e).color), true, 'added and removed in different colours');
  await pick(items.filter({ hasText: 'new.md' }));
  await page.locator('#side .art-bar .art-title', { hasText: 'proj/new.md' }).waitFor({ timeout: 8000 });
  assert.match(await (await frame()).locator('pre').textContent(), /@@ Edit 1 of 2 @@[\s\S]*@@ Edit 2 of 2 @@/, 'the diff view steps through both writes');
});

// MC-15: the Changes tab says shell edits are listed only in a git folder (the page cannot tell which folders are), under the
// list; the Artifacts tab does not.
test('MC-15 the Changes tab says files changed through the shell are listed only in a git folder', { timeout: 120000 }, async (t) => {
  const { page, show } = await chatDesktop(t, [['mc13 writes', 'mc13 done']]);
  const { button } = await show();
  await button.click();
  const tabs = page.locator('#side .cf-tabs [role=tab]'), foot = page.locator('#side .cf-foot');
  await tabs.nth(1).click();
  await page.locator('#side .cf-item[data-cf-file]').first().waitFor({ timeout: 8000 });
  assert.equal(await foot.textContent(), 'Files changed through the shell are listed only when this chat\'s folder is in a normal git repository, not a linked worktree or submodule.');
  assert.ok(await foot.isVisible(), 'shown under the list');
  await tabs.nth(0).click();
  await page.locator('#side .cf-tabs [aria-selected=true]', { hasText: 'Artifacts' }).waitFor({ timeout: 8000 });
  assert.equal(await foot.count(), 0, 'not on the Artifacts tab');
});

// MC-13: the list is a chunk loaded on the panel's first open. A load that fails after another panel took the side leaves
// that panel alone (Reviewer, #495); one that fails while the list is shown says so, and the next open loads it.
test('MC-13 a Changes list that failed to load comes back on the next open', { timeout: 120000 }, async (t) => {
  const { page, show, app } = await chatDesktop(t, [['mc13 writes', 'mc13 done'], [`Here:\n${F}markdown artifact Held one\n# Kept\n${F}`, 'echo:Here']]);
  // The window loads over p9://, which page.route does not see; the main process's session can hold or cancel the chunk.
  const block = mode => app.evaluate(({ session }, mode) => { globalThis.mc13Held = null; session.defaultSession.webRequest.onBeforeRequest(mode ? (d, cb) => !/\/chat-files[^/]*\.js(\?|$)/.test(d.url) ? cb({}) : mode === 'hold' ? globalThis.mc13Held = cb : cb({ cancel: true }) : null); }, mode);
  const { button } = await show();
  await block('hold');
  await button.click();
  await app.evaluate(() => new Promise(r => { const t0 = Date.now(), go = () => globalThis.mc13Held || Date.now() - t0 > 8000 ? r() : setTimeout(go, 50); go(); }));
  await page.locator('#chats .artifact-chip[data-title="Held one"]').first().click();
  await page.locator('#side .art-bar .art-title', { hasText: 'Held one' }).waitFor({ timeout: 8000 });
  assert.equal(await app.evaluate(() => { const cb = globalThis.mc13Held; if (cb) cb({ cancel: true }); return Boolean(cb); }), true, 'the chunk was held until the artifact took the side');
  await page.waitForTimeout(500);
  assert.equal(await page.locator('#side', { hasText: 'could not be loaded' }).count(), 0, 'the failed load leaves the artifact panel alone');
  await page.locator('#side .art-bar .art-title', { hasText: 'Held one' }).waitFor({ timeout: 2000 });
  await block('fail');
  await button.click();
  await page.locator('#side', { hasText: 'The list could not be loaded. Open it again to retry.' }).waitFor({ timeout: 8000 });
  await block(null);
  await page.locator('#side [data-side-close]').click();
  await button.click();
  await page.locator('#side .cf-tabs [role=tab]').first().waitFor({ timeout: 8000 });
  assert.equal(await page.locator('#side', { hasText: 'could not be loaded' }).count(), 0);
});

// O121 part 4b: a deleted file says Deleted in the Changes tab, and a moved one says where it came from in its diff.
test('O121 part 4b: the Changes tab marks a v2 deleted file and a v2 renamed file', { timeout: 120000 }, async (t) => {
  const { page, show, frame } = await chatDesktop(t, [['v2 kinds', 'v2 kinds done']]);
  const { button } = await show();
  await button.click();
  const items = page.locator('#side .cf-item'), tabs = page.locator('#side .cf-tabs [role=tab]');
  await tabs.nth(1).click();
  await page.locator('#side .cf-item[data-cf-file] .cf-sub', { hasText: 'Deleted · proj' }).waitFor({ timeout: 8000 });
  assert.deepEqual((await items.allTextContents()).sort(), ['Diffgone.md+0 −1Deleted · proj', 'Diffmoved.md+1 −1Edited · proj']);
  await pick(items.filter({ hasText: 'moved.md' }));
  await page.locator('#side .art-bar .art-title', { hasText: 'proj/moved.md' }).waitFor({ timeout: 8000 });
  const f = await frame();
  assert.match(await f.locator('pre').innerText(), /^Renamed from was\.md\n@@ -1 \+1 @@\n- a\n\+ b/);
});

// #423 FIX1: a status-only update (no content) rebuilds the call's files; the deleted mark it had stays (as created does).
test('O121 part 4b: a v2 deleted file stays Deleted after a status-only completion and a later update for another file', { timeout: 120000 }, async (t) => {
  const { page, show } = await chatDesktop(t, [['v2 delete then done', 'v2 delete done']]);
  const { button } = await show();
  await button.click();
  const items = page.locator('#side .cf-item');
  await page.locator('#side .cf-tabs [role=tab]').nth(1).click();
  await page.locator('#side .cf-item[data-cf-file]', { hasText: 'other.md' }).waitFor({ timeout: 8000 });
  assert.deepEqual((await items.allTextContents()).sort(), ['Diffgone.md+0 −1Deleted · proj', 'Diffother.md+1 −1Edited · proj']);
});

test('artifacts: a chat\'s artifact is still listed after it compacts and the window reloads', { timeout: 120000 }, async (t) => {
  const { id, turn, page, shot, show, frame } = await chatDesktop(t, [[`Here:\n${F}markdown artifact Release notes\n# Shipped\n\nThe list works.\n${F}`, 'echo:Here']]);
  await show();
  await page.waitForFunction(id => document.querySelector('.pane[data-id="' + id + '"] .ptool [data-chat-files]')?.textContent.trim() === '1', id, { timeout: 15000 });
  // The chat compacts and works on: the artifact falls out of the newest 200 blocks a reload loads.
  await turn('compact', 'after compact');
  await turn('many steps', 'All steps done.');
  await page.reload();
  const { pane, button: again } = await show();
  await pane.locator('[data-earlier]').waitFor({ timeout: 15000 });
  assert.equal(await pane.getByText('Release notes').count(), 0, 'the artifact\'s reply is not loaded');
  await again.click();
  const items = page.locator('#side .cf-item');
  await items.first().waitFor({ timeout: 8000 });
  assert.equal(await items.count(), 1);
  assert.match(await items.nth(0).textContent(), /^MarkdownRelease notesArtifact$/);
  await shot('chat-files-after-compact');
  await pick(items.nth(0));
  assert.equal(await (await frame()).locator('h1').textContent(), 'Shipped');
});

// O26-O28 (0.1.9): the chat's artifact list and the panel artifact's life. Sample data; two chats in the left panel.
// The shown chat first (the one a reply goes to), then the other listed chats.
const chatIds = page => page.evaluate(() => [...new Set([...[...document.querySelectorAll('#chats > .pane[data-id]')].map(e => e.dataset.id), ...[...document.querySelectorAll('#navList .row[data-chat]')].map(e => e.dataset.chat)])]);
const showChat = async (page, id) => { await page.click(`#nav .row[data-chat="${id}"]`); await page.waitForFunction(id => document.querySelector(`#chats .pane[data-id="${id}"]`), id, { timeout: 5000 }); };

test('artifacts (O26): the list shows one row per title, opening the newest version; the older ones are reachable from it', { timeout: 90000 }, async (t) => {
  const { page, shot, reply, rendered } = await launch(t);
  // The same artifact re-sent (identical) and then changed: the case of a chat that re-sent its checklist 30 times.
  await reply(`${F}markdown artifact P9 checklist\n# One\n${F}`);
  await page.evaluate(text => window.__artifact.reply(text), `${F}markdown artifact P9 checklist\n# One\n${F}`);
  await reply(`${F}markdown artifact P9 checklist\n# Two\n${F}`);
  await reply(`${F}markdown artifact Other notes\n# Other\n${F}`);
  await page.evaluate(() => window.__side.close('artifact'));
  const [id] = await chatIds(page);
  await page.locator(`#chats .pane[data-id="${id}"] [data-chat-files]`).click();
  const items = page.locator('#side .cf-item');
  await items.first().waitFor({ timeout: 8000 });
  const rows = (await items.allTextContents()).filter(r => /P9 checklist/.test(r));
  assert.deepEqual(rows, ['MarkdownP9 checklistArtifact · 2 versions'], 'one row for the title, with its two different versions');
  await shot('o26-artifact-list');
  await pick(items.filter({ hasText: 'P9 checklist' }));
  const head = () => (rendered().then(f => f.locator('h1').textContent()));
  assert.equal(await head(), 'Two', 'opens the newest version');
  assert.match(await page.locator('#side .stitle').textContent(), /P9 checklist · version 2 of 2/);
  await page.locator('#side [data-art-mode]', { hasText: 'Older version' }).click();
  await page.waitForFunction(() => /version 1 of 2/.test(document.querySelector('#side .stitle').textContent), null, { timeout: 5000 });
  assert.equal(await head(), 'One', 'the older version is reachable from it');
  await page.locator('#side [data-art-mode]', { hasText: 'Newer version' }).click();
  await page.waitForFunction(() => /version 2 of 2/.test(document.querySelector('#side .stitle').textContent), null, { timeout: 5000 });
  assert.equal(await head(), 'Two');
  await shot('o26-artifact-versions');
  // The first version sent again, last: still one row with two versions, and it opens that one (the newest send).
  await page.evaluate(text => window.__artifact.reply(text), `${F}markdown artifact P9 checklist\n# One\n${F}`);
  await page.locator(`#chats .pane[data-id="${id}"] [data-chat-files]`).click();
  await page.locator('#side .cf-tabs').waitFor({ timeout: 8000 });
  assert.deepEqual((await items.allTextContents()).filter(r => /P9 checklist/.test(r)), ['MarkdownP9 checklistArtifact · 2 versions'], 'a re-sent older version: still one row');
  await pick(items.filter({ hasText: 'P9 checklist' }));
  assert.equal(await head(), 'One');
  assert.match(await page.locator('#side .stitle').textContent(), /version 2 of 2/);
  // Phase 2 review: two versions with the same text but a different type are still two places to step between.
  await page.evaluate(text => window.__artifact.reply(text), `${F}html artifact Same text\n<b>same</b>\n${F}`);
  await page.evaluate(text => window.__artifact.reply(text), `${F}markdown artifact Same text\n<b>same</b>\n${F}`);
  await page.locator(`#chats .pane[data-id="${id}"] [data-chat-files]`).click();
  await page.locator('#side .cf-tabs').waitFor({ timeout: 8000 });
  await pick(items.filter({ hasText: 'Same text' }));
  await page.waitForFunction(() => /Same text · version 2 of 2/.test(document.querySelector('#side .stitle').textContent), null, { timeout: 5000 });
  await page.locator('#side [data-art-mode]', { hasText: 'Older version' }).click();
  await page.waitForFunction(() => /Same text · version 1 of 2/.test(document.querySelector('#side .stitle').textContent), null, { timeout: 5000 });
});

test('artifacts (O27): a panel artifact stays open while its chat is in view; the user\'s Pin button pins it', { timeout: 90000 }, async (t) => {
  const { page, shot, reply } = await launch(t);
  const mode = () => page.evaluate(() => window.__side.current());
  const [a, b] = await chatIds(page);
  assert.ok(b, 'two sample chats');
  await showChat(page, a);
  await reply(`${F}html artifact Panel stays\n<h1>Panel</h1>\n${F}`);
  assert.deepEqual(await mode(), { slot: 'artifact', mode: 'panel' });
  // Its chat stays in view while chats re-render: replies without an artifact in it and in the other chat, a re-render.
  for (const [text, id] of [['more words', a], ['other chat words', b], ['still here', a]]) {
    await page.evaluate(([text, id]) => window.__artifact.reply(text, id), [text, id]);
    await page.evaluate(() => window.__artifact.render());
    assert.deepEqual(await mode(), { slot: 'artifact', mode: 'panel' }, `still open after "${text}"`);
  }
  await page.waitForTimeout(1500);
  assert.deepEqual(await mode(), { slot: 'artifact', mode: 'panel' }, 'still open a while later');
  // The user pins it: it is pinned, and it survives the next turn's end and a trip to the other chat and back.
  await page.locator('#side [data-art-mode]', { hasText: 'Pin' }).click();
  assert.deepEqual(await mode(), { slot: 'artifact', mode: 'pinned' }, 'the Pin button pins it');
  assert.equal(await page.locator('#side [data-art-mode]', { hasText: 'Pin' }).getAttribute('aria-pressed'), 'true');
  await page.evaluate(([id]) => window.__artifact.reply('a turn without an artifact', id), [a]);
  assert.deepEqual(await mode(), { slot: 'artifact', mode: 'pinned' }, 'still pinned after a turn ends');
  // The agent re-sends it (unpinned in its fence, as a chat that re-sends its checklist every turn does): the user's Pin wins.
  await page.evaluate(([id, text]) => window.__artifact.reply(text, id), [a, `${F}html artifact Panel stays\n<h1>Panel, again</h1>\n${F}`]);
  await page.waitForFunction(() => window.__artifact.state()?.art.src.includes('again'), null, { timeout: 5000 });
  assert.deepEqual(await mode(), { slot: 'artifact', mode: 'pinned' }, 'still pinned after the agent re-sends it');
  await showChat(page, b); await showChat(page, a);
  assert.deepEqual(await mode(), { slot: 'artifact', mode: 'pinned' }, 'back in its chat: still open, still pinned');
  await shot('o27-pinned-by-user');
});

test('artifacts (O28): a pinned artifact shows only in its own chat: hidden in another, back on return', { timeout: 90000 }, async (t) => {
  const { page, shot, reply } = await launch(t);
  const mode = () => page.evaluate(() => window.__side.current());
  const [a, b] = await chatIds(page);
  await showChat(page, a);
  await reply(`${F}html artifact pinned Mine only\n<h1>Mine</h1>\n${F}`);
  assert.deepEqual(await mode(), { slot: 'artifact', mode: 'pinned' });
  await showChat(page, b);
  assert.equal(await mode(), null, 'another chat: the artifact is not shown');
  assert.equal(await page.locator('#side').isHidden(), true);
  await shot('o28-other-chat');
  await showChat(page, a);
  assert.deepEqual(await mode(), { slot: 'artifact', mode: 'pinned' }, 'back in its chat: shown, still pinned');
  assert.equal(await page.locator('#side .stitle').textContent(), 'Mine only');
});
