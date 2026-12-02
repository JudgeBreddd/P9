// The widget board, loaded by k9-mount.mjs the first time Bento is shown (a dynamic import, its own chunk), so K9,
// gridstack and their CSS add nothing to the JS the shell parses at startup (test/shell-bundle.test.mjs).
// K9 itself sits in apps/web/src/k9/ (a copy of K9's src/), gridstack is the one new package.
import { GridStack } from 'gridstack';
import 'gridstack/dist/gridstack.min.css';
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

export function startBoard(outer, pane) {
  pane.style.cssText = 'display:block;overflow:auto';
  const root = document.createElement('main');
  root.className = 'k9-root';
  pane.append(root); // the first child: k9-mount.mjs sends k9:refresh to it on a space switch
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
    if (!outer.S.files) { outer.S.files = true; const p = document.getElementById('files'); if (p) p.hidden = false; }
    outer.renderTree();
  };
  // A card's p9open(path): P9's own file window for that card's folder (the card checks the click; the daemon checks the path).
  const openFile = (id, p) => outer.openModal({ kind: 'hubtext', title: String(p).split('/').pop(), req: { id, path: p }, call: 'folderFile' });
  const mark = (v) => { if (testing()) pane.dataset.k9 = v; };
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
  void start();
}
