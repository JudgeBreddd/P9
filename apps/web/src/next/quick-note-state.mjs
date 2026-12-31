// One chat's quick note on this screen: what the box holds, what the chat's machine has saved, and the choice when two
// devices typed at once. The box is quick-note.tsx; both load only once the note is on or its menu row is drawn.
import { stays } from './phone-chat.mjs';

export const NOTE_LIMIT = 20000;

// Text the chat's machine does not have yet is kept in this browser too (as the message box's drafts are), so a reload, a
// closed window or a page the phone dropped gives it back. Never throws: without storage it stays in memory only.
const KEY = 'p9-note:';
const keptFor = id => { try { return JSON.parse(localStorage.getItem(KEY + id)); } catch { return null; } };

// call(args): the daemon's answer for this chat's note, { status, body }. {} reads; { text, rev } saves. id: the chat
// whose unsaved text is kept.
export function createNote(call, delay = 1000, id) {
  const listeners = new Set();
  // lost: text sent with no answer back. It may be saved, so finding it there is this screen's own save, not a conflict.
  let timer = null, saving = false, going = null, reread = false, lost = null;
  let s = { text: '', saved: '', rev: null, conflict: null, error: null, cleared: null };
  const was = id && keptFor(id);
  if (was) s = { ...s, text: was.text, saved: was.saved, rev: was.rev, error: 'save' };
  const keep = () => {
    if (!id || s.rev === null) return;
    try {
      if (s.text === s.saved) localStorage.removeItem(KEY + id);
      else localStorage.setItem(KEY + id, JSON.stringify({ text: s.text, saved: s.saved, rev: s.rev }));
    } catch { /* no storage, or full: memory only */ }
  };
  const set = patch => { s = { ...s, ...patch }; keep(); for (const fn of listeners) fn(); };
  const both = () => [s.text, s.conflict?.text].filter(Boolean).join('\n\n');
  const ask = async (args) => { try { return await call(args); } catch { return {}; } }; // no answer
  // One save at a time; who asks during one waits for it (it saves what was typed meanwhile before it ends).
  const send = async () => {
    if (s.conflict || s.rev === null) return;
    if (s.text === s.saved && lost === null) { if (s.error) set({ error: null }); return; }
    saving = true;
    const text = s.text; set({ error: null });
    const r = await ask({ text, rev: s.rev });
    saving = false;
    let again = false;
    if (r?.status === 200) { lost = null; set({ saved: text, rev: r.body.rev }); again = true; }
    else if (r?.status === 409 && r.body?.error === 'note-changed') {
      if (r.body.text === lost) { set({ saved: lost, rev: r.body.rev }); again = true; }
      else set({ conflict: { text: r.body.text, rev: r.body.rev } });
      lost = null;
    } else if (r?.body?.error === 'moving' || r?.body?.error === 'moved') set({ error: 'moved' });
    else { lost = text; set({ error: 'save' }); }
    if (reread) { reread = false; await note.read(); }
    if (again && s.text !== s.saved) await note.save();
  };
  const note = {
    get: () => s,
    subscribe(fn) { listeners.add(fn); return () => listeners.delete(fn); },
    async read() {
      if (saving) { reread = true; return; }
      const r = await ask({});
      if (saving) { reread = true; return; }
      if (r?.status !== 200) { if (s.rev === null) set({ error: 'read' }); return; }
      const { text, rev } = r.body;
      if (s.rev !== null && rev < s.rev) return; // an older answer
      if (s.text === s.saved && lost === null || s.rev === null) set({ text, saved: text, rev, conflict: null, error: null, cleared: text === s.text ? s.cleared : null });
      else if (text === s.text || text === lost) { lost = null; set({ saved: text, rev, conflict: null, error: null }); if (s.text !== text) await note.save(); }
      else if (rev !== s.rev) { lost = null; set({ conflict: { text, rev }, error: null }); }
      else await note.save(); // unsaved text over the revision it was typed on
    },
    type(text) {
      set({ text, cleared: null });
      clearTimeout(timer); timer = setTimeout(note.save, delay);
    },
    save() { clearTimeout(timer); return saving ? going : (going = send()); },
    retry() { if (s.rev !== null) return note.save(); set({ error: null }); return note.read(); },
    clear() { const was = s.text; note.type(''); set({ cleared: was }); return note.save(); },
    undo() { if (s.cleared === null) return; note.type(s.cleared); return note.save(); },
    // The other device's text, mine over it, or one after the other.
    canKeepBoth: () => both().length <= NOTE_LIMIT,
    keep(which) {
      const c = s.conflict; if (!c) return;
      if (which === 'theirs') return set({ text: c.text, saved: c.text, rev: c.rev, conflict: null, error: null });
      if (which === 'both' && !note.canKeepBoth()) return;
      set({ text: which === 'both' ? both() : s.text, saved: c.text, rev: c.rev, conflict: null });
      return note.save();
    },
  };
  return note;
}

// One per chat for the window: text typed and not saved yet survives a chat switch and the note turned off and on.
const notes = new Map();
stays.add(() => [...notes.values()].some(note => note.get().cleared)); // its Undo is in this page only
export function noteFor(chatId, call) {
  let note = notes.get(chatId);
  if (!note) notes.set(chatId, note = createNote(call, 1000, chatId));
  return note;
}

// Before a chat is replaced: saves what was typed, and is false while some of it has not reached the chat's machine.
export async function settleNote(chatId, call) {
  if (!notes.has(chatId) && !keptFor(chatId)) return true;
  const note = noteFor(chatId, call);
  await note.save();
  const s = note.get();
  return s.text === s.saved;
}

// A hidden page may not run the pause's timer again.
globalThis.document?.addEventListener?.('visibilitychange', () => {
  if (document.visibilityState === 'hidden') for (const note of notes.values()) void note.save();
});
