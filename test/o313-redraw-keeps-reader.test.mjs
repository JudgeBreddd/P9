// O313: tool calls arriving while the reader selects text, or types, leave the reader alone. The selection stays on the
// same words in the same nodes, its Comment button works, and the phone's composer stays the same node with the focus.
// Real daemon, the fake agent ('reply then tools': a reply, then three tool calls once 'go' is in the folder).
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { _electron, chromium } from '@playwright/test';
import { daemon, http, authenticated, root, watchStartup, waitStartup, remoteDaemon, passkeyDevice, enrollDevice } from './helpers.mjs';

const fake = path.join(root, 'test/fake-acp-agent.mjs');
const until = async (check, what, ms = 15000) => {
  for (const end = Date.now() + ms; Date.now() < end; await new Promise((resolve) => setTimeout(resolve, 200))) if (await check()) return;
  assert.fail('timed out: ' + what);
};
const PARA = 'The second paragraph';

// Selects PARA in the reply under root (a CSS selector for the replies), keeps its text node, and counts how often a
// reply node holding it is taken out of the page.
const select = (page, replies, hist) => page.evaluate(([replies, hist, want]) => {
  document.activeElement?.blur(); // as a drag over the text does: the press takes the focus out of the message box
  const reply = [...document.querySelectorAll(replies)].find((el) => el.textContent.includes(want));
  const walk = document.createTreeWalker(reply, NodeFilter.SHOW_TEXT); let node; while ((node = walk.nextNode()) && !node.data.includes(want));
  const at = node.data.indexOf(want), range = document.createRange(); range.setStart(node, at); range.setEnd(node, at + want.length);
  getSelection().removeAllRanges(); getSelection().addRange(range);
  window.__o313 = { node, removed: 0 };
  new MutationObserver((list) => { for (const m of list) for (const gone of m.removedNodes) if (gone.contains?.(node) || gone === node) window.__o313.removed++; })
    .observe(document.querySelector(hist), { subtree: true, childList: true });
  document.querySelector(hist).dispatchEvent(new PointerEvent('pointerup', { bubbles: true }));
}, [replies, hist, PARA]);
const kept = (page) => page.evaluate(() => { const s = getSelection(), r = s.rangeCount && s.getRangeAt(0);
  return { text: s.toString(), connected: window.__o313.node.isConnected, same: !!r && r.startContainer === window.__o313.node, removed: window.__o313.removed, button: document.querySelectorAll('.comment-pop').length }; });

async function desktop(t, name) {
  const instance = await daemon(t, undefined, false, async () => ({ args: ['--acp-override', fake] }));
  const dir = await mkdtemp(path.join(os.tmpdir(), 'p9-' + name + '-')), profile = path.join(dir, 'profile');
  // Cleanup is registered before the launch: the window closes (or is killed when the close fails or hangs), has exited,
  // and only then is its profile removed.
  let app;
  t.after(async () => {
    const proc = app?.process();
    if (proc) {
      const exited = proc.exitCode !== null || proc.signalCode !== null ? null : new Promise((resolve) => proc.once('exit', resolve));
      let timer;
      await Promise.race([app.close().catch(() => {}), new Promise((resolve) => { timer = setTimeout(resolve, 15000); })]);
      clearTimeout(timer);
      if (proc.exitCode === null && proc.signalCode === null) proc.kill();
      await exited;
    }
    await rm(dir, { recursive: true, force: true });
  });
  const env = { ...process.env }; delete env.ELECTRON_RUN_AS_NODE;
  const call = (route, method = 'GET', body) => http({ socketPath: instance.credentials.socketPath, route, method,
    headers: { ...authenticated(instance.credentials), ...(body === undefined ? {} : { 'content-type': 'application/json' }) },
    body: body === undefined ? undefined : JSON.stringify(body) }).then((result) => JSON.parse(result.text));
  const id = (await call('/chat', 'POST', { provider: 'claude' })).conversation;
  app = await _electron.launch({ args: [path.join(root, 'apps/desktop/start.cjs'), '--state', instance.state, '--user-data-dir=' + profile], env, chromiumSandbox: true, timeout: 20000 });
  const page = await app.firstWindow(), watch = watchStartup(page);
  await waitStartup(page, watch, page.locator('#navList .row[data-chat="' + id + '"]'), { what: name + ' row', chat: id, timeout: 15000 });
  await page.locator('#nav .row[data-chat="' + id + '"]').click();
  const pane = page.locator('.pane[data-id="' + id + '"]');
  const send = async (text) => { await pane.locator('.composer textarea').click(); await page.keyboard.type(text); await page.keyboard.press('Enter'); };
  return { instance, page, pane, send };
}

// Selects text in the reply, lets the three tool calls arrive, and checks the selection and its Comment button.
async function desktopKeeps(t, name, before) {
  const { instance, page, pane, send } = await desktop(t, name);
  if (before) { await send(before.prompt); await until(async () => (await pane.innerText()).includes(before.done), before.prompt + ' answered', 30000); }
  await send('reply then tools');
  await until(async () => (await pane.innerText()).includes(PARA), 'the reply is drawn');
  await select(page, '.pane .msg.agent', '.pane .hist');
  await page.locator('.comment-pop').waitFor({ timeout: 5000 });
  await writeFile(path.join(instance.workspace, 'go'), '');
  await until(async () => (await pane.innerText()).includes('Read part 1.3'), 'the tool calls are drawn');
  await page.waitForTimeout(800); // the last update (completed) and its redraw
  const after = await kept(page);
  assert.deepEqual(after, { text: PARA, connected: true, same: true, removed: 0, button: 1 }, 'the selection and its button went through the tool calls');
  await page.locator('.comment-pop').click();
  assert.equal(await page.locator('.quote-box blockquote').textContent({ timeout: 5000 }), PARA, 'Comment opens the box on the selected words');
  await writeFile(path.join(instance.workspace, 'go2'), '');
}

test('O313 desktop: a selection in a reply keeps its words and a working Comment while tool calls arrive', { timeout: 90000 }, (t) => desktopKeeps(t, 'o313-d'));
test('O313 desktop: the same with the chat past its 200-step window, where each tool call slides what is drawn', { timeout: 120000 },
  (t) => desktopKeeps(t, 'o313-w', { prompt: 'many steps', done: 'All steps done.' }));

test('O313 phone: a selection keeps its words and a working Comment, and the composer keeps its node, text and focus, while tool calls arrive', { timeout: 120000 }, async (t) => {
  const server = await remoteDaemon(t, { setup: async (paths) => {
    await mkdir(path.join(paths.workspace, 'hub'), { recursive: true });
    await writeFile(path.join(paths.workspace, 'hub', 'registry.json'), JSON.stringify({ scripts: [], apps: [], pages: [] }));
    await writeFile(path.join(paths.directory, 'settings.json'), JSON.stringify({ registry: 'hub/registry.json', hub: 'hub', server_host: 'test-server' }));
    return { args: ['--settings', path.join(paths.directory, 'settings.json')] };
  }, args: ['--acp-override', fake] });
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const device = await passkeyDevice(browser, server, 'o313');
  const session = await enrollDevice(server, device);
  const { page, context } = device;
  await context.addCookies([{ name: 'p9s', value: session.token, url: server.origin, httpOnly: true, secure: true, sameSite: 'Strict' }]);
  await context.addInitScript(() => Object.defineProperty(navigator, 'onLine', { get: () => true, configurable: true }));
  await page.goto(server.origin + '/phone/');
  await page.evaluate((csrf) => sessionStorage.setItem('p9-csrf', csrf), session.csrf);
  await page.reload();
  await page.setViewportSize({ width: 390, height: 844 });
  const made = page.waitForResponse((r) => new URL(r.url()).pathname === '/chat' && r.request().method() === 'POST' && r.status() === 201, { timeout: 10000 });
  await page.click('#newChat'); await page.click('#sheet[open] [data-new="claude"]');
  const id = String((await (await made).json()).conversation);
  await page.waitForFunction((id) => location.hash === '#chat=' + id && !document.querySelector('#events').textContent.includes('Loading'), id, { timeout: 10000 });
  const run = async (go, n) => {
    await page.fill('#prompt', 'reply then tools'); await page.click('#composer button[type="submit"]');
    await until(async () => (await page.locator('#events').innerText()).includes(`reply ${n}.`), 'reply ' + n + ' is drawn');
    return () => writeFile(path.join(server.workspace, go), '');
  };
  // Turn n's last tool row has reached completed (the three calls fold into one group, its rows closed).
  const tools = async (n) => { await until(() => page.evaluate((title) => [...document.querySelectorAll('#events article[data-kind="tool"]')]
    .some((row) => row.dataset.status === 'completed' && row.textContent.includes(title)), `Read part ${n}.3`), 'turn ' + n + "'s tool calls are drawn"); await page.waitForTimeout(800); };
  // The selection, its button, then the tool calls.
  let go = await run('go', 1);
  await select(page, '#events article[data-kind="agent"]', '#events');
  await page.locator('.comment-pop').waitFor({ timeout: 5000 });
  await go(); await tools(1);
  assert.deepEqual(await kept(page), { text: PARA, connected: true, same: true, removed: 0, button: 1 }, 'the selection and its button went through the tool calls');
  await page.locator('.comment-pop').click();
  assert.equal(await page.locator('.quote-box blockquote').textContent({ timeout: 5000 }), PARA, 'Comment opens the box on the selected words');
  await page.keyboard.press('Escape');
  await writeFile(path.join(server.workspace, 'go2'), '');
  await until(async () => (await page.locator('#events').innerText()).includes('tools read'), 'the first turn ended');
  await page.evaluate(() => document.querySelectorAll('.quote-box, .comment-pop').forEach((el) => el.remove()));
  // Typing in the composer while the next turn's tool calls arrive: the same nodes, the text, the focus, and the box on screen.
  for (const file of ['go', 'go2']) await import('node:fs').then((fs) => fs.rmSync(path.join(server.workspace, file)));
  go = await run('go', 2);
  await page.locator('#prompt').click(); await page.keyboard.type('a draft');
  await page.evaluate(() => {
    const box = document.querySelector('#prompt'), form = document.querySelector('#composer');
    window.__box = { box, form, off: 0, removed: 0 };
    new MutationObserver((list) => { for (const m of list) for (const gone of m.removedNodes) if (gone.contains?.(box)) window.__box.removed++; }).observe(document.body, { subtree: true, childList: true });
    const look = () => { const r = box.getBoundingClientRect(); if (box.closest('[hidden]') || !r.height || r.bottom > innerHeight + 1 || r.top < 0) { window.__box.off++; } requestAnimationFrame(look); };
    requestAnimationFrame(look);
  });
  await go(); await tools(2);
  const box = await page.evaluate(() => ({ same: document.querySelector('#prompt') === window.__box.box && document.querySelector('#composer') === window.__box.form, removed: window.__box.removed,
    off: window.__box.off, focused: document.activeElement === window.__box.box, value: window.__box.box.value }));
  assert.deepEqual(box, { same: true, removed: 0, off: 0, focused: true, value: 'a draft' }, 'the composer stayed put through the tool calls');
  await writeFile(path.join(server.workspace, 'go2'), '');
});

// The tool call's other blocks (its screenshots here) keep their nodes too: two screenshots near the top of a full window,
// then steps that slide the window past the first. The second screenshot's wrapper stays the same node.
test('O313 desktop: a tool call\'s screenshot keeps its node as the window slides past an earlier one', { timeout: 120000 }, async (t) => {
  const { instance, page, pane, send } = await desktop(t, 'o313-s');
  await send('two shots then steps');
  await until(async () => (await pane.innerText()).includes('Shots up.'), 'the shots and steps are drawn', 30000);
  await until(() => pane.locator('.agent-imgs').count().then((n) => n === 2), 'both screenshots are drawn');
  await page.evaluate(() => { const all = document.querySelectorAll('.pane .agent-imgs'); window.__shot = { first: all[0], second: all[1] }; });
  await writeFile(path.join(instance.workspace, 'go'), '');
  await until(async () => (await pane.innerText()).includes('Slid.'), 'the window slid', 30000);
  await page.waitForTimeout(500);
  assert.deepEqual(await page.evaluate(() => ({ firstGone: !window.__shot.first.isConnected || ![...document.querySelectorAll('.pane .agent-imgs')].includes(window.__shot.first),
    secondKept: window.__shot.second.isConnected, wrappers: document.querySelectorAll('.pane .agent-imgs').length })),
  { firstGone: true, secondKept: true, wrappers: 1 }, 'the first screenshot left the window and the second kept its wrapper');
});
