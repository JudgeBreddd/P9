// The Git card's worktree list places each open chat by the folder of its newest 'folder' event (macroLink.chatsAt).
import test from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import { mkdtemp, rm } from 'node:fs/promises';
import { openLedger } from '../apps/server/ledger.mjs';
import { createChat } from '../apps/server/chat.mjs';
import { createLifecycle } from '../apps/server/lifecycle.mjs';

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
  assert.deepEqual(got, [{ id: a, folder: '/w/repo-side' }, { id: b, folder: '/w/repo' }]);
});
