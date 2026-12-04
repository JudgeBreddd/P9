// Stands in for a test runner whose only call has a file that ran past the per-file limit and then finished, exiting 0:
// off Linux the limit names a file without killing it. scripts/retry-once.mjs must exit nonzero without a retry.
import { count } from './count.mjs';

const file = 'test/fixtures/retry/flaky-once.test.mjs';
count('limit-first-runner');
process.stderr.write(`P9_FAIL_FILE ${file} :: ran past the per-file limit\nP9_PASS ${file}:7:1 :: flaky fails once\nP9_FILE_DONE ${file}\nP9_RUN_DONE\n`);
