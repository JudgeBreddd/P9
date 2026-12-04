// The scheduled nightly's decisions: whether to cut, which version, and which update lines it carries.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { nextNightly, parseTags, nightlyNotes, whatsNewSource, releaseBody, docsOnly, testsPoll, checkDraft, draftFiles } from '../scripts/nightly.mjs';
import { candidateVersion, buildVersion } from '../scripts/candidate-version.mjs';
import { pathToFileURL } from 'node:url';
import { root } from './helpers.mjs';

const head = 'a'.repeat(40), old = 'b'.repeat(40), green = { headSha: head, conclusion: 'success' };
const lsRemote = [
  `${'1'.repeat(40)}\trefs/tags/v0.1.9-beta.21`, `${old}\trefs/tags/v0.1.9-beta.21^{}`,
  `${'2'.repeat(40)}\trefs/tags/v0.1.9-beta.22`, `${head}\trefs/tags/v0.1.9-beta.22^{}`,
  `${'3'.repeat(40)}\trefs/tags/v0.1.9-beta.9`, `${'4'.repeat(40)}\trefs/tags/v0.1.8`, `${'5'.repeat(40)}\trefs/tags/v0.1.9-beta.x`,
].join('\n');
const tags = parseTags(lsRemote);

test('next version is the highest beta tag plus one, drafts included', () => {
  assert.equal(tags.get('v0.1.9-beta.22'), head, 'an annotated tag resolves to its commit');
  // beta.22 is a draft from a failed run (not released): its number is skipped, and main is not "unchanged" against it.
  assert.deepEqual(nextNightly({ version: '0.1.9-beta.20', head, tests: green, tags, released: ['v0.1.9-beta.21', 'v0.1.8'], compare: 'ahead' }),
    { version: '0.1.9-beta.23', tag: 'v0.1.9-beta.23', last: 'v0.1.9-beta.21' });
  // Never below package.json's own number, and the first nightly of a version starts at 1.
  // A draft whose tag step failed has no tag yet: its number is still taken.
  assert.equal(nextNightly({ version: '0.1.9-beta.20', head, tests: green, tags, released: [], drafts: ['v0.1.9-beta.23'] }).version, '0.1.9-beta.24');
  assert.equal(nextNightly({ version: '0.1.9-beta.30', head, tests: green, tags, released: [] }).version, '0.1.9-beta.31');
  assert.deepEqual(nextNightly({ version: '0.2.0', head, tests: green, tags, released: ['v0.1.9-beta.22'] }),
    { version: '0.2.0-beta.1', tag: 'v0.2.0-beta.1', last: null });
});

test('refuses when main is red, its head is untested or still testing, or main is unchanged since the last nightly', () => {
  const at = (tests, docs = false) => nextNightly({ version: '0.1.9-beta.22', head, tests, docs, tags, released: ['v0.1.9-beta.21'], compare: 'ahead' });
  assert.match(at({ headSha: head, conclusion: 'failure' }).stop, /not green: Tests failure/);
  assert.match(at({ headSha: head, conclusion: 'cancelled' }).stop, /not green/);
  assert.match(at({ headSha: head, status: 'in_progress', conclusion: '' }).stop, /still in_progress after an hour/);
  assert.match(at(null).stop, /no Tests push run for main's head .* appeared within the hour/);
  assert.match(at(null, true).stop, /changed only Markdown, which runs no Tests/);
  assert.throws(() => at({ headSha: old, conclusion: 'success' }), /not for main's head/);
  assert.match(nextNightly({ version: '0.1.9-beta.22', head, tests: green, tags, released: ['v0.1.9-beta.21', 'v0.1.9-beta.22'] }).stop,
    /unchanged since v0\.1\.9-beta\.22/);
  assert.throws(() => nextNightly({ version: '0.1.9-beta.22', head: 'main', tests: green, tags, released: [] }), /bad-input/);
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
    const run = promisify(execFile);
    const before = path.join(dir, 'before.mjs');
    await writeFile(before, whatsNewSource('0.1.9-beta.22', ['Say "hi" `now` $HOME']));
    const { stdout } = await run(process.execPath, ['scripts/nightly.mjs', 'notes', before, path.join(root, 'apps/web/src/whats-new.mjs')], { cwd: root });
    const { WHATS_NEW: coming } = await import(pathToFileURL(path.join(root, 'apps/web/src/whats-new.mjs')).href);
    assert.deepEqual(JSON.parse(stdout), coming.changes);
    const next = await run(process.execPath, ['scripts/nightly.mjs', 'next', head, JSON.stringify([green]), 'false', lsRemote, '[{"tagName":"v0.1.9-beta.22","isDraft":false},{"tagName":"v0.1.9-beta.40","isDraft":true}]', 'identical'], { cwd: root });
    assert.match(next.stdout, /^go=false\nstop=main is unchanged/);
    const releases = '[{"tagName":"v0.1.9-beta.21","isDraft":false},{"tagName":"v0.1.9-beta.40","isDraft":true}]';
    const fresh = await run(process.execPath, ['scripts/nightly.mjs', 'next', head, JSON.stringify([green]), 'false', lsRemote, releases, 'ahead'], { cwd: root });
    assert.equal(fresh.stdout, 'go=true\nversion=0.1.9-beta.41\ntag=v0.1.9-beta.41\nlast=v0.1.9-beta.21\n');
    assert.equal((await run(process.execPath, ['scripts/nightly.mjs', 'last', releases], { cwd: root })).stdout, 'v0.1.9-beta.21\n');
    assert.equal((await run(process.execPath, ['scripts/nightly.mjs', 'poll', '[]', 'false'], { cwd: root })).stdout, 'wait\n');
  } finally { await rm(dir, { recursive: true, force: true }); }
  // The popup reads the release body's list items.
  assert.equal(releaseBody(['one', 'two'], head), `- one\n- two\n\nBuilt from ${head} by the nightly.\n`);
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
  const cut = nextNightly({ version: '0.1.9', head, tests: green, tags: at(9998), released: [] });
  assert.equal(cut.version, '0.1.9-beta.9999');
  assert.equal(candidateVersion('0.1.9', cut.version, cut.tag, true), cut.version);
  assert.equal(nextNightly({ version: '0.1.9', head, tests: green, tags: at(9999), released: [] }).stop, 'the 0.1.9-beta numbers are used up (9999): raise package.json\'s version');
});

test('a failed run\'s number stays taken after its draft is deleted, since its tag stays', () => {
  // beta.23 failed: its draft deleted by hand as the failure line allows, its tag kept as it asks.
  const kept = parseTags(`${lsRemote}\n${'6'.repeat(40)}\trefs/tags/v0.1.9-beta.23`);
  assert.equal(nextNightly({ version: '0.1.9-beta.20', head: old, tests: { ...green, headSha: old }, tags: kept, released: ['v0.1.9-beta.22'], compare: 'ahead' }).version, '0.1.9-beta.24');
});

test('never ships a commit that is not ahead of the last nightly', () => {
  for (const compare of ['behind', 'diverged', null]) {
    const answer = nextNightly({ version: '0.1.9-beta.22', head: old, tests: { ...green, headSha: old }, tags, released: ['v0.1.9-beta.22'], compare });
    assert.match(answer.stop, /not ahead of it/, String(compare));
  }
});

test('waits for head\'s Tests run until it finishes or, for a Markdown-only head, at once', () => {
  assert.equal(docsOnly(['OPEN-ITEMS.md', 'docs/a.md']), true);
  for (const files of [['README.md'], ['docs/guide.md'], ['third-party/x.md'], ['a.md', 'scripts/x.mjs'], []]) assert.equal(docsOnly(files), false, files.join());
  // A code merge: not listed yet, then running, then finished.
  assert.deepEqual([[], [{ ...green, status: 'in_progress' }], [{ ...green, status: 'completed' }]].map(list => testsPoll(list[0] ?? null, false)), ['wait', 'wait', 'done']);
  assert.equal(testsPoll(null, true), 'done');
  assert.equal(testsPoll({ ...green, status: 'queued' }, true), 'wait');
});

test('publishes only a draft whose feeds name this version and the files on it', () => {
  const v = '0.1.9-beta.23', exe = arch => `p9-event-horizon-${v}-windows-${arch}.exe`, app = `p9-event-horizon-${v}-linux-x86_64.AppImage`;
  const sha = c => c.repeat(64), assets = draftFiles(v).map(name => ({ name, size: 100, digest: null }));
  Object.assign(assets.find(a => a.name === exe('x64')), { digest: 'sha256:' + sha('a') });
  const entry = name => `  - url: ${name}\n    sha512: x\n    size: 100\n`;
  const files = {
    'latest.yml': `version: ${v}\nfiles:\n${entry(exe('x64'))}${entry(exe('arm64'))}path: ${exe('x64')}\nsha512: x\n`,
    'latest-linux.yml': `version: ${v}\nfiles:\n${entry(app).replace('size: 100\n', 'size: 100\n    blockMapSize: 9\n')}path: ${app}\n`,
    'SHA256SUMS-x64': `${sha('a')}  ${exe('x64')}\n`, 'SHA256SUMS-arm64': `${sha('b')}  ${exe('arm64')}\n`, 'SHA256SUMS-linux-x64': `${sha('c')}  ${app}\n`,
  };
  assert.deepEqual(checkDraft(v, assets, files), []);
  const bad = (change, why) => assert.match(checkDraft(v, assets, { ...files, ...change }).join('\n'), why);
  bad({ 'latest.yml': files['latest.yml'].replace(`version: ${v}`, 'version: 0.1.9-beta.22') }, /latest\.yml does not say version/);
  bad({ 'latest-linux.yml': files['latest-linux.yml'].replaceAll(v, '0.1.9-beta.22') }, /names p9-event-horizon-0\.1\.9-beta\.22-linux.*not on the draft/);
  bad({ 'latest.yml': files['latest.yml'].replace('size: 100', 'size: 99') }, /gives .*x64\.exe 99 bytes/);
  bad({ 'latest.yml': files['latest.yml'].replace(entry(exe('arm64')), '') }, /latest\.yml lists .*x64\.exe, not/);
  bad({ 'SHA256SUMS-x64': `${sha('d')}  ${exe('x64')}\n` }, /SHA256SUMS-x64's .* is not the file on the draft/);
  bad({ 'SHA256SUMS-arm64': '' }, /SHA256SUMS-arm64 does not list/);
  assert.match(checkDraft(v, assets.filter(a => a.name !== 'latest.yml'), files).join(), /latest\.yml is not on the draft/);
});
