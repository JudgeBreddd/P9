// K9 drop-in for P9 (apps/web/src/k9-mount.mjs). The one edit to P9: controller.mjs imports installMission from
// './k9-mount.mjs' instead of './mission-view.mjs'. Undo = put that import back.
// P9's own Mission keeps running (its functions also serve the Usage window, notes and modals), drawn into #fMission as
// always but not shown; K9's board is a pane beside it that shows and hides with Mission focus.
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
  const p9pane = document.getElementById('fMission');
  if (!p9pane || !window.p9?.mission) return api; // not the desktop shell: P9's Mission as it was
  const pane = document.createElement('section');
  pane.className = 'fpane k9-pane';
  pane.id = 'fK9';
  pane.dataset.focus = 'mission'; // setFocus() turns every .fpane of this focus on and off, so K9 follows Mission focus
  pane.setAttribute('aria-label', 'Mission Control');
  pane.inert = true;
  pane.style.cssText = 'display:block;overflow:auto';
  // K9 does not draw everything P9's Mission does (section notes, logs and refs; the notifications, idea, sprint and edit
  // widgets; onboarding), so P9's own Mission stays one press away: "Classic Mission" here, "Widget board" on P9's pane.
  // A space with nothing in it yet (P9's onboarding card) shows P9's own Mission until the space has something, and so
  // does P9's "add to Mission" flow (live.adding) while it is open, whatever was picked.
  const bar = document.createElement('div');
  bar.style.cssText = 'display:flex;justify-content:flex-end;padding:4px 12px 0';
  bar.innerHTML = '<button type="button" data-slot="button" data-variant="ghost" data-size="sm" data-k9-classic title="P9\'s own Mission: section notes, logs and the widgets this board does not draw">Classic Mission</button>';
  const back = document.createElement('div');
  back.style.cssText = 'display:flex;justify-content:flex-end;padding:4px 12px 0;grid-column:1/-1';
  back.innerHTML = '<button type="button" data-slot="button" data-variant="ghost" data-size="sm" data-k9-board>Widget board</button>';
  const root = document.createElement('main');
  root.className = 'k9-root';
  pane.append(bar, root);
  p9pane.after(pane);
  let picked = null; // this window's own pick: true = P9's own Mission, false = K9; null = by the space (empty = P9's)
  // controller.mjs declares live below its installMission() call (like FRAME): reading it during install throws.
  const live = () => { try { return outer.live; } catch { return null; } };
  const classic = () => live()?.adding === true || (picked ?? live()?.empty === true);
  const keepBack = new MutationObserver(() => { if (classic() && !back.isConnected) p9pane.prepend(back); }); // P9 redraws its pane
  const show = () => {
    const p9 = classic();
    p9pane.style.display = p9 ? '' : 'none';
    pane.style.display = p9 ? 'none' : 'block';
    if (p9) { if (!back.isConnected) p9pane.prepend(back); keepBack.observe(p9pane, { childList: true }); }
    else { keepBack.disconnect(); back.remove(); }
  };
  bar.querySelector('button').onclick = () => { picked = true; show(); back.querySelector('button').focus(); };
  back.querySelector('button').onclick = () => { picked = false; show(); root.dispatchEvent(new Event('k9:refresh')); bar.querySelector('button').focus(); };
  show();
  // A space switch (P9's space button, or one made on the phone) redraws P9's Mission, and renderMission draws the space
  // button first: K9 hears it there and reads the overview again at once (k9:refresh), instead of at its next 20 s read.
  const drawBtn = api.renderSpaceBtn;
  let spaceSeen;
  api.renderSpaceBtn = (...a) => {
    const r = drawBtn(...a);
    const now = live()?.spaceName ?? null;
    if (spaceSeen !== undefined && now !== spaceSeen) root.dispatchEvent(new Event('k9:refresh'));
    spaceSeen = now;
    show();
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
  const mark = (v) => { if (!testing()) return; p9pane.dataset.k9 = v; if (v === 'ok') pane.dataset.k9Ready = 'ok'; };
  // After controller.mjs has finished: it defines FRAME below its installMission() call, so reading it now throws.
  // If K9 throws, P9's own Mission comes back for good, so Mission Control is never left empty. If P9 only did not answer
  // yet (mountK9 returns null and shows its own Try again), K9 stays and tries again on its own every 5 s for half a minute.
  const fallBack = (e) => { console.error('K9 did not start; showing P9\'s own Mission', e); keepBack.disconnect(); back.remove(); pane.remove(); p9pane.style.display = ''; };
  const start = async (n = 0) => {
    try {
      const k9 = await mountK9(root, { GridStack, bridge: window.p9, framePage: outer.FRAME.page, widgets: community, openChat, openFolder, openFile,
        shown: () => !document.hidden && pane.classList.contains('on') && pane.style.display !== 'none' });
      if (!k9) {
        mark('retry');
        if (n < 6) setTimeout(() => { if (root.querySelector('[data-k9="retry"]')) void start(n + 1); }, 5000); // not if Try again was pressed
        return;
      }
      if (testing()) window.k9 = k9;
      mark('ok');
    } catch (e) { mark('error'); fallBack(e); }
  };
  setTimeout(() => void start(), 0);
  return api;
}
