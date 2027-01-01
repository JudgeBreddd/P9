// The side panel's tabs (side-panel.tsx draws them): each chat keeps its own, the one in front, and whether the panel is
// open, on this device. No React here: it is in the first bundle, and node tests it.
// A tab: { id, kind, name?, path?, n?, share? } is kept; at (what it was last asked to show) and fresh (its dot) live in memory only.
const KEY = 'p9-next-tabs', MOST = 30, KINDS = ['ref', 'refs', 'file', 'tree', 'artifact', 'change', 'preview', 'web'];
/** A kept file tab's own machine, when that one's id was not read before the tab was kept. */
const UNREAD = '?';
const NONE = Object.freeze({ tabs: Object.freeze([]), front: null, open: false });
const chats = new Map(), heard = new Set(), kept = new Map();
let read = false, wantsFocus = null;

const stored = () => { try { const v = JSON.parse(globalThis.localStorage?.getItem(KEY) ?? '[]'); return Array.isArray(v) ? v : []; } catch { return []; } };
const sound = (v) => {
  const tabs = (Array.isArray(v?.tabs) ? v.tabs : []).filter((t) => t && typeof t.id === 'string' && KINDS.includes(t.kind))
    .map((t) => (t.kind === 'file' && t.on === '' && !t.own ? { ...t, own: UNREAD } : t));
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
    if (next.share && !quiet) next.at ??= at({}); // the user opened it: it does not wait
    put(chat, { tabs: old ? was.tabs.map((t) => (t === old ? next : t)) : [...was.tabs, next], front: behind ? was.front : tab.id, open: true });
  },
  /** The machine a preview's page was opened on (the remote's name, '' for this computer): the tab loads by itself only there. */
  openedOn(chat, id, on, more) { const was = this.of(chat); if (was.tabs.some((t) => t.id === id && t.on !== on)) put(chat, { ...was, tabs: was.tabs.map((t) => (t.id === id ? { ...t, on, ...more } : t)) }); },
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
  /** This window's machine is known (own: its id): open file tabs of its own files name it, and one of another machine's gets
   * that machine in its id, so the same path can be open on both. */
  ownRead(own, name) {
    load();
    for (const [chat, v] of [...chats]) {
      let front = v.front;
      const tabs = new Map();
      for (const t of v.tabs) {
        const at = t.kind === 'file' && t.on !== undefined && t.own !== UNREAD ? t.on || t.own || own : null;
        const now = at === null || (at === own ? !t.on && t.own === own : t.on) ? t : at === own ? { ...t, id: 'file:' + t.path, on: '', own, name } : { ...t, id: 'file:' + at + ':' + t.path, on: at, own: undefined };
        if (front === t.id) front = now.id;
        const same = tabs.get(now.id);
        if (!same) tabs.set(now.id, now); else if (now.share && !same.share) tabs.set(now.id, { ...same, share: true });
      }
      if (v.tabs.some((t) => tabs.get(t.id) !== t)) put(chat, { ...v, tabs: [...tabs.values()], front });
    }
  },
  /** A renamed or moved file, or folder, in this machine's workspace (own: its id): its tabs follow, not another machine's of the same name. */
  fileMoved(from, to, own) {
    load();
    const ours = (t) => t.kind === 'file' && (t.on ? t.on === own : !t.own || !own || t.own === own);
    const now = (p) => (p === from ? to : p.startsWith(from + '/') ? to + p.slice(from.length) : p);
    for (const [chat, v] of [...chats]) {
      if (!v.tabs.some((t) => ours(t) && now(t.path) !== t.path)) continue;
      let front = v.front;
      const seen = new Set(), tabs = [];
      for (const t of v.tabs) {
        const path = ours(t) ? now(t.path) : t.path, id = path === t.path ? t.id : t.id.slice(0, -t.path.length) + path;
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
globalThis.window?.addEventListener?.('p9-file-moved', (e) => panelTabs.fileMoved(e.detail.from, e.detail.to, e.detail.own));

// The addresses previewUrl takes, told from a web page's without loading it.
export const LOCAL = /^https?:\/\/(localhost|127\.0\.0\.1|\[::1\])(:\d+)?([/?#]|$)/;
/** The machine a chat is on when that is not the one this window's P9 runs on, whose localhost a preview is; else ''. A chat's
 * machine that is not in the list is taken as another one. */
export const farMachine = (chat, machines) => (chat?.machineId && !machines?.some((m) => m.id === chat.machineId && m.local) ? chat.machineName || 'another machine' : '');
/** Where the files a chat names are: on, its machine's id ('' for the one this window's P9 runs on, whose id is own once read), and that machine's name.
 * null: which machine is not known, so nothing may be opened in its place. */
export const fileHome = (chat, machines) => {
  const own = machines?.find((m) => m.local);
  if (chat ? chat.machineId && chat.machineId !== own?.id : machines?.length > 1) return chat ? { on: chat.machineId, name: chat.machineName || 'another machine' } : null;
  // The catalog's words until this machine's id and name are read.
  return { on: '', name: own?.name === 'This computer' ? undefined : own?.name, ...(own && own.id !== 'local' && { own: own.id }),
    ...(own?.id === 'local' && own.status && own.status !== 'connected' && { asking: true }) }; // it has not answered yet
};
/** Where a file tab's file is. A tab keeps its machine by id: this window can be on another P9 when the tab comes back, and
 * '' is then another machine. null: not known (now), so nothing is read. home, own: the chat's machine and this window's (fileHome).
 * A tab kept from before tabs had a machine is the chat's, or this window's with typed text here (typed). */
export const tabHome = (t, { home, own }, typed = false) => {
  const at = t.on || t.own;
  if (t.on === undefined) return typed ? own : home;
  if (!at || at === own.own || (at === UNREAD && !own.own && !own.asking)) return own;
  return at === UNREAD || !own.own ? null : { on: at, name: t.name || 'another machine' };
};
/** Where files.tsx puts a kept draft: key, its place and name in the window that kept it; on, that window's machine; own, this
 * one's. null: wait until own is read. */
export const draftAt = (key, on, own) => {
  if (!on) return key;
  if (!own) return null;
  if (key.startsWith('far:')) return key.startsWith('far:' + own) ? key.slice(4 + own.length) : key;
  return on === own ? key : 'far:' + on + key;
};
let asked = Date.now();
/** What a tab is asked to show; n tells one asking from the last, so the same line or folder is gone to again. */
const at = (what) => ({ ...what, n: ++asked });
export const refTab = (n) => (n ? { id: 'ref:' + n, kind: 'ref', n } : { id: 'refs', kind: 'refs' });
/** home: the machine the file is on (fileHome), kept with the tab; none: this window's own. share: on another computer, which the
 * user was asked about before it was opened (files.tsx openReplyPath), kept with the tab: after a reload it waits for a press. */
export const fileTab = (path, line, { on = '', name, own } = {}, share = false) => ({ id: 'file:' + (on && on + ':') + path, kind: 'file', path, on, own, name, ...(share && { share }), ...(line && { at: at({ line }) }) });
export const treeTab = (dir) => ({ id: 'tree', kind: 'tree', ...(dir !== undefined && { at: at({ dir }) }) });
export const artifactTab = (a) => ({ id: 'artifact:' + a.title, kind: 'artifact', name: a.title, at: at({ a }) });
/** A macro's preview (id: the macro's); opened again, its page loads again. */
export const previewTab = (id, url, name) => ({ id: 'preview:' + id, kind: 'preview', path: url, name, at: at({}) });
/** A page on localhost, on the machine P9 runs on: a preview tab, with no macro behind it. No url: the tab where one is typed. */
export const localTab = (url) => ({ id: 'preview:' + (url || 'new'), kind: 'preview', path: url ?? '', name: url ? new URL(url).host : 'Localhost', ...(url && { at: at({}) }) });
/** A web page: at is there only from the click that opened it, so a tab kept over a window reload loads nothing by itself. */
export const webTab = (url) => LOCAL.test(url) ? localTab(url) : ({ id: 'web:' + url, kind: 'web', path: url, name: new URL(url).hostname, at: at({}) });
export const changeTab = (path) => ({ id: 'change:' + path, kind: 'change', path });
