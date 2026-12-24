// O600: one shortcut written with Ctrl answers Cmd in a Mac's window, and its label says so.
import test from 'node:test';
import assert from 'node:assert/strict';
import { keyText, keyView } from '../apps/web/src/next/keys.mjs';
import { commands } from '../apps/web/src/commands.mjs';

const ev = (code, key, mods = {}) => ({ code, key, ctrlKey: false, altKey: false, shiftKey: false, metaKey: false, ...mods, preventDefault() {} });

test('a label\'s Ctrl is drawn as a Mac\'s key, and is left alone everywhere else', () => {
  const said = { 'Ctrl K': '⌘K', 'Ctrl+S': '⌘S', 'Ctrl 1': '⌘1', 'Ctrl =': '⌘=', 'Ctrl -': '⌘-', 'Ctrl Shift N': '⇧⌘N', 'Ctrl Enter': '⌘Enter', 'Ctrl Tab': '⌃Tab', 'Ctrl `': '⌃`',
    'Reload P9 (Ctrl R) to finish loading it.': 'Reload P9 (⌘R) to finish loading it.', 'press Ctrl+C.': 'press ⌘C.', 'Ctrl+click to open': '⌘-click to open',
    'Ctrl, Alt or Meta': 'Ctrl, Alt or Meta', 'Ctrl Alt': 'Ctrl Alt', 'Git': 'Git' };
  for (const [text, mac] of Object.entries(said)) { assert.equal(keyText(text, true), mac); assert.equal(keyText(text, false), text); }
});

test('on a Mac Cmd is the shortcut key, real Ctrl and Option alone are not, and Tab and ` keep the real Ctrl', () => {
  const mods = (code, key, m) => { const v = keyView(ev(code, key, m), true); return [v.ctrlKey && 'Ctrl', v.altKey && 'Alt', v.shiftKey && 'Shift', v.metaKey && 'Meta'].filter(Boolean).join('+'); };
  assert.equal(mods('KeyB', 'b', { metaKey: true }), 'Ctrl');
  assert.equal(mods('KeyN', 'n', { metaKey: true, shiftKey: true }), 'Ctrl+Shift');
  assert.equal(mods('KeyB', 'b', { ctrlKey: true }), '');
  assert.equal(mods('KeyB', 'b', { ctrlKey: true, metaKey: true }), '');
  assert.equal(mods('Digit1', '¡', { altKey: true }), '');
  assert.equal(mods('Tab', 'Tab', { ctrlKey: true }), 'Ctrl');
  assert.equal(mods('Tab', 'Tab', { metaKey: true }), '');
  assert.equal(mods('Backquote', '`', { ctrlKey: true }), 'Ctrl');
  const e = ev('KeyB', 'b', { metaKey: true });
  assert.equal(keyView(e, false), e, 'off a Mac the press is the one the page got');
});

test('the command registry: a Mac\'s Cmd runs a built-in row, its hint says ⌘, and a macro keeps the key it was given', (t) => {
  globalThis.window = { p9: { mac: true } };
  t.after(() => { delete globalThis.window; });
  const ran = [], c = commands();
  c.add(['Sidebar', () => ran.push('sidebar'), { hint: 'Ctrl B', key: (e) => e.ctrlKey && e.code === 'KeyB' }]);
  c.set('bell', [['Bell', () => ran.push('bell'), { hint: 'Ctrl Shift N', key: (e) => e.ctrlKey && e.shiftKey && e.code === 'KeyN' }]]);
  c.set('macros', [['Macro', () => ran.push('macro'), { hint: 'Ctrl M', key: (e) => e.ctrlKey && e.code === 'KeyM' }]]);
  assert.deepEqual(c.rows('').map((r) => r[3]), ['⇧⌘N', 'Ctrl M', '⌘B']);
  assert.equal(c.key(ev('KeyB', 'b', { ctrlKey: true })), false);
  assert.equal(c.key(ev('KeyB', 'b', { metaKey: true })), true);
  assert.equal(c.key(ev('KeyN', 'n', { metaKey: true, shiftKey: true })), true);
  assert.equal(c.key(ev('KeyM', 'm', { ctrlKey: true })), true);
  assert.equal(c.key(ev('KeyM', 'm', { metaKey: true })), false);
  assert.equal(c.clash(ev('KeyB', 'b', { metaKey: true }), 'macros'), 'Sidebar');
  assert.deepEqual(ran, ['sidebar', 'bell', 'macro']);
});
