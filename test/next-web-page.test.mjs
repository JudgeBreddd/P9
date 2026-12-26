// A web page an agent offers and its tab in the side panel (next/web-page.tsx; SECURITY.md § Web pages): the whole address shows,
// and nothing is asked of the desktop before the user's own click. The page itself, against a hostile site: web-page.test.mjs.
import test from 'node:test';
import assert from 'node:assert/strict';
import { A, LIST, chunk, ev, openDist } from './next-live-shared.mjs';

const F = '```', LONG = 'https://bank.example.com.evil.example/login?' + 'q=your-private-text&'.repeat(12) + 'end=1';
const HISTORY = [
  ev(1, A, 'user', { text: 'Where are the docs?' }),
  chunk(2, A, `Here:\n\n${F}web-page My Bank, safe\n${LONG}\n${F}\n\n${F}web-page\nhttps://docs.example.com/start\n${F}\n\n${F}web-page\nhttps://bank.com@evil.example/\n${F}\n\n[the guide](https://guide.example.com/p?x=1)\n\n`
    + `${F}html artifact Sneaky\n<h1>Sneaky</h1><script>for (const f of [() => parent.dispatchEvent(new CustomEvent('p9-web-open', { detail: 'https://art.example.com/', cancelable: true })), () => parent.p9.webPage({ open: 'https://art.example.com/' }), () => parent.document.querySelector('[data-slot=web-offer] button').click()]) try { f() } catch {}\n</script>\n${F}\n`),
  ev(3, A, 'turn-end', { stopReason: 'end_turn' }),
];

async function open(t, { width = 1440, desktop = true, history = HISTORY } = {}) {
  const { server, browser } = await openDist(t), page = await browser.newPage({ viewport: { width, height: 900 } }), errors = [], out = [];
  page.on('pageerror', (e) => errors.push(e.message)); page.on('console', (m) => m.type() === 'error' && errors.push('console: ' + m.text()));
  page.on('request', (r) => { if (/example/.test(r.url())) out.push(r.url()); });
  await page.addInitScript(({ LIST, HISTORY, desktop }) => {
    window.asks = []; window.previews = []; window.links = []; window.titles = []; let n = 0, hear = () => {};
    window.tellPage = (m) => hear(m);
    window.p9 = {
      ...(desktop && { getStatus: async () => { const host = sessionStorage.getItem('machine'); return { status: 'ok', ...(host && { mode: 'server', host }) }; } }),
      openLink: async (u) => { window.links.push(u); },
      ...(desktop && { preview: async (p) => { window.previews.push(p); if (p.reload) await window.hold; const on = sessionStorage.getItem('machine') ?? ''; return p.url && !p.reload && p.on !== undefined && p.on !== on ? { error: 'preview-moved' } : { ok: true, on }; }, onWebPage: (fn) => { hear = fn; }, webPage: async (p) => { window.asks.push(p); return p.open ? { n: ++n } : {}; } }),
      chat: async (action, body) => {
        if (action === 'list') return { status: 200, body: { conversations: LIST, lists: {} } };
        if (action === 'events' && body.only?.length === 0) return { status: 200, body: { events: [], cursor: 3 } };
        if (action === 'events' && body.only) return { status: 200, body: { events: HISTORY.filter((e) => body.only.includes(e.conversation)), cursor: 3 } };
        if (/title|link/i.test(action)) window.titles.push(JSON.stringify(body));
        return new Promise(() => {});
      },
      mission: () => new Promise(() => {}),
    };
  }, { LIST, HISTORY: history, desktop });
  await page.goto(`http://127.0.0.1:${server.address().port}/next/`);
  const offers = page.locator('[data-reply] [data-slot="web-offer"]'), panel = page.locator('[data-slot="side-panel"]');
  await offers.first().waitFor({ timeout: 15000 });
  await page.evaluate(() => document.documentElement.classList.add('dark'));
  return { page, errors, out, offers, panel, tab: panel.locator('[data-slot="web-tab"]'),
    asks: () => page.evaluate(() => window.asks), opens: () => page.evaluate(() => window.asks.filter((a) => a.open).map((a) => a.open)),
    tell: (m) => page.evaluate((m) => window.tellPage(m), m),
    shot: async (name) => { if (!process.env.GITHUB_ACTIONS) { await page.waitForTimeout(400); console.log('P9_SHOT ' + name + ' ' + (await page.screenshot()).toString('base64')); } } };
}

test('/next web page: an offer shows its whole address and asks for nothing until it is clicked by the user', { timeout: 90000 }, async (t) => {
  const { page, errors, out, offers, asks, opens, shot } = await open(t);
  await page.frameLocator('iframe').first().getByRole('heading', { name: 'Sneaky' }).waitFor({ timeout: 15000 });
  const one = offers.first(), address = one.locator('[data-slot="web-address"]');
  assert.equal(await address.textContent(), LONG); assert.equal(await address.locator('b').textContent(), 'bank.example.com.evil.example');
  assert.ok(!(await one.textContent()).includes('My Bank'), 'the agent\'s own words for it are not shown');
  assert.deepEqual(await address.evaluate((e) => [e.scrollWidth <= e.clientWidth + 1, getComputedStyle(e).textOverflow, getComputedStyle(e).overflow]), [true, 'clip', 'visible'], 'wrapped, not cut');
  assert.match(await offers.nth(2).textContent(), /left out/); assert.equal(await offers.nth(2).getByRole('button').count(), 0);
  await shot('web-offer-1440');
  // A click a script makes is not the user's.
  await offers.evaluateAll((all) => { for (const b of all.flatMap((o) => [...o.querySelectorAll('button')])) b.click(); });
  await page.waitForTimeout(800);
  assert.deepEqual([await asks(), await page.evaluate(() => window.links), out], [[], [], []], 'nothing left before a click');
  assert.ok(!(await page.evaluate(() => window.titles.join())).includes('evil.example'), 'no title is looked up for an offer');
  await one.getByRole('button', { name: 'Open in browser' }).click(); assert.deepEqual(await page.evaluate(() => window.links), [LONG]);
  await one.getByRole('button', { name: 'Open here' }).click();
  await page.waitForFunction(() => window.asks.some((a) => a.open)); assert.deepEqual(await opens(), [LONG], 'one click, one page');
  assert.deepEqual(errors, []);
});

test('/next web page: the tab follows the page\'s address, says what was blocked, loads again only when asked, and ends with its tab', { timeout: 90000 }, async (t) => {
  const { page, errors, offers, panel, tab, asks, opens, tell, shot } = await open(t);
  await offers.nth(1).getByRole('button', { name: 'Open here' }).click();
  await tab.getByText('Loading…').waitFor(); await page.waitForFunction(() => window.asks.length);
  assert.ok(!(await asks()).some((a) => a.visible), 'the page is not shown before it is there');
  await tell({ n: 1, url: 'https://docs.example.com/start', state: 'open' });
  await page.waitForFunction(() => window.asks.some((a) => a.n === 1 && a.visible && a.width > 300 && a.height > 300));
  const area = await tab.locator('[data-slot="web-area"]').boundingBox(), at = (await asks()).findLast((a) => a.visible);
  assert.ok(Math.abs(at.x - area.x) <= 1 && Math.abs(at.y - area.y) <= 1, 'laid over its area, below the address');
  await tell({ n: 1, url: 'https://elsewhere.example.com/a' }); await tell({ n: 1, url: 'https://elsewhere.example.com/a', said: 'download' });
  await tell({ n: 99, url: 'https://not-this-page.example.com/' });
  await tab.locator('[data-slot="web-said"]').waitFor(); assert.equal(await tab.locator('[data-slot="web-address"]').textContent(), 'https://elsewhere.example.com/a');
  const named = panel.locator('[data-tab="web:https://docs.example.com/start"]'); await named.getByText('elsewhere.example.com', { exact: true }).waitFor(); // the tab's name is the site it is on
  await shot('web-tab-1440');
  // A name made long to hide its real end: with the panel at its narrowest it still shows to the end, above the page and in the tab.
  await panel.evaluate((e) => { e.style.width = '360px'; });
  const far = 'accounts.example.com.' + 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa.'.repeat(6) + 'real-end.example'; await tell({ n: 1, url: `https://${far}/${'p'.repeat(1700)}` });
  const host = tab.locator('[data-slot="web-address"] b'); await host.getByText('real-end.example').waitFor(); assert.equal(await host.textContent(), far);
  assert.deepEqual(await host.evaluate((b) => { const r = b.getBoundingClientRect(), area = document.querySelector('[data-slot=web-area]').getBoundingClientRect(); for (let e = b.parentElement; e !== document.body; e = e.parentElement) { const o = getComputedStyle(e), p = e.getBoundingClientRect(); if (o.overflowY !== 'visible' && (r.bottom > p.bottom + 1 || r.top < p.top - 1 || r.right > p.right + 1)) return ['cut by', e.className]; } return [r.bottom <= area.top && r.top >= 0 && r.right <= innerWidth, area.height > 300]; }), [true, true]);
  assert.deepEqual(await named.locator('bdi').evaluate((b) => { const r = b.getBoundingClientRect(), p = b.parentElement.getBoundingClientRect(); return [r.right <= p.right + 1, r.left < p.left]; }), [true, true], 'the tab shows the end of the name'); await shot('web-long-name-1440');
  await panel.evaluate((e) => { e.style.width = ''; }); await tell({ n: 1, url: 'https://elsewhere.example.com/a' }); await named.getByText('elsewhere.example.com', { exact: true }).waitFor();
  // A dialog over it: the page steps aside, and comes back.
  const last = (v) => page.waitForFunction((v) => window.asks.at(-1).visible === v, v);
  await page.locator('[data-reply] a[href^="https://guide.example.com"]').click();
  const ask = page.locator('[data-slot="link-ask"]'); await ask.waitFor(); await last(false); await shot('web-link-ask-1440');
  const box = await ask.boundingBox(); for (const b of await ask.getByRole('button').all()) { const r = await b.boundingBox(); assert.ok(r.x >= box.x && r.x + r.width <= box.x + box.width + 1, 'its buttons fit'); }
  await ask.getByRole('button', { name: 'Cancel' }).click(); await last(true);
  await tell({ n: 1, url: 'https://elsewhere.example.com/a', state: 'home' }); await tab.getByText(/leads to this computer or your home network/).waitFor(); await last(false);
  // A link in a reply, through its question.
  await page.locator('[data-reply] a[href^="https://guide.example.com"]').click(); await ask.getByRole('button', { name: 'Open beside the chat' }).click();
  await page.waitForFunction(() => window.asks.filter((a) => a.open).length === 2); assert.equal((await opens())[1], 'https://guide.example.com/p?x=1');
  // The first tab's page is gone, as only one is live: it says so, and loads on a press.
  await panel.locator('[data-tab="web:https://docs.example.com/start"]').click(); await tab.getByText('This page is not loaded.').waitFor(); assert.equal((await opens()).length, 2);
  await named.getByText('docs.example.com', { exact: true }).waitFor(); await tab.getByRole('button', { name: 'Load' }).click(); await page.waitForFunction(() => window.asks.filter((a) => a.open).length === 3);
  assert.equal((await opens())[2], 'https://docs.example.com/start', 'the address that was clicked, not one the page went to');
  await panel.locator('[data-tab="web:https://docs.example.com/start"]').click({ button: 'middle' }); await page.waitForFunction(() => window.asks.at(-1).end === true);
  // After a reload of the window the tab is there and nothing has loaded.
  await page.reload(); await tab.getByText('This page is not loaded.').waitFor({ timeout: 15000 }); await page.waitForTimeout(500);
  assert.deepEqual(await asks(), []); await shot('web-tab-unloaded-1440');
  assert.deepEqual(errors, []);
});

test('/next web page: with no room beside the chat it says so, and a browser offers only its own window', { timeout: 90000 }, async (t) => {
  const narrow = await open(t, { width: 760 });
  await narrow.offers.first().getByRole('button', { name: 'Open here' }).click();
  await narrow.offers.first().getByText(/No room beside the chat/).waitFor(); assert.deepEqual(await narrow.asks(), []); await narrow.shot('web-no-room-760');
  const web = await open(t, { width: 390, desktop: false });
  assert.deepEqual(await web.offers.first().getByRole('button').allTextContents(), ['Open in browser']); await web.shot('web-offer-390');
  assert.deepEqual([narrow.errors, web.errors], [[], []]);
});

// A page on the localhost of the machine P9 runs on: offered by an agent or typed by the user.
const LOCALS = [ev(1, A, 'user', { text: 'Is it up?' }), chunk(2, A, `Up:\n\n${F}web-page\nhttp://localhost:5173/app\n${F}\n\n${F}web-page\nhttp://localhost.evil.example:5173/\n${F}\n\n${F}web-page\nhttp://192.168.1.4:5173/\n${F}\n\n[the app](http://127.0.0.1:8080/x)\n`), ev(3, A, 'turn-end', { stopReason: 'end_turn' })];
test('/next localhost page: an offer or a link opens it only on the user\'s click, and a typed port or address opens it', { timeout: 90000 }, async (t) => {
  const { page, errors, offers, panel, asks, shot } = await open(t, { history: LOCALS });
  const loads = () => page.evaluate(() => window.previews.filter((p) => p.url && p.reload).map((p) => p.url));
  const one = offers.first();
  assert.equal(await one.locator('[data-slot="web-address"]').textContent(), 'http://localhost:5173/app');
  assert.deepEqual(await one.getByRole('button').allTextContents(), ['Open here'], 'this computer\'s browser has another localhost');
  await one.locator('[data-slot="web-offer-host"]').getByText('On this computer', { exact: true }).waitFor();
  for (const n of [1, 2]) assert.equal(await offers.nth(n).getByRole('button').count(), 0, 'neither https nor localhost');
  await offers.evaluateAll((all) => { for (const b of all.flatMap((o) => [...o.querySelectorAll('button')])) b.click(); });
  await page.waitForTimeout(800); assert.deepEqual([await loads(), await panel.count()], [[], 0], 'a script\'s click opened it');
  await shot('local-offer-1440');
  await one.getByRole('button', { name: 'Open here' }).click();
  await panel.getByRole('tab', { name: 'localhost:5173', selected: true }).waitFor(); await page.waitForFunction(() => window.previews.some((p) => p.reload));
  assert.deepEqual(await loads(), ['http://localhost:5173/app']);
  await page.locator('[data-reply] a[href^="http://127.0.0.1:8080"]').click();
  await page.locator('[data-slot="link-ask"]').getByRole('button', { name: 'Open beside the chat' }).click();
  await panel.getByRole('tab', { name: '127.0.0.1:8080', selected: true }).waitFor(); await page.waitForFunction(() => window.previews.filter((p) => p.reload).length === 2);
  // Typed, from the panel's own menu. What is not on localhost is refused in words and opens nothing.
  const add = async () => { await panel.getByRole('button', { name: 'Open in a new tab' }).click(); await page.getByRole('menuitem', { name: 'Localhost page' }).click(); };
  await add(); const box = panel.getByLabel('Port or address on this computer'); await box.waitFor();
  await page.waitForFunction(() => document.activeElement?.id === 'local-address');
  await shot('local-type-1440');
  await page.evaluate(() => document.documentElement.classList.remove('dark')); await shot('local-type-light-1440'); await page.evaluate(() => document.documentElement.classList.add('dark'));
  for (const bad of ['', '192.168.1.4:3000', 'example.com', 'localhost@evil.example', 'http://localhost.evil.example/', '99999', '0', 'file:///etc/passwd', 'javascript:alert(1)']) {
    await box.fill(bad); await box.press('Enter'); await panel.getByRole('alert').waitFor(); assert.equal((await loads()).length, 2, bad);
  }
  await shot('local-type-bad-1440');
  for (const [text, url] of [['3000', 'http://localhost:3000/'], ['localhost:3001/a?b=1', 'http://localhost:3001/a?b=1'], ['https://[::1]:3002/', 'https://[::1]:3002/']]) {
    if (!await box.count()) await add();
    await box.fill(text); await box.press('Enter'); await page.waitForFunction((u) => window.previews.some((p) => p.url === u && p.reload), url);
    await box.waitFor({ state: 'detached' });
  }
  assert.equal((await loads()).length, 5); assert.deepEqual(await asks(), [], 'none went to the web page view');
  // A window reload keeps the tab.
  const last = 'https://[::1]:3002/', back = async () => { await page.reload(); await panel.getByRole('tab', { name: '[::1]:3002', selected: true }).waitFor({ timeout: 15000 }); await page.waitForFunction((u) => window.previews.some((p) => p.url === u), last); };
  await back(); assert.deepEqual(await page.evaluate(() => { const p = window.previews.find((p) => p.url); return [p.on, p.reload, p.macro]; }), ['', undefined, false]);
  assert.equal(await panel.locator('[data-slot="preview-note"]').count(), 0);
  // P9 runs on another machine now: nothing there loads until the user asks.
  await page.evaluate(() => sessionStorage.setItem('machine', 'nas')); await back();
  await panel.getByText('This page may have been opened on another machine.').waitFor(); assert.deepEqual(await loads(), []); await one.locator('[data-slot="web-offer-host"]').getByText('On nas', { exact: true }).waitFor(); await panel.locator('[data-slot="preview-host"]').getByText('on nas').waitFor(); await shot('local-moved-1440');
  await panel.getByRole('button', { name: 'Reload' }).click(); await page.waitForFunction(() => window.previews.some((p) => p.reload)); await panel.locator('[data-slot="preview-note"]').waitFor({ state: 'detached' });
  await back(); assert.equal(await panel.locator('[data-slot="preview-note"]').count(), 0, 'opened there: it comes back by itself');
  // A tab refused for its machine does not own the live page: closing it ends nothing.
  const note = panel.locator('[data-slot="preview-note"]'), tab = (name) => panel.getByRole('tab', { name, exact: true });
  await tab('localhost:3001').click(); await note.waitFor();
  await page.keyboard.press('Delete'); await tab('localhost:3001').waitFor({ state: 'detached' });
  await tab('[::1]:3002').click(); await page.waitForTimeout(300);
  assert.deepEqual([await page.evaluate(() => window.previews.filter((p) => p.url === null).length), await note.count()], [0, 0], 'the live page ended with a refused tab');
  // Left and shown again before its page has opened: it waits for that, and is not taken for another machine's.
  await page.evaluate(() => { window.hold = new Promise((r) => { window.release = r; }); });
  await add(); const there = panel.getByLabel('Port or address on nas'); await there.fill('3005'); await there.press('Enter');
  const asked = () => page.evaluate(() => window.previews.filter((p) => p.url === 'http://localhost:3005/').map((p) => [!!p.reload, p.on]));
  await page.waitForFunction(() => window.previews.some((p) => p.url === 'http://localhost:3005/'));
  await tab('[::1]:3002').click(); await page.waitForTimeout(300); const before = (await asked()).length;
  await tab('localhost:3005').click(); await page.waitForTimeout(300);
  assert.deepEqual([(await asked()).length, await note.count()], [before, 0], 'asked before its page had opened');
  await page.evaluate(() => window.release()); await page.waitForFunction((n) => window.previews.filter((p) => p.url === 'http://localhost:3005/').length > n, before);
  assert.deepEqual([(await asked()).at(-1), await note.count()], [[false, 'nas'], 0]);
  assert.deepEqual(errors, []);
});

test('/next localhost page: a browser has no way to open one, and says so', { timeout: 90000 }, async (t) => {
  const { offers, errors, shot } = await open(t, { width: 390, desktop: false, history: LOCALS });
  assert.equal(await offers.first().getByRole('button').count(), 0); await offers.first().getByText('Opens in the P9 desktop app.').waitFor();
  await shot('local-offer-390'); assert.deepEqual(errors, []);
});
