// A running command macro's Output: the run's own terminal, live, on the machine the page belongs to. Real daemons, a real
// browser on the phone listener and a macro that waits at a prompt. Needs a systemd user manager, as every macro run does.
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdtemp } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { WebSocket } from 'ws';
import { authenticated, leased, userBus } from './helpers.mjs';
import { linkPeers, startPeer } from './link-peers.mjs';
import { shot, signedIn } from './next-phone-shared.mjs';

const run = promisify(execFile);
const bus = await run('systemctl', ['--user', 'show-environment'], { env: { ...process.env, ...userBus() }, timeout: 5000 }).then(() => true, () => false);
const only = { skip: !bus && 'no systemd user bus', timeout: 180000 };
const until = async (check, what, ms = 15000) => { for (const end = Date.now() + ms; ;) { const got = await check(); if (got) return got; assert.ok(Date.now() < end, 'timeout: ' + what); await new Promise((r) => setTimeout(r, 100)); } };

// A P9 with a macro in a chat's project that waits for a typed answer. clients(): the tmux clients on its runs' sessions.
async function asking(t, label) {
  const socket = 'p9o-' + randomUUID().slice(0, 8), tmp = await mkdtemp(path.join(os.tmpdir(), 'p9-out-'));
  const peer = await startPeer(t, label, null, { agents: true, args: ['--tmux-socket', socket], env: { TMUX_TMPDIR: tmp, ...userBus() } });
  const tmux = (...args) => run('tmux', ['-L', socket, ...args], { env: { ...process.env, TMUX_TMPDIR: tmp } }).then((r) => r.stdout.trim().split('\n').filter(Boolean), () => []);
  t.after(() => tmux('kill-server'));
  const project = (await peer.desk('/projects', 'POST', { name: 'Site', work: { kind: 'p9' } })).body.project.id;
  const chat = (await peer.desk('/chat', 'POST', { provider: 'claude', project })).body.conversation, macro = randomUUID();
  await peer.desk(`/chat/${chat}/rename`, 'POST', { title: 'Chat on ' + label });
  const put = await peer.desk(`/projects/${project}/macros/${macro}`, 'PUT', { name: 'Ask', kind: 'command', command: '#!/bin/sh\ntrap "echo SIGNALLED" HUP INT TERM\nprintf "Answer: "\nwhile read x; do echo "got:$x"; printf "Answer: "; done' });
  const started = await peer.desk(`/chat/${chat}/macros/${macro}/run`, 'POST', { trigger: 'key', rev: put.body.macro.rev }, { 'x-p9-op': randomUUID() });
  assert.equal(started.status, 201, started.text);
  return { ...peer, chat, macro, capture: async () => (await tmux('capture-pane', '-p', '-t', '=p9m-' + started.body.run.id + ':')).join('\n'), clients: async () => (await tmux('list-clients', '-F', '#{client_session}')).filter((s) => s.startsWith('p9m-')) };
}

// The page of a browser signed in to that P9 through its phone listener; its terminal sockets are kept in window.sockets.
async function pageOn(t, peer, width, height) {
  const { device, session, browser } = await signedIn(t, peer, 'browser', { viewport: { width, height } }), { page, context } = device;
  await context.addInitScript(() => { const Real = WebSocket; window.sockets = [];
    window.WebSocket = class extends Real { constructor(url) { super(window.down ? url.replace(/\/terminals\/.*/, '/down') : url); window.sockets.push(this); } }; });
  await page.goto(peer.origin + '/next/');
  await page.evaluate((csrf) => sessionStorage.setItem('p9-csrf', csrf), session.csrf);
  await page.reload();
  return { page, browser, device: session.device };
}
async function openOutput(page, title) {
  const narrow = page.viewportSize().width < 640;
  if (narrow) await page.getByRole('button', { name: 'Open threads sidebar' }).click({ timeout: 30000 });
  await page.locator('[data-slot="sidebar-thread"]', { hasText: title }).click({ timeout: 40000 });
  if (narrow) await page.getByRole('button', { name: 'Open workspace panels', exact: true }).click({ timeout: 15000 });
  const row = page.locator('[data-macro-id]', { hasText: 'Ask' });
  await row.waitFor({ timeout: 20000 });
  await row.hover();
  await page.getByRole('button', { name: 'Output of Ask', exact: true }).click();
  await page.locator('[data-slot="macro-output-view"]').waitFor();
}
const shows = (page, text) => page.waitForFunction((x) => document.querySelector('[data-slot="dev-terminal-screen"] .xterm-rows')?.textContent.replace(/\u00a0/g, ' ').includes(x), text, { timeout: 15000 });
const connected = (page) => page.waitForFunction(() => document.querySelector('[data-slot="dev-terminal-state"]')?.textContent === 'Connected', null, { timeout: 15000 });

const state = (page) => page.locator('[data-slot="dev-terminal-state"]').innerText();
const answer = async (page, text) => { await page.locator('[data-slot="dev-terminal-screen"]').click(); await page.keyboard.type(text); await page.keyboard.press('Enter'); };
const closeView = async (page) => { const view = page.locator('[data-slot="macro-output-view"]'); await view.locator('[data-slot="dialog-close"]').first().click(); await view.waitFor({ state: 'detached' }); };
const reopen = async (page) => { await page.getByRole('button', { name: 'Output of Ask', exact: true }).click(); await connected(page); };
// The line is down: no request and no new socket gets through, and the open one ends.
const line = async (page, up) => {
  if (up) await page.unroute('**/terminals'); else await page.route('**/terminals', (route) => route.abort());
  await page.evaluate((on) => { window.down = !on; if (!on) window.sockets.at(-1).close(); }, up);
};

for (const [name, width, height] of [['desktop', 1440, 900], ['phone', 390, 844]]) {
  test(`a running macro's Output at ${name} width: the prompt shows, a lost line comes back by itself, typing reaches it, and no way of leaving it leaves a client or touches the run`, only, async (t) => {
    const peer = await asking(t, 'own'), { page, browser } = await pageOn(t, peer, width, height);
    const none = (what) => until(async () => !(await peer.clients()).length, 'no client after ' + what);
    await openOutput(page, 'Chat on own');
    await connected(page); await shows(page, 'Answer:');
    await shot(page, 'macro-output-open-' + name);
    assert.equal((await peer.clients()).length, 1);
    // Down: the prompt stays, also when Refresh is pressed meanwhile, and what is typed goes nowhere, then or later.
    await line(page, false);
    await until(async () => /reconnecting/.test(await state(page)), 'the lost line is said');
    await none('losing the line');
    await answer(page, 'typed-while-lost');
    await page.getByRole('button', { name: 'Refresh', exact: true }).click();
    await until(async () => /reconnecting/.test(await state(page)), 'Refresh while the line is down');
    await shows(page, 'Answer:');
    await shot(page, 'macro-output-lost-' + name);
    await line(page, true);
    await connected(page);
    await answer(page, 'forty');
    await shows(page, 'got:forty');
    assert.doesNotMatch(await page.locator('[data-slot="dev-terminal-screen"] .xterm-rows').innerText(), /lost/, 'keys typed while it was away reached the macro');
    assert.equal((await peer.clients()).length, 1);
    // Closed, reloaded, and the browser gone.
    await closeView(page); await none('closing the view');
    await reopen(page); await shows(page, 'got:forty');
    await page.reload(); await none('a reload');
    if (name === 'phone') await page.getByRole('button', { name: 'Open workspace panels', exact: true }).click({ timeout: 30000 });
    await page.locator('[data-macro-id]', { hasText: 'Ask' }).hover({ timeout: 30000 });
    await reopen(page);
    await browser.close(); await none('losing the browser');
    const out = await peer.capture();
    assert.match(out, /got:forty/); assert.doesNotMatch(out, /SIGNALLED|lost/);
    assert.deepEqual((await peer.desk('/terminals')).body.terminals, [], 'Output made no shell of its own');
    assert.equal((await peer.desk(`/chat/${peer.chat}/macro-runs`)).body.runs[0].state, 'running', 'the run goes on');
  });

  test(`Output of a macro on a linked machine at ${name} width says where it runs, not that it is closed`, only, async (t) => {
    const here = await startPeer(t, 'here', null, { agents: true }), far = await asking(t, 'far');
    await here.desk('/machine', 'POST', { name: 'Desk' }); await far.desk('/machine', 'POST', { name: 'Shelf' });
    assert.equal((await linkPeers(here, far)).status, 200);
    const { page } = await pageOn(t, here, width, height);
    await openOutput(page, 'Chat on far');
    const view = page.locator('[data-slot="macro-output-view"]');
    await view.getByText(/still running|Closed/).first().waitFor({ timeout: 15000 });
    await shot(page, 'macro-output-linked-' + name);
    const words = await view.innerText();
    assert.doesNotMatch(words, /Closed/);
    assert.match(words, /still running on Shelf/);
    assert.deepEqual(await far.clients(), [], 'it left a client on the other machine');
  });
}

test('two windows on one run both work, and closing one leaves the other; a locked device tries no more, and an ended run is not opened again', only, async (t) => {
  const peer = await asking(t, 'own'), a = await pageOn(t, peer, 1440, 900), b = await pageOn(t, peer, 390, 844);
  for (const { page } of [a, b]) { await openOutput(page, 'Chat on own'); await connected(page); await shows(page, 'Answer:'); }
  assert.equal((await peer.clients()).length, 2);
  await answer(a.page, 'one'); await answer(b.page, 'two');
  for (const { page } of [a, b]) { await shows(page, 'got:one'); await shows(page, 'got:two'); }
  await closeView(a.page);
  await until(async () => (await peer.clients()).length === 1, 'one client left');
  await answer(b.page, 'three'); await shows(b.page, 'got:three');
  // Locked: its socket ends, and it opens no other.
  await reopen(a.page);
  const asked = (await peer.desk('/devices')).body.devices.find((d) => d.id === b.device), sockets = await b.page.evaluate(() => window.sockets.length);
  assert.equal((await peer.desk('/devices/' + asked.id + '/lock', 'POST')).status, 200);
  await until(async () => (await state(b.page).catch(() => '')) !== 'Connected', 'the locked device is cut');
  await b.page.waitForTimeout(8000);
  if (/\/next/.test(b.page.url())) { assert.equal(await b.page.evaluate(() => window.sockets.length), sockets, 'a locked device tried again'); assert.equal(await state(b.page).catch(() => 'Closed: press Refresh to reconnect'), 'Closed: press Refresh to reconnect'); }
  assert.equal((await peer.clients()).length, 1);
  const before = await a.page.evaluate(() => window.sockets.length);
  await peer.desk(`/chat/${peer.chat}/macros/${peer.macro}/stop`, 'POST', {}, { 'x-p9-op': randomUUID() });
  await until(async () => /^Closed: press Refresh/.test(await state(a.page)), 'the ended run is closed');
  await a.page.waitForTimeout(3000);
  assert.equal(await a.page.evaluate(() => window.sockets.length), before, 'an ended run was opened again');
});

test('the local listener: Output opens the run itself, its answer goes back, and a viewer that stops answering is let go', only, async (t) => {
  const peer = await asking(t, 'own');
  const out = await peer.desk(`/chat/${peer.chat}/macros/${peer.macro}/output`, 'POST', {}, { 'x-p9-op': randomUUID() });
  const open = (options) => { const ws = new WebSocket('ws+unix:' + peer.credentials.socketPath + ':/terminals/' + out.body.terminal + '/socket', { headers: authenticated(peer.credentials), ...options }); ws.text = ''; ws.on('message', (data, binary) => { if (binary) ws.text += data; }); return ws; };
  const ws = open(), keys = leased(ws);
  await until(() => ws.text.includes('Answer:'), 'the prompt');
  await keys.keys('forty\r');
  await until(() => ws.text.includes('got:forty'), 'the answer');
  ws.close();
  await until(async () => !(await peer.clients()).length, 'no client after a close');
  const silent = open({ autoPong: false }), closed = new Promise((resolve) => silent.once('close', resolve));
  await until(async () => (await peer.clients()).length === 1, 'the silent viewer');
  assert.equal(await closed, 1001);
  await until(async () => !(await peer.clients()).length, 'no client after a silent viewer');
  assert.equal((await peer.desk(`/chat/${peer.chat}/macros/${peer.macro}/stop`, 'POST', {}, { 'x-p9-op': randomUUID() })).status, 200);
  const late = open();
  assert.equal(await new Promise((resolve) => late.once('close', resolve)), 4404, 'an ended run has no terminal');
});
