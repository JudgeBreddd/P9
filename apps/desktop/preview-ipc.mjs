// U11 macro preview (SECURITY.md § Macros S8, S9): the Preview panel's view and its IPC, p9:preview. Sandboxed like the cards
// view (cards-ipc.mjs): no preload, every permission, popup and download denied, and the page held to the origin it was
// opened on. Only http(s) on this machine loads (previewUrl). On a remote P9 the page is the server's: the tunnel's pv.sock
// forward (remote.mjs) and a relay here on the saved host and port (preview-sock.mjs) carry it, so the view loads the saved
// address unchanged. One open (a new address or Reload) owns its view, a fresh non-persist partition and its relay, and a
// close ends all three: storage cleared, every relayed connection cut. A reload or crash of the window's page, or a machine
// switch (main.mjs, outer.closePreview), closes it too.
import { session, WebContentsView, ipcMain } from 'electron';
import { previewUrl } from '../../packages/protocol/index.mjs';
import { health } from '../../scripts/teh.mjs';
import { forwardPath } from './remote.mjs';
import { askPreview, previewRelay } from '../server/preview-sock.mjs';

export function previewIpc(outer) {
  // asked: the address the shell last opened; origin: what the view is held to; relay: the remote page's (previewRelay);
  // gen: one more on each close, so an open still waiting on the tunnel when a close lands leaves nothing behind.
  let view = null, asked = null, origin = null, relay = null, loaded = null, tries = 0, s = null, n = 0, gen = 0;
  const close = outer.closePreview = () => {
    gen++;
    if (view) { outer.window.contentView.removeChildView(view); view.webContents.close(); }
    s?.clearStorageData().catch(() => {}); // ponytail: a partition is never reused, but Electron keeps its session object for the run
    view = null; asked = null; origin = null; loaded = null; s = null; relay?.close(); relay = null;
  };
  outer.window.webContents.on('did-start-navigation', (d) => { if (d.isMainFrame && !d.isSameDocument) close(); });
  outer.window.webContents.on('render-process-gone', close);
  const open = () => {
    s = session.fromPartition('p9-preview-' + (++n)); // not persist, and never another open's
    s.setPermissionRequestHandler((_contents, _permission, callback) => callback(false));
    s.setPermissionCheckHandler(() => false);
    s.on('will-download', (event) => event.preventDefault());
    const v = view = new WebContentsView({ webPreferences: { session: s, sandbox: true, contextIsolation: true, nodeIntegration: false, webSecurity: true,
      allowRunningInsecureContent: false, webviewTag: false } });
    const stay = (event, url) => { try { if (new URL(url).origin === origin) return; } catch {} event.preventDefault(); };
    view.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    view.webContents.on('will-navigate', (event) => stay(event, event.url));
    view.webContents.on('will-redirect', (event) => { if (event.isMainFrame) stay(event, event.url); });
    view.webContents.on('will-attach-webview', (event) => event.preventDefault());
    // Open preview on run opens it as the command starts, often before its server listens: refused or empty, the page is
    // asked again each second for 30 s.
    view.webContents.on('did-fail-load', (_event, code, _text, url, main) => {
      if (main && [-100, -101, -102, -324].includes(code) && tries++ < 30) setTimeout(() => { if (view === v && url === loaded) v.webContents.loadURL(url).catch(() => {}); }, 1000);
    });
    view.setBounds({ x: 0, y: 0, width: 0, height: 0 });
    outer.window.contentView.addChildView(view);
    return view;
  };
  // On a remote P9, the relay that carries the saved address here (null on this computer). No other port: the page keeps
  // its origin, Host and certificate name only on its own, so a taken or low one is said instead.
  const relayFor = async (at) => {
    if (!outer.serverHost) return null;
    if (process.platform === 'win32') throw new Error('preview-remote-windows'); // no pv.sock forward over tcp (remote.mjs)
    if (at.port < 1024) throw new Error('preview-port-low');
    const state = outer.state, socket = forwardPath(state, 'pv');
    const answer = await askPreview(socket, at.host, at.port).catch(() => null);
    if (answer === 'refused') throw new Error('preview-port-refused');
    // No answer: a server from before the preview has no pv.sock (its forward closes at once), or the tunnel is gone.
    if (!answer) throw new Error(await health(state, 5000).then((h) => h.status === 'ok', () => false) ? 'server-old' : 'daemon-unavailable');
    return previewRelay(socket, at.host, at.port);
  };
  // One ask at a time: a resize landing while an open still waits on the tunnel must not bind a second relay or load twice.
  let queue = Promise.resolve();
  ipcMain.handle('p9:preview', (event, ...args) => (queue = queue.catch(() => {}).then(() => preview(event, ...args))));
  const preview = async (event, ...args) => {
    const [p] = args, whole = (v) => Number.isSafeInteger(v) && v >= 0 && v <= 100000;
    if (event.sender !== outer.window.webContents || event.senderFrame !== outer.window.webContents.mainFrame || event.senderFrame.url !== outer.APP_URL
        || args.length !== 1 || !p || typeof p !== 'object'
        || !(p.url === null || (typeof p.visible === 'boolean' && (!p.visible || (typeof p.url === 'string' && ['x', 'y', 'width', 'height'].every((k) => whole(p[k]))))))) throw new Error('ipc-sender-refused');
    if (p.url === null) { close(); return { ok: true }; }
    if (!p.visible) { view?.setVisible(false); return { ok: true }; }
    const at = previewUrl(p.url);
    if (!at) throw new Error('preview-url-refused');
    // A move or resize only places the view; a new address or Reload asks again (on a remote, through the tunnel) and loads.
    if (p.url !== asked || p.reload || !view) {
      close();
      const mine = gen, got = await relayFor(at).catch((error) => ({ error: error.message }));
      if (mine !== gen) { got?.close?.(); return { ok: true }; } // closed meanwhile: the window reloaded or switched machines
      if (got?.error) return { error: got.error, port: at.port };
      relay = got; asked = p.url; origin = at.url.origin; loaded = at.url.href; tries = 0;
      open().webContents.loadURL(loaded).catch(() => {}); // a page that does not answer shows its own error; Reload tries again
    }
    const z = outer.window.webContents.getZoomFactor(), px = (n) => Math.round(n * z);
    view.setBounds({ x: px(p.x), y: px(p.y), width: px(p.width), height: px(p.height) });
    view.setVisible(true);
    return { ok: true, url: view.webContents.getURL() || null };
  };
}
