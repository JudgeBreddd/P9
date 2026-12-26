// I3 worker window, what it reads (OPEN-ITEMS 6.5, page half, part A): the Sprint View's Details under a chat's row shows
// its folder's branch, head and changed files, its items, its notes file's first lines and its last reply. The server's
// part is look on each sprint_status worker (sprint-hooks.mjs view): one git status per chat, kept 15 s (the page reads
// the status every 5 s), bounded by a timeout, and none for a closed sprint. The page's part is the Sprint page's Details (sprint-view-rules.mjs lookFacts, lookItems).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { createHooks, parseStatus } from '../apps/server/sprint-hooks.mjs';
import { lookFacts, lookItems, ctxPct } from '../apps/web/src/sprint-view-rules.mjs';

const EA = '33333333-3333-4333-8333-333333333333', EB = '44444444-4444-4444-8444-444444444444', EC = '55555555-5555-4555-8555-555555555555', ED = '66666666-6666-4666-8666-666666666666';
const tmp = (name) => fs.mkdtempSync(path.join(os.tmpdir(), name));
const git = (cwd, ...args) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', '-c', 'commit.gpgsign=false', ...args], { cwd, stdio: 'pipe' }).toString();

test('I3 worker window: parseStatus reads branch, head and changed files from git status --porcelain=v2 --branch -z', () => {
  const sha = 'a'.repeat(40);
  const out = [`# branch.oid ${sha}`, '# branch.head sprint/x/build', '# branch.upstream origin/x', '1 .M N... 100644 100644 100644 b c src/a file.mjs',
    '2 R. N... 100644 100644 100644 b c R100 new.mjs', 'old.mjs', 'u UU N... 100644 100644 100644 100644 b c d both.mjs', '? notes/new.md', ''].join('\0');
  assert.deepEqual(parseStatus(out), { branch: 'sprint/x/build', head: sha, changed: { count: 4, files: ['src/a file.mjs', 'new.mjs', 'both.mjs', 'notes/new.md'] } },
    'a rename names its new path once (the old path is its own record), a space in a path is kept');
  assert.deepEqual(parseStatus('# branch.oid (initial)\0# branch.head main\0'), { branch: 'main', head: null, changed: { count: 0, files: [] } }, 'a branch with no commit yet');
  assert.equal(parseStatus(`# branch.oid ${sha}\0# branch.head (detached)\0`).branch, null, 'detached');
  const many = parseStatus(['# branch.oid (initial)', '# branch.head m', ...Array.from({ length: 25 }, (_, i) => `? f${i}`)].join('\0'));
  assert.deepEqual([many.changed.count, many.changed.files.length, many.changed.files.at(-1)], [25, 20, 'f19'], 'the count is every file, the list the first 20');
});

// A sprint: lead EA, workers EB (a git folder with a commit and an untracked file), EC (a folder that is not git) and ED
// (no folder). r.closed: the sprint is closed with a record.
function rig() {
  const repo = tmp('p9-i3-repo-'), plain = tmp('p9-i3-plain-');
  git(repo, 'init', '-q', '-b', 'sprint/s/build'); fs.writeFileSync(path.join(repo, 'a.txt'), 'a'); git(repo, 'add', 'a.txt'); git(repo, 'commit', '-qm', 'one');
  fs.writeFileSync(path.join(repo, 'new.txt'), 'n');
  const folders = { [EA]: null, [EB]: repo, [EC]: plain, [ED]: null }, keys = { [EB]: 'build', [EC]: 'docs', [ED]: null };
  const r = { repo, closed: null, notes: { 'notes/build.md': '## Goal\n\n## Now\nDoing: B4\nNext:\n\x1b[31mred\x1b[0m line\n\n## Waiting on\n<!-- what,\nsince when -->\n\n## Decisions\n' + Array.from({ length: 20 }, (_, i) => `- Decision ${i}`).join('\n') + '\n\n## Ideas\n<!-- none -->\n' },
    replies: { [EB]: 'Pushed B4. Done.', [EC]: '' }, gauges: {}, modes: {} };
  const info = (c) => (c in folders ? { title: c.slice(0, 2), provider: 'fake' } : null);
  const chat = { lock: () => ({ on: false }), info, family: () => [{ id: EA }, ...[EB, EC, ED].map((id) => ({ id, parent: EA, key: keys[id] }))], list: () => [],
    sprint: () => ({}), gauge: (c) => r.gauges[c] ?? null, lastMode: (c) => r.modes[c] ?? null, startFolder: async (c) => folders[c], scriptLibrary: () => [], allowScripts: () => false, paused: () => false,
    socketPath: '/nowhere', note: async () => ({}), closing: () => false, reply: (c) => r.replies[c] ?? '',
    sprintFiles: { exists: (c) => c === EA, read: (c, name) => (name === 'sprint.md' ? '# Plan\n\n- [ ] B4: build it; role build\n' : r.notes[name] ?? null), folderOf: () => repo, log: () => {} },
    projects: { merge: () => true, started: () => ({ at: 0, by: 'owner', plan: null, scripts: [] }), closed: () => r.closed, prepOf: () => null, record: async () => null, sprintSet: async () => ({ source: null, setup: '' }) } };
  r.hooks = createHooks({ chat, usage: async () => null, stateOf: () => 'idle', rolesOf: () => ({ error: 'none' }), allowed: async () => true, ticking: false });
  r.look = async (id) => (await r.hooks.view(EA)).workers.find((w) => w.chat === id).look;
  return r;
}

test('I3 worker window: sprint_status gives each chat its look: branch, head, changed files, notes tail and last reply', async () => {
  const r = rig(), head = git(r.repo, 'rev-parse', 'HEAD').trim(), b = await r.look(EB);
  assert.deepEqual(b.git, { branch: 'sprint/s/build', head, changed: { count: 1, files: ['new.txt'] } });
  assert.equal(b.notes.file, 'notes/build.md');
  assert.equal(b.notes.tail.length, 15, 'the first 15 lines that say something');
  assert.deepEqual([b.notes.tail[0], b.notes.tail[1], b.notes.tail[3], b.notes.tail.at(-1)], ['## Now', 'Doing: B4', '## Decisions', '- Decision 10'], 'no empty heading, hint or empty line');
  assert.equal(r.notes['notes/build.md'].includes('\x1b'), true); assert.equal((await r.hooks.view(EA)).workers.some((w) => JSON.stringify(w.look).includes('\\u001b')), false, 'no control character reaches the page');
  assert.equal(b.reply, 'Pushed B4. Done.', 'a line separator in a reply is a space');
  const c = await r.look(EC), d = await r.look(ED);
  assert.deepEqual([c.git, c.notes, c.reply], [null, null, null], 'a folder that is not git: no git; no notes file; no reply yet');
  assert.equal(d.git, null, 'no folder: no git');
  assert.equal(d.notes, null, 'a worker without a key reads notes/<chat ID>.md, which is not there');
});

test('I3 worker window: one look per chat is kept 15 s, so the page\'s 5 s reads do not run git each time', async () => {
  const r = rig(), first = await r.look(EB);
  fs.writeFileSync(path.join(r.repo, 'second.txt'), 's');
  r.replies[EB] = 'a newer reply';
  const again = await r.look(EB);
  assert.deepEqual(again, first, 'a read within 15 s answers the kept look (no second git status)');
  const both = await Promise.all([r.hooks.view(EA), r.hooks.view(EA)]);
  assert.deepEqual(both[0].workers.map((w) => w.look), both[1].workers.map((w) => w.look), 'two reads at once share one look');
});

test('I3 worker window: a git that does not answer is stopped after 5 s and the look says no git; a closed sprint runs no git at all', { timeout: 30000 }, async () => {
  const bin = tmp('p9-i3-bin-'), ran = path.join(bin, 'ran');
  fs.writeFileSync(path.join(bin, 'git'), `#!/bin/sh\necho x >> '${ran}'\nexec sleep 30\n`, { mode: 0o755 });
  const r = rig(), closed = rig(); // made before the stand-in git is first on PATH
  const PATH = process.env.PATH; process.env.PATH = bin + path.delimiter + PATH;
  try {
    const t = Date.now(), b = await r.look(EB);
    assert.equal(b.git, null);
    assert.ok(Date.now() - t < 12000, `bounded by the timeout, took ${Date.now() - t} ms`);
    assert.equal(fs.readFileSync(ran, 'utf8').split('\n').filter(Boolean).length, 2, 'git ran for the two chats with a folder');
    fs.rmSync(ran);
    closed.closed = { at: 1, by: 'owner', record: { sprint: { id: EA }, workers: [{ chat: EB, look: { git: null, notes: null, reply: 'at Close' } }] } };
    const v = await closed.hooks.view(EA);
    assert.equal(v.workers[0].look.reply, 'at Close', 'a closed sprint answers with its record');
    assert.equal(fs.existsSync(ran), false, 'a closed sprint ran git');
  } finally { process.env.PATH = PATH; }
});

test('I3 worker window: a stopped chat keeps the effort it ran on, from its newest config, as it keeps its model', async () => {
  const r = rig();
  r.gauges[EB] = { model: 'haiku', effort: 'low', context: null, spent: null }; // a stopped chat: info has no live session, so no model or effort
  const b = (await r.hooks.view(EA)).workers.find((w) => w.chat === EB);
  assert.deepEqual([b.model, b.effort], ['haiku', 'low']);
});

test('I3 worker window: a stopped chat keeps the mode it ran in, from its newest mode event', async () => {
  const r = rig();
  r.modes[EB] = 'auto'; // a stopped chat: info has no live session, so no mode; chat.lastMode reads its newest mode event
  const ws = (await r.hooks.view(EA)).workers, b = ws.find((w) => w.chat === EB);
  assert.equal(b.mode, 'auto');
  assert.equal(ws.find((w) => w.chat === EC).mode, null, 'a chat that never told a mode has none');
});

const s = (workers, items = []) => ({ sprint: { id: 'L' }, closed: null, workers, items, done: { merged: 0, ticked: 0, total: items.length }, spent: null, scripts: { running: 0, additional: 0, waiting: 0 } });
const w = (chat, more) => ({ chat, key: chat, title: chat, provider: 'fake', profile: null, model: 'm', effort: null, state: 'idle', folder: '/w/' + chat, work: null, ...more });
const look = (x) => Object.fromEntries(lookFacts(x));

// Details under each chat row (next/sprint-page.tsx ChatRow): the rows lookFacts gives and its own items. Drawn, opened and
// kept open across the 5 s re-read, with its notes and last reply, at 390 px with no sideways scroll: next-live's Sprint page Details test.
test('I3 worker window: Details under each row shows the look, items and review', () => {
  const sha = 'b'.repeat(40), items = [{ id: 'B4', text: 'B4: build it', role: 'a', ticked: false, review: { state: 'fix', fixes: 1 } }, { id: 'B5', text: 'B5: <next>', role: 'a', ticked: false }, { id: 'D1', text: 'D1', role: 'b', ticked: false }];
  const a = w('a', { profile: 'p1', mode: 'auto', waiting: true, ready: { item: 'B4', commit: sha }, verdict: { result: 'fix', note: 'add a test' },
    look: { git: { branch: 'sprint/s/a', head: sha, changed: { count: 22, files: Array.from({ length: 20 }, (_, i) => `f${i}<`) } }, notes: { file: 'notes/a.md', tail: ['- Doing: <B4>'] }, reply: 'Pushed <b>.' } });
  const got = look(a);
  assert.equal(got.Role, 'a · profile p1 · mode auto');
  assert.equal(got.Branch, 'sprint/s/a · bbbbbbbb');
  assert.match(got.Changed, /^22 not committed: f0<, [^]*f19<, …$/);
  assert.equal(got.Review, 'Ready: B4 at bbbbbbbb · fix: add a test');
  assert.match(got.Question, /waiting for you/);
  assert.deepEqual(lookItems(a, s([a], items)), [['B4', 'B4: build it', 'Fix asked · 1 fix'], ['B5', 'B5: <next>', 'Open']], 'only its own role\'s items');
  const b = look(w('b', { folder: null, look: { git: null, notes: { file: 'notes/b.md', tail: [] }, reply: null } }));
  assert.deepEqual([b.Branch, b.Review], ['No folder', 'Nothing sent for review']);
  assert.equal(look(w('c', { look: { git: null, notes: null, reply: null } })).Branch, 'Not a git folder, or git did not answer in time');
  assert.equal(look(w('d', {})).Branch, 'Not read for this record', 'a record from before look says so');
});

test('I3 worker window: Details shows tokens used and the context of its limit, or says they are not reported yet; the row reads the same context', () => {
  const a = w('a', { spent: { inputTokens: 12000, outputTokens: 3400, cachedTokens: 0, costUsd: 0 }, context: { used: 50000, size: 200000 }, look: { git: null, notes: null, reply: null } });
  assert.deepEqual([look(a)['Tokens used'], look(a).Context], ['12K in · 3.4K out · 0 cached', '50K of 200K tokens · 25%']);
  assert.equal(ctxPct(a.context), 25, 'the row: its context as a share, from the same reading');
  const b = w('b', { spent: null, context: null, look: { git: null, notes: null, reply: null } });
  assert.deepEqual([look(b)['Tokens used'], look(b).Context, ctxPct(b.context)], ['Nothing reported yet', 'Nothing reported yet', null], 'no context reported: none on the row');
});
