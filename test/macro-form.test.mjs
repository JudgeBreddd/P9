// U11 Macros PR3, the add/edit form (macro-form.mjs, opened from the macro card's menu), macro keys and macros in Ctrl K.
// Real Electron with the sample data; the daemon is a stand-in (window.__sprint.call) that records every call, so a test
// can say what was sent and that a refused save sent nothing. The store's own checks are test/macros.test.mjs.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { _electron } from '@playwright/test';
import { shellReady, root } from './helpers.mjs';

const BUILD = '00000000-0000-4000-8000-00000000000b', ASK = '00000000-0000-4000-8000-00000000000a', SERVE = '00000000-0000-4000-8000-00000000000c';
const MACROS = [{ id: BUILD, name: 'Build', kind: 'command', command: 'pnpm build', key: 'Ctrl+Shift+B', rev: 'r1', trusted: true },
  { id: ASK, name: 'Review diff', kind: 'prompt', text: 'Review the open diff', rev: 'r2', trusted: true },
  { id: SERVE, name: 'Serve', kind: 'command', command: 'pnpm dev', icon: 'play', setup: true, rev: 'r3', trusted: true }];
const shotAt = async (page, app, name) => { await page.waitForTimeout(400); const png = await app.evaluate(async ({ BrowserWindow }) => (await BrowserWindow.getAllWindows()[0].webContents.capturePage()).toPNG().toString('base64')); if (!process.env.GITHUB_ACTIONS) console.log('P9_SHOT ' + name + ' ' + png); };
const sizeTo = async (app, w, h) => app.evaluate(({ BrowserWindow }, [w, h]) => BrowserWindow.getAllWindows()[0].setContentSize(w, h), [w, h]);

test('U11 PR3: the add/edit form, macro keys and macros in Ctrl K', { timeout: 150000 }, async (t) => {
  const profile = await mkdtemp(path.join(os.tmpdir(), 'p9-macro-form-'));
  const env = { ...process.env, P9_SAMPLE_DATA: '1' }; delete env.ELECTRON_RUN_AS_NODE;
  const app = await _electron.launch({ args: [path.join(root, 'apps/desktop/start.cjs'), '--user-data-dir=' + profile], env, timeout: 15000 });
  t.after(() => app.close());
  const page = await app.firstWindow({ timeout: 15000 });
  const errors = []; page.on('pageerror', e => { errors.push(e.message); console.log('PAGEERROR ' + e.message); });
  await shellReady(page, { timeout: 15000 });
  await page.evaluate(() => window.__setup({ writable: false }));
  await page.addStyleTag({ content: '#toasts,#cards{display:none!important}' });
  await sizeTo(app, 2000, 900);
  const shot = name => shotAt(page, app, name);
  const pane = page.locator('#chats .pane[data-id="s-claude-1"]'), card = pane.locator('> .pcard'), menu = page.locator('.lp-menu.pc-menu');
  const dlg = page.locator('#mfDlg'), err = dlg.locator('.err');
  // The stand-in daemon: every call is kept; lists per project; a save answers the entry as stored, with a new rev.
  await page.evaluate(([list]) => { const c = window.__mf = { calls: [], lists: { 'p-shop': list, 'p-other': [] } }, cwd = document.querySelector('#chats .pane[data-id="s-claude-1"] .chat-folder-readonly')?.firstChild?.textContent;
    window.__sprint.call(async (action, body) => { c.calls.push([action, body]);
      if (action === 'chatFolder') return { status: 200, body: { folder: cwd } };
      if (action === 'macroRuns') return { status: 200, body: { runs: [] } };
      if (action === 'macros') return { status: 200, body: { macros: c.lists[body.id] ?? [], last: null } };
      if (action === 'saveMacro' && c.stale) return { status: 409, body: { error: 'macro-changed' } };
      if (action === 'saveMacro') return { status: 200, body: { macro: { ...body.fields, id: body.macro, rev: 'r9', trusted: true } } };
      if (action === 'deleteMacro') return { status: 200, body: { removed: body.macro } };
      if (action === 'runMacro') return { status: 409, body: { error: 'running' } };
      return { status: 200, body: {} }; }); }, [MACROS]);
  await page.evaluate(() => window.__sprint.projects([{ id: 'p-shop', name: 'Shop', work: { kind: 'p9', folder: '' }, files: [], archived: false }, { id: 'p-other', name: 'Other', work: { kind: 'p9', folder: '' }, files: [], archived: false }]));
  await page.evaluate(() => window.__sprint.set('s-claude-1', { project: 'p-shop', live: true, mruns: [] }));
  await page.evaluate(m => window.__sprint.macros('p-shop', { macros: m, last: null }), MACROS);
  const calls = action => page.evaluate(a => window.__mf.calls.filter(c => c[0] === a).map(c => c[1]), action);
  const clear = () => page.evaluate(() => { window.__mf.calls.length = 0; });
  const openMenu = async () => { if (await menu.count()) return; await card.locator('[data-pc-menu]').click(); await menu.waitFor({ timeout: 5000 }); };
  const addForm = async () => { await openMenu(); await menu.locator('[data-pc-key="add"]').click(); await dlg.waitFor({ state: 'visible', timeout: 5000 }); };
  const capture = async combo => { await dlg.locator('[name=key]').focus(); await page.keyboard.press('Backspace'); await page.keyboard.press(combo); };
  const fill = async (name, body) => { await dlg.locator('[name=name]').fill(name); await dlg.locator('[name=body]').fill(body); };

  await t.test('Add macro opens the form: fields in order, Wait off until Run on chat start, Open preview off until a URL, a click outside keeps it open', async () => {
    await addForm();
    assert.equal(await dlg.locator('h2').innerText(), 'Add macro');
    const order = await dlg.evaluate(d => [...d.querySelectorAll('[name],[data-mf-icon]')].map(x => x.name || 'icon').filter((n, i, a) => a.indexOf(n) === i)); // the icon button opens the icon radios
    assert.deepEqual(order, ['icon', 'name', 'kind', 'key', 'body', 'url', 'setup', 'wait', 'settle', 'stopOnSettle', 'afterTurn', 'openPreview']);
    assert.equal(await dlg.locator('[name=url]').getAttribute('placeholder'), 'http://localhost:5173');
    assert.equal(await dlg.locator('[name=name]').getAttribute('maxlength'), '60');
    assert.equal(await dlg.locator('[data-mf-delete]').isVisible(), false, 'a new macro has Delete');
    assert.equal(await dlg.locator('[name=wait]').isDisabled(), true);
    await dlg.locator('[name=setup]').check();
    assert.equal(await dlg.locator('[name=wait]').isDisabled(), false);
    await dlg.locator('[name=wait]').check(); await dlg.locator('[name=setup]').uncheck();
    assert.deepEqual([await dlg.locator('[name=wait]').isDisabled(), await dlg.locator('[name=wait]').isChecked()], [true, false], 'Wait stayed on without Run on chat start');
    assert.equal(await dlg.locator('[name=openPreview]').isDisabled(), true);
    await dlg.locator('[name=url]').fill('http://localhost:5173');
    assert.equal(await dlg.locator('[name=openPreview]').isDisabled(), false);
    await page.mouse.click(8, 450);
    assert.equal(await dlg.isVisible(), true, 'a click outside closed the form');
    await fill('Test', 'pnpm test'); await dlg.locator('[name=url]').fill('');
    await shot('macro-form-add-dark');
    await page.evaluate(() => { document.getElementById('themeBtn').click(); document.querySelector('[data-theme-pick="daylight"]').click(); });
    await page.locator('[data-theme-pick]').first().waitFor({ state: 'detached', timeout: 3000 }).catch(() => {});
    await shot('macro-form-add-light');
    await page.evaluate(() => { document.getElementById('themeBtn').click(); document.querySelector('[data-theme-pick="event-horizon-prime"]').click(); });
    await dlg.locator('[data-mf-cancel]').click();
    assert.equal(await dlg.isVisible(), false);
  });

  await t.test('clashes are refused at save with the reason, and checking one runs nothing: a registry key, Ctrl S, a composer key, a key taken in the project', async () => {
    await clear(); await addForm(); await fill('Test', 'pnpm test');
    await capture('Control+k');
    assert.equal(await dlg.locator('[name=key]').inputValue(), 'Ctrl+K');
    assert.equal(await page.locator('#palette').evaluate(d => d.open), false, 'the key box let Ctrl K open the palette');
    await dlg.locator('[type=submit]').click();
    assert.match(await err.innerText(), /Command palette/);
    for (const [combo, why] of [['Control+s', /Save/], ['Control+Shift+v', /plain text/], ['Control+Shift+b', /“Build” already uses Ctrl\+Shift\+B/]]) {
      await capture(combo); await dlg.locator('[type=submit]').click();
      assert.match(await err.innerText(), why, combo);
    }
    assert.equal(await page.locator('#palette').evaluate(d => d.open), false, 'a clash check ran the palette');
    assert.deepEqual(await calls('saveMacro'), [], 'a refused key was sent');
    assert.deepEqual(await calls('runMacro'), [], 'a clash check ran Build');
    await shot('macro-form-clash');
    // Backspace clears the box; Tab passes through to the next field.
    await dlg.locator('[name=key]').focus(); await page.keyboard.press('Backspace');
    assert.equal(await dlg.locator('[name=key]').inputValue(), '');
    await page.keyboard.press('Tab');
    assert.equal(await page.evaluate(() => document.activeElement?.name), 'body');
    await dlg.locator('[data-mf-cancel]').click();
  });

  await t.test('role release: a second Run on chat start says before the save that it takes the role from Serve, and the save sends it', async () => {
    await clear(); await addForm(); await fill('Install', 'pnpm install');
    assert.equal(await dlg.locator('[data-mf-roles]').isVisible(), false);
    await dlg.locator('[name=setup]').check();
    assert.match(await dlg.locator('[data-mf-roles]').innerText(), /“Serve” stops running on chat start/);
    await shot('macro-form-role');
    await dlg.locator('[type=submit]').click();
    await dlg.waitFor({ state: 'hidden', timeout: 5000 });
    const [sent] = await calls('saveMacro');
    assert.deepEqual([sent.id, sent.rev, sent.fields], ['p-shop', undefined, { name: 'Install', kind: 'command', command: 'pnpm install', setup: true }]);
    await page.waitForFunction(() => window.__mf.calls.some(c => c[0] === 'macros'), null, { timeout: 5000 });
  });

  await t.test('a prompt macro with a hook or a preview URL is refused inline and sends nothing', async () => {
    await clear(); await addForm();
    await dlg.locator('.mf-seg label:has-text("Prompt")').click(); await fill('Ask', 'Review it');
    assert.match(await dlg.locator('[data-mf-body-label]').innerText(), /Prompt/);
    await dlg.locator('[name=url]').fill('http://localhost:5173'); await dlg.locator('[type=submit]').click();
    assert.match(await err.innerText(), /prompt macro/i);
    await dlg.locator('[name=url]').fill(''); await dlg.locator('[name=settle]').check(); await dlg.locator('[type=submit]').click();
    assert.match(await err.innerText(), /prompt macro/i);
    assert.deepEqual(await calls('saveMacro'), []);
    await dlg.locator('[data-mf-cancel]').click();
  });

  await t.test('the gear opens Build to edit; Save sends its rev and keeps its own key; Delete asks first', async () => {
    await clear(); await page.evaluate(m => window.__sprint.macros('p-shop', { macros: m, last: null }), MACROS);
    await openMenu();
    assert.equal(await menu.locator(`[data-pc-item="${BUILD}"] kbd`).innerText(), 'Ctrl Shift B');
    await menu.locator(`[data-pc-edit="${BUILD}"]`).click();
    await dlg.waitFor({ state: 'visible', timeout: 5000 });
    assert.deepEqual([await dlg.locator('h2').innerText(), await dlg.locator('[name=name]').inputValue(), await dlg.locator('[name=key]').inputValue(), await dlg.locator('[name=body]').inputValue()], ['Edit macro', 'Build', 'Ctrl+Shift+B', 'pnpm build']);
    await dlg.locator('[name=body]').fill('pnpm build --prod');
    await dlg.locator('[type=submit]').click(); await dlg.waitFor({ state: 'hidden', timeout: 5000 });
    const [sent] = await calls('saveMacro');
    assert.deepEqual([sent.macro, sent.rev, sent.fields.key, sent.fields.command], [BUILD, 'r1', 'Ctrl+Shift+B', 'pnpm build --prod']);
    await openMenu(); await menu.locator(`[data-pc-edit="${BUILD}"]`).click(); await dlg.waitFor({ state: 'visible', timeout: 5000 });
    await dlg.locator('[data-mf-delete]').click();
    assert.match(await dlg.locator('[data-mf-ask]').innerText(), /Delete “Build”\?/);
    await shot('macro-form-delete-confirm');
    assert.deepEqual(await calls('deleteMacro'), [], 'Delete went without asking');
    await dlg.locator('[data-mf-keep]').click();
    assert.equal(await dlg.locator('[data-mf-ask]').isVisible(), false);
    await dlg.locator('[data-mf-delete]').click(); await dlg.locator('[data-mf-confirm]').click();
    await dlg.waitFor({ state: 'hidden', timeout: 5000 });
    assert.deepEqual((await calls('deleteMacro')).map(b => [b.id, b.macro]), [['p-shop', BUILD]]);
  });

  await t.test('a stale rev: the save refused as changed says so inline and keeps the form open; opening the menu read the list again', async () => {
    await clear(); await page.evaluate(m => { window.__mf.stale = true; window.__sprint.macros('p-shop', { macros: m, last: null }); }, MACROS);
    await openMenu(); await menu.locator(`[data-pc-edit="${BUILD}"]`).click(); await dlg.waitFor({ state: 'visible', timeout: 5000 });
    await dlg.locator('[type=submit]').click();
    await page.waitForFunction(() => /changed since the form opened/.test(document.querySelector('#mfDlg .err')?.textContent), null, { timeout: 5000 });
    assert.equal(await dlg.isVisible(), true, 'a refused save closed the form');
    await page.waitForFunction(() => window.__mf.calls.some(c => c[0] === 'macros'), null, { timeout: 5000 });
    await dlg.locator('[data-mf-cancel]').click(); await dlg.waitFor({ state: 'hidden', timeout: 5000 });
    await page.evaluate(() => { window.__mf.stale = false; });
  });

  await t.test('a macro key runs only in a chat of its project, like a click with its rev; Ctrl K lists the project\'s macros', async () => {
    await page.evaluate(m => window.__sprint.macros('p-shop', { macros: m, last: null }), MACROS);
    await clear();
    const box = pane.locator('textarea').first();
    await box.focus(); await page.keyboard.press('Control+Shift+B');
    await page.waitForFunction(() => window.__mf.calls.some(c => c[0] === 'runMacro'), null, { timeout: 5000 });
    assert.deepEqual((await calls('runMacro')).map(b => [b.id, b.macro, b.rev, b.trigger]), [['s-claude-1', BUILD, 'r1', 'key']]);
    await box.press('Control+k');
    await page.locator('#palette[open]').waitFor({ timeout: 5000 });
    const rows = await page.locator('#palList li').allInnerTexts();
    assert.ok(rows.some(r => /^Build\s*Ctrl Shift B · Macro/.test(r)) && rows.some(r => /^Review diff/.test(r)) && rows.some(r => /^Serve/.test(r)), JSON.stringify(rows));
    await shot('macro-palette');
    await page.keyboard.press('Escape');
    // Focus outside any chat: the key does nothing.
    await clear(); await page.evaluate(() => document.activeElement?.blur()); await page.keyboard.press('Control+Shift+B');
    // Another project's chat: neither the key nor Ctrl K knows Build.
    await page.evaluate(() => window.__sprint.set('s-claude-1', { project: 'p-other' }));
    await box.focus(); await page.keyboard.press('Control+Shift+B');
    await page.waitForTimeout(300);
    assert.deepEqual(await calls('runMacro'), [], 'the key ran outside a chat of its project');
    await box.press('Control+k'); await page.locator('#palette[open]').waitFor({ timeout: 5000 });
    assert.ok(!(await page.locator('#palList li').allInnerTexts()).some(r => /^Build/.test(r)), 'Ctrl K lists another project\'s macros');
    await page.keyboard.press('Escape');
    await page.evaluate(() => window.__sprint.set('s-claude-1', { project: 'p-shop' }));
  });

  await t.test('phone width: the form fits the window', async () => {
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setMinimumSize(360, 500)); // the desktop's 720 px floor; a phone browser has none
    await sizeTo(app, 420, 860); await page.waitForFunction(() => innerWidth === 420, null, { timeout: 5000 });
    await page.evaluate(m => window.__sprint.macros('p-shop', { macros: m, last: null }), MACROS);
    await card.locator('[data-pc-menu]').click(); await menu.waitFor({ timeout: 5000 });
    await menu.locator(`[data-pc-edit="${SERVE}"]`).click(); await dlg.waitFor({ state: 'visible', timeout: 5000 });
    const box = await dlg.evaluate(d => d.getBoundingClientRect().toJSON());
    assert.ok(box.left >= 0 && box.right <= 420, JSON.stringify(box));
    await shot('macro-form-phone');
    await dlg.locator('[data-mf-cancel]').click();
  });
  assert.deepEqual(errors, []);
});
