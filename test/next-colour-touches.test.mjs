// /next's colour rule: blue runs, amber waits on you, Stop is red only when pointed at, focused or pressed, and the sidebar's
// Updates arrow fills blue while P9 downloads and is green only when it is ready to install.
import test from 'node:test';
import assert from 'node:assert/strict';
import { A, B, C, HISTORY, LIST, T0, openDist } from './next-live-shared.mjs';

const D = '44444444-4444-4444-8444-444444444444';
const task = { id: 'bg1', title: 'Watch the deploy', kind: 'shell', at: T0 };
const chats = waiting => [
  { ...LIST[0], state: 'turn', turnAt: T0, tasks: 1, taskList: [task] },
  { id: B, provider: 'codex', title: 'Old chat', folder: '/w', project: 'p1', created: T0, used: T0 - 1000, state: 'idle', ...(waiting && { waiting: true }) },
  { id: D, provider: 'claude', title: 'Quiet chat', folder: '/w', project: 'p1', created: T0, used: T0 - 2000, state: 'idle' },
  { ...LIST[2], id: C },
];
const asks = ['one', 'two'].map(n => ({ id: n, chat: A, folder: '/w', question: `Ship part ${n}?`, options: ['Yes'], at: new Date(T0).toISOString(), state: 'open' }));
const shot = async (page, name) => { if (!process.env.GITHUB_ACTIONS) { await page.waitForTimeout(400); console.log(`P9_SHOT ${name} ` + (await page.screenshot()).toString('base64')); } };

async function open(t, { waiting = true, open: openAsks = waiting ? asks : [], theme = '', width = 1440, height = 900, touch = false } = {}) {
  const { server, browser } = await openDist(t);
  const page = await (await browser.newContext({ viewport: { width, height }, hasTouch: touch, isMobile: touch })).newPage();
  const errors = []; page.on('pageerror', e => errors.push(e.message));
  await page.addInitScript(({ list, history, asks, theme }) => {
    localStorage.setItem('p9-next-theme', theme);
    window.p9 = { chat: async (action, body) => {
      if (action === 'list') return { status: 200, body: { conversations: list, lists: {} } };
      if (action === 'projects') return { status: 200, body: { projects: [{ id: 'p1', name: 'P9', folder: '/w' }] } };
      if (action === 'asks') return { status: 200, body: { asks } };
      if (action === 'events' && body.only?.length === 0) return { status: 200, body: { events: [], cursor: 8 } };
      if (action === 'events' && body.only) return { status: 200, body: { events: history.filter(e => body.only.includes(e.conversation)), cursor: 8 } };
      return new Promise(() => {});
    } };
  }, { list: chats(waiting), history: HISTORY.slice(0, -1), asks: openAsks, theme });
  await page.goto(`http://127.0.0.1:${server.address().port}/next/`);
  return { page, errors };
}

// A token as the page resolves it, and how far a colour stands from what is painted behind the element.
const token = (page, name) => page.evaluate(n => { const i = document.body.appendChild(document.createElement('i')); i.style.color = `var(${n})`; const c = getComputedStyle(i).color; i.remove(); return c; }, name);
const style = (loc, prop) => loc.evaluate((el, p) => getComputedStyle(el)[p], prop);
const becomes = async (loc, prop, want, what) => {
  for (let i = 0; i < 40 && await style(loc, prop) !== want; i++) await loc.page().waitForTimeout(50);
  assert.equal(await style(loc, prop), want, what);
};
const contrast = loc => loc.evaluate((el) => {
  const ctx = document.createElement('canvas').getContext('2d', { willReadFrequently: true }), layers = [];
  for (let e = el; e; e = e.parentElement) layers.unshift(getComputedStyle(e).backgroundColor);
  const paint = c => { ctx.fillStyle = c; ctx.fillRect(0, 0, 1, 1); };
  const light = () => [...ctx.getImageData(0, 0, 1, 1).data].slice(0, 3).map(v => v / 255).map(v => v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4)
    .reduce((s, v, i) => s + v * [0.2126, 0.7152, 0.0722][i], 0);
  paint('#000'); layers.forEach(paint);
  const under = light(); paint(getComputedStyle(el).color);
  const over = light();
  return (Math.max(under, over) + 0.05) / (Math.min(under, over) + 0.05);
});
const readable = async (loc, floor, what) => { const r = await contrast(loc); assert.ok(r >= floor, `${what}: ${r.toFixed(2)}:1, needs ${floor}:1`); };

for (const theme of ['', 'night-drive']) {
  test(`/next colours (${theme || 'P9'}): what waits on you is amber, what runs is blue, Stop is red only when pointed at`, { timeout: 60000 }, async (t) => {
    const { page, errors } = await open(t, { theme });
    const row = name => page.locator('[data-slot="sidebar-thread"]', { has: page.locator('[data-slot="thread-title"]', { hasText: new RegExp(`^${name}$`) }) });
    await row('Old chat').locator('[data-slot="thread-needs"]').waitFor({ timeout: 15000 });
    await row('Deploy check').locator('[data-slot="thread-asks"]').waitFor();
    const amber = await token(page, '--status-amber'), blue = await token(page, '--ring'), red = await token(page, '--destructive');
    assert.notEqual(amber, blue);

    for (const [loc, what] of [[row('Old chat').locator('[data-slot="thread-needs"]'), 'Needs you'], [row('Deploy check').locator('[data-slot="thread-asks"]'), 'the Ask badge']]) {
      await becomes(loc, 'color', amber, what);
      await readable(loc, 4.5, what);
    }
    const working = row('Deploy check').getByText(/^Working/);
    await becomes(working, 'color', blue, 'the row\'s Working');
    const state = page.locator('[data-slot="chat-state"]');
    await becomes(state, 'color', blue, 'the header\'s Running');
    await readable(state, 4.5, 'the header\'s Running');
    const dot = page.locator('[data-slot="agent-ind"] span[aria-hidden]').first();
    await becomes(dot, 'backgroundColor', amber, 'the top bar\'s waiting dot');

    const asksButton = page.locator('[data-slot="asks-button"]');
    assert.equal(await asksButton.innerText(), 'Asks (2)');
    await becomes(asksButton, 'color', amber, 'Asks above 0');
    await readable(asksButton, 4.5, 'Asks above 0');

    const stop = page.locator('[data-slot="composer"] button[aria-label="Stop"]');
    const rest = await style(stop, 'backgroundColor');
    assert.notEqual(rest, red, 'the composer\'s Stop is grey at rest');
    await readable(stop, 3, 'Stop at rest');
    await shot(page, `colour-rows-asks-2-${theme || 'p9'}`);
    await stop.hover();
    await becomes(stop, 'backgroundColor', red, 'the composer\'s Stop under the pointer');
    await readable(stop, 3, 'Stop on red');
    await shot(page, `colour-stop-hover-${theme || 'p9'}`);
    await page.mouse.move(700, 5);
    await becomes(stop, 'backgroundColor', rest, 'and grey again after');
    await page.keyboard.press('Shift');
    await stop.focus();
    await becomes(stop, 'backgroundColor', red, 'the composer\'s Stop on keyboard focus');

    // While an Ask is open the row's one button goes to it; the row's Stop is tested with none open.
    const goAsk = row('Deploy check').locator('[data-slot="thread-go-ask"]');
    await becomes(goAsk, 'color', amber, 'the hand that goes to the Ask');
    await goAsk.hover();
    await page.waitForTimeout(400);
    assert.equal(await style(goAsk, 'color'), amber, 'and amber under the pointer');

    await row('Quiet chat').click();
    await page.waitForFunction(() => document.querySelector('[data-slot="asks-button"]')?.textContent === 'Asks (0)');
    await becomes(asksButton, 'color', await token(page, '--muted-foreground'), 'Asks at 0 is grey');
    await shot(page, `colour-asks-0-${theme || 'p9'}`);
    assert.deepEqual(errors, []);
  });
}

test('/next colours: with nobody waiting the top bar says Working in blue, and a running row\'s Stop turns red under the pointer', { timeout: 60000 }, async (t) => {
  const { page, errors } = await open(t, { waiting: false });
  const ind = page.locator('[data-slot="agent-ind"][data-state="working"]');
  await ind.waitFor({ timeout: 15000 });
  const blue = await token(page, '--ring'), red = await token(page, '--destructive');
  await becomes(ind, 'color', blue, 'the top bar\'s Working');
  await readable(ind, 4.5, 'the top bar\'s Working');
  const row = page.locator('[data-slot="sidebar-thread"]', { hasText: 'Deploy check' });
  await row.hover();
  const stop = row.locator('[data-slot="thread-stop"]');
  assert.notEqual(await style(stop, 'color'), red, 'a row\'s Stop is grey at rest');
  await stop.hover();
  await becomes(stop, 'color', red, 'a row\'s Stop under the pointer');
  assert.deepEqual(errors, []);
});

test('/next colours on a touch screen: Stop is red while pressed, not after', { timeout: 60000 }, async (t) => {
  const { page, errors } = await open(t, { width: 390, height: 844, touch: true });
  const stop = page.locator('[data-slot="composer"] button[aria-label="Stop"]');
  await stop.waitFor({ timeout: 15000 });
  const red = await token(page, '--destructive');
  const rest = await style(stop, 'backgroundColor');
  assert.notEqual(rest, red);
  await shot(page, 'colour-phone');
  const box = await stop.boundingBox();
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.down();
  await becomes(stop, 'backgroundColor', red, 'Stop while pressed');
  await page.mouse.move(5, 5);
  await page.mouse.up();
  await page.getByRole('button', { name: 'Open threads sidebar' }).click();
  await page.getByRole('dialog', { name: 'Chats' }).locator('[data-slot="thread-needs"]').waitFor();
  await shot(page, 'colour-phone-chats');
  assert.deepEqual(errors, []);
});

// The desktop's updater, stood in: the page reads `updates` once, then main's pushes arrive through onUpdates.
async function arrowPage(t, { width = 1440, height = 900, theme = '', reducedMotion = 'no-preference', tooOld = false, first = { state: 'idle', available: null, percent: null } } = {}) {
  const { server, browser } = await openDist(t);
  const page = await (await browser.newContext({ viewport: { width, height }, reducedMotion, deviceScaleFactor: 2 })).newPage();
  const errors = []; page.on('pageerror', e => errors.push(e.message));
  await page.addInitScript(({ theme, tooOld, first }) => {
    localStorage.setItem('p9-next-theme', theme);
    window.p9 = { updates: async () => first, onUpdates: f => { window.push = f; }, chat: async action => {
      if (action === 'list') return { status: 200, body: { conversations: [], lists: {} } };
      if (action === 'projects') return { status: 200, body: { projects: [] } };
      if (action === 'fleetUpdates') return { status: 200, body: { machines: [] } };
      if (action === 'programs') return { status: 200, body: { programs: tooOld ? [{ id: 'claude', name: 'Claude Code', version: '1.0.0', latest: null, error: 'too-old', message: 'too old', install: 'i', update: 'u' }] : [] } };
      return new Promise(() => {});
    } };
  }, { theme, tooOld, first });
  await page.goto(`http://127.0.0.1:${server.address().port}/next/`);
  // A narrow window keeps the sidebar, and its footer, in a drawer.
  if (width < 768) await page.getByRole('button', { name: 'Open threads sidebar' }).click({ timeout: 15000 });
  const arrow = page.locator('[data-slot="sidebar-footer-updates"]');
  await arrow.waitFor({ timeout: 15000 });
  const push = (state, percent = null, available = '0.2.0') => page.evaluate(u => window.push(u), { state, percent, available });
  const says = label => page.waitForFunction(l => document.querySelector('[data-slot="sidebar-footer-updates"]')?.getAttribute('aria-label') === l, label, { timeout: 5000 });
  return { page, arrow, push, says, errors };
}
// The footer with the arrow's hover text over it.
const footerShot = async (page, arrow, name) => {
  if (process.env.GITHUB_ACTIONS) return;
  await arrow.hover();
  await page.waitForTimeout(700);
  const box = await arrow.boundingBox();
  console.log(`P9_SHOT ${name} ` + (await page.screenshot({ clip: { x: 0, y: box.y - 70, width: 360, height: box.height + 90 } })).toString('base64'));
  await page.mouse.move(700, 5);
};
// The arrow keeps its colour under the pointer, once the button's own fade is over.
const hovered = async (page, arrow, want, what) => { await arrow.hover(); await page.waitForTimeout(400); assert.equal(await style(arrow, 'color'), want, what); await page.mouse.move(700, 5); };
const clip = (page) => page.locator('[data-slot="update-fill"]').evaluate(el => el.style.clipPath);

test('/next Updates popover: Antigravity has its row, with Update when it is behind and a check once it is the newest', { timeout: 60000 }, async (t) => {
  for (const width of [1440, 390]) {
    const { page, arrow, errors } = await arrowPage(t, { width, height: 844 });
    const shots = async (name) => { for (const dark of [true, false]) { await page.evaluate(d => document.documentElement.classList.toggle('dark', d), dark); await page.waitForTimeout(700); await shot(page, `updates-agy-${name}-${width < 768 ? 'phone' : 'desktop'}-${dark ? 'dark' : 'light'}`); } };
    await page.evaluate(() => {
      const row = (id, name, version, latest) => ({ id, name, version, latest, error: null, message: null, install: 'install ' + id, update: id + ' update' }), was = window.p9.chat;
      window.sent = [];
      window.p9.chat = async (action, body) => {
        if (action === 'programs') return { status: 200, body: { programs: [row('claude', 'Claude Code', '2.1.400', '2.1.400'), row('codex', 'Codex', '0.180.0', '0.180.0'), row('agy', 'Antigravity', '1.5.0', '1.6.4')] } };
        if (action === 'updateProgram') { window.sent.push(body); return { status: 200, body: { before: '1.5.0', after: '1.6.4', failed: false, output: '', program: row('agy', 'Antigravity', '1.6.4', '1.6.4') } }; }
        return was(action, body);
      };
    });
    await arrow.click();
    const list = page.locator('[data-slot="updates-list"]');
    if (width >= 768) await page.mouse.move(width / 2, 200); // off the arrow, so its hover text does not cover the row
    await list.getByText('Antigravity 1.6.4 is out (this computer has 1.5.0).').waitFor();
    await shots('behind');
    await list.getByRole('button', { name: 'Update', exact: true }).click();
    await list.getByText('Updated from 1.5.0 to 1.6.4.').waitFor();
    assert.equal(await list.getByRole('button', { name: 'Update', exact: true }).count(), 0, 'nothing left to update');
    assert.deepEqual(await page.evaluate(() => window.sent), [{ agent: 'agy' }]);
    await shots('updated');
    assert.deepEqual(errors, []);
  }
});

for (const theme of ['', 'night-drive']) {
  test(`/next Updates arrow (${theme || 'P9'}): grey, pulsing with no percent, filling with the real one, green when ready, grey when it failed`, { timeout: 60000 }, async (t) => {
    const { page, arrow, push, says, errors } = await arrowPage(t, { theme });
    const name = theme || 'p9';
    const blue = await token(page, '--ring'), green = await token(page, '--status-green'), grey = await token(page, '--muted-foreground');
    await says('Updates');
    await becomes(arrow, 'color', grey, 'nothing new');
    await readable(arrow, 3, 'the grey arrow');
    await footerShot(page, arrow, `colour-arrow-idle-${name}`);

    // The download starts after the page opened: no percent yet.
    await push('downloading');
    await says('Downloading P9 0.2.0');
    const pulse = page.locator('[data-slot="update-pulse"]');
    await becomes(pulse, 'color', blue, 'the pulsing ring');
    await readable(pulse, 3, 'the pulsing ring');
    assert.equal(await style(pulse, 'animationName'), 'pulse');
    assert.equal(await page.locator('[data-slot="update-fill"]').count(), 0, 'no invented percent');
    await footerShot(page, arrow, `colour-arrow-unknown-${name}`);

    await push('downloading', 4);
    await arrow.hover();
    await page.getByText('Downloading P9 0.2.0: 4%').waitFor();
    assert.equal(await page.locator('[data-slot="update-fill"]').count(), 0, 'too little to see: the ring still pulses');
    await pulse.waitFor();
    await page.mouse.move(700, 5);
    await push('downloading', 45);
    await page.locator('[data-slot="update-fill"]').waitFor();
    assert.equal(await clip(page), 'inset(55% 0px 0px)');
    await becomes(page.locator('[data-slot="update-fill"]'), 'color', blue, 'the fill');
    await says('Downloading P9 0.2.0');
    await arrow.hover();
    await page.getByText('Downloading P9 0.2.0: 45%').waitFor();
    await footerShot(page, arrow, `colour-arrow-45-${name}`);
    await hovered(page, arrow, grey, 'the grey under the fill stays grey under the pointer');
    await push('downloading', 30);
    assert.equal(await clip(page), 'inset(55% 0px 0px)', 'a lower percent never moves the fill back');
    await push('downloading', 100);
    assert.equal(await clip(page), 'inset(0% 0px 0px)');

    await push('ready');
    await says('P9 0.2.0 is ready. Click to update');
    await becomes(arrow, 'color', green, 'ready');
    await readable(arrow, 3, 'the green arrow');
    await hovered(page, arrow, green, 'still green under the pointer');
    assert.equal(await page.locator('[data-slot="update-fill"]').count(), 0);
    await footerShot(page, arrow, `colour-arrow-ready-${name}`);

    // A failed download, and one dropped when Nightly went off: grey again.
    await push('error');
    await says('Updates');
    await becomes(arrow, 'color', grey, 'a failed download');
    await push('downloading', 10);
    await says('Downloading P9 0.2.0');
    await push('idle', null, null);
    await says('Updates');
    await becomes(arrow, 'color', grey, 'Nightly turned off mid-download');
    assert.deepEqual(errors, []);
  });
}

test('/next Updates arrow: a too-old program is amber, P9\'s own state wins, and reduced motion steps and holds still', { timeout: 60000 }, async (t) => {
  const { page, arrow, push, says, errors } = await arrowPage(t, { tooOld: true, reducedMotion: 'reduce' });
  await says('Claude Code needs an update');
  await becomes(arrow, 'color', await token(page, '--status-amber'), 'a too-old program');
  await readable(arrow, 3, 'the amber arrow');
  await hovered(page, arrow, await token(page, '--status-amber'), 'still amber under the pointer');
  await footerShot(page, arrow, 'colour-arrow-too-old-p9');
  await push('downloading');
  await says('Downloading P9 0.2.0');
  assert.equal(await style(page.locator('[data-slot="update-pulse"]'), 'animationName'), 'none');
  await push('downloading', 60);
  assert.equal(await style(page.locator('[data-slot="update-fill"]'), 'transitionProperty'), 'none');
  await push('ready');
  await says('P9 0.2.0 is ready. Click to update');
  assert.deepEqual(errors, []);
});

test('/next Updates arrow: a window opened during a download reads it once and shows the fill', { timeout: 60000 }, async (t) => {
  const { page, push, says, errors } = await arrowPage(t, { tooOld: true, first: { state: 'downloading', available: '0.2.0', percent: 70 } });
  await says('Downloading P9 0.2.0');
  assert.equal(await clip(page), 'inset(30% 0px 0px)');
  // The download fails: the too-old program, read during it, shows without waiting for the next read.
  await push('error');
  await says('Claude Code needs an update');
  assert.deepEqual(errors, []);
});

test('/next Updates arrow in a narrow window: the drawer\'s foot fills too', { timeout: 60000 }, async (t) => {
  const { page, says, errors } = await arrowPage(t, { width: 390, height: 844, first: { state: 'downloading', available: '0.2.0', percent: 45 } });
  await says('Downloading P9 0.2.0');
  assert.equal(await clip(page), 'inset(55% 0px 0px)');
  await shot(page, 'colour-arrow-narrow');
  assert.deepEqual(errors, []);
});
