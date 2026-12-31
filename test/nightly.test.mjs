// The scheduled nightly's decisions: whether to cut, which version, and which update lines it carries.
import test from 'node:test';
import assert from 'node:assert/strict';
import { appendFile, copyFile, mkdir, mkdtemp, readdir, rm, writeFile, readFile, chmod } from 'node:fs/promises';
import os from 'node:os';
import { createHash } from 'node:crypto';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { nextNightly, fullRun, FULL_TITLE, parseTags, nightlyNotes, notesOr, whatsNewSource, releaseBody, macNote, docsOnly, parseLog, pickCommit, checkDraft, draftFiles, publishCheck, newestRelease, newestBelow } from '../scripts/nightly.mjs';
import { updateFiles } from '../scripts/merge-latest.mjs';
import { candidateVersion, buildVersion } from '../scripts/candidate-version.mjs';
import { pathToFileURL } from 'node:url';
import { noteLines } from '../apps/desktop/updater.mjs';
import { root } from './helpers.mjs';

const head = 'a'.repeat(40), old = 'b'.repeat(40), green = { headSha: head, conclusion: 'success' };
// main's last scheduled full Tests run: it tests an older commit than head.
const full = { headSha: old, conclusion: 'success' };
const lsRemote = [
  `${'1'.repeat(40)}\trefs/tags/v0.1.9-beta.21`, `${old}\trefs/tags/v0.1.9-beta.21^{}`,
  `${'2'.repeat(40)}\trefs/tags/v0.1.9-beta.22`, `${head}\trefs/tags/v0.1.9-beta.22^{}`,
  `${'3'.repeat(40)}\trefs/tags/v0.1.9-beta.9`, `${'4'.repeat(40)}\trefs/tags/v0.1.8`, `${'5'.repeat(40)}\trefs/tags/v0.1.9-beta.x`,
].join('\n');
const tags = parseTags(lsRemote);
const run = promisify(execFile);

test('next version is the highest beta tag plus one, drafts included', () => {
  assert.equal(tags.get('v0.1.9-beta.22'), head, 'an annotated tag resolves to its commit');
  // beta.22 is a draft from a failed run (not released): its number is skipped, and main is not "unchanged" against it.
  assert.deepEqual(nextNightly({ version: '0.1.9-beta.20', head, tests: green, full, tags, released: ['v0.1.9-beta.21', 'v0.1.8'], compare: 'ahead' }),
    { version: '0.1.9-beta.23', tag: 'v0.1.9-beta.23', last: 'v0.1.9-beta.21' });
  // The last tag is a version commit on top of main's commit (nightly.yaml), so its sha is never head: the
  // workflow compares from its main commit, and identical means main is unchanged, not a new nightly.
  assert.match(nextNightly({ version: '0.1.9-beta.20', head, tests: green, full, tags, released: ['v0.1.9-beta.21'], compare: 'identical' }).stop,
    /^main is unchanged since v0\.1\.9-beta\.21/);
  // Never below package.json's own number, and the first nightly of a version starts at 1.
  // A draft has no tag until it is published: its number is taken all the same.
  assert.equal(nextNightly({ version: '0.1.9-beta.20', head, tests: green, full, tags, released: [], drafts: ['v0.1.9-beta.23'] }).version, '0.1.9-beta.24');
  assert.equal(nextNightly({ version: '0.1.9-beta.30', head, tests: green, full, tags, released: [] }).version, '0.1.9-beta.31');
  assert.deepEqual(nextNightly({ version: '0.2.0', head, tests: green, full, tags, released: ['v0.1.9-beta.22'] }),
    { version: '0.2.0-beta.1', tag: 'v0.2.0-beta.1', last: null });
});

test('refuses when main is red, its head is untested or still testing, or main is unchanged since the last nightly', async () => {
  const at = (tests, docs = false, ran = full) => nextNightly({ version: '0.1.9-beta.22', head, tests, docs, full: ran, tags, released: ['v0.1.9-beta.21'], compare: 'ahead' });
  assert.match(at({ headSha: head, conclusion: 'failure' }).stop, /not green: Tests failure/);
  assert.match(at({ headSha: head, conclusion: 'cancelled' }).stop, /not green/);
  assert.match(at({ headSha: head, status: 'in_progress', conclusion: '' }).stop, /still in_progress after an hour/);
  assert.match(at(null).stop, /no Tests push run for main's newest code .* appeared within the hour/);
  assert.deepEqual(at(null, true), { stop: 'only Markdown changed since v0.1.9-beta.21: the next code merge cuts' });
  // Markdown merged on top of code: the code's own Tests decide, and the build is still of main's head.
  const under = tests => nextNightly({ version: '0.1.9-beta.22', head, code: old, tests, full, tags, released: ['v0.1.9-beta.21'], compare: 'ahead' });
  assert.equal(under({ headSha: old, conclusion: 'success' }).tag, 'v0.1.9-beta.23');
  assert.deepEqual(under({ headSha: old, conclusion: 'failure' }), { stop: `main is not green: Tests failure on ${old}`, missed: true });
  assert.throws(() => under(green), /not for main's newest code/);
  // A push run has no editor host, so it skips the Dev Focus tests: main's last scheduled full run must be green too.
  assert.match(at(green, false, { headSha: old, conclusion: 'failure' }).stop, new RegExp(`last full Tests run is not green: failure on ${old}`));
  assert.match(at(green, false, null).stop, /no finished full Tests run/);
  assert.throws(() => at({ headSha: old, conclusion: 'success' }), /not for main's newest code/);
  // The full run: the newest scheduled one or a full run by hand; a push run or a dispatch naming files is not one.
  const runs = (...list) => list.map(([event, displayTitle, conclusion]) => ({ headSha: old, event, displayTitle, conclusion }));
  assert.equal(fullRun(runs(['push', 'x', 'success'], ['workflow_dispatch', 'Tests', 'success'], ['workflow_dispatch', FULL_TITLE, 'success'], ['schedule', 'Tests', 'failure'])).conclusion, 'success', 'a full run by hand after a red scheduled one counts');
  assert.equal(fullRun(runs(['push', 'x', 'success'], ['schedule', 'Tests', 'failure'], ['workflow_dispatch', FULL_TITLE, 'success'])).conclusion, 'failure', 'the newest full run decides');
  assert.equal(fullRun(runs(['push', FULL_TITLE, 'success'], ['workflow_dispatch', 'Tests', 'success'])), null);
  // test.yaml names that run by hand with the same words, or it would never count.
  assert.ok((await readFile(path.join(root, '.github/workflows/test.yaml'), 'utf8')).includes(`'${FULL_TITLE}'`), 'test.yaml run-name says ' + FULL_TITLE);
  assert.match(nextNightly({ version: '0.1.9-beta.22', head, tests: green, full, tags, released: ['v0.1.9-beta.21', 'v0.1.9-beta.22'] }).stop,
    /unchanged since v0\.1\.9-beta\.22/);
  assert.throws(() => nextNightly({ version: '0.1.9-beta.22', head: 'main', tests: green, full, tags, released: [] }), /bad-input/);
});

test('the gate step fails when main\'s Tests or its version keep new code back, and ends green when there is nothing to build', async () => {
  // The workflow's own lines, from the decision to the end of the step, with the facts the lines above them read.
  const yaml = await readFile(path.join(root, '.github/workflows/nightly.yaml'), 'utf8');
  const [block] = runBlocks(yaml, 'nightly.mjs next ');
  const end = 'picked() { sed -n "s/^$1=//p" "$RUNNER_TEMP/pick"; }\n' + block.slice(block.indexOf('node scripts/nightly.mjs next ')).replaceAll('out.txt', '"$DIR/out.txt"');
  const core = JSON.parse(await readFile(path.join(root, 'package.json'), 'utf8')).version.replace(/-.*$/, '');
  const ran = conclusion => JSON.stringify([{ headSha: old, conclusion, event: 'schedule' }]);
  const go = async (tests, { docs = 'false', compare = 'ahead', full = ran('success'), tags = '', stable = false } = {}) => {
    const dir = await mkdtemp(path.join(os.tmpdir(), 'nightly-gate-'));
    try {
      await writeFile(path.join(dir, 'under'), `${head}\n${old}\n`);
      await writeFile(path.join(dir, 'pick'), `code=${head}\ntests=${JSON.stringify(tests[0] ?? null)}\ndocs=${docs}\n`);
      const { code = 0, stdout } = await run('bash', ['-ec', end], { cwd: root, env: { ...process.env, DIR: dir, GITHUB_OUTPUT: path.join(dir, 'output'), GITHUB_ENV: path.join(dir, 'env'),
        RUNNER_TEMP: dir, head, left: '[]', base: old, tags, releases: JSON.stringify([`v${core}-beta.21`, ...(stable ? [`v${core}`] : [])].map(tagName => ({ tagName, isDraft: false }))), compare, full, last: `v${core}-beta.21` } }).catch(error => error);
      return [code, /^::(\w+)::No nightly: /m.exec(stdout)?.[1] ?? null, /^go=(\w+)$/m.exec(await readFile(path.join(dir, 'output'), 'utf8'))?.[1]];
    } finally { await rm(dir, { recursive: true, force: true }); }
  };
  const failed = [1, 'error', 'false'], nothing = [0, 'notice', 'false'];
  assert.deepEqual(await go([]), failed, 'Tests never listed');
  assert.deepEqual(await go([{ headSha: head, status: 'queued', conclusion: '' }]), failed, 'Tests still queued');
  assert.deepEqual(await go([{ ...green, conclusion: 'failure' }]), failed, 'Tests red');
  assert.deepEqual(await go([green], { full: ran('failure') }), failed, 'the last full run red');
  assert.deepEqual(await go([green], { full: '[]' }), failed, 'no full run');
  assert.deepEqual(await go([green], { stable: true }), failed, 'the stable version is out');
  const usedUp = `${old}\trefs/tags/v${core}-beta.9999`;
  assert.deepEqual(await go([green], { tags: usedUp }), failed, 'the beta numbers are used up');
  assert.deepEqual(await go([], { docs: 'true' }), nothing, 'only Markdown');
  assert.deepEqual(await go([green], { compare: 'identical', stable: true }), nothing, 'main unchanged, though the stable version is out');
  assert.deepEqual(await go([green], { compare: 'identical', tags: usedUp }), nothing, 'main unchanged, though the numbers are used up');
  assert.deepEqual(await go([green], { compare: 'behind' }), nothing, 'main not ahead of the last nightly');
  assert.deepEqual(await go([{ ...green, conclusion: 'failure' }], { compare: 'behind' }), nothing, 'main behind the last nightly, though its Tests are red');
  assert.deepEqual(await go([green], { compare: 'identical' }), nothing, 'main unchanged');
  assert.deepEqual(await go([green], { compare: 'identical', full: ran('failure') }), nothing, 'main unchanged, though the full run is red');
  assert.deepEqual(await go([green]), [0, null, 'true'], 'a nightly to build');
  // A failed gate also starts the job that reports a failed nightly.
  assert.match(yaml, /\n {2}failed:\n.*\n {4}if: .*needs\.gate\.result != 'success'/);
});

test('the notes are the lines added since the last nightly; the build carries them under its own version', async () => {
  assert.deepEqual(nightlyNotes(['a', 'b'], ['a', 'b', 'c', 'b2']), ['c', 'b2']);
  assert.deepEqual(nightlyNotes([], ['a']), ['a']);
  const dir = await mkdtemp(path.join(os.tmpdir(), 'p9-nightly-'));
  try {
    const file = path.join(dir, 'whats-new.mjs');
    await writeFile(file, whatsNewSource('0.1.9-beta.23', ['Say "hi" `now` $HOME']));
    const { WHATS_NEW } = await import(pathToFileURL(file).href);
    assert.deepEqual(WHATS_NEW, { version: '0.1.9-beta.23', changes: ['Say "hi" `now` $HOME'] });
    // The command line the workflows run, end to end.
    // It reads package.json's version, so its releases are named for that version, whatever the release is.
    const core = JSON.parse(await readFile(path.join(root, 'package.json'), 'utf8')).version.replace(/-.*$/, '');
    const remote = lsRemote.replaceAll('v0.1.9-', `v${core}-`);
    const before = path.join(dir, 'before.mjs');
    await writeFile(before, whatsNewSource('0.1.9-beta.22', ['Say "hi" `now` $HOME']));
    const { stdout } = await run(process.execPath, ['scripts/nightly.mjs', 'notes', before, path.join(root, 'apps/web/src/whats-new.mjs')], { cwd: root });
    const { WHATS_NEW: coming } = await import(pathToFileURL(path.join(root, 'apps/web/src/whats-new.mjs')).href);
    assert.deepEqual(JSON.parse(stdout), coming.changes);
    const under = `${head}\n${old}\n`, fed = (text, args) => { const child = run(process.execPath, ['scripts/nightly.mjs', ...args], { cwd: root }); child.child.stdin.end(text); return child; };
    const next = await fed(under, ['next', head, head, JSON.stringify(green), 'false', remote, `[{"tagName":"v${core}-beta.22","isDraft":false},{"tagName":"v${core}-beta.40","isDraft":true}]`, 'identical', '[{"headSha":"' + old + '","conclusion":"success","event":"schedule"}]', '[]']);
    assert.match(next.stdout, /^go=false\nstop=main is unchanged/);
    const releases = `[{"tagName":"v${core}-beta.21","isDraft":false},{"tagName":"v${core}-beta.40","isDraft":true}]`;
    const fresh = await fed(under, ['next', head, head, JSON.stringify(green), 'false', remote, releases, 'ahead', '[{"headSha":"' + old + '","conclusion":"success","event":"schedule"}]', '[]']);
    const red = await fed(under, ['next', head, head, JSON.stringify(green), 'false', remote, releases, 'ahead', '[{"headSha":"' + old + '","conclusion":"failure","event":"schedule"}]', '[]']);
    assert.match(red.stdout, /^go=false\nstop=main's last full Tests run is not green/);
    const none = await fed(under, ['next', head, head, JSON.stringify(green), 'false', remote, releases, 'ahead', '[]', '[]']);
    assert.match(none.stdout, /^go=false\nstop=main has no finished full Tests run/);
    assert.equal(fresh.stdout, `go=true\nversion=${core}-beta.41\ntag=v${core}-beta.41\nlast=v${core}-beta.21\n`);
    assert.equal((await run(process.execPath, ['scripts/nightly.mjs', 'last', releases], { cwd: root })).stdout, `v${core}-beta.21\n`);
    assert.equal((await fed(`>${head} one\n\nx.mjs\n`, ['pick', head, '[]'])).stdout, `wait=true\nhead=${head}\ncode=${head}\ntests=null\ndocs=false\nleft=[]\nnames=\n`);
  } finally { await rm(dir, { recursive: true, force: true }); }
  // The popup reads the release body's list items.
  assert.equal(releaseBody(['one', 'two'], head), `- one\n- two\n\nBuilt from ${head} by the nightly.\n`);
  // What a build of an older commit leaves out is named in the release, and never listed as new in the popup.
  const left = Array.from({ length: 22 }, (_, i) => ({ sha: old, subject: `Bump \`@x/y\` (#${i})` })), body = releaseBody(['one', 'two'], head, left);
  assert.match(body, new RegExp(`Built from ${head} by the nightly\\.\\n\\n## Left out\\n\\n.*\\n\\n- \`Bump '@x/y' \\(#0\\)\` \\(bbbbbbbbb\\)\\n`));
  assert.match(body, /\n- and 2 more\n$/);
  assert.deepEqual(noteLines(body), ['one', 'two']);
});

test('with no new whats-new lines the notes are the dispatch\'s lines, else main\'s commit subjects; never empty while main moved', async () => {
  assert.deepEqual(notesOr(['from the list'], 'given', ['subject']), ['from the list']);
  assert.deepEqual(notesOr([], '- one\n\n * two \n', ['subject']), ['one', 'two']);
  assert.deepEqual(notesOr([], Array.from({ length: 12 }, (_, i) => 'line ' + i).join('\n')).length, 8);
  assert.equal(notesOr([], 'x'.repeat(300))[0].length, 200);
  assert.deepEqual(notesOr([], '  \n', ['Revert "Add X (#10)" (#11)', 'Fix: a thing (#12)', 'nightly version commit for v1', 'Merge branch x', 'Update dependency @scope/pkg to v2 (#13)', '']), ['Revert "Add X (#10)" (#11)', 'Fix: a thing (#12)']);
  assert.deepEqual(notesOr([], '', []), []);
  // The CLI the workflow calls: the same list before and now gains no lines, so the 3rd, else the 4th argument decides.
  const list = path.join(root, 'apps/web/src/whats-new.mjs');
  const notes = async (...rest) => JSON.parse((await promisify(execFile)(process.execPath, ['scripts/nightly.mjs', 'notes', list, list, ...rest], { cwd: root })).stdout);
  assert.deepEqual(await notes('', 'A (#1)\nB (#2)'), ['A (#1)', 'B (#2)']);
  assert.deepEqual(await notes('- given', 'A (#1)'), ['given']);
  const yaml = await readFile(path.join(root, '.github/workflows/nightly.yaml'), 'utf8');
  assert.match(yaml, /GIVEN: \$\{\{ steps\.next\.outputs\.left == '\[\]' && inputs\.notes \|\| '' \}\}/, 'the input reaches the step through env, never pasted into the script, and only when nothing is left out');
  assert.match(yaml, /nightly\.mjs notes "\$before" apps\/web\/src\/whats-new\.mjs "\$GIVEN" "\$subjects"/);
});

test('a build version is a candidate with no tag, a nightly beta with its own tag, or the source\'s own for its tag', () => {
  assert.equal(candidateVersion('0.1.9-beta.22', '0.1.9-beta.23', 'v0.1.9-beta.23', true), '0.1.9-beta.23');
  assert.equal(candidateVersion('0.1.9', '0.1.9-beta.1', 'v0.1.9-beta.1', true), '0.1.9-beta.1');
  assert.throws(() => candidateVersion('0.1.9-beta.22', '0.1.9-beta.23', '', true), /nightly-needs-its-tag/);
  assert.throws(() => candidateVersion('0.1.9-beta.22', '0.1.9-beta.23', 'v0.1.9-beta.24', true), /nightly-needs-its-tag/);
  assert.throws(() => candidateVersion('0.1.5', '0.1.5-rc.1', 'v0.1.5-rc.1'), /candidate-attaches-nothing/);
  // By hand, a beta with its tag takes no nightly path: it would build without the nightly's update list.
  assert.throws(() => candidateVersion('0.1.9-beta.22', '0.1.9-beta.23', 'v0.1.9-beta.23'), /not-a-candidate/);
  for (const wanted of ['0.1.8-beta.1', '0.1.9-beta.0', '0.1.9-beta.01', '0.1.9-beta.1 ', 'v0.1.9-beta.1', '0.1.9-beta.10000']) {
    assert.throws(() => candidateVersion('0.1.9-beta.22', wanted, 'v' + wanted, true), /not-a-candidate/, JSON.stringify(wanted));
  }
  // A tag with no version builds the source's own version, and only for that version's tag: a nightly's tag (whose
  // source says an older beta) rebuilt by hand or by a tag push is refused before anything is uploaded.
  assert.equal(buildVersion('0.1.9', '', 'v0.1.9'), '0.1.9');
  assert.equal(buildVersion('0.1.9-beta.22', '', ''), '0.1.9-beta.22');
  assert.throws(() => buildVersion('0.1.9-beta.22', '', 'v0.1.9-beta.23'), /tag-is-not-this-source/);
  assert.throws(() => buildVersion('0.1.9-beta.22', '', 'v0.1.9-beta.23', true), /nightly-needs-its-version/);
});

test('one bound on the beta number: the last one the allocator gives, the installer takes; past it, the nightly stops', () => {
  const at = n => parseTags(`${old}\trefs/tags/v0.1.9-beta.${n}`);
  const cut = nextNightly({ version: '0.1.9', head, tests: green, full, tags: at(9998), released: [] });
  assert.equal(cut.version, '0.1.9-beta.9999');
  assert.equal(candidateVersion('0.1.9', cut.version, cut.tag, true), cut.version);
  assert.equal(nextNightly({ version: '0.1.9', head, tests: green, full, tags: at(9999), released: [] }).stop, 'the 0.1.9-beta numbers are used up (9999): raise package.json\'s version');
});

test('two nightlies never share a number: an unpublished draft holds its own, and a published one\'s tag does', () => {
  const next = (released, drafts, more = '') => nextNightly({ version: '0.1.9-beta.20', head: old, tests: { ...green, headSha: old }, full,
    tags: parseTags(lsRemote + more), released, drafts, compare: 'ahead' }).version;
  const first = next(['v0.1.9-beta.22'], []);
  assert.equal(first, '0.1.9-beta.23');
  // The first run failed, or is still a draft: no tag, only the draft.
  assert.equal(next(['v0.1.9-beta.22'], ['v' + first]), '0.1.9-beta.24');
  // Published: the draft is gone from the drafts and its tag is there.
  assert.equal(next(['v0.1.9-beta.22', 'v' + first], [], `\n${'6'.repeat(40)}\trefs/tags/v${first}`), '0.1.9-beta.24');
});

test('never ships a commit that is not ahead of the last nightly', () => {
  for (const compare of ['behind', 'diverged', null]) {
    const answer = nextNightly({ version: '0.1.9-beta.22', head: old, tests: { ...green, headSha: old }, full, tags, released: ['v0.1.9-beta.22'], compare });
    assert.match(answer.stop, /not ahead of it/, String(compare));
  }
});

test('waits for the newest code\'s Tests run until it finishes or, with no new code, at once', () => {
  assert.equal(docsOnly(['OPEN-ITEMS.md', 'docs/a.md', 'README.md']), true);
  for (const files of [['docs/guide.md'], ['contracts.md'], ['LICENSES.md'], ['third-party/x.md'], ['a.md', 'scripts/x.mjs'], []]) assert.equal(docsOnly(files), false, files.join());
  const commits = parseLog(`>${head} code\n\nscripts/x.mjs\n`), waits = (...runs) => pickCommit(commits, runs, head).wait;
  // A code merge: not listed yet, then running, then finished.
  assert.deepEqual([waits(), waits({ ...green, status: 'in_progress', conclusion: '' }), waits({ ...green, status: 'completed' })], [true, true, false]);
  assert.equal(pickCommit(parseLog(`>${head} words\n\nREADME.md\n`), [], head).wait, false);
  assert.deepEqual(pickCommit([], [], head), { wait: false, head, code: head, tests: null, docs: true, left: [] });
});

test('builds the newest commit whose Tests passed, and waits only for one that could still be newer', () => {
  const [d, c, b, a] = ['d', 'c', 'b', 'a'].map(x => x.repeat(40));
  const commits = parseLog([[d, 'four (#4)', 'd.mjs'], [c, 'words: a > b', 'c.md'], [b, 'two', 'b.mjs'], [a, 'one', 'a.mjs']].map(([sha, subject, file]) => `>${sha} ${subject}\n\n${file}\n`).join(''));
  assert.deepEqual(commits.map(x => [x.sha, x.subject, x.files]), [[d, 'four (#4)', ['d.mjs']], [c, 'words: a > b', ['c.md']], [b, 'two', ['b.mjs']], [a, 'one', ['a.mjs']]]);
  const at = (...runs) => { const { wait, head: sha, code, left } = pickCommit(commits, runs.map(([headSha, conclusion]) => ({ headSha, conclusion, status: conclusion ? 'completed' : 'in_progress' })), d); return [wait, sha, code, left.length]; };
  const ok = 'success', red = 'failure';
  assert.deepEqual(at([d, ok], [b, ok]), [false, d, d, 0], 'the head is green');
  assert.deepEqual(at([d, red], [b, ok], [a, ok]), [false, c, b, 1], 'the head is red: the Markdown under it goes out on its own code');
  assert.deepEqual(at([d, red], [b, red], [a, ok]), [false, a, a, 3], 'two red');
  assert.deepEqual(at([d, red], [b, 'cancelled'], [a, red]), [false, d, d, 0], 'none green: the head, whose Tests say why');
  assert.deepEqual(at([d, ''], [b, ok]), [true, c, b, 1], 'the head is still testing; at the deadline the older one goes out');
  assert.deepEqual(at([b, ok]), [true, c, b, 1], 'the head\'s run is not listed yet');
  assert.deepEqual(at([d, red], [b, ''], [a, ok]), [true, a, a, 3], 'an older one that could still pass is waited for');
  assert.deepEqual(at([d, red], [a, ok]), [false, a, a, 3], 'an older one with no run (pushed under another) is not');
  assert.deepEqual(at([d, red], [b, ok], [a, '']), [false, c, b, 1], 'one older than the green one never is');
});

test('a full Tests run on newer code says nothing about an older commit: the last one up to it must be green too', () => {
  const at = (ran, here) => nextNightly({ version: '0.1.9-beta.22', head, tests: green, full: ran, fullHere: here, left: [{ sha: old, subject: 'x' }], tags, released: ['v0.1.9-beta.21'], compare: 'ahead' });
  const red = { headSha: old, conclusion: 'failure' };
  assert.equal(at(full, full).tag, 'v0.1.9-beta.23');
  assert.match(at(red, full).stop, /^main's last full Tests run is not green/);
  assert.deepEqual(at(full, red), { stop: `the last full Tests run up to ${head} is not green: failure on ${old}`, missed: true });
  assert.match(at(full, null).stop, /^no finished full Tests run is on/);
  // With commits left out, nothing to build is never "unchanged": main has code that no nightly has.
  for (const compare of ['identical', 'behind', 'diverged'])
    assert.equal(nextNightly({ version: '0.1.9-beta.22', head, tests: green, full, left: [{ sha: old, subject: 'x' }], tags, released: ['v0.1.9-beta.21'], compare }).missed, true, compare);
});

test('a nightly\'s tag is made only in the publish step, and every build takes main\'s commit', async () => {
  // GitHub's releases feed lists a tag with no published release, and an installed nightly then asks it for an update file.
  const yaml = await readFile(path.join(root, '.github/workflows/nightly.yaml'), 'utf8');
  const pushes = /git push[^\n]*refs\/tags|git\/refs|git tag /;
  assert.deepEqual(yaml.split(/\n(?= {2}[a-z]+:\n)/).filter(job => pushes.test(job)).map(job => /^ {2}([a-z]+):/.exec(job)?.[1]), ['publish']);
  assert.match(yaml, /\n  installers:\n(?: {4}.*\n)*? {6}ref: \$\{\{ needs\.gate\.outputs\.head \}\}\n/);
  const builds = await readFile(path.join(root, '.github/workflows/windows-installer.yaml'), 'utf8');
  const refs = [...builds.matchAll(/uses: actions\/checkout@.*\n {8}with:\n(?: {10}.*\n)*? {10}ref: (.*)/g)].map(m => m[1]);
  assert.deepEqual(refs, Array(4).fill('${{ inputs.ref || github.sha }}'), 'Windows, AppImage, Mac (both chips run one list of steps) and feed');
  assert.equal(builds.split('          REF: ${{ inputs.ref || github.sha }}\n').length, 3, 'both uploads check for the commit that was built');
  for (const job of ['installer', 'appimage', 'mac-x64', 'mac-arm64']) assert.match(builds, new RegExp(`\\n  ${job}:\\n    needs: source\\n`), job);
  assert.match(builds, /\n  feed:\n    needs: \[source, installer, appimage, mac-x64, mac-arm64\]\n/);
  // One run at a time for a release: each build by its architecture, and the job that uploads, whoever started the run.
  assert.equal([...builds.matchAll(/\n    concurrency:\n      group: \$\{\{ github\.workflow \}\}-\$\{\{ inputs\.tag \|\| github\.ref \}\}-.+\n      cancel-in-progress: false\n/g)].length, 4, 'Windows, AppImage and each Mac');
  assert.match(builds, /\n  feed:\n(?: {4}.*\n)*?    concurrency:\n      group: release-feed-\$\{\{ inputs\.tag \|\| github\.run_id \}\}\n      cancel-in-progress: false\n/);
  // Every later job takes the gate's commit, never main's head, also when a job is run again.
  const later = yaml.slice(yaml.indexOf('\n  release:\n'));
  assert.doesNotMatch(later, /github\.sha|GITHUB_SHA|heads\/main/);
  assert.deepEqual([...later.matchAll(/^ +(?:ref|HEAD_SHA): (.*)$/gm)].map(m => m[1]), Array(5).fill('${{ needs.gate.outputs.head }}'), 'the draft, the installers and publish');
  assert.match(yaml, /\n {6}head: \$\{\{ steps\.next\.outputs\.head \}\}\n/);
});

test('publishing a stable release starts no build: nothing runs the installers but a hand run and the nightly', async () => {
  const dir = path.join(root, '.github/workflows');
  const on = yaml => /^on:\n((?: .*\n|\n)*)/m.exec(yaml)[1];
  assert.deepEqual([...on(await readFile(path.join(dir, 'windows-installer.yaml'), 'utf8')).matchAll(/^  ([a-z_]+):/gm)].map(m => m[1]), ['workflow_dispatch', 'workflow_call']);
  // Publishing makes the tag: no other workflow may start on one, or on the release itself.
  for (const file of await readdir(dir)) assert.doesNotMatch(on(await readFile(path.join(dir, file), 'utf8')), /^ +(tags|release|create):/m, file);
});

test('a release build starts only for a draft of the commit it runs on, with no tag yet', async () => {
  const yaml = await readFile(path.join(root, '.github/workflows/windows-installer.yaml'), 'utf8');
  const [block] = runBlocks(yaml, 'Make a draft release for');
  // A check run has no release, and a nightly brings its commit: its publish may have left the tag.
  assert.match(yaml, /with no tag yet\n        if: inputs\.tag != '' && inputs\.ref == ''\n/);
  const go = async env => {
    const dir = await mkdtemp(path.join(os.tmpdir(), 'release-source-'));
    try {
      await fakeGh(dir);
      const { code = 0, stdout } = await run('bash', ['-e', '-o', 'pipefail', '-c', block], { cwd: dir, env: { ...process.env, PATH: `${dir}:${process.env.PATH}`, TAG: 'v1.0.0', GITHUB_SHA: head,
        GITHUB_REPOSITORY: 'o/r', DRAFT: 'true', TARGET: head, TAG_REF: '', ...env } }).catch(error => error);
      return [code, /::error::(.*)/.exec(stdout)?.[1] ?? ''];
    } finally { await rm(dir, { recursive: true, force: true }); }
  };
  assert.deepEqual(await go({}), [0, '']);
  const refused = async (env, why) => { const [code, said] = await go(env); assert.equal(code, 1); assert.match(said, why); };
  await refused({ DRAFT: 'missing' }, /Make a draft release for v1\.0\.0 first/);
  await refused({ DRAFT: 'false' }, /already public/);
  await refused({ TARGET: 'main' }, /targets main, and this run builds/);
  await refused({ TARGET: old }, new RegExp(`targets ${old}, and this run builds ${head}`));
  await refused({ TAG_REF: 'refs/tags/v1.0.0' }, /The tag v1\.0\.0 already exists/);
  await refused({ TAG_REF: 'unreadable' }, /^$/);
});

test('the whole gate step: code with a Markdown-only merge on top still goes out, on that code\'s own Tests', async () => {
  const [block] = runBlocks(await readFile(path.join(root, '.github/workflows/nightly.yaml'), 'utf8'), 'nightly.mjs next ');
  const core = JSON.parse(await readFile(path.join(root, 'package.json'), 'utf8')).version.replace(/-.*$/, '');
  const dir = await mkdtemp(path.join(os.tmpdir(), 'nightly-main-')), work = path.join(dir, 'work');
  try {
    await fakeGh(dir);
    await writeFile(path.join(dir, 'jq'), '#!/bin/sh\ncat > /dev/null; echo "$FULL"\n', { mode: 0o755 }); // not on every machine that runs the tests
    const git = (...args) => run('git', args, { cwd: work }).then(r => r.stdout.trim());
    await run('git', ['init', '-q', '--bare', path.join(dir, 'origin.git')]);
    await run('git', ['init', '-q', work]); await git('remote', 'add', 'origin', path.join(dir, 'origin.git'));
    await mkdir(path.join(work, 'scripts'));
    for (const file of ['package.json', 'scripts/nightly.mjs', 'scripts/candidate-version.mjs', 'scripts/merge-latest.mjs']) await copyFile(path.join(root, file), path.join(work, file));
    const commit = async (name) => { await git('add', '-A'); await git('-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-qm', name); return git('rev-parse', 'HEAD'); };
    const write = async (name, text) => { await writeFile(path.join(work, name), text); return commit(name); };
    await commit('first');
    const base = await write('last-nightly.mjs', 'export const lines = [1, 2, 3, 4, 5];\n'), notes1 = await write('a.md', 'a\n'), notes2 = await write('b.md', 'b\n');
    const code = await write('code.mjs', '1;\n'), top1 = await write('c.md', 'c\n'), top2 = await write('d.md', 'd\n');
    await git('mv', 'last-nightly.mjs', 'renamed.md'); const renamed = await commit('a code file becomes Markdown');
    let said = '';
    const go = async (head, { tested = code, conclusion = 'success', runs = [[tested, conclusion]], full = [[base, 'success']], ran = head, BASE = base, COMPARE = head === BASE ? 'identical' : 'ahead', last = true, LATER = '', GIVEN = '' } = {}) => {
      await git('checkout', '-q', head); await rm(path.join(dir, 'calls'), { force: true });
      const { code: exit = 0, stdout } = await run('bash', ['-ec', block], { cwd: work, env: { ...process.env, PATH: `${dir}:${process.env.PATH}`, GITHUB_REPOSITORY: 'o/r', GITHUB_OUTPUT: path.join(dir, 'output'), GITHUB_ENV: path.join(dir, 'env'),
        RUNNER_TEMP: dir, GIVEN, GITHUB_SHA: ran, HEAD_SHA: head, ON_MAIN: '', BASE, COMPARE, LATER, RELEASES: last ? `[{"tagName":"v${core}-beta.21","isDraft":false}]` : '[]', TESTS: JSON.stringify(runs.map(([headSha, conclusion]) => ({ headSha, status: 'completed', conclusion }))),
        FULL: JSON.stringify(full.map(([headSha, conclusion]) => ({ headSha, conclusion, event: 'schedule' }))) } }).catch(error => error);
      await rm(path.join(work, 'out.txt'), { force: true }); said = stdout;
      return [exit, /^go=(\w+)$/m.exec(stdout)?.[1], /^::\w+::No nightly: (.*)$/m.exec(stdout)?.[1] ?? null, (await calls(dir)).filter(call => call.startsWith('sleep')).length];
    };
    assert.deepEqual(await go(code), [0, 'true', null, 0], 'code on top');
    // A draft made during the wait for Tests holds its number.
    await go(code, { LATER: `[{"tagName":"v${core}-beta.22","isDraft":true},{"tagName":"v${core}-beta.21","isDraft":false}]` });
    assert.match(said, new RegExp(`^version=${core.replaceAll('.', '\\.')}-beta\\.23$`, 'm'));
    assert.deepEqual(await go(top1), [0, 'true', null, 0], 'one Markdown-only merge on the code');
    assert.deepEqual(await go(top2), [0, 'true', null, 0], 'two of them');
    assert.deepEqual(await go(top2, { last: false }), [0, 'true', null, 0], 'and no nightly of this version yet');
    assert.deepEqual(await go(top2, { conclusion: 'failure' }), [1, 'false', `main is not green: Tests failure on ${code}`, 0], 'the code under the Markdown is red');
    assert.deepEqual(await go(top2, { tested: base }), [1, 'false', `no Tests push run for main's newest code ${code} appeared within the hour`, 60], 'the code\'s Tests never came: the run fails');
    const markdown = [0, 'false', `only Markdown changed since v${core}-beta.21: the next code merge cuts`, 0];
    assert.deepEqual(await go(notes1), markdown, 'only Markdown since the last nightly');
    assert.deepEqual(await go(notes2), markdown, 'twice');
    assert.deepEqual(await go(top2, { BASE: code }), markdown, 'the code already went out');
    assert.deepEqual(await go(top2, { BASE: top2 }), [0, 'false', `main is unchanged since v${core}-beta.21 (${top2})`, 0], 'nothing merged, on a Markdown head');
    assert.deepEqual(await go(base), [0, 'false', `main is unchanged since v${core}-beta.21 (${base})`, 0], 'nothing merged, on a code head');
    assert.deepEqual(await go(renamed, { tested: renamed }), [0, 'true', null, 0], 'a code file renamed to .md is code');

    // The head is red, an older commit is green: that one is built, with its own version, and what is left out is named.
    const at = () => git('rev-parse', 'HEAD'), output = async name => new RegExp(`^${name}=(.*)$`, 'm').exec(said.split('\n').concat((await readFile(path.join(dir, 'output'), 'utf8')).split('\n').reverse()).join('\n'))?.[1];
    await git('checkout', '-q', renamed);
    const pkg = JSON.parse(await readFile(path.join(work, 'package.json'), 'utf8'));
    const red = await write('package.json', JSON.stringify({ ...pkg, version: '99.0.0' }));
    const older = { runs: [[red, 'failure'], [renamed, 'failure'], [code, 'success']] };
    assert.deepEqual(await go(red, older), [0, 'true', null, 0], 'red, an older one green');
    assert.equal(await at(), top2, 'the checkout is the commit that is built');
    assert.equal(await output('head'), top2);
    assert.equal((await output('version')).replace(/-.*/, ''), core, 'the version is that commit\'s, not the red one\'s');
    assert.deepEqual(JSON.parse(await output('left')).map(x => x.sha), [red, renamed]);
    assert.match(said, new RegExp(`^::warning::.*built from ${top2}\\. Left out: ${red.slice(0, 9)} package\\.json; ${renamed.slice(0, 9)} a code file becomes Markdown\\.$`, 'm'));
    await go(red, { ...older, GIVEN: 'my line' });
    assert.match(said, /^::warning::.* becomes Markdown\. The notes given were not used$/m);
    const [exit, , why] = await go(red, { ...older, full: [[red, 'success'], [renamed, 'success'], [base, 'failure']] });
    assert.deepEqual([exit, why], [1, `the last full Tests run up to ${top2} is not green: failure on ${base}`], 'a green full run on left-out code does not count for older code');
    assert.equal((await go(red, { ...older, full: [[red, 'failure'], [base, 'success']] }))[0], 1, 'main\'s last full run is red');
    assert.deepEqual(await go(renamed, { runs: [[renamed, 'failure'], [code, 'failure'], [base, 'success']] }), [1, 'false', `main is not green: Tests failure on ${renamed}`, 0], 'none green since the last nightly');
    assert.deepEqual(await go(renamed, { BASE: top2, runs: [[renamed, 'failure'], [code, 'success']] }), [1, 'false', `main is not green: Tests failure on ${renamed}`, 0], 'only the last nightly\'s commit is green');
    await git('checkout', '-q', renamed); await mkdir(path.join(work, '.github/workflows'), { recursive: true });
    const flow = await write('.github/workflows/nightly.yaml', 'name: x\n');
    assert.deepEqual((await go(flow, { runs: [[flow, 'failure'], [code, 'success']] })).slice(0, 2), [1, undefined], 'the release workflows changed after the green commit');
    assert.match(said, /the commit to build, [0-9a-f]{40}, has other release workflows than this run/);
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test('a rerun finds the draft it made: a draft with no tag is kept, a public release is refused, a failed lookup makes nothing', async () => {
  const [block] = runBlocks(await readFile(path.join(root, '.github/workflows/nightly.yaml'), 'utf8'), 'gh release create');
  const go = async env => {
    const dir = await mkdtemp(path.join(os.tmpdir(), 'nightly-draft-'));
    try {
      await fakeGh(dir);
      const { code } = await run('bash', ['-ec', block], { cwd: root, env: { ...process.env, PATH: `${dir}:${process.env.PATH}`, TAG: 'v0.1.9-beta.23', HEAD_SHA: head, NOTES: '["a"]', LEFT: '[]', RUNNER_TEMP: dir, GITHUB_REPOSITORY: 'o/r', ...env } })
        .then(() => ({ code: 0 }), error => error);
      return [code, (await calls(dir)).filter(call => call.startsWith('release create')).length];
    } finally { await rm(dir, { recursive: true, force: true }); }
  };
  assert.deepEqual(await go({ STATE: '' }), [0, 1]);
  assert.deepEqual(await go({ STATE: `true ${head}` }), [0, 0]);
  assert.deepEqual(await go({ STATE: `false ${head}` }), [1, 0]);
  // Its number was used again after its draft was deleted: the draft there is a newer run's.
  assert.deepEqual(await go({ STATE: `true ${old}` }), [1, 0]);
  assert.deepEqual(await go({ API_DOWN: '1' }), [1, 0]);
});

test('the wait ends on a look at the deadline: a run that finishes during the last wait is seen', async () => {
  // The workflow's own loop, run with a gh whose Tests run is listed finished only on the 61st look and a sleep that counts.
  const yaml = await readFile(path.join(root, '.github/workflows/nightly.yaml'), 'utf8');
  const loop = /^ *for i in \$\(seq 0 60\); do\n[\s\S]*?^ *done$/m.exec(yaml)[0];
  const dir = await mkdtemp(path.join(os.tmpdir(), 'nightly-wait-'));
  try {
    const done = JSON.stringify([{ ...green, status: 'completed' }]);
    await writeFile(path.join(dir, 'gh'), `#!/bin/sh\necho x >> "${dir}/looks"\n[ "$(wc -l < "${dir}/looks")" -ge 61 ] && echo '${done}' || echo '[]'\n`);
    await writeFile(path.join(dir, 'sleep'), `#!/bin/sh\necho x >> "${dir}/sleeps"\n`);
    await writeFile(path.join(dir, 'commits'), `>${head} code\n\nx.mjs\n`);
    await chmod(path.join(dir, 'gh'), 0o755); await chmod(path.join(dir, 'sleep'), 0o755);
    const { stdout } = await run('bash', ['-ec', `picked() { sed -n "s/^$1=//p" "$RUNNER_TEMP/pick"; }\n${loop}\npicked tests`], { cwd: root, env: { ...process.env, PATH: `${dir}:${process.env.PATH}`, HEAD_SHA: head, RUNNER_TEMP: dir, GITHUB_REPOSITORY: 'o/r' } });
    assert.equal(`[${stdout.trim()}]`, done);
    const count = async name => (await readFile(path.join(dir, name), 'utf8')).split('\n').filter(Boolean).length;
    assert.deepEqual([await count('looks'), await count('sleeps')], [61, 60], 'an hour of waits, each followed by a look');
    assert.equal(nextNightly({ version: '0.1.9-beta.20', head, tests: JSON.parse(stdout), full, tags, released: ['v0.1.9-beta.21'], compare: 'ahead' }).version, '0.1.9-beta.23');
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test('publishes only while this build is still the newest code: a rerun after a newer nightly went out is refused', async () => {
  const at = { tag: 'v0.1.9-beta.23', head, onMain: 'ahead' };
  assert.equal(newestRelease(['v0.1.9-beta.22', 'v0.1.10-beta.1', 'v0.1.9-beta.30', 'v0.1.8', 'v0.1.9-beta.x']), 'v0.1.10-beta.1');
  // A stable release outranks every beta of its x.y.z and below, and the next x.y.z's betas outrank it.
  assert.equal(newestRelease(['v0.1.9-beta.22', 'v0.1.9', 'v0.1.9-beta.30']), 'v0.1.9');
  assert.equal(newestRelease(['v0.1.9', 'v0.1.10-beta.1']), 'v0.1.10-beta.1');
  assert.equal(publishCheck({ ...at, released: ['v0.1.9-beta.22', 'v0.1.9'], compare: 'behind' }), 'v0.1.9, newer than v0.1.9-beta.23, is already published');
  assert.equal(publishCheck({ ...at, released: ['v0.1.8'], compare: 'ahead', tag: 'v0.1.8-beta.40' }), 'v0.1.8, newer than v0.1.8-beta.40, is already published');
  assert.equal(publishCheck({ ...at, tag: 'v0.1.10-beta.1', released: ['v0.1.9-beta.22', 'v0.1.9'], compare: 'ahead' }), null);
  assert.match(publishCheck({ ...at, tag: 'v0.1.10-beta.1', released: ['v0.1.9'], compare: 'behind' }), /behind against v0\.1\.9, not ahead/);
  // The gate stops before taking a number once its x.y.z is out as stable.
  assert.match(nextNightly({ version: '0.1.9', head, tests: green, full, tags, released: ['v0.1.9-beta.22', 'v0.1.9'], compare: 'ahead' }).stop, /v0\.1\.9 is out/);
  // newer published, equal (this one already out), behind, ahead, and nothing published yet.
  assert.equal(publishCheck({ ...at, released: ['v0.1.9-beta.22', 'v0.1.9-beta.24'], compare: 'behind' }), 'v0.1.9-beta.24, newer than v0.1.9-beta.23, is already published');
  assert.equal(publishCheck({ ...at, released: ['v0.1.10-beta.1'], compare: 'diverged' }), 'v0.1.10-beta.1, newer than v0.1.9-beta.23, is already published');
  assert.equal(publishCheck({ ...at, released: ['v0.1.9-beta.23'], compare: 'identical' }), 'v0.1.9-beta.23 is already published');
  for (const compare of ['behind', 'identical', 'diverged', null]) {
    assert.match(publishCheck({ ...at, released: ['v0.1.9-beta.22'], compare }), /not ahead of it$/, String(compare));
  }
  assert.equal(publishCheck({ ...at, released: ['v0.1.9-beta.22', 'v0.1.8'], compare: 'ahead' }), null);
  // A stable patch cut from an older tag, off main: the next x.y.z's betas still publish; behind it, or a beta off main, still refused.
  assert.equal(publishCheck({ ...at, tag: 'v0.1.11-beta.1', released: ['v0.1.9', 'v0.1.10'], compare: 'diverged' }), null);
  assert.match(publishCheck({ ...at, tag: 'v0.1.11-beta.1', released: ['v0.1.10'], compare: 'behind' }), /behind against v0\.1\.10, not ahead/);
  assert.match(publishCheck({ ...at, tag: 'v0.1.11-beta.2', released: ['v0.1.11-beta.1'], compare: 'diverged' }), /diverged against v0\.1\.11-beta\.1/);
  assert.equal(nextNightly({ version: '0.1.11-beta.0', head, tests: green, full, tags, released: ['v0.1.9', 'v0.1.10'], compare: null }).tag, 'v0.1.11-beta.1');
  assert.equal(publishCheck({ ...at, released: [] }), null);
  // Main moved off this commit (rewritten): refused even with nothing published.
  for (const onMain of ['behind', 'diverged', null]) assert.match(publishCheck({ ...at, onMain, released: [] }), /no longer main's code$/, String(onMain));
  assert.equal(publishCheck({ ...at, onMain: 'identical', released: [] }), null);
  // The command line the workflow runs: a refusal exits 1 and prints only the reason.
  const releases = '[{"tagName":"v0.1.9-beta.24","isDraft":false},{"tagName":"v0.1.9-beta.23","isDraft":true}]';
  await assert.rejects(run(process.execPath, ['scripts/nightly.mjs', 'publish-check', at.tag, head, releases, 'behind', 'ahead'], { cwd: root }),
    error => error.code === 1 && error.stdout === 'v0.1.9-beta.24, newer than v0.1.9-beta.23, is already published\n');
  assert.equal((await run(process.execPath, ['scripts/nightly.mjs', 'newest', releases], { cwd: root })).stdout, 'v0.1.9-beta.24\n');
  const ok = await run(process.execPath, ['scripts/nightly.mjs', 'publish-check', 'v0.1.9-beta.25', head, releases, 'ahead', 'identical'], { cwd: root });
  assert.equal(ok.stdout, '');
});

test('a build updates over the newest release below its own version, not the newest by date (installer check, O496)', async () => {
  const out = ['v0.1.9', 'v0.2.0-beta.1', 'v0.2.0-beta.3', 'v0.1.9-beta.52', 'deps-tmux-3.8'];
  // A release branch's patch steps over main's newer betas to the stable before it.
  assert.equal(newestBelow(out, '0.1.10'), 'v0.1.9');
  assert.equal(newestBelow([...out, 'v0.1.10'], '0.1.11'), 'v0.1.10');
  // Main's check (its package.json's x.y.z-beta.0) updates over its last beta, as a Nightly tester's laptop has; a
  // candidate over the release before its x.y.z's betas.
  assert.equal(newestBelow(out, '0.2.0-beta.0'), 'v0.2.0-beta.3');
  assert.equal(newestBelow(out, '0.2.0-beta.4'), 'v0.2.0-beta.3');
  assert.equal(newestBelow([...out, 'v0.2.0'], '0.2.0-beta.0'), 'v0.2.0-beta.3');
  assert.equal(newestBelow(out, '0.2.0-rc.1'), 'v0.1.9');
  assert.equal(newestBelow(out, '0.1.9'), 'v0.1.9-beta.52');
  assert.equal(newestBelow(['v0.1.9'], '0.1.9'), null);
  const releases = JSON.stringify(out.map(tagName => ({ tagName, isDraft: false })).concat({ tagName: 'v0.1.10', isDraft: true }));
  assert.equal((await run(process.execPath, ['scripts/nightly.mjs', 'newest', releases, '0.1.11'], { cwd: root })).stdout, 'v0.1.9\n');
});

test('publishes only a draft whose feeds name this version and the files on it, with their own sha512 and sha256', async () => {
  const v = '0.1.9-beta.23', exe = arch => `p9-event-horizon-${v}-windows-${arch}.exe`, app = `p9-event-horizon-${v}-linux-x86_64.AppImage`;
  const assets = draftFiles(v).map(name => ({ name, size: 100 }));
  const hex = c => c.repeat(64), b64 = c => Buffer.from(c.repeat(128), 'hex').toString('base64');
  const hashes = { [exe('x64')]: { sha256: hex('a'), sha512: b64('1') }, [exe('arm64')]: { sha256: hex('b'), sha512: b64('2') }, [app]: { sha256: hex('c'), sha512: b64('3') } };
  const mac = ['x64.zip', 'intel.dmg', 'arm64.zip', 'apple-chip.dmg'].map(end => `p9-event-horizon-${v}-mac-${end}`);
  mac.forEach((name, i) => { hashes[name] = { sha256: hex('4567'[i]), sha512: b64('4567'[i]) }; });
  const entry = name => `  - url: ${name}\n    sha512: ${hashes[name].sha512}\n    size: 100\n`;
  const files = {
    'latest.yml': `version: ${v}\nfiles:\n${entry(exe('x64'))}${entry(exe('arm64'))}path: ${exe('x64')}\nsha512: ${b64('1')}\nreleaseDate: '2026-12-04T09:00:00.000Z'\n`,
    'latest-linux.yml': `version: ${v}\nfiles:\n${entry(app)}    blockMapSize: 9\npath: ${app}\nsha512: ${b64('3')}\n`,
    'SHA256SUMS-x64': `${hex('a')}  ${exe('x64')}\n`, 'SHA256SUMS-arm64': `${hex('b')}  ${exe('arm64')}\n`, 'SHA256SUMS-linux-x64': `${hex('c')}  ${app}\n`,
    'latest-mac.yml': `version: ${v}\nfiles:\n${mac.map(entry).join('')}path: ${mac[0]}\nsha512: ${b64('4')}\n`,
    'SHA256SUMS-mac-x64': `${hex('5')}  ${mac[1]}\n${hex('4')}  ${mac[0]}\n`, 'SHA256SUMS-mac-arm64': `${hex('7')}  ${mac[3]}\n${hex('6')}  ${mac[2]}\n`,
  };
  assert.deepEqual(checkDraft(v, assets, files, hashes), []);
  const bad = (change, why, h = hashes) => assert.match(checkDraft(v, assets, { ...files, ...change }, h).join('\n'), why);
  bad({ 'latest.yml': files['latest.yml'].replace(`version: ${v}`, 'version: 0.1.9-beta.22') }, /latest\.yml does not say version/);
  bad({ 'latest-linux.yml': files['latest-linux.yml'].replaceAll(v, '0.1.9-beta.22') }, /names p9-event-horizon-0\.1\.9-beta\.22-linux.*not on the draft/);
  bad({ 'latest.yml': files['latest.yml'].replace('size: 100', 'size: 99') }, /gives .*x64\.exe 99 bytes/);
  bad({ 'latest.yml': files['latest.yml'].replace(entry(exe('arm64')), '') }, /latest\.yml lists .*x64\.exe, not/);
  bad({ 'SHA256SUMS-x64': `${hex('d')}  ${exe('x64')}\n` }, /SHA256SUMS-x64's .* is not the file on the draft/);
  bad({ 'SHA256SUMS-arm64': '' }, /SHA256SUMS-arm64 does not list/);
  // One chip's feed never merged in: that chip's Macs would find no update. And a .dmg is not what the updater takes.
  bad({ 'latest-mac.yml': files['latest-mac.yml'].replace(entry(mac[2]) + entry(mac[3]), '') }, /latest-mac\.yml lists .*, not .*mac-arm64\.zip/);
  bad({ 'latest-mac.yml': files['latest-mac.yml'].replace(/^path: .*$/m, 'path: ' + mac[1]) }, /latest-mac\.yml's path is .*intel\.dmg/);
  bad({ 'SHA256SUMS-mac-arm64': `${hex('6')}  ${mac[2]}\n` }, /SHA256SUMS-mac-arm64 does not list .*apple-chip\.dmg/);
  // A feed whose sha512 is not the installer's: the app would refuse the download.
  bad({ 'latest.yml': files['latest.yml'].replace(`sha512: ${b64('2')}`, `sha512: ${b64('9')}`) }, /latest\.yml's sha512 for .*arm64\.exe is /);
  bad({ 'latest-linux.yml': files['latest-linux.yml'].replace(/^sha512: .*$/m, `sha512: ${b64('9')}`) }, /latest-linux\.yml's sha512 for .*AppImage is /);
  bad({}, /sha512 for .*x64\.exe is .*not the file's \(not downloaded\)/, { ...hashes, [exe('x64')]: undefined });
  assert.match(checkDraft(v, assets.filter(a => a.name !== 'latest.yml'), files, hashes).join(), /latest\.yml is not on the draft/);
  // A nightly with no Mac build goes out with none of the Mac's files, and a chip's are there all or none.
  const noMac = assets.filter(a => !a.name.includes('-mac')), { 'latest-mac.yml': _, 'SHA256SUMS-mac-x64': _x, 'SHA256SUMS-mac-arm64': _a, ...others } = files;
  assert.equal(noMac.length, assets.length - 9);
  assert.deepEqual(checkDraft(v, noMac, others, hashes), []);
  assert.match(checkDraft(v, [...noMac, { name: mac[0], size: 100 }], others, hashes).join('\n'), /latest-mac\.yml is not on the draft/);
  for (const { name } of noMac) assert.ok(checkDraft(v, noMac.filter(a => a.name !== name), others, hashes).includes(`${name} is not on the draft`), `without ${name} nothing goes out`);
  // One chip's Mac build passed: its files go out alone, each of them, in a feed that holds older apps back.
  for (const [arch, own, digits] of [['x64', mac.slice(0, 2), '45'], ['arm64', mac.slice(2), '67']]) {
    const hold = 'minimumSystemVersion: 99.0.0\n', one = draftFiles(v, [arch]).map(name => ({ name, size: 100 }));
    const alone = { ...others, [`SHA256SUMS-mac-${arch}`]: files[`SHA256SUMS-mac-${arch}`], 'latest-mac.yml': `version: ${v}\nfiles:\n${own.map(entry).join('')}path: ${own[0]}\nsha512: ${b64(digits[0])}\n${hold}` };
    assert.equal(one.length, noMac.length + 5);
    assert.deepEqual(checkDraft(v, one, alone, hashes), []);
    for (const { name } of one) assert.ok(checkDraft(v, one.filter(a => a.name !== name), alone, hashes).includes(`${name} is not on the draft`), `${arch} without ${name}`);
    assert.match(checkDraft(v, one, { ...alone, 'latest-mac.yml': alone['latest-mac.yml'].replace(hold, '') }, hashes).join('\n'), /does not hold older apps back/);
    assert.match(checkDraft(v, one, { ...alone, 'latest-mac.yml': files['latest-mac.yml'] }, hashes).join('\n'), /which is not on the draft/);
  }
  // A file no feed or SHA256SUMS covers stops it too: the Mac's feed with no Mac, a chip nobody builds.
  for (const name of ['latest-mac.yml', `p9-event-horizon-${v}-mac-universal.dmg`]) assert.deepEqual(checkDraft(v, [...noMac, { name, size: 100 }], others, hashes), [`${name} is on the draft, and nothing checks it`]);
  // The Mac's feed never names a file the release lacks.
  assert.match(checkDraft(v, assets.filter(a => a.name !== mac[2]), files, hashes).join('\n'), /latest-mac\.yml names .*mac-arm64\.zip, which is not on the draft/);
  // The command line: sha256sum and sha512sum output (hex) for the downloaded installers.
  const sums = (key, text) => Object.entries(hashes).map(([name, h]) => `${text(h[key])}  ${name}`).join('\n');
  const args = ['scripts/nightly.mjs', 'check-draft', v, JSON.stringify(assets), sums('sha256', x => x), sums('sha512', x => Buffer.from(x, 'base64').toString('hex')),
    ...['latest.yml', 'latest-linux.yml', 'SHA256SUMS-x64', 'SHA256SUMS-arm64', 'SHA256SUMS-linux-x64', 'latest-mac.yml', 'SHA256SUMS-mac-x64', 'SHA256SUMS-mac-arm64'].map(name => files[name])];
  assert.equal((await run(process.execPath, args, { cwd: root })).stdout, '');
  args[6] = args[6].replace(b64('2'), b64('9'));
  await assert.rejects(run(process.execPath, args, { cwd: root }), error => error.code === 1 && /::error::latest\.yml's sha512 for .*arm64/.test(error.stdout));
});

// A workflow step's run: | script, by a line it holds; and a gh that answers from env and logs every call.
const runBlocks = (yaml, needle) => {
  const lines = yaml.split('\n'), blocks = [];
  lines.forEach((line, i) => {
    const indent = /^( *)(?:- )?run: \|$/.exec(line)?.[1].length;
    if (indent === undefined) return;
    let j = i + 1;
    while (j < lines.length && (lines[j].trim() === '' || lines[j].search(/\S/) > indent)) j++;
    const body = lines.slice(i + 1, j), pad = Math.min(...body.filter(l => l.trim()).map(l => l.search(/\S/)));
    blocks.push(body.map(l => l.slice(pad)).join('\n'));
  });
  return blocks.filter(block => block.includes(needle));
};
const fakeGh = async dir => {
  await writeFile(path.join(dir, 'gh'), `#!/bin/bash
echo "$*" >> "${dir}/calls"
case "$*" in
  "release view"*isDraft,url*) echo "$DRAFT https://example.invalid/$3 $TARGET" ;;
  "release view"*assets,body*) echo "$HELD" ;;
  "release view"*isDraft,targetCommitish*) [ "$DRAFT" != missing ] || exit 1; echo "$DRAFT $TARGET" ;;
  "release view"*) looks=($AFTER); n=$(grep -c 'json isDraft -q' "${dir}/calls"); look=\${looks[n-1]:-\${looks[-1]}}
    [ "$look" != unreadable ] || exit 1; echo "$look" ;;
  "release edit"*) [ -z "$MOVE_TAG" ] || git push -qf origin "$HEAD_SHA:refs/tags/$3"; [ -z "$EDIT_FAILS" ] || exit 1 ;;
  "release list"*) [ -n "$LATER" ] && [ "$(grep -c '^release list' "${dir}/calls")" -gt 1 ] && echo "$LATER" || echo "$RELEASES" ;;
  "run list"*"-e push "*) echo "$TESTS" ;;
  "run list"*"-e schedule"*) echo "$FULL" ;;
  "run list"*) echo '[]' ;;
  api*releases?per_page*) [ -z "$API_DOWN" ] || exit 1; echo "$STATE" ;;
  api*matching-refs*) [ "$TAG_REF" != unreadable ] || exit 1; echo "$TAG_REF" ;;
  api*...main*) echo "$ON_MAIN" ;;
  api*compare*) echo "$COMPARE" ;;
  api*/commits/*) echo "$BASE" ;;
esac
`);
  await writeFile(path.join(dir, 'sleep'), `#!/bin/sh\necho "sleep $*" >> "${dir}/calls"\n`);
  for (const name of ['gh', 'sleep']) await chmod(path.join(dir, name), 0o755);
};
const calls = async dir => (await readFile(path.join(dir, 'calls'), 'utf8').catch(() => '')).split('\n').filter(Boolean);

test('the notes name each Mac chip whose files are missing, once, and nothing when both are there', () => {
  const v = '0.1.9-beta.23', on = chips => draftFiles(v, chips).map(name => ({ name })), body = releaseBody(['One change'], head);
  assert.equal(macNote(body, on(['x64', 'arm64'])), body, 'a complete nightly');
  for (const [chips, missing] of [[['x64'], 'Apple chip Macs'], [['arm64'], 'Intel Macs'], [[], 'Intel Macs or Apple chip Macs']]) {
    const noted = macNote(body, on(chips));
    assert.equal(noted, `${body}\nThis beta has no download for ${missing}. The next beta should have it.\n`);
    assert.equal(macNote(noted, on(chips)), noted, 'a rerun adds no second line');
    assert.equal(macNote(noted.replaceAll('\n', '\r\n'), on(chips)).match(/no download for/g).length, 1);
    assert.equal(macNote(noted, on(['x64', 'arm64'])), body, 'the files came on a rerun: the line goes');
  }
});

test('a retry never writes to a published release: each upload checks its release is still a draft', async () => {
  const yaml = await readFile(path.join(root, '.github/workflows/windows-installer.yaml'), 'utf8');
  const uploads = runBlocks(yaml, 'gh release upload');
  assert.equal(uploads.length, 2, 'the Windows and Linux files, then the Mac files and the feeds');
  for (const block of uploads) {
    const dir = await mkdtemp(path.join(os.tmpdir(), 'nightly-upload-'));
    try {
      await fakeGh(dir);
      const go = (env) => run('bash', ['-ec', 'files=(one)\n' + block.split('\n').filter(l => /^if \[ "\$\(gh release view|gh release upload/.test(l)).join('\n')],
        { cwd: dir, env: { ...process.env, PATH: `${dir}:${process.env.PATH}`, TAG: 'v0.1.9-beta.23', P9_ARCH: 'x64', REF: head, TARGET: head, ...env } });
      await assert.rejects(go({ DRAFT: 'false' }), error => /is not a draft/.test(error.stdout), block);
      await assert.rejects(go({ DRAFT: '' }), /is not a draft/, 'an unreadable release counts as not a draft');
      await assert.rejects(go({ DRAFT: 'true', TARGET: old }), /is not a draft of/, 'another run\'s draft under the same number');
      assert.ok(!(await calls(dir)).some(call => call.startsWith('release upload')), block);
      await go({ DRAFT: 'true' });
      assert.deepEqual((await calls(dir)).filter(call => call.startsWith('release upload')).length, block.split('gh release upload').slice(1).length, 'a draft of this commit uploads');
    } finally { await rm(dir, { recursive: true, force: true }); }
  }
});

test('a nightly goes out with the Mac files of each chip that was built; a stable release waits for both', async () => {
  const yaml = await readFile(path.join(root, '.github/workflows/windows-installer.yaml'), 'utf8');
  const [check] = runBlocks(yaml, 'merge-latest.mjs out/latest-mac.yml'), [installers] = runBlocks(yaml, 'done < out/installers'), [attach] = runBlocks(yaml, 'upload "$TAG" out/*.yml');
  const block = check + '\n' + attach, install = check + '\n' + installers, job = runBlocks(yaml.slice(yaml.indexOf('\n  feed:')), '').slice(1, 4).join('\n'); // the check after the uploads: the next test
  const latest = build => {
    const own = updateFiles('1.0.0', build), sha = 'a'.repeat(86) + '==';
    return `version: 1.0.0\nfiles:\n${own.map(name => `  - url: ${name}\n    sha512: ${sha}\n    size: 1\n`).join('')}path: ${own[0]}\nsha512: ${sha}\nreleaseDate: '2026-12-26T00:00:00.000Z'\n`;
  };
  const macs = chip => { const [zip, dmg] = updateFiles('1.0.0', `mac-${chip}`); return [dmg, zip, zip + '.blockmap', 'SHA256SUMS-mac-' + chip]; };
  const windows = arch => { const [exe] = updateFiles('1.0.0', `windows-${arch}`); return [exe, exe + '.blockmap', 'SHA256SUMS-' + arch]; }, linux = [...updateFiles('1.0.0', 'linux-x64'), 'SHA256SUMS-linux-x64'];
  const go = async (chips, NOTES, step = block, { STATE = '', extra, odd, gone, empty, folder } = {}) => {
    const dir = await mkdtemp(path.join(os.tmpdir(), 'nightly-feed-'));
    try {
      await fakeGh(dir);
      await mkdir(path.join(dir, 'scripts'));
      await copyFile(path.join(root, 'scripts/merge-latest.mjs'), path.join(dir, 'scripts/merge-latest.mjs'));
      const put = async (name, files) => { await mkdir(path.join(dir, 'feed', name), { recursive: true }); for (const file of files) await writeFile(path.join(dir, 'feed', name, file), /^latest/.test(file) ? latest(name.slice(5)) : `version: 1.0.0\nfiles:\n  - url: ${name}\npath: ${name}\n`); };
      for (const arch of ['x64', 'arm64']) await put('feed-windows-' + arch, ['latest.yml', ...windows(arch)]);
      await put('feed-linux-x64', ['latest-linux.yml', ...linux]);
      for (const chip of chips) await put('feed-mac-' + chip, ['latest-mac.yml', ...macs(chip)]);
      if (extra) await put(...extra);
      if (gone || folder) await rm(path.join(dir, 'feed', gone || folder));
      if (folder) await mkdir(path.join(dir, 'feed', folder));
      if (empty) await writeFile(path.join(dir, 'feed', empty), '');
      if (odd) await appendFile(path.join(dir, 'feed', odd), 'stagingPercentage: 1\n');
      const result = await run('bash', ['-ec', step], { cwd: dir, env: { ...process.env, STATE, PATH: `${dir}:${process.env.PATH}`, TAG: 'v1.0.0', DRAFT: 'true', NOTES, REF: head, TARGET: head } }).then(r => ({ ...r, code: 0 }), error => error);
      return { code: result.code, stdout: result.stdout, stderr: result.stderr, uploads: (await calls(dir)).filter(call => call.startsWith('release upload')).join('\n') };
    } finally { await rm(dir, { recursive: true, force: true }); }
  };
  // The Windows and Linux files go on first, by their exact names, never a feed.
  const names = [...['x64', 'arm64'].flatMap(arch => windows(arch).map(name => [`feed-windows-${arch}`, name])), ...linux.map(name => ['feed-linux-x64', name])];
  const upload = list => `release upload v1.0.0 ${list.map(([from, name]) => `feed/${from}/${name}`).join(' ')} --clobber`;
  assert.equal((await go([], '["a"]', install)).uploads, upload(names));
  // A rerun leaves what is already there alone, and replaces a file whose contents changed.
  const there = list => list.map(([from, name]) => `sha256:${createHash('sha256').update(`version: 1.0.0\nfiles:\n  - url: ${from}\npath: ${from}\n`).digest('hex')} ${name}`);
  const again = await go([], '["a"]', install, { STATE: there(names).join('\n') });
  assert.deepEqual([again.code, again.uploads], [0, '']);
  assert.equal((await go([], '["a"]', install, { STATE: [`sha256:${'0'.repeat(64)} ${names[0][1]}`, ...there(names.slice(1))].join('\n') })).uploads, upload(names.slice(0, 1)));
  // Any other file a build hands over stays off the release: another build's name, or one gh would read as a file with a label.
  for (const extra of [['feed-linux-x64', ['p9-x64.exe', 'p9-x64.exe#.AppImage', ...windows('x64')]], ['feed-windows-x64', windows('arm64')]]) {
    assert.equal((await go([], '["a"]', install, { extra })).uploads, upload(names));
  }
  const both = await go(['x64', 'arm64'], '["a"]');
  const upMacs = (...chips) => `release upload v1.0.0 ${chips.flatMap(chip => macs(chip).map(name => `feed/feed-mac-${chip}/${name}`)).join(' ')} --clobber`;
  assert.deepEqual([both.code, both.uploads], [0, `${upMacs('x64', 'arm64')}\nrelease upload v1.0.0 out/latest-linux.yml out/latest-mac.yml out/latest.yml --clobber`]);
  // The whole job: a line nobody expected in any build's feed stops it before one file goes up.
  assert.equal((await go(['x64', 'arm64'], '', job)).uploads, `${upload(names)}\n${both.uploads}`);
  for (const odd of ['feed-windows-x64/latest.yml', 'feed-windows-arm64/latest.yml', 'feed-linux-x64/latest-linux.yml', 'feed-mac-x64/latest-mac.yml', 'feed-mac-arm64/latest-mac.yml']) {
    const stopped = await go(['x64', 'arm64'], '', job, { odd });
    assert.deepEqual([stopped.code, stopped.uploads], [1, ''], odd); assert.match(stopped.stderr, /update-feed-refused/, odd);
  }
  // A file that is not there, is empty or is a folder stops it before one file goes up, too.
  for (const [from, name] of [...names, ...['x64', 'arm64'].flatMap(chip => macs(chip).map(name => [`feed-mac-${chip}`, name]))]) {
    for (const how of ['gone', 'empty', 'folder']) {
      const stopped = await go(['x64', 'arm64'], '', job, { [how]: `${from}/${name}` });
      assert.deepEqual([stopped.code, stopped.uploads], [1, ''], `${how} ${name}`); assert.ok(stopped.stdout.includes(`did not hand over ${from}/${name}`), `${how} ${name}`);
    }
  }
  for (const chips of [[], ['x64'], ['arm64']]) {
    const nightly = await go(chips, '["a"]');
    const [chip] = chips;
    assert.deepEqual([nightly.code, nightly.uploads], [0, chip
      ? `${upMacs(chip)}\nrelease upload v1.0.0 out/latest-linux.yml out/latest-mac.yml out/latest.yml --clobber`
      : 'release upload v1.0.0 out/latest-linux.yml out/latest.yml --clobber']);
    assert.match(nightly.stdout, new RegExp(`::warning::v1\\.0\\.0 goes out without the Mac files for ${['x64', 'arm64'].filter(c => c !== chip).join(' ')}:`));
    // One chip's build brings files under the other's names: they never reach the release.
    if (chip) {
      const other = chip === 'x64' ? 'arm64' : 'x64';
      assert.equal((await go(chips, '["a"]', block, { extra: ['feed-mac-' + chip, macs(other)] })).uploads, nightly.uploads);
    }
    const stable = await go(chips, '', job);
    assert.deepEqual([stable.code, stable.uploads], [1, '']);
  }
  // What GitHub reads, proven on GitHub: neither a failed nor a machineless Mac job may skip the feeds, the publish or mark the run failed.
  const feed = yaml.slice(yaml.indexOf('\n  feed:'));
  assert.match(feed, /if: \$\{\{ !cancelled\(\) && .*needs\.installer\.result == 'success' && needs\.appimage\.result == 'success' \}\}/);
  const nightly = await readFile(path.join(root, '.github/workflows/nightly.yaml'), 'utf8');
  // A Mac job that got no machine ends the installers job "abandoned", and its outputs are lost: publish may ask it nothing.
  assert.match(nightly, /\n  publish:\n    needs: \[gate, release, installers\]\n    if: \$\{\{ !cancelled\(\) && needs\.release\.result == 'success' \}\}/);
  assert.doesNotMatch(nightly, /needs\.installers\.outputs/);
  assert.match(nightly, /\n  failed:\n    needs: .*\n    if: \$\{\{ !cancelled\(\) && needs\.publish\.result != 'success' && /);
});

test('a stable release\'s run is green only when its draft holds every file', async () => {
  const yaml = await readFile(path.join(root, '.github/workflows/windows-installer.yaml'), 'utf8'), feed = yaml.slice(yaml.indexOf('\n  feed:')), blocks = runBlocks(feed, '');
  // A nightly's own publish job checks its draft, and it may go out without a Mac chip.
  assert.match(feed, /\n      - name: The draft holds every file, and its feeds name them\n        if: inputs\.ref == ''\n/);
  assert.equal(blocks.length, 5); assert.match(blocks[4], /check-draft/);
  const go = async (LOST = '', EXTRA = '') => {
    const dir = await mkdtemp(path.join(os.tmpdir(), 'release-feed-')), draft = path.join(dir, 'draft');
    try {
      await mkdir(draft); await mkdir(path.join(dir, 'scripts'));
      for (const file of ['package.json', 'scripts/nightly.mjs', 'scripts/candidate-version.mjs', 'scripts/merge-latest.mjs']) await copyFile(path.join(root, file), path.join(dir, file));
      for (const [build, sums, feedFile] of [['windows-x64', 'x64', 'latest.yml'], ['windows-arm64', 'arm64', 'latest.yml'], ['linux-x64', 'linux-x64', 'latest-linux.yml'], ['mac-x64', 'mac-x64', 'latest-mac.yml'], ['mac-arm64', 'mac-arm64', 'latest-mac.yml']]) {
        const from = path.join(dir, 'feed', 'feed-' + build), own = updateFiles('1.0.0', build), sha = (kind, name) => createHash(kind).update(name).digest(kind === 'sha512' ? 'base64' : 'hex');
        await mkdir(from, { recursive: true });
        for (const name of own) await writeFile(path.join(from, name), name);
        if (build !== 'linux-x64') await writeFile(path.join(from, own[0] + '.blockmap'), 'map');
        await writeFile(path.join(from, 'SHA256SUMS-' + sums), own.map(name => `${sha('sha256', name)}  ${name}\n`).join(''));
        await writeFile(path.join(from, feedFile), `version: 1.0.0\nfiles:\n${own.map(name => `  - url: ${name}\n    sha512: ${sha('sha512', name)}\n    size: ${name.length}\n`).join('')}path: ${own[0]}\nsha512: ${sha('sha512', own[0])}\nreleaseDate: '2026-12-26T00:00:00.000Z'\n`);
      }
      // A GitHub that keeps what it is sent, except the file named LOST.
      await writeFile(path.join(dir, 'gh'), `#!/bin/bash
case "$*" in
  "release view"*) echo "true $REF" ;;
  "release upload"*) for f in "\${@:4}"; do [ ! -f "$f" ] || [ "\${f##*/}" = "$LOST" ] || cp "$f" "${draft}/"; done ;;
  api*digest*) ;;
  api*) cd "${draft}"; [ -z "$EXTRA" ] || touch "$EXTRA"; echo "[$(stat -c '{"name":"%n","size":%s}' * | paste -sd,)]" ;;
esac
`, { mode: 0o755 });
      const { code = 0, stdout } = await run('bash', ['-ec', blocks.map(block => `(${block}\n)`).join('\n')], { cwd: dir, env: { ...process.env, PATH: `${dir}:${process.env.PATH}`, TAG: 'v1.0.0', NOTES: '', WINDOWS_X64: '1', WINDOWS_ARM64: '2', LINUX_X64: '3', REF: head, GITHUB_REPOSITORY: 'o/r', LOST, EXTRA } }).catch(error => error);
      return [code, [...stdout.matchAll(/::error::(.*)/g)].map(m => m[1])];
    } finally { await rm(dir, { recursive: true, force: true }); }
  };
  assert.deepEqual(await go(), [0, []]);
  for (const name of draftFiles('1.0.0')) {
    const [code, said] = await go(name);
    assert.equal(code, 1, name); assert.ok(said.includes(`${name} is not on the draft`), `${name}: ${said}`);
  }
  assert.deepEqual(await go('', 'other.exe'), [1, ['other.exe is on the draft, and nothing checks it']]);
});

test('publish: an already public release is only checked; a draft goes out only when still the newest code', async () => {
  const yaml = await readFile(path.join(root, '.github/workflows/nightly.yaml'), 'utf8');
  const [commit] = runBlocks(yaml, 'npm pkg set "version=$VERSION"'), [publish] = runBlocks(yaml, 'publish-check'), [check] = runBlocks(yaml, 'FETCH_HEAD');
  const releases = list => JSON.stringify(list.map(([tagName, isDraft]) => ({ tagName, isDraft })));
  const held = (chips, body = releaseBody(['One change'], head)) => JSON.stringify({ assets: draftFiles('0.1.9-beta.23', chips).map(name => ({ name })), body });
  const go = async ({ tagged, keepsTags, movedAfter, goneAfter, ...env }) => {
    // The step commits and pushes, so it runs in a scratch repo with a bare origin.
    const dir = await mkdtemp(path.join(os.tmpdir(), 'nightly-publish-')), work = path.join(dir, 'work'), origin = path.join(dir, 'origin.git');
    const git = (...args) => run('git', args, { cwd: work }).then(r => r.stdout.trim());
    try {
      await fakeGh(dir);
      await run('git', ['init', '-q', '--bare', origin]);
      if (keepsTags) await writeFile(path.join(origin, 'hooks/update'), '#!/bin/bash\n[[ $3 != 000000* ]]\n', { mode: 0o755 }); // refuses a delete
      await run('git', ['init', '-q', work]);
      await mkdir(path.join(work, 'scripts')); await mkdir(path.join(work, 'apps/web/src'), { recursive: true });
      for (const file of ['nightly.mjs', 'candidate-version.mjs', 'merge-latest.mjs']) await copyFile(path.join(root, 'scripts', file), path.join(work, 'scripts', file));
      await writeFile(path.join(work, 'package.json'), JSON.stringify({ name: 'p', type: 'module', version: '0.1.9-beta.22' }, null, 2) + '\n');
      await writeFile(path.join(work, 'apps/web/src/whats-new.mjs'), 'export const WHATS_NEW = {};\n');
      await git('add', '.'); await git('-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-qm', 'main');
      await git('remote', 'add', 'origin', origin);
      const main = await git('rev-parse', 'HEAD'), tag = 'refs/tags/v0.1.9-beta.23';
      await git('push', '-q', 'origin', 'HEAD:refs/heads/main');
      if (tagged === 'main') await git('push', '-q', 'origin', `HEAD:${tag}`);
      if (tagged && tagged !== 'main') { // what a try cut off between its push and its publish leaves; 'other files': the same with one more
        const source = JSON.parse(await readFile(path.join(work, 'package.json'), 'utf8'));
        await writeFile(path.join(work, 'package.json'), JSON.stringify({ ...source, version: '0.1.9-beta.23' }, null, 2) + '\n');
        await writeFile(path.join(work, 'apps/web/src/whats-new.mjs'), whatsNewSource('0.1.9-beta.23', ['One change']) + '\n');
        if (tagged === 'other files') await writeFile(path.join(work, 'more.mjs'), '1;\n');
        await git('add', '.'); await git('-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-qm', 'nightly version commit for v0.1.9-beta.23');
        await git('push', '-q', 'origin', `HEAD:${tag}`); await git('checkout', '-q', main);
      }
      const at = (...args) => run('git', ['-C', origin, ...args]).then(r => r.stdout.trim());
      const before = await at('for-each-ref', '--format=%(objectname)', tag);
      // Each step is a shell of its own, as on GitHub.
      const shell = `bash -ec "$COMMIT"; bash -ec "$PUBLISH"; ${movedAfter ? 'git push -qf origin "$HEAD_SHA:refs/tags/$TAG"; ' : ''}${goneAfter ? 'git push -q origin ":refs/tags/$TAG"; ' : ''}bash -ec "$SHAKY_GIT$CHECK"`;
      const result = await run('bash', ['-ec', shell], { cwd: work, env: { ...process.env, PATH: `${dir}:${process.env.PATH}`, TAG: 'v0.1.9-beta.23', VERSION: '0.1.9-beta.23', NOTES: '["One change"]', COMMIT: commit, PUBLISH: publish, CHECK: check, SHAKY_GIT: env.SHAKY ? 'git() { if [ "$1" = fetch ] && [ -z "$once" ]; then once=1; return 1; fi; command git "$@"; }\n' : '',
        HELD: held(['x64', 'arm64']), STAMP: 'nightly version commit for', RUNNER_TEMP: dir, HEAD_SHA: main, TARGET: main, BASE: main, GITHUB_REPOSITORY: 'o/r', ON_MAIN: 'ahead', COMPARE: 'ahead', ...env } })
        .then(r => ({ ...r, code: 0 }), error => error);
      const after = await at('for-each-ref', '--format=%(objectname)', tag);
      return { ...result, main, before, after, notes: await readFile(path.join(dir, 'body.md'), 'utf8').catch(() => ''), edits: (await calls(dir)).filter(call => call.startsWith('release edit')), waits: (await calls(dir)).filter(call => call.startsWith('sleep')),
        ...after && after !== before && after !== main && { parent: await at('rev-parse', after + '^'), subject: await at('log', '-1', '--format=%s', after),
          version: JSON.parse(await at('show', after + ':package.json')).version, whatsNew: await at('show', after + ':apps/web/src/whats-new.mjs') } };
    } finally { await rm(dir, { recursive: true, force: true }); }
  };
  // A retry after the feed check failed: nothing is written, and the job goes on to the feed check.
  const retry = await go({ DRAFT: 'false', tagged: 'version', RELEASES: releases([['v0.1.9-beta.23', false]]) });
  assert.equal(retry.code, 0); assert.deepEqual(retry.edits, []); assert.match(retry.stdout, /already published; only its tag and feeds are checked/);
  assert.equal(retry.after, retry.before);
  // Its tag has to hold the version commit's files, on a retry and right after publishing.
  for (const tagged of ['main', 'other files']) {
    const wrong = await go({ DRAFT: 'false', tagged, RELEASES: releases([['v0.1.9-beta.23', false]]) });
    assert.deepEqual([wrong.code, wrong.edits, wrong.after], [1, [], wrong.before], tagged); assert.match(wrong.stdout, /::error::v0\.1\.9-beta\.23 is public, but its tag is on .*A rerun will not help/, tagged);
  }
  const untagged = await go({ DRAFT: 'false', RELEASES: releases([['v0.1.9-beta.23', false]]) });
  assert.equal(untagged.code, 1); assert.match(untagged.stdout, /its tag could not be read\. Rerun the failed jobs/); assert.deepEqual(untagged.waits, ['sleep 10', 'sleep 10']);
  // One failed read is tried again.
  const shaky = await go({ DRAFT: 'false', tagged: 'version', SHAKY: '1', RELEASES: releases([['v0.1.9-beta.23', false]]) });
  assert.deepEqual([shaky.code, shaky.waits], [0, ['sleep 10']]);
  // A rerun after stable v0.1.9 went out: refused, the draft named, nothing written.
  const late = await go({ DRAFT: 'true', COMPARE: 'behind', RELEASES: releases([['v0.1.9-beta.22', false], ['v0.1.9', false], ['v0.1.9-beta.23', true]]) });
  assert.equal(late.code, 1); assert.deepEqual(late.edits, []);
  assert.match(late.stdout, /::error::Draft v0\.1\.9-beta\.23 \(https:\/\/example\.invalid\/v0\.1\.9-beta\.23\) stays unpublished: v0\.1\.9, newer than v0\.1\.9-beta\.23, is already published\. Nothing was deleted\./);
  const draft = { DRAFT: 'true', RELEASES: releases([['v0.1.9-beta.22', false], ['v0.1.9-beta.23', true]]) }, edit = ['release edit v0.1.9-beta.23 -R o/r --draft=false'];
  // Its number was used again: the draft there is a newer run's.
  const other = await go({ ...draft, TARGET: old });
  assert.equal(other.code, 1); assert.deepEqual(other.edits, []); assert.match(other.stdout, /it is another run's/);
  for (const stopped of [late, other]) assert.equal(stopped.after, '', 'a build that does not go out gets no tag');
  const fresh = await go(draft);
  assert.equal(fresh.code, 0); assert.deepEqual(fresh.edits, edit);
  for (const [how, said] of [[{ movedAfter: true }, /its tag is on /], [{ goneAfter: true }, /its tag could not be read/]]) {
    const changed = await go({ ...draft, ...how });
    assert.equal(changed.code, 1); assert.deepEqual(changed.edits, edit); assert.match(changed.stdout, said);
  }
  // Its tag: one commit on main's, with the version and the update list written in.
  assert.deepEqual([fresh.parent, fresh.version, fresh.subject], [fresh.main, '0.1.9-beta.23', 'nightly version commit for v0.1.9-beta.23']);
  assert.match(fresh.whatsNew, /One change/);
  // A Mac chip's files are missing: the draft's notes say so before it goes public, and a rerun leaves them as they are.
  const oneMac = await go({ ...draft, HELD: held(['x64']) });
  assert.equal(oneMac.code, 0); assert.match(oneMac.notes, /^This beta has no download for Apple chip Macs\. The next beta should have it\.$/m);
  assert.deepEqual(oneMac.edits.map(call => call.replace(/ \S+body\.md$/, '')), ['release edit v0.1.9-beta.23 -R o/r --notes-file', ...edit]);
  const again = await go({ ...draft, HELD: held(['x64'], oneMac.notes) });
  assert.equal(again.code, 0); assert.deepEqual(again.edits, edit);
  // The line can't be written: the draft stays unpublished, with no tag.
  const unsaid = await go({ ...draft, HELD: held(['x64']), EDIT_FAILS: '1' });
  assert.deepEqual([unsaid.code, unsaid.after, unsaid.edits.length], [1, '', 1]);
  // Publishing failed: the tag comes off a release that is still a draft, and stays on one that went public or can't be read.
  const refused = await go({ ...draft, EDIT_FAILS: '1', AFTER: 'true' });
  assert.deepEqual([refused.code, refused.after], [1, '']); assert.match(refused.stdout, /its tag was taken off again/);
  const stuck = await go({ ...draft, keepsTags: true, EDIT_FAILS: '1', AFTER: 'true' });
  assert.equal(stuck.code, 1); assert.ok(stuck.after); assert.match(stuck.stdout, /its tag could not be taken off/);
  const lost = await go({ ...draft, EDIT_FAILS: '1', AFTER: 'false' });
  assert.equal(lost.code, 0); assert.ok(lost.after);
  // GitHub finishes the publish after the error: seen on a later look, and the public release keeps its tag.
  for (const [AFTER, waits] of [['true false', 1], ['true true false', 2], ['unreadable false', 1]]) {
    const finished = await go({ ...draft, EDIT_FAILS: '1', AFTER });
    assert.deepEqual([finished.code, finished.waits], [0, Array(waits).fill('sleep 10')], AFTER); assert.ok(finished.after, AFTER);
  }
  assert.deepEqual(refused.waits, ['sleep 10', 'sleep 10'], 'three looks before the tag comes off');
  // Someone moved the tag meanwhile: it is not this step's to take off.
  const moved = await go({ ...draft, MOVE_TAG: '1', EDIT_FAILS: '1', AFTER: 'true' });
  assert.deepEqual([moved.code, moved.after], [1, moved.main]); assert.match(moved.stdout, /its tag could not be taken off/);
  const unknown = await go({ ...draft, EDIT_FAILS: '1', AFTER: 'unreadable' });
  assert.equal(unknown.code, 1); assert.ok(unknown.after); assert.match(unknown.stdout, /its state could not be read, so its tag stays/);
  // A rerun after a try cut off in between publishes on the tag it left; a tag on any other commit, or with any other file, stops it.
  const cut = await go({ ...draft, tagged: 'version' });
  assert.equal(cut.code, 0); assert.equal(cut.after, cut.before); assert.deepEqual(cut.edits, edit);
  for (const wrong of [{ tagged: 'main' }, { tagged: 'version', BASE: old }, { tagged: 'other files' }]) {
    const taken = await go({ ...draft, ...wrong });
    assert.equal(taken.code, 1); assert.deepEqual(taken.edits, []); assert.equal(taken.after, taken.before); assert.match(taken.stdout, /Tag v0\.1\.9-beta\.23 is on /);
  }
});

test('the release takes each build\'s own upload by the id its job gives, kept as long as GitHub allows a rerun (30 days)', async () => {
  const yaml = await readFile(path.join(root, '.github/workflows/windows-installer.yaml'), 'utf8');
  const jobs = Object.fromEntries(yaml.split(/^jobs:\n/m)[1].split(/^(?=  [a-z0-9-]+:\n)/m).map(job => [/[a-z0-9-]+/.exec(job)?.[0], job]));
  const steps = job => job.split(/\n\s*- (?=uses:|name:|run:|id:)/);
  const downloads = steps(jobs.feed).filter(s => s.startsWith('uses: actions/download-artifact')).map(s => [/artifact-ids: \$\{\{ needs\.(.+) \}\}/.exec(s)?.[1], /path: (\S+)/.exec(s)[1], /if: (.+)/.exec(s)?.[1]]);
  // A Mac that handed nothing over is skipped: an empty id would download everything the run has.
  assert.deepEqual(downloads, [
    ['installer.outputs.x64', 'feed/feed-windows-x64', undefined], ['installer.outputs.arm64', 'feed/feed-windows-arm64', undefined], ['appimage.outputs.files', 'feed/feed-linux-x64', undefined],
    ['mac-x64.outputs.files', 'feed/feed-mac-x64', "needs.mac-x64.outputs.files != ''"], ['mac-arm64.outputs.files', 'feed/feed-mac-arm64', "needs.mac-arm64.outputs.files != ''"]]);
  for (const name of ['appimage', 'mac-x64', 'mac-arm64']) assert.match(jobs[name], /\n    outputs:\n      files: \$\{\{ steps\.handed\.outputs\.artifact-id \}\}\n/, name);
  for (const arch of ['x64', 'arm64']) assert.ok(jobs.installer.includes(`\n      ${arch}: \${{ matrix.arch == '${arch}' && steps.handed.outputs.artifact-id || '' }}\n`), arch);
  assert.match(jobs['mac-x64'], /\n    steps: &mac\n/); assert.match(jobs['mac-arm64'], /\n    steps: \*mac\n/);
  const uploads = ['installer', 'appimage', 'mac-x64'].map(name => steps(jobs[name]).filter(s => /^ +id: handed$/m.test(s)));
  assert.deepEqual(uploads.map(found => found.map(s => /name: (\S+)/.exec(s)[1].replace(/\$.*/, ''))), [['feed-windows-'], ['feed-linux-x64'], ['feed-mac-']]);
  for (const [s] of uploads) assert.ok(Number(/retention-days: (\d+)/.exec(s)?.[1]) >= 30, s);
  const [named] = runBlocks(yaml, 'did not name the files it handed over');
  for (const [ids, code] of [[['11', '22', '33'], 0], [['11 12', '', '33'], 1], [['11', '', '33'], 1], [['', '', ''], 1], [['11', '22', 'x'], 1]]) {
    const [WINDOWS_X64, WINDOWS_ARM64, LINUX_X64] = ids;
    assert.equal(await run('bash', ['-ec', named], { env: { ...process.env, WINDOWS_X64, WINDOWS_ARM64, LINUX_X64 } }).then(() => 0, error => error.code), code, ids.join());
  }
});

test('a release build restores and saves no package cache', async () => {
  const yaml = await readFile(path.join(root, '.github/workflows/windows-installer.yaml'), 'utf8');
  const nodes = yaml.split(/\n\s*- (?=uses:|name:|run:)/).filter(s => s.startsWith('uses: actions/setup-node'));
  assert.equal(nodes.length, 4, 'Windows, AppImage, Mac and feed');
  for (const step of nodes) assert.match(step, /\n {10}package-manager-cache: false/);
  const caches = nodes.map(step => /\n {10}cache: (.*?)(?: #.*)?(?:\n|$)/.exec(step)?.[1]);
  assert.deepEqual(caches, [...Array(2).fill("${{ env.TAG == '' && 'pnpm' || '' }}"), undefined, undefined], 'only a check run, which has no tag, may use one');
  assert.doesNotMatch(yaml, /uses: actions\/cache/);
  assert.equal(yaml.split("\n    env:\n      TAG: ${{ inputs.tag }}\n").length - 1, 5, 'every build and the feed job know their tag');
});

test('a failed run reports each job\'s result and the release state it read, never a guess', async () => {
  const yaml = await readFile(path.join(root, '.github/workflows/nightly.yaml'), 'utf8');
  const [block] = runBlocks(yaml, 'The next run takes the next free number');
  const go = async env => {
    const dir = await mkdtemp(path.join(os.tmpdir(), 'nightly-failed-'));
    try {
      await fakeGh(dir);
      const out = await run('bash', ['-ec', block], { cwd: dir, env: { ...process.env, PATH: `${dir}:${process.env.PATH}`, TAG: 'v0.1.9-beta.23', HEAD_SHA: head, GITHUB_REPOSITORY: 'o/r', RESULTS: 'gate success, release success, installers failure, publish skipped', ...env } })
        .then(() => assert.fail('the step must fail'), error => error.stdout);
      return { out, calls: await calls(dir) };
    } finally { await rm(dir, { recursive: true, force: true }); }
  };
  const results = 'failed: gate success, release success, installers failure, publish skipped. ';
  const down = await go({ API_DOWN: '1' }), draft = await go({ STATE: 'true https://example.invalid/r' });
  assert.match(down.out, new RegExp(`${results}Release v0\\.1\\.9-beta\\.23's state could not be read; look before deleting anything`));
  for (const { calls } of [down, draft]) assert.ok(!calls.some(call => call.includes('git/refs')), 'a failed nightly gets no tag');
  // Publish was cut off after its tag push: the tag is named, and nobody is told that deleting the draft frees the number.
  const left = await go({ STATE: 'true https://example.invalid/r', TAG_REF: 'refs/tags/v0.1.9-beta.23' });
  assert.match(left.out, /its tag exists, so installed nightlies get an update error: rerun the failed jobs\./); assert.doesNotMatch(left.out, /used again/);
  assert.match((await go({ STATE: 'true https://example.invalid/r', TAG_REF: 'unreadable' })).out, /Whether its tag exists could not be read\./);
  // An installer retry refused on a public release: the results say installers failed, the state says public; no feed blame.
  const pub = await go({ STATE: 'false https://example.invalid/r' });
  assert.match(pub.out, new RegExp(`${results}Release v0\\.1\\.9-beta\\.23 \\(https://example\\.invalid/r\\) is public\\. `));
  assert.doesNotMatch(pub.out, /feed/);
  assert.match((await go({ STATE: '' })).out, /No release v0\.1\.9-beta\.23 exists\./);
  assert.match((await go({ STATE: 'true https://example.invalid/r' })).out, /Draft v0\.1\.9-beta\.23 \(https:\/\/example\.invalid\/r\) stays unpublished and holds its number; /);
  assert.match((await go({ TAG: '' })).out, /Nightly \(no version\) failed: .*No version was taken\./);
});

test('only a dispatch starts the nightly: the server timer or a hand run, never GitHub\'s own schedule', async () => {
  // GitHub's schedule ran hours late on this repo and cut a build the timer had not asked for.
  const yaml = await readFile(path.join(root, '.github/workflows/nightly.yaml'), 'utf8');
  const on = /^on:\n((?: .*\n|\n)*)/m.exec(yaml)[1];
  assert.match(on, /^  workflow_dispatch:/m);
  assert.doesNotMatch(on, /^  schedule:/m);
});

test('a job that installs packages can only read: write is named by the jobs that use it, and none of them installs', async () => {
  const jobs = async (file) => {
    const yaml = await readFile(path.join(root, '.github/workflows', file), 'utf8'), [top, rest] = yaml.split(/^jobs:\n/m);
    assert.match(top, /^permissions:\n  contents: read$/m, file);
    assert.doesNotMatch(top, /^  [a-z-]+: write/m, file);
    return rest.split(/^(?=  [a-z0-9-]+:\n)/m).filter(job => /^  [a-z0-9-]+:\n/.test(job)).map(job => ({ name: /[a-z0-9-]+/.exec(job)[0], job, writes: /^    permissions:.*\n      contents: write/m.test(job) }));
  };
  const builds = await jobs('windows-installer.yaml'), nightly = await jobs('nightly.yaml');
  assert.deepEqual(builds.map(({ name, writes }) => [name, writes]), [['source', true], ['installer', false], ['appimage', false], ['mac-x64', false], ['mac-arm64', false], ['feed', true]]);
  for (const { name, job } of builds.slice(1, 5)) assert.doesNotMatch(job, /^    permissions:/m, `${name} takes the file's read`);
  assert.deepEqual(nightly.filter(({ writes }) => writes).map(({ name }) => name), ['gate', 'release', 'installers', 'publish', 'failed']);
  // These only read through git, or not at all: no token is left in the checkout.
  for (const [list, name] of [[builds, 'feed'], [nightly, 'gate'], [nightly, 'release']]) assert.match(list.find(job => job.name === name).job, /persist-credentials: false/, name);
  for (const { name, job, writes } of [...builds, ...nightly]) {
    if (writes) assert.doesNotMatch(job, /pnpm|npm (install|ci|exec)|npx/, name);
    else assert.doesNotMatch(job, /gh release (upload|create|edit|delete)|git push/, name);
  }
});
