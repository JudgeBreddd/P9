// Stands in for a test runner that reports one failed test and then dies by signal before it finishes; a second call
// passes that test. scripts/retry-once.mjs must not retry it.
import { count } from './count.mjs';

const id = 'test/fixtures/retry/flaky-once.test.mjs:7:1', title = 'flaky fails once';
if (count('crash-runner') === 1) {
  process.stderr.write(`✖ failed now: ${title} (test/fixtures/retry/flaky-once.test.mjs:7)\n  AssertionError\nP9_FAIL ${id} :: ${title}\n`);
  process.kill(process.pid, 'SIGKILL');
}
process.stderr.write(`P9_PASS ${id} :: ${title}\nP9_RUN_DONE\n`);
