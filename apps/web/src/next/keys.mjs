// O600: a Mac's window uses Cmd where the others use Ctrl. Shortcuts are written once, with Ctrl; a Mac's key press is read
// as if Cmd were Ctrl, and a label's Ctrl is drawn as ⌘. Tab and ` keep the real Ctrl: macOS has Cmd Tab and Cmd ` itself.
export const onMac = () => !!globalThis.window?.p9?.mac;
// True where this computer has no P9 of its own: the window only works on a remote, and never offers this computer.
export const noLocal = () => !!globalThis.window?.p9?.noLocal;

/** "Ctrl K", "Ctrl+S" or "Ctrl Shift N", alone or in a sentence, as this computer's keyboard has it. @param {string} text */
export const keyText = (text, mac = onMac()) => !mac ? text : text.replace(/\bCtrl[ +](Shift[ +])?(Tab\b|Enter\b|click\b|[A-Z0-9](?!\w)|[`=-])/g,
  (_, shift, key) => (shift ? '⇧' : '') + (key === 'Tab' || key === '`' ? '⌃' : '⌘') + (key === 'click' ? '-click' : key));

/** The key press a built-in shortcut's condition reads. Option alone is no modifier: on a Mac it types characters. @param {any} e */
export const keyView = (e, mac = onMac()) => {
  if (!mac || !e) return e;
  const ctrlKey = e.key === 'Tab' || e.code === 'Backquote' ? !!e.ctrlKey && !e.metaKey : !!e.metaKey && !e.ctrlKey;
  return { type: e.type, key: e.key, code: e.code, target: e.target, repeat: e.repeat, shiftKey: !!e.shiftKey, ctrlKey, altKey: ctrlKey && !!e.altKey, metaKey: false };
};
