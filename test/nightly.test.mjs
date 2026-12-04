// The scheduled nightly's decisions: whether to cut, which version, and which update lines it carries.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { nextNightly, parseTags, nightlyNotes, whatsNewSource, releaseBody } from '../scripts/nightly.mjs';
import { candidateVersion } from '../scripts/candidate-version.mjs';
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
  assert.deepEqual(nextNightly({ version: '0.1.9-beta.20', head, tests: green, tags, released: ['v0.1.9-beta.21', 'v0.1.8'] }),
    { version: '0.1.9-beta.23', tag: 'v0.1.9-beta.23', last: 'v0.1.9-beta.21' });
  // Never below package.json's own number, and the first nightly of a version starts at 1.
  // A draft whose tag step failed has no tag yet: its number is still taken.
  assert.equal(nextNightly({ version: '0.1.9-beta.20', head, tests: green, tags, released: [], drafts: ['v0.1.9-beta.23'] }).version, '0.1.9-beta.24');
  assert.equal(nextNightly({ version: '0.1.9-beta.30', head, tests: green, tags, released: [] }).version, '0.1.9-beta.31');
  assert.deepEqual(nextNightly({ version: '0.2.0', head, tests: green, tags, released: ['v0.1.9-beta.22'] }),
    { version: '0.2.0-beta.1', tag: 'v0.2.0-beta.1', last: null });
});

test('refuses when main is red, its head is untested or still testing, or main is unchanged since the last nightly', () => {
  const at = tests => nextNightly({ version: '0.1.9-beta.22', head, tests, tags, released: ['v0.1.9-beta.21'] });
  assert.match(at({ headSha: head, conclusion: 'failure' }).stop, /not green: Tests failure/);
  assert.match(at({ headSha: head, conclusion: 'cancelled' }).stop, /not green/);
  assert.match(at({ headSha: head, status: 'in_progress', conclusion: '' }).stop, /still in_progress after an hour/);
  assert.match(at(null).stop, /has no Tests push run/);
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
    const next = await run(process.execPath, ['scripts/nightly.mjs', 'next', head, JSON.stringify([green]), lsRemote, '[{"tagName":"v0.1.9-beta.22","isDraft":false},{"tagName":"v0.1.9-beta.40","isDraft":true}]'], { cwd: root });
    assert.match(next.stdout, /^go=false\nstop=main is unchanged/);
    const fresh = await run(process.execPath, ['scripts/nightly.mjs', 'next', head, JSON.stringify([green]), lsRemote, '[{"tagName":"v0.1.9-beta.21","isDraft":false},{"tagName":"v0.1.9-beta.40","isDraft":true}]'], { cwd: root });
    assert.equal(fresh.stdout, 'go=true\nversion=0.1.9-beta.41\ntag=v0.1.9-beta.41\nlast=v0.1.9-beta.21\n');
  } finally { await rm(dir, { recursive: true, force: true }); }
  // The popup reads the release body's list items.
  assert.equal(releaseBody(['one', 'two'], head), `- one\n- two\n\nBuilt from ${head} by the nightly.\n`);
});

test('a build version is a candidate with no tag, or a nightly beta with its own tag', () => {
  assert.equal(candidateVersion('0.1.9-beta.22', '0.1.9-beta.23', 'v0.1.9-beta.23'), '0.1.9-beta.23');
  assert.equal(candidateVersion('0.1.9', '0.1.9-beta.1', 'v0.1.9-beta.1'), '0.1.9-beta.1');
  assert.throws(() => candidateVersion('0.1.9-beta.22', '0.1.9-beta.23'), /nightly-needs-its-tag/);
  assert.throws(() => candidateVersion('0.1.9-beta.22', '0.1.9-beta.23', 'v0.1.9-beta.24'), /nightly-needs-its-tag/);
  assert.throws(() => candidateVersion('0.1.5', '0.1.5-rc.1', 'v0.1.5-rc.1'), /candidate-attaches-nothing/);
  for (const wanted of ['0.1.8-beta.1', '0.1.9-beta.0', '0.1.9-beta.01', '0.1.9-beta.1 ', 'v0.1.9-beta.1']) {
    assert.throws(() => candidateVersion('0.1.9-beta.22', wanted, 'v' + wanted), /not-a-candidate/, JSON.stringify(wanted));
  }
});
