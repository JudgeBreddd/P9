import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import os from 'node:os';
import { mkdir } from 'node:fs/promises';
import { chromium } from '@playwright/test';
import { remoteDaemon, enrollDevice, loginDevice, passkeyDevice } from './helpers.mjs';

const evidence = process.env.P9_SCREENSHOTS || path.join(os.tmpdir(), 'p9-phone-terminal-touch');

// A phone-sized touch browser on /next, signed in, on its Terminal tab, with every frame the page sends on a socket
// recorded (the bytes after the 8-byte lease, as text) so a test reads exactly what reached the terminal.
async function phone(t, server, { serviceWorkers = 'allow', open = true } = {}) {
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const device = await passkeyDevice(browser, server, 'phone-terminal-touch', { hasTouch: true, viewport: { width: 390, height: 844 }, serviceWorkers });
  const { page, context } = device;
  await context.addInitScript(() => {
    window.p9sent = [];
    const send = WebSocket.prototype.send;
    WebSocket.prototype.send = function (data) {
      if (data instanceof Uint8Array) window.p9sent.push(new TextDecoder().decode(data.subarray(8)));
      return send.call(this, data);
    };
  });
  const session = await enrollDevice(server, device);
  await context.addCookies([{ name: 'p9s', value: session.token, url: server.origin, httpOnly: true, secure: true, sameSite: 'Strict' }]);
  // ponytail: the dev space runs tests with no network, so Chromium says navigator.onLine is false and /next keeps the
  // terminal closed; say online here rather than change the sandbox (same as the other phone terminal tests).
  await context.addInitScript(() => { Object.defineProperty(navigator, 'onLine', { get: () => true, configurable: true }); });
  await page.goto(server.origin + '/next/');
  await page.evaluate((csrf) => sessionStorage.setItem('p9-csrf', csrf), session.csrf);
  await page.reload();
  const cdp = await context.newCDPSession(page);
  const touch = (type, points) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints: points.map(([x, y], id) => ({ x, y, id })) });
  if (open) await openTerminal(page);
  return { page, cdp, touch, session, context, device };
}
const SCREEN = '[data-slot="dev-terminal-screen"]';
const openTerminal = (page) => page.locator('[data-slot="phone-nav"]').getByRole('button', { name: 'Terminal', exact: true }).click();

const connected = (page) => page.waitForFunction(() => document.querySelector('[data-slot="dev-terminal-state"]')?.textContent === 'Connected', null, { timeout: 20000 });
// The dev space keeps no files: pictures go out in the log as "P9_SHOT <name> <base64>".
const shot = async (page, name, options = {}) => { const png = await page.screenshot(options); if (!process.env.GITHUB_ACTIONS) console.log('P9_SHOT ' + name + ' ' + png.toString('base64')); };
const sent = (page) => page.evaluate(() => window.p9sent.join(''));
// A finger drag on the screen: down at the first point, moves through the rest, up at the last.
async function drag(page, touch, from, to, steps = 12) {
  await touch('touchStart', [from]);
  for (let i = 1; i <= steps; i++) {
    await touch('touchMove', [[from[0] + (to[0] - from[0]) * i / steps, from[1] + (to[1] - from[1]) * i / steps]]);
    await page.waitForTimeout(16);
  }
  await touch('touchEnd', []);
}

test('T1: a touch scroll on the phone terminal never sends NaN or out-of-range bytes (cursor keys in a shell, valid wheel reports when the program wants the mouse)', { timeout: 120000 }, async (t) => {
  await mkdir(evidence, { recursive: true });
  const server = await remoteDaemon(t, {});
  const { page, touch } = await phone(t, server);
  await connected(page);
  await page.click(SCREEN); await page.keyboard.type('seq 1 300'); await page.keyboard.press('Enter');
  await page.waitForFunction(() => document.querySelector('[data-slot="dev-terminal-screen"] .xterm-rows')?.textContent.includes('300'), null, { timeout: 10000 });
  const box = await page.locator(SCREEN).boundingBox();
  const x = box.x + box.width / 2, y0 = box.y + box.height * 0.3, y1 = box.y + box.height * 0.8;
  // 1. No mouse mode (a shell): xterm turns a drag into cursor keys, never a mouse report, never a bad number.
  let mark = (await sent(page)).length;
  await drag(page, touch, [x, y0], [x, y1]);
  await page.waitForTimeout(300);
  const plain = (await sent(page)).slice(mark);
  assert.ok(!/NaN|undefined|Infinity|\0/.test(plain) && /^(\x1b[\[O][AB])*$/.test(plain), 'a drag in a shell sent ' + JSON.stringify(plain));
  // 2. The program asked for mouse reports (Claude Code does; so does tmux with mouse on in a normal window): the scroll
  // is wheel reports, numbers on the screen, nothing else. Raw printf: control mode hands the pane's own output through.
  await page.click(SCREEN); await page.keyboard.type("printf '\\033[?1000h\\033[?1006h'"); await page.keyboard.press('Enter');
  await page.waitForSelector('[data-slot="dev-terminal-screen"] .enable-mouse-events', { timeout: 10000 });
  await page.screenshot({ path: path.join(evidence, 'phone-terminal-before-scroll.png') });
  mark = (await sent(page)).length;
  // Finger down the screen = older lines (the page scrolls up), a few times, so enough distance for several reports.
  for (let i = 0; i < 3; i++) await drag(page, touch, [x, y0], [x, y1]);
  await page.waitForTimeout(500);
  await page.screenshot({ path: path.join(evidence, 'phone-terminal-after-scroll.png') });
  const gesture = (await sent(page)).slice(mark);
  console.log('touch scroll sent ' + JSON.stringify(gesture.slice(0, 120)));
  // Nothing from a scroll gesture is NaN, and every number in a wheel report is a column and row on the screen.
  assert.ok(!/NaN|undefined|Infinity/.test(gesture), 'a touch scroll sent ' + JSON.stringify(gesture));
  const reports = [...gesture.matchAll(/\x1b\[<(\d+);(\d+);(\d+)M/g)];
  assert.ok(reports.length > 0, 'the scroll sent no wheel reports; sent ' + JSON.stringify(gesture));
  const rows = await page.evaluate(() => document.querySelector('[data-slot="dev-terminal-screen"] .xterm-rows').children.length);
  for (const [, button, col, row] of reports) {
    assert.ok(button === '64' || button === '65', 'a scroll sent a non-wheel report ' + button);
    assert.ok(Number(col) >= 1 && Number(col) <= 500 && Number(row) >= 1 && Number(row) <= rows, `wheel report at ${col};${row} is off the screen`);
  }
  assert.equal(gesture.replace(/\x1b\[<\d+;\d+;\d+M/g, ''), '', 'a scroll sent bytes that are not wheel reports: ' + JSON.stringify(gesture));
  // 3. The desktop dock's input is the mouse, which carries real coordinates: a wheel over a known cell goes out untouched
  // (the same createTerminal serves the dock, so this is the check that the dock's mouse reports did not change).
  mark = (await sent(page)).length;
  await page.mouse.move(box.x + 100, box.y + 100);
  await page.mouse.wheel(0, -100);
  await page.waitForFunction((n) => window.p9sent.join('').length > n, mark, { timeout: 5000 });
  const wheel = (await sent(page)).slice(mark);
  const cell = await page.evaluate(() => { const r = document.querySelector('[data-slot="dev-terminal-screen"] .xterm-screen').getBoundingClientRect(), row = document.querySelector('[data-slot="dev-terminal-screen"] .xterm-rows > div').getBoundingClientRect(); return { w: r.width, h: row.height, left: r.left, top: r.top }; });
  const m = /^\x1b\[<64;(\d+);(\d+)M$/.exec(wheel);
  assert.ok(m, 'a mouse wheel sent ' + JSON.stringify(wheel));
  assert.equal(Number(m[2]), Math.floor((box.y + 100 - cell.top) / cell.h) + 1, 'the dock-style wheel report moved to row ' + m[2]);
  assert.ok(Number(m[1]) > 1, 'the dock-style wheel report was not at the pointer column ' + m[1]);
  console.log('PASS T1: a 390x844 touch scroll sent only cursor keys (shell) or ' + reports.length + ' valid wheel reports (mouse mode); a mouse wheel is untouched: ' + JSON.stringify(wheel));
});


// T2: a finger's tap on the terminal puts the focus in xterm's input box, which is what raises a phone's keyboard.
// A test cannot see the operating system's keyboard; it can see the three things that decide it: the tap is a real touch,
// the focus ends in a writable (not readonly) input, and what is typed there reaches the program.
test('T2: a tap on the phone terminal focuses a writable input and typing reaches the program', { timeout: 120000 }, async (t) => {
  await mkdir(evidence, { recursive: true });
  const server = await remoteDaemon(t, {});
  const { page, touch } = await phone(t, server);
  await connected(page);
  await page.evaluate(() => document.activeElement?.blur());
  const focus = () => page.evaluate(() => { const a = document.activeElement; return { tag: a?.tagName, cls: a?.className, readOnly: a?.readOnly, disabled: a?.disabled, inScreen: !!a?.closest('[data-slot="dev-terminal-screen"]') }; });
  assert.equal((await focus()).inScreen, false, 'the focus should start outside the terminal');
  const box = await page.locator(SCREEN).boundingBox();
  // A scroll drag is not a tap: it must not raise the keyboard over the screen being read.
  await drag(page, touch, [box.x + box.width / 2, box.y + box.height * 0.7], [box.x + box.width / 2, box.y + box.height * 0.3]);
  await page.waitForTimeout(300);
  assert.equal((await focus()).inScreen, false, 'a scroll drag raised the keyboard');
  await page.touchscreen.tap(box.x + box.width / 2, box.y + box.height / 2);
  await page.waitForTimeout(300);
  const got = await focus();
  await page.screenshot({ path: path.join(evidence, 'phone-terminal-tap.png') });
  assert.deepEqual({ tag: got.tag, inScreen: got.inScreen, readOnly: got.readOnly, disabled: got.disabled }, { tag: 'TEXTAREA', inScreen: true, readOnly: false, disabled: false }, 'a tap left the focus at ' + JSON.stringify(got));
  const mark = (await sent(page)).length;
  await page.keyboard.type('echo kbd');
  await page.waitForTimeout(300);
  assert.equal((await sent(page)).slice(mark), 'echo kbd', 'what was typed after the tap did not reach the program');
  console.log('PASS T2: a touch tap focused ' + got.tag + ' (' + got.cls + '), writable, and typing reached the program');
});

// Item 4: the phone's Paste is a bracketed paste when the program asked for one (a shell, Claude Code), plain text when not.
test('Item 4: Paste wraps in the bracketed-paste markers only when the program turned them on, and cannot close the bracket early', { timeout: 120000 }, async (t) => {
  await mkdir(evidence, { recursive: true });
  const server = await remoteDaemon(t, {});
  const { page } = await phone(t, server);
  await connected(page);
  const clip = (text) => page.evaluate((value) => { navigator.clipboard.readText = async () => value; }, text);
  const pasted = async (text) => {
    await clip(text);
    const mark = (await sent(page)).length;
    await page.locator('[data-slot="terminal-keys"]').getByRole('button', { name: 'Paste', exact: true }).click();
    // xterm hands a paste to the socket as one frame: wait for it (bounded), not a fixed time.
    await page.waitForFunction((n) => window.p9sent.join('').length > n, mark, { timeout: 5000 });
    return (await sent(page)).slice(mark);
  };
  // What a program does: sets bracketed paste (DEC mode 2004) on or off and keeps the terminal (cat just echoes, so nothing
  // pasted here runs). A shell is no good for "off": its line editor turns the mode back on at every prompt.
  // O184: cat is ended with Ctrl+D (EOF), never Ctrl+C. Typing at machine speed straight after Ctrl+C, under load, once
  // left the shell running "rintf" for "printf" (the page's own record shows the whole line left the page), so the marker
  // never printed and the wait below timed out. The leading explanation, consistent with that, is the interrupt's input
  // flush / line-editor reset eating input queued in the same window; the exact loss point between page and shell is not
  // instrumented. Either way the fix is the same: EOF ends cat with no signal and no flush, and the prompt-at-the-bottom
  // wait is what says the shell is reading again.
  const prompt = () => page.waitForFunction(() => {
    const rows = [...document.querySelectorAll('[data-slot="dev-terminal-screen"] .xterm-rows > div')];
    for (let i = rows.length - 1; i >= 0; i--) { const text = rows[i].textContent; if (text.trim()) return /\$$/.test(text.trim()); }
    return false;
  }, null, { timeout: 10000 });
  const program = async (mode, escape) => {
    if (escape) {
      // Twice: in canonical mode the first Ctrl+D only delivers the paste's last, unterminated line to cat; the second,
      // on an empty line, is the EOF that ends it. (An extra Ctrl+D when nothing is pending is just EOF again.)
      await page.click(SCREEN); await page.keyboard.press('Control+d'); await page.keyboard.press('Control+d');
      await prompt();
    }
    await page.click(SCREEN);
    // PD-1 (c): the mode is on only once the screen has read the printf; a fixed wait may have lost that race in CI (belief
    // from 2 logs, not reproduced: the paste came back whole but plain). The marker is printed after the mode and is not in the typed line (%s), so seeing it means
    // the terminal has the mode.
    await page.keyboard.type("printf '\\033[?2004" + mode + "p9%s\\n' mode-" + mode + "; cat"); await page.keyboard.press('Enter');
    await page.waitForFunction((m) => document.querySelector('[data-slot="dev-terminal-screen"] .xterm-rows')?.textContent.includes('p9mode-' + m), mode, { timeout: 10000 });
  };
  const two = 'first line\nsecond line';
  await program('l');
  assert.equal(await pasted(two), 'first line\rsecond line', 'mode off: plain text, newline as Enter');
  await program('h', true);
  assert.equal(await pasted(two), '\x1b[200~first line\rsecond line\x1b[201~', 'mode on: one bracketed paste');
  const hostile = await pasted('safe\x1b[201~rm -rf /tmp/x');
  assert.equal(hostile, '\x1b[200~saferm -rf /tmp/x\x1b[201~', 'the pasted text closed the bracket early');
  console.log('PASS Item 4: mode off sent ' + JSON.stringify('first line\rsecond line') + '; mode on wrapped it in 200~/201~; an embedded end marker was dropped');
});

test('P13, P14: a press and hold or a double tap opens the terminal text to copy; a closed terminal says so in the warning colour with Refresh', { timeout: 120000 }, async (t) => {
  await mkdir(evidence, { recursive: true });
  const server = await remoteDaemon(t, {});
  const { page, touch } = await phone(t, server);
  await connected(page);
  await page.click(SCREEN); await page.keyboard.type('echo held-c23'); await page.keyboard.press('Enter');
  await page.waitForFunction(() => document.querySelector('[data-slot="dev-terminal-screen"] .xterm-rows')?.textContent.includes('held-c23'), null, { timeout: 10000 });
  // P14: the state line's colour, against /next's warning colour.
  const stateIsWarning = () => page.evaluate(() => { const probe = document.createElement('i'); probe.className = 'text-(--status-amber)'; document.body.append(probe);
    const want = getComputedStyle(probe).color; probe.remove(); return getComputedStyle(document.querySelector('[data-slot="dev-terminal-state"]')).color === want; });
  assert.equal(await stateIsWarning(), false, 'Connected is shown as a warning');
  const box = await page.locator(SCREEN).boundingBox(), at = [box.x + box.width / 2, box.y + box.height / 2];
  const sheet = page.getByRole('dialog', { name: 'Copy from terminal' });
  const sheetText = async () => { await sheet.waitFor({ timeout: 5000 }); assert.match(await sheet.locator('pre').innerText(), /held-c23/); };
  // A press and hold (half a second).
  await touch('touchStart', [at]); await page.waitForTimeout(700); await touch('touchEnd', []);
  await sheetText();
  await shot(page, 'c23-phone-terminal-copy');
  await page.keyboard.press('Escape'); await sheet.waitFor({ state: 'detached' });
  // A double tap.
  for (let i = 0; i < 2; i++) { await touch('touchStart', [at]); await touch('touchEnd', []); await page.waitForTimeout(80); }
  await sheetText();
  await page.keyboard.press('Escape'); await sheet.waitFor({ state: 'detached' });
  // P14: the shell exits, the socket closes: the state says so in the warning colour, with Refresh beside it.
  await page.click(SCREEN); await page.keyboard.type('exit'); await page.keyboard.press('Enter');
  await page.waitForFunction(() => /^Closed/.test(document.querySelector('[data-slot="dev-terminal-state"]')?.textContent), null, { timeout: 10000 });
  assert.equal(await stateIsWarning(), true, 'Closed is not in the warning colour');
  assert.ok(await page.locator('[data-slot="dev-terminal"]').getByRole('button', { name: 'Refresh', exact: true }).isVisible(), 'no Refresh beside Closed');
  await shot(page, 'c23-phone-terminal-off');
  console.log('PASS P13 P14');
});

// O179: the terminal fills its box: whatever the box's height, the band left under the last row is less than one row.
test('O179: the phone terminal leaves no empty band taller than one row under its last line', { timeout: 120000 }, async (t) => {
  const server = await remoteDaemon(t, {});
  const { page } = await phone(t, server, { serviceWorkers: 'block', open: false }); // the service worker would serve the font past page.route
  // O179-FLAKE: CI (2 logs, both at 844) had 45 rows of 17 px in a box that holds 40. JetBrains Mono (font-display swap)
  // was still loading when xterm opened, so xterm measured the fallback font's 15 px rows; the font arrived before the
  // socket opened; fit() on open read the stale 15 px row, asked for 45 rows, and that resize made xterm measure again
  // (17 px) with nothing fitting after it. 844 is the starting size, so no resize event fit it again. Here that order is
  // held every run: the font waits until xterm has opened, the socket's open waits until the font is in.
  let release; const held = new Promise((done) => { release = done; });
  await page.route(/jetbrains-mono/, async (route) => { await held; await route.continue(); });
  await page.reload({ waitUntil: 'domcontentloaded' }); // /next has already loaded the font; routing turns the cache off
  await page.evaluate(() => {
    window.p9open = new Promise((done) => { window.p9opened = done; });
    const set = Object.getOwnPropertyDescriptor(WebSocket.prototype, 'onopen').set;
    Object.defineProperty(WebSocket.prototype, 'onopen', { configurable: true, set(fn) { set.call(this, (event) => window.p9open.then(() => fn.call(this, event))); } });
  });
  await openTerminal(page);
  await page.waitForSelector('[data-slot="dev-terminal-screen"] .xterm-rows > div');
  const lateFont = await page.evaluate(() => !document.fonts.check('13px "JetBrains Mono Variable"'));
  release();
  await page.evaluate(() => document.fonts.load('13px "JetBrains Mono Variable"'));
  await page.evaluate(() => window.p9opened());
  await connected(page);
  const seen = [{ lateFont }];
  for (const height of [844, 700, 611]) { // three heights that do not divide by a row
    await page.setViewportSize({ width: 390, height });
    await page.waitForTimeout(400); // fit() runs on resize; xterm draws on the next frame
    const m = await page.evaluate(() => {
      const screen = document.querySelector('[data-slot="dev-terminal-screen"]'), box = screen.getBoundingClientRect(), pad = parseFloat(getComputedStyle(screen).paddingBottom);
      const rows = document.querySelector('[data-slot="dev-terminal-screen"] .xterm-rows').children, last = rows[rows.length - 1].getBoundingClientRect();
      const row = last.height, drawn = document.querySelector('[data-slot="dev-terminal-screen"] .xterm-screen').getBoundingClientRect();
      return { rows: rows.length, row: +row.toFixed(2), band: +(box.bottom - pad - drawn.bottom).toFixed(2), clipped: +(drawn.bottom - (box.bottom - pad)).toFixed(2) };
    });
    seen.push({ height, ...m });
  }
  console.log('O179 ' + JSON.stringify(seen));
  assert.ok(lateFont, 'the font was already loaded when the socket opened, so the late swap was not tested');
  for (const m of seen.slice(1)) {
    assert.ok(m.band < m.row, 'the band under the last row is less than one row: ' + JSON.stringify(m));
    assert.ok(m.clipped <= 0.5, 'no row is cut off at the bottom: ' + JSON.stringify(m));
  }
});

test('the terminal of a reopened phone opens with the kept token; one with none left signs in; a page from before the update says to open P9 again', { timeout: 240000 }, async (t) => {
  const server = await remoteDaemon(t, {}), { page, context, session } = await phone(t, server, { open: false });
  const state = page.locator('[data-slot="dev-terminal-state"]');
  // Reopened: the tab's own copy is gone, the one kept at sign-in is there. Opening asks for no more than it did.
  const asked = [];
  page.on('request', (r) => { if (r.url().endsWith('/terminals')) asked.push(r.method()); });
  page.on('websocket', () => asked.push('socket'));
  await page.evaluate((token) => { sessionStorage.clear(); localStorage.setItem('p9-csrf', JSON.stringify({ token, at: Date.now() })); }, session.csrf);
  await page.reload(); await openTerminal(page); await connected(page);
  assert.deepEqual(asked.sort(), ['GET', 'GET', 'POST', 'socket']); // the second list is the picker's
  // A page of the build before: its socket and its list go out with the cookie alone.
  const old = await context.newPage();
  await old.addInitScript(() => {
    const Real = WebSocket; window.WebSocket = class extends Real { constructor(url) { super(url); } };
    const real = window.fetch; window.fetch = (url, o) => { if (o?.method === 'GET' && String(url).endsWith('/terminals') && window.updated) delete o.headers['x-p9-csrf']; return real(url, o); };
  });
  await old.setViewportSize({ width: 390, height: 844 });
  await old.goto(server.origin + '/next/'); await openTerminal(old);
  await old.getByText('Closed: press Refresh to reconnect').waitFor({ timeout: 90000 }); // a refused socket may be tried again for a minute first
  await old.evaluate(() => { window.updated = true; });
  await old.getByRole('button', { name: 'Refresh', exact: true }).click();
  await old.getByText('P9 was updated: close and open it again').waitFor({ timeout: 15000 });
  assert.equal(new URL(old.url()).pathname, '/next/', 'it is still signed in');
  await shot(old, 'terminal-older-page');
  await old.close();
  // No token anywhere: the sign-in page.
  await page.evaluate(() => { sessionStorage.clear(); localStorage.removeItem('p9-csrf'); });
  await page.reload();
  await page.waitForURL('**/login*', { timeout: 15000 });
  await state.waitFor({ state: 'detached' });
});

test('a tab left open over a sign-in in another tab of the same browser still opens its terminal, before and after a reload', { timeout: 120000 }, async (t) => {
  const server = await remoteDaemon(t, {}), { page, context, device } = await phone(t, server, { open: false });
  const other = await context.newPage(); await other.goto(server.origin + '/login');
  const again = await loginDevice(server, device);
  assert.equal(again.result.status, 200, again.result.text);
  // As the login page leaves it: one cookie and one kept token for all tabs, this tab's own copy the older one.
  const older = await page.evaluate(() => sessionStorage.getItem('p9-csrf'));
  assert.ok(older && older !== again.csrf);
  // The cookie and the token come as two steps here, the cookie first: no request with the older token may meet it in between.
  await page.route('**/*', (route) => (route.request().headers()['x-p9-csrf'] === older ? route.abort() : route.fallback()));
  await context.addCookies([{ name: 'p9s', value: again.token, url: server.origin, httpOnly: true, secure: true, sameSite: 'Strict' }]);
  await other.evaluate((token) => localStorage.setItem('p9-csrf', JSON.stringify({ token, at: Date.now() })), again.csrf);
  await openTerminal(page); await connected(page);
  await page.reload(); await openTerminal(page); await connected(page);
});
