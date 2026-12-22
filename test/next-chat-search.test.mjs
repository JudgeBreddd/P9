// The top search ("Search chats and projects…") on a real daemon: what was said in Claude and Codex chats shows in a
// dropdown under the box, one entry a match with its chat, project and agent, the words marked and lines around them,
// archived chats marked; the chat list is never filtered; picking one opens the chat at that message, loading earlier
// pages when it is further back than the first read. At 1440 the box is in the header; at 390 a header button opens it.
import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { mkdir, writeFile } from 'node:fs/promises';
import { chromium } from '@playwright/test';
import { remoteDaemon, passkeyDevice, enrollDevice, root } from './helpers.mjs';

async function setup(paths) {
  await mkdir(path.join(paths.workspace, 'hub'), { recursive: true });
  await writeFile(path.join(paths.workspace, 'hub', 'registry.json'), JSON.stringify({ scripts: [], apps: [], pages: [] }));
  await writeFile(path.join(paths.directory, 'settings.json'), JSON.stringify({ registry: 'hub/registry.json', hub: 'hub', server_host: 'test-server' }));
  return { args: ['--settings', path.join(paths.directory, 'settings.json'), '--acp-override', path.join(root, 'test/fake-acp-agent.mjs')] };
}
const shot = async (page, name) => { await page.waitForTimeout(300); const png = await page.screenshot({ type: 'png' }); if (!process.env.GITHUB_ACTIONS) console.log('P9_SHOT ' + name + ' ' + png.toString('base64')); };

// The message the pick named is in the thread's view, and the searched words flash in it.
const opened = (page, chat, cursor, word) => page.waitForFunction(([chat, cursor, word]) => {
  const view = document.querySelector('[data-slot="thread-scroll"]');
  const el = view?.dataset.threadChat === chat && view.querySelector(`[data-cur="${cursor}"]`);
  if (!el) return false;
  const a = el.getBoundingClientRect(), b = view.getBoundingClientRect();
  const lit = [...(CSS.highlights.get('p9-quote-flash') ?? [])].map((r) => r.toString().toLowerCase());
  return a.top >= b.top - 1 && a.bottom <= b.bottom + 1 && lit.includes(word);
}, [chat, cursor, word], { timeout: 30000 });

test('the top search lists what was said in Claude and Codex chats in a dropdown, and a pick opens the chat at that message, at 1440 and 390', { timeout: 240000 }, async (t) => {
  const server = await remoteDaemon(t, { setup });
  const project = (await server.desk('/projects', 'POST', { name: 'Garden', work: { kind: 'p9' } })).body.project.id;
  const turn = async (id, text) => {
    assert.equal((await server.desk('/chat/' + id + '/prompt', 'POST', { text })).status, 202);
    for (let i = 0; i < 200 && !(await server.desk('/chat')).body.conversations.find((c) => c.id === id && c.state !== 'turn'); i++) await new Promise((r) => setTimeout(r, 50));
  };
  const said = 'line one\nline two\nwhere does the quokka sleep\nline four\nline five';
  const long = (await server.desk('/chat', 'POST', { provider: 'claude', title: 'Long talk', project })).body.conversation;
  await turn(long, 'hello'); await turn(long, said);
  // Enough turns after it that the first read (the newest 200 events) leaves it out.
  for (let n = 0; n < 80; n++) await turn(long, 'filler ' + n);
  const codex = (await server.desk('/chat', 'POST', { provider: 'codex', title: 'Codex talk' })).body.conversation;
  await turn(codex, 'a quokka for the other agent');
  assert.equal((await server.desk('/chat/' + codex + '/archive', 'POST', { archived: true })).status, 200);
  // Said in any order, never as the phrase searched, with Markdown that the drawn reply loses (so a pick finds its words
  // by the hit's own words, not its lines); and a chat whose title holds the words, archived.
  const jobs = (await server.desk('/chat', 'POST', { provider: 'claude', title: 'Scheduled jobs' })).body.conversation;
  await turn(jobs, "**Bento's** Waiting starts the chat in the agent's loosest mode, so no permissions prompt stops it");
  const titled = (await server.desk('/chat', 'POST', { provider: 'claude', title: 'Permissions for the Bento agent' })).body.conversation;
  assert.equal((await server.desk('/chat/' + titled + '/archive', 'POST', { archived: true })).status, 200);

  const browser = await chromium.launch();
  t.after(() => browser.close());
  const device = await passkeyDevice(browser, server, 'next-search-' + Math.random().toString(36).slice(2, 7));
  const session = await enrollDevice(server, device);
  await device.context.addCookies([{ name: 'p9s', value: session.token, url: server.origin, httpOnly: true, secure: true, sameSite: 'Strict' }]);
  await device.context.addInitScript(() => { Object.defineProperty(navigator, 'onLine', { get: () => true, configurable: true }); });
  const { page } = device, errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(server.origin + '/next/');
  await page.evaluate((csrf) => sessionStorage.setItem('p9-csrf', csrf), session.csrf);
  await page.reload();
  await page.locator('[data-slot="sidebar-thread-card"]').first().waitFor({ timeout: 30000 });
  const listed = await page.locator('[data-slot="sidebar-thread-card"]').count();

  await page.locator('input[aria-label="Search chats"]').fill('quokka');
  const hits = page.locator('[data-slot="command-item"][data-search-hit]:not([data-search-hit=""])');
  await page.waitForFunction(() => document.querySelectorAll('[data-slot="command-item"][data-search-hit]:not([data-search-hit=""])').length >= 4, null, { timeout: 30000 });
  const rows = await hits.evaluateAll((els) => els.map((e) => ({ text: e.innerText, marks: [...e.querySelectorAll('mark')].map((m) => m.textContent) })));
  // Newest first: the Codex chat's reply and prompt, then the Claude chat's.
  assert.match(rows[0].text, /Codex talk[\s\S]*Codex[\s\S]*Archived[\s\S]*Codex: echo:a quokka for the other agent/);
  assert.match(rows[1].text, /Codex talk[\s\S]*Archived[\s\S]*You: a quokka for the other agent/);
  const claude = rows.filter((r) => /Long talk/.test(r.text));
  assert.equal(claude.length, 2, JSON.stringify(rows));
  for (const r of claude) {
    assert.match(r.text, /Long talk[\s\S]*Garden[\s\S]*Claude/);
    assert.doesNotMatch(r.text, /Archived/);
    assert.match(r.text, /line one\nline two\n(echo:)?where does the quokka sleep\nline four\nline five/, 'the lines either side');
  }
  assert.ok(claude.some((r) => /You: line one/.test(r.text)) && claude.some((r) => /Claude: (echo:)?line one/.test(r.text)), 'the prompt and the reply each');
  assert.ok(rows.every((r) => r.marks.length === 1 && r.marks[0].toLowerCase() === 'quokka'), 'the words are marked');
  assert.equal(await page.locator('[data-slot="sidebar-thread-card"]').count(), listed, 'the chat list is not filtered');
  await shot(page, 'chat-search-1440-dropdown');

  const prompt = hits.filter({ hasText: 'You: line one' });
  const cursor = await prompt.getAttribute('data-search-hit');
  await prompt.click();
  await opened(page, long, cursor, 'quokka');
  assert.equal(await page.locator('[data-slot="command-item"]').count(), 0, 'the dropdown closes');
  await shot(page, 'chat-search-1440-opened');

  await page.setViewportSize({ width: 390, height: 844 });
  assert.equal(await page.locator('input[aria-label="Search chats"]').count(), 0, 'the box waits behind its button on a phone');
  await page.getByRole('button', { name: 'Search chats' }).click();
  const phoneBox = page.locator('input[aria-label="Search chats"]');
  await phoneBox.fill('quokka');
  const codexHit = page.locator('[data-slot="command-item"]', { hasText: 'You: a quokka' });
  await codexHit.waitFor({ timeout: 30000 });
  assert.equal(await phoneBox.evaluate((e) => parseFloat(getComputedStyle(e).fontSize)) >= 16, true, 'no zoom on focus');
  const list = await page.locator('[data-slot="command-list"]').boundingBox();
  assert.ok(list.x >= 0 && list.x + list.width <= 390, 'the dropdown fits the phone: ' + JSON.stringify(list));
  await shot(page, 'chat-search-390-dropdown');
  const codexCursor = await codexHit.getAttribute('data-search-hit');
  await codexHit.click();
  await opened(page, codex, codexCursor, 'quokka');
  assert.equal(await page.locator('input[aria-label="Search chats"]').count(), 0, 'the box closes after a pick');
  await shot(page, 'chat-search-390-opened');
  await page.getByRole('button', { name: 'Search chats' }).click();
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.getByRole('button', { name: 'Search chats' }).waitFor({ state: 'detached' });
  await page.setViewportSize({ width: 390, height: 844 });
  await page.getByRole('button', { name: 'Search chats' }).waitFor();
  assert.equal(await page.locator('input[aria-label="Search chats"]').count(), 0, 'a wider window closed the phone box; it does not come back by itself');

  // The words in any order, across titles, what was said and archived chats.
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.locator('input[aria-label="Search chats"]').fill('bento agent permissions');
  const spoken = page.locator('[data-slot="command-item"]', { hasText: 'Scheduled jobs' });
  await spoken.first().waitFor({ timeout: 30000 });
  const title = page.locator('[data-slot="command-item"][data-search-hit=""]', { hasText: 'Permissions for the Bento agent' });
  await title.waitFor({ timeout: 30000 });
  assert.match(await title.innerText(), /Archived/);
  const marks = async (l) => (await l.first().locator('mark').allTextContents()).map((m) => m.toLowerCase()).sort();
  assert.deepEqual(await marks(title), ['agent', 'bento', 'permissions'], 'each word marked in the title');
  assert.deepEqual(await marks(spoken), ['agent', 'bento', 'permissions'], 'each word marked in what was said');
  assert.equal(await page.getByText('No chat says that.').count(), 0);
  await shot(page, 'chat-search-1440-any-order');
  const jobsCursor = await spoken.first().getAttribute('data-search-hit');
  await spoken.first().click();
  await opened(page, jobs, jobsCursor, 'permissions');
  assert.deepEqual(errors, []);
});
