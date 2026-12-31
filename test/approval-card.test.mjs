// What an approval's card shows of a request too long for it: the lines the reason quotes, the files, and what is left out.
import test from 'node:test';
import assert from 'node:assert/strict';
import { askFiles, askText } from '../apps/server/chat.mjs';
import { applyEvent } from '../apps/web/src/chat-events.mjs';
import { inputText } from '../apps/web/src/helpers.mjs';
import { flagged, isLong, opening } from '../apps/web/src/next/flagged.mjs';
import { toMessages } from '../apps/web/src/next/live-store.mjs';

const RM = 'rm -rf "$OUT/cache"', filler = (n) => Array.from({ length: n }, (_, i) => `echo "step ${i} of the build"`);
const long = (at) => { const lines = filler(700); lines.splice(at, 0, RM); return lines.join('\n'); };
const card = (toolCall, reason, row, extra) => {
  const s = { events: [], working: true }, files = askFiles(toolCall);
  if (row) applyEvent(s, { cursor: 0, type: 'update', at: 0, data: { sessionUpdate: 'tool_call', status: 'pending', ...row } });
  applyEvent(s, { cursor: 1, type: 'approval', at: 1, data: { request: 'r', toolCall, options: [{ optionId: 'y', name: 'Yes', kind: 'allow_once' }], ...askText(toolCall, reason), files, ...extra } });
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
  assert.deepEqual(askText({ title: 'ls', rawInput: { command: 'ls', cwd: undefined } }), {}, 'a field with no value is left out');
});

test('approval card: a change names its file, says how many lines are left out, and every file is listed once', () => {
  const lines = (n) => Array.from({ length: n }, (_, i) => 'line ' + i).join('\n');
  let m = card({ title: 'Edit files', kind: 'edit', content: [{ type: 'diff', path: '/w/a.md', oldText: 'one', newText: 'two' }] });
  assert.equal(m.text, '/w/a.md\n− one\n+ two');
  assert.deepEqual([m.ask.left, m.ask.files], [undefined, ['/w/a.md']]);
  m = card({ title: 'Edit files', kind: 'edit', locations: [{ path: '/w/c.md' }], content: [{ type: 'diff', path: '/w/a.md', oldText: '', newText: lines(300) }, { type: 'diff', path: '/w/b.md', oldText: 'x', newText: 'y' }] });
  assert.equal(m.text.split('\n').length, 200);
  assert.deepEqual([m.ask.left, m.ask.files], [104, ['/w/a.md', '/w/b.md', '/w/c.md']]);
  m = card({ title: 'Delete file', kind: 'delete', content: [{ type: 'diff', path: '/w/a.md', newText: '', _meta: { deleted: true, hunks: [] } }] });
  assert.equal(m.text, '/w/a.md\nDeleted');
  m = card({ title: 'Delete file', kind: 'delete', locations: [{ path: '/w/a.md' }] });
  assert.deepEqual([m.text, m.ask.files], ['', ['/w/a.md']]);
});

test('approval card: a rename lists both names once, and a file whose name starts another one is listed', () => {
  assert.deepEqual(askFiles({ locations: [{ path: '/w/new.md' }], content: [{ type: 'diff', path: '/w/new.md', newText: '', _meta: { from: '/w/old.md', hunks: [] } }] }), ['/w/new.md', '/w/old.md']);
  assert.deepEqual(card({ title: 'Edit /w/notes.md.bak', kind: 'edit', locations: [{ path: '/w/notes.md' }] }).ask.files, ['/w/notes.md']);
});

test('approval card: a short quoted word marks the lines where it stands alone before the words that hold it', () => {
  const words = ['docker run --rm x', 'confirm', 'format', 'terraform plan', 'permission', 'normal'].map((w) => `${w}\n${'x\n'.repeat(300)}`).join('');
  const { places, more } = flagged(words + 'rm -rf /w/out', 'It has `rm`');
  assert.equal(places.at(-1).hit + places.at(-1).tail, 'rm -rf /w/out', 'the last of seven places, listed before those inside words');
  assert.deepEqual([places.length, more], [5, 2], 'those inside words fill the room left, and the rest is counted');
  const push = flagged('echo force\n' + 'x\n'.repeat(300) + 'git push --force', 'It has `force`');
  assert.deepEqual([push.places.map((p) => p.line), push.more], [[1, 302], 0]);
});

test('approval card: an edit whose change is in its call\'s row shows it; one with no change anywhere says so', () => {
  const call = { toolCallId: 'e1', title: 'Edit a.md', rawInput: { file_path: '/w/a.md' } }, diff = [{ type: 'diff', path: '/w/a.md', oldText: 'a', newText: 'b' }];
  const shown = (id, content) => { const m = card(call, '', { toolCallId: id, title: 'Edit a.md', kind: 'edit', content }, { missing: true }); return [m.text, m.ask.left, m.ask.missing]; };
  assert.deepEqual(shown('e1', diff), ['− a\n+ b', undefined, undefined]);
  assert.deepEqual(shown('e2', diff), ['', undefined, true]);
  // The row keeps 200 lines and no count of the rest.
  const [text, left] = shown('e1', [{ ...diff[0], newText: 'x\n'.repeat(300) }]);
  assert.deepEqual([text.split('\n').length, left], [200, true]);
});

test('approval card: a request with a change and a command keeps the command', () => {
  assert.equal(card({ title: 'Apply', rawInput: { command: 'make fix' }, content: [{ type: 'diff', path: '/w/a.md', oldText: 'a', newText: 'b' }] }).ask.input, 'make fix');
});

test('approval card: no field or file name can look like another one', () => {
  const { more } = askText({ title: 'ls', rawInput: { command: 'ls', 'a\ncwd': '/safe', note: 'x\u202ey' } });
  assert.equal(more, '"a\\ncwd": /safe\nnote: "x\\u{202e}y"');
  assert.deepEqual(askFiles({ locations: [{ path: '/w/x\u202ey' }] }), ['"/w/x\\u{202e}y"']);
});
