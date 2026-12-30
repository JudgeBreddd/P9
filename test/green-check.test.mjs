// The mechanical green check (scripts/green-check.mjs): an item merges only when CI on its commit is complete and green and
// each test its plan line names has exactly one passed line in the CI logs. Anything it cannot read refuses, naming what.
// A fake gh on PATH serves the runs, jobs and logs from a fixture folder.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync, chmodSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { namedTests, results, rowOf, unexplained } from '../scripts/green-check.mjs';
import fileLimit from './file-limit.mjs';
import { isPlan } from '../apps/server/sprint-files.mjs';

const SCRIPT = fileURLToPath(new URL('../scripts/green-check.mjs', import.meta.url));
const SHA = 'abcdef1234567890abcdef1234567890abcdef12';
const FAKE_GH = `#!/usr/bin/env node
const fs = require('fs'), path = require('path');
const dir = process.env.FAKE_GH, route = process.argv.at(-1) || '';
if (fs.existsSync(path.join(dir, 'fail'))) { process.stderr.write(fs.readFileSync(path.join(dir, 'fail'), 'utf8')); process.exit(1); }
let m, name;
if (/actions\\/runs\\?head_sha=/.test(route)) name = 'runs.json';
else if ((m = /actions\\/runs\\/(\\d+)\\/jobs/.exec(route))) name = 'jobs-' + m[1] + '.json';
else if ((m = /actions\\/jobs\\/(\\d+)\\/logs/.exec(route))) name = 'log-' + m[1] + '.txt';
const f = name && path.join(dir, name);
if (!f || !fs.existsSync(f)) { process.stderr.write('gh: Not Found (HTTP 404)\\n'); process.exit(1); }
process.stdout.write(fs.readFileSync(f, 'utf8'));
`;
const PLAN = '# Plan\n\n## Items\n- [ ] O6: done means y; role hand\n- [ ] O7: done means x; role hand; Tests: test/a.test.mjs::alpha works | test/b.test.mjs::beta works\n';
// A job log as the CI Tests line writes it: spec's lines on stdout, test/file-limit.mjs's P9_PASS lines on stderr, one log.
const LOG = [
  '2026-11-20T10:00:00.0000000Z shard 0: test/a.test.mjs test/b.test.mjs test/c.test.mjs',
  '2026-11-20T10:00:00.0000000Z ▶ suite',
  '2026-11-20T10:00:00.1000000Z   ✔ alpha works (12.3ms)',
  '2026-11-20T10:00:00.1000000Z P9_PASS test/a.test.mjs :: alpha works',
  '2026-11-20T10:00:00.2000000Z   ✔ beta works when idle (4ms)',
  '2026-11-20T10:00:00.2000000Z P9_PASS test/b.test.mjs :: beta works when idle',
  '2026-11-20T10:00:00.3000000Z   ✔ gamma (1.2s)',
  '2026-11-20T10:00:00.3000000Z P9_PASS test/c.test.mjs :: gamma',
].join('\n');

function run({ plan = PLAN, runs = [{ id: 1, name: 'test', status: 'completed', conclusion: 'success' }],
  jobs = [{ id: 11, name: 'ubuntu', conclusion: 'success' }, { id: 12, name: 'windows', conclusion: 'skipped' }],
  logs = { 11: LOG }, jobsOf = {}, runsTotal, jobsTotal, fail = null, args, stdin } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'green-check-'));
  try {
    writeFileSync(join(dir, 'gh'), FAKE_GH); chmodSync(join(dir, 'gh'), 0o755);
    writeFileSync(join(dir, 'sprint.md'), plan);
    writeFileSync(join(dir, 'runs.json'), JSON.stringify({ total_count: runsTotal ?? runs.length, workflow_runs: runs }));
    for (const r of runs) { const j = jobsOf[r.id] ?? jobs; writeFileSync(join(dir, `jobs-${r.id}.json`), JSON.stringify({ total_count: jobsTotal ?? j.length, jobs: j })); }
    for (const [id, text] of Object.entries(logs)) writeFileSync(join(dir, `log-${id}.txt`), text);
    if (fail) writeFileSync(join(dir, 'fail'), fail);
    const argv = args ?? ['--item', 'O7', '--commit', SHA, '--repo', 'o/r', '--plan', join(dir, 'sprint.md')];
    const input = stdin ? JSON.stringify(stdin(dir)) : '';
    const r = spawnSync(process.execPath, [SCRIPT, ...(stdin ? [] : argv)], { input, encoding: 'utf8', cwd: dir,
      env: { ...process.env, PATH: dir + ':' + process.env.PATH, FAKE_GH: dir } });
    return { status: r.status, out: (r.stdout + r.stderr).trim() };
  } finally { rmSync(dir, { recursive: true, force: true }); }
}
const refused = (r, words) => { assert.equal(r.status, 1, r.out); assert.match(r.out, /^green check refused: /m); assert.ok(r.out.includes(words), r.out); };

test('green check: every named test passed once in green CI passes, by hand and as a sprint script', () => {
  const byHand = run();
  assert.equal(byHand.status, 0, byHand.out);
  assert.equal(byHand.out, 'green: item O7, 2 named tests passed in CI on abcdef12');
  const asScript = run({ stdin: (dir) => ({ subject: { item: 'O7', by: 'lead' }, items: [{ id: 'O7', review: { commit: SHA } }],
    project: { source: 'https://github.com/o/r.git' }, sprint: { folder: dir } }) });
  assert.equal(asScript.status, 0, asScript.out);
  assert.match(asScript.out, /^green: item O7/);
});

test('green check refuses what it cannot read: no state, no item, not in the plan, no Tests clause', () => {
  refused(run({ args: [], stdin: null }), 'no sprint state on stdin');
  refused(run({ stdin: (dir) => ({ subject: {}, sprint: { folder: dir } }) }), 'no item');
  refused(run({ args: ['--item', 'O9', '--commit', SHA, '--repo', 'o/r', '--plan', 'sprint.md'] }), 'item O9: not in the plan');
  refused(run({ args: ['--item', 'O6', '--commit', SHA, '--repo', 'o/r', '--plan', 'sprint.md'] }), 'item O6: names no agreed tests');
  refused(run({ args: ['--item', 'O7', '--commit', SHA, '--repo', 'o/r', '--plan', 'nowhere.md'] }), 'cannot read the plan (nowhere.md)');
  refused(run({ args: ['--item', 'O7', '--repo', 'o/r', '--plan', 'sprint.md'] }), 'item O7: no commit');
});

test('green check refuses CI that is missing, pending or red, and a gh that fails', () => {
  refused(run({ runs: [] }), 'no CI run on abcdef12');
  refused(run({ runs: [{ id: 1, name: 'test', status: 'in_progress', conclusion: null }] }), 'is not complete (test)');
  refused(run({ runs: [{ id: 1, name: 'test', status: 'completed', conclusion: 'failure' }] }), 'is not green (test failure)');
  refused(run({ fail: 'gh: Server Error (HTTP 500)\n' }), 'gh api repos/o/r/actions/runs failed (gh: Server Error (HTTP 500))');
  refused(run({ logs: {} }), 'gh api repos/o/r/actions/jobs/11/logs failed');
  refused(run({ logs: { 11: '\n' } }), 'the log of CI job "ubuntu" is empty');
});

test('green check refuses a named test that is missing, failed, or matches more than one passed line', () => {
  refused(run({ logs: { 11: LOG.replaceAll('alpha works', 'alpha broke') } }), 'test/a.test.mjs::alpha works has no passed line');
  refused(run({ logs: { 11: LOG + '\n2026-11-20T10:00:01.0000000Z   ✖ alpha works (3ms)' } }), 'test/a.test.mjs::alpha works failed in CI (1 ✖ line)');
  refused(run({ logs: { 11: LOG + '\n2026-11-20T10:00:01.0000000Z P9_PASS test/b.test.mjs :: beta works again' } }), 'beta works matches 2 passed tests');
});

test('green check refuses a Tests selector that is not a test file and a title', () => {
  const plan = (tests) => PLAN.replace('test/a.test.mjs::alpha works | test/b.test.mjs::beta works', tests);
  refused(run({ plan: plan('test/a.test.mjs::alpha works | beta works') }), 'Tests selector "beta works" is not <test file>::<title words>');
  refused(run({ plan: plan('test/a.test.mjs::alpha works |  | test/b.test.mjs::beta works') }), 'Tests selector "" is not');
  refused(run({ plan: plan('test/a.test.mjs::alpha works | test/b.test.mjs::') }), 'Tests selector "test/b.test.mjs::" is not');
  refused(run({ plan: plan('notes.md::alpha works') }), 'Tests selector "notes.md::alpha works" is not');
  refused(run({ plan: plan('::alpha works') }), 'Tests selector "::alpha works" is not');
});

// Review fix 2: in one shard, a.test.mjs has the named test skipped (or only a comment with its words) and b.test.mjs runs a
// test of the same title and passes. Spec prints one ✔ alpha works; only b's P9_PASS line exists, so a's test refuses.
const SAME_SHARD = [
  '2026-11-20T10:00:00.0000000Z shard 0: test/a.test.mjs test/b.test.mjs',
  '2026-11-20T10:00:00.1000000Z   ﹣ alpha works (0.2ms) # SKIP',
  '2026-11-20T10:00:00.2000000Z   ✔ alpha works (3ms)',
  '2026-11-20T10:00:00.2000000Z P9_PASS test/b.test.mjs :: alpha works',
  '2026-11-20T10:00:00.3000000Z   ✔ beta works when idle (4ms)',
  '2026-11-20T10:00:00.3000000Z P9_PASS test/b.test.mjs :: beta works when idle',
].join('\n');

test('green check refuses a pass that is not from the named file, and a log with no per-test file lines', () => {
  refused(run({ logs: { 11: SAME_SHARD } }), 'test/a.test.mjs::alpha works has no passed line in CI on abcdef12');
  refused(run({ logs: { 11: LOG.split('\n').filter((l) => !l.includes('P9_PASS')).join('\n') } }), 'the CI logs on abcdef12 have no P9_PASS lines');
});

test('green check refuses more CI runs or jobs than one page holds, instead of reading part of CI', () => {
  refused(run({ runsTotal: 101 }), 'repos/o/r/actions/runs has 101 workflow_runs, more than one page of 1');
  refused(run({ jobsTotal: 150 }), 'repos/o/r/actions/runs/1/jobs has 150 jobs, more than one page of 2');
});

test('green check reads the plan line, its Tests clause and the reporter lines', () => {
  assert.equal(rowOf(PLAN, 'O7').startsWith('O7: done means x'), true);
  assert.deepEqual(namedTests(rowOf(PLAN, 'O7')), [{ file: 'test/a.test.mjs', title: 'alpha works' }, { file: 'test/b.test.mjs', title: 'beta works' }]);
  assert.equal(namedTests('O6: done means y'), null);
  assert.deepEqual(results(LOG), [{ ok: true, file: 'test/a.test.mjs', title: 'alpha works' }, { ok: true, file: 'test/b.test.mjs', title: 'beta works when idle' },
    { ok: true, file: 'test/c.test.mjs', title: 'gamma' }]);
  assert.deepEqual(results(SAME_SHARD), [{ ok: true, file: 'test/b.test.mjs', title: 'alpha works' }, { ok: true, file: 'test/b.test.mjs', title: 'beta works when idle' }]);
  assert.deepEqual(results('✖ plain line'), [{ ok: false, title: 'plain line' }]);
  assert.deepEqual(namedTests('O8: x; Tests: test/a.test.mjs::a | b'), [{ file: 'test/a.test.mjs', title: 'a' }, { bad: 'b' }]);
});

test('green check: the plan template written before the Tests clause still reads as P9s own empty plan', () => {
  const before = '# Plan\n\nGoal:\n\n## Items\n<!-- one per line: - [ ] <item>: done means ...; checks ...; role ...; depends on ... -->\n\n## What I will need from you\n<!-- every action only the owner can take, listed before work starts -->\n';
  assert.equal(isPlan(before), true);
  assert.equal(isPlan(before.replace('Goal:', 'Goal: ship')), false);
  const tests = before.replace(' -->', '; Tests: <file>::<title words> | <file>::<title words> (last clause; each title matches exactly one passed test in CI) -->');
  assert.equal(isPlan(tests), true, 'the template with Tests, before the Budget line');
  assert.equal(isPlan(tests.replace('Goal:\n', 'Goal:\nBudget: $\n')), true, 'the template with the Budget line');
  assert.equal(isPlan(tests.replace('Goal:\n', 'Goal:\nBudget: $40\n')), false);
});

// The `linux (quarantine)` job reruns next-bundle and the quarantined tests and never
// blocks; its pass or failure is not evidence, so the gate reads it as it reads a skipped job.
test('green check ignores the advisory quarantine job: its pass is not a second pass, its failure is not a red', () => {
  const jobs = [{ id: 11, name: 'linux (0)', conclusion: 'success' }, { id: 13, name: 'linux (quarantine)', conclusion: 'success' }];
  const again = run({ jobs, logs: { 11: LOG, 13: '2026-11-20T10:00:02.0000000Z P9_PASS test/a.test.mjs :: alpha works' } });
  assert.equal(again.status, 0, again.out);
  const red = run({ jobs, logs: { 11: LOG, 13: '2026-11-20T10:00:02.0000000Z   ✖ alpha works (3ms)' } });
  assert.equal(red.status, 0, red.out);
});

// C3 (O288), #574 r1-r5: every run on the commit must be complete and green, from any PR or event; a cancelled run is not
// green, and the refusal names the run to re-run. A test passing in two runs counts once; a name matching two different
// titles, in one job or across jobs, is ambiguous.
test('green check: any red or cancelled run on the commit refuses, even a different PR\'s; a test in two green runs counts once', () => {
  const green = { id: 1, name: 'Tests', workflow_id: 7, event: 'pull_request', status: 'completed', conclusion: 'success' };
  const cancelled = { ...green, id: 2, conclusion: 'cancelled' }, red = { ...green, id: 2, conclusion: 'failure' };
  const jobsOf = { 1: [{ id: 11, name: 'linux (0)', conclusion: 'success' }], 2: [{ id: 21, name: 'linux (0)', conclusion: 'success' }] };
  // A cancelled run before or after a green one (a draft made ready mid-run, a cancelled ready run), or another workflow's.
  refused(run({ runs: [cancelled, green], jobsOf, logs: { 11: LOG, 21: LOG } }), 'is not green (Tests cancelled); re-run it: gh run rerun 2 -R o/r');
  refused(run({ runs: [green, { ...cancelled, id: 0 }], jobsOf: { ...jobsOf, 0: [] }, logs: { 11: LOG } }), 'is not green (Tests cancelled); re-run it: gh run rerun 0 -R o/r');
  refused(run({ runs: [green, { ...cancelled, id: 3, name: 'scan', workflow_id: 9 }], jobsOf: { ...jobsOf, 3: [] }, logs: { 11: LOG } }), 'is not green (scan cancelled)');
  // The same head on two PRs: a green run for the other PR does not hide this PR's red run, in either order.
  refused(run({ runs: [red, green], jobsOf, logs: { 11: LOG, 21: LOG } }), 'is not green (Tests failure)');
  refused(run({ runs: [green, { ...red, id: 0 }], jobsOf: { ...jobsOf, 0: [] }, logs: { 11: LOG } }), 'is not green (Tests failure)');
  // A reopened green PR: two green runs with the same lines are still one passed test each.
  const twice = run({ runs: [green, { ...green, id: 2 }], jobsOf, logs: { 11: LOG, 21: LOG } });
  assert.equal(twice.status, 0, twice.out);
  // But one title passing twice in one job (two tests with the same title in one file) is ambiguous, even beside a clean run.
  const extra = LOG + '\n2026-11-20T10:00:01.0000000Z P9_PASS test/b.test.mjs :: beta works when idle';
  refused(run({ runs: [green, { ...green, id: 2 }], jobsOf, logs: { 11: extra, 21: LOG } }), 'beta works matches 2 passed lines in one CI job');
  // And two different titles in two jobs (one file's Linux and Windows tests) are ambiguous too.
  const other = LOG.replace('beta works when idle', 'beta works on Windows').replace('beta works when idle', 'beta works on Windows');
  refused(run({ runs: [green, { ...green, id: 2 }], jobsOf, logs: { 11: LOG, 21: other } }), 'beta works matches 2 passed tests');
});

// The retry reruns a failed test's whole file, so a sibling that passed first passes again in the same job.
// One place (`file:line:col`) passing twice is one test; two places with one title in one job are still ambiguous.
test('green check counts places per job: one place passing twice is green, two places with one title are refused', () => {
  const green = { id: 1, name: 'Tests', workflow_id: 7, event: 'pull_request', status: 'completed', conclusion: 'success' };
  const jobsOf = { 1: [{ id: 11, name: 'linux (0)', conclusion: 'success' }] };
  const at = (place) => `P9_PASS test/b.test.mjs:${place} :: beta works when idle`;
  const log = (...places) => LOG.replace('P9_PASS test/b.test.mjs :: beta works when idle', places.map(at).join('\n'));
  const twice = run({ runs: [green], jobsOf, logs: { 11: log('5:1', '5:1') } });
  assert.equal(twice.status, 0, twice.out);
  refused(run({ runs: [green], jobsOf, logs: { 11: log('5:1', '9:1') } }), 'beta works matches 2 passed lines in one CI job');
});

// #574 round 2 blocker: a run by hand (workflow_dispatch: named files, bare, evidence) shares the Tests workflow with the PR's
// run. It diagnoses; it is not the PR's CI, so it neither replaces the PR's run nor adds to it.
test('green check ignores runs by hand: a green named run after red PR CI refuses, a bare run after green PR CI passes', () => {
  const pr = { id: 1, name: 'Tests', workflow_id: 7, event: 'pull_request', status: 'completed', conclusion: 'success' };
  const byHand = { id: 2, name: 'Tests', workflow_id: 7, event: 'workflow_dispatch', status: 'completed', conclusion: 'success' };
  const jobsOf = { 1: [{ id: 11, name: 'linux (0)', conclusion: 'failure' }], 2: [{ id: 21, name: 'linux (0)', conclusion: 'success' }] };
  refused(run({ runs: [{ ...pr, conclusion: 'failure' }, byHand], jobsOf, logs: { 11: LOG, 21: LOG } }), 'is not green (Tests failure)');
  const bare = run({ runs: [pr, byHand], jobsOf: { 1: [{ id: 11, name: 'linux (0)', conclusion: 'success' }], 2: [{ id: 21, name: 'bare (x64)', conclusion: 'success' }] }, logs: { 11: LOG, 21: 'bare install ok' } });
  assert.equal(bare.status, 0, bare.out);
  refused(run({ runs: [byHand], jobsOf, logs: { 21: LOG } }), 'no CI run on abcdef12');
});

// #574 pipeline re-read #2, #580 r1 (O293): quick's log says whether the heavy jobs were due. A run that skipped them while
// due (a draft's, or one read before marking it ready started the full run) is no evidence; another run on the commit that
// passed them is. A Markdown-only change (heavy false) skips them and passes.
test('green check refuses a commit whose only run skipped heavy jobs that were due; a full run or a Markdown-only change passes', () => {
  const base = { name: 'Tests', event: 'pull_request', status: 'completed', conclusion: 'success' };
  const quick = (id, heavy) => ({ id, name: 'quick', conclusion: 'success', log: `2026-11-20T10:00:00.0000000Z heavy jobs: ${heavy}\n` + LOG });
  const shaped = (list) => ({ jobs: list.map(({ log, ...j }) => j), logs: Object.fromEntries(list.filter((j) => j.log).map((j) => [j.id, j.log])) });
  const draft = shaped([quick(11, true), { id: 12, name: 'linux (0)', conclusion: 'skipped' }, { id: 13, name: 'windows (x64)', conclusion: 'skipped' }]);
  refused(run({ runs: [{ ...base, id: 1 }], jobsOf: { 1: draft.jobs }, logs: draft.logs }), 'the heavy jobs were due on abcdef12 and no run passed them');
  const full = shaped([quick(21, true), { id: 22, name: 'linux (0)', conclusion: 'success', log: LOG }, { id: 23, name: 'windows (x64)', conclusion: 'success', log: LOG }, { id: 24, name: 'tests', conclusion: 'success', log: 'tests ok' },
    { id: 25, name: 'linux (${{ matrix.shard }})', conclusion: 'skipped' }]); // main's own shards, as GitHub names them on a PR
  // #580 r2: one platform, or both without a passed `tests` job, is not the heavy result. Without 22 only the skipped job is
  // left for Linux: its name is no passed shard.
  for (const drop of [22, 23, 24]) {
    const part = shaped([quick(21, true), ...full.jobs.filter((j) => j.id !== 21 && j.id !== drop).map((j) => ({ ...j, log: full.logs[j.id] }))]);
    refused(run({ runs: [{ ...base, id: 2 }], jobsOf: { 2: part.jobs }, logs: part.logs }), 'the heavy jobs were due on abcdef12 and no run passed them');
  }
  const both = run({ runs: [{ ...base, id: 1 }, { ...base, id: 2 }], jobsOf: { 1: draft.jobs, 2: full.jobs }, logs: { ...draft.logs, ...full.logs } });
  assert.equal(both.status, 0, both.out);
  const md = shaped([quick(11, false), { id: 12, name: 'linux (0)', conclusion: 'skipped' }]);
  const markdown = run({ runs: [{ ...base, id: 1 }], jobsOf: { 1: md.jobs }, logs: md.logs });
  assert.equal(markdown.status, 0, markdown.out);
  refused(run({ runs: [{ ...base, id: 1 }], jobsOf: { 1: [{ id: 11, name: 'quick', conclusion: 'success' }] }, logs: { 11: LOG } }), "quick's log on abcdef12 does not say whether the heavy jobs were due");
});

// #580 r1 (O293): the quarantine job never blocks, so a run still going only for it is complete once `tests` and every
// other job finished; still going for any other job, or before `tests` finished, it is not.
test('green check: a run still going only for its quarantine job passes; one still going for another job does not', () => {
  const going = { id: 1, name: 'Tests', event: 'pull_request', status: 'in_progress', conclusion: null };
  const jobs = [{ id: 11, name: 'linux (0)', status: 'completed', conclusion: 'success' }, { id: 12, name: 'tests', status: 'completed', conclusion: 'success' },
    { id: 13, name: 'linux (quarantine)', status: 'in_progress', conclusion: null }];
  const ok = run({ runs: [going], jobs, logs: { 11: LOG, 12: 'tests ok' } });
  assert.equal(ok.status, 0, ok.out);
  refused(run({ runs: [going], jobs: jobs.map((j) => j.id === 11 ? { ...j, status: 'in_progress', conclusion: null } : j), logs: { 12: 'tests ok' } }), 'is not complete (Tests)');
  refused(run({ runs: [going], jobs: jobs.filter((j) => j.id !== 12), logs: { 11: LOG } }), 'is not complete (Tests)');
  refused(run({ runs: [going], jobs: jobs.map((j) => j.id === 11 ? { ...j, conclusion: 'failure' } : j), logs: { 11: LOG, 12: 'tests ok' } }), 'is not green (Tests failed job)');
});

// A failed test file runs once more in the same job (scripts/retry-once.mjs, CI's test command), whole and in its order:
// a pass of the failed test then is green with one P9_FLAKE line in the log and the job summary; a second failure stays red. The green
// check takes a P9_FLAKE test as passed and says so; one that failed twice it refuses.
const ROOT = fileURLToPath(new URL('..', import.meta.url));
// runner: the command before --test (node, or a stand-in runner, or with-tmp in front). count[name]: that fixture's run count.
function retried(fixture, runner = [process.execPath], extra = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'retry-once-')), env = { ...process.env, ...extra, TMPDIR: dir, RETRY_COUNT_DIR: dir, GITHUB_STEP_SUMMARY: join(dir, 'summary.md') };
  delete env.NODE_TEST_CONTEXT; // set inside a test file; the child would skip running files
  try {
    const r = spawnSync(process.execPath, ['scripts/retry-once.mjs', ...runner, '--test', 'test/fixtures/retry/' + fixture], { cwd: ROOT, env, encoding: 'utf8' });
    const read = (name) => { try { return readFileSync(join(dir, name), 'utf8'); } catch { return null; } };
    return { status: r.status, log: r.stdout + r.stderr, summary: read('summary.md'), count: Object.fromEntries(readdirSync(dir).map((name) => [name, read(name)])), steady: read('steady'), flaky: read('flaky') };
  } finally { rmSync(dir, { recursive: true, force: true }); }
}
const lines = (log, start) => log.split('\n').filter((l) => l.startsWith(start));
const marked = (log, kind) => lines(log, kind + ' ').map((l) => l.slice(kind.length + 1));

test('retry once: a test that fails once then passes is green with one P9_FLAKE line; one that always fails is red, twice', () => {
  const flaky = retried('flaky-once.test.mjs', [process.execPath, 'scripts/test-in-order.mjs']); // the shards' runner
  assert.equal(flaky.status, 0, flaky.log);
  assert.deepEqual(lines(flaky.log, 'P9_FLAKE'), ['P9_FLAKE test/fixtures/retry/flaky-once.test.mjs:7:1 :: flaky fails once'], flaky.log);
  assert.equal(flaky.summary, '### Passed on retry\n- P9_FLAKE test/fixtures/retry/flaky-once.test.mjs:7:1 :: flaky fails once\n');
  assert.equal(flaky.flaky, '2');
  assert.equal(flaky.steady, '2', 'the test that passed ran again on the retry, with its file');
  assert.equal(lines(flaky.log, 'P9_PASS test/fixtures/retry/flaky-once.test.mjs:6:1 :: steady passes').length, 2, flaky.log);
  const broken = retried('always-fails.test.mjs');
  assert.notEqual(broken.status, 0, broken.log);
  assert.equal(lines(broken.log, '✖ failed now: broken always fails (test/fixtures/retry/always-fails.test.mjs:').length, 2, broken.log);
  assert.deepEqual(lines(broken.log, 'P9_FLAKE'), []);
  assert.equal(broken.summary, null);

  const plan = '# Plan\n\n## Items\n- [ ] O7: done means x; role hand; Tests: test/fixtures/retry/flaky-once.test.mjs::flaky fails once | test/fixtures/retry/flaky-once.test.mjs::steady passes\n'
    + '- [ ] O8: done means x; role hand; Tests: test/fixtures/retry/always-fails.test.mjs::broken always fails\n';
  const ok = run({ plan, logs: { 11: flaky.log } });
  assert.equal(ok.status, 0, ok.out);
  assert.equal(ok.out, 'green: item O7, 2 named tests passed in CI on abcdef12; passed on retry (P9_FLAKE): test/fixtures/retry/flaky-once.test.mjs::flaky fails once');
  refused(run({ plan, logs: { 11: flaky.log + broken.log }, args: ['--item', 'O8', '--commit', SHA, '--repo', 'o/r', '--plan', 'sprint.md'] }), 'test/fixtures/retry/always-fails.test.mjs::broken always fails failed in CI (');
  // Two tests declared at one place are two tests: each needs its own pass on the retry, matched by place and occurrence.
  const twice = retried('same-site-flaky.test.mjs');
  assert.equal(twice.status, 0, twice.log);
  assert.deepEqual(lines(twice.log, 'P9_FLAKE'), ['P9_FLAKE test/fixtures/retry/same-site-flaky.test.mjs:7:25 :: twice declared',
    'P9_FLAKE test/fixtures/retry/same-site-flaky.test.mjs:7:25:(1) :: twice declared'], twice.log);
});

// Retried only when every failure is one known test of a run that finished, and green only when each failed test, by its
// place and occurrence, passed again; anything else stays red as it was.
test('retry once stays red for a runner that died, a file that failed outside its tests, and a same-title test that skipped', () => {
  const red = (r, why) => { assert.notEqual(r.status, 0, why + '\n' + r.log); assert.deepEqual(lines(r.log, 'P9_FLAKE'), [], why); };
  const runner = [process.execPath, 'test/fixtures/retry/crash-runner.mjs'];
  for (const [why, command] of [['the runner died by signal', runner], ['with-tmp turned the signal into exit 1', [process.execPath, 'scripts/with-tmp.mjs', ...runner]]]) {
    const r = retried('flaky-once.test.mjs', command);
    red(r, why);
    assert.equal(r.count['crash-runner'], '1', why + ': no retry\n' + r.log);
  }
  const setup = retried('setup-fails-once.test.mjs');
  red(setup, 'a load failure, then only a skip');
  assert.equal(setup.count.setup, '1', 'a file that failed outside its tests is not retried\n' + setup.log);
  const killed = retried('signal-after-fail.test.mjs');
  red(killed, 'a failed test, then the file process died by signal');
  assert.equal(killed.count.signal, '1', 'a file that died by signal is not retried\n' + killed.log);
  const exited = retried('exit-after-fail.test.mjs');
  red(exited, 'a failed test, then exit code 1 before the file finished');
  assert.equal(exited.count.exit, '1', 'a file that never finished is not retried\n' + exited.log);
  const hook = retried('hook-fails-once.test.mjs');
  red(hook, 'a hook failure, not an assertion in a test');
  assert.equal(hook.count.hook, '1', 'only a test\'s own failure is retried\n' + hook.log);
  const limitRunner = [process.execPath, 'test/fixtures/retry/limit-on-retry-runner.mjs'];
  red(retried('flaky-once.test.mjs', limitRunner), 'the retry passed but ran past the per-file limit');
  assert.equal(retried('flaky-once.test.mjs', limitRunner, { RETRY_LIMIT_ON_RETRY: '0' }).status, 0, 'the same retry without the limit line is green');
  const dropped = retried('flaky-once.test.mjs', limitRunner, { RETRY_LIMIT_ON_RETRY: '0', RETRY_FILE_DONE: '0' });
  assert.equal(dropped.status, 0, 'a retry whose file summary was dropped is green when the failed test passed again\n' + dropped.log);
  assert.deepEqual(lines(dropped.log, 'P9_FLAKE'), ['P9_FLAKE test/fixtures/retry/flaky-once.test.mjs:7:1 :: flaky fails once'], dropped.log);
  const limitFirst = retried('flaky-once.test.mjs', [process.execPath, 'test/fixtures/retry/limit-first-runner.mjs']);
  red(limitFirst, 'a file ran past the per-file limit, then the runner exited 0');
  assert.equal(limitFirst.count['limit-first-runner'], '1', 'a limit line is never retried\n' + limitFirst.log);
  red(retried('same-title.test.mjs'), 'two tests of one title at two places, one skipped on the retry');
  red(retried('same-site.test.mjs'), 'two tests declared at one place, one skipped on the retry');
});
// A file whose process ends with code 0 in the middle of its tests passes for Node: no failure, no line for its other tests.
test('retry once: a file that ends with code 0 in the middle of its tests runs once more, and is red when it does so again', () => {
  for (const [name, runner] of [['the shards\' runner', [process.execPath, 'scripts/test-in-order.mjs']], ['node --test', [process.execPath]]]) {
    const red = retried('ends-early.test.mjs', runner);
    assert.equal(red.status, 1, name + '\n' + red.log);
    assert.equal(red.count.early, '2', name + ': run once more\n' + red.log);
    assert.equal(lines(red.log, 'P9_NO_SUMMARY test/fixtures/retry/ends-early.test.mjs').length, 2, red.log);
    assert.equal(red.summary, null, name);
    const once = retried('ends-early.test.mjs', runner, { EARLY_ONCE: '1' });
    assert.equal(once.status, 0, name + ': the second run finished\n' + once.log);
    assert.match(once.log, /P9_PASS test\/fixtures\/retry\/ends-early\.test\.mjs:\d+:1 :: never runs/, name);
    assert.equal(once.summary, '### Passed on retry\n- test/fixtures/retry/ends-early.test.mjs ended without a summary (0 of its tests had passed), then finished (3 passed)\n', name);
  }
});
test('retry once: a file that loses its summary only on its retry stays green, and the job summary says so', () => {
  const r = retried('ends-early-on-retry.test.mjs');
  assert.equal(r.status, 0, r.log);
  assert.equal(r.summary, '### Passed on retry\n- P9_FLAKE test/fixtures/retry/ends-early-on-retry.test.mjs:9:1 :: fails first\n'
    + '- test/fixtures/retry/ends-early-on-retry.test.mjs ended without a summary on its retry (1 of its tests had passed)\n');
});
// Both outputs into one pipe that is read late, as CI's 2>&1 into tee: a line over 64 KB does not fit in it at once.
const piped = (reader) => spawnSync('bash', ['-c', `set -o pipefail; "$0" scripts/retry-once.mjs "$0" test/fixtures/retry/long-line-runner.mjs --test 2>&1 | ${reader}`, process.execPath],
  { cwd: ROOT, encoding: 'utf8', timeout: 30000 });
test('retry once: a line written while a test\'s long line is half out stands on a line of its own, also in a slow pipe', { skip: process.platform === 'win32' && 'a bash pipe' }, () => {
  const r = piped('(sleep 1; cat)');
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(r.stdout.split('\n').map((l) => l.replace(/(.)\1{99,}/g, (run, c) => `${c}*${run.length}`)), ['P9_PASS test/a.test.mjs:1:1 :: passes meanwhile',
    'P9_SHOT picture a*1000b*150000', 'P9_PASS test/a.test.mjs:2:1 :: passes after', 'P9_RUN_DONE', 'last words, no line end', '']);
});
test('retry once: it ends, and not green, when the reader of its output goes away', { skip: process.platform === 'win32' && 'a bash pipe' }, () => {
  const r = piped('head -c 10');
  assert.equal(r.error, undefined, 'it hung');
  assert.notEqual(r.status, 0);
});
// Only Linux kills a file at the per-file limit; elsewhere the fixture would hang until its own 30 s deadline.
test('retry once stays red for a file the per-file limit killed', { skip: process.platform !== 'linux' && 'the per-file limit kills only on Linux' }, () => {
  const hung = retried('hang-after-fail.test.mjs', undefined, { P9_FILE_LIMIT_S: '2' });
  assert.notEqual(hung.status, 0, hung.log);
  assert.deepEqual(lines(hung.log, 'P9_FLAKE'), [], hung.log);
  assert.equal(hung.count.hang, '1', 'a file the per-file limit killed is not retried\n' + hung.log);
});

// The retry reruns the file Node ran, while the pass is matched by where the test was declared: here a helper it imports.
test('retry once: a test declared in an imported helper is retried by its entry file and green under its own place', () => {
  const r = retried('helper-entry.test.mjs');
  assert.equal(r.status, 0, r.log);
  assert.equal(r.count.helper, '2', r.log);
  assert.deepEqual(lines(r.log, 'P9_FLAKE'), ['P9_FLAKE test/fixtures/retry/helper-fails-once.mjs:6:1 :: helper fails once'], r.log);
});
// The retry runs the failed test's whole file in its order, so a test that fails only after an earlier one changed shared
// state fails again: red, not P9_FLAKE.
test('retry once: a test red only after an earlier test in its file ran stays red', () => {
  const r = retried('order-dependent.test.mjs');
  assert.notEqual(r.status, 0, r.log);
  assert.equal(lines(r.log, '✖ failed now: second needs it unused').length, 2, r.log);
  assert.deepEqual(lines(r.log, 'P9_FLAKE'), [], r.log);
});
// Node numbers a repeated place in the order it creates the tests, not the order it reports them: two parents running at
// once create their children in either order, and each failure carries Node's number; the retry reruns both parents, and
// the fresh pass of that number is green.
test('retry once: a repeated place created by two parents running at once is matched by Node\'s number', () => {
  const line = readFileSync(join(ROOT, 'test/fixtures/retry/concurrent-site.test.mjs'), 'utf8').split('\n').findIndex((l) => l.startsWith('const child')) + 1;
  const at = (occurrence) => new RegExp(`^test/fixtures/retry/concurrent-site\\.test\\.mjs:${line}:\\d+${occurrence.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')} :: shared child$`);
  // [slow parent, failing parent, its failure's number]: created in report order, then twice in reverse order.
  for (const [slow, failing, occurrence] of [['second', 'second', ':(1)'], ['first', 'first', ':(1)'], ['first', 'second', '']]) {
    const r = retried('concurrent-site.test.mjs', undefined, { RETRY_SLOW_PARENT: slow, RETRY_FAILING_PARENT: failing }), why = `${slow} slow, ${failing} fails\n` + r.log;
    const failed = marked(r.log, 'P9_FAIL').filter((l) => l.endsWith(' :: shared child'));
    assert.equal(failed.length, 1, why);
    assert.match(failed[0], at(occurrence), why);
    assert.equal(r.count['concurrent-site'], '2', why);
    const flake = marked(r.log, 'P9_FLAKE').filter((l) => l.endsWith(' :: shared child'));
    assert.equal(r.status, 0, why);
    assert.equal(flake.length, 1, why);
    assert.match(flake[0], at(occurrence), why);
  }
});
// A parent that failed only because its child did is green when both pass on the retry; one whose own setup fails stays red.
test('retry once: a parent named in a plan is green when its child failed once; a parent whose setup fails is refused', () => {
  const flaky = retried('parent-flaky.test.mjs');
  assert.equal(flaky.status, 0, flaky.log);
  assert.deepEqual(lines(flaky.log, 'P9_FLAKE').map((l) => l.split(' :: ')[1]), ['child fails once', 'parent of a flaky child'], flaky.log);
  const plan = '# Plan\n\n## Items\n- [ ] O7: done means x; role hand; Tests: test/fixtures/retry/parent-flaky.test.mjs::parent of a flaky child\n'
    + '- [ ] O8: done means x; role hand; Tests: test/fixtures/retry/parent-setup-fails.test.mjs::parent with broken setup\n';
  const ok = run({ plan, logs: { 11: flaky.log } });
  assert.equal(ok.status, 0, ok.out);
  assert.match(ok.out, /passed on retry \(P9_FLAKE\): test\/fixtures\/retry\/parent-flaky\.test\.mjs::parent of a flaky child$/);
  const broken = retried('parent-setup-fails.test.mjs');
  assert.notEqual(broken.status, 0, broken.log);
  assert.deepEqual(lines(broken.log, 'P9_FLAKE'), [], broken.log);
  refused(run({ plan, logs: { 11: flaky.log + broken.log }, args: ['--item', 'O8', '--commit', SHA, '--repo', 'o/r', '--plan', 'sprint.md'] }), 'test/fixtures/retry/parent-setup-fails.test.mjs::parent with broken setup failed in CI (');
});
// Node can drop a file's own test:fail after one of its tests failed; its test:complete still carries how the file exited.
test('file limit: a file that exited abnormally after a failed test is a file failure, from test:complete alone, once', async () => {
  const file = join(ROOT, 'test/fixtures/retry/x.test.mjs'), own = { file, name: file, nesting: 0 };
  const exit = (exitCode, signal = null) => ({ failureType: 'subtestsFailed', exitCode, signal });
  const report = async (events) => {
    const out = [], write = process.stderr.write;
    process.stderr.write = (chunk) => { out.push(String(chunk)); return true; };
    try { for await (const _ of fileLimit((async function* () { yield* events; })())); } finally { process.stderr.write = write; }
    return out.join('').split('\n').filter((l) => l.startsWith('P9_FAIL'));
  };
  const failed = { type: 'test:fail', data: { file, name: 'fails first', nesting: 0, line: 7, column: 1, testId: 1, entryFile: file, details: { error: { failureType: 'testCodeFailure', cause: new Error('no') } } } };
  const enqueued = { type: 'test:enqueue', data: { ...failed.data, details: undefined } };
  const done = (error) => [{ type: 'test:dequeue', data: own }, enqueued, failed, { type: 'test:complete', data: { ...own, details: { passed: false, error } } }];
  const fileFail = (n) => [...Array(n)].map(() => `P9_FAIL_FILE test/fixtures/retry/x.test.mjs :: ${file}`);
  assert.deepEqual(await report(done(exit(1))), ['P9_FAIL test/fixtures/retry/x.test.mjs:7:1 :: fails first', 'P9_FAIL_ENTRY test/fixtures/retry/x.test.mjs'], 'one failed test, then a normal exit');
  assert.deepEqual((await report(done(exit(3)))).slice(2), fileFail(1), 'exit code 3 after a failed test');
  assert.deepEqual((await report(done(exit(null, 'SIGKILL')))).slice(2), fileFail(1), 'killed after a failed test');
  const both = done(exit(3));
  both.splice(2, 0, { type: 'test:fail', data: { ...own, details: { error: exit(3) } } });
  assert.deepEqual((await report(both)).slice(2), fileFail(1), 'a Node that also sends the file\'s test:fail');
  const hook = { ...failed, data: { ...failed.data, name: 'after a hook', details: { error: { failureType: 'hookFailed', cause: new Error('hook') } } } };
  assert.deepEqual(await report([enqueued, hook]), ['P9_FAIL_FILE test/fixtures/retry/x.test.mjs:7:1 :: after a hook'], 'a hook failure is not one test\'s own failure');
});
// Each failure line keeps its kind and place; a test whose occurrence is unknown fails as P9_FAIL_FILE and passes unnamed.
test('file limit: a repeated place is numbered by test:enqueue order, per entry file; an unknown occurrence is never retried', async () => {
  const file = join(ROOT, 'test/fixtures/retry/x.test.mjs'), entry = join(ROOT, 'test/fixtures/retry/entry.test.mjs'), out = [], write = process.stderr.write;
  const at = (type, testId, extra) => ({ type, data: { file, name: 'shared child', nesting: 1, line: 4, column: 3, testId, entryFile: entry, details: {}, ...extra } });
  const fail = (testId) => at('test:fail', testId, { details: { error: { failureType: 'testCodeFailure', cause: new Error('no') } } });
  const report = async (events) => {
    out.length = 0;
    process.stderr.write = (chunk) => { out.push(String(chunk)); return true; };
    try { for await (const _ of fileLimit((async function* () { yield* events; })())); } finally { process.stderr.write = write; }
    return out.join('').split('\n').filter((l) => /^P9_(PASS|FAIL)/.test(l));
  };
  const place = 'test/fixtures/retry/x.test.mjs:4:3';
  assert.deepEqual(await report([at('test:enqueue', 5), at('test:enqueue', 6), at('test:pass', 6), fail(5)]),
    [`P9_PASS ${place}:(1) :: shared child`, `P9_FAIL ${place} :: shared child`, 'P9_FAIL_ENTRY test/fixtures/retry/entry.test.mjs'], 'created first, reported last');
  assert.deepEqual(await report([at('test:enqueue', 6), at('test:enqueue', 5), at('test:pass', 6), fail(5)]),
    [`P9_PASS ${place} :: shared child`, `P9_FAIL ${place}:(1) :: shared child`, 'P9_FAIL_ENTRY test/fixtures/retry/entry.test.mjs'], 'created last, reported last');
  const other = { entryFile: join(ROOT, 'test/fixtures/retry/other.test.mjs') };
  assert.deepEqual(await report([at('test:enqueue', 5), at('test:enqueue', 5, other), at('test:pass', 5, other)]), [`P9_PASS ${place} :: shared child`], 'each entry file is its own process');
  assert.deepEqual(await report([at('test:pass', 7), fail(8)]), [`P9_FAIL_FILE ${place} :: shared child`], 'no test:enqueue: no pass line, and a failure never retried');
});
// One job's retry clears only a test's own failure: a P9_FAIL_FILE of the same title, from another file, still fails.
test('green check: a P9_FAIL_FILE stays unexplained beside a P9_FLAKE of the same title', () => {
  const log = ['P9_FAIL test/a.test.mjs:5:1 :: shared title', '  ✖ shared title (1ms)', 'P9_PASS test/a.test.mjs:5:1 :: shared title', 'P9_FLAKE test/a.test.mjs:5:1 :: shared title',
    'P9_FAIL_FILE test/b.test.mjs:9:1 :: shared title', '  ✖ shared title (30000ms)'].join('\n');
  const left = unexplained(results(log).map((s) => ({ ...s, job: 11 })));
  assert.deepEqual(left.filter((s) => s.file).map((s) => s.file), ['test/b.test.mjs'], JSON.stringify(left));
});
// A file finished when its own process sent its summary: the runner's summary of the whole run names no file.
test('file limit: P9_FILE_DONE comes only from a file\'s own summary', async () => {
  const file = join(ROOT, 'test/fixtures/retry/x.test.mjs'), out = [], write = process.stderr.write;
  const summary = (data) => ({ type: 'test:summary', data: { nesting: 0, success: false, counts: {}, duration_ms: 1, ...data } });
  process.stderr.write = (chunk) => { out.push(String(chunk)); return true; };
  try { for await (const _ of fileLimit((async function* () { yield summary({ file }); yield summary({ file: undefined }); })())); } finally { process.stderr.write = write; }
  assert.deepEqual(out.join('').split('\n').filter((l) => l.startsWith('P9_FILE_DONE')), ['P9_FILE_DONE test/fixtures/retry/x.test.mjs']);
});
// Node sends a file's test:complete at once and holds the file's own events until the files before it reported.
test('file limit: a file is named for its missing summary only when the run is over, whichever order its events came in', async () => {
  const at = (name) => join(ROOT, 'test/fixtures/retry', name), out = [], write = process.stderr.write;
  const own = (type, name, error) => ({ type, data: { file: at(name), name: at(name), nesting: 0, details: { duration_ms: 1, error } } });
  const summary = (name) => ({ type: 'test:summary', data: { file: at(name) } });
  process.stderr.write = (chunk) => { out.push(String(chunk)); return true; };
  try { for await (const _ of fileLimit((async function* () {
    yield own('test:complete', 'late.test.mjs'); yield own('test:complete', 'cut.test.mjs');
    yield own('test:complete', 'failed.test.mjs', { failureType: 'subtestsFailed', exitCode: 1 }); yield summary('late.test.mjs');
  })())); } finally { process.stderr.write = write; }
  assert.deepEqual(out.join('').split('\n').filter((l) => l.startsWith('P9_NO_SUMMARY')), ['P9_NO_SUMMARY test/fixtures/retry/cut.test.mjs']);
});
// A retry's pass clears only its own failure: the same place and occurrence in the same job, once per P9_FLAKE line.
test('green check: a P9_FLAKE clears only the failure it names, by place, not another test or a second failed call', () => {
  const plan = '# Plan\n\n## Items\n- [ ] O7: done means x; role hand; Tests: test/a.test.mjs::flaky one\n';
  const flaked = ['P9_FAIL test/a.test.mjs:5:1 :: flaky one', '  ✖ flaky one (1ms)', 'P9_PASS test/a.test.mjs:5:1 :: flaky one', 'P9_FLAKE test/a.test.mjs:5:1 :: flaky one'].join('\n');
  const ok = run({ plan, logs: { 11: flaked } });
  assert.equal(ok.status, 0, ok.out);
  assert.match(ok.out, /passed on retry \(P9_FLAKE\): test\/a\.test\.mjs::flaky one$/);
  refused(run({ plan, logs: { 11: flaked + '\nP9_FAIL test/b.test.mjs:9:1 :: flaky one too\n  ✖ flaky one too (2ms)' } }), 'test/a.test.mjs::flaky one failed in CI (');
  refused(run({ plan, logs: { 11: flaked + '\n  ✖ flaky one too (2ms)' } }), 'test/a.test.mjs::flaky one failed in CI (');
  refused(run({ plan, logs: { 11: flaked + '\nP9_FAIL test/a.test.mjs:5:1 :: flaky one\n  ✖ flaky one (1ms)\nP9_FAIL test/a.test.mjs:5:1 :: flaky one' } }), 'test/a.test.mjs::flaky one failed in CI (');
  refused(run({ plan, logs: { 11: flaked.replace('P9_FAIL test/a.test.mjs:5:1', 'P9_FAIL test/a.test.mjs:8:1') } }), 'test/a.test.mjs::flaky one failed in CI (');
});
// Windows' reporter writes its paths with backslashes; the plan names files with slashes. Both are the same file.
test('green check: a Windows path in a P9_PASS or P9_FLAKE line is the plan\'s slash-form file', () => {
  const plan = '# Plan\n\n## Items\n- [ ] O7: done means x; role hand; Tests: test/w.test.mjs::win case | test/v.test.mjs::win flake\n';
  const log = ['P9_PASS test\\w.test.mjs:3:1 :: win case', 'P9_FAIL test\\v.test.mjs:4:1 :: win flake', 'P9_PASS test\\v.test.mjs:4:1 :: win flake', 'P9_FLAKE test\\v.test.mjs:4:1 :: win flake'].join('\n');
  const ok = run({ plan, logs: { 11: log.replace(/^.*$/gm, '\x1b[31;1m$&\x1b[0m') } }); // PowerShell colours stderr's lines
  assert.equal(ok.status, 0, ok.out);
  assert.match(ok.out, /passed on retry \(P9_FLAKE\): test\/v\.test\.mjs::win flake$/);
});
