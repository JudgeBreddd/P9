// K9 drop-in for P9 (apps/web/src/k9-mount.mjs). The one edit to P9's Mission: controller.mjs imports installMission from
// './k9-mount.mjs' instead of './mission-view.mjs'. P9's own Mission runs and shows exactly as before.
// K9's board lives on its own focus, Bento (#fBento in shell.html, Ctrl 4), off until turned on in Settings > Focus modes.
// It starts the first time Bento is shown, so with Bento off nothing of K9 runs.
// K9 itself sits in apps/web/src/k9/ (a copy of K9's src/), gridstack is the one new package.
import { GridStack } from 'gridstack';
import 'gridstack/dist/gridstack.min.css';
import { installMission as installP9Mission } from './mission-view.mjs';
import { mountK9 } from './k9/k9.mjs';
import './k9/k9.css';

// Community widgets bundled with P9 (community/widgets/<slug>/widget.json + card.html), read at build time.
const files = import.meta.glob('../../../community/widgets/*/{widget.json,card.html}', { query: '?raw', import: 'default', eager: true });
const community = Object.entries(files).filter(([p]) => p.endsWith('/widget.json')).map(([p, json]) => {
  const from = p.split('/').at(-2);
  return { from, json, html: files[p.replace(/widget\.json$/, 'card.html')] ?? '', group: 'ekiben' };
});

// Test hooks (window.k9, data-k9-ready, data-k9) only when localStorage k9.test is '1' (dropin/run.mjs sets it).
const testing = () => { try { return localStorage.getItem('k9.test') === '1'; } catch { return false; } };

export function installMission(outer) {
  const api = installP9Mission(outer);
  const pane = document.getElementById('fBento');
  if (!pane || !window.p9?.mission) return api; // not the desktop shell: no Bento
  pane.style.cssText = 'display:block;overflow:auto';
  const root = document.createElement('main');
  root.className = 'k9-root';
  pane.append(root);
  // controller.mjs declares live below its installMission() call (like FRAME): reading it during install throws.
  const live = () => { try { return outer.live; } catch { return null; } };
  // A space switch (P9's space button, or one made on the phone) redraws P9's Mission, and renderMission draws the space
  // button first: K9 hears it there and reads the overview again at once (k9:refresh), instead of at its next 20 s read.
  const drawBtn = api.renderSpaceBtn;
  let spaceSeen;
  api.renderSpaceBtn = (...a) => {
    const r = drawBtn(...a);
    const now = live()?.spaceName ?? null;
    if (spaceSeen !== undefined && now !== spaceSeen) root.dispatchEvent(new Event('k9:refresh'));
    spaceSeen = now;
    return r;
  };
  // Opening a chat K9 made (Omakase, Waiting's Send to Claude): Chat focus, then that chat.
  const openChat = (id) => { document.getElementById('brandBtn')?.click(); try { outer.focus(id); } catch {} };
  // The Apps Folder button: Chat focus, P9's files pane on its Workspace scope, every folder down to this one opened
  // (P9's own projects view does the same for a project: files.scope, then the files tool button or renderTree).
  const openFolder = (folder) => {
    document.getElementById('brandBtn')?.click();
    const files = outer.files, parts = String(folder).split('/');
    files.scope = 'workspace';
    for (let i = 1; i <= parts.length; i++) files.open.add(parts.slice(0, i).join('/'));
    files.dirs = {};
    // The Files tool button only exists while a chat is open; without it, open the pane the way P9's toggleFiles does.
    const tool = document.querySelector('[data-tool=files]');
    if (!outer.S.files && tool) return void tool.click();
    if (!outer.S.files) { outer.S.files = true; const pane = document.getElementById('files'); if (pane) pane.hidden = false; }
    outer.renderTree();
  };
  // A card's p9open(path): P9's own file window for that card's folder (the card checks the click; the daemon checks the path).
  const openFile = (id, p) => outer.openModal({ kind: 'hubtext', title: String(p).split('/').pop(), req: { id, path: p }, call: 'folderFile' });
  const mark = (v) => { if (testing()) pane.dataset.k9 = v; };
  // After controller.mjs has finished: it defines FRAME below its installMission() call, so reading it now throws.
  // If K9 throws, Bento says so in place (Mission Control is P9's own and unaffected). If P9 only did not answer yet
  // (mountK9 returns null and shows its own Try again), K9 tries again on its own every 5 s for half a minute.
  const fallBack = (e) => { console.error('K9 did not start', e); root.innerHTML = '<p class="muted sm" style="padding:24px">The widget board did not start. Mission Control has everything it shows.</p>'; };
  const start = async (n = 0) => {
    try {
      const k9 = await mountK9(root, { GridStack, bridge: window.p9, framePage: outer.FRAME.page, widgets: community, openChat, openFolder, openFile,
        shown: () => !document.hidden && pane.classList.contains('on') });
      if (!k9) {
        mark('retry');
        if (n < 6) setTimeout(() => { if (root.querySelector('[data-k9="retry"]')) void start(n + 1); }, 5000); // not if Try again was pressed
        return;
      }
      if (testing()) window.k9 = k9;
      mark('ok');
    } catch (e) { mark('error'); fallBack(e); }
  };
  // The first time Bento is shown (setFocus() adds .on): after controller.mjs has finished, so FRAME can be read.
  const first = new MutationObserver(() => { if (pane.classList.contains('on')) { first.disconnect(); void start(); } });
  first.observe(pane, { attributes: true, attributeFilter: ['class'] });
  setTimeout(() => { if (pane.classList.contains('on')) { first.disconnect(); void start(); } }, 0);
  return api;
}
