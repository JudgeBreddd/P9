// U11 macro preview (SECURITY.md § Macros S8, S9): the Preview panel's view and its IPC, p9:preview. Sandboxed like the cards
// view (cards-ipc.mjs): its own non-persist partition, no preload, every permission, popup and download denied, and the page
// held to the origin it was opened on. Only http(s) on this machine loads (previewUrl). On a remote P9 the page is the
// server's: the tunnel's preview.sock forward (remote.mjs) and a relay on 127.0.0.1 here (preview-sock.mjs) carry it.
import { session, WebContentsView, ipcMain } from 'electron';
import { previewUrl } from '../../packages/protocol/index.mjs';
import { health } from '../../scripts/teh.mjs';
import { forwardPath } from './remote.mjs';
import { askPreview, previewRelay } from '../server/preview-sock.mjs';

export function previewIpc(outer) {
  // asked: the address the shell last opened; origin: what the view is held to; relay: { key, listener }, the remote page's.
  let view = null, asked = null, origin = null, relay = null, loaded = null, tries = 0, s = null;
  const unrelay = () => { relay?.listener.close(); relay = null; };
  const close = () => {
    if (view) { outer.window.contentView.removeChildView(view); view.webContents.close(); }
    view = null; asked = null; origin = null; loaded = null; unrelay();
  };
  const open = () => {
    if (view) return view;
    if (!s) {
      s = session.fromPartition('p9-preview'); // not persist: nothing kept past this run
      s.setPermissionRequestHandler((_contents, _permission, callback) => callback(false));
      s.setPermissionCheckHandler(() => false);
      s.on('will-download', (event) => event.preventDefault());
    }
    view = new WebContentsView({ webPreferences: { session: s, sandbox: true, contextIsolation: true, nodeIntegration: false, webSecurity: true,
      allowRunningInsecureContent: false, webviewTag: false } });
    const stay = (event, url) => { try { if (new URL(url).origin === origin) return; } catch {} event.preventDefault(); };
    view.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    view.webContents.on('will-navigate', (event) => stay(event, event.url));
    view.webContents.on('will-redirect', (event) => { if (event.isMainFrame) stay(event, event.url); });
    view.webContents.on('will-attach-webview', (event) => event.preventDefault());
    // Open preview on run opens it as the command starts, often before its server listens: refused or empty, the page is
    // asked again each second for 30 s.
    view.webContents.on('did-fail-load', (_event, code, _text, url, main) => {
      if (main && [-100, -101, -102, -324].includes(code) && tries++ < 30) setTimeout(() => { if (view && url === loaded) view.webContents.loadURL(url).catch(() => {}); }, 1000);
    });
    view.setBounds({ x: 0, y: 0, width: 0, height: 0 });
    outer.window.contentView.addChildView(view);
    return view;
  };
  // Where the view loads it from: the address itself here; on a remote P9, the same path on this machine's relay.
  const address = async (at) => {
    if (!outer.serverHost) { unrelay(); return at.url.href; }
    const state = outer.state, socket = forwardPath(state, 'preview'), key = socket + ' ' + at.port;
    const answer = await askPreview(socket, at.port).catch(() => null);
    if (answer === 'refused') throw new Error('preview-port-refused');
    // No answer: a server from before the preview has no preview.sock (its forward closes at once), or the tunnel is gone.
    if (!answer) throw new Error(await health(state, 5000).then((h) => h.status === 'ok', () => false) ? 'server-old' : 'daemon-unavailable');
    if (relay?.key !== key) { unrelay(); relay = { key, listener: await previewRelay(socket, at.port) }; }
    return at.url.protocol + '//127.0.0.1:' + relay.listener.address().port + at.url.pathname + at.url.search + at.url.hash;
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
      let url;
      try { url = await address(at); } catch (error) { close(); return { error: error.message }; }
      asked = p.url; origin = new URL(url).origin;
      loaded = url; tries = 0;
      open().webContents.loadURL(url).catch(() => {}); // a page that does not answer shows its own error; Reload tries again
    }
    const z = outer.window.webContents.getZoomFactor(), px = (n) => Math.round(n * z);
    view.setBounds({ x: px(p.x), y: px(p.y), width: px(p.width), height: px(p.height) });
    view.setVisible(true);
    return { ok: true, url: view.webContents.getURL() || null };
  };
}
