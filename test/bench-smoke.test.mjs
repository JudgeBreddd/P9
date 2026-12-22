import test from 'node:test';
import assert from 'node:assert/strict';
import { runServerBench } from '../scripts/bench/server.mjs';

test('benchmark harness seeds a synthetic ledger and collects server metrics', { timeout: 60_000 }, async () => {
  const metrics = await runServerBench({ dbPath: null, outPath: null, quick: true });
  assert.equal(metrics.source, 'synthetic');
  assert.ok(metrics.ledger.events > 100);
  assert.equal(metrics.ledger.chats, 8);
  assert.equal(metrics.list.chats, 8);
  assert.ok(metrics.list.gzipBytes > 0 && metrics.list.gzipBytes <= metrics.list.jsonBytes);
  assert.ok(metrics.tail.returned > 0);
  assert.ok(metrics.events.returned > 0);
  assert.ok(metrics.search.build.hits > 0);
  assert.ok(metrics.delete && metrics.delete.events > 0);
  assert.ok(metrics.clientData[200].messageCount > 0);
});
