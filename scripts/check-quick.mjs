// pnpm check:quick: CI's quick job runs this file, so a push checked with it ran what quick runs (one list, no copy to
// drift). Each check runs even when one before it failed, so one run names every problem; exits 1 if any failed.
// --no-tests skips the convention tests, for maintainers, who run those files (`node test/shard.mjs quick`) only in
// their capped test environment.
import { execFileSync, spawnSync } from 'node:child_process';

const quick = execFileSync(process.execPath, ['test/shard.mjs', 'quick'], { encoding: 'utf8' }).trim().split(/\s+/);
// The shards' reporters: spec for people, test/file-limit.mjs's P9_PASS lines for the sprint gate (without them
// a plan row naming one of these tests could never pass scripts/green-check.mjs), and its per-file limit.
// retry-once is what turns a file that ended in the middle of its tests with code 0 red.
const tests = ['node', 'scripts/retry-once.mjs', 'node', 'scripts/with-tmp.mjs', 'node', '--test', '--test-timeout=120000', '--test-force-exit', '--test-reporter=spec',
  '--test-reporter-destination=stdout', '--test-reporter=./test/file-limit.mjs', '--test-reporter-destination=stderr', ...quick];
const steps = [
  ['Type check', 'pnpm', 'check'],
  // Every installed package states a licence on scripts/licenses.mjs's allowed list (no frozen inventory).
  ['Licence inventory', 'node', 'scripts/licenses.mjs'],
  ['Scan', 'node', 'scripts/scan.mjs'],
  ['Next drift', 'node', 'scripts/check-next-drift.mjs'],
  ['Component pins', 'node', 'scripts/check-component-pins.mjs'],
  ...(process.argv.includes('--no-tests') ? [] : [['Convention tests', ...tests]]),
];
const failed = [];
for (const [name, cmd, ...args] of steps) {
  console.log(`\n> ${name}: ${cmd} ${args.join(' ')}`);
  const r = spawnSync(cmd === 'node' ? process.execPath : cmd, args, { stdio: 'inherit', shell: cmd === 'pnpm' && process.platform === 'win32' });
  if (r.status !== 0) { failed.push(name); if (process.env.GITHUB_ACTIONS) console.log(`::error title=${name}::${name} failed`); }
}
console.log(failed.length ? `\ncheck:quick FAILED: ${failed.join(', ')}` : '\ncheck:quick passed');
process.exitCode = failed.length ? 1 : 0;
