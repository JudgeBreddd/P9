// A per-file time limit for node --test, as a reporter (the Linux CI Tests line adds it beside spec). The hang row, 0.1.9
// phase 4.5: a test file whose event loop is blocked (a synchronous child run) or that hangs outside any test never trips
// --test-timeout, which runs inside that file's own process, and spec reports files in order, so the job log stopped at the
// file before it and named nothing for up to 29 minutes. A reporter runs in the parent runner, which is not blocked: a
// file still running after P9_FILE_LIMIT_S seconds is named here, and on Linux its process tree is killed so the runner
// fails it by name and the files after it report. 600 s: settings.test.mjs alone ran 548 to 600 s of its own tests in
// green Linux runs (n = 5; slowest test 87 s), so at 600 s it was right at the limit — O117 raised the limit to 1200 s
// as a stopgap, and O120 split the file into area files (settings-{looks,wizard,modes,chats,pages}.test.mjs), each
// well under 400 s, and put the limit back at 600 s: a real hang is still named well inside the 30 min job.
// A failed test is also written here the moment it fails (dogfood 3.5 red, 0.1.9 phase 4.5): spec prints a failure's
// assertion only in its end-of-run summary, so a runner that ended early (CI 43790793989 shard 4) left a bare ✖ and no cause.
// When the runner ends (its stream ends, or the process exits: --test-force-exit, a SIGTERM), every file on its command
// line that never reported is named with how it ended (hang row, second part: CI 43790793989 shard 4 stopped after 24 of
// 27 files and nothing said which 3), and a file whose process exited before reporting says its exit code when it fails.
// ponytail: a grandchild that left the tree (setsid then reparented) is not killed; --test-force-exit still ends the run.
// ponytail: a runner killed with SIGKILL runs no handler, so it names nothing; the job log then ends at its last line.
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';

const limit = Number(process.env.P9_FILE_LIMIT_S || 600);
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
// `<file>:<line>:<column>`, then `:(n)` for the nth repeat of that place (a loop declaring tests), counted over pass and
// fail events in order as --test-rerun-failures counts them. Paths are relative and always use forward slashes.
const where = (file) => path.relative(process.cwd(), file).replaceAll('\\', '/');

export default async function* fileLimit(source) {
  const timers = new Map(), started = new Set(), reported = new Set(), killed = new Set(), seen = new Map();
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
    const { skip, todo, file: from, line, column, name, details } = event.data ?? {}, file = fileOf(event.data);
    let id = null;
    if ((event.type === 'test:pass' || event.type === 'test:fail') && from) {
      const base = `${where(from)}:${line}:${column}`, n = seen.get(base);
      seen.set(base, (n ?? 0) + 1);
      id = n === undefined ? base : `${base}:(${n})`;
    }
    const error = details?.error, failure = error?.failureType;
    // A file's own entry is judged at test:complete, which Node always sends (it can drop that entry's test:fail after one
    // of the file's tests failed). It fails with subtestsFailed and exit code 1 when one of its tests failed; that test says so.
    const fileExit = file && event.type === 'test:complete' && error && (error.signal || error.exitCode !== 1 || failure !== 'subtestsFailed');
    if (fileExit || (event.type === 'test:fail' && !file)) {
      const cause = error?.cause ?? error, why = String(cause?.stack || cause?.message || cause).split('\n').slice(0, 8).join('\n  ');
      const exit = error?.exitCode != null || error?.signal ? ` exited with ${error.signal ? 'signal ' + error.signal : 'code ' + error.exitCode}` : '';
      process.stderr.write(`✖ failed now: ${name} (${from ? where(from) : '?'}:${line ?? '?'})${exit}\n  ${why}\n`);
      // P9_FAIL is a test whose own code failed (an assertion, a throw); P9_FAIL_PARENT is a test that failed only because a
      // test inside it did; P9_FAIL_FILE is any other failure (a load, hook or timeout failure, a cancelled test, an uncaught
      // error, a file process that ended abnormally, a failure with no place), which retry-once never retries.
      const kind = failure === 'subtestsFailed' ? 'P9_FAIL_PARENT' : failure === 'testCodeFailure' ? 'P9_FAIL' : null;
      process.stderr.write(file || line == null || !kind ? `P9_FAIL_FILE ${from ? where(from) : '?'} :: ${name}\n` : `${kind} ${id} :: ${name}\n`);
    }
    // The green check (scripts/green-check.mjs): spec's ✔ lines carry no file, so each test that ran and passed is named
    // here; a skipped or todo test is not, nor one a --test-rerun-failures run skipped as passed before.
    if (event.type === 'test:pass' && !skip && !todo && details?.passed_on_attempt === undefined && from && !file) process.stderr.write(`P9_PASS ${id} :: ${name}\n`);
    // A file finished when its own process sent its summary, which Node does only once all its tests ended (not after an
    // early exit or a kill). The runner's summary of the whole run names no file.
    if (event.type === 'test:summary' && event.data?.file) process.stderr.write(`P9_FILE_DONE ${where(event.data.file)}\n`);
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
      clearTimeout(timers.get(file));
      timers.delete(file);
    }
  }
  unreported('its stream ended');
  // The run finished: every file reported and the runner ended its stream (a crashed or killed runner never gets here).
  if (files.every((f) => reported.has(f))) process.stderr.write('P9_RUN_DONE\n');
}
