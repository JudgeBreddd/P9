// Counts the runs of a retry fixture in RETRY_COUNT_DIR, which the test sets (a wrapper in between may change TMPDIR).
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';

export const count = (name) => {
  const file = path.join(process.env.RETRY_COUNT_DIR, name), n = (existsSync(file) ? Number(readFileSync(file, 'utf8')) : 0) + 1;
  writeFileSync(file, String(n));
  return n;
};
