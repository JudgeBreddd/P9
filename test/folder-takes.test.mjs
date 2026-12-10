// O12 piece 3 (#617 r2): the one rule both windows use for a folder answer. A read's answer is a 'folder' event (its
// cursor), so it replaces what a window shows only when newer; an answer with no cursor (the transport failed, a 503)
// replaces nothing already shown. The desktop's own read cannot be held in a test (Electron), so its rule is checked here.
import test from 'node:test';
import assert from 'node:assert/strict';
import { folderTakes, filesRoot } from '../apps/web/src/helpers.mjs';

test('O12: a folder answer replaces what a window shows only when it is newer', () => {
  assert.equal(folderTakes(5, undefined), true, 'the first answer shows');
  assert.equal(folderTakes(9, 5), true, 'a newer event or read wins');
  assert.equal(folderTakes(5, 9), false, 'an older read loses to a newer event');
  assert.equal(folderTakes(5, 5), false, 'the same event twice changes nothing');
  assert.equal(folderTakes(undefined, undefined), true, 'a failure shows "Folder unavailable" when nothing is shown yet');
  assert.equal(folderTakes(undefined, 9), false, 'a failure without a cursor (503) keeps the folder an event showed');
});
test('filesRoot: a project with no work field gives null, so the Files panel falls back to the chat folder', () => {
  assert.equal(filesRoot({ id: 'p1', name: 'Plans' }), null);
  assert.equal(filesRoot(null), null);
  assert.equal(filesRoot({ id: 'p1', work: { kind: 'p9', folder: null } }), ':project-files/p1');
  assert.equal(filesRoot({ id: 'p1', work: { kind: 'folder', folder: '/work/app' } }), ':project-files/p1');
  assert.equal(filesRoot({ id: 'p1', work: { kind: 'linked', folder: 'proj' } }), 'proj');
});
