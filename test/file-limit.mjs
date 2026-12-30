// A per-file time limit for node --test, as a reporter (CI's test command adds it beside spec). A test file whose event loop
// is blocked (a synchronous child run) or that hangs outside any test never trips --test-timeout, which runs inside that
// file's own process, and spec reports files in order, so the job log would stop at the file before it and name nothing.
// A reporter runs in the parent runner, which is not blocked: a file still running after P9_FILE_LIMIT_S seconds is named
// here, and on Linux its process tree is killed so the runner fails it by name and the files after it report. 600 s sits
// well above the slowest file's own tests and still names a real hang well inside the 30 min job.
// A failed test is also written here the moment it fails: spec prints a failure's assertion only in its end-of-run
// summary, so a runner that ended early would leave a bare ✖ and no cause.
// When the runner ends (its stream ends, or the process exits: --test-force-exit, a SIGTERM), every file on its command
// line that never reported is named with how it ended, and a file whose process exited before reporting says its exit
// code when it fails.
// ponytail: a grandchild that left the tree (setsid then reparented) is not killed; --test-force-exit still ends the run.
// ponytail: a runner killed with SIGKILL runs no handler, so it names nothing; the job log then ends at its last line.
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';

const limit = Number(process.env.P9_FILE_LIMIT_S || 600);
// A file slower than this is named in GitHub's warnings and fails nothing: a shard cannot end before its longest file.
const slow = Number(process.env.P9_FILE_SLOW_S || 300);
// The file's own test (the runner's per-file entry) is named by the file's path; tests inside it carry their own names.
const fileOf = (data) => data?.file && data.nesting === 0 && path.resolve(String(data.name)) === path.resolve(data.file) ? path.resolve(data.file) : null;

function killTree(file) {
  const all = [];
  for (const pid of readdirSync('/proc')) {
    if (!/^\d+$/.test(pid)) continue;
    try {
      const stat = readFileSync(`/proc/${pid}/stat`, 'utf8');
      all.push({ pid: Number(pid), ppid: Number(stat.slice(stat.lastIndexOf(')') + 2).split(' ')[1]), args: readFileSync(`/proc/${pid}/cmdline`, 'utf8').split('\0') });
    } catch {} // gone meanwhile
  }
  const root = all.find((p) => p.ppid === process.pid && p.args.some((arg) => arg && path.resolve(arg) === file));
  if (!root) return 'its process was not found';
  const tree = [root.pid];
  for (let i = 0; i < tree.length; i++) for (const p of all) if (p.ppid === tree[i]) tree.push(p.pid);
  for (const pid of tree) try { process.kill(pid, 'SIGKILL'); } catch {}
  return `killed its ${tree.length} processes`;
}

// The evidence lines scripts/retry-once.mjs and scripts/green-check.mjs read name a test by Node's own rerun identity:
// `<file>:<line>:<column>`, then `:(n)` for the nth repeat of that place (a loop or a shared helper declaring tests). Node
// numbers a place in the order its process creates the tests, which test:enqueue keeps (the report order can differ when
// tests run at once), so it is counted here per entry file in that order. A test whose occurrence is unknown gets no
// P9_PASS and fails as P9_FAIL_FILE, so it is never retried. Paths are relative and always use forward slashes.
// ponytail: a test --test-name-pattern filters out still takes its number but sends no test:enqueue; both runs number alike.
const where = (file) => path.relative(process.cwd(), file).replaceAll('\\', '/');

export default async function* fileLimit(source) {
  const timers = new Map(), started = new Set(), reported = new Set(), summed = new Set(), passed = new Set(), killed = new Set(), sites = new Map(), occurrences = new Map();
  // The runner's command line: node --test [flags] files. Flags start with '-'; the files are the rest that exist.
  const files = process.argv.slice(1).filter((arg) => !arg.startsWith('-') && existsSync(arg) && statSync(arg).isFile()).map((arg) => path.resolve(arg));
  let named = false;
  const unreported = (ended) => {
    if (named) return;
    named = true;
    const left = files.filter((file) => !reported.has(file));
    if (!left.length) return;
    process.stderr.write(`✖ the runner ended (${ended}) with ${left.length} of ${files.length} files unreported:\n`);
    for (const file of left) process.stderr.write(`✖ ${path.relative(process.cwd(), file)} never reported: ${killed.has(file) ? 'killed by the per-file limit' : started.has(file) ? 'still running when the runner ended' : 'never started'}\n`);
  };
  process.once('exit', (code) => unreported('exit code ' + code));
  for await (const event of source) {
    const { skip, todo, file: from, line, column, name, details, testId, entryFile } = event.data ?? {}, file = fileOf(event.data);
    const place = from && line != null && !file ? `${where(from)}:${line}:${column}` : null, key = (k) => `${entryFile ?? ''}\0${k}`;
    if (event.type === 'test:enqueue' && place && testId !== undefined) {
      const n = sites.get(key(place)) ?? 0;
      sites.set(key(place), n + 1);
      occurrences.set(key(testId), n ? `${place}:(${n})` : place);
    }
    const id = place && testId !== undefined ? occurrences.get(key(testId)) : undefined;
    const error = details?.error, failure = error?.failureType;
    // A file's own entry is judged at test:complete, which Node always sends (it can drop that entry's test:fail after one
    // of the file's tests failed). It fails with subtestsFailed and exit code 1 when one of its tests failed; that test says so.
    const fileExit = file && event.type === 'test:complete' && error && (error.signal || error.exitCode !== 1 || failure !== 'subtestsFailed');
    if (fileExit || (event.type === 'test:fail' && !file)) {
      const cause = error?.cause ?? error, why = String(cause?.stack || cause?.message || cause).split('\n').slice(0, 8).join('\n  ');
      const exit = error?.exitCode != null || error?.signal ? ` exited with ${error.signal ? 'signal ' + error.signal : 'code ' + error.exitCode}` : '';
      process.stderr.write(`✖ failed now: ${name} (${from ? where(from) : '?'}:${line ?? '?'})${exit}\n  ${why}\n`);
      // P9_FAIL is a test whose own code failed (an assertion, a throw), with P9_FAIL_ENTRY naming the file Node ran it from;
      // P9_FAIL_PARENT is a test that failed only because a test inside it did; P9_FAIL_FILE is any other failure (a load,
      // hook or timeout failure, a cancelled test, an uncaught error, a file process that ended abnormally, a failure with no
      // known occurrence), which retry-once never retries. Each names the test's place when it has one.
      const kind = !id ? null : failure === 'subtestsFailed' ? 'P9_FAIL_PARENT' : failure === 'testCodeFailure' ? 'P9_FAIL' : null;
      process.stderr.write(!kind ? `P9_FAIL_FILE ${id ?? place ?? (from ? where(from) : '?')} :: ${name}\n`
        : `${kind} ${id} :: ${name}\n${kind === 'P9_FAIL' ? `P9_FAIL_ENTRY ${where(entryFile ?? from)}\n` : ''}`);
    }
    // The green check (scripts/green-check.mjs): spec's ✔ lines carry no file, so each test that ran and passed is named
    // here; a skipped or todo test is not, nor one a --test-rerun-failures run skipped as passed before.
    if (event.type === 'test:pass' && !skip && !todo && details?.passed_on_attempt === undefined && id) process.stderr.write(`P9_PASS ${id} :: ${name}\n`);
    // A file finished when its own process sent its summary, which Node does only once all its tests ended (not after an
    // early exit or a kill). The runner's summary of the whole run names no file.
    if (event.type === 'test:summary' && event.data?.file) { summed.add(path.resolve(event.data.file)); process.stderr.write(`P9_FILE_DONE ${where(event.data.file)}\n`); }
    if (!file) continue;
    if (event.type === 'test:dequeue' && !timers.has(file)) {
      started.add(file);
      timers.set(file, setTimeout(() => {
        const how = process.platform === 'linux' ? killTree(file) : 'not killed off Linux';
        killed.add(file);
        process.stderr.write(`✖ ${path.relative(process.cwd(), file)} still running after ${limit} s (per-file limit, P9_FILE_LIMIT_S); ${how}\n`);
        process.stderr.write(`P9_FAIL_FILE ${where(file)} :: ran past the per-file limit\n`); // a timeout is never retried
      }, limit * 1000).unref());
    } else if (event.type === 'test:complete') {
      reported.add(file);
      if (!error) passed.add(file);
      // The file's wall time, process start-up included, for scripts/refresh-timings.mjs (test/timings.json).
      const ms = event.data.details?.duration_ms;
      if (ms != null) process.stderr.write(`P9_TIME ${where(file)} ${Math.round(ms)}\n`);
      if (ms > slow * 1000) process.stderr.write(`::warning::${where(file)} took ${Math.round(ms / 1000)} s, over ${slow} s: split it, or run its tests side by side, as a full run waits for its longest file\n`);
      clearTimeout(timers.get(file));
      timers.delete(file);
    }
  }
  unreported('its stream ended');
  // A process that ends with code 0 in the middle of its tests passes as a file: Node says nothing of the tests after that
  // point, and often nothing of the ones before it either, a failed one included. The missing summary is the only sign.
  // Judged here, as Node holds a file's own events back until the files before it reported, but not its test:complete.
  for (const file of passed) if (!summed.has(file)) process.stderr.write(`P9_NO_SUMMARY ${where(file)}\n`);
  // The run finished: every file reported and the runner ended its stream (a crashed or killed runner never gets here).
  if (files.every((f) => reported.has(f))) process.stderr.write('P9_RUN_DONE\n');
}
