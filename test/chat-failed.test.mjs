// A chat call main could not get an answer to (daemon-unavailable) says what happened in words: which P9, how long it
// waited when that was a while, and for a send that the message is back in the box. Other errors keep their code.
import test from 'node:test';
import assert from 'node:assert/strict';
import { chatFailed } from '../apps/web/src/helpers.mjs';

test('chatFailed: a send nobody answered, in words', () => {
  const gone = { error: 'daemon-unavailable', host: 'build-box' };
  assert.equal(chatFailed('prompt', gone, 181000), 'Could not send. P9 on build-box did not answer for 3 minutes. Your message is back in the box.');
  assert.equal(chatFailed('prompt', gone, 1200), 'Could not send. P9 on build-box is not answering. Your message is back in the box.');
  assert.equal(chatFailed('prompt', { error: 'daemon-unavailable' }, 70000), 'Could not send. P9 on this computer did not answer for 1 minute. Your message is back in the box.');
  assert.equal(chatFailed('cancel', gone, 500), 'Could not stop the turn. P9 on build-box is not answering. Try again in a moment.');
  assert.equal(chatFailed('prompt', { error: 'request-refused' }, 10), null);
  assert.equal(chatFailed('prompt', undefined, 10), null);
  assert.match(chatFailed('create', { error: 'folder-unavailable' }, 10), /^Could not start the chat in that folder \(folder-unavailable\)\. .*in the workspace or allowed for this chat\.$/);
  assert.equal(chatFailed('create', { error: 'request-refused' }, 10), null, 'a refusal that is not about the folder gives no folder advice');
  // O308 (r1): an archived project's create refusal says what to do, not a bare error code.
  assert.equal(chatFailed('create', { error: 'project-archived' }, 10), 'This project is archived. Unarchive it before starting a chat.');
});

test('chatFailed: a big file the daemon refused to save shows the daemon\'s own words, on the desktop and on next', () => {
  const full = { error: 'file-not-saved', message: 'big.bin could not be saved on the computer P9 runs on; nothing was sent.' }, taken = { error: 'file-name-taken', message: 'big.bin and 8 names like it are taken' };
  for (const action of ['upload', 'prompt']) {
    assert.equal(chatFailed(action, full, 10), full.message);
    assert.equal(chatFailed(action, taken, 10), taken.message);
  }
});

test('#645 r6 4: an unsure prompt macro send does not say its text is back in the box (the box was never used)', () => {
  assert.doesNotMatch(chatFailed('prompt', { error: 'outcome-unknown' }, 5000, true), /back in the box/);
});
