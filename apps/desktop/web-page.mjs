// A web page in a tab of the side panel (SECURITY.md § Web pages) and its IPC, p9:web-page. Its own view: sandboxed, no
// preload, an empty session wiped when it ends, every permission, popup and download refused, https only, and every
// connection through web-proxy.mjs, which refuses this computer and its networks. Only an ask with open loads
// a page, and /next sends one only on the user's click; any other ask places, hides or ends the page that is there.
// What happens in it goes to the window as p9:web-page: { n, url, state, said }. url is where the page really is.
import { app, session, WebContentsView, ipcMain } from 'electron';
import { pageUrl } from '../../packages/protocol/index.mjs';
import { endSession, homeName, webProxy } from './web-proxy.mjs';

const LOADS = ['https:', 'wss:', 'data:', 'blob:'];

export function webPages(outer) {
  let now = null, count = 0; // now: { n, view, s, proxy, home, url, said, opened, failed }
  const close = () => {
    const was = now; now = null;
    if (!was) return;
    outer.window.contentView.removeChildView(was.view);
    was.view.webContents.close();
    endSession(was.s, was.proxy); was.s.clearCache().catch(() => {});
  };
  const tell = (was, what) => { if (was === now) outer.window.webContents.send('p9:web-page', { n: was.n, url: was.url, ...what }); };
  outer.window.webContents.on('did-start-navigation', (d) => { if (d.isMainFrame && !d.isSameDocument) { count++; close(); } });
  outer.window.webContents.on('did-navigate', () => { count++; close(); }); // the old page runs until the new one commits
  outer.window.webContents.on('render-process-gone', () => { count++; close(); });
  outer.window.on('closed', () => { count++; if (now) { now.view.webContents?.close(); endSession(now.s, now.proxy); } now = null; });
  // Without an answer Electron would hand a site the first certificate of this computer's user.
  app.on('select-client-certificate', (event, contents, _url, _list, answer) => { if (contents === now?.view.webContents) { event.preventDefault(); answer(); } });

  const load = async (url) => {
    const n = ++count;
    close();
    const home = new Set(), proxy = await webProxy((host) => home.add(host));
    if (n !== count) { proxy.close(); return null; }
    const s = session.fromPartition('p9-web-' + n); // not persist, and never another open's
    s.setSpellCheckerLanguages([]); // else Chromium fetches a spelling list through the page's proxy, though spellcheck is off
    s.setPermissionRequestHandler((_contents, _permission, answer) => answer(false));
    s.setPermissionCheckHandler(() => false);
    s.setDevicePermissionHandler(() => false);
    s.setUserAgent(s.getUserAgent().split(' ').filter((w) => !w.includes('/') || /^(Mozilla|AppleWebKit|Chrome|Safari)\//.test(w)).join(' ')); // a plain browser's, not P9's name and version
    s.webRequest.onBeforeRequest((d, answer) => { let ok = false; try { ok = LOADS.includes(new URL(d.url).protocol); } catch {} answer({ cancel: !ok }); });
    // Chromium's own way round a proxy for this computer is taken out (<-loopback>); if the proxy is gone, nothing loads.
    await s.setProxy({ proxyRules: 'socks5://127.0.0.1:' + proxy.port, proxyBypassRules: '<-loopback>' });
    if (n !== count) { proxy.close(); return null; }
    const view = new WebContentsView({ webPreferences: { session: s, sandbox: true, contextIsolation: true, nodeIntegration: false, webSecurity: true,
      allowRunningInsecureContent: false, webviewTag: false, disableDialogs: true, spellcheck: false, focusOnNavigation: false } });
    const w = view.webContents, was = now = { n, view, s, proxy, home, url, said: new Set() };
    w.setWebRTCIPHandlingPolicy('disable_non_proxied_udp'); // a call's packets would go round the proxy
    // Each once for a page: one that tries a thousand times must not keep P9's window busy.
    const say = (said) => { if (!was.said.has(said)) { was.said.add(said); tell(was, { said }); } };
    s.on('will-download', (event) => { event.preventDefault(); say('download'); });
    w.setWindowOpenHandler(() => { say('popup'); return { action: 'deny' }; });
    const go = (event) => { if (event.isMainFrame !== false && !pageUrl(event.url)) { event.preventDefault(); say('address'); } };
    w.on('will-navigate', go); w.on('will-redirect', go);
    w.on('will-attach-webview', (event) => event.preventDefault());
    outer.focusKeys(w);
    const at = (url) => { was.url = url; };
    w.on('did-navigate', (_event, url) => { at(url); was.opened = true; was.said.clear(); tell(was, { state: 'open' }); });
    w.on('did-navigate-in-page', (_event, url, main) => { if (main) { at(url); tell(was, {}); } });
    w.on('did-fail-load', (_event, code, _text, url, main) => {
      if (!main || code === -3) return; // -3: another load took its place, or a download was refused
      at(url); view.setVisible(false); was.failed = true;
      let host = ''; try { host = new URL(url).hostname.replace(/^\[|\]$/g, ''); } catch {}
      tell(was, { state: home.has(host) ? 'home' : code <= -200 && code > -300 ? 'certificate' : 'failed' });
    });
    w.on('render-process-gone', () => { view.setVisible(false); was.failed = true; tell(was, { state: 'failed' }); });
    view.setBounds({ x: 0, y: 0, width: 0, height: 0 });
    outer.window.contentView.addChildView(view);
    // did-fail-load says why, but for a first load that was refused: a download, or a redirect to what does not open here.
    w.loadURL(url).catch(() => { if (was === now && !was.opened && !was.failed) { was.failed = true; tell(was, { state: 'failed' }); } });
    return n;
  };
  const whole = (v) => Number.isSafeInteger(v) && v >= 0 && v <= 100000;
  ipcMain.handle('p9:web-page', async (event, ...args) => {
    const [p] = args;
    if (!outer.fromPage(event) || args.length !== 1 || !p || typeof p !== 'object') throw new Error('ipc-sender-refused');
    if (p.open !== undefined) {
      const url = pageUrl(p.open);
      if (!url) return { error: 'address' };
      if (homeName(url.hostname) && !url.hostname.startsWith('[')) return { error: 'home' };
      return { n: await load(url.href) };
    }
    if (p.end) { count++; close(); return {}; }
    if (!now || p.n !== now.n) return {};
    const w = now.view.webContents;
    if (p.go === 'back') { if (w.navigationHistory.canGoBack()) { now.failed = false; w.navigationHistory.goBack(); } return {}; }
    if (!p.visible || now.failed) { now.view.setVisible(false); return {}; }
    if (!['x', 'y', 'width', 'height'].every((k) => whole(p[k]))) throw new Error('ipc-sender-refused');
    const z = outer.window.webContents.getZoomFactor(), px = (v) => Math.round(v * z);
    now.view.setBounds({ x: px(p.x), y: px(p.y), width: px(p.width), height: px(p.height) });
    now.view.setVisible(true);
    return {};
  });
}
