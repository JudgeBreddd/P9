// PD-1 (h): wait_chat (delegate.mjs) waits with chat.changed(ms, id). It wakes at an event of the chat it waits on, not
// at every event of every chat; left out, id still means any chat.
import test from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import { mkdir, mkdtemp, realpath, rm } from 'node:fs/promises';
import { openLedger } from '../apps/server/ledger.mjs';
import { createChat } from '../apps/server/chat.mjs';
import { createLifecycle } from '../apps/server/lifecycle.mjs';

test('chat.changed(ms, id) wakes at that chat\'s event, not at another chat\'s; with no id, at any chat\'s', async (t) => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'p9-chat-changed-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const ledger = openLedger(path.join(dir, 'ledger.db'));
  const chat = createChat({ ledger, workspace: dir, adapterOverride: path.join(import.meta.dirname, 'fake-acp-agent.mjs'),
    instance: 'changed-' + process.pid, lifecycle: createLifecycle() });
  t.after(() => chat.shutdown());
  const [a, b] = ['00000000-0000-4000-8000-000000000001', '00000000-0000-4000-8000-000000000002'];
  for (const id of [a, b]) ledger.db.prepare("INSERT INTO conversations (id, provider, title, state, created) VALUES (?, 'claude', ?, 'idle', ?)").run(id, id, Date.now());
  // 'woke' if the wait resolved within 300 ms (its own limit is 5 s), else 'waiting'.
  const within = (wait) => Promise.race([wait.then(() => 'woke'), new Promise((resolve) => setTimeout(() => resolve('waiting'), 300))]);

  const onA = chat.changed(5000, a);
  chat.unpin(b, 'card-1');
  assert.equal(await within(onA), 'waiting', 'an event of another chat woke a wait on chat a');
  chat.unpin(a, 'card-1');
  assert.equal(await within(onA), 'woke', 'an event of chat a did not wake a wait on it');
  const any = chat.changed(5000);
  chat.unpin(b, 'card-2');
  assert.equal(await within(any), 'woke', 'a wait with no chat did not wake at an event');
});

// The Git card's worktree list places each open chat by the folder of its newest 'folder' event (macroLink.chatsAt).
test('chatsAt names each open chat with its newest folder; an archived chat and one with no folder event are left out', async (t) => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'p9-chat-at-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const ledger = openLedger(path.join(dir, 'ledger.db'));
  const chat = createChat({ ledger, workspace: dir, adapterOverride: path.join(import.meta.dirname, 'fake-acp-agent.mjs'),
    instance: 'at-' + process.pid, lifecycle: createLifecycle() });
  t.after(() => chat.shutdown());
  const [a, b, c, d] = [1, 2, 3, 4].map((n) => '00000000-0000-4000-8000-00000000000' + n);
  const made = ledger.db.prepare("INSERT INTO conversations (id, provider, title, state, created, archived) VALUES (?, 'claude', ?, 'idle', ?, ?)");
  for (const [id, archived] of [[a, 0], [b, 0], [c, 1], [d, 0]]) made.run(id, id, Date.now(), archived);
  const folder = (id, at) => ledger.db.prepare("INSERT INTO events (conversation, type, data, at) VALUES (?, 'folder', ?, ?)").run(id, JSON.stringify({ folder: at, branch: 'main' }), Date.now());
  folder(a, '/w/repo'); folder(a, '/w/repo-side'); folder(b, '/w/repo'); folder(c, '/w/repo');
  ledger.db.prepare("INSERT INTO events (conversation, type, data, at) VALUES (?, 'user', ?, ?)").run(d, JSON.stringify({ text: 'hi' }), Date.now());
  const got = chat.macroLink.chatsAt().sort((x, y) => x.id.localeCompare(y.id));
  assert.deepEqual(got.map(({ id, folder }) => ({ id, folder })), [{ id: a, folder: '/w/repo-side' }, { id: b, folder: '/w/repo' }]);
  // What was read is kept: a move since is seen, other events leave it, and only the chats asked for are read.
  folder(a, '/w/third'); ledger.db.prepare("INSERT INTO events (conversation, type, data, at) VALUES (?, 'user', '{}', ?)").run(b, Date.now());
  assert.deepEqual(chat.macroLink.chatsAt().map((x) => x.folder).sort(), ['/w/repo', '/w/third']);
  assert.deepEqual(chat.macroLink.chatsAt((id) => id === b).map((x) => x.id), [b]);
});

// Switch branch asks which chats are working and where (macroLink.workingChats): the folder each starts in and the git
// repository folder set for it. An idle chat and an archived one are left out; one handed off to a terminal is not.
test('workingChats names each chat with work in flight, with its start folder and its repository folder', async (t) => {
  const dir = await realpath(await mkdtemp(path.join(os.tmpdir(), 'p9-working-')));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const ledger = openLedger(path.join(dir, 'ledger.db'));
  const chat = createChat({ ledger, workspace: dir, adapterOverride: path.join(import.meta.dirname, 'fake-acp-agent.mjs'), instance: 'working-' + process.pid, lifecycle: createLifecycle() });
  t.after(() => chat.shutdown());
  for (const f of ['one', 'two', 'repo']) await mkdir(path.join(dir, f));
  const [a, b, c, d] = [1, 2, 3, 4].map((n) => '00000000-0000-4000-8000-00000000000' + n);
  const made = ledger.db.prepare("INSERT INTO conversations (id, provider, title, state, created, archived, folder) VALUES (?, 'claude', ?, ?, ?, ?, ?)");
  made.run(a, 'a', 'turn', Date.now(), 0, 'one'); made.run(b, 'b', 'idle', Date.now(), 0, 'two'); made.run(c, 'c', 'turn', Date.now(), 1, 'one'); made.run(d, 'd', 'idle', Date.now(), 0, 'two');
  ledger.db.prepare("INSERT INTO prefs (key, value) VALUES (?, 'repo')").run('repo:' + a);
  ledger.db.prepare("INSERT INTO events (conversation, type, data, at) VALUES (?, 'handed-off', '{}', ?)").run(d, Date.now());
  // d's project is linked to a checkout its chats do not start in.
  const project = '00000000-0000-4000-8000-0000000000aa';
  ledger.db.prepare('UPDATE conversations SET project = ? WHERE id = ?').run(project, d);
  ledger.db.prepare('INSERT INTO prefs (key, value) VALUES (?, ?)').run('project-github:' + project, JSON.stringify({ repo: 'example/repo', folder: 'repo' }));
  assert.deepEqual((await chat.macroLink.workingChats()).sort((x, y) => x.id.localeCompare(y.id)),
    [{ id: a, title: 'a', folders: [path.join(dir, 'one'), path.join(dir, 'repo')], linked: null }, { id: d, title: 'd', folders: [path.join(dir, 'two')], linked: path.join(dir, 'repo') }]);
  assert.deepEqual([a, b, c, d].map((id) => chat.macroLink.chatWorking(id)), [true, false, false, true]);
});

// Work on PR's folder as a new chat would take it (macroLink.chatFolder): workspace-relative inside the workspace, and a
// folder outside it refused (not Unrestricted).
test('chatFolder maps a path inside the workspace to a relative folder and refuses one outside', async (t) => {
  const dir = await realpath(await mkdtemp(path.join(os.tmpdir(), 'p9-chat-folder-')));
  t.after(() => rm(dir, { recursive: true, force: true }));
  await mkdir(path.join(dir, 'ws', 'repo-pr-7'), { recursive: true }); await mkdir(path.join(dir, 'ws', '..x')); await mkdir(path.join(dir, 'out'));
  const ledger = openLedger(path.join(dir, 'ledger.db'));
  const chat = createChat({ ledger, workspace: path.join(dir, 'ws'), adapterOverride: path.join(import.meta.dirname, 'fake-acp-agent.mjs'),
    instance: 'cf-' + process.pid, lifecycle: createLifecycle() });
  t.after(() => chat.shutdown());
  assert.equal(await chat.macroLink.chatFolder(path.join(dir, 'ws', 'repo-pr-7')), 'repo-pr-7');
  // The workspace itself (a checkout directly in it puts its worktree beside it there), and a name that only starts with '..'.
  assert.equal(await chat.macroLink.chatFolder(path.join(dir, 'ws')), '');
  assert.equal(await chat.macroLink.chatFolder(path.join(dir, 'ws', '..x')), '..x');
  await assert.rejects(chat.macroLink.chatFolder(path.join(dir, 'out')), /unsafe-path/);
});
