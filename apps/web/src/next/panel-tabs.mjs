// The side panel's tabs (side-panel.tsx draws them): each chat keeps its own, the one in front, and whether the panel is
// open, on this device. No React here: it is in the first bundle, and node tests it.
// A tab: { id, kind, name?, path?, n? } is kept; at (what it was last asked to show) and fresh (its dot) live in memory only.
const KEY = 'p9-next-tabs', MOST = 30, KINDS = ['ref', 'refs', 'file', 'tree', 'artifact', 'change', 'preview', 'web'];
const NONE = Object.freeze({ tabs: Object.freeze([]), front: null, open: false });
const chats = new Map(), heard = new Set(), kept = new Map();
let read = false, wantsFocus = null;

const stored = () => { try { const v = JSON.parse(globalThis.localStorage?.getItem(KEY) ?? '[]'); return Array.isArray(v) ? v : []; } catch { return []; } };
const sound = (v) => {
  const tabs = (Array.isArray(v?.tabs) ? v.tabs : []).filter((t) => t && typeof t.id === 'string' && KINDS.includes(t.kind));
  return tabs.length ? { tabs, front: tabs.some((t) => t.id === v.front) ? v.front : tabs[0].id, open: v.open === true } : NONE;
};
const load = () => { if (read) return; read = true; for (const row of stored()) if (typeof row?.[0] === 'string') { const v = sound(row[1]); if (v !== NONE) chats.set(row[0], v); } };

// Written over what is stored, this chat only: another window's chats stay. The newest chat is last, and only MOST are kept.
function put(chat, v) {
  load();
  if (v.tabs.length) chats.set(chat, v); else chats.delete(chat);
  const rows = stored().filter((r) => Array.isArray(r) && r[0] !== chat);
  if (v.tabs.length) rows.push([chat, { ...v, tabs: v.tabs.map(({ at, fresh, ...t }) => t) }]);
  try { globalThis.localStorage?.setItem(KEY, JSON.stringify(rows.slice(-MOST))); } catch {} // full storage: they last as long as the window
  for (const fn of heard) fn();
}

export const panelTabs = {
  subscribe(fn) { heard.add(fn); return () => { heard.delete(fn); }; },
  of(chat) { load(); return (chat && chats.get(chat)) || NONE; },
  /** Opens a tab, or goes to it when it is there. quiet: an agent opened it, so it never takes the front from an open tab. */
  show(chat, tab, quiet = false) {
    const was = this.of(chat), old = was.tabs.find((t) => t.id === tab.id), behind = quiet && was.open && was.front !== tab.id;
    const next = { ...old, ...tab, at: (quiet && old ? old.at : tab.at) ?? old?.at, fresh: behind };
    put(chat, { tabs: old ? was.tabs.map((t) => (t === old ? next : t)) : [...was.tabs, next], front: behind ? was.front : tab.id, open: true });
  },
  /** The machine a preview's page was opened on (the remote's name, '' for this computer): the tab loads by itself only there. */
  openedOn(chat, id, on) { const was = this.of(chat); if (was.tabs.some((t) => t.id === id && t.on !== on)) put(chat, { ...was, tabs: was.tabs.map((t) => (t.id === id ? { ...t, on } : t)) }); },
  front(chat, id) { const was = this.of(chat); if (was.tabs.some((t) => t.id === id)) put(chat, { tabs: was.tabs.map((t) => (t.id === id && t.fresh ? { ...t, fresh: false } : t)), front: id, open: true }); },
  /** Closes a tab; the one after it comes to the front, and with the last one the panel closes. */
  close(chat, id) {
    const was = this.of(chat), i = was.tabs.findIndex((t) => t.id === id);
    if (i < 0) return;
    const tabs = was.tabs.filter((t) => t.id !== id);
    kept.delete(chat + '\0' + id);
    put(chat, { tabs, front: was.front === id ? (tabs[i] ?? tabs[i - 1])?.id ?? null : was.front, open: was.open && tabs.length > 0 });
  },
  /** The panel closed, its tabs kept; or open again. */
  shut(chat, open = false) { const was = this.of(chat); if (was.open !== open && was.tabs.length) put(chat, { ...was, open }); },
  forget(chat) { for (const k of kept.keys()) if (k.startsWith(chat + '\0')) kept.delete(k); if (this.of(chat) !== NONE) put(chat, NONE); },
  /** A chat replaced by another one (its agent changed while it was empty) hands over its tabs. */
  moveChat(from, to) { const was = this.of(from); if (was === NONE) return; this.forget(from); put(to, was); },
  /** What a tab's view keeps while another is in front (view-frame.tsx useKept): for as long as the tab is open. */
  keep(chat, id) { const k = chat + '\0' + id; if (!kept.has(k)) kept.set(k, new Map()); return kept.get(k); },
  /** What is typed in any open tab and gone with the window, in words (cant-keep.ts useCantKeep). */
  unsaved() { return [...kept.values()].flatMap((store) => [...store]).filter(([name, what]) => name.startsWith('cant-keep:') && what).map(([, what]) => what); },
  /** A renamed or moved file, or folder, in this machine's workspace: its tabs follow, not a linked machine's of the same name. */
  fileMoved(from, to) {
    load();
    const now = (p) => (p === from ? to : p.startsWith(from + '/') ? to + p.slice(from.length) : p);
    for (const [chat, v] of [...chats]) {
      if (!v.tabs.some((t) => t.kind === 'file' && !t.on && now(t.path) !== t.path)) continue;
      let front = v.front;
      const seen = new Set(), tabs = [];
      for (const t of v.tabs) {
        const own = t.kind === 'file' && !t.on, path = own ? now(t.path) : t.path, id = own ? 'file:' + path : t.id;
        if (id !== t.id) { const k = kept.get(chat + '\0' + t.id); kept.delete(chat + '\0' + t.id); if (k) kept.set(chat + '\0' + id, k); if (front === t.id) front = id; }
        if (!seen.has(id)) { seen.add(id); tabs.push(id === t.id ? t : { ...t, id, path }); }
      }
      put(chat, { ...v, tabs, front });
    }
  },
  /** The next tab drawn in front takes the focus (it was opened from the keyboard); taken once. */
  wantFocus(id) { wantsFocus = id; },
  takeFocus(id) { const yes = wantsFocus === id; if (yes) wantsFocus = null; return yes; },
};
globalThis.window?.addEventListener?.('p9-file-moved', (e) => panelTabs.fileMoved(e.detail.from, e.detail.to));

// The addresses previewUrl takes, told from a web page's without loading it.
export const LOCAL = /^https?:\/\/(localhost|127\.0\.0\.1|\[::1\])(:\d+)?([/?#]|$)/;
/** The machine a chat is on when that is not the one this window's P9 runs on, whose localhost a preview is; else ''. A chat's
 * machine that is not in the list is taken as another one. */
export const farMachine = (chat, machines) => (chat?.machineId && !machines?.some((m) => m.id === chat.machineId && m.local) ? chat.machineName || 'another machine' : '');
/** Where the files a chat names are: on, its machine's id ('' for the one this window's P9 runs on), and that machine's name.
 * null: which machine is not known, so nothing may be opened in its place. */
export const fileHome = (chat, machines) => {
  const own = machines?.find((m) => m.local);
  if (chat ? chat.machineId && chat.machineId !== own?.id : machines?.length > 1) return chat ? { on: chat.machineId, name: chat.machineName || 'another machine' } : null;
  return { on: '', name: own?.name === 'This computer' ? undefined : own?.name }; // the catalog's word until the name is read
};
let asked = Date.now();
/** What a tab is asked to show; n tells one asking from the last, so the same line or folder is gone to again. */
const at = (what) => ({ ...what, n: ++asked });
export const refTab = (n) => (n ? { id: 'ref:' + n, kind: 'ref', n } : { id: 'refs', kind: 'refs' });
/** home: the machine the file is on (fileHome), kept with the tab; none: this window's own. */
export const fileTab = (path, line, { on = '', name } = {}) => ({ id: 'file:' + (on && on + ':') + path, kind: 'file', path, on, ...(on && { name }), ...(line && { at: at({ line }) }) });
export const treeTab = (dir) => ({ id: 'tree', kind: 'tree', ...(dir !== undefined && { at: at({ dir }) }) });
export const artifactTab = (a) => ({ id: 'artifact:' + a.title, kind: 'artifact', name: a.title, at: at({ a }) });
/** A macro's preview (id: the macro's); opened again, its page loads again. */
export const previewTab = (id, url, name) => ({ id: 'preview:' + id, kind: 'preview', path: url, name, at: at({}) });
/** A page on localhost, on the machine P9 runs on: a preview tab, with no macro behind it. No url: the tab where one is typed. */
export const localTab = (url) => ({ id: 'preview:' + (url || 'new'), kind: 'preview', path: url ?? '', name: url ? new URL(url).host : 'Localhost', ...(url && { at: at({}) }) });
/** A web page: at is there only from the click that opened it, so a tab kept over a window reload loads nothing by itself. */
export const webTab = (url) => LOCAL.test(url) ? localTab(url) : ({ id: 'web:' + url, kind: 'web', path: url, name: new URL(url).hostname, at: at({}) });
export const changeTab = (path) => ({ id: 'change:' + path, kind: 'change', path });
