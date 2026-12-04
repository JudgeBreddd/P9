// Fails the first time it runs in a TMPDIR and passes after (scripts/retry-once.mjs); its sibling passes and counts its runs.
import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const count = (name) => {
  const file = path.join(os.tmpdir(), name), n = (existsSync(file) ? Number(readFileSync(file, 'utf8')) : 0) + 1;
  writeFileSync(file, String(n));
  return n;
};
test('steady passes', () => { count('steady'); });
test('flaky fails once', () => { assert.ok(count('flaky') > 1, 'the first run fails'); });
