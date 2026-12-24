// Which files are ticked Viewed, that tick, and the open CodeQL notes (SECURITY.md § Pull request files) against a stand-in GitHub.
import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createPrFiles } from '../apps/server/pr-files.mjs';
import { chatRoutes } from '../apps/desktop/chat-routes.mjs';

const REPO = 'example/shop', HEAD = 'a'.repeat(40), OLD = 'b'.repeat(40), MERGE = 'c'.repeat(40), skip = process.platform === 'win32' && 'the stand-in gh is a script';
// state.json: { head, files: [[path, state]], alerts, runs, main: the default branch's runs, parents: { sha: [sha] }, down: 'HTTP words' for code scanning, fail, push }.
// Every tick is logged. fail: 'refuse', 'lost' or 'undo' (an untick only). push: the head a page or a tick leaves behind.
const GH = `#!/usr/bin/env node
const fs = require('node:fs'), file = __dirname + '/state.json', s = JSON.parse(fs.readFileSync(file, 'utf8')), args = process.argv.slice(2);
const die = (out, err) => { if (out) fs.writeSync(1, out); fs.writeSync(2, err); process.exit(1); };
if (args.splice(0, 3).join(' ') !== 'api --hostname github.com') die('', 'unknown');
const save = () => fs.writeFileSync(file, JSON.stringify(s));
if (args[0] === 'graphql') {
  const { query, variables: v } = JSON.parse(fs.readFileSync(0, 'utf8')), field = /(un)?markFileAsViewed/.exec(query);
  if (field) {
    fs.appendFileSync(__dirname + '/log', field[0] + ' ' + v.i + ' ' + v.p + '\\n');
    if (s.fail === 'refuse') die('{"errors":[{"type":"NOT_FOUND","message":"Could not find that file"}]}', 'gh: Could not find that file');
    if (s.fail === 'undo' && field[1]) die('', 'gh: HTTP 502');
    if (s.push) { s.head = s.push; save(); }
    if (s.fail === 'lost') die('', 'gh: HTTP 502');
    console.log(JSON.stringify({ data: { [field[0]]: { pullRequest: { headRefOid: s.head } } } }));
  } else {
    if (v.o + '/' + v.n !== 'example/shop' || v.k !== 13) die('', 'gh: Could not resolve to a PullRequest with the number of ' + v.k + '.');
    const from = Number(v.a ?? 0), nodes = s.files.slice(from, from + 100).map(([path, viewerViewedState]) => ({ path, viewerViewedState }));
    console.log(JSON.stringify({ data: { repository: { defaultBranchRef: { name: 'main' }, pullRequest: { id: 'PR_13', headRefOid: s.head, ...(/files\\(/.test(query) && { files: { totalCount: s.files.length, pageInfo: { hasNextPage: from + 100 < s.files.length, endCursor: String(from + 100) }, nodes } }) } } } }));
    if (s.push && /files\\(/.test(query)) { s.head = s.push; save(); }
  }
} else {
  const commit = /^repos\\/example\\/shop\\/commits\\/(\\w+)$/.exec(args.at(-1)), scan = /^repos\\/example\\/shop\\/code-scanning\\/(alerts|analyses)\\?tool_name=CodeQL&pr=13&per_page=100(&state=open)?$/.exec(args.at(-1));
  if (args.at(-1) === 'repos/example/shop/code-scanning/analyses?tool_name=CodeQL&ref=refs%2Fheads%2Fmain&per_page=100') { if (s.mainDown) die('', 'gh: ' + s.mainDown); console.log(JSON.stringify(s.main)); }
  else if (commit) console.log(JSON.stringify({ parents: (s.parents[commit[1]] ?? []).map((sha) => ({ sha })) }));
  else if (!scan || (scan[1] === 'alerts') !== !!scan[2]) die('{"message":"Not Found"}', 'gh: Not Found (HTTP 404)');
  else if (s.down) die('{"message":"no"}', 'gh: ' + s.down);
  else console.log(JSON.stringify(scan[1] === 'alerts' ? s.alerts : s.runs));
}`;
const alert = (number, more = {}, rule = {}) => ({ number, html_url: `https://github.com/example/shop/security/code-scanning/${number}`, rule: { id: 'js/x', description: 'Unsafe <b>path</b>', severity: 'error', security_severity_level: 'high', ...rule },
  most_recent_instance: { commit_sha: HEAD, message: { text: 'This path depends on a user-provided value.\nThis path depends on a user-provided value.' }, location: { path: 'cart.mjs', start_line: 12 }, ...more } });
const run = (category, commit_sha = HEAD, error = '') => ({ category, commit_sha, error, tool: { name: 'CodeQL' } });
const state = () => ({ head: HEAD, files: [['cart.mjs', 'VIEWED'], ['café.mjs', 'DISMISSED'], ['price.mjs', 'UNVIEWED']], alerts: [], runs: [run('/language:js'), run('/language:actions')], main: [], parents: {} });

async function setup(t) {
  const bin = await mkdtemp(path.join(tmpdir(), 'p9-pr-files-')), file = path.join(bin, 'state.json'), before = process.env.PATH;
  t.after(() => { process.env.PATH = before; return rm(bin, { recursive: true, force: true }); });
  await writeFile(path.join(bin, 'gh'), GH, { mode: 0o755 }); await writeFile(path.join(bin, 'log'), ''); await writeFile(file, JSON.stringify(state()));
  process.env.PATH = bin + path.delimiter + before;
  const w = { repo: REPO }, pr = createPrFiles({ linkedRepo: (id) => id === 'c' ? w.repo : id === 'none' ? null : undefined });
  return { w, files: (n = '13', id = 'c') => pr.files(id, n), notes: (n = '13') => pr.notes('c', n), act: (body, n = '13') => pr.act('c', n, { act: 'viewed', path: 'cart.mjs', on: true, repo: REPO, head: HEAD, ...body }),
    wrote: async () => (await readFile(path.join(bin, 'log'), 'utf8')).split('\n').filter(Boolean),
    set: async (f) => { const s = JSON.parse(await readFile(file, 'utf8')); f(s); await writeFile(file, JSON.stringify(s)); } };
}

test('the desktop reads the ticks and the notes with GET and ticks with POST', () => {
  const { githubFiles } = chatRoutes([]), id = randomUUID(), act = { act: 'viewed', path: 'a', on: true }, at = `/chat/${id}/github/13/files`;
  assert.deepEqual(githubFiles({ id, number: 13 }), ['GET', at, undefined]);
  assert.deepEqual(githubFiles({ id, number: 13, notes: true }), ['GET', at + '?notes=1', undefined]);
  assert.deepEqual(githubFiles({ id, number: 13, act }), ['POST', at, act]);
  for (const bad of [{ act: [] }, { act, notes: true }, { notes: 1 }, { notes: false }, { number: '1/x' }, { number: 0 }, { id: 'x' }, { extra: 1 }]) assert.equal(githubFiles({ id, number: 13, ...bad }), false, JSON.stringify(bad));
});

test('the read gives every file\'s own state, over more than one page, and says when a push came between', { skip }, async (t) => {
  const s = await setup(t);
  assert.deepEqual(await s.files(), { status: 200, repo: REPO, number: 13, head: HEAD, total: 3, files: [{ path: 'cart.mjs', state: 'VIEWED' }, { path: 'café.mjs', state: 'DISMISSED' }, { path: 'price.mjs', state: 'UNVIEWED' }] });
  assert.deepEqual([(await s.files('99')).error, (await s.files('0')).error, (await s.files('2147483648')).error, (await s.files('13', 'none')).error, (await s.files('13', 'x')).status], ['github-reference-unavailable', 'bad-pr', 'bad-pr', 'github-not-linked', 404]);
  await s.set((x) => { x.files = Array.from({ length: 250 }, (_, i) => [`f${i}`, i === 249 ? 'VIEWED' : 'UNVIEWED']); });
  const r = await s.files(); assert.deepEqual([r.total, r.files.length, r.files[249]], [250, 250, { path: 'f249', state: 'VIEWED' }]);
  await s.set((x) => { x.push = OLD; }); assert.equal((await s.files()).error, 'pr-moved');
});

test('a tick and an untick go to GitHub for that file, and only for the commit that was shown', { skip }, async (t) => {
  const s = await setup(t), no = async (body, error, ...a) => assert.equal((await s.act(body, ...a)).error, error, JSON.stringify(body));
  for (const bad of [{ act: 'approve' }, { on: 1 }, { on: undefined }, { path: '' }, { path: 'x'.repeat(4097) }, { path: 7 }, { head: undefined }, { repo: undefined }]) await no(bad, 'request-refused');
  await no({ repo: 'example/other' }, 'github-link-changed'); await no({}, 'github-reference-unavailable', '14'); await no({ head: OLD }, 'pr-moved');
  assert.deepEqual(await s.wrote(), []);
  assert.deepEqual([await s.act({ path: 'café.mjs' }), await s.act({ on: false })], [{ status: 200, ok: true }, { status: 200, ok: true }]);
  assert.deepEqual(await s.wrote(), ['markFileAsViewed PR_13 café.mjs', 'unmarkFileAsViewed PR_13 cart.mjs']);
});

test('a tick that met a push is taken back, one with no answer too; if that fails, the answer says so', { skip }, async (t) => {
  const s = await setup(t), on = 'markFileAsViewed PR_13 cart.mjs', off = 'unmarkFileAsViewed PR_13 cart.mjs', moved = { status: 409, error: 'pr-moved' };
  const pushed = async (fail, body) => { const before = (await s.wrote()).length; await s.set((x) => Object.assign(x, { head: HEAD, push: OLD, fail })); const r = await s.act(body); return [r, (await s.wrote()).slice(before)]; };
  assert.deepEqual(await pushed(null), [moved, [on, off]]);
  assert.deepEqual(await pushed('undo'), [{ ...moved, left: true }, [on, off]]);
  assert.deepEqual(await pushed('lost'), [{ ...moved, left: true }, [on, off]], 'no answer to either');
  assert.deepEqual(await pushed(null, { on: false }), [moved, [off]], 'an untick has nothing to take back');
});

test('a refused tick is GitHub\'s own words; one whose answer never came says it is not known', { skip }, async (t) => {
  const s = await setup(t);
  await s.set((x) => { x.fail = 'refuse'; }); const r = await s.act(); assert.deepEqual([r.status, r.error], [409, 'github-refused']); assert.match(r.output, /Could not find that file/);
  await s.set((x) => { x.fail = 'lost'; }); assert.equal((await s.act()).error, 'viewed-unknown');
});

test('a note has its level, words once, file and line; anything odd in it is left out', { skip }, async (t) => {
  const s = await setup(t);
  await s.set((x) => { x.alerts = [alert(4), alert(5, { location: { path: 'b.mjs' }, message: {} }, { security_severity_level: null, severity: 'warning' }), { ...alert(6, {}, { security_severity_level: 'odd' }), html_url: 'javascript:alert(1)' }]; });
  const r = await s.notes();
  assert.deepEqual([r.status, r.checked, r.head, r.more], [200, 'now', HEAD, false]);
  assert.deepEqual(r.notes[0], { number: 4, level: 'high', title: 'Unsafe <b>path</b>', text: 'This path depends on a user-provided value.', path: 'cart.mjs', line: 12, url: 'https://github.com/example/shop/security/code-scanning/4' });
  assert.deepEqual([r.notes[1].level, r.notes[1].line, r.notes[1].text, r.notes[2].level, r.notes[2].url], ['warning', null, '', 'note', null]);
});

test('an empty list counts as none only once every language was read at the newest commit', { skip }, async (t) => {
  const s = await setup(t), checked = async (runs, parents = {}) => { await s.set((x) => Object.assign(x, { runs, parents })); return (await s.notes()).checked; };
  assert.equal(await checked([run('js'), run('actions')]), 'now');
  assert.equal(await checked([]), 'never');
  assert.equal(await checked([run('js'), run('js', OLD), run('actions', OLD)]), 'older', 'one language is still on the earlier commit');
  assert.equal(await checked([run('js', HEAD, 'out of memory')]), 'older', 'a run that failed read nothing');
  assert.equal(await checked([run('js', MERGE)], { [MERGE]: [OLD, HEAD] }), 'now', 'GitHub\'s test merge of this very commit');
  assert.equal(await checked([run('js', MERGE)], { [MERGE]: [OLD, OLD] }), 'older');
  assert.equal(await checked([run('js', MERGE)], { [MERGE]: [HEAD] }), 'older', 'a commit after it is not a merge of it');
  // A pull request's first commit: a language still to come is known only from the default branch.
  const main = async (list, runs) => { await s.set((x) => { x.main = list; }); return checked(runs); };
  assert.equal(await main([run('js', OLD), run('actions', OLD)], [run('js')]), 'older', 'actions has not reported yet');
  assert.equal(await main([run('js', OLD), run('actions', OLD)], [run('js'), run('actions')]), 'now');
  assert.equal(await main([run('js', OLD), run('js', MERGE), run('actions', MERGE)], [run('js')]), 'older', 'the default branch\'s newest commit is half read too');
  assert.equal(await main([...['1', '2', '3'].map((c) => run('js', c.repeat(40))), run('ruby', '4'.repeat(40))], [run('js')]), 'now', 'a language since dropped is not waited for');
  await s.set((x) => { x.mainDown = 'HTTP 502'; }); assert.match((await s.notes()).error, /^gh-/, 'the default branch could not be read: not known, so never none');
});

test('not set up, no access and a rate limit are told apart, and none reads as no notes', { skip }, async (t) => {
  const s = await setup(t), why = async (down) => { await s.set((x) => { x.down = down; }); const r = await s.notes(); assert.equal(r.notes, undefined); return r.error; };
  assert.equal(await why('Advanced Security must be enabled for this repository to use code scanning. (HTTP 403)'), 'no-code-scanning');
  assert.equal(await why('no analysis found (HTTP 404)'), 'no-code-scanning');
  assert.notEqual(await why('API rate limit exceeded (HTTP 403)'), 'no-code-scanning');
  assert.match(await why('HTTP 502'), /^gh-/);
  assert.equal((await s.notes('99')).error, 'github-reference-unavailable');
});
