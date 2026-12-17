// #1250 item 11: usage totals picked up where the last run saved them (ledger.mjs + checkpoint.mjs).
import test from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import { mkdtemp, rm } from 'node:fs/promises';
import { openLedger } from '../apps/server/ledger.mjs';

const used = (amount) => ({ sessionUpdate: 'usage_update', used: 1, size: 10, cost: { amount, currency: 'USD' } });
const turn = { usage: { inputTokens: 10, outputTokens: 5, cachedReadTokens: 2 } };

test('a restart resumes the usage fold from its saved cursor; a changed ledger or other code reads from 0; a delete stays subtracted', async (t) => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'p9-usage-resume-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'p9.db');
  let ledger = openLedger(file);
  ledger.append('a', 'update', used(0.5)); ledger.append('a', 'turn-end', turn);
  ledger.append('b', 'update', used(0.25)); ledger.append('b', 'turn-end', turn);
  const before = ledger.usage();
  assert.deepEqual(before.totals, { inputTokens: 20, outputTokens: 10, cachedTokens: 4, costUsd: 0.75 });
  ledger.db.close();

  // Resumed: a row already folded is changed behind its back, and the resumed totals do not see it (proof no re-read).
  ledger = openLedger(file);
  ledger.db.prepare("UPDATE events SET data = ? WHERE conversation = 'a' AND type = 'turn-end'").run(JSON.stringify({ usage: { inputTokens: 1000, outputTokens: 0, cachedReadTokens: 0 } }));
  assert.deepEqual(ledger.usage().totals, before.totals);
  ledger.append('a', 'turn-end', turn); // rows after the cursor are still read
  assert.equal(ledger.usage().totals.inputTokens, 30);
  // A delete: subtracted, saved, and a restart keeps it subtracted with the spend back from the 'deleted' event.
  const { usage: spent } = ledger.remove('b');
  ledger.append('b', 'deleted', { usage: spent });
  const afterDelete = ledger.usage().totals;
  ledger.db.close();
  ledger = openLedger(file);
  assert.deepEqual(ledger.usage().totals, afterDelete);

  // Other code: the saved version no longer matches, so the fold reads from 0 and now sees the changed row.
  ledger.db.exec("UPDATE checkpoints SET version = 'other'");
  ledger.db.close();
  ledger = openLedger(file);
  assert.equal(ledger.usage().totals.inputTokens, 1000 + 10 + 10, 'full read from event 0');
  ledger.db.close();
  console.log('PASS usage resume: saved fold reused across restarts and a delete; other code reads from 0');
});
