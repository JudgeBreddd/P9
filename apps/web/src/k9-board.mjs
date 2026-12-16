// The widget board, loaded by k9-mount.mjs the first time Bento is shown (a dynamic import, its own chunk), so K9,
// gridstack and their CSS add nothing to the JS the shell parses at startup (test/shell-bundle.test.mjs).
// K9 itself sits in apps/web/src/k9/ (a copy of K9's src/), gridstack is the one new package.
import { GridStack } from 'gridstack';
import 'gridstack/dist/gridstack.min.css';
import { mountK9 } from './k9/k9.mjs';
import { openFilesAt } from './chat-paths.mjs';
import './k9/k9.css';
import BUILT_IN from '../../../community/widgets/built-in.json';

// Community widgets that come with P9: only those on the built-in list (community/widgets/built-in.json), each folder's
// widget.json + card.html as text. The glob makes every folder a chunk of its own, loaded only when listed, so a folder on
// main that is not on the list is never loaded or used; it installs from GitHub through the Add panel's catalog (k9/catalog.mjs).
const files = import.meta.glob('../../../community/widgets/*/{widget.json,card.html}', { query: '?raw', import: 'default' });
const file = (slug, name) => files[`../../../community/widgets/${slug}/${name}`];
// Read on each start: a chunk that did not load (the daemon rebuilt under an open page) gets Try again, as K9's own
// load failure does, and the 5 s retries below.
const community = () => Promise.all(BUILT_IN.filter((from) => file(from, 'widget.json') && file(from, 'card.html'))
  .map(async (from) => ({ from, json: await file(from, 'widget.json')(), html: await file(from, 'card.html')(), group: 'ekiben' })));

// Test hooks (window.k9, data-k9-ready, data-k9) only when localStorage k9.test is '1' (dropin/run.mjs sets it).
const testing = () => { try { return localStorage.getItem('k9.test') === '1'; } catch { return false; } };

// The board's reads on a phone, on the routes the desktop maps them to; every other action (a save, a run, an answer) is refused.
const PHONE_READS = {
  overview: () => '/mission', data: (p) => '/mission/data?' + new URLSearchParams({ id: p.id }), card: (p) => '/mission/card?' + new URLSearchParams({ id: p.id }),
  folder: (p) => '/mission/folder?' + new URLSearchParams({ id: p.id }), folderFile: (p) => '/mission/folder/file?' + new URLSearchParams({ id: p.id, path: p.path }),
  checklist: (p) => '/mission/checklist?' + new URLSearchParams({ id: p.id }),
};
// A phone's board, read-only, for the phone page and the phone's /next. read(path): the daemon's { status, body } for a GET.
// shown(): whether the board is on screen, so it reads only then.
export function phoneBoard(pane, read, shown) {
  const bridge = {
    mission: (action, p = {}) => PHONE_READS[action] ? read(PHONE_READS[action](p)) : Promise.resolve({ status: 403, body: { error: 'read-only' } }),
    usage: () => read('/usage'),
    openLink: (url) => { // web links only, as on the desktop; a throw makes the board say the link did not open
      const u = String(url ?? '').trim();
      if (!/^https?:\/\//i.test(u)) throw new Error('only web links open');
      Object.assign(document.createElement('a'), { href: u, target: '_blank', rel: 'noopener' }).click(); return { status: 200, body: {} };
    },
  };
  return startBoard({}, pane, { bridge, framePage: '/frame/', readOnly: true, openChat: null, startChat: null, openFolder: null, openFile: null, shown });
}

// opts: mountK9 options that replace the desktop's (the phone passes its own bridge, frame page and readOnly).
export function startBoard(outer, pane, opts = {}) {
  pane.style.cssText = 'display:block;overflow:auto';
  const root = document.createElement('main');
  root.className = 'k9-root';
  pane.append(root); // the first child: k9-mount.mjs sends k9:refresh to it on a space switch
  // Opening a chat K9 made (Omakase, Waiting's Send to Claude): Chat focus, then that chat.
  const openChat = (id) => { document.getElementById('brandBtn')?.click(); try { outer.focus(id); } catch {} };
  // Omakase's chat (k9/omakase.mjs askAgent): started as P9's New chat starts one (liveChat.create: the agent's model and
  // effort defaults; the chat takes the mode set in Settings > New chats start in, else the last mode picked for that
  // agent), and its prompt sent as the chat box sends one (liveChat.prompt, in that mode). The chat's row shows up from
  // the daemon's 'created' event, so the send waits for it (up to 10 s); without it the chat is there to paste into.
  const startChat = async ({ agent, title, text }) => {
    if (!outer.liveChat?.on) return { how: 'copy' };
    outer.usedAgent(agent);
    const made = await outer.liveChat.create(agent, '', null, '', '', title);
    const chat = made?.status === 201 ? made.body?.conversation : null;
    if (!chat) return { how: 'copy' };
    let s = null;
    for (let i = 0; i < 100 && !(s = outer.S.sessions.find((x) => x.id === chat)); i++) await new Promise((r) => setTimeout(r, 100));
    return s && await outer.liveChat.prompt(s, text) ? { how: 'sent', chat } : { how: 'copy', chat };
  };
  // The Apps Folder button: Chat focus, P9's files pane on its Workspace scope, every folder down to this one opened
  // (P9's own projects view does the same for a project: files.scope, then the files tool button or renderTree).
  const openFolder = (folder) => {
    document.getElementById('brandBtn')?.click();
    openFilesAt(outer, folder);
  };
  // A card's p9open(path): P9's own file window for that card's folder (the card checks the click; the daemon checks the path).
  const openFile = (id, p) => outer.openModal({ kind: 'hubtext', title: String(p).split('/').pop(), req: { id, path: p }, call: 'folderFile' });
  const mark = (v) => { if (testing()) pane.dataset.k9 = v; };
  // If K9 throws, Bento says so in place (Mission Control is P9's own and unaffected). If P9 only did not answer yet
  // (mountK9 returns null and shows its own Try again), K9 tries again on its own every 5 s for half a minute.
  const fallBack = (e) => { console.error('Bento did not start', e); root.innerHTML = '<p class="muted sm" style="padding:24px">The widget board did not start.' + (outer.focusNames?.mission ? ' ' + outer.focusNames.mission + ' has everything it shows.' : '') + '</p>'; };
  let retryT = 0; // a retry waiting to run, cleared when Bento is turned off
  let tried = false; // Try again was pressed once: Safari may keep a failed module, so the next failure offers Reload
  const start = async (n = 0) => {
    try {
      const widgets = await community().catch((e) => {
        console.error('Bento\'s built-in widgets did not load', e);
        root.innerHTML = tried
          ? '<div class="k9-error" role="alert"><p>Bento still could not load its built-in widgets. Reload the page to load them again.</p>'
            + '<button type="button" class="k9-action" data-k9="reload">Reload</button></div>'
          : '<div class="k9-error" role="alert"><p>Bento could not load its built-in widgets. Check that P9 is running, then try again.</p>'
            + '<button type="button" class="k9-action" data-k9="retry">Try again</button></div>';
        const b = root.querySelector('[data-k9="retry"], [data-k9="reload"]');
        b.onclick = tried ? () => location.reload() : () => { clearTimeout(retryT); tried = true; void start(); };
        return null;
      });
      const k9 = widgets && await mountK9(root, { GridStack, bridge: window.p9, framePage: outer.FRAME?.page, widgets, openChat, startChat, openFolder, openFile, openSetup: () => (outer.focusOn('mission') ? (document.getElementById('rMission').click(), true) : 'The setup is in ' + outer.focusNames.mission + ', which is turned off. Turn it on in Settings, Focus modes, to set up this space.'),
        shown: () => !document.hidden && pane.classList.contains('on'), ...opts });
      if (!root.isConnected) return void root.dispatchEvent(new Event('k9:stop')); // Bento was turned off meanwhile
      if (!k9) {
        mark('retry');
        if (n < 6) retryT = setTimeout(() => { if (root.isConnected && root.querySelector('[data-k9="retry"]')) void start(n + 1); }, 5000); // not if Try again was pressed or Bento was turned off
        return;
      }
      if (testing()) window.k9 = k9;
      mark('ok');
    } catch (e) { mark('error'); fallBack(e); }
  };
  void start();
  // Bento turned off (k9-mount.mjs bentoOff): the board ends (k9.mjs listens for k9:stop on its root) and leaves the pane.
  return { root, stop() { clearTimeout(retryT); root.dispatchEvent(new Event('k9:stop')); root.remove(); if (testing() && window.k9) delete window.k9; delete pane.dataset.k9; } };
}
