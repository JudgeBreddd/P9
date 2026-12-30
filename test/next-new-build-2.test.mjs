// What a page left open over an update must not lose by its Reload: it keeps it, or names it first
// (next-new-build-shared.mjs). On a phone and in a desktop-wide browser.
import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { writeFile } from 'node:fs/promises';
import { openPage, SCREENS } from './next-new-build-shared.mjs';
import { shot } from './next-phone-shared.mjs';

const OPEN = 'P9 was updated. Reload to open this part.', loses = (what) => `${OPEN} A reload loses ${what}.`;
// A field of the page that no code names: only the net under all fields knows it.
const plainField = (page, type = 'text') => page.evaluate((type) => {
  const el = Object.assign(document.createElement('input'), { id: 'plain-' + type, type });
  el.style.cssText = 'position:fixed;top:0;left:0;z-index:99'; document.body.append(el);
}, type).then(() => page.locator('#plain-' + type));

for (const [screen, size] of SCREENS) {
  test(`/next on a ${screen} over an update: the mode and effort picked and not sent come back in their chats, over a second load and a sign-in on the way too, and go with the message`, { timeout: 120000 }, async (t) => {
    const { app, server, page, context, plain, nav, openChat, box, mode, says, reload } = await openPage(t, size, 'new-build-pick-' + screen);
    const at = async (chat) => { await openChat(chat); await page.getByText('echo:hello ' + chat.toLowerCase(), { exact: true }).waitFor({ timeout: 15000 }); };
    const usual = await mode();
    assert.notEqual(usual, 'Plan');
    await at('Prices'); await mode('Plan');
    await at('Plain'); await mode('Plan');
    await page.locator('[data-slot="model-menu-trigger"]').first().click();
    await page.locator('[data-effort="high"]').click();
    for (let i = 0; i < 3 && await page.locator('[data-slot="model-menu-popover"]').isVisible(); i++) { await page.keyboard.press('Escape'); await page.waitForTimeout(300); }
    await box.fill('look at the prices');
    await app.update();
    await nav('Usage').click();
    await says(OPEN);
    // The sign-in ended meanwhile, so the load meets the login page. Then the page does not get the chats, as on a line that
    // drops; the load after that does.
    const cookies = await context.cookies(), list = (url) => url.pathname === '/chat';
    let refused = 0;
    await context.clearCookies();
    await reload();
    await page.waitForURL('**/login*', { timeout: 15000 });
    await context.addCookies(cookies);
    await context.route(list, (r) => { if (r.request().method() !== 'GET') return r.continue(); refused++; return r.abort(); });
    await page.goto(server.origin + '/next/');
    for (let i = 0; !refused && i < 150; i++) await page.waitForTimeout(100);
    assert.ok(refused > 0, 'the chats were asked for');
    await page.waitForTimeout(500);
    await context.unroute(list);
    await page.reload();
    await nav('Chat').waitFor({ timeout: 20000 });
    await nav('Chat').click();
    await at('Prices');
    assert.equal(await mode(), 'Plan', 'the other chat');
    await at('Plain');
    assert.equal(await mode(), 'Plan');
    let sent; await context.route((url) => url.pathname === `/chat/${plain}/prompt`, async (r) => { sent = r.request().postDataJSON(); await r.continue(); });
    await box.press('Enter');
    await page.getByText('echo:look at the prices', { exact: true }).waitFor({ timeout: 15000 });
    assert.deepEqual([sent.mode, sent.config?.effort, sent.text], ['Plan', 'high', 'look at the prices']);
    assert.equal(await page.evaluate(() => sessionStorage.getItem('p9-picks-back')), null, 'kept for one load');
  });

  test(`/next on a ${screen} over an update: a mode and effort picked again after the page saved its chat list come back, though that list ends on them, and so does a model the agent offers only since`, { timeout: 120000 }, async (t) => {
    const { app, server, page, context, plain, nav, box, mode, says, reload } = await openPage(t, size, 'new-build-saved-' + screen);
    const effort = async (name) => {
      const pop = page.locator('[data-slot="model-menu-popover"]');
      await page.locator('[data-slot="model-menu-trigger"]').first().click();
      await page.locator(`[data-effort="${name}"]`).click();
      for (let i = 0; i < 3 && await pop.isVisible(); i++) { await page.keyboard.press('Escape'); await page.waitForTimeout(300); }
    };
    const send = async (text) => { await box.fill(text); await box.press('Enter'); await page.getByText('echo:' + text, { exact: true }).waitFor({ timeout: 20000 }); await page.waitForTimeout(500); };
    const usual = await mode();
    await mode('Plan'); await effort('high'); await send('one');
    await page.reload(); // the list is saved with the chat on Plan and high
    await page.getByText('echo:one', { exact: true }).waitFor({ timeout: 20000 });
    await page.waitForTimeout(1500);
    await mode(usual); await effort('low'); await send('two');
    // The agent offers one more model, which another chat reports; this one last ran before.
    await server.desk(`/chat/${plain}/stop`, 'POST');
    await writeFile(path.join(server.workspace, 'models.json'), JSON.stringify([{ value: 'default', name: 'Default' }, { value: 'newest', name: 'Newest' }]));
    const other = (await server.desk('/chat', 'POST', { provider: 'claude', title: 'Other' })).body.conversation;
    await server.desk(`/chat/${other}/prompt`, 'POST', { text: 'hello other' });
    const newest = page.locator('[data-slot="model-menu-popover"] [cmdk-item]').filter({ hasText: 'Newest' });
    await page.locator('[data-slot="model-menu-trigger"]').first().click();
    await newest.click({ timeout: 20000 });
    for (let i = 0; i < 3 && await newest.isVisible(); i++) { await page.keyboard.press('Escape'); await page.waitForTimeout(300); }
    await mode('Plan'); await effort('high'); await box.fill('three');
    await app.update();
    await nav('Usage').click();
    await says(OPEN);
    await reload();
    await nav('Chat').click();
    await page.getByText('echo:two', { exact: true }).waitFor({ timeout: 20000 });
    await page.waitForTimeout(1000);
    assert.equal(await mode(), 'Plan');
    let sent; await context.route((url) => url.pathname === `/chat/${plain}/prompt`, async (r) => { sent = r.request().postDataJSON(); await r.continue(); });
    await box.press('Enter');
    await page.getByText('echo:three', { exact: true }).waitFor({ timeout: 15000 });
    assert.deepEqual([sent.text, sent.mode, sent.model, sent.config?.effort], ['three', 'Plan', 'newest', 'high']);
  });

  test(`/next on a ${screen} over an update: a queued message's file is named, as only this page holds it for a Take back`, { timeout: 120000 }, async (t) => {
    const { app, page, nav, box, loads, says } = await openPage(t, size, 'new-build-queued-' + screen);
    await box.fill('slow');
    await box.press('Enter');
    await page.getByRole('button', { name: /^Stop/ }).first().waitFor({ timeout: 15000 });
    const [chooser] = await Promise.all([page.waitForEvent('filechooser'), page.getByRole('button', { name: 'Attach file' }).first().click()]);
    await chooser.setFiles({ name: 'notes.txt', mimeType: 'text/plain', buffer: Buffer.from('my notes') });
    await page.locator('[data-slot="attach-chip"]').waitFor({ timeout: 10000 });
    await page.locator('[data-slot="model-menu-trigger"]').first().waitFor();
    await box.fill('look at the notes');
    await box.press('Tab'); // it waits for the turn
    await page.locator('[data-slot="attach-chip"]').waitFor({ state: 'detached', timeout: 10000 });
    await page.waitForTimeout(1000);
    await app.update();
    await nav('Usage').click();
    await says(loses('the files of a queued message, if you take it back'));
    assert.equal(loads(), 0);
  });

  test(`/next on a ${screen} over an update: a queued message a Stop hands back, and the mode picked for it, are there after Reload`, { timeout: 120000 }, async (t) => {
    const { app, page, nav, box, mode, says, reload } = await openPage(t, size, 'new-build-back-' + screen);
    await box.fill('slow');
    await box.press('Enter');
    const stop = page.getByRole('button', { name: /^Stop/ }).first();
    await stop.waitFor({ timeout: 15000 });
    await mode('Plan');
    await box.fill('check the prices');
    await box.press('Enter');
    await page.waitForFunction(() => document.querySelector('[data-slot="chat-dock"] textarea').value === '');
    await page.waitForTimeout(1000);
    await stop.click();
    await page.waitForFunction(() => document.querySelector('[data-slot="chat-dock"] textarea').value === 'check the prices', null, { timeout: 15000 });
    const was = await mode();
    await app.update();
    await nav('Usage').click();
    await says(OPEN);
    await reload();
    await page.locator('[data-page="usage"]').waitFor({ timeout: 20000 });
    await nav('Chat').click();
    await page.waitForFunction(() => document.querySelector('[data-slot="chat-dock"] textarea')?.value === 'check the prices', null, { timeout: 15000 });
    assert.equal(await mode(), was);
  });

  test(`/next on a ${screen} over an update: a message sent while a Stop still ends is named`, { timeout: 120000 }, async (t) => {
    const { app, server, page, context, plain, nav, box, loads, failed, says } = await openPage(t, size, 'new-build-stop-' + screen);
    await box.fill('slow');
    await box.press('Enter');
    const stop = page.getByRole('button', { name: /^Stop/ }).first();
    await stop.waitFor({ timeout: 15000 });
    await page.waitForTimeout(2500); // Stop does nothing right after a Send (STOP_GUARD)
    // The agent takes its time to stop.
    let end; const ended = new Promise((r) => { end = r; });
    await context.route((url) => url.pathname === `/chat/${plain}/cancel`, async (r) => { await r.fulfill({ json: { ok: true } }); await ended; await server.desk('/chat/' + plain + '/cancel', 'POST', {}).catch(() => {}); });
    await stop.click();
    await box.fill('do this instead');
    await box.press('Enter');
    await page.waitForTimeout(1000);
    await app.update();
    await nav('Usage').click();
    await says(loses('what is being sent or stopped right now'));
    assert.equal(loads(), 0);
    end();
    await nav('Chat').click();
    await page.getByText('echo:do this instead', { exact: true }).waitFor({ timeout: 20000 });
    await nav('Usage').click();
    // The line keeps what it said; its press looks again, and nothing is lost now.
    await Promise.all([page.waitForEvent('load', { timeout: 15000 }), failed.getByRole('button', { name: 'Reload' }).click()]);
    await page.locator('[data-page="usage"]').waitFor({ timeout: 20000 });
  });

  test(`/next on a ${screen} over an update: an option ticked in an agent's question is named, also from another chat`, { timeout: 120000 }, async (t) => {
    const { app, page, nav, openChat, box, loads, says, reload } = await openPage(t, size, 'new-build-question-' + screen);
    await box.fill('ask');
    await box.press('Enter');
    const form = page.locator('[data-slot="question-form"]');
    await form.waitFor({ timeout: 30000 });
    await form.getByRole('group', { name: 'colour' }).getByRole('button', { name: 'red' }).click();
    await app.update();
    await openChat('Prices');
    await page.getByText('echo:hello prices', { exact: true }).waitFor({ timeout: 15000 });
    await nav('Usage').click();
    await says(loses("your answer to an agent's question"));
    assert.equal(loads(), 0);
    // Answered, it is no longer the user's to send.
    await nav('Chat').click();
    await openChat('Plain');
    await form.getByRole('button', { name: 'Submit answer' }).click();
    await page.getByText(/^ask:\{"action":"accept"/).waitFor({ timeout: 30000 });
    await page.waitForTimeout(1000);
    await nav('Usage').click();
    await reload();
  });

  test(`/next on a ${screen} over an update: the first file attached is not lost without a word, a mode picked after that line comes back, and the file attaches after Reload`, { timeout: 120000 }, async (t) => {
    const { app, page, box, loads, failed, mode, reload } = await openPage(t, size, 'new-build-attach-' + screen);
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
    await app.update();
    await attach();
    await failed.waitFor({ timeout: 15000 });
    assert.match(await failed.innerText(), /^P9 was updated\. Nothing was attached\. Reload, then attach it again\.\s*Reload$/);
    await page.waitForTimeout(1000);
    assert.deepEqual([loads(), await chip.count(), await box.inputValue()], [0, 0, 'what is on this picture']);
    await shot(page, `new-build-${screen}-attach`);
    await mode('Plan');
    await reload();
    await page.getByText('echo:hello plain', { exact: true }).waitFor({ timeout: 20000 });
    await page.waitForFunction((el) => document.querySelector(el)?.value === 'what is on this picture', '[data-slot="chat-dock"] textarea', { timeout: 10000 });
    assert.equal(await mode(), 'Plan');
    await attach();
    await chip.waitFor({ timeout: 15000 });
  });

  test(`/next on a ${screen}, on its way to the new build, takes no input, so nothing is sent into the gap`, { timeout: 120000 }, async (t) => {
    const { app, page, server, context, nav, box, failed, says } = await openPage(t, size, 'new-build-gap-' + screen);
    await box.fill('sent in the gap');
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
    await says(OPEN);
    await failed.getByRole('button', { name: 'Reload' }).click({ noWaitAfter: true });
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

  test(`/next on a ${screen} over an update: words in any other field are named, typed after the line was drawn too; a ticked box is not`, { timeout: 120000 }, async (t) => {
    const { app, page, nav, loads, failed, says } = await openPage(t, size, 'new-build-net-' + screen);
    const field = await plainField(page), tick = await plainField(page, 'checkbox');
    await tick.check();
    await app.update();
    await nav('Usage').click();
    await says(OPEN);
    await field.fill('words nobody keeps');
    await failed.getByRole('button', { name: 'Reload' }).click();
    await says(loses('what you typed on this page'));
    assert.equal(loads(), 0);
    assert.equal(await page.evaluate(() => document.body.inert), false);
    await field.fill('');
    await Promise.all([page.waitForEvent('load', { timeout: 15000 }), failed.getByRole('button', { name: 'Reload' }).click()]);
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

// The server's page comes late, as on a slow line or a busy server. What the button says is written down by the page itself: the
// test's own looks would wait for the load.
const SAID = () => { const seen = new Set(); new MutationObserver(() => { const b = [...document.querySelectorAll('[data-slot="p9-updated"] button')].find((b) => b.offsetParent); if (b) { seen.add(b.textContent); localStorage.setItem('said', JSON.stringify([...seen])); } }).observe(document.body, { subtree: true, childList: true, characterData: true }); };
const isPage = (url) => url.pathname === '/next/';
const slowPage = (context, ms) => context.route(isPage, async (r) => { if (r.request().isNavigationRequest()) await new Promise((f) => setTimeout(f, ms)); await r.continue().catch(() => {}); });
// The 30 s a load may take pass sooner.
const soon = (page) => page.evaluate(() => { const real = window.setTimeout; window.setTimeout = (f, ms, ...a) => real(f, ms === 30000 ? 2000 : ms, ...a); });

// The phone's P9 row (Updates) loads by itself once the server runs the new version, unless that loses something.
test('/next: the Updates row that saw its update through names what a load would lose, loads by itself once nothing is lost, not again when that did not get through, and then on Reload', { timeout: 120000 }, async (t) => {
  const { app, page, context, loads, says, failed } = await openPage(t, SCREENS[0][1], 'new-build-row'), field = await plainField(page);
  let body = { version: '0.1.10', supported: true, latest: '0.2.0', newer: true, job: { id: 'u1', phase: 'restarting', version: '0.2.0', turns: 0 } };
  await context.route('**/update', (r) => r.fulfill({ json: body }));
  await context.route('**/setup/programs*', (r) => r.fulfill({ json: { programs: [] } }));
  await page.getByRole('button', { name: 'Open threads sidebar' }).click();
  await page.locator('[data-slot="sidebar-footer-updates"]').click();
  await page.locator('[data-slot="updates"]').getByText('is restarting on 0.2.0', { exact: false }).waitFor({ timeout: 15000 });
  await field.evaluate((el) => { el.value = 'words nobody keeps'; el.dispatchEvent(new Event('input', { bubbles: true })); });
  await app.update();
  body = { version: '0.2.0', supported: true, latest: '0.2.0', newer: false };
  await says('P9 was updated. Reload to use the new version. A reload loses what you typed on this page.');
  await page.waitForTimeout(1500);
  assert.equal(loads(), 0);
  await shot(page, 'new-build-phone-row');
  let asked = 0; page.on('request', (q) => { if (q.isNavigationRequest()) asked++; });
  await slowPage(context, 60_000); await soon(page); await page.evaluate(SAID);
  await field.evaluate((el) => { el.value = ''; });
  const again = () => page.evaluate(() => { document.dispatchEvent(new Event('visibilitychange')); }); // shown again: the row asks for the version
  body = { ...body, latest: '0.2.1' }; await again();
  await says('P9 was updated. Reload to use the new version. The server did not answer in time.');
  assert.deepEqual(await page.evaluate(() => JSON.parse(localStorage.getItem('said'))), ['Reloading…', 'Reload']);
  for (const latest of ['0.2.2', '0.2.3']) { body = { ...body, latest }; await again(); await page.waitForTimeout(700); }
  assert.deepEqual([asked, loads()], [1, 0], 'one try by itself');
  await context.unroute(isPage);
  await Promise.all([page.waitForEvent('load', { timeout: 15000 }), failed.getByRole('button', { name: 'Reload' }).click()]);
});

for (const [screen, size] of SCREENS) test(`/next on a ${screen} over an update: Reload says Reloading… while a slow server answers, and that it did not when it gives the page back`, { timeout: 120000 }, async (t) => {
  const { app, page, context, nav, box, loads, failed, says } = await openPage(t, size, 'new-build-slow-' + screen);
  await box.fill('half a thought');
  await app.update();
  await nav('Usage').click();
  await says(OPEN);
  await page.evaluate(SAID);
  const button = failed.getByRole('button', { name: 'Reload' });
  await slowPage(context, 60_000);
  await soon(page);
  await button.click({ noWaitAfter: true });
  await says(OPEN + ' The server did not answer in time.');
  assert.deepEqual([await page.evaluate(() => JSON.parse(localStorage.getItem('said'))), loads(), await page.evaluate(() => document.body.inert)], [['Reloading…', 'Reload'], 0, false]);
  await shot(page, `new-build-${screen}-late`);
  await nav('Library').click();
  await says(OPEN); // another line says nothing of a press on the first
  await nav('Usage').click();
  await says(OPEN);
  await context.unrouteAll({ behavior: 'ignoreErrors' });
  await slowPage(context, 2500);
  await Promise.all([page.waitForEvent('load', { timeout: 15000 }), button.click()]);
  await page.locator('[data-page="usage"]').waitFor({ timeout: 20000 });
  await nav('Chat').click();
  await page.waitForFunction(() => document.querySelector('[data-slot="chat-dock"] textarea')?.value === 'half a thought', null, { timeout: 10000 });
});
