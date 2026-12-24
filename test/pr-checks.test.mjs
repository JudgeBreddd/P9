// The Checks tab's read, a check's log and Run again (SECURITY.md § Pull request checks) against a stand-in GitHub.
import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createPrChecks, plain } from '../apps/server/pr-checks.mjs';
import { urlLabel } from '../apps/server/git-actions.mjs';
import { chatRoutes } from '../apps/desktop/chat-routes.mjs';

const REPO = 'example/shop', HEAD = 'a'.repeat(40), OLD = 'b'.repeat(40), skip = process.platform === 'win32' && 'the stand-in gh is a script';
// state.json: { head, commits, checks, jobs: { id: job }, logs: { 'id' or 'id/step': text }, runs: { id: attempt }, fail }.
// Every POST is logged. fail: 'refuse', 'lost' (it started, the answer was cut off) or 'gateway' (it did not, and said 502).
const GH = `#!/usr/bin/env node
const fs = require('node:fs'), file = __dirname + '/state.json', s = JSON.parse(fs.readFileSync(file, 'utf8')), args = process.argv.slice(2);
const die = (out, err) => { if (out) fs.writeSync(1, out); fs.writeSync(2, err); process.exit(1); };
if (args.splice(0, 3).join(' ') !== 'api --hostname github.com') die('', 'unknown');
const gone = () => die('{"message":"Not Found"}', 'gh: Not Found (HTTP 404)');
if (args[0] === 'graphql') {
  const { variables: v } = JSON.parse(fs.readFileSync(0, 'utf8'));
  if (v.o + '/' + v.n !== 'example/shop' || v.k !== 13) die('', 'gh: Could not resolve to a PullRequest with the number of ' + v.k + '.');
  console.log(JSON.stringify({ data: { repository: { pullRequest: { headRefOid: s.head, all: { nodes: s.commits.map((oid) => ({ commit: { oid } })) },
    head: { nodes: [{ commit: { statusCheckRollup: { contexts: { totalCount: s.total ?? s.checks.length, nodes: s.checks } } } }] } } } } }));
} else {
  const post = args[0] === '-X' && args[1] === 'POST', m = /^repos\\/example\\/shop\\/actions\\/(jobs|runs)\\/(\\d+)(.*)$/.exec(args.at(-1)); if (!m) gone();
  const [, kind, id, rest] = m;
  if (post) {
    fs.appendFileSync(__dirname + '/log', kind + '/' + id + rest + '\\n');
    if (s.fail === 'refuse' || s.refuse === id) die('{"message":"This workflow is already running","status":"403"}', 'gh: This workflow is already running (HTTP 403)');
    if (s.fail === 'gateway') die('', 'gh: HTTP 502');
    s.runs[kind === 'runs' ? id : s.jobs[id].run_id] += 1; fs.writeFileSync(file, JSON.stringify(s));
    if (s.fail === 'lost') die('', 'gh: HTTP 502'); console.log('{}');
  } else if (kind === 'runs') s.runs[id] ? console.log(JSON.stringify({ run_attempt: s.runs[id] })) : gone();
  else if (!rest) s.jobs[id] ? console.log(JSON.stringify(s.jobs[id])) : gone();
  else { const at = /^(?:\\/steps\\/(\\d+))?\\/logs$/.exec(rest), text = at && s.logs[at[1] ? id + '/' + at[1] : id]; if (text === undefined || text === null) gone(); if (text === 'HUGE') { process.stdout.write('✖'.repeat(17 * 1024 * 1024 / 3)); } else process.stdout.write(text); }
}`;
const actions = (name, job, run, conclusion, more = {}) => ({ name, databaseId: job, status: conclusion ? 'COMPLETED' : 'IN_PROGRESS', conclusion, detailsUrl: `https://github.com/example/shop/actions/runs/${run}/job/${job}`,
  startedAt: '2026-12-01T10:00:00Z', completedAt: conclusion ? '2026-12-01T10:01:12Z' : null, checkSuite: { app: { slug: 'github-actions' }, workflowRun: { databaseId: run } }, ...more });
const job = (id, run, conclusion, steps = [], head = HEAD) => ({ id, run_id: run, head_sha: head, status: conclusion ? 'completed' : 'in_progress', conclusion, steps: steps.map(([name, c], i) => ({ number: i + 1, name, conclusion: c })) });
const T = '2026-12-01T10:00:01.1234567Z ';
const STEP = `\ufeff${T}##[group]Run pnpm test\n${T}\x1b[36;1mpnpm test\x1b[0m\n${T}##[endgroup]\n${T}<img src=x onerror="window.ran=1">\n${T}✖ cart rounds once\n${T}##[error]Process completed with exit code 1.\n`;
const state = () => ({ head: HEAD, commits: [OLD, HEAD], runs: { 7: 1, 8: 1, 9: 1 },
  checks: [actions('Unit', 71, 7, 'FAILURE'), actions('Build', 72, 7, 'SUCCESS'), actions('Slow', 81, 8, null), actions('Lint', 91, 9, 'TIMED_OUT'),
    actions('Scan', 95, 9, 'FAILURE', { checkSuite: { app: { slug: 'other-app' }, workflowRun: null } }), { context: 'deploy', state: 'FAILURE', targetUrl: 'javascript:alert(1)' }],
  jobs: { 71: job(71, 7, 'failure', [['Set up', 'success'], ['Tests', 'failure'], ['Upload', 'success']]), 72: job(72, 7, 'success', [['Set up', 'success']]), 81: job(81, 8, null), 91: job(91, 9, 'timed_out'),
    60: job(60, 6, 'failure', [], OLD), 50: job(50, 5, 'failure', [], 'c'.repeat(40)), 72000: job(72000, 7, 'skipped') },
  logs: { '71/2': STEP, 71: `${T}first\n${STEP}`, 72: `${T}built\n`, 60: 'old\n', 50: 'not yours\n' } });

async function setup(t) {
  const bin = await mkdtemp(path.join(tmpdir(), 'p9-pr-checks-')), file = path.join(bin, 'state.json'), before = process.env.PATH;
  t.after(() => { process.env.PATH = before; return rm(bin, { recursive: true, force: true }); });
  await writeFile(path.join(bin, 'gh'), GH, { mode: 0o755 }); await writeFile(path.join(bin, 'log'), ''); await writeFile(file, JSON.stringify(state()));
  process.env.PATH = bin + path.delimiter + before;
  const w = { repo: REPO }, checks = createPrChecks({ linkedRepo: (id) => id === 'c' ? w.repo : id === 'none' ? null : undefined });
  return { w, read: (n = '13', id = 'c') => checks.read(id, n), log: (j, whole = false, n = '13') => checks.log('c', n, String(j), whole), act: (body, n = '13') => checks.act('c', n, { repo: REPO, head: HEAD, ...body }),
    wrote: async () => (await readFile(path.join(bin, 'log'), 'utf8')).split('\n').filter(Boolean),
    set: async (f) => { const s = JSON.parse(await readFile(file, 'utf8')); f(s); await writeFile(file, JSON.stringify(s)); } };
}

test('the desktop reads the list and a log with GET and runs again with POST', () => {
  const { githubChecks } = chatRoutes([]), id = randomUUID(), act = { act: 'again', job: 71 }, at = `/chat/${id}/github/13/checks`;
  assert.deepEqual(githubChecks({ id, number: 13 }), ['GET', at, undefined]);
  assert.deepEqual(githubChecks({ id, number: 13, job: 71 }), ['GET', at + '?job=71', undefined]);
  assert.deepEqual(githubChecks({ id, number: 13, job: 71, whole: true }), ['GET', at + '?job=71&whole=1', undefined]);
  assert.deepEqual(githubChecks({ id, number: 13, act }), ['POST', at, act]);
  for (const bad of [{ act: [] }, { act, job: 71 }, { job: '71' }, { job: 0 }, { whole: true }, { job: 71, whole: 1 }, { number: '1/x' }, { id: 'x' }, { extra: 1 }]) assert.equal(githubChecks({ id, number: 13, ...bad }), false, JSON.stringify(bad));
});

test('the read names each check, and only a GitHub Actions one has a job', { skip }, async (t) => {
  const odd = await setup(t);
  await odd.set((x) => { x.checks = [actions('Re\u202eport\x1b[31m', 74, 7, 'FAILURE', { detailsUrl: 'https://github.com/example/shop/runs/74' })]; });
  assert.deepEqual((await odd.read()).checks.map((c) => [c.name, c.job ?? null, c.url]), [['Report', null, 'https://github.com/example/shop/runs/74']], 'a report an action posted keeps its link');
  const s = await setup(t), r = await s.read();
  assert.deepEqual([r.status, r.repo, r.head, r.missing], [200, REPO, HEAD, 0]);
  assert.deepEqual(r.checks.map((c) => [c.name, c.state, c.seconds, c.job ?? null, c.run ?? null]), [['Unit', 'FAILURE', 72, 71, 7], ['Build', 'SUCCESS', 72, 72, 7], ['Slow', 'IN_PROGRESS', null, 81, 8], ['Lint', 'TIMED_OUT', 72, 91, 9], ['Scan', 'FAILURE', 72, null, null], ['deploy', 'FAILURE', null, null, null]]);
  assert.equal(r.checks[5].url, null, 'only an https address');
  await s.set((x) => { x.total = 130; }); assert.equal((await s.read()).missing, 124);
  assert.deepEqual([(await s.read('99')).error, (await s.read('0')).error, (await s.read('13', 'none')).error, (await s.read('13', 'x')).status], ['github-reference-unavailable', 'bad-pr', 'github-not-linked', 404]);
});

test('a log is plain text: no colour codes, times or marks, its errors found, and what was left out said', () => {
  assert.deepEqual(plain(STEP), { text: 'Run pnpm test\npnpm test\n<img src=x onerror="window.ran=1">\n✖ cart rounds once\nError: Process completed with exit code 1.', errors: [3, 4], left: 0 });
  assert.equal(plain('a\x1b]8;;https://x.test\x07link\x1b]8;;\x07 \u202eb\x00\x1b[2Kc\td').text, 'alink bc\td');
  assert.deepEqual(plain('1 error found nowhere\nsrc/a.ts(1,2): error TS2304: x\nTypeError: y\nnot ok 3 - z\nno errors\nError: v\n    [cause]: Error: w\nMyError\n').errors, [1, 2, 3, 5, 6]);
  assert.equal(plain('a\u200e\u200f\u061cb\x1b(Bc\n\x1b]0;never ended\nd').text, 'abc\n\nd');
  const long = Array.from({ length: 5000 }, (_, i) => `${T}line ${i}`).join('\n'), step = plain(long);
  assert.deepEqual([step.left, step.text.split('\n').length, step.text.split('\n')[0], plain(long, true).left], [3000, 2000, 'line 3000', 0]);
  assert.ok(plain('x'.repeat(9000)).text.length < 2100);
  const huge = plain(Array.from({ length: 3000 }, () => 'y'.repeat(1999)).join('\n'), true);
  assert.deepEqual([huge.left, huge.text.length <= 2_000_000], [2000, true]);
  const bad = plain('✖\n'.repeat(400_000), true); assert.deepEqual([bad.left, bad.errors.length, bad.errors[0]], [350_000, 500, 0], 'marks stop at 500');
  const wide = plain('Error: first\n' + 'x'.repeat(5e6) + '\n\nlast'); assert.deepEqual([wide.text.split('\n').map((l) => l.slice(0, 12)), wide.errors, wide.left], [['Error: first', 'xxxxxxxxxxxx', '', 'last'], [0], 0], 'one enormous line hides none before it');
  assert.deepEqual([plain('').text, plain('\na').text, plain('a').text], ['', '\na', 'a']);
  for (const odd of ['\r', '\n', 'a\r', 'a\n', '✖\n', '\x1b[', '\x1b]', 'x', ' ']) for (const whole of [true, false]) {
    const start = performance.now(); plain('a' + odd.repeat(16e6 / odd.length) + 'b', whole); const ms = performance.now() - start;
    assert.ok(ms < 2000, `${JSON.stringify(odd)} took ${Math.round(ms)} ms`);
  }
});

test('a very long word in GitHub\'s answer is read at once, and an address in it still loses its user, query and fragment', () => {
  const long = 'x'.repeat(4_000_000), start = performance.now();
  assert.equal(urlLabel(`${long} ${long}://me:key@example.test/a?b=c#d`), `${long} ${long}://example.test/a`);
  assert.ok(performance.now() - start < 2000);
  for (const [from, to] of [['https://me:key@example.test/a?b#c', 'https://example.test/a'], ['1https://key@example.test', '1https://example.test'], ['url=git+ssh://git@example.test:22/a/b.git', 'url=git+ssh://example.test:22/a/b.git'],
    ['HTTP://a@b@example.test#x next https://example.test/a@b?c', 'HTTP://example.test next https://example.test/a@b'], ['1://me@example.test?x', '1://me@example.test?x'], ['1://x/https://me:key@example.test/a', '1://x/https://example.test/a'], ['a: //me@x?y', 'a: //me@x?y']]) assert.equal(urlLabel(from), to);
});

test('a failed check opens at its failed step, all of it on request; running, skipped, expired and too long each say so', { skip }, async (t) => {
  const s = await setup(t), step = await s.log(71);
  assert.deepEqual([step.status, step.job, step.step, step.errors, step.left], [200, 71, 'Tests', [3, 4], 0]);
  const whole = await s.log(71, true); assert.deepEqual([whole.step, whole.text.split('\n')[0]], [null, 'first']);
  assert.deepEqual([(await s.log(72)).text, (await s.log(72)).step], ['built', null]);
  await s.set((x) => { delete x.logs['71/2']; }); assert.deepEqual([(await s.log(71)).step, (await s.log(71)).text.split('\n')[0]], [null, 'first'], 'a step without its own log: the whole one');
  assert.equal((await s.log(60)).text, 'old', 'an earlier commit of this pull request');
  await s.set((x) => { x.logs[72] = 'HUGE'; });
  for (const [j, error] of [[81, 'check-running'], [72000, 'not-in-this-one'], [91, 'log-gone'], [72, 'log-too-long'], [50, 'not-in-this-one'], [4, 'check-gone'], ['1/x', 'request-refused']]) {
    if (j === 72000) await s.set((x) => { x.jobs[72000].head_sha = 'd'.repeat(40); });
    assert.equal((await s.log(j)).error, error, String(j));
  }
  await s.set((x) => { x.jobs[72000].head_sha = HEAD; }); assert.equal((await s.log(72000)).error, 'check-skipped');
});

test('Run again starts that job once, Run all failed each failed run once, and nothing else', { skip }, async (t) => {
  const s = await setup(t);
  const two = await Promise.all([s.act({ act: 'again', job: 71 }), s.act({ act: 'again', job: 71 })]);
  assert.deepEqual(two.map((r) => r.error ?? 'ok').sort(), ['busy', 'ok']);
  assert.deepEqual(await s.wrote(), ['jobs/71/rerun']);
  await s.set((x) => { x.checks.push(actions('Types', 73, 7, 'CANCELLED')); });
  assert.deepEqual(await s.act({ act: 'again-failed' }), { status: 200, ok: true, started: [71, 73, 91], refused: [] });
  assert.deepEqual((await s.wrote()).slice(1), ['runs/7/rerun-failed-jobs', 'runs/9/rerun-failed-jobs']);
  await s.set((x) => { x.refuse = '9'; });
  assert.deepEqual(await s.act({ act: 'again-failed' }), { status: 200, ok: true, started: [71, 73], refused: [{ names: ['Lint'], error: 'github-refused', output: 'This workflow is already running' }] });
});

test('a push, another repository, a check that did not fail or is not here, and a bad request start nothing', { skip }, async (t) => {
  const s = await setup(t), no = async (body, error, ...a) => assert.equal((await s.act(body, ...a)).error, error, JSON.stringify(body));
  for (const j of [72, 81, 60, 50, 95]) await no({ act: 'again', job: j }, 'check-not-failed');
  await no({ act: 'again', job: 71, repo: 'example/other' }, 'github-link-changed'); await no({ act: 'again', job: 71 }, 'github-reference-unavailable', '14');
  for (const bad of [{ act: 'cancel' }, { act: 'again' }, { act: 'again', job: '71' }, { act: 'again', job: 71, head: undefined }]) await no(bad, 'request-refused');
  await s.set((x) => { x.head = 'e'.repeat(40); }); await no({ act: 'again', job: 71 }, 'pr-moved'); await no({ act: 'again-failed' }, 'pr-moved');
  await s.set((x) => { x.head = HEAD; x.checks = [x.checks[1]]; }); await no({ act: 'again-failed' }, 'check-not-failed');
  s.w.repo = 'example/moved'; await no({ act: 'again', job: 71 }, 'github-reference-unavailable');
  assert.deepEqual(await s.wrote(), []);
});

test('a refusal is GitHub\'s own words; an answer that never came is looked up', { skip }, async (t) => {
  const s = await setup(t), again = () => s.act({ act: 'again', job: 71 });
  await s.set((x) => { x.fail = 'refuse'; }); assert.deepEqual(await again(), { status: 409, error: 'github-refused', output: 'This workflow is already running' });
  assert.equal((await s.act({ act: 'again-failed' })).error, 'github-refused');
  await s.set((x) => { x.fail = 'gateway'; x.refuse = '7'; }); assert.equal((await s.act({ act: 'again-failed' })).error, 'again-unknown', 'one refused, one unknown');
  await s.set((x) => { delete x.refuse; });
  await s.set((x) => { x.fail = 'lost'; }); assert.deepEqual(await again(), { status: 200, ok: true });
  await s.set((x) => { x.fail = 'gateway'; }); assert.equal((await again()).error, 'again-unknown');
});
