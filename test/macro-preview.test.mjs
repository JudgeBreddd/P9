// The macro preview's view as the main process keeps it (preview-ipc.mjs; SECURITY.md § Macros S8), asked for by /next's page
// through window.p9.preview, in real Electron against a real daemon. How /next's preview tab and card place, hide and end the view is
// next-live-3's live preview test; the remote path (pv.sock, the third forward, the relay) is test/remote.test.mjs's "Server mode
// macro preview".
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { _electron } from '@playwright/test';
import { daemon, root } from './helpers.mjs';

test('the preview view denies permissions, popups and other origins, opens only http(s) on this machine, and ends with its page', { timeout: 150000 }, async (t) => {
  const site = createServer((req, res) => { res.setHeader('content-type', 'text/html'); res.end(req.url === '/other' ? '<title>Other</title>other' : '<title>Shop</title><a href="/other">Other page</a>'); });
  await new Promise(resolve => site.listen(0, '127.0.0.1', resolve));
  t.after(() => site.close());
  const port = site.address().port, origin = 'http://127.0.0.1:' + port;
  const instance = await daemon(t);
  const dir = await mkdtemp(path.join(os.tmpdir(), 'p9-macro-preview-')), profile = path.join(dir, 'profile');
  const env = { ...process.env, P9_NEXT: '1' }; delete env.ELECTRON_RUN_AS_NODE;
  const app = await _electron.launch({ args: [path.join(root, 'apps/desktop/start.cjs'), '--state', instance.state, '--user-data-dir=' + profile], env, timeout: 20000 });
  const proc = app.process();
  t.after(async () => { await Promise.race([app.close(), new Promise((resolve) => setTimeout(resolve, 15000))]); proc.kill(); await rm(dir, { recursive: true, force: true }); });
  const page = await app.firstWindow();
  const ready = () => page.getByRole('button', { name: 'Settings', exact: true }).first().waitFor({ timeout: 30000 });
  await ready();
  assert.equal(page.url(), 'p9://app/next/index.html');
  // The view as main sees it: its address, whether it shows, and where.
  const view = () => app.evaluate(({ BrowserWindow }, o) => {
    const win = BrowserWindow.getAllWindows()[0], v = win.contentView.children.find(c => c.webContents?.getURL().startsWith(o));
    return v ? { url: v.webContents.getURL(), visible: v.getVisible(), bounds: v.getBounds(), zoom: win.webContents.getZoomFactor() } : null;
  }, origin);
  const until = async (fn, what, ms = 10000) => { for (const end = Date.now() + ms; ; await new Promise(r => setTimeout(r, 100))) { const v = await fn(); if (v) return v; if (Date.now() > end) assert.fail(what); } };
  const inView = js => app.evaluate(({ webContents }, [o, js]) => webContents.getAllWebContents().find(w => w.getURL().startsWith(o)).executeJavaScript(js, true), [origin, js]);
  const ask = p => page.evaluate(p => window.p9.preview(p), p), at = { visible: true, url: origin + '/', x: 40, y: 60, width: 300, height: 200 }, load = { ...at, reload: true };

  await t.test('/next opens the page in a view at the asked place; hidden and shown again', async () => {
    assert.equal((await ask(load)).ok, true);
    const v = await until(async () => { const v = await view(); return v?.visible && v.url === origin + '/' && v; }, 'the page did not load in a shown view');
    assert.deepEqual([v.bounds.x, v.bounds.y, v.bounds.width, v.bounds.height], [40, 60, 300, 200].map(n => Math.round(n * v.zoom)));
    await ask({ visible: false });
    await until(async () => (await view())?.visible === false, 'the view did not hide');
    await ask(at);
    await until(async () => (await view())?.visible, 'the view did not show again');
    // A move or resize of the panel only places the view: the same page, not loaded again.
    await inView('window.__k = 1; 1');
    assert.equal((await ask({ ...at, x: 10, y: 20, width: 500, height: 250 })).ok, true);
    const moved = await until(async () => { const v = await view(); return v?.bounds.width === Math.round(500 * v.zoom) && v; }, 'the view did not move');
    assert.deepEqual([moved.bounds.x, moved.bounds.y, moved.bounds.width, moved.bounds.height], [10, 20, 500, 250].map(n => Math.round(n * moved.zoom)));
    assert.equal(await inView('window.__k'), 1, 'a move loaded the page again');
    await ask(at);
  });

  await t.test('the view denies permissions and popups and stays on its origin', async () => {
    assert.equal(await inView('Notification.requestPermission()'), 'denied', 'a permission request was granted');
    assert.equal(await inView('navigator.permissions.query({ name: "notifications" }).then(p => p.state)'), 'denied', 'a permission check said yes');
    assert.equal(await inView('window.open("/other") === null'), true, 'window.open opened a window');
    await page.waitForTimeout(500);
    assert.equal(await app.evaluate(({ webContents }, o) => webContents.getAllWebContents().filter(w => w.getURL().startsWith(o)).length, origin), 1, 'a popup was made');
    // Another origin (the same server as localhost) is refused; the same origin goes.
    await inView(`location.href = "http://localhost:${port}/other"; 1`);
    await page.waitForTimeout(1000);
    assert.equal((await view())?.url, origin + '/', 'the view navigated to another origin');
    await inView('location.href = "/other"; 1');
    await until(async () => (await view())?.url === origin + '/other', 'a same-origin link did not open');
    await inView('history.back(); 1');
    await until(async () => (await view())?.url === origin + '/', 'back did not go back');
  });

  await t.test('a page that loads by itself leaves the keyboard in the window; Ctrl+3 in it still switches focus', async (k) => {
    const focused = () => app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].webContents.isFocused());
    // Another test file's window on the same display can take the keyboard from the whole window: that says nothing of the page, so try again, and say so when no try had it throughout.
    const away = () => app.evaluate(({ BrowserWindow }) => !BrowserWindow.getAllWindows()[0].isFocused());
    for (let left = 3; ; left--) {
      if (left < 0) return k.skip('another window on this display kept the keyboard');
      await app.evaluate(({ BrowserWindow }) => { const w = BrowserWindow.getAllWindows()[0]; w.focus(); w.webContents.focus(); });
      await until(focused, 'the window did not take the keyboard');
      if (await away()) { await page.waitForTimeout(500); continue; }
      await ask({ ...at, reload: true });
      await until(async () => (await view())?.url === origin + '/', 'the page did not load');
      await page.waitForTimeout(500);
      if (await away()) continue;
      assert.equal(await focused(), true, 'the page took the keyboard'); break;
    }
    await page.evaluate(() => { window.__focus = []; window.p9.onFocus(f => window.__focus.push(f)); });
    await app.evaluate(({ webContents }, o) => { const c = webContents.getAllWebContents().find(w => w.getURL().startsWith(o)); c.focus(); c.sendInputEvent({ type: 'keyDown', keyCode: '3', modifiers: ['control'] }); }, origin);
    await until(() => page.evaluate(() => window.__focus.includes('mission')), 'Ctrl+3 stayed in the page');
    assert.ok(await focused() || await away(), 'the window has the keyboard again');
    await ask(at);
  });

  await t.test('only http(s) on this machine is opened, and only a well-formed ask', async () => {
    for (const url of ['http://example.com/', 'file:///etc/passwd', 'http://user@127.0.0.1:' + port + '/'])
      assert.match(await page.evaluate(u => window.p9.preview({ visible: true, url: u, x: 0, y: 0, width: 10, height: 10 }).then(() => 'opened', e => e.message), url), /preview-url-refused/, url);
    assert.match(await page.evaluate(() => window.p9.preview({ visible: true, url: 'http://localhost/', x: -1, y: 0, width: 10, height: 10 }).then(() => 'opened', e => e.message)), /ipc-sender-refused/);
  });

  await t.test('each open has its own storage; nothing of the last one is left', async () => {
    await ask({ url: null }); await until(async () => !(await view()), 'the view outlived its close');
    await ask(load); await until(view, 'no view');
    await inView('localStorage.setItem("k", "1"); 1');
    await ask({ url: null }); await until(async () => !(await view()), 'the view outlived its close');
    await ask(load); await until(view, 'no view');
    assert.equal(await inView('localStorage.getItem("k")'), null, 'the last open\'s storage was kept');
  });

  await t.test('a page that comes back by itself loads only on the machine it was opened on; the user\'s Reload opens it here', async () => {
    await ask({ url: null }); await until(async () => !(await view()), 'the view outlived its close');
    for (const on of ['test-host', null]) assert.deepEqual(await ask({ ...at, on }), { error: 'preview-moved' }, String(on));
    await page.waitForTimeout(500); assert.equal(await view(), null, 'it loaded');
    assert.deepEqual(await ask(at), { ok: true }, 'a late move of a page that has ended'); await page.waitForTimeout(500); assert.equal(await view(), null, 'the move loaded it');
    assert.equal((await ask({ ...at, on: 'test-host', reload: true })).on, ''); await until(view, 'Reload did not open it');
    await ask({ url: null }); await until(async () => !(await view()), 'the view outlived its close');
    assert.equal((await ask({ ...at, on: '' })).ok, true); await until(view, 'opened here before: it comes back');
    // The same address live here is not another machine's page either.
    assert.deepEqual(await ask({ ...at, on: 'test-host' }), { error: 'preview-moved' }); assert.equal((await ask(at)).ok, true);
  });

  await t.test('a reload of the window ends the view', async () => {
    await page.reload(); await ready();
    await until(async () => !(await view()), 'the view outlived a reload of the window');
  });

  await t.test('a crash of the window\'s page ends the view', async () => {
    await ask(load); await until(view, 'no view');
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].webContents.forcefullyCrashRenderer());
    await until(async () => !(await view()), 'the view outlived the window\'s page');
  });
});
