// #879: Bento Waiting reads a card's choices from its text (choicesOf) and sends the word or the number (choiceAnswer).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { choicesOf, choiceAnswer } from '../apps/web/src/k9/waiting-items.mjs';

test('k9 waiting choices: numbered Options line gives one choice per option, the pick and the number sent', () => {
  const c = choicesOf('# Pick a theme\n\n**Do:** pick one.\n**Options:** 1. Dark (recommended) 2. Light 3. none of these\n**Pick:** 1, it matches the rest\n');
  assert.deepEqual(c.options.map((o) => o.n), [1, 2, 3]);
  assert.equal(c.options[1].text, 'Light');
  assert.equal(c.options[2].text, 'none of these', 'an option that is "none of these" keeps its label');
  assert.equal(c.pick, 1);
  assert.equal(c.yesNo, false);
  assert.equal(choiceAnswer(c, 2), '2');
  assert.equal(choiceAnswer(c, 9), '', 'an option that is not there sends nothing');
});

test('k9 waiting choices: a trailing "or none of these" is cut from the last option', () => {
  const c = choicesOf('**Options:** 1. Keep it 2. Drop it, Or none of these.\n');
  assert.deepEqual(c.options.map((o) => o.text), ['Keep it', 'Drop it']);
});

test('k9 waiting choices: a yes-or-no Do line gives Yes / No and sends the word', () => {
  const c = choicesOf('**Do:** write yes or no on the A. line.\n**Pick:** no, not yet\n');
  assert.deepEqual(c.options, [{ n: 1, text: 'yes' }, { n: 2, text: 'no' }]);
  assert.equal(c.yesNo, true);
  assert.equal(c.pick, 2);
  assert.equal(choiceAnswer(c, 1), 'yes');
});

test('k9 waiting choices: an open question gives no buttons', () => {
  const c = choicesOf('**Do:** tell me which folder the photos are in.\n');
  assert.deepEqual(c.options, []);
  assert.equal(c.pick, null);
  assert.equal(c.yesNo, false);
});
