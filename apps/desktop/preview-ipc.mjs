// U11 macro preview (SECURITY.md § Macros S8, S9): the view of the preview's tab or card and its IPC, p9:preview. Sandboxed:
// no preload, every permission, popup and download denied, and the page held to the origin it was
// opened on. Only http(s) on this machine loads (previewUrl). On a remote P9 the page is the server's: the open's own session
// gets a SOCKS5 proxy (preview-sock.mjs previewProxy) that carries its loopback connections over the tunnel's pv.sock
// forward (remote.mjs), so the view loads the opened address unchanged and nothing else on this computer goes through it.
// The page is then another machine's, so one no macro names also gets nothing of this computer's networks: its other hosts
// go through the web tab's check (web-proxy.mjs goOut). A macro's page still loads them straight.
// Each open, a new address or a Reload, owns its view, a fresh non-persist partition, its proxy and one cancel signal; a close
// fires the signal and ends all of them, even while the open still waits on the server: storage cleared, its service workers
// stopped, then every carried connection cut. A reload or crash of the window's page, or a machine switch (main.mjs, outer.closePreview), closes
// it too.
import { session, WebContentsView, ipcMain } from 'electron';
import { previewUrl } from '../../packages/protocol/index.mjs';
import { health } from '../../scripts/teh.mjs';
import { forwardPath } from './remote.mjs';
import { askPreview, previewProxy } from '../server/preview-sock.mjs';
import { endSession, goOut } from './web-proxy.mjs';

// A macro's page: every host straight, except loopback (<-loopback> drops Chromium's own loopback bypass), which goes to the proxy;
// link-local stays straight.
const BYPASS = '*,<-loopback>,169.254.0.0/16,fe80::/10';

export function previewIpc(outer) {
  // asked: the address the shell last opened; origin: what the view is held to; proxy: the remote page's (previewProxy);
  // cancel: the open's signal, aborted by its close.
  // shut: one more on each close from outside (the panel, the window's page, a machine switch), so an ask made before it
  // and still in line is dropped, not opened after it.
  let view = null, asked = null, origin = null, proxy = null, loaded = null, tries = 0, s = null, n = 0, cancel = null, shut = 0, straight = false;
  const close = () => {
    cancel?.abort(); cancel = null;
    if (view) { outer.window.contentView.removeChildView(view); view.webContents.close(); }
    if (s) endSession(s, proxy); else proxy?.close(); // ponytail: a partition is never reused, but Electron keeps its session object for the run
    view = null; asked = null; origin = null; loaded = null; s = null; proxy = null;
  };
  const shutAll = outer.closePreview = () => { shut++; close(); };
  outer.window.webContents.on('did-start-navigation', (d) => { if (d.isMainFrame && !d.isSameDocument) shutAll(); });
  outer.window.webContents.on('did-navigate', shutAll); // the old page runs until the new one commits; an open it asked for meanwhile goes too
  outer.window.webContents.on('render-process-gone', shutAll);
  const makeView = () => {
    s = session.fromPartition('p9-preview-' + (++n)); // not persist, and never another open's
    s.setPermissionRequestHandler((_contents, _permission, callback) => callback(false));
    s.setPermissionCheckHandler(() => false);
    s.on('will-download', (event) => event.preventDefault());
    const v = view = new WebContentsView({ webPreferences: { session: s, sandbox: true, contextIsolation: true, nodeIntegration: false, webSecurity: true,
      allowRunningInsecureContent: false, webviewTag: false,
      focusOnNavigation: false } }); // a page that loads by itself leaves the keyboard where it is
    const stay = (event, url) => { try { if (new URL(url).origin === origin) return; } catch {} event.preventDefault(); };
    view.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    view.webContents.on('will-navigate', (event) => stay(event, event.url));
    view.webContents.on('will-redirect', (event) => { if (event.isMainFrame) stay(event, event.url); });
    view.webContents.on('will-attach-webview', (event) => event.preventDefault());
    outer.focusKeys(view.webContents);
    // Open preview on run opens it as the command starts, often before its server listens: refused or empty, the page is
    // asked again each second for 30 s. On a remote, nothing listening there yet is the proxy's refusal (-120).
    view.webContents.on('did-fail-load', (_event, code, _text, url, main) => {
      if (main && [-100, -101, -102, -120, -324].includes(code) && tries++ < 30) setTimeout(() => { if (view === v && url === loaded) v.webContents.loadURL(url).catch(() => {}); }, 1000);
    });
    view.setBounds({ x: 0, y: 0, width: 0, height: 0 });
    outer.window.contentView.addChildView(view);
    return view;
  };
  // On a remote P9, the proxy that carries the opened address from this open's session (null on this computer). The proxy
  // cannot ask for a password, so it checks the connecting socket's OS user, which only Linux shows (/proc/net/tcp);
  // elsewhere a remote page is not opened. Windows also has no pv.sock forward (remote.mjs).
  const proxyFor = async (at, signal, macro) => {
    if (!outer.serverHost) return null;
    if (process.platform !== 'linux') throw new Error('preview-remote-os');
    const state = outer.state, socket = forwardPath(state, 'pv');
    const answer = await askPreview(socket, at.host, at.port, signal).catch(() => null);
    signal.throwIfAborted();
    if (answer === 'refused') throw new Error('preview-port-refused');
    // No answer: a server from before the preview has no pv.sock (its forward closes at once), or the tunnel is gone.
    if (!answer) throw new Error(await health(state, 5000).then((h) => h.status === 'ok', () => false) ? 'server-old' : 'daemon-unavailable');
    signal.throwIfAborted();
    return previewProxy(socket, at.host, at.port, undefined, macro ? null : goOut);
  };
  // One ask at a time: a resize landing while an open still waits on the tunnel must not start a second open or load
  // twice. A close skips the line: it fires the waiting open's signal at once.
  let queue = Promise.resolve();
  ipcMain.handle('p9:preview', (event, ...args) => {
    const [p] = args, whole = (v) => Number.isSafeInteger(v) && v >= 0 && v <= 100000;
    // From the page the window shows (fromPage): /next.
    if (!outer.fromPage(event)
        || args.length !== 1 || !p || typeof p !== 'object'
        || !(p.url === null || (typeof p.visible === 'boolean' && (!p.visible || (typeof p.url === 'string' && ['x', 'y', 'width', 'height'].every((k) => whole(p[k]))))))) throw new Error('ipc-sender-refused');
    if (p.url === null) { shutAll(); return { ok: true }; }
    const mine = shut;
    return (queue = queue.catch(() => {}).then(() => (mine === shut ? preview(p) : { ok: true })));
  });
  const preview = async (p) => {
    if (!p.visible) { view?.setVisible(false); return { ok: true }; }
    const at = previewUrl(p.url);
    if (!at) throw new Error('preview-url-refused');
    const macro = p.macro === true, here = outer.serverHost ?? '';
    // A move or resize only places the view; a new address or Reload asks again (on a remote, through the tunnel) and loads.
    const live = !!view && p.url === asked && macro === straight;
    // reload: the user's own click. Without it a page loads, or shows the live one, only on the machine it was opened on (on);
    // an ask that names none, a move from before its open was answered, only places the live page.
    if (!p.reload && (p.on === undefined ? !live : p.on !== here)) { view?.setVisible(false); return p.on === undefined ? { ok: true } : { error: 'preview-moved' }; }
    if (p.reload || !live) {
      close();
      const { signal } = cancel = new AbortController();
      const got = await proxyFor(at, signal, macro).catch((error) => ({ error: error.message }));
      if (signal.aborted) { got?.close?.(); return { ok: true }; } // closed meanwhile: the panel, a reload or a machine switch
      if (got?.error) return { error: got.error, on: here };
      proxy = got; asked = p.url; straight = macro; origin = at.url.origin; loaded = at.url.href; tries = 0;
      const v = makeView();
      // Never loaded without its proxy: the address would reach this computer's port, not the server's.
      if (proxy && !macro) v.webContents.setWebRTCIPHandlingPolicy('disable_non_proxied_udp'); // a call's packets would go round the proxy
      if (proxy && !await s.setProxy({ proxyRules: 'socks5://127.0.0.1:' + proxy.port, proxyBypassRules: macro ? BYPASS : '<-loopback>' }).then(() => true, () => false)) { close(); return { error: 'daemon-unavailable' }; }
      if (signal.aborted) return { ok: true };
      v.webContents.loadURL(loaded).catch(() => {}); // a page that does not answer shows its own error; Reload tries again
    }
    const z = outer.window.webContents.getZoomFactor(), px = (n) => Math.round(n * z);
    view.setBounds({ x: px(p.x), y: px(p.y), width: px(p.width), height: px(p.height) });
    view.setVisible(true);
    return { ok: true, url: view.webContents.getURL() || null, on: here };
  };
}
