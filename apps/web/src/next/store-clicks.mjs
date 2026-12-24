// What /next's live store (live-store.mjs) runs only after a click: a macro's run and output, a goal line's or queued edit's
// save, a chat row's menu actions and the folder pickers. Loaded at the first such click, so it is not in /next's startup JS.
// A click's own guards (a double click, one save at a time) stay in the store, which holds them before this loads.
import { mergeRun } from '../chat-events.mjs';
import { touchScreen } from '../helpers.mjs';
import { NEED_TMUX } from '../macro-words.mjs';

// Why a macro did not start or stop, or a goal line was refused, by the daemon's error.
const MACRO_WHY = { 'goal-refused': 'it has a character P9 does not keep, such as a tab. Your text is still in the box.', 'macros-need-tmux': NEED_TMUX, 'too-many-runs': 'P9 is already running 8 macros. Stop one first.', 'macro-changed': 'This macro changed since the card read it. Try again.',
  'unknown-macro': 'This macro is gone from the project. Try again.', 'folder-unavailable': 'This chat\'s folder is not there now.', 'chat-moving': 'This chat is moving to another computer.',
  'no-project': 'This chat has no project.', starting: 'It is still starting.', running: 'It is already running.', ending: 'It is still stopping.', 'not-running': 'It is not running now.',
  'output-at-end': 'Its output shows here once it ends.' };
const code = (r, none = 'no answer') => r?.body?.error || (r?.status ? 'HTTP ' + r.status : none);

// draw: emit, unless the store stopped; gone: a chat the daemon deleted; askInputs and preview: the page's own dialogs.
export const storeClicks = ({ call, chats, card, refused, failedMacro, clicked, edits, keepEdit, closeEdit, editGone, editNote, fresh, replace, emit, EDIT, GOAL_FAIL, draw, gone, askInputs, preview }) => ({
  async chatAction(chatId, what, v) {
    const s = chats.get(chatId); if (!s) return 'not-found';
    const id = chatId, r = await ({
      move: () => call('moveChat', { id, project: v ?? null }), rename: () => call('renameChat', { id, title: v }),
      pin: () => call('pinChat', { id, on: v }), archive: () => call('archiveChat', { id, archived: v }),
      askable: () => call('askableChat', { id, on: v }), unlink: () => call('unlinkChat', { id, chat: v }), delete: () => call('deleteChat', { id }),
      repo: () => call('repoChat', { id, folder: v ?? null }),
    })[what]();
    if (r?.status !== 200 && r?.body?.error !== 'not-linked') return r?.body?.error ?? String(r?.status ?? 'no-answer'); // not-linked: gone already
    const b = r.body ?? {};
    if (what === 'unlink') { for (const [a, z] of [[s, v], [chats.get(v), id]]) if (a) a.links = (a.links ?? []).filter(x => x !== z); }
    else if (what === 'move') s.project = v ?? null; else if (what === 'rename') { s.title = b.title ?? v; s.named = true; }
    else if (what === 'pin') s.pinned = !!b.on; else if (what === 'archive') s.archived = v; else if (what === 'askable') s.askable = !!b.on;
    else if (what === 'repo') s.repo = b.folder ?? null;
    else if (chats.has(id)) gone(s);
    draw(); return null;
  },
  async macroOutput(s, macroId, run) {
    const name = card.macro(s, macroId)?.name ?? run.name ?? 'Removed macro';
    if (!['starting', 'running', 'ending'].includes(run.state)) return { name, run };
    const r = await call('macroOutput', { id: s.id, macro: run.macro, run: run.id }).catch(() => null);
    return r?.body?.terminal ? { name, terminal: r.body.terminal }
      : { name, say: MACRO_WHY[r?.body?.error] ?? `Output did not show: ${code(r)}.` };
  },
  // g: the chat's line, its busy flag already held; want is the newest text, read again after each save.
  async saveGoal(id, g) {
    let r, sent;
    try { do { sent = g.want; r = await call('goalLine', { id, text: sent }); } while (sent !== g.want); } catch { r = null; } finally { g.busy = false; }
    const c = chats.get(id); if (!c) return;
    if (r?.status === 200) { c.goalLine = typeof r.body?.goal === 'string' ? r.body.goal : sent; if (refused.get(id)?.startsWith(GOAL_FAIL)) refused.delete(id); }
    else refused.set(id, GOAL_FAIL + (r?.status === 400 ? ': ' + MACRO_WHY['goal-refused'] : ` (${code(r, 'no answer from P9')}).`));
    emit();
  },
  // stop: the answer to a Stop already sent, else the macro starts. done: frees the store's one request per macro.
  async toggleMacro(s, macroId, m, stop, trigger, done) {
    // A retry that went through clears that macro's failed try's words (not a newer or another message).
    const fail = (r, what) => { const why = MACRO_WHY[r?.body?.error], text = what + (why ? ': ' + why : ` (${code(r)}).`); refused.set(s.id, text); failedMacro.set(s.id, [macroId, text]); emit(); };
    const cleared = () => { const [id, text] = failedMacro.get(s.id) ?? []; if (id === macroId && refused.get(s.id) === text) { refused.delete(s.id); failedMacro.delete(s.id); } };
    const changed = r => ['macro-changed', 'unknown-macro'].includes(r?.body?.error) && card.macroList(s);
    const took = r => { const c = chats.get(s.id); if (c && r.body?.run) mergeRun(c, r.body.run); };
    if (stop) { const r = await stop; done(); if (r?.status === 200) { took(r); cleared(); emit(); } else fail(r, 'Not stopped'); return; }
    // A macro with inputs asks for them first, through the page's ask (onAskInputs); Cancel (null) runs nothing, and the next click is a new one.
    const inputs = m.args?.length ? await askInputs(m)?.catch(() => null) : undefined;
    if (inputs === null) { clicked.delete(s.id + ':' + macroId); return done(); }
    const r = await call('runMacro', { id: s.id, macro: m.id, rev: m.rev, trigger, ...(inputs && { inputs }) });
    done();
    if (r?.status === 201) { took(r); cleared(); card.macroList(s); emit(); if (m.openPreview && m.url) preview(m); } else { changed(r); fail(r, m.name + ' did not start'); }
  },
  // e: the open edit, its words already marked saving; it may have closed while this loaded.
  async saveHeld(e, held) {
    if (edits.get(held) !== e) return;
    const base = e.base;
    const r = await call('heldText', { op: e.op, id: e.chat, held, text: e.saving, was: e.was }).catch(() => null);
    if (edits.get(held) !== e) return; // its own event or its message leaving settled it
    const sent = e.saving, err = r?.body?.error, unsure = !r?.status || r.status === 503 || err === 'outcome-unknown', s = chats.get(e.chat);
    e.saving = null;
    if (unsure) e.lost = sent;
    if (r?.status === 200) { closeEdit(e); editNote(e.chat, null); const h = s?.held?.find(h => h.id === held); if (h) h.text = sent; } // its event follows with the same words
    // Its message already gone (a catch-up skipped its event): settled here.
    else if (s && !s.held?.some(h => h.id === held)) editGone(e, false);
    // A newer held-text event that came first already moved base on; the answer's older words do not set it back.
    else if (err === 'changed' && typeof r.body.text === 'string') { if (e.base === base) e.base = r.body.text; e.was = e.base; editNote(e.chat, EDIT + ' was not saved: another window changed it to "' + e.base + '". ' + (touchScreen() ? 'Save puts yours over it; Cancel keeps that one.' : 'Enter saves yours over it; Esc keeps that one.')); }
    else if (err === 'sender-signed-out') editNote(e.chat, EDIT + ' was not saved: a phone that wrote or edited this message is signed out, so it will not be sent. Take it back into the box to send it yourself.');
    else if (err !== 'not-held') editNote(e.chat, EDIT + (unsure ? ' got no sure answer, so it may or may not be saved.' : ' was not saved (' + (err || 'HTTP ' + r.status) + ').') + ' It is still open.');
    if (edits.get(held) === e) keepEdit(e);
    emit();
  },
  async pickFolder(store, id) {
    const s = chats.get(id); if (!s || s.project || !fresh(s)) return;
    if (s.swapNote) { s.swapNote = null; emit(); } // a new pick clears the last one's words
    const picked = await store.pickDir();
    const note = picked === null ? 'Choose a folder inside the workspace, or turn off both restrictions to choose another folder.' : null;
    if (note) { s.swapNote = note; return emit(); }
    if (typeof picked !== 'string' || picked === s.folder || chats.get(id) !== s) return;
    // A message went while the picker was open: the chat stays where it started, and the box says why.
    if (!fresh(s)) { s.swapNote = 'This chat has a message now, so it stays in its folder.'; return emit(); }
    await replace(s, s.agent, s.profile?.model, s.profile, picked);
  },
  async pickRepo(store, id, clear) {
    const s = chats.get(id); if (!s) return;
    if (s.swapNote) { s.swapNote = null; emit(); }
    const picked = clear ? null : await store.pickDir('Git repository folder', 'Use for git', 'repo');
    if (picked === undefined || !clear && picked === s.repo) return;
    const why = picked === null && !clear ? 'folder-unavailable' : await store.chatAction(id, 'repo', picked);
    if (why) { s.swapNote = 'P9 cannot use that folder for git' + (why === 'folder-unavailable' ? ': choose one in the workspace, or turn off both restrictions.' : ' (' + why + ').'); return emit(); }
    card.gitMoved(s);
  },
});
