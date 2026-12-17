// What Dev Focus and Files deleted leaves the recovery folder after DELETED_KEEP_MS; a save's or sync's copy stays.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pruneDeleted, DELETED_KEEP_MS } from '../apps/server/server.mjs';

test('pruneDeleted: deleted folders and file copies older than the keep time go; newer ones and other copies stay', async (t) => {
  const recovery = fs.mkdtempSync(path.join(os.tmpdir(), 'p9-prune-'));
  t.after(() => fs.rmSync(recovery, { recursive: true, force: true }));
  const now = Date.parse('2026-12-17T12:00:00.000Z');
  const tag = (ms) => 'dev-delete-' + new Date(now - ms).toISOString().replace(/[:.]/g, '-') + '-ab12cd34';
  const old = tag(DELETED_KEEP_MS + 60_000), fresh = tag(DELETED_KEEP_MS - 60_000);
  const make = (...parts) => { fs.mkdirSync(path.join(recovery, ...parts.slice(0, -1)), { recursive: true }); fs.writeFileSync(path.join(recovery, ...parts), 'x'); };
  make(old + '-node_modules', 'pkg', 'index.js');
  make(fresh + '-dist', 'app.js');
  make('replaced', old, 'notes.md');
  make('replaced', fresh, 'todo.md');
  make('replaced', '2026-12-01T00-00-00-000Z-ab12cd34', 'saved.md'); // an upload's copy: not a delete
  make('.p9-conflict-old.md');
  // A link inside a deleted folder is removed, never followed.
  const outside = fs.mkdtempSync(path.join(os.tmpdir(), 'p9-prune-outside-'));
  t.after(() => fs.rmSync(outside, { recursive: true, force: true }));
  fs.writeFileSync(path.join(outside, 'keep.txt'), 'mine');
  fs.symlinkSync(outside, path.join(recovery, old + '-node_modules', 'link'));

  await pruneDeleted(recovery, now);
  assert.deepEqual(fs.readdirSync(recovery).sort(), ['.p9-conflict-old.md', fresh + '-dist', 'replaced'].sort());
  assert.deepEqual(fs.readdirSync(path.join(recovery, 'replaced')).sort(), ['2026-12-01T00-00-00-000Z-ab12cd34', fresh].sort());
  assert.equal(fs.readFileSync(path.join(outside, 'keep.txt'), 'utf8'), 'mine', 'a link target outside is untouched');
  assert.equal(DELETED_KEEP_MS, 2 * 3600_000);
  await pruneDeleted(path.join(recovery, 'missing')); // no recovery folder: nothing to do, no throw
});
