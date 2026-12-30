#!/usr/bin/env node
// Runs a `node --test` command, and when it fails, runs the files that failed once more, whole and in their order: CI's
// Linux shards and Windows steps wrap their test command in it. The second run reruns every test of those files, not only
// the failed ones, so a test that fails only after an earlier test in its file changed shared state fails again: red.
// A run is retried only on positive evidence, from test/file-limit.mjs's lines (added as a reporter when the command names
// none): the runner finished (P9_RUN_DONE, an exit code, no signal), every failure is a test's own (P9_FAIL), none is
// anything else (P9_FAIL_FILE), and each file Node ran a failed test from finished (P9_FAIL_ENTRY, P9_FILE_DONE; the test
// itself may be declared in a helper that file imports). The second run is green only when it too finished with no
// P9_FAIL_FILE, it exits 0 (no test of those files failed), and each failed test, by its place and occurrence, has a fresh
// P9_PASS (no P9_FILE_DONE is asked of it: Node's force exit can drop a file's last message, its summary, after every test
// passed, and the first run already showed each file runs to its end); each then writes `P9_FLAKE <id> :: <title>` to the
// log and the job summary, as does each parent of theirs (P9_FAIL_PARENT) that has a fresh P9_PASS.
// A file whose process ended with code 0 but without its summary (P9_NO_SUMMARY) may have stopped in the middle of its tests,
// or only lost that last message. It runs once more too, and is green only when that run has its summary.
// Anything else stays red as it was, with both runs in the log.
// Output is passed on in whole lines, each written out before the next one starts: a P9_ line in the middle of a test's long
// line (a picture) would be lost to whoever reads the log by lines, and CI's job log cuts long lines. CI gives both outputs
// one pipe, which holds 64 KB, so the rest of a longer line waits here while the other output could still write.
// node scripts/retry-once.mjs <command ... --test [flags] files>
import { spawn } from 'node:child_process';
import { appendFileSync, existsSync, statSync } from 'node:fs';

const command = process.argv.slice(2), at = command.indexOf('--test');
if (at < 0) { console.error('retry-once: the command has no --test'); process.exit(2); }
const isFile = (arg) => !arg.startsWith('-') && existsSync(arg) && statSync(arg).isFile();
const head = command.slice(0, at + 1), flags = command.slice(at + 1).filter((arg) => !isFile(arg)), files = command.slice(at + 1).filter(isFile);
const reporters = flags.some((f) => f.startsWith('--test-reporter')) ? []
  : ['--test-reporter=spec', '--test-reporter-destination=stdout', '--test-reporter=./test/file-limit.mjs', '--test-reporter-destination=stderr'];

let written = Promise.resolve(); // everything passed on so far, both outputs
function run(list) {
  return new Promise((resolve) => {
    const child = spawn(head[0], [...head.slice(1), ...reporters, ...flags, ...list], { stdio: ['inherit', 'pipe', 'pipe'] });
    let err = '', errored = false;
    const rest = { stdout: [], stderr: [] };
    const pass = (name, chunks) => { const out = Buffer.concat(chunks); if (name === 'stderr') err += out; written = written.then(() => new Promise((next) => process[name].write(out, () => next()))); };
    for (const name of ['stdout', 'stderr']) {
      child[name].on('data', (d) => {
        const end = d.lastIndexOf(10) + 1;
        if (end) { pass(name, [...rest[name], d.subarray(0, end)]); rest[name] = []; }
        if (end < d.length) rest[name].push(d.subarray(end));
      });
      child[name].on('end', () => { if (rest[name].length) pass(name, [...rest[name], Buffer.from('\n')]); });
    }
    child.on('error', (e) => { errored = true; err += `✖ retry-once: ${e.message}\n`; });
    child.on('close', async (code, signal) => {
      await written;
      const lines = err.split(/\r?\n/);
      resolve({ code: code ?? 1, done: !errored && !signal && lines.includes('P9_RUN_DONE'), lines });
    });
  });
}
const marked = (lines, mark) => lines.filter((l) => l.startsWith(mark + ' ')).map((l) => l.slice(mark.length + 1));

// A run that finished with no failure but tests' own, and each of these files finished in it.
const clean = (r, list) => r.done && !marked(r.lines, 'P9_FAIL_FILE').length && list.every((f) => marked(r.lines, 'P9_FILE_DONE').includes(f));
// Tests declared in the file itself: far fewer than in a full run says it stopped early, all of them that Node lost the summary.
const ownPasses = (r, f) => marked(r.lines, 'P9_PASS').filter((l) => l.startsWith(f + ':')).length;

const first = await run(files);
// Off Linux the per-file limit names a file without killing it, so a run with a P9_FAIL_FILE can still exit 0: it is red.
const cut = marked(first.lines, 'P9_NO_SUMMARY'), failed = marked(first.lines, 'P9_FAIL'), entries = [...new Set(marked(first.lines, 'P9_FAIL_ENTRY'))];
let code = first.code || (cut.length || marked(first.lines, 'P9_FAIL_FILE').length ? 1 : 0);
const again = [...new Set([...entries, ...cut])];
// A runner that failed needs a failed test to explain it; one that exited 0 is red here only for a file without its summary.
if ((first.code === 0 ? cut.length : failed.length && entries.length) && clean(first, entries)) {
  console.log(`\nretry-once: ${[failed.length && `${failed.length} failed test${failed.length > 1 ? 's' : ''}`, cut.length && `${cut.length} file${cut.length > 1 ? 's' : ''} ended without a summary`].filter(Boolean).join(', ')}; running ${again.join(' ')} once more, every test in its order`);
  const second = await run(again), passed = new Set(marked(second.lines, 'P9_PASS'));
  // A test the second run skipped instead of passing has no fresh pass line, so it is still red.
  code = second.code === 0 && !(clean(second, cut) && failed.every((f) => passed.has(f))) ? 1 : second.code;
  if (code === 0) {
    const parents = marked(first.lines, 'P9_FAIL_PARENT').filter((p) => passed.has(p));
    const lines = [...[...failed, ...parents].map((f) => 'P9_FLAKE ' + f),
      ...cut.map((f) => `${f} ended without a summary (${ownPasses(first, f)} of its tests had passed), then finished (${ownPasses(second, f)} passed)`),
      ...marked(second.lines, 'P9_NO_SUMMARY').map((f) => `${f} ended without a summary on its retry (${ownPasses(second, f)} of its tests had passed)`)];
    console.log(lines.join('\n'));
    if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, `### Passed on retry\n${lines.map((l) => '- ' + l).join('\n')}\n`);
  } else console.log(`retry-once: failed again${second.code === 0 ? ' (a test that failed first did not pass, a file ended without its summary again, or the run was not clean)' : ''}`);
}
process.exitCode = code; // not process.exit: piped stdout (async on Windows) drains first, P9_FLAKE lines included
