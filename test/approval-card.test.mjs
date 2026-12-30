// What an approval's card shows of a request too long for it: the lines the reason quotes, the files, and what is left out.
import test from 'node:test';
import assert from 'node:assert/strict';
import { askText } from '../apps/server/chat.mjs';
import { applyEvent } from '../apps/web/src/chat-events.mjs';
import { inputText } from '../apps/web/src/helpers.mjs';
import { flagged, isLong, opening } from '../apps/web/src/next/flagged.mjs';
import { toMessages } from '../apps/web/src/next/live-store.mjs';

const RM = 'rm -rf "$OUT/cache"', filler = (n) => Array.from({ length: n }, (_, i) => `echo "step ${i} of the build"`);
const long = (at) => { const lines = filler(700); lines.splice(at, 0, RM); return lines.join('\n'); };
const card = (toolCall, reason) => {
  const s = { events: [], working: true };
  applyEvent(s, { cursor: 1, type: 'approval', at: 1, data: { request: 'r', toolCall, options: [{ optionId: 'y', name: 'Yes', kind: 'allow_once' }], ...askText(toolCall, reason) } });
  return toMessages({ ...s, id: 'x' }).at(-1);
};

test('approval card: the lines a reason quotes are shown from the front, the middle and the end of a long command', () => {
  for (const at of [0, 350, 700]) {
    const command = long(at);
    assert.ok(command.length > 6000 && isLong(command));
    const { places, more } = flagged(command, `Reason: this deletes files: \`${RM}\` cannot be checked`);
    assert.deepEqual([places.length, places[0].line, places[0].hit, more], [1, at + 1, RM, 0]);
    assert.ok(command.includes(places[0].head + RM + places[0].tail), 'the text around it, as it is');
    assert.ok(places[0].head.split('\n').length <= 4 && places[0].tail.split('\n').length <= 4);
  }
});

test('approval card: quotes of each kind, a shortened one, and one with its spaces changed are found; other words are not', () => {
  const command = long(350);
  for (const reason of [`"rm -rf"`, `'rm -rf'`, '“rm -rf”', '‘rm -rf’', '`rm -rf…`', '`rm -rf...`', '`rm  -rf`']) assert.equal(flagged(command, 'It has ' + reason).places[0]?.line, 351, reason);
  for (const reason of [undefined, '', 'Dangerous rm operation', "the script's rm isn't checked", 'It runs `curl`', '`$(...)`', '`;`']) assert.deepEqual(flagged(command, reason), { places: [], more: 0 }, String(reason));
  assert.equal(opening(command), command.split('\n').slice(0, 4).join('\n'));
});

test('approval card: a word quoted in many places never pushes out another quote, and the rest is counted', () => {
  const command = filler(700).join('\n') + '\n' + RM, { places, more } = flagged(command, `\`echo\`, \`build\`, \`step\` and \`${RM}\``);
  assert.equal(places.at(-1).hit, RM);
  assert.equal(places.length, 5);
  assert.ok(more > 100);
  // One line of 20,000 characters, with emoji where the shown part starts and ends.
  const one = '😀'.repeat(5000) + 'x' + RM + 'x' + '😀'.repeat(5000), [place] = flagged(one, `\`${RM}\``).places;
  assert.ok((place.head + place.tail).length < 1000 && (place.head + place.tail).isWellFormed());
});

test('approval card: the agent\'s own description never picks the lines, and cannot push out the reason', () => {
  const command = long(350), m = card({ title: command, rawInput: { command, description: 'Runs `echo` ' + 'x'.repeat(5000) } }, `Reason: \`${RM}\``);
  assert.equal(m.ask.reason, `Reason: \`${RM}\``);
  assert.ok(m.ask.why.endsWith(m.ask.reason));
});

test('approval card: a command stays whole, in the card and in its row', () => {
  const command = long(350);
  assert.equal(card({ title: command, rawInput: { command } }).ask.question, command);
  assert.equal(card({ title: 'Monitor', rawInput: { command: command.repeat(2) } }).ask.input, command.repeat(2));
  assert.equal(inputText({ command }), command);
  assert.match(askText({ title: 'Monitor', rawInput: { command: 'x'.repeat(200000) } }).input, /\n\(cut here: 200000 characters in all\)$/);
});

test('approval card: the fields sent with a command are listed, one a line', () => {
  const rawInput = { command: 'ls', description: 'List', cwd: '/w', timeout: 5000, dangerouslyDisableSandbox: true, note: 'a\ncwd: /safe' };
  assert.deepEqual(askText({ title: 'ls', rawInput }), { why: 'List', more: 'cwd: /w\ntimeout: 5000\ndangerouslyDisableSandbox: true\nnote: "a\\ncwd: /safe"' });
  assert.equal(card({ title: 'ls', rawInput }).ask.more.split('\n').length, 4);
});

test('approval card: a change names its file, says how many lines are left out, and lists the files it does not show', () => {
  const lines = (n) => Array.from({ length: n }, (_, i) => 'line ' + i).join('\n');
  let m = card({ title: 'Edit files', kind: 'edit', content: [{ type: 'diff', path: '/w/a.md', oldText: 'one', newText: 'two' }] });
  assert.equal(m.text, '/w/a.md\n− one\n+ two');
  assert.deepEqual([m.ask.left, m.ask.files], [undefined, undefined]);
  m = card({ title: 'Edit files', kind: 'edit', locations: [{ path: '/w/c.md' }], content: [{ type: 'diff', path: '/w/a.md', oldText: '', newText: lines(300) }, { type: 'diff', path: '/w/b.md', oldText: 'x', newText: 'y' }] });
  assert.equal(m.text.split('\n').length, 200);
  assert.deepEqual([m.ask.left, m.ask.files], [104, ['/w/b.md', '/w/c.md']]);
  m = card({ title: 'Delete file', kind: 'delete', content: [{ type: 'diff', path: '/w/a.md', newText: '', _meta: { deleted: true, hunks: [] } }] });
  assert.equal(m.text, '/w/a.md\nDeleted');
  m = card({ title: 'Delete file', kind: 'delete', locations: [{ path: '/w/a.md' }] });
  assert.deepEqual([m.text, m.ask.files], ['', ['/w/a.md']]);
});
