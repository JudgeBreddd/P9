#!/usr/bin/env node
// Runs a `node --test` command, and when it fails, runs it once more for just the files that failed: CI's Linux shards and
// Windows steps wrap their test command in it. Both runs share one --test-rerun-failures state file, so the second run
// runs only the tests that have not passed. A run is retried only on positive evidence, from test/file-limit.mjs's lines
// (added as a reporter when the command names none): the runner finished (P9_RUN_DONE, an exit code, no signal), every
// failure is a test's own (P9_FAIL), none is anything else (P9_FAIL_FILE), and each file Node ran a failed test from
// finished (P9_FAIL_ENTRY, P9_FILE_DONE; the test itself may be declared in a helper that file imports). The second run
// reruns those files, and is green only when it too finished with no P9_FAIL_FILE, it exits 0, and each failed test, by its
// place and occurrence, has a fresh P9_PASS (no P9_FILE_DONE is asked of it: Node's force exit can drop a file's last
// message, its summary, after every test passed, and the first run already showed each file runs to its end); each then writes `P9_FLAKE <id> :: <title>` to the log and the job summary, as does
// each parent of theirs (P9_FAIL_PARENT) that has a fresh P9_PASS.
// Anything else stays red as it was, with both runs in the log.
// node scripts/retry-once.mjs <command ... --test [flags] files>
import { spawn } from 'node:child_process';
import { appendFileSync, existsSync, mkdtempSync, rmSync, statSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const command = process.argv.slice(2), at = command.indexOf('--test');
if (at < 0) { console.error('retry-once: the command has no --test'); process.exit(2); }
const isFile = (arg) => !arg.startsWith('-') && existsSync(arg) && statSync(arg).isFile();
const head = command.slice(0, at + 1), flags = command.slice(at + 1).filter((arg) => !isFile(arg)), files = command.slice(at + 1).filter(isFile);
const reporters = flags.some((f) => f.startsWith('--test-reporter')) ? []
  : ['--test-reporter=spec', '--test-reporter-destination=stdout', '--test-reporter=./test/file-limit.mjs', '--test-reporter-destination=stderr'];
const dir = mkdtempSync(path.join(os.tmpdir(), 'p9-retry-')), state = path.join(dir, 'state.json');

function run(list) {
  return new Promise((resolve) => {
    const child = spawn(head[0], [...head.slice(1), `--test-rerun-failures=${state}`, ...reporters, ...flags, ...list], { stdio: ['inherit', 'pipe', 'pipe'] });
    let err = '', errored = false;
    child.stdout.on('data', (d) => process.stdout.write(d));
    child.stderr.on('data', (d) => { err += d; process.stderr.write(d); });
    child.on('error', (e) => { errored = true; err += `✖ retry-once: ${e.message}\n`; });
    child.on('close', (code, signal) => {
      const lines = err.split(/\r?\n/);
      resolve({ code: code ?? 1, done: !errored && !signal && lines.includes('P9_RUN_DONE'), lines });
    });
  });
}
const marked = (lines, mark) => lines.filter((l) => l.startsWith(mark + ' ')).map((l) => l.slice(mark.length + 1));

// A run that finished with no failure but tests' own, and each of these files finished in it.
const clean = (r, list) => r.done && !marked(r.lines, 'P9_FAIL_FILE').length && list.every((f) => marked(r.lines, 'P9_FILE_DONE').includes(f));

const first = await run(files);
// Off Linux the per-file limit names a file without killing it, so a run with a P9_FAIL_FILE can still exit 0: it is red.
let code = first.code || (marked(first.lines, 'P9_FAIL_FILE').length ? 1 : 0);
const failed = marked(first.lines, 'P9_FAIL'), again = [...new Set(marked(first.lines, 'P9_FAIL_ENTRY'))];
if (code !== 0 && failed.length && again.length && clean(first, again)) {
  console.log(`\nretry-once: ${failed.length} failed test${failed.length > 1 ? 's' : ''}; running ${again.join(' ')} once more, only what has not passed`);
  const second = await run(again), passed = new Set(marked(second.lines, 'P9_PASS'));
  // A test the second run skipped instead of passing has no fresh pass line, so it is still red.
  code = second.code === 0 && !(second.done && !marked(second.lines, 'P9_FAIL_FILE').length && failed.every((f) => passed.has(f))) ? 1 : second.code;
  if (code === 0) {
    const parents = marked(first.lines, 'P9_FAIL_PARENT').filter((p) => passed.has(p));
    const lines = [...failed, ...parents].map((f) => 'P9_FLAKE ' + f);
    console.log(lines.join('\n'));
    if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, `### Passed on retry\n${lines.map((l) => '- ' + l).join('\n')}\n`);
  } else console.log(`retry-once: failed again${second.code === 0 ? ' (a test that failed first did not pass, or the run was not clean)' : ''}`);
}
rmSync(dir, { recursive: true, force: true });
process.exitCode = code; // not process.exit: piped stdout (async on Windows) drains first, P9_FLAKE lines included
