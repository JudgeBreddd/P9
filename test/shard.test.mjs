// CI's Linux Tests step runs next-bundle (it times /next's warm usable ms against a fixed budget) alone, after the
// rest of its shard, never in one node --test beside other Electron files. This runs the step's own script from test.yaml with
// a stand-in xvfb-run that logs each call, for every shard and for a dispatched file list.
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { chmod, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { root } from './helpers.mjs';
import { SHARDS } from '../scripts/refresh-timings.mjs';

const BUNDLE = 'test/next-bundle.test.mjs';
const ALONE = [BUNDLE, 'test/next-library-speed.test.mjs']; // the files that time the app

// The `run: |` block of the Linux job's "Tests" step, unindented.
// C1 (O286), #573 r1 blockers 2 and 3: each call skips by the entries of its own files only; quarantined files run with the others.
const QFILES = execFileSync(process.execPath, ['test/shard.mjs', 'quarantine'], { cwd: root, encoding: 'utf8' }).trim().split(' ').filter(Boolean);
const skipOf = (a) => /--test-skip-pattern=(\S.*?)(?= test\/| --|$)/.exec(a)?.[1] ?? null;
const testsStep = async () => {
  const lines = (await readFile(path.join(root, '.github/workflows/test.yaml'), 'utf8')).split('\n');
  const at = lines.findIndex((line) => line.trim() === '- name: Tests');
  const run = lines.findIndex((line, i) => i > at && line.trim() === 'run: |');
  assert.ok(at > 0 && run > at, 'the Linux Tests step and its run block in test.yaml');
  const block = [];
  for (const line of lines.slice(run + 1)) { if (line.trim() && !line.startsWith('          ')) break; block.push(line.slice(10)); }
  return block.join('\n');
};

test('CI runs each file that times the app alone after its shard, and a failure in either part fails the job', { timeout: 60000, skip: process.platform !== 'linux' && 'the Linux CI Tests step' }, async (t) => {
  const script = await testsStep();
  const dir = await mkdtemp(path.join(os.tmpdir(), 'p9-shard-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  // Stand-ins: xvfb-run logs the test files of each call (the arguments after the last flag) and fails when FAIL is one of them.
  await writeFile(path.join(dir, 'xvfb-run'), '#!/bin/bash\nfiles=(); for a in "$@"; do [[ $a == test/*.test.mjs ]] && files+=("$a"); done\necho "${files[*]}" >> "$CALLS"\necho "$*" >> "$CALLS.args"\nfor f in "${files[@]}"; do [ "$f" = "$FAIL" ] && exit 1; done\nexit 0\n');
  await writeFile(path.join(dir, 'systemctl'), '#!/bin/sh\nexit 0\n');
  await chmod(path.join(dir, 'xvfb-run'), 0o755); await chmod(path.join(dir, 'systemctl'), 0o755);
  let n = 0;
  const step = (env) => {
    const calls = path.join(dir, `calls-${n++}`);
    const r = spawnSync('bash', ['-e', '-c', script], { cwd: root, encoding: 'utf8', env: { ...process.env, PATH: `${dir}:${process.env.PATH}`, RUNNER_TEMP: dir, CALLS: calls, FILES: '', FAIL: '', ...env } });
    let list = [], args = [];
    try { list = readFileSync(calls, 'utf8').trim().split('\n'); } catch {}
    try { args = readFileSync(calls + '.args', 'utf8').trim().split('\n'); } catch {}
    return { code: r.status, calls: list, args, out: r.stdout + r.stderr };
  };

  const all = (await readdir(path.join(root, 'test'))).filter((name) => name.endsWith('.test.mjs')).map((name) => 'test/' + name).sort();
  const ran = [];
  for (let shard = 0; shard < SHARDS; shard++) {
    const { code, calls, args, out } = step({ SHARD: String(shard) });
    assert.equal(code, 0, `shard ${shard}: ${out}`);
    calls.forEach((c, i) => {
      const own = execFileSync(process.execPath, ['test/shard.mjs', 'pattern', ...c.split(' ')], { cwd: root, encoding: 'utf8' }).trim();
      assert.equal(skipOf(args[i]), own || null, `shard ${shard}: a call skips by its own files' entries only (${c})`);
    });
    const together = calls[0].split(' ');
    assert.ok(!together.some((f) => ALONE.includes(f)), `shard ${shard} ran a file that times the app beside other files: ${calls[0]}`);
    for (const c of calls.slice(1)) assert.ok(ALONE.includes(c), `shard ${shard}: after its files, only one that times the app runs alone: ${c}`);
    ran.push(...calls.flatMap((c) => c.split(' ')));
  }
  // C2 (O287): the convention tests run in the quick job instead.
  const quick = execFileSync(process.execPath, ['test/shard.mjs', 'quick'], { cwd: root, encoding: 'utf8' }).trim().split(' ');
  assert.ok(quick.length && quick.every((f) => all.includes(f) && !ran.includes(f)), `the quick tests run in no shard: ${quick}`);
  assert.deepEqual([...ran, ...quick].sort(), all, 'every test file runs once: across the shards or in quick');

  // A dispatched list (Run workflow with files): the same split.
  const named = { FILES: `test/shard.test.mjs ${BUNDLE} test/file-limit.test.mjs`, SHARD: '0' };
  assert.deepEqual(step(named).calls, ['test/shard.test.mjs test/file-limit.test.mjs', BUNDLE]);
  assert.deepEqual(step({ ...named, FILES: BUNDLE }).calls, [BUNDLE], 'only next-bundle named: one call, no empty run');
  // A dispatched quarantined file runs in full: the author asked for it (blocker 2).
  for (const q of QFILES) for (const a of step({ FILES: `${q} test/shard.test.mjs`, SHARD: '0' }).args) assert.equal(skipOf(a), null, `dispatched ${q}: no skip: ${a.slice(0, 300)}`);
  // A failure in the files run together, or in the alone run, fails the step; the alone run still runs after a failure.
  const early = step({ ...named, FAIL: 'test/shard.test.mjs' });
  assert.notEqual(early.code, 0, 'a failing file run together fails the step');
  assert.equal(early.calls.length, 2, 'next-bundle still runs after the others failed');
  assert.notEqual(step({ ...named, FAIL: BUNDLE }).code, 0, 'a failing next-bundle fails the step');

  // The quarantine shard runs next-bundle's timing, then only the quarantined tests by name, and never fails.
  const summary = path.join(dir, 'summary.md');
  const qfiles = execFileSync(process.execPath, ['test/shard.mjs', 'quarantine'], { cwd: root, encoding: 'utf8' }).trim();
  const q = step({ SHARD: 'quarantine', FAIL: qfiles.split(' ')[0] || BUNDLE, GITHUB_STEP_SUMMARY: summary });
  assert.equal(q.code, 0, `the quarantine shard exits 0 when a quarantined test fails: ${q.out}`);
  // One call per quarantined file, each with only its own entries' pattern (the workflow's loop), so two or more files work.
  assert.deepEqual(q.calls, [BUNDLE, ...QFILES]);
  QFILES.forEach((f, i) => assert.ok(q.args[i + 1].includes(`--test-name-pattern=${execFileSync(process.execPath, ['test/shard.mjs', 'pattern', f], { cwd: root, encoding: 'utf8' }).trim()}`), q.args[i + 1]));
  assert.match(await readFile(summary, 'utf8'), /Quarantined tests \(not blocking\)/);
});

// The shards above cover every file only if CI starts every one of them, and arm64's steps are split over two machines.
// This reads test.yaml's matrices and each Windows step's condition the way GitHub evaluates them.
const evaluate = (expr, inputs, matrix = {}) => new Function('inputs', 'matrix', 'fromJSON', 'cancelled', `return (${expr});`)(inputs, matrix, JSON.parse, () => false);
test('CI starts every shard, and runs every Windows test step once on x64 and once on arm64', async () => {
  const yaml = await readFile(path.join(root, '.github/workflows/test.yaml'), 'utf8');
  const shards = /^        shard: \$\{\{ (fromJSON\(.*\)) \}\}$/m.exec(yaml)[1];
  assert.deepEqual(evaluate(shards, {}), Array.from({ length: SHARDS }, (_, i) => i));
  assert.deepEqual(evaluate(shards, { files: 'test/a.test.mjs' }), [0]);

  const job = yaml.slice(yaml.indexOf('\n  windows:\n'), yaml.indexOf('\n  tests:\n')), legs = /^        include: \$\{\{ (fromJSON\(.*\)) \}\}$/m.exec(job)[1];
  const steps = job.split(/^      - /m).slice(1).filter((step) => step.includes('node --test')).map((step) => ({ name: /^name: (.*)$/m.exec(step)[1], cond: /^        if: \$\{\{ (.*) \}\}$/m.exec(step)[1] }));
  assert.equal(steps.length, job.match(/node --test /g).length, 'each test command has a step of its own');
  assert.ok(steps.length > 10, `the Windows test steps: ${steps.length}`);
  for (const [inputs, due] of [[{}, (name) => name !== 'The chosen Windows tests'], [{ files: 'test/a.test.mjs' }, (name) => name === 'The chosen Windows tests']]) {
    for (const { name, cond } of steps) {
      const ran = evaluate(legs, inputs).filter((leg) => evaluate(cond, inputs, leg)).map((leg) => leg.arch);
      assert.deepEqual(ran, due(name) ? ['x64', 'arm64'] : [], `${name}, with ${JSON.stringify(inputs)}`);
    }
  }
});

test('test-in-order starts the files in the order given, runs each once, and fails when one fails', { timeout: 60000 }, async (t) => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'p9-order-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const started = path.join(dir, 'started');
  const names = ['c', 'a', 'b'], files = names.map((name) => path.join(dir, `${name}.test.mjs`));
  for (const [i, file] of files.entries()) await writeFile(file, `import { appendFileSync } from 'node:fs';\nimport test from 'node:test';\nappendFileSync(${JSON.stringify(started)}, '${names[i]}');\n`
    + `test('kept ${names[i]}', () => { if (process.env.BREAK === '${names[i]}') throw new Error('broken here'); });\ntest('left out', () => { throw new Error('skipped by its name'); });\n`);
  const run = (extra, env = {}) => {
    const clean = { ...process.env, ...env };
    delete clean.NODE_TEST_CONTEXT; // set inside a test file; the child would skip running files
    const r = spawnSync(process.execPath, ['scripts/test-in-order.mjs', '--test', '--test-concurrency=1', '--test-reporter=spec', '--test-reporter-destination=stdout',
      '--test-reporter=./test/file-limit.mjs', '--test-reporter-destination=stderr', '--test-skip-pattern=^(left out)$', ...extra], { cwd: root, env: clean, encoding: 'utf8' });
    return { code: r.status, out: r.stdout + r.stderr };
  };
  const ok = run(files);
  assert.equal(ok.code, 0, ok.out);
  assert.equal(readFileSync(started, 'utf8'), 'cab', 'each file once, in the order given');
  assert.match(ok.out, /^P9_RUN_DONE$/m, ok.out);
  assert.match(ok.out, /pass 3/, 'the spec summary is written out:\n' + ok.out);
  const broken = run(['--test-force-exit', ...files], { BREAK: 'a' });
  assert.equal(broken.code, 1, broken.out);
  assert.match(broken.out, /failing tests:[\s\S]*broken here/, 'a forced exit keeps the whole report:\n' + broken.out);
  const gone = run([...files, path.join(dir, 'gone.test.mjs')]);
  assert.notEqual(gone.code, 0, 'a file that is not there fails the run:\n' + gone.out);
  const flag = run(['--test-only', ...files]);
  assert.notEqual(flag.code, 0, 'a flag it does not know is refused, not dropped:\n' + flag.out);
});
