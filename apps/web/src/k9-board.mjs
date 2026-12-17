// The widget board, loaded by k9-mount.mjs the first time Bento is shown (a dynamic import, its own chunk), so K9,
// gridstack and their CSS add nothing to the JS the shell parses at startup (test/shell-bundle.test.mjs).
// K9 itself sits in apps/web/src/k9/ (a copy of K9's src/), gridstack is the one new package.
import { GridStack } from 'gridstack';
import 'gridstack/dist/gridstack.min.css';
import { mountK9 } from './k9/k9.mjs';
import { openFilesAt } from './chat-paths.mjs';
import { phoneChat, phoneRequest } from './next/phone-chat.mjs';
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

// The board's actions on a phone, on the routes the desktop maps them to (main.mjs missionRoutes); the daemon checks each again.
const q = (o) => new URLSearchParams(o);
const PHONE_ROUTES = {
  overview: () => ['GET', '/mission'], data: (p) => ['GET', '/mission/data?' + q({ id: p.id })], card: (p) => ['GET', '/mission/card?' + q({ id: p.id })],
  folder: (p) => ['GET', '/mission/folder?' + q({ id: p.id })], folderFile: (p) => ['GET', '/mission/folder/file?' + q({ id: p.id, path: p.path })],
  checklist: (p) => ['GET', '/mission/checklist?' + q({ id: p.id })], community: () => ['GET', '/mission/community'],
  output: ({ run, from }) => ['GET', `/runs/${encodeURIComponent(run)}?from=${Number(from) || 0}`],
  run: ({ id, ...body }) => ['POST', `/scripts/${encodeURIComponent(id)}/run`, body],
  launch: ({ kind, id, ...body }) => ['apps', 'pages'].includes(kind) && ['POST', `/${kind}/${encodeURIComponent(id)}/launch`, body],
  answer: (p) => ['POST', '/mission/answer', p], dataAllow: ({ id }) => ['POST', '/mission/data/allow', { id }],
  checklistSet: (p) => ['POST', '/mission/checklist', p], folderArchive: (p) => ['POST', '/mission/folder/archive', p],
  noteCreate: (p) => ['POST', '/mission/notes/create', p], noteAttach: (p) => ['POST', '/mission/notes/attach', p], // attach: the daemon's desktop-only
  board: (p) => ['POST', '/mission/board', p],
};
// A phone's board, for the phone page and the phone's /next. read(method, path): a GET's { status, body } (the phone page
// keeps its own deadline); writes go through phoneRequest (CSRF token, operation ID), toLogin as the host signs in again.
// shown(): whether the board is on screen, so it reads only then.
export function phoneBoard(pane, read, shown, toLogin) {
  const request = (method, path, body) => (method === 'GET' ? read(method, path) : phoneRequest(method, path, body, { toLogin }));
  const bridge = {
    mission: (action, p = {}) => { const r = PHONE_ROUTES[action]?.(p); return r ? request(...r) : Promise.resolve({ status: 400, body: { error: 'request-refused' } }); },
    usage: () => request('GET', '/usage'),
    chat: phoneChat(), // Waiting's Send to Claude and Build with an agent start their chat as the phone's New chat does
    openLink: (url) => { // web links only, as on the desktop; a throw makes the board say the link did not open
      const u = String(url ?? '').trim();
      if (!/^https?:\/\//i.test(u)) throw new Error('only web links open');
      Object.assign(document.createElement('a'), { href: u, target: '_blank', rel: 'noopener' }).click(); return { status: 200, body: {} };
    },
  };
  return startBoard({}, pane, { bridge, framePage: '/frame/', openChat: null, startChat: null, openFolder: null, openFile: null, shown });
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
  const start = async (n = 0) => {
    try {
      const widgets = await community().catch((e) => {
        console.error('Bento\'s built-in widgets did not load', e);
        // Reload beside Try again: Safari may keep a failed module and give the same error on every Try again.
        root.innerHTML = '<div class="k9-error" role="alert"><p>Bento could not load its built-in widgets. Check that P9 is running, then try again. P9 may have been updated: if Try again keeps failing, reload.</p>'
          + '<button type="button" class="k9-action" data-k9="retry">Try again</button> <button type="button" class="k9-action" data-k9="reload">Reload</button></div>';
        root.querySelector('[data-k9="retry"]').onclick = () => { clearTimeout(retryT); void start(); };
        root.querySelector('[data-k9="reload"]').onclick = () => location.reload();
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
