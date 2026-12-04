// Refreshes test/timings.json (seconds per test file, which test/shard.mjs balances the shards by) from a green main
// Tests run's shard logs: node scripts/refresh-timings.mjs [run id]. With no id it takes main's newest green push run.
// A file's time is the sum of its top-level tests' times on spec's ✔ lines; spec names no file, so each line is matched to
// the nearest test/file-limit.mjs P9_PASS line with the same title (two files can share a title), or names the file itself. A file the run timed
// nothing for (all its tests skipped) keeps its old time; a file no longer on disk is dropped.
// ponytail: the sum leaves out each file's start-up and runs a little under its wall time; the shards only compare files.
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const SCRIPT = 'node scripts/refresh-timings.mjs';

// fileTimes(log text) -> { 'name.test.mjs': whole seconds, at least 1 }
export function fileTimes(log) {
  const lines = log.split('\n').map((l) => l.replace(/^\S+Z /, '').trimEnd());
  const passes = new Map();
  lines.forEach((l, i) => {
    const m = /^P9_PASS ((.+?)(?::\d+:\d+(?::\(\d+\))?)?) :: (.+)$/.exec(l);
    if (m) passes.set(m[3], [...(passes.get(m[3]) ?? []), { i, id: m[1], file: path.basename(m[2]) }]);
  });
  // By the test's own place (file:line:column[:(n)]): a file run again after a failure (scripts/retry-once.mjs) counts once, its last run.
  const ms = {};
  lines.forEach((l, i) => {
    const m = /^✔ (.+) \((\d+(?:\.\d+)?)ms\)$/.exec(l);
    // A file whose runner reports it as one entry is named by its own path on the line.
    const near = !m ? null : /\.test\.mjs$/.test(m[1]) ? { id: m[1], file: path.basename(m[1]) }
      : passes.get(m[1])?.reduce((a, b) => (Math.abs(b.i - i) < Math.abs(a.i - i) ? b : a));
    if (near) ms[near.id] = { file: near.file, t: Number(m[2]) };
  });
  const sum = {};
  for (const { file, t } of Object.values(ms)) sum[file] = (sum[file] ?? 0) + t;
  return Object.fromEntries(Object.entries(sum).map(([file, t]) => [file, Math.max(1, Math.round(t / 1000))]));
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const repo = path.join(path.dirname(fileURLToPath(import.meta.url)), '..'), gh = (...args) => execFileSync('gh', args, { cwd: repo, encoding: 'utf8' }).trim();
  const id = process.argv[2] || gh('run', 'list', '--workflow', 'test.yaml', '--branch', 'main', '--event', 'push', '--status', 'success', '--limit', '1', '--json', 'databaseId', '-q', '.[0].databaseId');
  const run = JSON.parse(gh('run', 'view', id, '--json', 'conclusion,headBranch,headSha'));
  if (run.conclusion !== 'success' || run.headBranch !== 'main') throw new Error(`run ${id} is not a green main run (${run.conclusion}, ${run.headBranch})`);
  const dir = mkdtempSync(path.join(os.tmpdir(), 'timings-'));
  try {
    gh('run', 'download', id, '-p', 'tests-log-[0-9]*', '-D', dir);
    const logs = readdirSync(dir).map((d) => path.join(dir, d, 'tests.log')).filter(existsSync);
    if (!logs.length) throw new Error(`run ${id} kept no shard logs`);
    const fresh = Object.assign({}, ...logs.map((f) => fileTimes(readFileSync(f, 'utf8'))));
    const file = path.join(repo, 'test/timings.json'), old = JSON.parse(readFileSync(file, 'utf8'));
    const names = readdirSync(path.join(repo, 'test')).filter((n) => n.endsWith('.test.mjs')).sort();
    const next = Object.fromEntries(names.flatMap((n) => (n in fresh ? [[n, fresh[n]]] : n in old ? [[n, old[n]]] : [])));
    writeFileSync(file, JSON.stringify(next, null, 2) + '\n');
    console.log(`test/timings.json from run ${id} (${run.headSha.slice(0, 8)}, ${logs.length} shard logs): ${Object.keys(fresh).length} files timed, ${Object.keys(next).length - Object.keys(fresh).filter((n) => names.includes(n)).length} kept from before, ${names.length - Object.keys(next).length} of ${names.length} with no time`);
  } finally { rmSync(dir, { recursive: true, force: true }); }
}
