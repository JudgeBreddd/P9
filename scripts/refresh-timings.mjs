// Refreshes test/timings.json (seconds per test file, which test/shard.mjs balances the shards by) from a green Tests run's
// shard logs. A file's time is test/file-limit.mjs's `P9_TIME <file> <ms>` line, the file's wall time.
// - node scripts/refresh-timings.mjs [run id]: the whole list, from a run of any branch whose 8 shards all ran and
//   finished; with no id, main's newest green push run. A file the run did not time keeps its old time; a file no longer
//   on disk is dropped.
// - node scripts/refresh-timings.mjs --add <run id>: only the files a green run of named files timed (a Tests dispatch
//   naming them, which runs no quick check and one shard), the way to time files only a branch has. Nothing else changes.
// - node scripts/refresh-timings.mjs --missing: when files have no time and main's newest green push run had uneven groups, that
//   run's times for those files only: the ones of LONG seconds or more, and once more than LIMIT have none, all of them. A
//   maintainer's tool runs it before a pull request opens, so without GitHub it says so and changes nothing. A merge conflict
//   in the list: keep both sides.
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const SCRIPT = 'node scripts/refresh-timings.mjs';
export const SHARDS = 8; // test.yaml's shard count (`node test/shard.mjs "$SHARD" 8`); test/timings.test.mjs holds them equal
export const LIMIT = 10; // short shard files --missing leaves untimed: each counts 8 s in test/shard.mjs, so a few do no harm
const LONG = 60; // seconds from which one untimed file makes its shard late by itself
const UNEVEN = 1.3; // the longest shard over the shortest: under it no log is read, as there is nothing to even out

// fileTimes(log text) -> { 'name.test.mjs': whole seconds, at least 1 }. A file retry-once ran again has two lines, one per full
// run of the file; the longer one is kept.
export function fileTimes(log) {
  const ms = {};
  for (const l of log.split('\n')) {
    const m = /^(?:\S+Z )?P9_TIME (\S+) (\d+)\s*$/.exec(l);
    if (m) ms[path.basename(m[1])] = Math.max(ms[path.basename(m[1])] ?? 0, Number(m[2]));
  }
  return Object.fromEntries(Object.entries(ms).map(([file, t]) => [file, Math.max(1, Math.round(t / 1000))]));
}

// The shard files with no time.
export const untimed = (timings, files) => files.filter((n) => !(n in timings));

// Whether a run's longest Linux shard took clearly more than its shortest, from the jobs' own times.
const uneven = (jobs) => {
  const took = jobs.filter((j) => /^linux \(\d+\)$/.test(j.name)).map((j) => Date.parse(j.completedAt) - Date.parse(j.startedAt));
  return Math.max(...took) > UNEVEN * Math.min(...took);
};

// Why a run can't be used, or null. run: gh run view's { workflowName, event, conclusion, jobs }; logs: shard -> its tests.log.
// A full refresh needs all SHARDS shards; --add (add) needs the shards the run has. Each log must hold P9_RUN_DONE, which
// file-limit writes only once every file on the call's command line reported, and so wrote its P9_TIME (the job is green
// only when every call in it exited 0).
export function refusal(id, run, logs, add = false) {
  if (run.workflowName !== 'Tests' || run.conclusion !== 'success') return `run ${id} is not a green Tests run (${run.workflowName}, ${run.conclusion})`;
  const shards = add ? run.jobs.flatMap((j) => /^linux \((\d+)\)$/.exec(j.name)?.[1] ?? []).map(Number) : [...Array(SHARDS).keys()];
  if (!shards.length) return `run ${id} ran no Linux shard`;
  // --add is the repair for named files, so only their run: a dispatch with the one shard linux (0). A full run is the full refresh's.
  if (add && (run.event !== 'workflow_dispatch' || shards.join() !== '0')) return `run ${id} is not a Tests dispatch of named files (${run.event}, ${shards.length} shard${shards.length === 1 ? '' : 's'}); --add takes only that, so use ${SCRIPT} ${id}`;
  for (const i of shards) {
    if (run.jobs.find((j) => j.name === `linux (${i})`)?.conclusion !== 'success') return `run ${id} has no green linux (${i}) shard${add ? '' : ` (a run of named files has one shard: use --add)`}`;
    if (!logs[i]?.split('\n').some((l) => /^(?:\S+Z )?P9_RUN_DONE\s*$/.test(l))) return `run ${id}'s shard ${i} log is missing or never finished`;
    if (!Object.keys(fileTimes(logs[i])).length) return `run ${id}'s shard ${i} log has no P9_TIME lines (a run from before test/file-limit.mjs wrote them)`;
  }
  return null;
}

// The new timings.json: old, with the run's times. names: the test files on disk. add: true, only what the run timed;
// 'missing', only what old has no time for.
export function merged(old, fresh, names, add = false) {
  if (add === 'missing') names = names.filter((n) => !(n in old));
  if (add) return Object.fromEntries(Object.entries({ ...old, ...Object.fromEntries(names.filter((n) => n in fresh).map((n) => [n, fresh[n]])) }).sort(([a], [b]) => (a < b ? -1 : 1)));
  return Object.fromEntries(names.flatMap((n) => (n in fresh ? [[n, fresh[n]]] : n in old ? [[n, old[n]]] : [])));
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const repo = path.join(path.dirname(fileURLToPath(import.meta.url)), '..'), gh = (...args) => execFileSync('gh', args, { cwd: repo, encoding: 'utf8', stdio: 'pipe' }).trim();
  const flag = process.argv[2], add = flag === '--add', missing = flag === '--missing', arg = missing ? undefined : process.argv[add ? 3 : 2];
  if (add && !arg) throw new Error(`usage: ${SCRIPT} --add <run id>`);
  const file = path.join(repo, 'test/timings.json'), old = JSON.parse(readFileSync(file, 'utf8'));
  const names = readdirSync(path.join(repo, 'test')).filter((n) => n.endsWith('.test.mjs')).sort();
  let few = false; // --missing with up to LIMIT files: only the long ones
  if (missing) {
    const quick = execFileSync(process.execPath, ['test/shard.mjs', 'quick'], { cwd: repo, encoding: 'utf8' }).trim().split(/\s+/).map((f) => path.basename(f));
    const none = untimed(old, names.filter((n) => !quick.includes(n))).length;
    if (!none) process.exit(0);
    few = none <= LIMIT;
  }
  // Opening a pull request does not wait on GitHub answering here: --missing says why and ends.
  const ask = (...args) => {
    try { return gh(...args); } catch (e) {
      if (!missing) throw e;
      console.error(`test times not added: ${String(e.stderr || e.message).trim().split('\n')[0]}`);
      process.exit(0);
    }
  };
  const id = arg || ask('run', 'list', '--workflow', 'test.yaml', '--branch', 'main', '--event', 'push', '--status', 'success', '--limit', '1', '--json', 'databaseId', '-q', '.[0].databaseId');
  const run = JSON.parse(ask('run', 'view', id, '--json', 'workflowName,event,conclusion,headBranch,headSha,jobs'));
  if (missing && !uneven(run.jobs)) process.exit(0);
  const dir = mkdtempSync(path.join(os.tmpdir(), 'timings-'));
  try {
    gh('run', 'download', id, '-p', 'tests-log-[0-9]*', '-D', dir);
    const logs = Object.fromEntries(readdirSync(dir).map((d) => [d.replace('tests-log-', ''), path.join(dir, d, 'tests.log')]).filter(([, f]) => existsSync(f)).map(([i, f]) => [i, readFileSync(f, 'utf8')]));
    const why = refusal(id, run, logs, add);
    if (why) throw new Error(why);
    const fresh = Object.assign({}, ...Object.values(logs).map(fileTimes));
    if (few) for (const n in fresh) if (fresh[n] < LONG) delete fresh[n];
    const next = merged(old, fresh, names, missing ? 'missing' : add);
    writeFileSync(file, JSON.stringify(next, null, 2) + '\n');
    const timed = names.filter((n) => n in fresh && !(missing && n in old));
    console.log(`test/timings.json ${add || missing ? 'added to' : 'refreshed'} from run ${id} (${run.headBranch} ${run.headSha.slice(0, 8)}, ${Object.keys(logs).length} shard logs): ${timed.length} files timed${add || missing ? ` (${timed.map((n) => `${n} ${old[n] ?? 'none'} -> ${next[n]}`).join(', ')})` : `, ${Object.keys(next).length - timed.length} kept from before`}, ${names.length - Object.keys(next).length} of ${names.length} with no time`);
  } finally { rmSync(dir, { recursive: true, force: true }); }
}
