// Stands in for a test runner whose first call has one ordinary failed test in a file that finished, and whose second call
// passes it but runs past the per-file limit (P9_FAIL_FILE) and still exits 0. scripts/retry-once.mjs must stay red.
// RETRY_LIMIT_ON_RETRY=0 leaves the limit line out, which must then be green, also when RETRY_FILE_DONE=0 leaves out the
// file's summary line (Node's force exit can drop it after every test passed).
import { count } from './count.mjs';

const file = 'test/fixtures/retry/flaky-once.test.mjs', id = file + ':7:1', title = 'flaky fails once';
if (count('limit-runner') === 1) {
  process.stderr.write(`✖ failed now: ${title} (${file}:7)\n  AssertionError\nP9_FAIL ${id} :: ${title}\nP9_FAIL_ENTRY ${file}\nP9_FILE_DONE ${file}\nP9_RUN_DONE\n`);
  process.exit(1);
}
if (process.env.RETRY_LIMIT_ON_RETRY !== '0') process.stderr.write(`P9_FAIL_FILE ${file} :: ran past the per-file limit\n`);
process.stderr.write(`P9_PASS ${id} :: ${title}\n${process.env.RETRY_FILE_DONE === '0' ? '' : `P9_FILE_DONE ${file}\n`}P9_RUN_DONE\n`);
