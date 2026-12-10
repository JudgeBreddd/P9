// One widget per Mission Control section in the space (overview.space): its text, links, checklists and buttons. A section
// that is one of P9's built-in panels (s.widget), and each data tile and card a section holds, are their own widgets
// (widgets/*.mjs), so a section left with nothing of its own draws no tile. A button opens its run panel (run.mjs); links
// are real links that K9 opens through bridge.openLink. Round 5a fix (2026-11-30): a section's Quick note is a form that
// saves through P9's noteCreate, with Add a file (a small text file goes into the note; any other file is kept as it is through P9's noteAttach, phase 8), and its folders are rows that open their newest files
// (P9's folder and folderFile); quick-note.mjs holds the rules.
import { esc } from '../html.mjs';
import { icon } from '../icons.mjs';
import { aboutOf, infoButton, minLine } from './data.mjs';
import { web } from './apps.mjs';
import { todoHtml, todoGroups, markFor, setBody, todoWords } from '../todo.mjs';
import { quickNotePath, quickNoteWords, noteContent, fileForNote, withFileText, readable, attachPath, attachWords, fileBase64 } from '../quick-note.mjs';
import { archivable, archiveWords } from '../folder-archive.mjs';

const list = (v) => (Array.isArray(v) ? v : []);

// What else P9 draws inside a section that K9 has no widget for yet: shown by name. Cards, data tiles and P9's panels
// (waiting, usage, apps, primary) are widgets of their own.
const OWN = new Set(['waiting', 'usage', 'apps', 'primary']);
const ID = /^[a-z0-9][a-z0-9-]{0,63}$/i;
// Checklists with an id are drawn as to-do rows (phase 8, todo.mjs); one without stays a name.
const cksOf = (s) => list(s.checklists).filter((c) => c?.title && typeof c.id === 'string' && ID.test(c.id));
const TODO_ROWS = 5; // a to-do list is about as tall as five list rows (the size estimate)
const live = (s) => [
  ...list(s.checklists).filter((x) => x?.title && !cksOf(s).includes(x)).map((x) => ({ kind: 'checklist', title: x.title })),
  ...list(s.widgets).filter((w) => typeof w === 'string' && w && !OWN.has(w)).map((w) => ({ kind: 'widget', title: w[0].toUpperCase() + w.slice(1) })),
];
const foldersOf = (s) => list(s.folders).filter((f) => f?.title && typeof f.id === 'string' && ID.test(f.id));
// The section's Quick note, when P9 gave one K9 can send back: { root, path }.
const quickOf = (s) => (typeof s.quick_note?.root === 'string' && typeof s.quick_note?.path === 'string' && s.quick_note.path ? s.quick_note : null);
const QN_ROWS = 6; // the form is about as tall as six list rows (the size estimate)
// Text typed but not saved, per section, for this page only (a closed pop-up or a redrawn tile gets it back).
const drafts = new Map();
const buttonsOf = (s, d) => list(d.scripts).filter((b) => b?.section === s.id && !b.hidden && b.id);
export const shapeOf = (s, d) => ({ links: list(s.links).filter((l) => web(l?.url)).length, buttons: buttonsOf(s, d).length,
  live: live(s).length + foldersOf(s).length + cksOf(s).length * TODO_ROWS + (quickOf(s) ? QN_ROWS : 0), text: String(s.text ?? '').length });
// A section that is only text beside its cards or data tiles draws no tile of its own: its text goes on the first of them.
// Returns that card's or tile's id, or null.
export const foldedInto = (s, d) => {
  const sh = shapeOf(s, d);
  return sh.links || sh.buttons || sh.live || !sh.text ? null : [...list(s.cards), ...list(s.data)].find((x) => x?.id)?.id ?? null;
};

export default {
  type: 'section',
  label: 'Section',
  instances: (d) => list(d.space).filter((s) => s && s.id && !s.widget).flatMap((s) => {
    const shape = shapeOf(s, d);
    if (!shape.links && !shape.buttons && !shape.live && (!shape.text || foldedInto(s, d))) return [];
    const tone = shape.live ? 'live' : shape.buttons >= 5 ? 'act' : shape.links >= 5 ? 'list' : 'note';
    // Text behind the (i) takes no room, so it doesn't make the tile taller; a section that is only text shows it.
    const sized = shape.links || shape.buttons || shape.live ? { ...shape, text: 0 } : shape;
    // form: a Minimal tile with a Quick note opens as a pop-up, not the peek (round 5a fix 2).
    return [{ key: 'section:' + s.id, place: s.place, id: s.id, title: s.title || s.id, shape: sized, tone, ...(quickOf(s) ? { form: true } : {}) }];
  }),
  render(inst, d, view) {
    const s = list(d.space).find((x) => x?.id === inst.id);
    if (!s) return '<p class="k9-text">This section is no longer in the space.</p>';
    const title = s.title || s.id, buttons = buttonsOf(s, d), links = list(s.links).filter((l) => web(l?.url)), slots = live(s), folders = foldersOf(s), qn = quickOf(s), cks = cksOf(s);
    if (view === 'min') {
      const n = (k, one, many) => (k ? `${k} ${k === 1 ? one : many}` : '');
      const sum = [qn ? 'Quick note' : '', n(buttons.length, 'button', 'buttons'), n(links.length, 'link', 'links'), ...[...cks, ...folders, ...slots].slice(0, 2).map((x) => x.title)].filter(Boolean).join(' · ');
      return minLine(title, s.icon, sum || String(s.text ?? '').slice(0, 80));
    }
    const mark = s.icon ? esc(s.icon) : esc(String(title).slice(0, 1).toUpperCase());
    const tucked = s.text && (buttons.length || links.length || slots.length || folders.length || cks.length || qn); // only text: the text is the tile
    const qid = 'k9-qn-' + esc(s.id);
    return `<header class="k9-head"><span class="k9-icon" aria-hidden="true">${mark}</span><h2>${esc(title)}</h2>${tucked ? infoButton(title) : ''}</header>`
      + (tucked ? aboutOf(s.text) : s.text ? `<p class="k9-text">${esc(s.text)}</p>` : '')
      + (qn ? `<form class="k9-qn" data-k9s="form" novalidate>`
        + `<label class="k9-qn-l" for="${qid}-t">Title</label><input id="${qid}-t" class="k9-qn-in" name="title" maxlength="100" autocomplete="off" enterkeyhint="next">`
        + `<label class="k9-qn-l" for="${qid}-b">Note</label><textarea id="${qid}-b" class="k9-qn-in" name="body" rows="4" maxlength="60000"></textarea>`
        + `<div class="k9-qn-bar"><button type="submit" class="k9-action is-primary">Save to ${esc(qn.path.split('/').pop())}</button>`
        + `<label class="k9-action k9-qn-file">${icon('paperclip')}<span>Add a file</span><input type="file" name="file" multiple data-k9s="file"></label></div>`
        + `<p class="k9-note k9-qn-say" role="status" aria-live="polite">A new note in ${esc(qn.path)}. A note with the same title is never replaced.</p></form>` : '')
      + cks.map((c) => `<section class="k9-todos" data-k9s="ck" data-id="${esc(c.id)}"><h3 class="k9-todo-h" tabindex="-1">${esc(c.title)}</h3>`
        + '<div data-k9s="ck-body"><p class="k9-note">Loading…</p></div><p class="k9-todo-live" role="status" aria-live="polite" data-k9s="ck-live"></p></section>').join('')
      + (folders.length ? `<ul class="k9-rows k9-folders">${folders.map((f, i) => `<li><button type="button" class="k9-wrow" data-k9s="folder" data-i="${i}" aria-expanded="false">`
        + `<span class="k9-wrow-i">${icon('folder')}</span><span class="k9-wrow-t"><span>${esc(f.title)}</span><small data-k9s-count>…</small></span></button>`
        + `<div class="k9-fold-list" data-k9s="files" hidden></div><p class="k9-fold-live" role="status" aria-live="polite" data-k9s="fold-live"></p></li>`).join('')}</ul>` : '')
      + (slots.length ? `<ul class="k9-slots">${slots.map((x) => `<li>${icon(x.kind)}<span>${esc(x.title)}</span></li>`).join('')}</ul>` : '')
      + (links.length ? `<ul class="k9-links">${links.map((l) => `<li><a class="k9-link" href="${esc(l.url)}" target="_blank" rel="noopener noreferrer" title="${esc(l.url)}"><span>${esc(l.title || l.url)}</span>${icon('out')}</a></li>`).join('')}</ul>` : '')
      + (buttons.length ? `<ul class="k9-chips" aria-label="Buttons">${buttons.map((b) => `<li><button type="button" class="k9-chip" data-k9="run"${b.url ? ' data-k9-link' : ''} data-id="${esc(b.id)}" title="${esc(b.desc)}"><span aria-hidden="true">${esc(b.icon)}</span>${esc(b.title)}</button></li>`).join('')}</ul>` : '')
      + '<div data-k9-runbox></div>';
  },
  mount(box, inst, ctx) {
    const d = ctx.data, bridge = ctx.bridge, s = list(d?.space).find((x) => x?.id === inst.id);
    if (!s || !bridge?.mission || ctx.view === 'min') return () => {};
    const qn = quickOf(s), folders = foldersOf(s), form = box.querySelector('[data-k9s="form"]');
    const ask = (action, payload) => Promise.resolve().then(() => bridge.mission(action, payload)).catch(() => null);
    let gone = false, saving = false, held = 0;
    // A write in flight marks the tile, so the board's own refresh (k9.mjs) waits for it instead of redrawing under it.
    const hold = (on) => { held = Math.max(0, held + (on ? 1 : -1)); if (held) box.dataset.k9Busy = '1'; else delete box.dataset.k9Busy; };
    const draft = qn && drafts.get(s.id);
    if (form && draft) { form.elements.title.value = draft.title; form.elements.body.value = draft.body; }
    const counts = () => folders.forEach((f, i) => ask('folder', { id: f.id }).then((r) => {
      const c = !gone && box.querySelector(`[data-k9s="folder"][data-i="${i}"] [data-k9s-count]`);
      if (c) c.textContent = r?.status === 200 ? `${r.body.total} ${r.body.total === 1 ? 'file' : 'files'}` : 'could not list it';
    }));
    counts();
    const say = (text, bad = false) => { const p = form?.querySelector('.k9-qn-say'); if (p) { p.textContent = text; p.classList.toggle('k9-bad', bad); } };
    // One picked or dropped file: the first small text file goes into the note; any other file (a second text file
    // too) is kept as it is in the quick note folder through P9's noteAttach (phase 8). Gives { text, bad }.
    const takeOne = async (file, textTaken) => {
      const ok = fileForNote(file);
      if (!ok.ok) return { text: ok.why, bad: true };
      if (!ok.title || textTaken) {
        const path = attachPath(qn.path, file.name);
        if (!path) return { text: `${file.name} needs a name P9 can use. Rename it, then add it again.`, bad: true };
        const data = await fileBase64(file).catch(() => null);
        if (gone) return null;
        if (data === null) return { text: `${file.name} could not be read.`, bad: true };
        const r = await ask('noteAttach', { root: qn.root, path, data });
        return { text: attachWords(r, path, qn), bad: r?.status !== 201, saved: r?.status === 201 };
      }
      const text = await file.text().catch(() => null);
      if (gone) return null;
      if (text === null) return { text: `${file.name} could not be read.`, bad: true };
      if (!form.elements.title.value.trim()) form.elements.title.value = ok.title;
      form.elements.body.value = withFileText(form.elements.body.value, text);
      return { text: `${file.name} is in the note. Save to keep it.`, bad: false, note: true };
    };
    let taking = false; // one batch of files at a time: a second drop while one is sending is refused with a sentence
    const takeFiles = async (files) => {
      if (!form || !files.length) return;
      if (taking) { say('Still adding the last files. Try again when they are done.', true); return; }
      taking = true; hold(true);
      say(files.length > 1 ? `Adding ${files.length} files…` : `Adding ${files[0].name}…`);
      const out = [];
      let textTaken = false, saved = false;
      try {
        for (const f of files) {
          const r = await takeOne(f, textTaken);
          if (!r) return; // the tile went away
          textTaken ||= !!r.note; saved ||= !!r.saved;
          out.push(r);
        }
      } finally { taking = false; hold(false); }
      say(out.map((r) => r.text).join(' '), out.some((r) => r.bad));
      if (saved) { counts(); box.querySelectorAll('[data-k9s="folder"][aria-expanded="true"]').forEach((b) => openFolder(b, true)); }
    };
    const onSubmit = async (e) => {
      e.preventDefault();
      if (saving) return;
      const first = form.elements.body.value.split('\n').map((x) => x.trim()).find(Boolean) ?? ''; // no title: the note's first line names it
      const file = quickNotePath(qn.path, form.elements.title.value.trim() || first.slice(0, 100));
      if (!file) { say('Type a note first.', true); return form.elements.body.focus(); }
      saving = true; hold(true); form.querySelector('[type="submit"]').disabled = true; say('Saving…');
      const sent = { title: form.elements.title.value, body: form.elements.body.value }; // what this save holds
      const r = await ask('noteCreate', { root: qn.root, path: file, content: noteContent(sent.body) });
      saving = false; hold(false);
      if (gone) return;
      form.querySelector('[type="submit"]').disabled = false;
      if (r?.status !== 201) return say(quickNoteWords(r, file, qn), true);
      // Typed or dropped more while P9 was saving: that newer text stays in the form, and the pop-up stays open for it.
      const same = form.elements.title.value === sent.title && form.elements.body.value === sent.body;
      say(quickNoteWords(r, file, qn) + (same ? '' : ' What you added since is still here.'), false);
      if (same) { drafts.delete(s.id); form.reset(); if (ctx.done) return ctx.done(quickNoteWords(r, file, qn)); }
      counts(); box.querySelectorAll('[data-k9s="folder"][aria-expanded="true"]').forEach((b) => openFolder(b, true));
    };
    // A folder row opens its newest files under it; a text file opens its text; Back returns to the list.
    const SHOWN = 8;
    const listed = new Map(), fsay = new Map(); // folder index -> files shown; -> last Archive / Undo result { ok, text, undo?, name }
    let archiving = false;
    // keepSay: Archive / Undo and Back (the list has not changed) keep the result line; a save or an attach drops it,
    // so Undo never sits above a list that has changed since.
    const openFolder = async (b, again = false, keepSay = false) => {
      const i = +b.dataset.i, f = folders[i], out = b.parentElement.querySelector('[data-k9s="files"]');
      if (!f || !out) return;
      if (!keepSay) fsay.delete(i);
      if (!again && b.getAttribute('aria-expanded') === 'true') { b.setAttribute('aria-expanded', 'false'); out.hidden = true; return; }
      b.setAttribute('aria-expanded', 'true'); out.hidden = false; out.innerHTML = '<p class="k9-note">Reading…</p>';
      const r = await ask('folder', { id: f.id });
      if (gone) return;
      if (r?.status !== 200) { out.innerHTML = `<p class="k9-note k9-bad">P9 could not list ${esc(f.title)} (${esc(r?.body?.error || r?.status || 'no answer')}).</p>`; return; }
      const files = list(r.body.files), w = fsay.get(i);
      listed.set(i, files.slice(0, SHOWN));
      // the last Archive / Undo result sits above the files, with Undo while the moved file can go back
      out.innerHTML = (w ? `<p class="k9-note k9-fold-say${w.ok ? '' : ' k9-bad'}">${esc(w.text)}${w.undo ? ` <button type="button" class="k9-action k9-fold-undo" data-k9s="file-unarchive">${icon('back')}<span>Undo</span></button>` : ''}</p>` : '')
        + (files.length ? `<ul class="k9-fold-files">${files.slice(0, SHOWN).map((x, j) => `<li>${readable(x.path)
        ? `<button type="button" class="k9-fold-file" data-k9s="file-open" data-j="${j}">${esc(x.name ?? x.path)}</button>`
        : `<span class="k9-fold-file is-plain" title="Open it on the PC">${esc(x.name ?? x.path)}</span>`}`
        + (archivable(f, x) ? `<button type="button" class="k9-fold-arch" data-k9s="file-archive" data-j="${j}" aria-label="Archive ${esc(x.name)}" title="Archive: move it to ${esc(f.archive)}">${icon('archive')}</button>` : '') + '</li>').join('')}</ul>`
        + (r.body.total > SHOWN ? `<p class="k9-note">and ${r.body.total - SHOWN} more</p>` : '')
        : '<p class="k9-note">Nothing here.</p>');
      out.dataset.files = JSON.stringify(files.slice(0, SHOWN).map((x) => x.path));
    };
    // Archive (phase 8): one file moves into the folder's archive subfolder through P9's folderArchive; Undo moves it back.
    // The list is read again after each press, so a refusal shows the folder as it is now.
    const archive = async (t, back) => {
      const out = t.closest('[data-k9s="files"]'), b = out?.parentElement.querySelector('[data-k9s="folder"]'), i = +b?.dataset.i, f = folders[i];
      if (!f || archiving) return;
      const x = back ? null : listed.get(i)?.[+t.dataset.j], path = back ? fsay.get(i)?.undo : x?.path;
      const name = back ? fsay.get(i)?.name : x?.name;
      if (!path || !name) return;
      archiving = true; hold(true); out.querySelectorAll('button').forEach((y) => { y.disabled = true; });
      const r = await ask('folderArchive', back ? { id: f.id, path, back: true } : { id: f.id, path });
      archiving = false; hold(false);
      if (gone) return;
      const w = archiveWords(r, name, f.archive, back);
      fsay.set(i, { ...w, name });
      await openFolder(b, true, true);
      if (gone) return;
      counts();
      const at = document.activeElement;
      if (!at || at === document.body || b.parentElement.contains(at)) (out.querySelector('[data-k9s="file-unarchive"]') ?? b).focus();
      const live = b.parentElement.querySelector('[data-k9s="fold-live"]');
      if (live) { live.textContent = ''; requestAnimationFrame(() => { if (!gone) live.textContent = w.text; }); }
    };
    const openFile = async (btn) => {
      const out = btn.closest('[data-k9s="files"]'), b = out?.parentElement.querySelector('[data-k9s="folder"]'), f = folders[+b?.dataset.i];
      const path = JSON.parse(out?.dataset.files || '[]')[+btn.dataset.j];
      if (!f || !path) return;
      const r = await ask('folderFile', { id: f.id, path });
      if (gone) return;
      out.innerHTML = `<div class="k9-fold-read"><button type="button" class="k9-action" data-k9s="back">${icon('back')}<span>Back</span></button>`
        + `<p class="k9-fold-name">${esc(path.split('/').pop())}</p>`
        + (r?.status === 200 ? `<pre class="k9-fold-text">${esc(String(r.body.text ?? ''))}</pre>` : `<p class="k9-note k9-bad">Could not read it (${esc(r?.body?.error || r?.status || 'no answer')}).</p>`) + '</div>';
      out.querySelector('[data-k9s="back"]')?.focus();
    };
    // To-do rows (phase 8): each checklist's rows from P9; a press writes one mark through checklistSet (over the hash
    // read), then the list is read again, so a conflict or a refusal shows the file as it is now. Undo writes the old mark.
    const cks = new Map(); // id -> { answer, error, say, busy } (a failed read again keeps the last answer, error beside it)
    const ckBox = (id) => [...box.querySelectorAll('[data-k9s="ck"]')].find((x) => x.dataset.id === id);
    const drawCk = (id, focus = false) => {
      const c = cks.get(id), el = ckBox(id)?.querySelector('[data-k9s="ck-body"]');
      if (!c || !el || gone) return;
      const shown = new Set([...el.querySelectorAll('details[open]')].map((x) => x.dataset.g));
      const bad = c.error ? `<p class="k9-note k9-bad">P9 could not read this list (${esc(c.error)}).</p>` : '';
      el.innerHTML = c.answer ? bad + todoHtml(c.answer, esc, icon, shown, c.say) : bad;
      // focus follows the result only when it was here (the pressed button, now redrawn, or nowhere), never pulled from elsewhere
      const at = document.activeElement;
      if (focus && (!at || at === document.body || ckBox(id).contains(at))) (el.querySelector('[data-k9s="todo-undo"]') ?? ckBox(id).querySelector('.k9-todo-h')).focus();
      // the result is spoken from a node that is never redrawn (a live region drawn already filled is often not read)
      const live = ckBox(id).querySelector('[data-k9s="ck-live"]');
      if (focus && live) { live.textContent = ''; requestAnimationFrame(() => { if (!gone) live.textContent = c.say?.text ?? (c.error ? 'P9 could not read this list.' : ''); }); }
    };
    const loadCk = async (id) => {
      const r = await ask('checklist', { id });
      if (gone) return;
      const c = cks.get(id) ?? {};
      if (r?.status === 200 && r.body) { c.answer = r.body; c.error = null; } else c.error = r?.body?.error || r?.status || 'no answer';
      cks.set(id, c);
    };
    box.querySelectorAll('[data-k9s="ck"]').forEach((x) => loadCk(x.dataset.id).then(() => drawCk(x.dataset.id)));
    const write = async (id, f, n, mark, verb, text, undo) => {
      const c = cks.get(id);
      if (!c?.answer || c.busy) return;
      const body = setBody(id, c.answer, f, n, mark);
      if (!body) { c.say = todoWords(verb, text, { status: 400, body: { error: 'request-refused' } }); return drawCk(id, true); }
      c.busy = true; hold(true); ckBox(id)?.querySelectorAll('[data-k9s^="todo"]').forEach((b) => { b.disabled = true; });
      const r = await ask('checklistSet', body);
      if (gone) return;
      await loadCk(id);
      if (gone) return;
      c.busy = false; hold(false);
      const w = todoWords(verb, text, r);
      c.say = { ...w, undo: w.ok ? undo : null };
      drawCk(id, true);
    };
    const markRow = (t) => {
      const id = t.closest('[data-k9s="ck"]')?.dataset.id, c = cks.get(id), f = +t.dataset.f, n = +t.dataset.n;
      const row = c?.answer?.files?.[f]?.rows?.find((r) => r.n === n);
      if (!row) return;
      const mark = markFor(t.dataset.verb, todoGroups(c.answer).kinds);
      void write(id, f, n, mark, t.dataset.verb, row.text, { path: c.answer.files[f].path, n, mark: row.mark, now: mark, text: row.text });
    };
    const undoRow = (t) => {
      const id = t.closest('[data-k9s="ck"]')?.dataset.id, c = cks.get(id), u = c?.say?.undo;
      if (!u) return;
      // Undo goes to the same file (found by its path, not its place in the list: another file may sit there now), and only
      // if that line still says what was written: lines added or removed since would put the old mark on another row
      const f = (c.answer?.files ?? []).findIndex((x) => x?.path === u.path), row = c.answer?.files?.[f]?.rows?.find((r) => r.n === u.n);
      if (f < 0 || row?.text !== u.text || row.mark !== u.now) { c.say = { ok: false, text: 'The list changed since, so Undo was not sent. Nothing was written.' }; return drawCk(id, true); }
      void write(id, f, u.n, u.mark, 'undo', u.text, null);
    };
    const onClick = (e) => {
      const t = e.target.closest('[data-k9s]');
      if (!t || !box.contains(t)) return;
      const a = t.dataset.k9s;
      if (a === 'todo') return markRow(t);
      if (a === 'todo-undo') return undoRow(t);
      if (a === 'folder') return void openFolder(t);
      if (a === 'file-open') return void openFile(t);
      if (a === 'file-archive') return void archive(t, false);
      if (a === 'file-unarchive') return void archive(t, true);
      if (a === 'back') { const b = t.closest('li')?.querySelector('[data-k9s="folder"]'); if (b) { void openFolder(b, true, true); b.focus(); } }
    };
    const onChange = (e) => { if (e.target.dataset?.k9s === 'file') { void takeFiles([...(e.target.files ?? [])]); e.target.value = ''; } };
    const onDragOver = (e) => { if (form && [...(e.dataTransfer?.types ?? [])].includes('Files')) { e.preventDefault(); form.classList.add('is-drop'); } };
    const onDragLeave = (e) => { if (form && !form.contains(e.relatedTarget)) form.classList.remove('is-drop'); };
    const onDrop = (e) => {
      if (!form || !e.dataTransfer?.files?.length) return;
      e.preventDefault(); form.classList.remove('is-drop');
      void takeFiles([...e.dataTransfer.files]);
    };
    box.addEventListener('click', onClick);
    form?.addEventListener('submit', onSubmit); form?.addEventListener('change', onChange);
    form?.addEventListener('dragover', onDragOver); form?.addEventListener('dragleave', onDragLeave); form?.addEventListener('drop', onDrop);
    return () => {
      if (form) { const t = form.elements.title.value, b = form.elements.body.value; if (t.trim() || b.trim()) drafts.set(s.id, { title: t, body: b }); else drafts.delete(s.id); }
      gone = true; box.removeEventListener('click', onClick);
      form?.removeEventListener('submit', onSubmit); form?.removeEventListener('change', onChange);
      form?.removeEventListener('dragover', onDragOver); form?.removeEventListener('dragleave', onDragLeave); form?.removeEventListener('drop', onDrop);
    };
  },
};
