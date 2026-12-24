// F10 (0.1.9): one command registry (apps/web/src/commands.mjs). The palette's rows and the shell's shortcuts are one list:
// a row shows its key, the key runs the row's own run(), and a row whose when() fails is neither listed nor run by its key.
// The window's Ctrl K list and keys: next-live-3 'Ctrl+K opens the command list' and next-chat-layout's Ctrl Tab test.
import test from 'node:test';
import assert from 'node:assert/strict';
import { commands } from '../apps/web/src/commands.mjs';

const ev = (code, key, mods = {}) => ({ code, key, ctrlKey: false, altKey: false, shiftKey: false, metaKey: false, ...mods, prevented: 0, preventDefault() { this.prevented++; } });

test('Commands: rows show their hint, skip palette:false and a failing when(); a key runs its row\'s run() with the event', () => {
  const ran = [], cmds = commands(); let allowed = false;
  const one = e => ran.push('one:' + !!e), two = () => ran.push('two'), hidden = () => ran.push('hidden');
  cmds.add(['First thing', one, { hint: 'Ctrl 1', key: e => e.ctrlKey && e.code === 'Digit1' }],
    ['Second thing', two, { hint: 'Ctrl 2', key: e => e.ctrlKey && e.code === 'Digit2', when: () => allowed }],
    ['Hidden', hidden, { key: e => e.ctrlKey && e.key === 'k', palette: false }], ['No key', () => ran.push('nokey')]);
  assert.deepEqual(cmds.rows('').map(r => [r[0], r[3]]), [['First thing', 'Ctrl 1'], ['No key', undefined]]);
  assert.equal(cmds.rows('first')[0][1], one, 'the row runs the same function as the key');
  assert.deepEqual(cmds.rows('thing').map(r => r[0]), ['First thing']);
  const e1 = ev('Digit1', '1', { ctrlKey: true, shiftKey: true });
  assert.equal(cmds.key(e1), true, 'the entry\'s own condition decides; extra modifiers are its business'); assert.equal(e1.prevented, 1);
  const e2 = ev('Digit2', '2', { ctrlKey: true });
  assert.equal(cmds.key(e2), false, 'when() fails: the key does nothing'); assert.equal(e2.prevented, 0, 'and leaves the key to the page');
  allowed = true;
  assert.equal(cmds.key(ev('Digit2', '2', { ctrlKey: true })), true);
  assert.deepEqual(cmds.rows('second').map(r => r[0]), ['Second thing']);
  assert.equal(cmds.key(ev('KeyK', 'k', { ctrlKey: true })), true, 'a palette:false entry still has its key');
  assert.equal(cmds.key(ev('KeyX', 'x', { ctrlKey: true })), false);
  cmds.rows('first')[0][1]();
  assert.deepEqual(ran, ['one:true', 'two', 'hidden', 'one:false'], 'a key passes its event; a row passes none');
});
