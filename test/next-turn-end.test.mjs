// The artifact view's turn end (live-card.mjs turnEnded), step by step the way NextApp's effect calls it: each update of
// the chat on screen gives `now`, and the result becomes the next update's `was.open`. An open (a turn ended with an
// artifact in its reply) clears `open`, as NextApp does after openArtifact.
import test from 'node:test';
import assert from 'node:assert/strict';
import { turnEnded } from '../apps/web/src/next/live-card.mjs';

// steps: [going, users, first, opens?] for chat c on screen; returns which steps ended a turn.
const run = (steps, { shown = true, id = 'c' } = {}) => {
  let was = {};
  return steps.map(([going, users, first = 'm1', opens = false]) => {
    const now = { id, going, users, first }, ended = turnEnded(was, now, shown);
    was = { ...now, open: ended && !opens };
    return ended;
  });
};

test('turn end: a turn seen going ends once, when it stops', () => {
  assert.deepEqual(run([[false, 1], [true, 2], [true, 2], [false, 2, 'm1', true], [false, 2]]), [false, false, false, true, false]);
});

test('turn end: a quick turn whose start and end came in one update still ends', () => {
  assert.deepEqual(run([[false, 1], [false, 2, 'm1', true]]), [false, true]);
});

test('turn end: after an open (and an Escape) later updates of the same turn do not reopen', () => {
  assert.deepEqual(run([[false, 1], [false, 2, 'm1', true], [false, 2], [false, 2]]), [false, true, false, false]);
});

test('turn end: a reply drawn after its turn ended (nothing opened yet) still counts, once', () => {
  assert.deepEqual(run([[false, 1], [true, 2], [false, 2], [false, 2, 'm1', true], [false, 2]]), [false, false, true, true, false]);
});

test('turn end: earlier messages put in front, a chat still loading, off screen or another chat are not a turn', () => {
  assert.deepEqual(run([[false, 1, 'm5'], [false, 3, 'm1']]), [false, false], 'Show earlier');
  assert.deepEqual(run([[false, undefined], [false, 2]]), [false, false], 'loading');
  assert.deepEqual(run([[true, 1], [false, 1]], { shown: false }), [false, false], 'off screen');
  assert.equal(turnEnded({ id: 'a', going: true, users: 1 }, { id: 'b', going: false, users: 1 }, true), false, 'another chat');
});
