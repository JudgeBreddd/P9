// F10 (0.1.9): one command registry (apps/web/src/commands.mjs). The palette's rows and the shell's shortcuts are one list:
// a row shows its key, the key runs the row's own run(), and a row whose when() fails is neither listed nor run by its key.
// First the module alone, then real Electron with the real daemon and the fake agent.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import os from 'node:os';
import path from 'node:path';
import { _electron } from '@playwright/test';
import { daemon, http, authenticated, root } from './helpers.mjs';
import { commands } from '../apps/web/src/commands.mjs';

const ev = (code, key, mods = {}) => ({ code, key, ctrlKey: false, altKey: false, shiftKey: false, metaKey: false, ...mods, prevented: 0, preventDefault() { this.prevented++; } });

test('Commands: rows show their hint, skip palette:false and a failing when(); a key runs its row\'s run() with the event', () => {
  const ran = [], cmds = commands(); let allowed = false;
  const one = e => ran.push('one:' + !!e), two = () => ran.push('two'), hidden = () => ran.push('hidden');
  cmds.add(['First thing', one, { hint: 'Ctrl 1', key: e => e.ctrlKey && e.code === 'Digit1' }],
    ['Second thing', two, { hint: 'Ctrl 2', key: e => e.ctrlKey && e.code === 'Digit2', when: () => allowed }],
    ['Hidden', hidden, { key: e => e.ctrlKey && e.key === 'k', palette: false }], ['No key', () => ran.push('nokey')]);
  assert.deepEqual(cmds.rows('').map(r => [r[0], r[3]]), [['First thing', 'Ctrl 1'], ['No key', undefined]]);
  assert.equal(cmds.rows('first')[0][1], one, 'the row runs the same function as the key');
  assert.deepEqual(cmds.rows('thing').map(r => r[0]), ['First thing']);
  const e1 = ev('Digit1', '1', { ctrlKey: true, shiftKey: true });
  assert.equal(cmds.key(e1), true, 'the entry\'s own condition decides; extra modifiers are its business'); assert.equal(e1.prevented, 1);
  const e2 = ev('Digit2', '2', { ctrlKey: true });
  assert.equal(cmds.key(e2), false, 'when() fails: the key does nothing'); assert.equal(e2.prevented, 0, 'and leaves the key to the page');
  allowed = true;
  assert.equal(cmds.key(ev('Digit2', '2', { ctrlKey: true })), true);
  assert.deepEqual(cmds.rows('second').map(r => r[0]), ['Second thing']);
  assert.equal(cmds.key(ev('KeyK', 'k', { ctrlKey: true })), true, 'a palette:false entry still has its key');
  assert.equal(cmds.key(ev('KeyX', 'x', { ctrlKey: true })), false);
  cmds.rows('first')[0][1]();
  assert.deepEqual(ran, ['one:true', 'two', 'hidden', 'one:false'], 'a key passes its event; a row passes none');
});

const call = (instance, route, method = 'GET', body) => http({ socketPath: instance.credentials.socketPath, route, method,
  headers: { ...authenticated(instance.credentials), ...(body === undefined ? {} : { 'content-type': 'application/json', 'x-p9-op': randomUUID() }) },
  body: body === undefined ? undefined : JSON.stringify(body) }).then((r) => ({ status: r.status, ...JSON.parse(r.text) }));
const until = async (check, what, ms = 10000) => {
  for (const end = Date.now() + ms; Date.now() < end; await new Promise((resolve) => setTimeout(resolve, 150))) if (await check()) return;
  assert.fail('timed out: ' + (typeof what === 'function' ? what() : what));
};

test('Commands in the window: Ctrl K rows show their keys; each key and its row do the same thing; when() hides a row and its key', { timeout: 120000 }, async (t) => {
  const instance = await daemon(t, undefined, false, async () => ({ args: ['--acp-override', path.join(root, 'test/fake-acp-agent.mjs')] }));
  const made = await call(instance, '/chat', 'POST', { provider: 'claude' });
  assert.equal(made.status, 201, JSON.stringify(made));
  const env = { ...process.env }; delete env.ELECTRON_RUN_AS_NODE;
  const profile = path.join(await mkdtemp(path.join(os.tmpdir(), 'p9-commands-')), 'profile');
  const app = await _electron.launch({ args: [path.join(root, 'apps/desktop/start.cjs'), '--state', instance.state, '--user-data-dir=' + profile], env, chromiumSandbox: true, timeout: 20000 });
  const proc = app.process();
  t.after(async () => { await Promise.race([app.close(), new Promise((resolve) => setTimeout(resolve, 15000))]); proc.kill(); });
  const page = await app.firstWindow(), errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.setViewportSize({ width: 1400, height: 900 }).catch(() => {});
  await page.locator('#dataNote', { hasText: 'Chat live' }).waitFor({ timeout: 20000 });
  const openRow = () => page.locator('#navList .row[data-chat][aria-current="true"]').getAttribute('data-chat');
  await page.locator(`#navList .row[data-chat="${made.conversation}"]`).click();

  const palOpen = () => page.evaluate(() => document.querySelector('#palette').open);
  await page.keyboard.press('Meta+k'); await until(palOpen, 'Cmd K opens the palette');
  await page.keyboard.press('Escape'); await until(async () => !await palOpen(), 'Escape closes it');
  const rows = async () => { if (!await palOpen()) await page.keyboard.press('Control+k'); await until(palOpen, 'the palette opens');
    return page.evaluate(() => Object.fromEntries([...document.querySelectorAll('#palList li[data-i]')].map(li => [li.childNodes[1]?.textContent ?? li.textContent, li.querySelector('small')?.textContent ?? '']))); };
  const pick = async (label) => { await rows(); await page.fill('#palIn', label); await page.locator('#palList li[data-i]', { hasText: label }).first().click(); await until(async () => !await palOpen(), 'the palette closes'); };
  const zoom = () => app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].webContents.getZoomFactor());
  // O278: the zoom last seen is printed, so a lost key and a double step read differently.
  const zoomIs = (z, what) => { let seen; return until(async () => Math.abs((seen = await zoom()) - z) < 0.001, () => what + ': zoom ' + z + ' (saw ' + seen + ')'); };
  const collapsed = () => page.evaluate(() => localStorage.getItem('p9-panel-collapsed') === '1');
  const focusOn = (f) => page.evaluate((f) => document.querySelector(`.fpane[data-focus="${f}"]`)?.classList.contains('on'), f);

  // Each row shows its first key; the palette's own key and a row whose when() fails (one chat: no previous chat) are not listed.
  const shown = await rows();
  for (const [label, key] of [['Chat Focus', 'Ctrl 1'], ['Dev Focus', 'Ctrl 2'], ['Mission Control', 'Ctrl 3'], ['Toggle terminal', 'Ctrl `'], ['Notification Center', 'Ctrl Shift N'], ['Collapse the panel', 'Ctrl B'], ['Zoom in', 'Ctrl ='], ['Zoom out', 'Ctrl -'], ['Reset zoom', 'Ctrl 0']])
    assert.equal(shown[label], key, label + ' shows ' + key + ' (rows: ' + JSON.stringify(shown) + ')');
  assert.equal(shown.Usage, '', 'a row with no key shows none');
  if (!process.env.GITHUB_ACTIONS) { await page.waitForTimeout(300); console.log('P9_SHOT f10-palette ' + (await page.screenshot({ type: 'png' })).toString('base64')); }
  assert.equal('Command palette' in shown, false); assert.equal('Previous chat' in shown, false);
  await page.keyboard.press('Control+k'); await until(async () => !await palOpen(), 'Ctrl K closes the palette again');
  // #605 r1 #5: with a second chat opened, Previous chat is offered, and Ctrl Tab / Ctrl Shift Tab go between the two.
  const second = await call(instance, '/chat', 'POST', { provider: 'claude' }); // made now: the window opens the newest at launch
  assert.equal(second.status, 201, JSON.stringify(second));
  await page.locator(`#navList .row[data-chat="${second.conversation}"]`).click();
  await page.locator(`#navList .row[data-chat="${made.conversation}"]`).click();
  await until(async () => await openRow() === made.conversation, 'the first chat is open');
  await page.keyboard.press('Control+Tab'); await until(async () => await openRow() === second.conversation, 'Ctrl Tab goes to the chat open before');
  await page.keyboard.press('Control+Shift+Tab'); await until(async () => await openRow() === made.conversation, 'Ctrl Shift Tab goes back too');
  assert.equal((await rows())['Previous chat'], 'Ctrl Tab', 'its row is listed now, with its key');
  await page.keyboard.press('Escape'); await until(async () => !await palOpen(), 'Escape closes it');

  // #605 round 1: each key keeps main's own condition. Extra modifiers main let through still work.
  await page.keyboard.press('Control+Shift+K'); await until(palOpen, 'Ctrl Shift K opens the palette, as on main');
  await page.keyboard.press('Escape'); await until(async () => !await palOpen(), 'Escape closes it');
  const dockShown = () => page.evaluate(() => !document.querySelector('#dock').hidden), was = await dockShown();
  await page.keyboard.press('Control+Shift+Backquote'); await until(async () => await dockShown() !== was, 'Ctrl Shift ` toggles the terminal, as on main');
  await page.keyboard.press('Control+Backquote'); await until(async () => await dockShown() === was, 'Ctrl ` toggles it back');
  await page.evaluate(() => document.activeElement?.blur());

  // Zoom: the keys and the rows set the same zoom (the old listener's steps: 0.1, 0.5 to 3, Ctrl 0 back to 1).
  await page.keyboard.press('Control+Equal'); await zoomIs(1.1, 'Ctrl =');
  await page.keyboard.press('Control+Shift+Equal'); await zoomIs(1.2, 'Ctrl Shift =');
  await page.keyboard.press('Control+Minus'); await zoomIs(1.1, 'Ctrl -');
  await page.keyboard.press('Control+Shift+Minus'); await zoomIs(1, 'Ctrl Shift -, as on main');
  await page.keyboard.press('Control+Minus'); await zoomIs(0.9, 'Ctrl -');
  await page.keyboard.press('Control+Digit0'); await zoomIs(1, 'Ctrl 0');
  await pick('Zoom in'); await zoomIs(1.1, 'the Zoom in row');
  await pick('Reset zoom'); await zoomIs(1, 'the Reset zoom row');
  // O312: keys pressed faster than the save comes back each take a step (each built on the last saved zoom before).
  // Sent in one go, so none waits for the save before it (key presses one by one are slower than the save).
  await page.evaluate(() => { for (let i = 0; i < 3; i += 1) document.body.dispatchEvent(new KeyboardEvent('keydown', { code: 'Equal', key: '=', ctrlKey: true, bubbles: true, cancelable: true })); });
  await zoomIs(1.3, 'three quick Ctrl = presses');
  await page.keyboard.press('Control+Digit0'); await zoomIs(1, 'Ctrl 0 after them');

  // Ctrl B and its row are one toggle; Ctrl Shift N and its row open and close the Notification Center.
  assert.equal(await collapsed(), false);
  await page.evaluate(() => document.activeElement?.blur()); // Ctrl B is the editor's bold inside a text box
  await page.keyboard.press('Control+b'); await until(collapsed, 'Ctrl B collapses the panel');
  await pick('Collapse the panel'); await until(async () => !await collapsed(), 'the row opens it again');
  const center = () => page.evaluate(() => document.querySelector('#mdl').open);
  await page.keyboard.press('Control+Shift+N'); await until(center, 'Ctrl Shift N opens the Notification Center');
  await page.keyboard.press('Control+Shift+N'); await until(async () => !await center(), 'and closes it');
  await pick('Notification Center'); await until(center, 'the row opens it');
  await page.keyboard.press('Control+Shift+N'); await until(async () => !await center(), 'its key closes what the row opened');
  // Ctrl Shift N is the physical N key (main's e.code), whatever letter the layout types there.
  await page.evaluate(() => dispatchEvent(new KeyboardEvent('keydown', { code: 'KeyN', key: 'J', ctrlKey: true, shiftKey: true, bubbles: true })));
  await until(center, 'Ctrl Shift N where the layout types J');
  // The row only opens: picked over an open center, the center stays (main); only the key toggles.
  await pick('Notification Center'); await page.waitForTimeout(300);
  assert.equal(await center(), true, 'the Notification Center row leaves an open center open');
  await page.keyboard.press('Control+Shift+N'); await until(async () => !await center(), 'its key closes it');

  // Focus keys and rows; in Dev focus the panel's Ctrl B is off (when), so neither its row nor its key acts.
  await page.keyboard.press('Control+2'); await until(() => focusOn('dev'), 'Ctrl 2 goes to Dev');
  assert.equal('Collapse the panel' in await rows(), false, 'Dev focus: no Collapse the panel row');
  await page.keyboard.press('Escape'); await until(async () => !await palOpen(), 'Escape closes the palette');
  await page.keyboard.press('Control+b'); await page.waitForTimeout(300);
  assert.equal(await collapsed(), false, 'Dev focus: Ctrl B leaves the panel alone');
  await pick('Chat Focus'); await until(() => focusOn('chat'), 'the Chat Focus row goes back');
  await page.keyboard.press('Alt+2'); await until(() => focusOn('dev'), 'Alt 2 goes to Dev too');
  // Windows sends AltGr as Ctrl+Alt: AltGr+1 types a character (~ on a Hungarian layout), so it is left to the page.
  const altGr = await page.evaluate(() => { const e = new KeyboardEvent('keydown', { code: 'Digit1', key: '~', ctrlKey: true, altKey: true, bubbles: true, cancelable: true }); document.body.dispatchEvent(e); return e.defaultPrevented; });
  assert.equal(altGr, false, 'Ctrl+Alt+1 (AltGr) was consumed');
  assert.equal(await focusOn('dev'), true, 'Ctrl+Alt+1 (AltGr) left Dev Focus');
  await page.keyboard.press('Control+1'); await until(() => focusOn('chat'), 'Ctrl 1 back to Chat');
  // #605 r1 #4: Mission off in Settings: no Mission rows, and Ctrl 3, which can't switch, is left to the page (not consumed).
  await page.click('#setBtn'); await page.locator('#setDlg[open]').waitFor();
  await page.click('[data-set-page="Mission Control"]'); await page.uncheck('#setF-mission');
  await page.keyboard.press('Escape'); await page.locator('#setDlg').waitFor({ state: 'hidden', timeout: 5000 });
  // O278: the save is an IPC round trip; its Mission button hides once it lands (CI read the palette before it did).
  await until(() => page.evaluate(() => document.querySelector('[data-focus-btn="mission"]').hidden), 'Mission off is saved');
  const off = await rows();
  assert.deepEqual([off['Mission Control'], off['Refresh Mission'], off['Dev Focus']], [undefined, undefined, 'Ctrl 2'], 'Mission off: rows ' + JSON.stringify(off));
  await page.keyboard.press('Escape'); await until(async () => !await palOpen(), 'Escape closes it');
  const taken = () => page.evaluate(() => { const e = new KeyboardEvent('keydown', { code: 'Digit3', key: '3', ctrlKey: true, bubbles: true, cancelable: true }); document.body.dispatchEvent(e); return e.defaultPrevented; });
  assert.equal(await taken(), false, 'Ctrl 3 was consumed with Mission off');
  assert.equal(await focusOn('chat'), true, 'Ctrl 3 left Chat Focus');
  assert.deepEqual(errors, []);
  console.log('PASS commands: palette rows show their keys; keys and rows run the same; when() hides both');
});
