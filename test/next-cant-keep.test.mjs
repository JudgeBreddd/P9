// Every box in /next that takes real writing either keeps its words over an update's restart or names them first
// (phone-chat.mjs cantKeep). A new box, or a file that stops naming its words, fails here until it is looked at.
// It counts boxes and looks for one naming call per file, so it does not prove that every box is covered: a file can name one
// box and miss another, or miss words kept after their box closed. Tests that push the update question prove those.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { root } from './helpers.mjs';

// file: [boxes, why nothing there needs naming].
const SAFE = {
  'quick-note.tsx': [1, 'saves as the user types'],
  'settings-chat.tsx': [1, 'kept on this device as the user types'],
  'memory.tsx': [1, 'kept on this device as the user types'],
  'settings-git.tsx': [2, 'saves on leaving the box'],
  'settings-bento.tsx': [2, 'saves on leaving the box'],
  'sprint-setup.tsx': [1, 'saves on leaving the box'],
  'agent-sign-in.tsx': [1, 'a code from the browser, asked for again'],
};
// file: boxes, all named by that file. NextApp names ask-block's; message-text's are the quote's comment and a queued message's edit (from the store).
const NAMED = {
  'anymouse.tsx': 1,
  'artifact-view.tsx': 1,
  'ask-block.tsx': 1,
  'git-actions.tsx': 2,
  'github-comments.tsx': 1,
  'github-issue.tsx': 1,
  'github-manage.tsx': 1,
  'github-review.tsx': 1,
  'goal-line.tsx': 1,
  'jobs.tsx': 1,
  'macro-form.tsx': 3,
  'message-text.tsx': 2,
  'new-project.tsx': 1,
  'project-page.tsx': 3,
  'schedule.tsx': 1,
  'settings-profiles.tsx': 2,
  'sprint-page.tsx': 1,
  'waiting.tsx': 1,
};
const FOLDER = path.join(root, 'apps/web/src/next');
// A Textarea, or an Input for 400 characters and more. Not a password, and not a shorter
// one (a name, a search): one line, quickly typed again. question-form.tsx sets no limit; NextApp names what was picked and typed in it (cant-keep.ts questionLeft).
const boxes = (text) => [...text.matchAll(/<(Textarea|Input)\b(?:[^>]|=>)*/g)].filter(([tag]) => !tag.includes('type="password"')).filter(([tag, kind]) => kind === 'Textarea' || Number(tag.match(/maxLength=\{(\d+)\}/)?.[1]) >= 400 || /maxLength=\{[A-Z_]+\}/.test(tag)).length;

test('every box for real writing keeps its words over an update or names them', () => {
  const found = {}, naming = new Set();
  for (const name of readdirSync(FOLDER).filter((f) => f.endsWith('.tsx'))) {
    const text = readFileSync(path.join(FOLDER, name), 'utf8'), n = boxes(text);
    if (n) found[name] = n;
    if (/\bcantKeep\.add\(|\buseCantKeep\(/.test(text)) naming.add(name);
  }
  assert.deepEqual(found, { ...NAMED, ...Object.fromEntries(Object.entries(SAFE).map(([k, [n]]) => [k, n])) });
  for (const name of Object.keys(NAMED)) assert.ok(naming.has(name === 'ask-block.tsx' ? 'NextApp.tsx' : name), name + ' names what is typed in it');
});
