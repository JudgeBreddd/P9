// F10 (0.1.9): one command registry. Every command the palette lists and every shell shortcut is one entry:
// [label, run, { hint, key, when, palette, also }] (also: another word the palette finds it by). The palette shows a row's hint, and a key press runs the same run() as its
// row, so the two can't drift apart. No file access; the page has none.
// key(e): the shortcut's own condition, kept as each one was before F10 (#605 round 1: one shared parser made some
// stricter than they were). run(e) gets the key event, or nothing from the palette.
import { keyText, keyView } from './next/keys.mjs';
// A built-in shortcut reads a Mac's Cmd as Ctrl (keys.mjs); a macro's key is the one the person pressed, as it was.
const press = (c, e) => c[2]?.key?.(c[2].group === 'macros' ? e : keyView(e));
export function commands() {
  const list = [];
  const ok = (c, e) => !c[2]?.when || c[2].when(e);
  return {
    add: (...entries) => list.push(...entries),
    // U11: a group's entries (macro keys) replaced as a whole, kept after the built-in ones so those always win.
    set: (group, entries) => { list.splice(0, list.length, ...list.filter(c => c[2]?.group !== group), ...entries.map(c => [c[0], c[1], { ...c[2], group }])); },
    // U11: the label of the entry whose key(e) matches, outside group skip; nothing runs and no when() is asked.
    clash: (e, skip) => list.find(c => c[2]?.group !== skip && (() => { try { return press(c, e); } catch { return false; } })())?.[0] ?? null,
    // Palette rows as the palette draws them: [label, run, icon, hint]. U11: a group's (the chat's macros) come first.
    rows: q => [...list.filter(c => c[2]?.group), ...list.filter(c => !c[2]?.group)].filter(c => c[2]?.palette !== false && (c[0].toLowerCase().includes(q) || c[2]?.also?.includes(q)) && ok(c)).map(c => [c[0], c[1], , c[2]?.hint && c[2].group !== 'macros' ? keyText(c[2].hint) : c[2]?.hint]),
    // A key press: the first entry whose key(e) and when(e) pass runs; true if one ran.
    key: e => { const c = list.find(c => press(c, e) && ok(c, e)); if (!c) return false; e.preventDefault(); c[1](e); return true; },
  };
}
