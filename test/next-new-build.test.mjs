// A page left open while P9 updates says so where a part of it is gone, and its Reload comes back to the same view
// (next-new-build-shared.mjs). On a phone and in a desktop-wide browser.
import test from 'node:test';
import assert from 'node:assert/strict';
import { Client } from '../node_modules/.pnpm/node_modules/@modelcontextprotocol/sdk/dist/esm/client/index.js';
import { StdioClientTransport } from '../node_modules/.pnpm/node_modules/@modelcontextprotocol/sdk/dist/esm/client/stdio.js';
import { openPage, PULL, SCREENS } from './next-new-build-shared.mjs';
import { shot } from './next-phone-shared.mjs';

const OPEN = 'P9 was updated. Reload to open this part.';
for (const [screen, size] of SCREENS) {
  test(`/next on a ${screen}, left open over an update, says so when a part of it is gone, and Reload keeps the chat, the PRs asked for, the unsent words and file`, { timeout: 120000 }, async (t) => {
    const { app, page, errors, nav, openChat, box, loads, failed, says, reload } = await openPage(t, size, 'new-build-' + screen);
    await box.fill('half a thought');
    const [chooser] = await Promise.all([page.waitForEvent('filechooser'), page.getByRole('button', { name: 'Attach file' }).first().click()]);
    await chooser.setFiles({ name: 'notes.txt', mimeType: 'text/plain', buffer: Buffer.from('my notes') });
    await page.locator('[data-slot="attach-chip"]').waitFor({ timeout: 10000 });
    await app.update();
    await openChat('Prices');
    await page.getByText('echo:hello prices', { exact: true }).waitFor({ timeout: 15000 });
    if (screen === 'phone') await page.getByRole('button', { name: 'Open threads sidebar' }).click();
    await page.locator('[data-slot="sidebar-footer-github"]').click();
    await says(OPEN);
    await page.waitForTimeout(1500);
    assert.equal(loads(), 0, 'nothing loads until the user presses');
    await shot(page, `new-build-${screen}-says`);
    await reload();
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
    const { app, page, openChat, loads, says, reload } = await openPage(t, size, 'new-build-pull-' + screen);
    await openChat('Prices');
    await page.getByText('echo:hello prices', { exact: true }).waitFor({ timeout: 15000 });
    await page.getByRole('button', { name: 'PRs', exact: true }).click();
    await page.getByText(PULL.title).waitFor({ timeout: 15000 });
    await page.getByText(PULL.title).click();
    await page.getByText('Prices keep their cents:').waitFor({ timeout: 20000 });
    // Settings, on the page of it that was asked for, over the open pull request.
    const settings = async () => {
      if (screen === 'phone') await page.getByRole('button', { name: 'Open threads sidebar' }).click();
      await page.locator('[data-slot="sidebar-footer-settings"]').click();
    };
    await page.locator('[data-slot="dialog-close"]').first().click();
    await settings();
    const git = page.locator('[data-slot="settings-window"]').getByRole('button', { name: 'Git', exact: true });
    await git.waitFor({ timeout: 15000 });
    await app.update();
    await git.click();
    await says(OPEN);
    await reload();
    await page.locator('[data-slot="settings-window"] section[aria-label="Git"]').waitFor({ timeout: 20000 });
    await page.waitForTimeout(1500);
    await shot(page, `new-build-${screen}-settings`);
    assert.equal(loads(), 1);
    // And the project's page.
    await page.locator('[data-slot="dialog-close"]').first().click();
    await app.update();
    await page.getByTitle("Open this project's page").first().click();
    await says(OPEN);
    await reload();
    await page.locator('[data-slot="project-page"]').waitFor({ timeout: 20000 });
    await page.waitForTimeout(1500);
    assert.ok(await page.locator('[data-slot="project-page"]').isVisible(), 'it stays once the chats are in');
    assert.equal(loads(), 2);
  });

  test(`/next on a ${screen}, left open over an update, names a message on its way and a typed answer first`, { timeout: 120000 }, async (t) => {
    const { app, server, page, context, plain, nav, openChat, box, loads, failed, says, reload } = await openPage(t, size, 'new-build-kept-' + screen);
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
    await app.update(true);
    // The message's answer is held, as on a slow line.
    let answer; const held = new Promise((r) => { answer = r; });
    await context.route((url) => url.pathname === `/chat/${plain}/prompt`, async (r) => { await held; await r.continue(); });
    await box.fill('a message on its way');
    await box.press('Enter');
    await nav('Usage').click();
    await says(OPEN + ' A reload loses what is being sent or stopped right now.');
    assert.equal(loads(), 0);
    answer();
    await nav('Chat').click();
    await page.getByText('echo:a message on its way', { exact: true }).waitFor({ timeout: 15000 });
    // An answer typed in an Ask and not sent.
    await openChat('Asker');
    await mine.fill('After the last check');
    await nav('Library').click();
    await says(OPEN + ' A reload loses your answer to an Ask.');
    assert.equal(loads(), 0);
    await shot(page, `new-build-${screen}-loses`);
    await reload();
    await page.locator('[data-page="library"]').waitFor({ timeout: 20000 });
    assert.equal(await nav('Library').getAttribute('aria-current'), 'page');
    assert.equal(loads(), 1);
  });

  test(`/next on a ${screen}: a part that fails on the same build, and one that still fails after Reload, offers Try again and loads nothing`, { timeout: 120000 }, async (t) => {
    const { app, page, context, nav, loads, failed, says } = await openPage(t, size, 'new-build-loop-' + screen);
    const again = async () => {
      await failed.getByText('This part of P9 did not load.').waitFor({ timeout: 15000 });
      await failed.getByRole('button', { name: 'Try again' }).click();
      await page.waitForTimeout(1500);
    };
    const usage = /\/_astro\/(n2-)?usage-page[-.][^/]*\.js$/;
    await context.route(usage, (r) => r.abort());
    await nav('Usage').click();
    await again();
    assert.equal(loads(), 0, 'the same build');
    await app.update();
    await again();
    await says(OPEN);
    // Pressed twice: one load.
    await Promise.all([page.waitForEvent('load', { timeout: 15000 }), failed.getByRole('button', { name: 'Reload' }).evaluate((b) => { b.click(); b.click(); })]);
    await again(); // the new build is here, on the same page, and its part fails too
    assert.equal(await nav('Usage').getAttribute('aria-current'), 'page');
    assert.equal(loads(), 1);
    await context.unroute(usage);
    await failed.getByRole('button', { name: 'Try again' }).click();
    await page.locator('[data-page="usage"]').waitFor({ timeout: 20000 });
  });
}
