import { test } from 'node:test';
import assert from 'node:assert/strict';
import { filesRoot } from '../apps/web/src/helpers.mjs';

test('filesRoot: a project with no work field gives null, so the Files panel falls back to the chat folder', () => {
  assert.equal(filesRoot({ id: 'p1', name: 'Plans' }), null);
  assert.equal(filesRoot(null), null);
  assert.equal(filesRoot({ id: 'p1', work: { kind: 'p9', folder: null } }), ':project-files/p1');
  assert.equal(filesRoot({ id: 'p1', work: { kind: 'folder', folder: '/work/app' } }), ':project-files/p1');
  assert.equal(filesRoot({ id: 'p1', work: { kind: 'linked', folder: 'proj' } }), 'proj');
});
