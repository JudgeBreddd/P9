#!/usr/bin/env node
// Runs a `node --test` command, and when it fails, runs it once more for just the files that failed: CI's Linux shards and
// Windows steps wrap their test command in it. Both runs share one --test-rerun-failures state file, so the second run
// runs only the tests that have not passed. A second run that passes is green, and each test that passed only then writes
// `P9_FLAKE <file> :: <title>` to the log and to the job summary; a second failure fails as before, with both in the log.
// The failures come from test/file-limit.mjs's `✖ failed now:` lines (it is added as a reporter when the command names
// none). Nothing is retried when a failure names no file, or a file hung or never reported: those stay red.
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
    let err = '';
    child.stdout.on('data', (d) => process.stdout.write(d));
    child.stderr.on('data', (d) => { err += d; process.stderr.write(d); });
    child.on('error', (e) => { err += `✖ retry-once: ${e.message}\n`; });
    child.on('close', (code) => resolve({ code: code ?? 1, lines: err.split(/\r?\n/) }));
  });
}
// `✖ failed now: <title> (<file>:<line>)[ exited with ...]`: the last parenthesis is the place; a title may hold others.
const failures = (lines) => lines.flatMap((l) => { const m = /^✖ failed now: (.*) \(([^()]*):(?:\d+|\?)\)(?: exited with .*)?$/.exec(l); return m ? [{ title: m[1], file: m[2] }] : []; });

const first = await run(files);
let code = first.code;
const failed = failures(first.lines);
const stuck = first.lines.some((l) => / never reported: | still running after \d+ s /.test(l));
if (code !== 0 && failed.length && !stuck && failed.every((f) => f.file !== '?')) {
  const again = [...new Set(failed.map((f) => f.file))];
  console.log(`\nretry-once: ${failed.length} failed test${failed.length > 1 ? 's' : ''}; running ${again.join(' ')} once more, only what has not passed`);
  const second = await run(again);
  // A test the second run skipped instead of passing is still red; a file's own entry (a load or exit failure) has no pass line.
  const passed = (f) => f.title === f.file || path.resolve(f.title) === path.resolve(f.file) || second.lines.includes(`P9_PASS ${f.file} :: ${f.title}`);
  code = second.code === 0 && !failed.every(passed) ? 1 : second.code;
  if (code === 0) {
    const lines = [...new Set(failed.map((f) => `P9_FLAKE ${f.file} :: ${f.title}`))];
    console.log(lines.join('\n'));
    if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, `### Passed on retry\n${lines.map((l) => '- ' + l).join('\n')}\n`);
  } else console.log(`retry-once: failed again${second.code === 0 ? ' (a test that failed first did not pass the second time)' : ''}`);
}
rmSync(dir, { recursive: true, force: true });
process.exit(code);
