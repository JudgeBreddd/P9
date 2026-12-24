// What the Sprint page's "Yes, save to my folder" says (next/sprint-page.tsx apply: applySaid over the answer, or
// over { body: { error } } when the call throws). The box itself is drawn by next-live's Sprint page test.
import test from 'node:test';
import assert from 'node:assert/strict';
import { answerSaid, applySaid, copiesFailed, copyRefusal } from '../apps/web/src/sprint-view-rules.mjs';

test('Sprint View copy: the yes says why it was not saved, also when the call itself throws', () => {
  assert.equal(applySaid({ status: 200, body: {} }), '');
  assert.equal(applySaid({ status: 409, body: { refused: 'sprint-running' } }), 'Not saved: sprint-running');
  assert.equal(applySaid({ body: { error: 'no mission' } }), 'Not saved: no mission', 'a call that throws at once is said, not left as Saving…');
  assert.match(applySaid({ body: { error: undefined } }), /^Not saved: \S/, 'no bridge at all (the phone) is said, not thrown');
});

test('No answer at all is said, never undefined or a refusal', () => {
  assert.equal(answerSaid('note', {}), 'Not sent: no answer.');
  assert.match(copiesFailed('this machine', {}), /\(no answer\)/);
  assert.equal(copyRefusal(undefined), 'P9 did not answer');
  assert.equal(copyRefusal({ error: 'sprint-running' }), 'sprint-running');
  assert.equal(copyRefusal({}), 'refused');
});
