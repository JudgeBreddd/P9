// What a page left open over an update must not lose by loading the new build by itself: it names it and waits, or keeps it
// (next-new-build-shared.mjs). On a phone and in a desktop-wide browser.
import test from 'node:test';
import assert from 'node:assert/strict';
import { openPage, SCREENS } from './next-new-build-shared.mjs';
import { shot } from './next-phone-shared.mjs';

const loses = (what) => new RegExp(`^P9 was updated\\. Reload to open this part\\. A reload loses ${what}\\.\\s*Reload$`);
const PICKED = loses('the mode, model, effort or speed you picked for your next message');
// A field of the page that no code names: only the net under all fields knows it.
const plainField = (page, type = 'text') => page.evaluate((type) => {
  const el = Object.assign(document.createElement('input'), { id: 'plain-' + type, type });
  el.style.cssText = 'position:fixed;top:0;left:0;z-index:99'; document.body.append(el);
}, type).then(() => page.locator('#plain-' + type));

for (const [screen, size] of SCREENS) {
  test(`/next on a ${screen} over an update: a mode picked and not sent is named, goes with its message, and then stops nothing`, { timeout: 120000 }, async (t) => {
    const { app, page, context, plain, nav, box, loads, failed } = await openPage(t, size, 'new-build-pick-' + screen);
    const pick = async (name) => {
      const pop = page.locator('[data-slot="model-menu-popover"]');
      await page.locator('[data-slot="model-menu-trigger"]').first().click();
      await pop.locator('[data-slot="permissions-trigger"]').click();
      await pop.locator(`[data-slot="permissions-panel"] [title="${name}"]`).click();
      for (let i = 0; i < 3 && await pop.isVisible(); i++) { await page.keyboard.press('Escape'); await page.waitForTimeout(300); }
    };
    await pick('Plan');
    await box.fill('look at the prices');
    await page.waitForTimeout(2500); // done typing
    await app.update();
    await nav('Usage').click();
    await failed.waitFor({ timeout: 15000 });
    assert.match(await failed.innerText(), PICKED);
    assert.equal(loads(), 0);
    await shot(page, `new-build-${screen}-pick`);
    await nav('Chat').click();
    let sent; await context.route((url) => url.pathname === `/chat/${plain}/prompt`, async (r) => { sent = r.request().postDataJSON(); await r.continue(); });
    await box.press('Enter');
    await page.getByText('echo:look at the prices', { exact: true }).waitFor({ timeout: 15000 });
    assert.deepEqual([sent.mode, sent.text], ['Plan', 'look at the prices']);
    await page.waitForTimeout(2500);
    await nav('Usage').click();
    await page.waitForEvent('load', { timeout: 15000 });
    await page.locator('[data-page="usage"]').waitFor({ timeout: 20000 });
    assert.equal(loads(), 1);
  });

  test(`/next on a ${screen} over an update: an option ticked in an agent's question is named, also from another chat`, { timeout: 120000 }, async (t) => {
    const { app, page, nav, openChat, box, loads, failed } = await openPage(t, size, 'new-build-question-' + screen);
    await box.fill('ask');
    await box.press('Enter');
    const form = page.locator('[data-slot="question-form"]');
    await form.waitFor({ timeout: 30000 });
    await form.getByRole('group', { name: 'colour' }).getByRole('button', { name: 'red' }).click();
    await page.waitForTimeout(2500);
    await app.update();
    await openChat('Prices');
    await page.getByText('echo:hello prices', { exact: true }).waitFor({ timeout: 15000 });
    await nav('Usage').click();
    await failed.waitFor({ timeout: 15000 });
    assert.match(await failed.innerText(), loses("your answer to an agent's question"));
    assert.equal(loads(), 0);
    // Answered, it is no longer the user's to send.
    await nav('Chat').click();
    await openChat('Plain');
    await form.getByRole('button', { name: 'Submit answer' }).click();
    await page.getByText(/^ask:\{"action":"accept"/).waitFor({ timeout: 30000 });
    await page.waitForTimeout(1000);
    await nav('Usage').click();
    await page.waitForEvent('load', { timeout: 15000 });
  });

  test(`/next on a ${screen} over an update: the first file attached is not lost without a word, and attaches after Reload`, { timeout: 120000 }, async (t) => {
    const { app, page, box, loads, failed } = await openPage(t, size, 'new-build-attach-' + screen);
    const chip = page.locator('[data-slot="attach-chip"]');
    const attach = async () => {
      if (screen === 'desktop') return box.evaluate((el) => { // pasted
        const png = Uint8Array.from(atob('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg=='), (c) => c.charCodeAt(0));
        const d = new DataTransfer(); d.items.add(new File([png], 'shot.png', { type: 'image/png' }));
        el.dispatchEvent(new ClipboardEvent('paste', { clipboardData: d, bubbles: true, cancelable: true }));
      });
      const [chooser] = await Promise.all([page.waitForEvent('filechooser'), page.getByRole('button', { name: 'Attach file' }).first().click()]);
      await chooser.setFiles({ name: 'notes.txt', mimeType: 'text/plain', buffer: Buffer.from('my notes') });
    };
    await box.fill('what is on this picture');
    await page.waitForTimeout(2500);
    await app.update();
    await attach();
    await failed.waitFor({ timeout: 15000 });
    assert.match(await failed.innerText(), /^P9 was updated\. Nothing was attached\. Reload, then attach it again\.\s*Reload$/);
    await page.waitForTimeout(1000);
    assert.deepEqual([loads(), await chip.count(), await box.inputValue()], [0, 0, 'what is on this picture']);
    await shot(page, `new-build-${screen}-attach`);
    await failed.getByRole('button', { name: 'Reload' }).click();
    await page.waitForEvent('load', { timeout: 15000 });
    await page.getByText('echo:hello plain', { exact: true }).waitFor({ timeout: 20000 });
    await page.waitForFunction((el) => document.querySelector(el)?.value === 'what is on this picture', '[data-slot="chat-dock"] textarea', { timeout: 10000 });
    await attach();
    await chip.waitFor({ timeout: 15000 });
  });

  test(`/next on a ${screen}, on its way to the new build, takes no input, so nothing is sent into the gap`, { timeout: 120000 }, async (t) => {
    const { app, page, server, context, nav, box } = await openPage(t, size, 'new-build-gap-' + screen);
    await box.fill('sent in the gap');
    await page.waitForTimeout(2500);
    await app.update();
    // The new page's own load is held, as on a slow line. The page itself presses: the test's clicks would wait for the load.
    let going, free; const began = new Promise((r) => { going = r; }), freed = new Promise((r) => { free = r; });
    await context.route((url) => url.pathname === '/next/', async (r) => { if (!r.request().isNavigationRequest()) return r.continue(); going(); await freed; await r.continue(); });
    await page.evaluate(() => { const t = setInterval(() => {
      if (!sessionStorage.getItem('p9-view-back')) return;
      clearInterval(t);
      setTimeout(() => { const el = [...document.querySelectorAll('[data-slot="phone-nav"] button')].find((b) => b.textContent.trim() === 'Files'); el.focus();
        const at = el.getBoundingClientRect(), hit = document.elementFromPoint(at.x + at.width / 2, at.y + at.height / 2);
        localStorage.setItem('gap', JSON.stringify([document.activeElement === el, el.contains(hit)])); }, 100);
    }, 20); });
    await nav('Usage').click();
    await began;
    await new Promise((r) => setTimeout(r, 800));
    const load = page.waitForEvent('load', { timeout: 15000 });
    free();
    await load;
    await page.locator('[data-page="usage"]').waitFor({ timeout: 20000 });
    assert.equal(await page.evaluate(() => localStorage.getItem('gap')), '[false,false]', 'no key and no press reaches the old page');
    await nav('Chat').click();
    await page.waitForFunction((el) => document.querySelector(el)?.value === 'sent in the gap', '[data-slot="chat-dock"] textarea', { timeout: 10000 });
    const { body } = await server.desk('/chat/events?after=0&wait=0');
    assert.ok(!JSON.stringify(body).includes('sent in the gap'));
  });

  test(`/next on a ${screen} over an update: words in any other field stop the load, and so does a word being typed; a ticked box or a chosen file does not`, { timeout: 120000 }, async (t) => {
    const { app, page, nav, box, loads, failed } = await openPage(t, size, 'new-build-net-' + screen);
    const typed = loses('what you typed on this page'), field = await plainField(page), tick = await plainField(page, 'checkbox');
    await field.fill('words nobody keeps');
    await page.waitForTimeout(2500);
    await app.update();
    await nav('Usage').click();
    await failed.waitFor({ timeout: 15000 });
    assert.match(await failed.innerText(), typed);
    await field.fill('');
    await nav('Chat').click();
    await page.waitForTimeout(2500);
    await box.pressSequentially('half a w');
    await nav('Library').click();
    await failed.waitFor({ timeout: 15000 });
    assert.match(await failed.innerText(), typed);
    assert.equal(loads(), 0);
    await page.waitForTimeout(2500);
    await tick.check();
    await nav('Usage').click();
    await page.waitForEvent('load', { timeout: 15000 });
    await page.locator('[data-page="usage"]').waitFor({ timeout: 20000 });
  });
}

test('/next: a part that fails while the server does not answer says so within a few seconds', { timeout: 120000 }, async (t) => {
  const { page, context, nav, failed } = await openPage(t, SCREENS[0][1], 'new-build-hang');
  await context.route(/\/_astro\/usage-page[-.][^/]*\.js$/, (r) => r.abort());
  await context.route((url) => url.pathname === '/next/', () => {}); // never answered
  const from = Date.now();
  await nav('Usage').click();
  await failed.getByText('This part of P9 did not load.').waitFor({ timeout: 20000 });
  assert.ok(Date.now() - from < 7000, `it took ${Date.now() - from} ms`);
});

// The module by itself, with a page stood in for: what starts between the first look and the load.
test('newBuild looks once more right before the load: what started meanwhile stops it, and the page takes input again', async () => {
  const kept = {}, page = (src) => ({ querySelector: () => ({ getAttribute: () => src }) }), store = { getItem: (k) => kept[k] ?? null, setItem: (k, v) => { kept[k] = v; }, removeItem: (k) => { delete kept[k]; } };
  let loads = 0, focused = 0;
  const body = { inert: false }, stand = { sessionStorage: store, history: { state: null, replaceState() {} }, location: { pathname: '/next/', reload: () => { loads++; } },
    document: { ...page('/_astro/a.js'), body, activeElement: { focus: () => { focused++; } } }, DOMParser: class { parseFromString() { return page('/_astro/b.js'); } }, fetch: async () => ({ ok: true, text: async () => '' }) };
  const was = Object.keys(stand).map((k) => [k, Object.getOwnPropertyDescriptor(globalThis, k)]);
  for (const [k, value] of Object.entries(stand)) Object.defineProperty(globalThis, k, { value, configurable: true, writable: true });
  const { beforeLogin, writesOut } = await import('../apps/web/src/next/phone-chat.mjs'), { newBuild } = await import('../apps/web/src/next/new-build.ts');
  let looks = 0; const late = () => { if (++looks === 2) { assert.equal(body.inert, true); writesOut.n++; } };
  beforeLogin.add(late);
  try {
    assert.deepEqual(await newBuild(), ['what is being sent right now']);
    assert.deepEqual([looks, loads, body.inert, focused, kept['p9-builds-tried']], [2, 0, false, 1, undefined]);
    writesOut.n--;
    // Nothing in the way now: it loads, stays closed to input, and is written down as tried.
    void newBuild();
    await new Promise((r) => setTimeout(r, 1000));
    assert.deepEqual([loads, body.inert, kept['p9-builds-tried']], [1, true, '["/_astro/b.js"]']);
  } finally {
    beforeLogin.delete(late);
    for (const [k, d] of was) if (d) Object.defineProperty(globalThis, k, d); else delete globalThis[k];
  }
});
