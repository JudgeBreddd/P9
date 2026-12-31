// CI's Tests job runs on several runners at once (0.1.8 F1): this prints the test files for one shard. Files go longest
// first to the least loaded shard, by test/timings.json (seconds per file, its wall time in one CI run; a file not in it
// counts 8 s). node test/shard.mjs <index> <count>. node scripts/refresh-timings.mjs rebuilds timings.json from a green Tests
// run, and with --missing adds the times of files that have none.
// O208: a file that times the app runs alone, never beside other files: `node test/shard.mjs together|alone <files>` prints
// the files of the list that run together, or the ones that each run alone after them (test.yaml). A warm usable median
// measured beside other files is not the app's: the old shell's went from 221 ms to 334-631 ms in a busier shard.
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';

const ALONE = new Set(['next-bundle.test.mjs', 'next-library-speed.test.mjs']);
// C2 (O287): convention tests that need no build and no browser run in CI's `quick` job, first, never in a shard.
// `node test/shard.mjs quick` prints them. acp-contract is the fixture-version check (an adapter bump with a stale fixture).
const QUICK = new Set(['inventory.test.mjs', 'agent-literals.test.mjs', 'acp-contract.test.mjs', 'ruleset-main.test.mjs', 'next-drift.test.mjs', 'renovate-config.test.mjs', 'comment-history.test.mjs', 'model-literals.test.mjs', 'timings.test.mjs', 'pr-rules.test.mjs', 'code-size.test.mjs']);
const [mode, ...list] = process.argv.slice(2);
// C1 (O286): test/quarantine.json lists flaky tests taken off the blocking path, { file, name, row, since }. `pattern` prints
// one regex matching exactly their names (empty when there are none), for the quarantine job's --test-name-pattern;
// `pattern <files>` only the entries of those files, for --test-skip-pattern on the call that runs those files. A quarantined file runs
// with the others: a title alone would also skip a same-title test in another file of the call (#573 r1), so
// test/quarantine.test.mjs refuses a quarantined title that another test file also holds. `quarantine` prints their files. test/quarantine.test.mjs keeps it honest.
if (mode === 'pattern' || mode === 'quarantine') {
  const q = JSON.parse(readFileSync(new URL('quarantine.json', import.meta.url), 'utf8'));
  const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const mine = list.length ? q.filter((t) => list.includes(t.file)) : q;
  console.log(mode === 'pattern' ? (mine.length ? `^(${mine.map((t) => esc(t.name)).join('|')})$` : '') : [...new Set(q.map((t) => t.file))].join(' '));
  process.exit(0);
}
// `report <log>` prints each entry's outcome in the quarantine job's log, by its exact file and title in test/file-limit.mjs's
// lines (`P9_<kind> <file>[:<line>:<column>[:(n)]] :: <title>`): passed, failed, passed on retry (each P9_FAIL or
// P9_FAIL_PARENT of its place was cleared by a P9_FLAKE of that place; a P9_FAIL_FILE, such as a timeout, never is), both,
// or no result, which is an entry whose test no longer runs. spec's ✖ lines carry no file.
if (mode === 'report') {
  const q = JSON.parse(readFileSync(new URL('quarantine.json', import.meta.url), 'utf8')), log = readFileSync(list[0], 'utf8').split('\n').map((l) => l.replace(/^\S+Z /, '').trimEnd());
  for (const t of q) {
    const ids = (...kinds) => log.flatMap((l) => { const m = /^P9_(\w+) (.+?)(?::\d+:\d+(?::\(\d+\))?)? :: (.+)$/.exec(l); return kinds.includes(m?.[1]) && m[2] === t.file && m[3] === t.name ? [l.slice(m[1].length + 4)] : []; });
    const left = {}, flakes = ids('FLAKE'), passed = ids('PASS').length > 0;
    for (const id of ids('FAIL', 'FAIL_PARENT')) left[id] = (left[id] ?? 0) + 1;
    for (const id of flakes) left[id] = (left[id] ?? 0) - 1;
    const failed = ids('FAIL_FILE').length > 0 || Object.values(left).some((n) => n > 0);
    const outcome = failed ? (passed ? 'passed and failed' : 'failed') : flakes.length ? 'passed on retry (P9_FLAKE)' : passed ? 'passed' : 'no result (the test did not run: fix the entry)';
    console.log(`- ${outcome}: ${t.name} (${t.file}, ${t.row})`);
  }
  process.exit(0);
}
if (mode === 'quick') {
  console.log([...QUICK].sort().map((name) => 'test/' + name).join(' '));
  process.exit(0);
}
if (mode === 'together' || mode === 'alone') {
  const alone = (file) => ALONE.has(path.basename(file));
  console.log(list.filter((file) => alone(file) === (mode === 'alone')).join(' '));
  process.exit(0);
}
const [index, count] = process.argv.slice(2).map(Number);
if (!(count > 0 && index >= 0 && index < count)) throw new Error('usage: node test/shard.mjs <index> <count>');
const dir = new URL('./', import.meta.url);
const timings = JSON.parse(readFileSync(new URL('timings.json', dir), 'utf8'));
const files = readdirSync(dir).filter((name) => name.endsWith('.test.mjs') && !QUICK.has(name)).sort()
  .map((name) => ({ name, seconds: timings[name] ?? 8 })).sort((a, b) => b.seconds - a.seconds);
const shards = Array.from({ length: count }, () => ({ seconds: 0, names: [] }));
for (const file of files) {
  const least = shards.reduce((a, b) => (b.seconds < a.seconds ? b : a));
  least.seconds += file.seconds;
  least.names.push('test/' + file.name);
}
console.log(shards[index].names.join(' '));
