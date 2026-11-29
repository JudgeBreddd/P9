// F10 (0.1.9): one command registry. Every command the palette lists and every shell shortcut is one entry:
// [label, run, { keys, when, palette }]. The palette shows a row's first key, and a key press runs the same run() as
// its row, so the two can't drift apart. No file access; the page has none.
// keys: as shown to the user, e.g. 'Ctrl K', 'Ctrl Shift N', 'Alt 1', 'Ctrl `'. The named modifiers must be held and
// the others not (Cmd = the Meta key). A letter is matched by the key it types (any keyboard layout); a digit or sign
// by its place on the keyboard, so Shift and Alt don't change it.
const CODES = { '`': 'Backquote', '=': 'Equal', '-': 'Minus', Tab: 'Tab' };
const MODS = { Ctrl: 'ctrlKey', Alt: 'altKey', Shift: 'shiftKey', Cmd: 'metaKey' };

export function matches(key, e) {
  const parts = key.split(' '), last = parts.pop();
  if (Object.entries(MODS).some(([name, prop]) => !!e[prop] !== parts.includes(name))) return false;
  if (/^[A-Z]$/.test(last)) return e.key?.toLowerCase() === last.toLowerCase();
  return e.code === (/^\d$/.test(last) ? 'Digit' + last : CODES[last]);
}

export function commands() {
  const list = [];
  const ok = (c, e) => !c[2]?.when || c[2].when(e);
  return {
    add: (...entries) => { list.push(...entries); },
    // Palette rows as the palette draws them: [label, run, icon, hint]; the hint is the row's first key.
    rows: q => list.filter(c => c[2]?.palette !== false && c[0].toLowerCase().includes(q) && ok(c)).map(c => [c[0], c[1], undefined, c[2]?.keys?.[0]]),
    // A key press: the first entry with a matching key whose when() passes runs; true if one ran.
    key: e => { const c = list.find(c => c[2]?.keys?.some(k => matches(k, e)) && ok(c, e)); if (!c) return false; e.preventDefault(); c[1](e); return true; },
  };
}
