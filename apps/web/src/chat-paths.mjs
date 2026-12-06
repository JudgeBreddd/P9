// F10 b: file paths in a chat's reply, marked and turned into links once the daemon finds them (POST /chat/:id/paths).
// helpers.mjs loads this with the first reply drawn (its pathAsk holds what the desktop or the phone set), so none of it is
// in the shell's startup JS; the phone imports it directly.
import { esc, pathAsk } from './helpers.mjs';

// F10 b: a word in a reply that looks like a file path (in backticks, or plain text) is marked data-path; pathLinks turns
// the ones the daemon found (POST /chat/:id/paths) into links. Looks like one: no space, not a web link, has a letter, and
// starts with ~/ ./ ../ or /, or has a /, or ends in a dot and a short extension; :line or :line:col may follow.
export const pathLike = w => w.length >= 3 && w.length <= 300 && !/[\s<>"'`]/.test(w) && /[a-z]/i.test(w) && !/^([a-z][a-z0-9+.-]*:\/\/|www\.)/i.test(w) && !/^([a-z]\.)+[a-z]?$/i.test(w)
  && /^(~|\.\.?)?\/|[^/]\/[^/]|\.[a-z][a-z0-9]{0,7}(:\d+){0,2}$/i.test(w);
const pathSpan = w => { const m = /^(\(?)(.*?)([.,;:!?)]*)$/.exec(w); return pathLike(m[2]) ? `${esc(m[1])}<span data-path="${esc(m[2])}">${esc(m[2])}</span>${esc(m[3])}` : esc(w); };
// ponytail: plain text is matched per text piece, and marked cuts a piece at _ and ~, so an unquoted path with either is
// missed; one in backticks is always seen.
const pathText = t => t.tokens ? false : t.escaped ? t.text : t.text.split(/(\s+)/).map((w, i) => i % 2 ? w : pathSpan(w)).join('');
const pathCode = t => pathLike(t.text) ? `<code data-path="${esc(t.text)}">${esc(t.text)}</code>` : false;
// Each chat's answers, by the path as written: a found entry ({ type, rel, project, line... }), false (not there, or not
// one this screen opens yet), or null (asked).
const pathSeen = new Map(), unesc = v => v.replace(/&(amp|lt|gt|quot|#39);/g, (_, c) => ({ amp: '&', lt: '<', gt: '>', quot: '"', '#39': "'" })[c]);
export const pathFound = (chat, text) => pathSeen.get(chat)?.get(text) || null;
// A click found it gone: no link from the next draw on.
// Goes up whenever an answer changes what a draw links, so a screen that keeps unchanged blocks (the phone) draws them again.
export let pathsVersion = 0;
export const pathGone = (chat, text) => { pathSeen.get(chat)?.set(text, false); pathsVersion++; pathAsk.redraw(chat); };
export function pathLinks(html, chat) {
  if (!chat || !pathAsk.ask || !html.includes(' data-path="')) return html;
  const seen = pathSeen.get(chat) || pathSeen.set(chat, new Map()).get(chat), want = new Set();
  const out = html.replace(/ data-path="([^"]*)"/g, (m, v) => { const t = unesc(v), got = seen.get(t);
    if (got === undefined && want.size < 100) want.add(t);
    return got ? m + ` data-path-link data-path-chat="${esc(chat)}" role="link" tabindex="0" title="Open ${v}"` : m; });
  if (want.size) {
    const list = [...want]; list.forEach(t => seen.set(t, null));
    Promise.resolve(pathAsk.ask(chat, list)).catch(() => null).then(found => {
      // No answer: asked again on a later draw, half a minute on (not on every streamed token).
      if (!Array.isArray(found)) return setTimeout(() => list.forEach(t => seen.get(t) === null && seen.delete(t)), 30000);
      const by = new Map(found.map(f => [f.text, f]));
      list.forEach(t => seen.set(t, by.has(t) && pathAsk.usable(by.get(t)) ? by.get(t) : false));
      if (found.length) { pathsVersion++; pathAsk.redraw(chat); }
    });
  }
  return out;
}
// The files pane on its Workspace scope with every folder down to this one opened (K9's Apps Folder, a folder link in a reply).
export function openFilesAt(outer, folder) {
  const files = outer.files, parts = String(folder).split('/').filter(Boolean);
  files.scope = 'workspace';
  for (let i = 1; i <= parts.length; i++) files.open.add(parts.slice(0, i).join('/'));
  files.dirs = {};
  // The Files tool button only exists while a chat is open; without it, open the pane the way P9's toggleFiles does.
  const tool = document.querySelector('[data-tool=files]');
  if (!outer.S.files && tool) return void tool.click();
  if (!outer.S.files) { outer.S.files = true; const p = document.getElementById('files'); if (p) p.hidden = false; }
  outer.renderTree();
}
// The desktop (chat-view.mjs set pathAsk.outer): a text file or picture opens in P9's file window, a workspace folder in the
// files pane; others wait for the rest of the row. A click asks again (the file may have gone since the reply), then opens
// what is there now.
const outer = pathAsk.outer, OPENS = new Set(['text', 'image', 'dir']);
async function openPath(s, text) {
  const was = pathFound(s.id, text), now = await pathAsk.ask(s.id, [text]).catch(() => null), f = now?.[0];
  if (now && (!f || !pathAsk.usable(f) || f.type !== was?.type)) pathGone(s.id, text);
  if (!f || !pathAsk.usable(f) || f.type !== was?.type) return outer.toast({ kind: 'chat', txt: now ? text + ' is not there any more.' : 'P9 did not answer, so ' + text + ' did not open.', level: 'warn' }, true);
  if (f.type === 'dir') return openFilesAt(outer, f.rel);
  outer.openModal({ kind: 'file', name: f.project ? ':project-files/' + s.project + '/' + f.rel : f.rel, live: true, ...(f.line && { line: f.line }) });
}
if (outer) {
  Object.assign(pathAsk, {
    ask: (id, paths) => outer.liveChat.call('chatPaths', { id, paths }, { quiet: true }).then(r => r.status === 200 ? r.body.found : null),
    usable: f => typeof f.rel === 'string' && OPENS.has(f.type) && !(f.project && f.type !== 'text'),
  });
  const go = e => { const b = e.target.closest?.('[data-path-link]'), s = b && outer.S.sessions.find(x => x.id === b.dataset.pathChat);
    if (s && (e.type === 'click' || e.key === 'Enter')) { e.preventDefault(); openPath(s, b.dataset.path); } };
  document.addEventListener('click', go); document.addEventListener('keydown', go);
}
Object.assign(pathAsk, { text: pathText, code: pathCode, links: pathLinks });
