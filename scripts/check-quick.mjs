// pnpm check:quick: what CI's quick job runs, before a push. Each check runs even when one before it failed, so one run
// names every problem; exits 1 if any failed. test/check-quick.test.mjs keeps this list and the quick job's steps together.
import { execFileSync, spawnSync } from 'node:child_process';
import path from 'node:path';

const quick = execFileSync(process.execPath, ['test/shard.mjs', 'quick'], { encoding: 'utf8' }).trim().split(/\s+/);
export const steps = [
  ['pnpm', 'check'],
  ['node', 'scripts/licenses.mjs'],
  ['node', 'scripts/scan.mjs'],
  ['node', 'scripts/check-next-drift.mjs'],
  ['node', 'scripts/check-component-pins.mjs'],
  ['node', 'scripts/with-tmp.mjs', 'node', '--test', '--test-timeout=120000', '--test-force-exit', ...quick],
];

if (process.argv[1] && path.resolve(process.argv[1]) === import.meta.filename) {
  const failed = [];
  for (const [cmd, ...args] of steps) {
    console.log(`\n> ${cmd} ${args.join(' ')}`);
    const r = spawnSync(cmd === 'node' ? process.execPath : cmd, args, { stdio: 'inherit', shell: cmd === 'pnpm' && process.platform === 'win32' });
    if (r.status !== 0) failed.push(`${cmd} ${args[0]}`);
  }
  console.log(failed.length ? `\ncheck:quick FAILED: ${failed.join(', ')}` : '\ncheck:quick passed');
  process.exit(failed.length ? 1 : 0);
}
