// The chat list asks, per chat, whether it was ever renamed. With no index for that, a chat never renamed had every one of
// its events read to say no: on a ledger of four million events (most of them streamed updates) the list took 600 ms of
// the daemon's time, twice on each phone open. The renamed index answers it from the few rename events.
import test from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import { mkdtemp, rm } from 'node:fs/promises';
import { DatabaseSync } from 'node:sqlite';
import { openLedger } from '../apps/server/ledger.mjs';

test('the chat list reads whether a chat was renamed through its own index', async (t) => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'p9-list-index-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'p9.db');
  openLedger(file).db.close();
  const db = new DatabaseSync(file, { readOnly: true });
  const plan = db.prepare("EXPLAIN QUERY PLAN SELECT EXISTS (SELECT 1 FROM events WHERE conversation = ? AND type = 'renamed')").all('c').map((row) => row.detail).join('; ');
  db.close();
  assert.match(plan, /events_renamed/, 'read through the renamed index: ' + plan);
});
