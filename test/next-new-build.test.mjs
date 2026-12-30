// A page left open while P9 updates loads the new build by itself and comes back to the same view
// (next-new-build-shared.mjs). On a phone and in a desktop-wide browser.
import test from 'node:test';
import assert from 'node:assert/strict';
import { Client } from '../node_modules/.pnpm/node_modules/@modelcontextprotocol/sdk/dist/esm/client/index.js';
import { StdioClientTransport } from '../node_modules/.pnpm/node_modules/@modelcontextprotocol/sdk/dist/esm/client/stdio.js';
import { openPage, PULL, SCREENS } from './next-new-build-shared.mjs';
import { shot } from './next-phone-shared.mjs';

for (const [screen, size] of SCREENS) {
  test(`/next on a ${screen}, left open over an update, loads the new build once when a part of it is gone: the same chat, the PRs asked for, the unsent words and file`, { timeout: 120000 }, async (t) => {
    const { app, page, errors, nav, openChat, box, loads, failed } = await openPage(t, size, 'new-build-' + screen);
    await box.fill('half a thought');
    const [chooser] = await Promise.all([page.waitForEvent('filechooser'), page.getByRole('button', { name: 'Attach file' }).first().click()]);
    await chooser.setFiles({ name: 'notes.txt', mimeType: 'text/plain', buffer: Buffer.from('my notes') });
    await page.locator('[data-slot="attach-chip"]').waitFor({ timeout: 10000 });
    await page.waitForTimeout(2500); // done typing
    await app.update();
    await openChat('Prices');
    await page.getByText('echo:hello prices', { exact: true }).waitFor({ timeout: 15000 });
    if (screen === 'phone') await page.getByRole('button', { name: 'Open threads sidebar' }).click();
    await page.locator('[data-slot="sidebar-footer-github"]').click();
    await page.waitForEvent('load', { timeout: 15000 }).catch(async (e) => { await shot(page, `new-build-${screen}-red`); throw e; });
    await page.locator('[data-page="github"]').getByText(PULL.title).waitFor({ timeout: 20000 });
    await page.waitForTimeout(1000);
    await shot(page, `new-build-${screen}-back`);
    assert.match(await page.evaluate(() => document.querySelector('script[type="module"][src]').src), /\/n2-/, 'the page is the new build');
    await nav('Chat').click();
    await page.getByText('echo:hello prices', { exact: true }).waitFor({ timeout: 10000 });
    assert.equal(new URL(page.url()).hash, '', 'the address is as before');
    await openChat('Plain');
    await page.getByText('echo:hello plain', { exact: true }).waitFor({ timeout: 15000 });
    assert.equal(await box.inputValue(), 'half a thought');
    await page.locator('[data-slot="attach-chip"]', { hasText: 'notes.txt' }).waitFor({ timeout: 10000 });
    assert.deepEqual([loads(), await failed.count(), errors], [1, 0, []]);
  });

  test(`/next on a ${screen}, left open over an update, comes back to what was open: a pull request in the chat, a page of Settings, a project`, { timeout: 120000 }, async (t) => {
    const { app, page, openChat, loads } = await openPage(t, size, 'new-build-pull-' + screen);
    await openChat('Prices');
    await page.getByText('echo:hello prices', { exact: true }).waitFor({ timeout: 15000 });
    await page.getByRole('button', { name: 'PRs', exact: true }).click();
    await page.getByText(PULL.title).waitFor({ timeout: 15000 });
    await app.update();
    // Its description has code, whose colours this page had not loaded yet.
    await page.getByText(PULL.title).click();
    await page.waitForEvent('load', { timeout: 15000 });
    await page.getByText('Prices keep their cents:').waitFor({ timeout: 20000 });
    await shot(page, `new-build-${screen}-pull`);
    await page.waitForTimeout(1500);
    assert.equal(loads(), 1);
    // The next update, with Settings open: the page of it that was asked for.
    await page.locator('[data-slot="dialog-close"]').first().click();
    if (screen === 'phone') await page.getByRole('button', { name: 'Open threads sidebar' }).click();
    await page.locator('[data-slot="sidebar-footer-settings"]').click();
    const git = page.locator('[data-slot="settings-window"]').getByRole('button', { name: 'Git', exact: true });
    await git.waitFor({ timeout: 15000 });
    await app.update();
    await git.click();
    await page.waitForEvent('load', { timeout: 15000 });
    await page.locator('[data-slot="settings-window"] section[aria-label="Git"]').waitFor({ timeout: 20000 });
    await page.waitForTimeout(1500);
    assert.equal(loads(), 2);
    // And the project's page.
    await page.locator('[data-slot="dialog-close"]').first().click();
    await app.update();
    await page.getByTitle("Open this project's page").first().click();
    await page.waitForEvent('load', { timeout: 15000 });
    await page.locator('[data-slot="project-page"]').waitFor({ timeout: 20000 });
    await page.waitForTimeout(1500);
    assert.ok(await page.locator('[data-slot="project-page"]').isVisible(), 'it stays once the chats are in');
    assert.equal(loads(), 3);
  });

  test(`/next on a ${screen}, left open over an update, does not load by itself while a message is sent or over a typed answer: it says so with Reload`, { timeout: 120000 }, async (t) => {
    const { app, server, page, context, plain, nav, openChat, box, loads, failed } = await openPage(t, size, 'new-build-kept-' + screen);
    await server.desk('/asks/setting', 'POST', { on: true });
    const chat = (await server.desk('/chat', 'POST', { provider: 'claude', title: 'Asker' })).body.conversation;
    await server.desk('/chat/' + chat + '/prompt', 'POST', { text: 'mcp' });
    let entry;
    for (let after = 0, i = 0; !entry && i < 40; i++) {
      const { body } = await server.desk(`/chat/events?after=${after}&wait=2000`);
      after = body.cursor;
      const hit = body.events.find((e) => e.conversation === chat && e.data?.content?.text?.startsWith('mcp:'));
      if (hit) [entry] = JSON.parse(hit.data.content.text.slice(4));
    }
    const client = new Client({ name: 'p9-test', version: '1' });
    await client.connect(new StdioClientTransport({ command: entry.command, args: entry.args, env: Object.fromEntries(entry.env.map(({ name, value }) => [name, value])) }));
    t.after(() => client.close());
    await client.callTool({ name: 'ask_user', arguments: { question: 'Ship tonight?', recommended: 'Wait', options: ['Ship', 'Wait'], ifNoAnswer: 'wait' } });
    await openChat('Asker');
    const mine = page.locator('[data-ask-open]').getByRole('textbox', { name: 'Your answer' }).first();
    await mine.waitFor({ timeout: 20000 });
    await openChat('Plain');
    await page.getByText('echo:hello plain', { exact: true }).waitFor({ timeout: 15000 });
    await app.update();
    // The message's answer is held, as on a slow line.
    let answer; const held = new Promise((r) => { answer = r; });
    await context.route((url) => url.pathname === `/chat/${plain}/prompt`, async (r) => { await held; await r.continue(); });
    await box.fill('a message on its way');
    await box.press('Enter');
    await nav('Usage').click();
    await failed.waitFor({ timeout: 15000 });
    assert.match(await failed.innerText(), /^P9 was updated\. Reload to open this part\. A reload loses what is being sent right now\.\s*Reload$/);
    assert.equal(loads(), 0);
    answer();
    await nav('Chat').click();
    await page.getByText('echo:a message on its way', { exact: true }).waitFor({ timeout: 15000 });
    // An answer typed in an Ask and not sent.
    await openChat('Asker');
    await mine.fill('After the last check');
    await nav('Library').click();
    await failed.waitFor({ timeout: 15000 });
    assert.match(await failed.innerText(), /^P9 was updated\. Reload to open this part\. A reload loses your answer to an Ask\.\s*Reload$/);
    await page.waitForTimeout(1500);
    assert.equal(loads(), 0, 'it stays until the user loads it');
    await shot(page, `new-build-${screen}-says`);
    await failed.getByRole('button', { name: 'Reload' }).click();
    await page.waitForEvent('load', { timeout: 15000 });
    await page.locator('[data-page="library"]').waitFor({ timeout: 20000 });
    assert.equal(await nav('Library').getAttribute('aria-current'), 'page');
    assert.equal(loads(), 1);
  });

  test(`/next on a ${screen}: a part that still fails after the new build came says so and loads nothing again, and neither does a dropped connection on the same build`, { timeout: 120000 }, async (t) => {
    const { app, page, context, nav, loads, failed } = await openPage(t, size, 'new-build-loop-' + screen);
    const says = async () => { await failed.waitFor({ timeout: 15000 }); assert.match(await failed.innerText(), /^This part of P9 did not load\.\s*Try again$/); };
    const usage = /\/_astro\/(n2-)?usage-page[-.][^/]*\.js$/;
    await context.route(usage, (r) => r.abort());
    await nav('Usage').click();
    await says();
    await failed.getByRole('button', { name: 'Try again' }).click();
    await page.waitForTimeout(1500);
    await says();
    assert.equal(loads(), 0, 'the same build: nothing loads again');
    await app.update();
    await failed.getByRole('button', { name: 'Try again' }).click();
    await page.waitForEvent('load', { timeout: 15000 });
    await says(); // the new build is here, on the same page, and its part fails too
    assert.equal(await nav('Usage').getAttribute('aria-current'), 'page');
    await failed.getByRole('button', { name: 'Try again' }).click();
    await page.waitForTimeout(1500);
    await says();
    assert.equal(loads(), 1);
    // The server names a build this tab loaded once before (a version taken back, then given again): only the user loads it.
    await page.evaluate(() => { document.querySelector('script[type="module"][src]').setAttribute('src', '/_astro/older.js'); });
    await failed.getByRole('button', { name: 'Try again' }).click();
    await failed.getByText('P9 was updated. Reload to open this part.', { exact: true }).waitFor({ timeout: 10000 });
    await page.waitForTimeout(1000);
    assert.equal(loads(), 1, 'one load by itself for each new build');
    await context.unroute(usage);
    await failed.getByRole('button', { name: 'Reload' }).click();
    await page.locator('[data-page="usage"]').waitFor({ timeout: 20000 });
  });
}
