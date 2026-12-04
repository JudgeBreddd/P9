// Refreshes test/timings.json (seconds per test file, which test/shard.mjs balances the shards by) from a green Tests run's
// shard logs: node scripts/refresh-timings.mjs [run id]. With no id it takes main's newest green push run. Any branch's run
// will do (dispatch Tests on a branch to time files only it has), as long as all of its shards ran and finished.
// A file's time is test/file-limit.mjs's `P9_TIME <file> <ms>` line, the file's wall time. A file the run did not time
// keeps its old time; a file no longer on disk is dropped.
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const SCRIPT = 'node scripts/refresh-timings.mjs';
export const SHARDS = 7; // test.yaml's shard count (`node test/shard.mjs "$SHARD" 7`); test/timings.test.mjs holds them equal

// fileTimes(log text) -> { 'name.test.mjs': whole seconds, at least 1 }. A file retry-once ran again has two lines; the
// longer is its full first run.
export function fileTimes(log) {
  const ms = {};
  for (const l of log.split('\n')) {
    const m = /^(?:\S+Z )?P9_TIME (\S+) (\d+)\s*$/.exec(l);
    if (m) ms[path.basename(m[1])] = Math.max(ms[path.basename(m[1])] ?? 0, Number(m[2]));
  }
  return Object.fromEntries(Object.entries(ms).map(([file, t]) => [file, Math.max(1, Math.round(t / 1000))]));
}

// Why a run can't refresh the whole list, or null. run: gh run view's { workflowName, conclusion, jobs }; logs: shard -> its tests.log.
export function refusal(id, run, logs) {
  if (run.workflowName !== 'Tests' || run.conclusion !== 'success') return `run ${id} is not a green Tests run (${run.workflowName}, ${run.conclusion})`;
  for (let i = 0; i < SHARDS; i++) {
    if (run.jobs.find((j) => j.name === `linux (${i})`)?.conclusion !== 'success') return `run ${id} has no green linux (${i}) shard (a run of named files has one shard; dispatch Tests with no files)`;
    if (!logs[i]?.split('\n').some((l) => /^(?:\S+Z )?P9_RUN_DONE\s*$/.test(l))) return `run ${id}'s shard ${i} log is missing or never finished`;
    if (!Object.keys(fileTimes(logs[i])).length) return `run ${id}'s shard ${i} log has no P9_TIME lines (a run from before test/file-limit.mjs wrote them)`;
  }
  return null;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const repo = path.join(path.dirname(fileURLToPath(import.meta.url)), '..'), gh = (...args) => execFileSync('gh', args, { cwd: repo, encoding: 'utf8' }).trim();
  const id = process.argv[2] || gh('run', 'list', '--workflow', 'test.yaml', '--branch', 'main', '--event', 'push', '--status', 'success', '--limit', '1', '--json', 'databaseId', '-q', '.[0].databaseId');
  const run = JSON.parse(gh('run', 'view', id, '--json', 'workflowName,conclusion,headBranch,headSha,jobs'));
  const dir = mkdtempSync(path.join(os.tmpdir(), 'timings-'));
  try {
    gh('run', 'download', id, '-p', 'tests-log-[0-9]*', '-D', dir);
    const logs = Object.fromEntries(readdirSync(dir).map((d) => [d.replace('tests-log-', ''), path.join(dir, d, 'tests.log')]).filter(([, f]) => existsSync(f)).map(([i, f]) => [i, readFileSync(f, 'utf8')]));
    const why = refusal(id, run, logs);
    if (why) throw new Error(why);
    const fresh = Object.assign({}, ...Object.values(logs).map(fileTimes));
    const file = path.join(repo, 'test/timings.json'), old = JSON.parse(readFileSync(file, 'utf8'));
    const names = readdirSync(path.join(repo, 'test')).filter((n) => n.endsWith('.test.mjs')).sort();
    const next = Object.fromEntries(names.flatMap((n) => (n in fresh ? [[n, fresh[n]]] : n in old ? [[n, old[n]]] : [])));
    writeFileSync(file, JSON.stringify(next, null, 2) + '\n');
    const timed = names.filter((n) => n in fresh).length;
    console.log(`test/timings.json from run ${id} (${run.headBranch} ${run.headSha.slice(0, 8)}, ${SHARDS} shard logs): ${timed} files timed, ${Object.keys(next).length - timed} kept from before, ${names.length - Object.keys(next).length} of ${names.length} with no time`);
  } finally { rmSync(dir, { recursive: true, force: true }); }
}
