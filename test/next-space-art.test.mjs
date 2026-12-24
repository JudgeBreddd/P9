// The space art behind the left bar (Settings > General, under Theme): on until turned off, kept per device, P9's own colours
// only. Off is the bar as it was: no picture asked for, and the cards and small text in their usual colours.
import test from 'node:test';
import assert from 'node:assert/strict';
import { T0, openDist } from './next-live-shared.mjs';

const chats = n => Array.from({ length: n }, (_, i) => ({ id: `44444444-4444-4444-8444-${String(i).padStart(12, '0')}`, provider: i % 3 ? 'claude' : 'codex',
  title: ['Fix the login page', 'Plan the garden', 'Weekly report', 'Sort the photos'][i % 4] + ' ' + (i + 1), folder: '/w', project: 'p1', created: T0, used: T0 - i * 3600000,
  state: i === 1 ? 'turn' : 'idle', ...(i === 1 && { turnAt: T0 }), ...(i === 3 && { waiting: true }) }));
const shot = async (page, name) => { if (!process.env.GITHUB_ACTIONS) { await page.waitForTimeout(500); console.log(`P9_SHOT ${name} ` + (await page.screenshot()).toString('base64')); } };

async function open(t, { art = null, theme = '', width = 1440, height = 900, touch = false, reducedMotion = 'no-preference', count = 8, missing = false } = {}) {
  const { server, browser } = await openDist(t);
  const page = await (await browser.newContext({ viewport: { width, height }, hasTouch: touch, isMobile: touch, reducedMotion })).newPage();
  const errors = [], asked = []; page.on('pageerror', e => errors.push(e.message));
  page.on('request', r => { if (r.url().includes('gold-threads')) asked.push(r.url()); });
  if (missing) await page.route('**/*gold-threads*', r => r.fulfill({ status: 404 }));
  await page.addInitScript(({ list, art, theme }) => {
    if (!sessionStorage.getItem('seeded')) {
      if (art) localStorage.setItem('p9-next-space-art', art);
      localStorage.setItem('p9-next-theme', theme); sessionStorage.setItem('seeded', '1');
    }
    window.p9 = {
      getSettings: async () => ({ zoom: 1, closeOnSend: false, focus: { chat: true, dev: true, mission: true }, pet: {}, name: '', xfer: { fileMiB: 512, files: 20000, sendGiB: 4 } }), setSettings: async s => s,
      chat: async (action, body) => {
        if (action === 'list') return { status: 200, body: { conversations: list, lists: {} } };
        if (action === 'projects') return { status: 200, body: { projects: [{ id: 'p1', name: 'Home', folder: '/w' }] } };
        if (action === 'events' && body.only) return { status: 200, body: { events: [], cursor: 1 } };
        return new Promise(() => {});
      },
    };
  }, { list: chats(count), art, theme });
  const go = async () => {
    await page.goto(`http://127.0.0.1:${server.address().port}/next/`);
    if (width < 768) await page.getByRole('button', { name: 'Open threads sidebar' }).click({ timeout: 15000 });
    await page.locator('[data-slot="sidebar-thread-card"]').first().waitFor({ timeout: 15000 });
  };
  await go();
  return { page, errors, asked, go, art: page.locator('[data-slot="space-art"]') };
}
// What the bar's own changes are, read as painted: the resting card, the time, a footer or Archived label, the bar itself.
const bar = page => page.evaluate(() => {
  const of = (sel, p) => getComputedStyle(document.querySelector('[data-slot="next-sidebar-surface"] ' + sel))[p];
  const box = getComputedStyle(document.querySelector('[data-slot="next-sidebar-surface"]'));
  return { card: of('[data-slot="sidebar-thread-card"][data-active="false"]', 'backgroundColor'), time: of('[data-slot="thread-updated"]', 'color'),
    archived: of('[data-slot="sidebar-archived-group"] button', 'color'), position: box.position, isolation: box.isolation };
});
// A Tailwind colour with its opacity, as this page resolves it.
const mix = (page, token, share) => page.evaluate(([n, s]) => { const i = document.body.appendChild(document.createElement('i')); i.style.color = `color-mix(in oklab, var(${n}) ${s}%, transparent)`; const c = getComputedStyle(i).color; i.remove(); return c; }, [token, share]);
const today = async page => ({ card: await mix(page, '--card', 45), time: await mix(page, '--muted-foreground', 80), archived: 'rgb(154, 162, 178)', position: 'static', isolation: 'auto' });
// The bar as it was, once the cards' own colour fade has ended.
const plain = async (page, why) => {
  const want = await today(page);
  let now;
  for (let i = 0; i < 100 && JSON.stringify(now = await bar(page)) !== JSON.stringify(want); i += 1) await page.waitForTimeout(100);
  assert.deepEqual(now, want, why);
};

test('/next space art: on at first; the switch turns it off at once and back on, and off stays off after a reload with neither picture asked for', { timeout: 60000 }, async (t) => {
  const { page, errors, asked, go, art } = await open(t);
  await art.waitFor();
  await page.waitForFunction(() => [...document.querySelectorAll('[data-slot="space-art"] img')].every(i => i.naturalWidth === 778));
  assert.equal(new Set(asked).size, 2, 'the picture and its glow');
  assert.equal(await art.getAttribute('aria-hidden'), 'true');
  const thin = await mix(page, '--card', 30);
  for (let i = 0; i < 100 && (await bar(page)).card !== thin; i += 1) await page.waitForTimeout(100); // the same fade, coming in
  const on = await bar(page);
  assert.equal(on.card, thin);
  assert.equal(on.archived, 'rgb(179, 186, 200)');
  assert.equal(await page.locator('[data-slot="thread-updated"]').first().evaluate(e => { const c = document.createElement('canvas').getContext('2d'); c.fillStyle = getComputedStyle(e).color; c.fillRect(0, 0, 1, 1); return [...c.getImageData(0, 0, 1, 1).data].join(); }), '179,186,200,255', 'the time has no fade');
  // It takes no clicks, and the rest of P9 keeps its grey.
  assert.equal(await art.evaluate(e => getComputedStyle(e).pointerEvents), 'none');
  assert.equal(await page.evaluate(() => getComputedStyle(document.body).getPropertyValue('--muted-foreground').trim()), '#9aa2b2');

  await page.getByRole('button', { name: 'Settings', exact: true }).first().click();
  const box = page.getByRole('checkbox', { name: 'Space art in the left bar' });
  await box.waitFor({ timeout: 15000 });
  assert.equal(await box.getAttribute('aria-checked'), 'true');
  await shot(page, 'art-settings');
  await box.click();
  await art.waitFor({ state: 'detached' });
  await plain(page, 'off is the bar as it was');
  await box.click();
  await art.waitFor({ state: 'attached' });
  await box.click();
  await art.waitFor({ state: 'detached' });

  asked.length = 0;
  await go();
  await page.waitForTimeout(500);
  assert.equal(await art.count(), 0, 'off is remembered');
  assert.deepEqual(asked, [], 'off asks for no picture');
  await plain(page, 'off after a reload');
  assert.deepEqual(errors, []);
});

test('/next space art: another theme hides it and greys the switch; back on P9 it returns at once', { timeout: 60000 }, async (t) => {
  const { page, errors, asked, art } = await open(t, { theme: 'midnight' });
  await page.getByRole('button', { name: 'Settings', exact: true }).first().click();
  const box = page.getByRole('checkbox', { name: 'Space art in the left bar' });
  await box.waitFor({ timeout: 15000 });
  assert.equal(await art.count(), 0);
  assert.deepEqual(asked, []);
  assert.ok(await box.isDisabled());
  await page.getByText('Works with the P9 theme.').waitFor();
  await page.locator('[data-slot="settings-window"]').getByRole('button', { name: 'Theme' }).click();
  await page.getByRole('menuitemradio', { name: 'P9' }).click();
  await art.waitFor({ state: 'attached' });
  assert.ok(await box.isEnabled());
  assert.deepEqual(errors, []);
});

test('/next space art: the glow moves, reduced motion keeps the still picture alone, and a missing file leaves a plain bar', { timeout: 60000 }, async (t) => {
  const glow = page => page.locator('[data-slot="space-art-glow"]').evaluate(e => ({ running: e.getAnimations().length, opacity: +getComputedStyle(e).opacity }));
  const moving = await open(t);
  await moving.art.waitFor();
  await moving.page.waitForFunction(() => +getComputedStyle(document.querySelector('[data-slot="space-art-glow"]')).opacity > 0.01, null, { timeout: 15000 });
  assert.equal((await glow(moving.page)).running, 0, 'no animation, which would redraw every frame');
  // Out of sight (P9 hidden) it stops where it was, and goes on when back.
  const hide = v => moving.page.evaluate(h => { Object.defineProperty(document, 'hidden', { configurable: true, get: () => h }); }, v);
  await hide(true);
  const held = (await glow(moving.page)).opacity;
  await moving.page.waitForTimeout(4500);
  assert.equal((await glow(moving.page)).opacity, held, 'hidden: stopped');
  await hide(false);
  await moving.page.waitForFunction(o => +getComputedStyle(document.querySelector('[data-slot="space-art-glow"]')).opacity > o, held, { timeout: 15000 });
  // Reduced motion turned on later puts the glow out too.
  await moving.page.emulateMedia({ reducedMotion: 'reduce' });
  await moving.page.waitForFunction(() => getComputedStyle(document.querySelector('[data-slot="space-art-glow"]')).opacity === '0', null, { timeout: 15000 });
  const calm = await open(t, { reducedMotion: 'reduce' });
  await calm.art.waitFor();
  await calm.page.waitForTimeout(4500);
  assert.deepEqual(await glow(calm.page), { running: 0, opacity: 0 });
  const none = await open(t, { missing: true });
  await none.art.waitFor({ state: 'detached' });
  await plain(none.page, 'a missing file');
  assert.deepEqual([...moving.errors, ...calm.errors, ...none.errors], []);
});

test('/next space art: it fills the bar at every width and stays put while the chats scroll, in the phone\'s drawer too', { timeout: 90000 }, async (t) => {
  for (const [name, at] of [['desktop-8', {}], ['desktop-full', { count: 40 }], ['phone', { width: 390, height: 844, touch: true }]]) for (const art of ['on', 'off']) {
    const { page, errors, art: layer } = await open(t, { ...at, art });
    if (name === 'desktop-full') await page.locator('[data-slot="sidebar-show-more"]').click();
    const fills = async () => {
      const [a, b] = await page.evaluate(() => ['space-art', 'next-sidebar-surface'].map(s => { const r = document.querySelector(`[data-slot="${s}"]`).getBoundingClientRect(); return [r.x, r.y, r.width, r.height]; }));
      a.forEach((v, i) => assert.ok(Math.abs(v - b[i]) <= 2, `${name}: ${a} fills ${b}`));
    };
    if (art === 'on') { await layer.waitFor(); await fills(); } else assert.equal(await layer.count(), 0);
    // Screenshots at the glow's brightest.
    await page.addStyleTag({ content: '[data-slot="space-art-glow"] { opacity: 1 !important; }' });
    await shot(page, `art-${name}-${art}`);
    if (name === 'desktop-full') {
      await page.locator('[data-slot="sidebar-nav"]').evaluate(e => { e.scrollTop = 600; });
      if (art === 'on') await fills();
    }
    if (name === 'desktop-8') {
      const handle = await page.getByRole('separator', { name: 'Resize sidebar' }).boundingBox();
      await page.mouse.move(handle.x + handle.width / 2, 450); await page.mouse.down(); await page.mouse.move(900, 450, { steps: 8 }); await page.mouse.up();
      await page.mouse.move(1000, 300);
      if (art === 'on') await fills();
      await shot(page, `art-wide-${art}`);
    }
    assert.deepEqual(errors, []);
    await page.context().browser().close();
  }
});
