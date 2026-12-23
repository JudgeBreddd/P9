// The Changes list's path, count and label rules, the Plan view's strikes and Create PR's message: the pure helpers /next's
// artifacts panel uses (live-card.mjs, NextApp.tsx). The panel itself is in next-artifacts-desktop.test.mjs.
import test from 'node:test';
import assert from 'node:assert/strict';
import { fwd, wsPath, kindOf, linesOf, prText } from '../apps/web/src/chat-files.mjs';
import { frameDoc } from '../apps/web/src/artifact-frame.mjs';
import { planMd } from '../apps/web/src/next/live-store.mjs';

test('Changes paths: a backslash splits only on Windows', () => {
  assert.equal(fwd('/srv/work/a\\b.md', { ws: '/srv/work' }), '/srv/work/a\\b.md');
  assert.equal(fwd('notes\\a\\b.md', { ws: '/srv/work' }), 'notes\\a\\b.md');
  assert.equal(fwd('C:\\work\\notes\\a.md', { ws: 'C:\\work' }), 'C:/work/notes/a.md');
  assert.equal(fwd('notes\\a.md', { ws: '\\\\server\\share' }), 'notes/a.md');
  assert.equal(fwd('/tmp/a\\b', { ws: null }), '/tmp/a\\b', 'before the workspace is known a POSIX path keeps its backslash');
  assert.equal(fwd('D:\\x\\y.md', { ws: null }), 'D:/x/y.md');
  // A chat moved from Windows, on a Linux daemon: its drive paths are outside the workspace, so Open in Dev is not offered.
  assert.equal(wsPath({ ws: '/srv/work' }, 'C:\\work\\proj\\a.md', 'proj'), null);
  assert.equal(wsPath({ ws: '/srv/work' }, '/srv/work/proj/a.md', 'proj'), 'proj/a.md');
  assert.equal(wsPath({ ws: 'C:\\work' }, 'C:\\work\\proj\\a.md', 'proj'), 'proj/a.md');
  assert.equal(wsPath({ ws: '/srv/work' }, 'notes/a.md', 'proj'), 'proj/notes/a.md');
  assert.equal(wsPath({ ws: '\\\\server\\share' }, '\\\\server\\share\\proj\\a.md', 'proj'), 'proj/a.md');
  assert.equal(wsPath({ ws: '/srv/work' }, '/etc/hostname', 'proj'), null, 'outside the workspace');
  assert.equal(wsPath({ ws: '/srv/work' }, '../up.md', 'proj'), null, 'a relative path climbing out');
  assert.equal(wsPath({}, '/srv/work/a.md', 'proj'), null, 'the workspace not known yet');
});

test('Changes counts: lines summed over the writes; the label from the newest create or delete', () => {
  const add = (n) => Array(n).fill(['add']), del = (n) => Array(n).fill(['del']);
  const created = { created: true, diff: add(3) }, edit = { diff: [...add(1), ...del(1), ['ctx']] };
  assert.equal(kindOf([edit]), 'Edited');
  assert.equal(kindOf([edit, edit]), 'Edited ×2');
  assert.equal(kindOf([created]), 'Created');
  assert.equal(kindOf([created, edit]), 'Created, edited ×1');
  assert.equal(kindOf([edit, { deleted: true }]), 'Deleted');
  assert.equal(kindOf([created, { deleted: true }, { created: true }]), 'Created', 'deleted then written again counts from the rewrite');
  assert.equal(kindOf([{ deleted: true }, edit]), 'Edited', 'an edit after a delete is an edit');
  assert.deepEqual(linesOf([created, edit, edit]), { add: 5, del: 2 }, 'context rows are not counted');
  assert.deepEqual(linesOf([{}]), { add: 0, del: 0 }, 'a write with no diff');
});

test('the Plan view strikes only a finished entry\'s own label; a Markdown copy of the same text strikes nothing', () => {
  const entries = [['completed', 'Read the send path.'], ['completed', 'Padded step. '], ['completed', ' '], ['completed', 'Show the sample:\n```js\nx()\n```'],
    ['completed', 'Parent step.\n  - [ ] Child step.'], ['in_progress', 'Build the frame.'], ['pending', 'Ship it.']];
  const src = planMd({ events: [{ t: 'plan', entries }] });
  const plan = frameDoc({ kind: 'plan', src }).html;
  assert.deepEqual([...plan.matchAll(/<s>([\s\S]*?)<\/s>/g)].map((m) => m[1].trim()), ['Read the send path.', 'Padded step.', 'Show the sample:', 'Parent step.'],
    'a blank entry strikes nothing, the code sample and the child step are not struck');
  assert.equal((plan.match(/<li>/g) ?? []).length, 8, 'the rows after a blank one or a code sample stay rows');
  assert.match(plan, /Build the frame\. <em>\(in progress\)<\/em>/);
  assert.equal(frameDoc({ kind: 'markdown', src }).html.includes('<s>'), false);
});

test('Create PR\'s message: the files as one JSON array, a rename\'s from and a delete marked, any name kept', () => {
  const text = prText([{ path: '/w/a.md' }, { path: '/w/new.md', from: '/w/old.md' }, { path: '/w/gone.md', deleted: true }, { path: '/w/q"\nx.md' }]);
  assert.match(text, /staged files not in the list and unpushed commits: if there are any, name them, ask me whether to include them and wait/);
  const json = JSON.parse(text.split('```json\n')[1].split('\n```')[0]);
  assert.deepEqual(json, [{ path: '/w/a.md' }, { path: '/w/new.md', from: '/w/old.md' }, { path: '/w/gone.md', deleted: true }, { path: '/w/q"\nx.md' }]);
  assert.equal(text.split('\n').filter((l) => l.startsWith('```')).length, 2, 'no line of the list opens a fence');
});

test('a Plan shares its comments with its Markdown copy', async () => {
  const { noteKind } = await import('../apps/web/src/artifact.mjs');
  assert.equal(noteKind('plan'), noteKind('markdown'));
  assert.notEqual(noteKind('html'), noteKind('markdown'));
});

test('kept artifacts: the newest 30 loaded are written once, not again on every draw', async () => {
  const { liveCard } = await import('../apps/web/src/next/live-card.mjs');
  const store = new Map(); let writes = 0;
  globalThis.localStorage = { getItem: (k) => store.get(k) ?? null, setItem: (k, v) => { writes++; store.set(k, v); }, removeItem: (k) => store.delete(k) };
  try {
    const F = '`'.repeat(3);
    const a = { id: 'a', loaded: true, project: null, agent: 'x', folder: '/w', events: Array.from({ length: 31 }, (_, i) => ({ t: 'agent', text: `Here:\n${F}markdown artifact T${i}\n# ${i}\n${F}` })) };
    const card = liveCard({ call: async () => ({ status: 503, body: {} }), usage: null, chat: () => a, emit() {}, later: () => 0 });
    card.view(a); card.view(a); card.view(a);
    assert.equal(writes, 1, 'written once');
    assert.deepEqual(JSON.parse(store.get('p9-artifacts:a')).map((x) => x.title), Array.from({ length: 30 }, (_, i) => 'T' + (i + 1)), 'the newest 30');
    // T1 sent again, then a new one: T1 moves to newest and T2, now the oldest, is the one pushed out.
    a.events.push({ t: 'agent', text: `Again:\n${F}markdown artifact T1\n# 1\n${F}` }, { t: 'agent', text: `New:\n${F}markdown artifact T31\n# 31\n${F}` });
    card.view(a);
    const titles = JSON.parse(store.get('p9-artifacts:a')).map((x) => x.title);
    assert.deepEqual([titles.length, titles.at(-2), titles.at(-1), titles.includes('T2')], [30, 'T1', 'T31', false]);
    // A deleted chat's kept ones go from storage.
    card.forget('a');
    assert.equal(store.has('p9-artifacts:a'), false);
  } finally { delete globalThis.localStorage; }
});
