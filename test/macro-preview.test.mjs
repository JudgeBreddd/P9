// U11 PR5, the macro preview (preview-panel.mjs, preview-ipc.mjs; SECURITY.md § Macros S8). Real Electron with the sample
// data and a stand-in daemon (window.__sprint.call); the page is a real http server on 127.0.0.1 in this test. The remote
// path (pv.sock, the third forward, the relay) is test/remote.test.mjs's "Server mode macro preview".
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { _electron } from '@playwright/test';
import { shellReady, root } from './helpers.mjs';

const SERVE = '00000000-0000-4000-8000-00000000000c', BUILD = '00000000-0000-4000-8000-00000000000b';
const PAGE = '<!doctype html><title>Shop</title><style>body{font:15px system-ui,sans-serif;margin:0;background:#fbfaf6;color:#1d1d1b}'
  + 'header{padding:14px 18px;background:#1f6f5c;color:#fff;font-weight:600}main{padding:18px;max-width:520px}a{color:#1f6f5c}</style>'
  + '<header>Shop &middot; dev server</header><main><h1>Spring sale</h1><p>Every order ships free this week.</p><p><a href="/other">Other page</a></p></main>';
const sizeTo = async (app, w, h) => app.evaluate(({ BrowserWindow }, [w, h]) => BrowserWindow.getAllWindows()[0].setContentSize(w, h), [w, h]);

test('U11 PR5: Open preview on run opens the Preview panel; the view denies permissions, popups and other origins', { timeout: 150000 }, async (t) => {
  const site = createServer((req, res) => { res.setHeader('content-type', 'text/html'); res.end(req.url === '/other' ? '<title>Other</title>other' : PAGE); });
  await new Promise(resolve => site.listen(0, '127.0.0.1', resolve));
  t.after(() => site.close());
  const port = site.address().port, origin = 'http://127.0.0.1:' + port;
  const profile = await mkdtemp(path.join(os.tmpdir(), 'p9-macro-preview-'));
  let app; // the profile goes even when the launch or the close fails
  t.after(async () => { try { await app?.close(); } finally { await rm(profile, { recursive: true, force: true }); } });
  const env = { ...process.env, P9_SAMPLE_DATA: '1' }; delete env.ELECTRON_RUN_AS_NODE;
  app = await _electron.launch({ args: [path.join(root, 'apps/desktop/start.cjs'), '--user-data-dir=' + profile], env, timeout: 15000 });
  const page = await app.firstWindow({ timeout: 15000 });
  const errors = []; page.on('pageerror', e => { errors.push(e.message); console.log('PAGEERROR ' + e.message); });
  await shellReady(page, { timeout: 15000 });
  await page.evaluate(() => window.__setup({ writable: false }));
  await page.addStyleTag({ content: '#toasts,#cards{display:none!important}' });
  await sizeTo(app, 1600, 900);
  const MACROS = [{ id: SERVE, name: 'Serve', kind: 'command', command: 'pnpm dev', icon: 'play', url: origin + '/', openPreview: true, rev: 'r1', trusted: true },
    { id: BUILD, name: 'Build', kind: 'command', command: 'pnpm build', rev: 'r2', trusted: true }];
  await page.evaluate(() => { const c = window.__pv = { runs: [] };
    window.__sprint.call(async (action, body) => {
      if (action === 'macroRuns') return { status: 200, body: { runs: [] } };
      if (action === 'macros') return { status: 200, body: { macros: c.list, last: c.list[0].id } };
      if (action === 'runMacro') { c.runs.push(body.macro); return { status: 201, body: { run: { id: crypto.randomUUID(), chat: body.id, project: 'p-shop', macro: body.macro, name: 'Serve', command: 'pnpm dev', trigger: body.trigger, state: 'running', started: Date.now(), ended: null } } }; }
      return { status: 200, body: {} }; }); });
  await page.evaluate(m => { window.__pv.list = m; window.__sprint.projects([{ id: 'p-shop', name: 'Shop', work: { kind: 'p9', folder: '' }, files: [], archived: false }]);
    window.__sprint.set('s-claude-1', { project: 'p-shop', live: true, mruns: [] }); window.__sprint.macros('p-shop', { macros: m, last: m[0].id }); }, MACROS);
  const card = page.locator('#chats .pane[data-id="s-claude-1"] > .pcard'), menu = page.locator('.lp-menu.pc-menu');
  // The preview view as main sees it: its address, whether it shows, and where.
  const view = () => app.evaluate(({ BrowserWindow }, o) => {
    const win = BrowserWindow.getAllWindows()[0], v = win.contentView.children.find(c => c.webContents?.getURL().startsWith(o));
    return v ? { url: v.webContents.getURL(), visible: v.getVisible(), bounds: v.getBounds(), zoom: win.webContents.getZoomFactor() } : null;
  }, origin);
  const until = async (fn, what, ms = 10000) => { for (const end = Date.now() + ms; ; await new Promise(r => setTimeout(r, 100))) { const v = await fn(); if (v) return v; if (Date.now() > end) assert.fail(what); } };
  const inView = js => app.evaluate(({ webContents }, [o, js]) => webContents.getAllWebContents().find(w => w.getURL().startsWith(o)).executeJavaScript(js, true), [origin, js]);
  // A shot of the window with the views on it: capturePage takes one web page, so the view's own capture is drawn over the
  // window's at its bounds.
  const shot = async name => {
    await page.waitForTimeout(500);
    const parts = await app.evaluate(async ({ BrowserWindow }) => {
      const win = BrowserWindow.getAllWindows()[0], out = { main: (await win.webContents.capturePage()).toDataURL(), w: win.getContentSize()[0], views: [] };
      for (const v of win.contentView.children) if (v.webContents && v.getVisible() && v.getBounds().width) out.views.push({ b: v.getBounds(), png: (await v.webContents.capturePage()).toDataURL() });
      return out;
    });
    const png = await page.evaluate(async ({ main, w, views }) => {
      const load = src => new Promise(r => { const i = new Image(); i.onload = () => r(i); i.src = src; });
      const m = await load(main), k = m.width / w, c = Object.assign(document.createElement('canvas'), { width: m.width, height: m.height }), g = c.getContext('2d');
      g.drawImage(m, 0, 0);
      for (const v of views) g.drawImage(await load(v.png), v.b.x * k, v.b.y * k, v.b.width * k, v.b.height * k);
      return c.toDataURL('image/png').split(',')[1];
    }, parts);
    if (!process.env.GITHUB_ACTIONS) console.log('P9_SHOT ' + name + ' ' + png);
  };
  const sideOn = () => page.evaluate(() => { const s = document.getElementById('side'); return !s.hidden && s.dataset.slot === 'preview' ? s.querySelector('.stitle').textContent : null; });

  await t.test('Open preview on run: a click on the macro opens the Preview panel with its page', async () => {
    await card.locator('.pc-main').click();
    await until(() => page.evaluate(() => window.__pv.runs.length), 'the run was not asked for');
    assert.equal(await until(sideOn, 'the Preview panel did not open on the run'), 'Preview · Serve');
    const v = await until(async () => { const v = await view(); return v?.visible && v.url === origin + '/' && v; }, 'the page did not load in a shown view');
    const area = await page.evaluate(() => { const r = document.querySelector('#side .pv-area').getBoundingClientRect(); return [r.x, r.y, r.width, r.height].map(Math.round); });
    assert.deepEqual([v.bounds.x, v.bounds.y, v.bounds.width, v.bounds.height], area.map(n => Math.round(n * v.zoom)), 'the view is not over the panel\'s area');
    assert.equal(await page.locator('#side .pv-url').innerText(), origin + '/');
    await shot('macro-preview-dark');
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

  await t.test('only http(s) on this machine is opened, and only from the shell', async () => {
    for (const url of ['http://example.com/', 'file:///etc/passwd', 'http://user@127.0.0.1:' + port + '/'])
      assert.match(await page.evaluate(u => window.p9.preview({ visible: true, url: u, x: 0, y: 0, width: 10, height: 10 }).then(() => 'opened', e => e.message), url), /preview-url-refused/, url);
    assert.match(await page.evaluate(() => window.p9.preview({ visible: true, url: 'http://localhost/', x: -1, y: 0, width: 10, height: 10 }).then(() => 'opened', e => e.message)), /ipc-sender-refused/);
  });

  await t.test('a dialog hides the view; light and phone width; the menu opens it; closing the panel ends the view', async () => {
    await card.locator('[data-pc-menu]').click(); await menu.waitFor({ timeout: 5000 });
    assert.equal(await menu.locator(`[data-pc-preview="${BUILD}"]`).count(), 0, 'a macro with no preview URL has Open preview');
    await menu.locator(`[data-pc-edit="${SERVE}"]`).click();
    await page.locator('#mfDlg').waitFor({ state: 'visible', timeout: 5000 });
    await until(async () => (await view())?.visible === false, 'the view stayed over the open form');
    assert.equal(await page.locator('#mfDlg .mf-sws > p').count(), 0, 'the form still says acting on the switches comes later');
    await page.evaluate(() => document.getElementById('mfDlg').close());
    await until(async () => (await view())?.visible, 'the view did not come back after the form closed');
    await page.evaluate(() => { document.getElementById('themeBtn').click(); document.querySelector('[data-theme-pick="daylight"]').click(); });
    // The Look menu stays open on a pick and reaches over the panel, so the view steps aside until it closes.
    await until(async () => (await view())?.visible === false, 'the view stayed over the open Look menu');
    await page.keyboard.press('Escape');
    await page.locator('#themePop').waitFor({ state: 'hidden', timeout: 3000 });
    await until(async () => (await view())?.visible, 'the view did not come back after the Look menu');
    await shot('macro-preview-light');
    await page.evaluate(() => { document.getElementById('themeBtn').click(); document.querySelector('[data-theme-pick="event-horizon-prime"]').click(); });
    await page.keyboard.press('Escape');
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setMinimumSize(360, 500)); // the desktop's 720 px floor; a phone has none
    await sizeTo(app, 390, 844);
    await page.waitForFunction(() => innerWidth === 390, null, { timeout: 10000 });
    const phone = await until(async () => { const v = await view(), a = await page.evaluate(() => Math.round(document.querySelector('#side .pv-area').getBoundingClientRect().width)); return v?.visible && v.bounds.width === Math.round(a * v.zoom) && v.bounds.x + v.bounds.width <= Math.round(390 * v.zoom) && v; }, 'the view did not follow the panel to phone width');
    assert.ok(phone.bounds.width <= 390, JSON.stringify(phone.bounds));
    await shot('macro-preview-phone');
    await page.locator('#side [data-side-close]').click();
    await until(async () => !(await view()), 'the view outlived the panel');
    await sizeTo(app, 1600, 900);
    await page.waitForFunction(() => innerWidth === 1600, null, { timeout: 10000 });
    // The menu's Open preview opens it without a run.
    const runs = await page.evaluate(() => window.__pv.runs.length);
    await card.locator('[data-pc-menu]').click(); await menu.waitFor({ timeout: 5000 });
    await menu.locator(`[data-pc-preview="${SERVE}"]`).click();
    await until(async () => (await view())?.visible, 'the menu\'s Open preview did not open the page');
    assert.equal(await page.evaluate(() => window.__pv.runs.length), runs, 'Open preview ran the macro');
    assert.deepEqual(errors, []);
    await page.locator('#side [data-side-close]').click();
    await until(async () => !(await view()), 'the view outlived the panel');
  });

  const at = { visible: true, url: origin + '/', x: 0, y: 0, width: 300, height: 300 }, ask = p => page.evaluate(p => window.p9.preview(p), p);
  await t.test('each open has its own storage; nothing of the last one is left', async () => {
    await ask(at); await until(view, 'no view');
    await inView('localStorage.setItem("k", "1"); 1');
    await ask({ url: null }); await until(async () => !(await view()), 'the view outlived its close');
    await ask(at); await until(view, 'no view');
    assert.equal(await inView('localStorage.getItem("k")'), null, 'the last open\'s storage was kept');
  });

  await t.test('a reload of the window ends the view', async () => {
    await page.reload(); await shellReady(page, { timeout: 15000 });
    await until(async () => !(await view()), 'the view outlived a reload of the window');
  });

  await t.test('a crash of the window\'s page ends the view', async () => {
    await ask(at); await until(view, 'no view');
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].webContents.forcefullyCrashRenderer());
    await until(async () => !(await view()), 'the view outlived the window\'s page');
  });
});
