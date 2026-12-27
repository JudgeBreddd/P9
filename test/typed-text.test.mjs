// Which words of the message box count as the user's own (apps/web/src/next/typed-text.mjs): typed ones, never pasted ones.
import test from 'node:test';
import assert from 'node:assert/strict';
import { respan, typedInput, typedOf } from '../apps/web/src/next/typed-text.mjs';

const said = (mine, text = mine.text, body = text.trim()) => (typedOf(mine, text, body) ?? []).map(([a, z]) => body.slice(a, z));
const box = (...steps) => steps.reduce((mine, [text, typed]) => respan(mine, text, typed), undefined);

test('typed keys, a phone\'s word picks and dictation are typed; a paste, a drop, an undo and an unnamed change are not', () => {
  for (const inputType of ['insertText', 'insertLineBreak', 'insertCompositionText', 'insertReplacementText', 'deleteContentBackward']) assert.equal(typedInput({ inputType, data: 'a' }), true, inputType);
  for (const inputType of ['insertFromPaste', 'insertFromDrop', 'insertFromYank', 'historyUndo', 'historyRedo', undefined]) assert.equal(typedInput({ inputType }), false, String(inputType));
  assert.equal(typedInput({ inputType: 'insertText', data: 'one\ntwo' }), false, 'a clipboard given as typing');
  assert.equal(typedInput({ inputType: 'insertText', data: '\n' }), true);
});

test('only what was typed counts, wherever a paste goes in, is typed into or is cut out', () => {
  assert.deepEqual(said(box(['I like tabs', true])), ['I like tabs']);
  assert.deepEqual(said(box(['say ', true], ['say PASTED', false], ['say PASTED please', true])), ['say ', ' please']);
  assert.deepEqual(said(box(['ab', true], ['aPASTEb', false])), ['a', 'b']);
  assert.deepEqual(said(box(['PASTED', false], ['PASxTED', true])), ['x']);
  assert.deepEqual(said(box(['ab', true], ['aPASTEb', false], ['ab', true])), ['ab'], 'the paste is gone again');
  assert.deepEqual(said(box(['PASTED', false])), []);
  assert.deepEqual(said(box(['typed', true], ['', true], ['PASTED', false])), []);
});

test('what the app puts in the box between two keys is not typed', () => {
  const mine = respan(respan(box(['fix it', true]), 'fix it\n@guide.md'), 'fix it\n@guide.md now', true);
  assert.deepEqual(said(mine), ['fix it', ' now']);
  assert.deepEqual(said(box(['fix', true]), 'a whole earlier message'), []);
});

test('the pieces are placed in the message as it is sent: after its quotes, without the spaces around it', () => {
  const text = '  I like tabs \n', body = '> P9 said this\n\nI like tabs';
  assert.deepEqual(said(box([text, true]), text, body), ['I like tabs']);
  assert.equal(typedOf(box(['hello', true]), 'hello', 'something else'), undefined);
  assert.equal(typedOf(undefined, 'hello', 'hello'), undefined);
  assert.equal(typedOf(box(['  ', true]), '  ', ''), undefined);
});
