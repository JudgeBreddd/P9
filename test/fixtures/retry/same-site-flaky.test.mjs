// Two tests declared at one place both fail once and then pass (scripts/retry-once.mjs).
import test from 'node:test';
import assert from 'node:assert/strict';
import { count } from './count.mjs';

const attempt = count('same-site-flaky');
for (const n of [1, 2]) test('twice declared', () => { assert.ok(attempt > 1, `case ${n}: the first run fails`); });
