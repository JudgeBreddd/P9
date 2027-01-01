// A page left open over an update loads the new build by itself for a part the user opens, when nothing is lost by it, and
// only then (next-new-build-shared.mjs). On a phone and in a desktop-wide browser.
import test from 'node:test';
import assert from 'node:assert/strict';
import { openPage, PULL, SCREENS } from './next-new-build-shared.mjs';
import { both } from './next-phone-shared.mjs';

const OPEN = 'P9 was updated. Reload to open this part.';
const USAGE = /\/_astro\/(n2-)*usage-page[-.][^/]*\.js$/;
const put = (page, html) => page.evaluate((html) => { document.body.insertAdjacentHTML('beforeend', `<div id="there" style="position:fixed;top:0;left:0;z-index:99">${html}</div>`); }, html);

for (const [screen, size] of SCREENS) {
  test(`/next on a ${screen}, left open over an update, loads it once by itself and shows the page that was asked for, with the chat and the unsent words`, { timeout: 120000 }, async (t) => {
    const { app, page, context, errors, nav, openChat, box, loads, failed } = await openPage(t, size, 'self-load-' + screen);
    await box.fill('half a thought');
    await openChat('Prices');
    await page.getByText('echo:hello prices', { exact: true }).waitFor({ timeout: 15000 });
    await app.update(true);
    if (screen === 'phone') await page.getByRole('button', { name: 'Open threads sidebar' }).click();
    await Promise.all([page.waitForEvent('load', { timeout: 20000 }), page.locator('[data-slot="sidebar-footer-github"]').click()]);
    await page.locator('[data-page="github"]').getByText(PULL.title).waitFor({ timeout: 20000 });
    await nav('Chat').click();
    await page.getByText('echo:hello prices', { exact: true }).waitFor({ timeout: 10000 });
    await openChat('Plain');
    await page.waitForFunction(() => document.querySelector('[data-slot="chat-dock"] textarea')?.value === 'half a thought', null, { timeout: 10000 });
    assert.deepEqual([loads(), await failed.count(), errors], [1, 0, []]);
    // A part of the new build that fails is on the page's own build: Try again, and no load.
    await context.route(USAGE, (r) => r.abort());
    await nav('Usage').click();
    await failed.getByText('This part of P9 did not load.').waitFor({ timeout: 15000 });
    assert.equal(loads(), 1);
  });

  test(`/next on a ${screen} from before reads asked for a token says to open P9 again, stays signed in, and loads the new build when a part of it is opened`, { timeout: 120000 }, async (t) => {
    const { app, page, nav, loads } = await openPage(t, size, 'older-page-' + screen);
    // Its reads go out with the cookie alone, as the older build's do; the load takes this away again.
    await page.evaluate(() => { const real = window.fetch; window.fetch = (url, o) => { if (o?.headers && (o.method ?? 'GET') === 'GET') delete o.headers['x-p9-csrf']; return real(url, o); }; });
    await app.update(true);
    await page.getByText(/P9 was updated: close and open it again/).first().waitFor({ timeout: 40000 });
    await page.waitForTimeout(3000);
    assert.deepEqual([loads(), new URL(page.url()).pathname], [0, '/next/']);
    await both(page, 'older-page-' + screen);
    await Promise.all([page.waitForEvent('load', { timeout: 20000 }), nav('Usage').click()]);
    await page.locator('[data-page="usage"]').waitFor({ timeout: 20000 });
    assert.equal(await page.getByText(/close and open it again/).count(), 0);
  });

  test(`/next on a ${screen}: a load by itself that does not get through is not tried again; Reload still works`, { timeout: 120000 }, async (t) => {
    const { app, page, context, nav, loads, failed, says } = await openPage(t, size, 'self-load-late-' + screen);
    await page.evaluate(() => { const real = window.setTimeout; window.setTimeout = (f, ms, ...a) => real(f, ms === 30000 ? 2000 : ms, ...a); });
    let asked = 0; const isPage = (url) => url.pathname === '/next/';
    await context.route(isPage, async (r) => { if (!r.request().isNavigationRequest()) return r.continue(); asked++; await new Promise((f) => setTimeout(f, 60_000)); await r.continue().catch(() => {}); });
    await app.update(true);
    await nav('Usage').click({ noWaitAfter: true });
    await says(OPEN + ' The server did not answer in time.');
    await nav('Library').click();
    await says(OPEN);
    await page.waitForTimeout(1000);
    assert.deepEqual([asked, loads()], [1, 0]);
    await context.unrouteAll({ behavior: 'ignoreErrors' });
    await Promise.all([page.waitForEvent('load', { timeout: 15000 }), failed.getByRole('button', { name: 'Reload' }).click()]);
    await page.locator('[data-page="library"]').waitFor({ timeout: 20000 });
  });

  // Each keeps the line, says no more than before, and Reload is the user's.
  const HOLDS = [
    ['a frame', (p) => put(p, '<iframe></iframe>')],
    ['a terminal', (p) => put(p, '<div class="xterm">$</div>')],
    ['an Undo', (p) => put(p, '<div data-slot="row-note">Archived</div>')],
    ['an open window', (p) => put(p, '<div role="dialog">Pair a machine</div>')],
    ['a box ticked', async (p) => { await put(p, '<input type="checkbox">'); await p.locator('#there input').check(); }],
    ['a field emptied', async (p) => { await put(p, '<input value="Card shop">'); await p.locator('#there input').fill(''); }],
    ['no room to note the build', (p) => p.evaluate(() => { const was = Storage.prototype.setItem; Storage.prototype.setItem = function (k, v) { if (k === 'p9-build-tried') throw new Error('full'); return was.call(this, k, v); }; })],
    ['a mode picked', async (p, { mode }) => { await mode('Plan'); }, ' A reload loses the mode, model, effort or speed picked for a next message.'],
  ];
  for (const [what, hold, more = ''] of HOLDS) test(`/next on a ${screen} over an update: ${what} keeps the page from loading by itself`, { timeout: 120000 }, async (t) => {
    const at = await openPage(t, size, 'self-load-hold-' + screen), { app, page, nav, loads, says, reload } = at;
    await hold(page, at);
    await app.update(true);
    await nav('Usage').click();
    await says(OPEN + more);
    await page.waitForTimeout(1500);
    assert.equal(loads(), 0);
    await reload();
    await page.locator('[data-page="usage"]').waitFor({ timeout: 20000 });
  });

  // A failed job's comes back after the load; one that says all is well may go; any other would be lost.
  for (const [what, level, key, does] of [['a failed job', 'bad', 'job:nightly', 'lets the page load, and is there again'], ['all is well', 'ok', 'loop', 'lets the page load'], ['a warning', 'bad', 'loop', 'keeps the page from loading by itself, and stays there']]) test(`/next on a ${screen} over an update: a notice of ${what} that waits in the bell ${does}`, { timeout: 120000 }, async (t) => {
    const { app, server, page, context, plain, nav, loads, says } = await openPage(t, size, `self-load-notice-${level}-${key.slice(0, 3)}-` + screen);
    let said = { at: Date.now(), level: 'bad', kind: 'Scheduled job', txt: 'Nightly check failed.' };
    await context.route((url) => url.pathname === '/chat/events', async (r) => {
      const { status, body } = await server.desk('/chat/events' + new URL(r.request().url()).search.replace(/wait=\d+/, 'wait=300')).catch(() => ({})); // asked as the test ends: the daemon is gone
      if (!body) return r.abort().catch(() => {});
      await r.fulfill({ status, json: { ...body, health: { ...body.health, [key]: said } } }).catch(() => {});
    });
    await server.desk('/chat/' + plain + '/prompt', 'POST', { text: 'and again' }); // ends the wait for news that is already out
    const bell = page.getByRole('button', { name: /\(1\)/ }).filter({ visible: true }).first();
    await bell.waitFor({ timeout: 20000 });
    const gone = () => page.waitForFunction((txt) => !document.body.innerText.includes(txt), said.txt, { timeout: 20000 }); // only the bell has it then
    await gone();
    if (level === 'ok') { said = { ...said, at: said.at + 1, level, txt: 'Nightly check is fine again.' }; await page.getByText(said.txt).first().waitFor({ timeout: 40000 }); await gone(); }
    await app.update(true);
    if (what !== 'a warning') {
      await Promise.all([page.waitForEvent('load', { timeout: 20000 }), nav('Usage').click()]);
      if (level === 'bad') await bell.waitFor({ timeout: 40000 });
    } else {
      await nav('Usage').click();
      await says(OPEN);
      await page.waitForTimeout(1500);
      assert.equal(loads(), 0);
      await bell.waitFor({ timeout: 5000 });
    }
  });

  test(`/next on a ${screen} over an update: a part nobody just opened, one that is not seen and a field in use load nothing`, { timeout: 120000 }, async (t) => {
    const { app, page, context, nav, loads, failed, says } = await openPage(t, size, 'self-load-quiet-' + screen);
    let free; const held = new Promise((r) => { free = r; });
    await context.route(USAGE, async (r) => { await held; await r.abort(); });
    await app.update(true);
    await nav('Usage').click();
    await page.waitForTimeout(10_500); // the press is long ago when its part fails
    free();
    await says(OPEN);
    await page.waitForTimeout(1500);
    assert.equal(loads(), 0);
    // Its line is drawn where nobody sees it.
    const hide = await page.addStyleTag({ content: '[data-slot="p9-updated"] { display: none }' });
    await nav('Library').click();
    await page.locator('[data-slot="p9-updated"]').waitFor({ state: 'attached', timeout: 15000 });
    await page.waitForTimeout(1500);
    assert.equal(loads(), 0);
    await hide.evaluate((el) => el.remove());
    await nav('Chat').click();
    await failed.waitFor({ state: 'detached', timeout: 5000 });
    // Opened by a key, say: the field keeps the cursor.
    await put(page, '<input id="in-use">');
    await page.locator('#in-use').focus();
    await nav('Library').evaluate((b) => b.click());
    await says(OPEN);
    await page.waitForTimeout(1500);
    assert.equal(loads(), 0);
  });
}
