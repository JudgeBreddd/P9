// F10 b: file paths in a chat's reply, marked and turned into links once the daemon finds them (POST /chat/:id/paths).
// helpers.mjs loads this with the first reply drawn (its pathAsk holds what the desktop or the phone set), so none of it is
// in the shell's startup JS; the phone imports it directly.
import { linkReferences } from './next/github-reference.mjs';
import { esc, pathAsk, mdReply, webLink } from './helpers.mjs';
import { openWords } from './helpers-later.mjs';

// F10 b: a word in a reply that looks like a file path (in backticks, or plain text) is marked data-path; pathLinks turns
// the ones the daemon found (POST /chat/:id/paths) into links. Looks like one: no space, not a web link, has a letter, and
// starts with ~/ ./ ../ or /, or a Windows drive (C:\work), or has a /, or ends in a dot and a short extension; :line or
// :line:col may follow. A share (\\server\share) is not one by its start.
export const pathLike = w => w.length >= 3 && w.length <= 300 && !/[\s<>"'`]/.test(w) && /[a-z]/i.test(w) && !/^([a-z][a-z0-9+.-]*:\/\/|www\.)/i.test(w) && !/^([a-z]\.)+[a-z]?$/i.test(w)
  && /^(~|\.\.?)?\/|^[a-z]:\\[^\\]|[^/]\/[^/]|\.[a-z][a-z0-9]{0,7}(:\d+){0,2}$/i.test(w);
const pathSpan = w => { const m = /^(\(?)(.*?)([.,;:!?)]*)$/.exec(w); return pathLike(m[2]) ? `${esc(m[1])}<span data-path="${esc(m[2])}">${esc(m[2])}</span>${esc(m[3])}` : esc(w); };
// ponytail: plain text is matched per text piece, and marked cuts a piece at _ and ~, so an unquoted path with either is
// missed; one in backticks is always seen.
const pathText = t => t.tokens ? false : t.escaped ? t.text : t.text.split(/(\s+)/).map((w, i) => i % 2 ? w : pathSpan(w)).join('');
// On another computer (two backslashes first) a folder's name often has a space, and the backticks say where the path ends.
const pathCode = t => pathLike(/^\\\\\S/.test(t.text) ? t.text.replace(/ /g, '_') : t.text) ? `<code data-path="${esc(t.text)}">${esc(t.text)}</code>` : false;
// A markdown link that is not a web address (helpers.mjs's textLink, the fallback, until this file loads): dead text with its target as a
// title, and when the target is a path (file:// too) marked like the rest, so a found one is a link. Any other scheme
// (javascript:, mailto:...) stays dead; one letter before the colon is a Windows drive.
// A file URL's path: file:///C:/x is the Windows path C:/x (a drive letter after the slash), file:///srv/x stays /srv/x.
// The target is percent-decoded (release%20notes.md is "release notes.md"), and since it was written as a target, a space
// is fine: it needs only a letter, no line break or quote, and not to be a page anchor.
const targetLike = p => p.length <= 300 && /[a-z]/i.test(p) && !/[\n<>"]|^#/.test(p);
const pathLink = function (t) { const url = /^file:\/\//i.test(t.href); let p = url ? t.href.slice(7) : t.href;
  try { p = decodeURIComponent(p); } catch {}
  if (url) p = p.replace(/^\/([a-z]:[\\/])/i, '$1');
  const at = !/^[a-z][a-z\d+.-]+:/i.test(p) && targetLike(p) ? ` data-path="${esc(p)}"` : '';
  return `<span class="link" title="${esc(t.href)}"${at}>${this.parser.parseInline(t.tokens)}</span>`; };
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
    // ask: on another computer, which P9 has not looked at; the click asks the user first (files.tsx openReplyPath).
    return got ? m + ` data-path-link data-path-chat="${esc(chat)}" role="link" tabindex="0" title="${got.type === 'ask' ? esc('On \\\\' + got.server + '. P9 has not looked at it.') + '" data-path-ask="' : 'Open ' + v}"` : m; });
  if (want.size) {
    const list = [...want]; list.forEach(t => seen.set(t, null));
    Promise.resolve(pathAsk.ask(chat, list)).catch(() => null).then(found => {
      // No answer: asked again on a later draw, half a minute on (not on every streamed token).
      if (!Array.isArray(found)) return setTimeout(() => list.forEach(t => seen.get(t) === null && seen.delete(t)), 30000);
      const by = new Map(found.map(f => [f.text, f]));
      list.forEach(t => seen.set(t, by.has(t) && pathAsk.usable(by.get(t), chat) ? by.get(t) : false));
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
// The desktop: a text file opens in P9's file window to read and edit, a picture or an svg
// there as a picture, a workspace folder in the files pane; a pdf or any other kind goes to main (p9:open-found), which asks
// the daemon again (a remote chat's file comes over the tunnel first) and shows a pdf in its own window or opens the rest in
// this computer's default app. A file outside the
// workspace (Unrestricted mode, no rel) opens by its real path; the daemon checks the mode again at each read and save.
// A click asks again (the file may have gone since the reply), then opens what is there now.
// A click on a path link asks the daemon again, since the file may have gone since the reply: the found entry while it is
// still the kind the reply named, 'gone' (the link drops) or null (no answer). missWords: the toast for the last two; where: the machine asked, by its name.
export async function askAgain(id, text) {
  const was = pathFound(id, text), now = await pathAsk.ask(id, [text]).catch(() => null), f = now?.[0];
  if (!now) return null;
  return f && pathAsk.usable(f, id) && f.type === was?.type ? f : (pathGone(id, text), 'gone');
}
// A path on another computer, looked at after the user's yes to that path (look): the found entry, or null.
export const lookAt = (id, text, look) => pathAsk.ask(id, [text], look).then(r => r?.[0] ?? null, () => null);
// closed: a linked machine finds a file outside its workspace only under a rule, so the answer may be that, not a missing file.
export const missWords = (text, miss, where, closed) => miss ? text + (closed ? ' is not on ' + where + ' any more, or closed to this chat. ' + openWords('outside-folder', where, true) : where ? ' is not on ' + where + ' any more.' : ' is not there any more.') : (where || 'P9') + ' did not answer, so ' + text + ' did not open.';
// A pdf or any other kind, sent to main (p9:open-found); both screens. Null once it opened, else the toast's words.
// toast: a big file on another machine is copied here first, so say so when it takes a while, and nobody clicks again.
// Only for a linked machine's file (on: its id, name) or on a remote (main's p9:server names a host), asked once the open is slow: a
// slow open here copies nothing. coming(words, stop): says it with a Stop button, and gives back what takes it away.
export async function openFound(id, text, toast, { look, on, name, coming } = {}) {
  let done = false, close;
  const say = words => { if (!done) close = coming ? coming(words, () => window.p9.stopFound(id, text, on || undefined).catch(() => {})) : toast({ kind: 'chat', txt: words, level: 'ok' }, true); };
  const slow = setTimeout(() => on ? say(comingFrom(text, name)) : window.p9.server?.().then(s => s?.host && say(text + ' is opening: a file on the server is copied here first.'), () => {}), 1500);
  const r = await window.p9.openFound(id, text, look, ...(on ? [on] : [])).catch(() => null);
  done = true; clearTimeout(slow); close?.();
  if (r?.why === 'stopped') return toast({ kind: 'chat', txt: stoppedWords(text), level: 'ok', plain: true }, true), null;
  if (r?.why === 'too-big') return text + ' is over 1 GiB. Open it on ' + (name || 'the server') + '.';
  if (on && r?.why === 'daemon-unavailable') return text + ' did not open: ' + name + ' did not answer.';
  if (on && ['not-linked', 'sign-in-file', 'outside-folder'].includes(r?.why)) return openWords(r.why, name, true);
  return r?.opened ? null : text + (r?.why === 'no-app' ? ' has no app on this computer to open it.'
    : r?.why === 'program' ? ' did not open: P9 never runs a program from a link.' : ' did not open.');
}
export const comingFrom = (text, name) => text + ' is coming from ' + name + '.', stoppedWords = text => 'P9 stopped ' + text + '. Nothing was opened.';
const outer = pathAsk.outer, OPENS = new Set(['text', 'image', 'svg', 'pdf', 'other', 'dir']);
async function openPath(s, text) {
  const f = await askAgain(s.id, text);
  if (!f?.type) return outer.toast({ kind: 'chat', txt: missWords(text, f), level: 'warn' }, true);
  if (f.type === 'dir') return openFilesAt(outer, f.rel);
  if (f.type === 'pdf' || f.type === 'other') { const why = await openFound(s.id, text, outer.toast); return why && outer.toast({ kind: 'chat', txt: why, level: 'warn' }, true); }
  // A picture's window reads the image route, a text file's the file route; svg takes the image route by its name.
  const name = f.rel === undefined ? f.real : f.project ? ':project-files/' + s.project + '/' + f.rel : f.rel;
  outer.openModal({ kind: 'file', name, live: true, ...(f.line && { line: f.line }) });
}
if (outer) {
  Object.assign(pathAsk, {
    ask: (id, paths) => outer.liveChat.call('chatPaths', { id, paths }, { quiet: true }).then(r => r.status === 200 ? r.body.found : null),
    // f.chat (a file in the chat's own temp or attachments folder) opens on /next only: the old screen shows it as text.
    usable: f => !f.chat && OPENS.has(f.type) && (f.type === 'dir' ? typeof f.rel === 'string' && !f.project : typeof f.rel === 'string' || typeof f.real === 'string'),
  });
  const go = e => { const b = e.target.closest?.('[data-path-link]'), s = b && outer.S.sessions.find(x => x.id === b.dataset.pathChat);
    if (s && (e.type === 'click' || e.key === 'Enter')) { e.preventDefault(); openPath(s, b.dataset.path); } };
  document.addEventListener('click', go); document.addEventListener('keydown', go);
}
Object.assign(pathAsk, { text: pathText, code: pathCode, links: (html, chat, github) => {
  const linked = pathLinks(html, chat);
  return github ? linkReferences(linked) : linked;
} });
// A web address keeps the renderer helpers.mjs set: returning false falls back to it.
const replyLink = function (t) { return !webLink(t.href) && pathLink.call(this, t); };
mdReply.use({ renderer: { link: replyLink } });
