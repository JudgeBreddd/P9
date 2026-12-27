// Worker folders (sprint spec A1, A2, A4, A6, A7; SECURITY.md § Worker folders), against throwaway repositories made here.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { createWorkerFolders, git, gitFacts, remoteOk, setupShell } from '../apps/server/worker-folders.mjs';
import { authority } from '../apps/server/authority.mjs';
import { setupRoutes } from '../apps/server/setup-routes.mjs';
import { daemon, http, authenticated, root } from './helpers.mjs';
import { Client } from '../node_modules/.pnpm/node_modules/@modelcontextprotocol/sdk/dist/esm/client/index.js';
import { StdioClientTransport } from '../node_modules/.pnpm/node_modules/@modelcontextprotocol/sdk/dist/esm/client/stdio.js';

const ID = '0123abcd-0000-4000-8000-000000000001';
const g = (cwd, ...args) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', '-c', 'init.defaultBranch=main', ...args], { cwd, encoding: 'utf8' }).trim();
const write = (file, text) => { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, text); };
// A bare "remote" with main, and the owner's clone of it: on a branch of their own, with a commit only they have and an unsaved file.
function repos(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'p9-wf-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const remote = path.join(dir, 'remote.git'), owner = path.join(dir, 'owner'), home = path.join(dir, 'sprints');
  g(dir, 'init', '--bare', '-b', 'main', remote);
  g(dir, 'clone', '-q', remote, owner);
  write(path.join(owner, 'a.txt'), 'one\n'); g(owner, 'add', 'a.txt'); g(owner, 'commit', '-qm', 'first'); g(owner, 'push', '-q', 'origin', 'main');
  g(owner, 'checkout', '-qb', 'mine'); write(path.join(owner, 'mine.txt'), 'x\n'); g(owner, 'add', 'mine.txt'); g(owner, 'commit', '-qm', 'mine');
  write(path.join(owner, 'unsaved.txt'), 'wip\n');
  return { dir, remote, owner, home };
}
const ownerState = (owner) => [g(owner, 'rev-parse', 'HEAD'), g(owner, 'branch', '--show-current'), g(owner, 'status', '--porcelain'), g(owner, 'branch', '--list'), g(owner, 'worktree', 'list', '--porcelain')].join('\n');
// Land a worker's branch on the remote's main the way a squash merge does: one new commit with its files.
function squash(dir, remote, branch, name) {
  const land = path.join(dir, 'land-' + name);
  g(dir, 'clone', '-q', remote, land);
  g(land, 'fetch', '-q', 'origin', branch + ':' + branch);
  g(land, 'merge', '-q', '--squash', branch); g(land, 'commit', '-qm', 'squash ' + name); g(land, 'push', '-q', 'origin', 'main');
}

test('Worker folders A7: gitFacts reads the commit, the files changed against the main line, unsaved changes, and whether a commit is in it (squash merges too)', { timeout: 60000 }, async (t) => {
  const { dir, remote, owner } = repos(t);
  assert.equal(await gitFacts(dir), null, 'not a repository');
  const facts = await gitFacts(owner);
  assert.equal(facts.commit, g(owner, 'rev-parse', 'HEAD'));
  assert.equal(facts.main, 'refs/remotes/origin/main');
  assert.deepEqual(facts.changed, ['mine.txt']);
  assert.equal(facts.dirty, true, 'an untracked file is unsaved work');
  assert.equal(await facts.inMain(g(owner, 'rev-parse', 'origin/main')), true, 'an ancestor of the main line');
  assert.equal(await facts.inMain(facts.commit), false, 'a commit only the owner has');
  assert.equal(await facts.inMain('--upload-pack=x'), false, 'only a commit id is read');
  g(owner, 'push', '-q', 'origin', 'mine');
  squash(dir, remote, 'mine', 'm');
  g(owner, 'fetch', '-q', 'origin');
  const after = await gitFacts(owner);
  assert.throws(() => g(owner, 'merge-base', '--is-ancestor', facts.commit, 'origin/main'), 'a squash merge made a new commit');
  assert.equal(await after.inMain(facts.commit), true, 'after a squash merge every file the commit changed is the same in the main line');
  fs.rmSync(path.join(owner, 'unsaved.txt'));
  assert.equal((await gitFacts(owner)).dirty, false);
  // Odd file names are read as themselves (git quotes a newline, and trimming loses a leading space): a commit whose
  // odd-named file differs in the main line is not in it.
  const odd = [' lead.txt', ...(process.platform === 'win32' ? [] : ['new\nline.txt'])];
  g(owner, 'checkout', '-qb', 'odd', 'origin/main');
  for (const name of odd) write(path.join(owner, name), 'mine\n');
  g(owner, 'add', '--', ...odd); g(owner, 'commit', '-qm', 'odd');
  const oddCommit = g(owner, 'rev-parse', 'HEAD');
  assert.deepEqual([...(await gitFacts(owner)).changed].sort(), [...odd].sort(), 'changed names are exact');
  const land = path.join(dir, 'land-odd'); g(dir, 'clone', '-q', remote, land);
  for (const name of odd) write(path.join(land, name), 'theirs\n');
  g(land, 'add', '--', ...odd); g(land, 'commit', '-qm', 'theirs'); g(land, 'push', '-q', 'origin', 'main');
  g(owner, 'fetch', '-q', 'origin');
  assert.equal(await (await gitFacts(owner)).inMain(oddCommit), false, 'an odd-named file that differs in the main line is not merged');
  // A pure rename is its old name and its new name: unmerged, the main line still has the old one; squash-merged, neither differs.
  g(owner, 'checkout', '-qb', 'ren', 'origin/main'); g(owner, 'mv', 'a.txt', 'renamed.txt'); g(owner, 'commit', '-qm', 'rename');
  const renCommit = g(owner, 'rev-parse', 'HEAD');
  assert.equal(await (await gitFacts(owner)).inMain(renCommit), false, 'an unmerged pure rename is not in the main line');
  g(owner, 'push', '-q', 'origin', 'ren'); squash(dir, remote, 'ren', 'ren'); g(owner, 'fetch', '-q', 'origin');
  assert.equal(await (await gitFacts(owner)).inMain(renCommit), true, 'a squash-merged rename is in the main line');
  console.log('PASS Worker folders A7');
});

test('Worker folders A1 A2 A4: one clone per sprint in P9\'s folder, a worktree and branch per worker from the main line; the owner\'s folder is untouched; the setup command runs first', { timeout: 60000 }, async (t) => {
  const { remote, owner, home } = repos(t);
  const before = ownerState(owner);
  for (const source of [null, undefined, 'owner']) assert.equal((await createWorkerFolders({ home }).make(ID, 'item-x', source)).error, 'folder-refused', 'no folder is never git\'s own default: ' + source);
  const folders = createWorkerFolders({ home });
  const a = await folders.make(ID, 'item-a', owner, 'echo ready> setup.txt');
  assert.equal(a.error, undefined, a.detail);
  assert.equal(a.folder, path.join(home, ID, 'workers', 'item-a'));
  assert.equal(a.branch, 'sprint/0123abcd/item-a');
  assert.equal(g(a.folder, 'branch', '--show-current'), a.branch);
  assert.equal(g(a.folder, 'rev-parse', 'HEAD'), g(remote, 'rev-parse', 'main'), 'started from the remote\'s main line, not the owner\'s branch');
  assert.equal(g(a.folder, 'remote', 'get-url', 'origin'), remote, 'a push goes where the owner\'s pushes go');
  assert.equal(fs.readFileSync(path.join(a.folder, 'setup.txt'), 'utf8').trim(), 'ready', 'the setup command ran in the new folder');
  assert.equal(ownerState(owner), before, 'the owner\'s branch, commits, unsaved file and worktrees are as they were');
  const b = await folders.make(ID, 'item-b', owner, '');
  assert.notEqual(b.folder, a.folder);
  assert.equal(g(b.folder, 'rev-parse', '--git-common-dir'), g(a.folder, 'rev-parse', '--git-common-dir'), 'one clone for the sprint');
  assert.deepEqual(await folders.make(ID, 'item-a', owner, 'exit 9'), { folder: a.folder, branch: a.branch }, 'the same item returns its folder; setup is not run again');
  assert.equal(await folders.where(ID, 'item-a'), a.folder);
  assert.equal(await folders.where(ID, 'nope'), null);
  // A failing setup: the worker is not started; the folder is kept and the next try runs it again.
  const c = await folders.make(ID, 'item-c', owner, 'echo broke && exit 3');
  assert.equal(c.error, 'setup-failed');
  assert.match(c.detail, /exit code 3[\s\S]*broke/);
  assert.equal((await folders.make(ID, 'item-c', owner, 'exit 0')).folder, path.join(home, ID, 'workers', 'item-c'));
  for (const bad of ['x..y', 'a.lock', '../up', 'Caps']) assert.equal((await folders.make(ID, bad, owner)).error, 'request-refused', bad);
  assert.equal((await folders.make(ID.replace('1', '2'), 'x', path.dirname(owner))).error, 'not-a-repository');
  assert.equal(ownerState(owner), before);
  console.log('PASS Worker folders A1 A2 A4');
});

test('Worker folders A6: clean-up removes only folders with nothing unsaved whose work is in the main line; it keeps and lists the rest', { timeout: 60000 }, async (t) => {
  const { dir, remote, owner, home } = repos(t);
  const folders = createWorkerFolders({ home });
  const work = async (item, file) => { const { folder } = await folders.make(ID, item, owner); write(path.join(folder, file), item + '\n'); g(folder, 'add', file); g(folder, 'commit', '-qm', item); return folder; };
  const merged = await work('merged', 'm.txt'), open = await work('open', 'o.txt'), dirty = await work('dirty', 'd.txt');
  // A worker that committed on its branch and then switched to a merged branch, and one that detached: both are kept
  // with their branches, whatever their folders now show.
  const moved = await work('moved', 'v.txt'), detached = await work('detached', 't.txt');
  g(moved, 'checkout', '-qb', 'elsewhere', 'origin/main'); g(detached, 'checkout', '-q', '--detach', 'origin/main');
  // A worker whose only change is odd-named files the main line does not have: not merged, kept.
  const oddFolder = (await folders.make(ID, 'odd', owner)).folder;
  const odd = [' lead.txt', ...(process.platform === 'win32' ? [] : ['new\nline.txt'])];
  for (const name of odd) write(path.join(oddFolder, name), 'odd\n');
  g(oddFolder, 'add', '--', ...odd); g(oddFolder, 'commit', '-qm', 'odd');
  // A worker whose only change is a pure rename: kept until the rename is in the main line.
  const renamed = (await folders.make(ID, 'renamed', owner)).folder;
  g(renamed, 'mv', 'a.txt', 'renamed.txt'); g(renamed, 'commit', '-qm', 'rename');
  g(merged, 'push', '-q', 'origin', 'HEAD'); squash(dir, remote, 'sprint/0123abcd/merged', 'merged');
  g(dirty, 'push', '-q', 'origin', 'HEAD'); squash(dir, remote, 'sprint/0123abcd/dirty', 'dirty');
  write(path.join(dirty, 'later.txt'), 'not saved\n');
  // A file git ignores does not keep a folder: the merged folder goes with it (SECURITY.md says so, and the button).
  write(path.resolve(merged, g(merged, 'rev-parse', '--git-path', 'info/exclude')), 'local.env\n');
  write(path.join(merged, 'local.env'), 'KEY=1\n');
  assert.equal(g(merged, 'status', '--porcelain'), '', 'git sees nothing unsaved');
  const result = await folders.clean(ID);
  assert.deepEqual(result.removed, ['merged']);
  assert.deepEqual(result.kept.map((k) => [k.item, k.why]), [['detached', 'not on its sprint branch'], ['dirty', 'unsaved changes'], ['moved', 'not on its sprint branch'], ['odd', 'not in the main line'], ['open', 'not in the main line'], ['renamed', 'not in the main line']]);
  assert.ok(result.kept.every((k) => k.bytes > 0 && fs.existsSync(k.folder)));
  const clone = path.join(home, ID, 'clone');
  assert.equal(fs.existsSync(merged), false);
  assert.deepEqual(g(clone, 'branch', '--list', 'sprint/*', '--format=%(refname:short)').split('\n'), ['sprint/0123abcd/detached', 'sprint/0123abcd/dirty', 'sprint/0123abcd/moved', 'sprint/0123abcd/odd', 'sprint/0123abcd/open', 'sprint/0123abcd/renamed'], 'an unmerged branch is never deleted');
  for (const item of ['moved', 'detached', 'odd']) { g(clone, 'worktree', 'remove', '--force', path.join(home, ID, 'workers', item)); g(clone, 'branch', '-D', 'sprint/0123abcd/' + item); }
  // Saved and merged at last: everything goes, the clone too.
  fs.rmSync(path.join(dirty, 'later.txt'));
  g(open, 'push', '-q', 'origin', 'HEAD'); squash(dir, remote, 'sprint/0123abcd/open', 'open');
  g(renamed, 'push', '-q', 'origin', 'HEAD'); squash(dir, remote, 'sprint/0123abcd/renamed', 'renamed');
  assert.deepEqual(await folders.clean(ID), { removed: ['dirty', 'open', 'renamed'], kept: [] });
  assert.equal(fs.existsSync(path.join(home, ID)), false);
  console.log('PASS Worker folders A6');
});

// Close bundles (the owner, 2026-11-22, "Bundle"): at Close, a worker branch whose work is not in the main line is kept as a
// git bundle beside the sprint's notes, and its folder goes. Unsaved work and a folder off its branch are still kept as
// folders (a bundle holds only commits). Clean up without bundle: true is unchanged.
test('Worker folders close bundles: at Close an unmerged branch survives as a bundle beside the notes and its folder goes; unsaved or off-branch folders stay', { timeout: 60000 }, async (t) => {
  const { dir, remote, owner, home } = repos(t);
  const folders = createWorkerFolders({ home });
  const work = async (item, file) => { const { folder } = await folders.make(ID, item, owner); write(path.join(folder, file), item + '\n'); g(folder, 'add', file); g(folder, 'commit', '-qm', item); return folder; };
  const merged = await work('merged', 'm.txt'), open = await work('open', 'o.txt'), dirty = await work('dirty', 'd.txt'), moved = await work('moved', 'v.txt');
  write(path.join(dirty, 'later.txt'), 'not saved\n');
  g(moved, 'checkout', '-qb', 'elsewhere', 'origin/main');
  g(merged, 'push', '-q', 'origin', 'HEAD'); squash(dir, remote, 'sprint/0123abcd/merged', 'merged');
  const tip = g(open, 'rev-parse', 'HEAD');
  write(path.join(home, ID, 'notes', 'open.md'), 'notes\n'); // the sprint's own files share the folder and stay
  const result = await folders.clean(ID, { bundle: true });
  assert.deepEqual(result.removed, ['merged', 'open (kept as bundles/open.bundle)'], 'the page lists it with where it went');
  assert.deepEqual(result.bundled?.map((b) => [b.item, b.branch, b.commit]), [['open', 'sprint/0123abcd/open', tip]]);
  assert.deepEqual(result.kept.map((k) => [k.item, k.why]), [['dirty', 'unsaved changes'], ['moved', 'not on its sprint branch']]);
  const bundle = path.join(home, ID, 'bundles', 'open.bundle');
  assert.equal(result.bundled[0].bundle, bundle);
  assert.equal(fs.existsSync(open), false, 'the bundled folder is gone');
  assert.equal(g(path.join(home, ID, 'clone'), 'branch', '--list', 'sprint/0123abcd/open'), '', 'its branch left the clone');
  const back = path.join(dir, 'back');
  g(dir, 'clone', '-q', '-b', 'sprint/0123abcd/open', bundle, back);
  assert.equal(g(back, 'rev-parse', 'HEAD'), tip, 'cloned from the bundle: the same head');
  assert.equal(fs.readFileSync(path.join(back, 'o.txt'), 'utf8'), 'open\n');
  assert.equal(fs.readFileSync(path.join(home, ID, 'notes', 'open.md'), 'utf8'), 'notes\n');
  // A second Close for the same key (a worker made again under it) never writes over the first bundle.
  const again = await work('open', 'o2.txt'), tip2 = g(again, 'rev-parse', 'HEAD');
  const second = await folders.clean(ID, { bundle: true });
  assert.deepEqual(second.bundled.map((b) => [b.item, path.basename(b.bundle), b.commit]), [['open', 'open~1.bundle', tip2]]);
  assert.equal(g(back, 'bundle', 'list-heads', bundle).split(' ')[0], tip, 'the first bundle is unchanged');
  // Once the rest is saved and settled, the clone goes; the bundles and notes stay.
  fs.rmSync(path.join(dirty, 'later.txt')); g(dirty, 'push', '-q', 'origin', 'HEAD'); squash(dir, remote, 'sprint/0123abcd/dirty', 'dirty');
  g(path.join(home, ID, 'clone'), 'worktree', 'remove', '--force', moved); g(path.join(home, ID, 'clone'), 'branch', '-D', 'sprint/0123abcd/moved', 'elsewhere');
  assert.deepEqual(await folders.clean(ID, { bundle: true }), { removed: ['dirty'], kept: [], bundled: [] });
  assert.deepEqual(fs.readdirSync(path.join(home, ID)).sort(), ['bundles', 'notes']);
  assert.deepEqual(fs.readdirSync(path.join(home, ID, 'bundles')).sort(), ['open.bundle', 'open~1.bundle']);
  // A bundle that cannot be written keeps the folder and its branch; one git will not remove keeps them and drops the bundle.
  const locked = await work('locked', 'l.txt'), blocked = await work('blocked', 'b.txt');
  g(path.join(home, ID, 'clone'), 'worktree', 'lock', locked);
  const real = path.join(home, ID, 'bundles'); fs.renameSync(real, real + '.away'); write(real, 'not a folder\n');
  const failed = await folders.clean(ID, { bundle: true });
  assert.deepEqual([failed.bundled, failed.kept.map((k) => [k.item, k.why])], [[], [['blocked', 'not in the main line; its bundle could not be written'], ['locked', 'not in the main line; its bundle could not be written']]]);
  fs.rmSync(real);
  // #473 FIX1: a bundles folder that is a link (here to a folder outside the sprint) is refused the same way; nothing is
  // written through it and the folders and branches stay.
  const outside = path.join(dir, 'outside'); fs.mkdirSync(outside);
  if (process.platform !== 'win32') {
    fs.symlinkSync(outside, real);
    const linked = await folders.clean(ID, { bundle: true });
    assert.deepEqual([linked.bundled, linked.kept.map((k) => k.item), fs.readdirSync(outside)], [[], ['blocked', 'locked'], []], 'nothing written through the link');
    assert.ok(fs.existsSync(blocked) && fs.existsSync(locked));
    fs.rmSync(real);
  }
  fs.renameSync(real + '.away', real);
  const third = await folders.clean(ID, { bundle: true });
  assert.deepEqual([third.bundled.map((b) => b.item), third.kept.map((k) => [k.item, k.why])], [['blocked'], [['locked', 'git would not remove it']]]);
  assert.deepEqual([fs.existsSync(blocked), fs.existsSync(locked), fs.readdirSync(real).sort()], [false, true, ['blocked.bundle', 'open.bundle', 'open~1.bundle']], 'no bundle left for the folder git kept');
  assert.equal(g(path.join(home, ID, 'clone'), 'branch', '--list', 'sprint/0123abcd/locked', '--format=%(refname:short)'), 'sprint/0123abcd/locked');
  g(path.join(home, ID, 'clone'), 'worktree', 'unlock', locked); g(path.join(home, ID, 'clone'), 'worktree', 'remove', '--force', locked); g(path.join(home, ID, 'clone'), 'branch', '-D', 'sprint/0123abcd/locked');
  console.log('PASS Worker folders close bundles');
});

// A sprint never ends (3): the agent's scratch folder for a worker folder (<tmp>/claude-<uid>/<the folder, each character
// other than a letter or digit as ->) goes with the folder clean-up removes; a kept folder keeps its own. Two folders
// whose names differ only in . _ - share one scratch folder, so a kept one keeps it.
test('Worker folders A6: clean-up removes a removed folder\'s agent scratch folder; a kept folder, and one sharing its name, keep theirs', { timeout: 60000 }, async (t) => {
  const { dir, remote, owner, home } = repos(t);
  const scratch = path.join(dir, 'scratch'), named = (folder) => path.join(scratch, folder.replace(/[^a-zA-Z0-9]/g, '-'));
  const folders = createWorkerFolders({ home, scratch });
  const work = async (item) => { const { folder } = await folders.make(ID, item, owner); write(path.join(folder, item + '.txt'), item + '\n'); g(folder, 'add', '.'); g(folder, 'commit', '-qm', item); return folder; };
  const merged = await work('merged'), open = await work('open'), dotted = await work('a.b'), dashed = await work('a-b');
  for (const [folder, item] of [[merged, 'merged'], [dotted, 'a.b']]) { g(folder, 'push', '-q', 'origin', 'HEAD'); squash(dir, remote, 'sprint/0123abcd/' + item, item); }
  for (const folder of [merged, open, dotted]) write(path.join(named(folder), 'tasks', 'one.output'), 'output\n');
  assert.equal(named(dotted), named(dashed), 'a.b and a-b share one scratch folder');
  write(path.join(scratch, 'unrelated', 'x'), 'x\n');
  const result = await folders.clean(ID);
  assert.deepEqual(result.removed, ['a.b', 'merged']);
  assert.equal(fs.existsSync(named(merged)), false, 'the removed folder\'s scratch went with it');
  assert.ok(fs.existsSync(path.join(named(open), 'tasks', 'one.output')), 'a kept folder keeps its scratch');
  assert.ok(fs.existsSync(path.join(named(dashed), 'tasks', 'one.output')), 'a.b went, but a-b is kept and shares the scratch: it stays');
  assert.ok(fs.existsSync(path.join(scratch, 'unrelated', 'x')), 'another folder\'s scratch is not touched');
  console.log('PASS Worker folders A6 scratch');
});

// A phone signed out while its clean-up runs: the folder begun is finished, scratch included, and no other is touched.
test('Worker folders A6: a sign-out during clean-up leaves no scratch folder behind for a folder already removed, and removes no further one', { timeout: 60000 }, async (t) => {
  const { dir, remote, owner, home } = repos(t);
  const scratch = path.join(dir, 'scratch'), named = (folder) => path.join(scratch, folder.replace(/[^a-zA-Z0-9]/g, '-'));
  const folders = createWorkerFolders({ home, scratch }), all = [];
  for (const item of ['one', 'two', 'tri']) {
    const { folder } = await folders.make(ID, item, owner);
    write(path.join(folder, item + '.txt'), item + '\n'); g(folder, 'add', '.'); g(folder, 'commit', '-qm', item); g(folder, 'push', '-q', 'origin', 'HEAD');
    squash(dir, remote, 'sprint/0123abcd/' + item, item); write(path.join(named(folder), 'tasks', 'one.output'), 'output\n'); all.push(folder);
  }
  const [one, two, tri] = all;
  await assert.rejects(authority.run(() => fs.existsSync(one), () => folders.clean(ID)), /session-ended/); // signed in until the first folder goes
  assert.deepEqual([one, two, tri].map((f) => [fs.existsSync(f), fs.existsSync(named(f))]), [[false, false], [true, true], [true, true]]);
  assert.deepEqual((await folders.clean(ID)).removed, ['tri', 'two'], 'the next press takes the rest');
  assert.equal(fs.existsSync(named(two)), false);
});

// Fix 2 (review of #464): the scratch name is lossy and the scratch place is shared by every folder of this user, so a
// folder outside this sprint can have the same name (here <dir>/sprints-<id>/workers/merged against
// <dir>/sprints/<id>/workers/merged). While any existing folder still gives that name, the scratch stays.
test('Worker folders A6: a removed folder\'s scratch stays while a folder outside the sprint gives the same scratch name', { timeout: 60000 }, async (t) => {
  const { dir, remote, owner, home } = repos(t);
  const scratch = path.join(dir, 'scratch'), named = (folder) => path.join(scratch, folder.replace(/[^a-zA-Z0-9]/g, '-'));
  const folders = createWorkerFolders({ home, scratch });
  const { folder } = await folders.make(ID, 'merged', owner);
  write(path.join(folder, 'm.txt'), 'm\n'); g(folder, 'add', '.'); g(folder, 'commit', '-qm', 'm');
  g(folder, 'push', '-q', 'origin', 'HEAD'); squash(dir, remote, 'sprint/0123abcd/merged', 'merged');
  const other = path.join(dir, 'sprints-' + ID, 'workers', 'merged');
  fs.mkdirSync(other, { recursive: true });
  assert.equal(named(other), named(folder), 'the outside folder gives the same scratch name');
  write(path.join(named(folder), 'tasks', 'one.output'), 'output\n');
  assert.deepEqual((await folders.clean(ID)).removed, ['merged']);
  assert.ok(fs.existsSync(path.join(named(folder), 'tasks', 'one.output')), 'the outside folder may own the scratch: it stays');
  fs.rmSync(path.join(dir, 'sprints-' + ID), { recursive: true });
  console.log('PASS Worker folders A6 scratch outside');
});

// daemon-6 (nightly 8: three squash-merged folders were kept as "not in the main line"): a later PR changes a
// file the worker's merged PR also changed. The work is still in the main line, so its folder goes; a worker whose lines
// the main line later rewrote, and one not merged, are kept.
test('Worker folders daemon-6: clean-up removes a squash-merged folder after the main line changed the same file again; it keeps unmerged and rewritten work', { timeout: 60000 }, async (t) => {
  const { dir, remote, owner, home } = repos(t);
  const lines = (edit = {}) => Array.from({ length: 9 }, (_, i) => edit[i + 1] ?? 'line ' + (i + 1)).join('\n') + '\n';
  let n = 0;
  const onMain = (text) => { const land = path.join(dir, 'main-' + (n += 1)); g(dir, 'clone', '-q', remote, land); write(path.join(land, 'shared.txt'), text); g(land, 'commit', '-qam', 'main ' + n); g(land, 'push', '-q', 'origin', 'main'); };
  { const land = path.join(dir, 'main-0'); g(dir, 'clone', '-q', remote, land); write(path.join(land, 'shared.txt'), lines()); g(land, 'add', '.'); g(land, 'commit', '-qm', 'shared'); g(land, 'push', '-q', 'origin', 'main'); }
  const folders = createWorkerFolders({ home });
  const work = async (item, edit) => { const { folder } = await folders.make(ID, item, owner); write(path.join(folder, 'shared.txt'), lines(edit)); g(folder, 'commit', '-qam', item); g(folder, 'push', '-q', 'origin', 'HEAD'); return folder; };
  await work('later', { 1: 'later' }); await work('rewritten', { 3: 'rewritten' }); await work('open', { 7: 'open' });
  squash(dir, remote, 'sprint/0123abcd/later', 'later');
  squash(dir, remote, 'sprint/0123abcd/rewritten', 'rewritten');
  // Later PRs: one changes another line of the same file, one rewrites the line the 'rewritten' worker added.
  onMain(lines({ 1: 'later', 3: 'rewritten', 9: 'another pr' }));
  onMain(lines({ 1: 'later', 3: 'changed again', 9: 'another pr' }));
  const result = await folders.clean(ID);
  assert.deepEqual(result.removed, ['later'], JSON.stringify(result.kept.map((k) => [k.item, k.why])));
  assert.deepEqual(result.kept.map((k) => [k.item, k.why]), [['open', 'not in the main line'], ['rewritten', 'not in the main line']]);
  assert.deepEqual(g(path.join(home, ID, 'clone'), 'branch', '--list', 'sprint/*', '--format=%(refname:short)').split('\n'), ['sprint/0123abcd/open', 'sprint/0123abcd/rewritten'], 'an unmerged or rewritten branch is never deleted');
  console.log('PASS Worker folders daemon-6');
});

// daemon-6, the lead's three cases: each fails if Clean up deletes work that is not in the main line.
test('Worker folders daemon-6 (1): a squash-merged folder with an uncommitted or untracked file is kept; merge-tree sees only the committed tip', { timeout: 60000 }, async (t) => {
  const { dir, remote, owner, home } = repos(t);
  const folders = createWorkerFolders({ home });
  for (const item of ['untracked', 'staged']) {
    const { folder } = await folders.make(ID, item, owner);
    write(path.join(folder, item + '.txt'), item + '\n'); g(folder, 'add', '.'); g(folder, 'commit', '-qm', item); g(folder, 'push', '-q', 'origin', 'HEAD');
    squash(dir, remote, 'sprint/0123abcd/' + item, item);
    write(path.join(folder, 'wip.txt'), 'not committed\n');
    if (item === 'staged') g(folder, 'add', 'wip.txt');
  }
  const result = await folders.clean(ID);
  assert.deepEqual(result.removed, []);
  assert.deepEqual(result.kept.map((k) => [k.item, k.why]), [['staged', 'unsaved changes'], ['untracked', 'unsaved changes']]);
  for (const item of ['untracked', 'staged']) assert.equal(fs.readFileSync(path.join(home, ID, 'workers', item, 'wip.txt'), 'utf8'), 'not committed\n');
  console.log('PASS Worker folders daemon-6 (1)');
});

test('Worker folders daemon-6 (2): a folder whose sprint branch is in the main line goes, but the clone keeps a local branch or a stash whose work is not', { timeout: 60000 }, async (t) => {
  const { owner, home } = repos(t);
  const folders = createWorkerFolders({ home });
  const sprints = { side: ID, stash: ID.replace('1', '5') };
  // 'side': nothing on its sprint branch (its tip is in the main line), an unpushed commit on another branch.
  { const { folder } = await folders.make(sprints.side, 'w', owner);
    g(folder, 'checkout', '-qb', 'side'); write(path.join(folder, 'side.txt'), 'unpushed\n'); g(folder, 'add', '.'); g(folder, 'commit', '-qm', 'side');
    g(folder, 'checkout', '-q', 'sprint/0123abcd/w'); }
  // 'stash': nothing committed, a change stashed.
  { const { folder } = await folders.make(sprints.stash, 'w', owner);
    write(path.join(folder, 'a.txt'), 'stashed\n'); g(folder, 'stash', '-q'); }
  for (const [name, sprint] of Object.entries(sprints)) {
    assert.deepEqual(await folders.clean(sprint), { removed: ['w'], kept: [] }, name);
    const clone = path.join(home, sprint, 'clone');
    assert.ok(fs.existsSync(clone), name + ': the clone that holds the work stays');
  }
  assert.equal(g(path.join(home, sprints.side, 'clone'), 'show', 'side:side.txt'), 'unpushed');
  assert.match(g(path.join(home, sprints.stash, 'clone'), 'stash', 'list'), /stash@\{0\}/);
  console.log('PASS Worker folders daemon-6 (2)');
});

test('Worker folders daemon-6 (4): a branch whose only outside copy was deleted keeps the clone, though the clone still has a stale remote-tracking ref for it', { timeout: 60000 }, async (t) => {
  const { owner, home } = repos(t);
  g(owner, 'checkout', '-qb', 'extra'); write(path.join(owner, 'extra.txt'), 'only here\n'); g(owner, 'add', 'extra.txt'); g(owner, 'commit', '-qm', 'extra'); g(owner, 'checkout', '-q', '-');
  const folders = createWorkerFolders({ home });
  const { folder } = await folders.make(ID, 'w', owner);
  g(folder, 'branch', 'keep', 'origin/extra');
  g(owner, 'branch', '-qD', 'extra');
  assert.deepEqual(await folders.clean(ID), { removed: ['w'], kept: [] });
  const clone = path.join(home, ID, 'clone');
  assert.ok(fs.existsSync(clone), 'the clone holds the last copy of keep');
  assert.equal(g(clone, 'show', 'keep:extra.txt'), 'only here');
  console.log('PASS Worker folders daemon-6 (4)');
});

test('Worker folders daemon-6 (3): work squash-merged and then reverted in the main line is kept; merging it back would change the main line', { timeout: 60000 }, async (t) => {
  const { dir, remote, owner, home } = repos(t);
  const folders = createWorkerFolders({ home });
  const { folder } = await folders.make(ID, 'reverted', owner);
  write(path.join(folder, 'a.txt'), 'worker\n'); write(path.join(folder, 'new.txt'), 'worker\n'); g(folder, 'add', '.'); g(folder, 'commit', '-qm', 'w'); g(folder, 'push', '-q', 'origin', 'HEAD');
  squash(dir, remote, 'sprint/0123abcd/reverted', 'reverted');
  { const land = path.join(dir, 'revert'); g(dir, 'clone', '-q', remote, land); g(land, 'revert', '--no-edit', 'HEAD'); g(land, 'push', '-q', 'origin', 'main'); }
  const result = await folders.clean(ID);
  assert.deepEqual(result.removed, []);
  assert.deepEqual(result.kept.map((k) => [k.item, k.why]), [['reverted', 'not in the main line']]);
  assert.equal(fs.readFileSync(path.join(folder, 'new.txt'), 'utf8'), 'worker\n');
  console.log('PASS Worker folders daemon-6 (3)');
});

test('Worker folders A4: the setup shell on Windows without ComSpec is System32\\cmd.exe; with ComSpec, that shell; elsewhere /bin/sh', { timeout: 10000 }, () => {
  assert.deepEqual(setupShell('npm ci & echo ok', 'win32', { SystemRoot: 'D:\\Win' }), ['D:\\Win\\System32\\cmd.exe', '/d', '/s', '/c', '"npm ci & echo ok"']);
  assert.deepEqual(setupShell('x', 'win32', {}), ['C:\\Windows\\System32\\cmd.exe', '/d', '/s', '/c', '"x"']);
  assert.deepEqual(setupShell('x', 'win32', { ComSpec: 'E:\\cmd.exe', SystemRoot: 'D:\\Win' })[0], 'E:\\cmd.exe');
  assert.deepEqual(setupShell('x', 'win32', { COMSPEC: 'E:\\cmd.exe' }), ['E:\\cmd.exe', '/d', '/s', '/c', '"x"']);
  assert.deepEqual(setupShell('x', 'linux', {}), ['/bin/sh', '-c', 'x']);
});

test('Worker folders A4: a setup command past its cap is stopped with everything it started, and the answer waits only for that stop', { timeout: 120000 }, async (t) => {
  const { dir, owner, home } = repos(t);
  // The setup starts a child that keeps the output pipes open and outlives it unless the whole tree is stopped: once with
  // the setup still running, once with the setup gone and only its child left.
  for (const [item, parent] of [['live', 'setInterval(() => {}, 1000);'], ['gone', 'process.exit(0);']]) {
    const pidFile = path.join(dir, item + '.pid'), script = path.join(dir, item + '.mjs');
    write(script, `import { spawn } from 'node:child_process'; import fs from 'node:fs';
const kid = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'inherit' });
fs.writeFileSync(${JSON.stringify(pidFile)}, String(kid.pid)); ${parent}\n`);
    // A cold node start (seen on the arm64 Windows runner) can pass the cap before the script wrote its child's pid. Then
    // the cap doubles and the same folder's setup runs again (a failed setup runs again by design): no fixed wait.
    let result, started, cap = 3000;
    for (; ; cap *= 2) {
      started = Date.now();
      result = await createWorkerFolders({ home, setupMs: cap }).make(ID, item, owner, `node "${script}"`);
      if (fs.existsSync(pidFile) || cap >= 12000) break;
    }
    assert.ok(fs.existsSync(pidFile), item + ': the setup never started its child, even with a ' + cap + ' ms cap: ' + JSON.stringify(result));
    const pid = Number(fs.readFileSync(pidFile, 'utf8'));
    // At the answer the whole tree is already gone: nothing is still writing in the folder.
    let alive = true; try { process.kill(pid, 0); } catch { alive = false; }
    if (alive) process.kill(pid, 'SIGKILL');
    assert.equal(alive, false, item + ': the setup command\'s own child was stopped before the answer');
    assert.ok(Date.now() - started < cap + 17000, item + ': answered at the cap, not when the pipes close');
    // Windows: the Job Object ends what the shell left behind when the shell ends, so the setup that exited 0 has finished.
    if (item === 'gone' && process.platform === 'win32') { assert.equal(result.error, undefined, result.detail); continue; }
    assert.equal(result.error, 'setup-failed');
    assert.match(result.detail, /was stopped after .*, with everything it started/);
  }
  console.log('PASS Worker folders A4 timeout');
});

// Through the daemon: open_chat with worktree: true starts the worker in its own folder in P9's folder.
const fake = path.join(root, 'test/fake-acp-agent.mjs');
const call = (instance, route, method = 'GET', body) => http({ socketPath: instance.credentials.socketPath, route, method,
  headers: { ...authenticated(instance.credentials), ...(body === undefined ? {} : { 'content-type': 'application/json' }) }, body: body === undefined ? undefined : JSON.stringify(body) })
  .then((result) => ({ ...result, body: result.text ? JSON.parse(result.text) : null }));
async function agent(t, instance) {
  const { body: { conversation } } = await call(instance, '/chat', 'POST', { provider: 'claude' });
  await call(instance, `/chat/${conversation}/prompt`, 'POST', { text: 'mcp', mode: 'Auto' });
  let after = 0, hit;
  for (let i = 0; i < 40 && !hit; i += 1) {
    const { body } = await call(instance, `/chat/events?after=${after}&wait=2000`);
    after = body.cursor; hit = body.events.find((e) => e.conversation === conversation && e.data?.content?.text?.startsWith('mcp:'));
  }
  assert.ok(hit, 'the chat got its MCP entry');
  const [entry] = JSON.parse(hit.data.content.text.slice(4));
  const client = new Client({ name: 'p9-test', version: '1' });
  await client.connect(new StdioClientTransport({ command: entry.command, args: entry.args, env: Object.fromEntries(entry.env.map(({ name, value }) => [name, value])) }));
  t.after(() => client.close());
  const tool = async (name, args = {}) => JSON.parse((await client.callTool({ name, arguments: args })).content[0].text);
  return { conversation, tool };
}

test('Worker folders: open_chat with worktree: true starts the worker in a worktree of a sprint clone; a setup command an older window sends to /delegation runs nothing (O226)', { timeout: 120000 }, async (t) => {
  const instance = await daemon(t, undefined, false, async () => ({ args: ['--acp-override', fake] }));
  const repo = path.join(instance.workspace, 'repo');
  fs.mkdirSync(repo); g(repo, 'init', '-q', '-b', 'main'); write(path.join(repo, 'a.txt'), 'a\n'); g(repo, 'add', 'a.txt'); g(repo, 'commit', '-qm', 'a');
  // O226: an older window still sends a setup command; it is taken, never shown back and never run.
  const delegation = (await call(instance, '/delegation', 'POST', { start: 'agent', max: 5, workers: [], setup: 'echo set> setup.txt' })).body;
  assert.equal(delegation.setup, undefined, '/delegation still holds a setup command');
  await call(instance, '/file-protection', 'POST', { on: false });
  const a = await agent(t, instance);
  assert.equal((await a.tool('open_chat', { text: 'cwd', folder: 'repo', worktree: true })).error, 'request-refused', 'a worker folder needs a key');
  const made = await a.tool('open_chat', { text: 'cwd', folder: 'repo', worktree: true, key: 'item-1' });
  assert.equal(made.error, undefined, JSON.stringify(made));
  assert.match(made.folder, /[\\/]sprints[\\/][0-9a-f-]{36}[\\/]workers[\\/]item-1$/);
  assert.ok(made.folder.includes(a.conversation), 'the sprint is the chat that started the worker');
  assert.equal(g(made.folder, 'branch', '--show-current'), 'sprint/' + a.conversation.slice(0, 8) + '/item-1');
  assert.equal(fs.existsSync(path.join(made.folder, 'setup.txt')), false, 'the setup command sent to /delegation ran');
  assert.equal(g(repo, 'status', '--porcelain'), '', 'nothing was added to the owner\'s folder');
  let last = '';
  for (let i = 0; i < 20 && !last.startsWith('cwd:'); i += 1) last = (await a.tool('wait_chat', { chat: made.chat })).last;
  assert.equal(last, 'cwd:new:' + made.folder, 'the worker works in its own folder');
  const row = (await call(instance, '/chat')).body.conversations.find((c) => c.id === made.chat);
  assert.equal(row.folder, ':worker-folder', 'the record holds a marker, not a path');
  // A client cannot start a chat on the marker: it has no parent and key.
  assert.equal((await call(instance, '/chat', 'POST', { provider: 'claude', folder: ':worker-folder' })).status, 400);
  // A folder P9 cannot use is refused before git runs (the daemon's own folder is never cloned in its place).
  assert.equal((await a.tool('open_chat', { text: 'x', folder: '../outside', worktree: true, key: 'item-2' })).error, 'folder-refused');
  assert.equal((await a.tool('open_chat', { text: 'x', folder: 'missing', worktree: true, key: 'item-2' })).error, 'folder-refused');
  assert.equal(fs.existsSync(path.join(path.dirname(made.folder), 'item-2')), false);
  // Delegation turned off while a slow setup runs: the worker is not started, and its folder is kept.
  const wait = path.join(instance.workspace, 'wait.mjs'), go = path.join(instance.workspace, 'go');
  write(wait, `import fs from 'node:fs'; const t = setInterval(() => { if (fs.existsSync(process.argv[2])) clearInterval(t); }, 50);\n`);
  const project = (await call(instance, '/projects', 'POST', { name: 'Site', work: { kind: 'linked', folder: 'repo' } })).body.project;
  assert.equal((await call(instance, '/projects/' + project.id + '/sprint-settings', 'POST', { source: '', setup: `node "${wait}" "${go}"` })).status, 200);
  assert.equal((await call(instance, `/chat/${a.conversation}/project`, 'POST', { project: project.id })).status, 200);
  const slow = a.tool('open_chat', { text: 'x', folder: 'repo', worktree: true, key: 'item-3' });
  const folder3 = path.join(path.dirname(made.folder), 'item-3');
  for (let i = 0; i < 100 && !fs.existsSync(folder3); i += 1) await new Promise((r) => setTimeout(r, 100));
  await call(instance, '/delegation', 'POST', { start: 'off' });
  write(go, '');
  const refused = await slow;
  assert.equal(refused.error, 'delegate-off', JSON.stringify(refused));
  assert.match(refused.detail, /was made and is kept/);
  assert.ok(fs.existsSync(folder3), 'the prepared folder is kept');
  assert.equal((await call(instance, '/chat')).body.conversations.filter((c) => c.parent === a.conversation).length, 1, 'no second worker');
  console.log('PASS Worker folders open_chat');
});

// Dogfood 3.5: the sprint's clone already came from one repository; a worker asked from another (absolute) one was
// silently given the first. It is refused with a detail, and a worker from the first repository still starts.
test('Worker folders: a sprint has one repository; open_chat from a folder of another one is refused, never given the sprint clone', { timeout: 120000 }, async (t) => {
  const instance = await daemon(t, undefined, false, async () => ({ args: ['--acp-override', fake] }));
  const make = (name) => { const repo = path.join(instance.workspace, name); fs.mkdirSync(repo); g(repo, 'init', '-q', '-b', 'main'); write(path.join(repo, name + '.txt'), name + '\n'); g(repo, 'add', '.'); g(repo, 'commit', '-qm', name); return repo; };
  const first = make('first'), other = make('other');
  await call(instance, '/delegation', 'POST', { start: 'agent' });
  await call(instance, '/file-protection', 'POST', { on: false });
  const a = await agent(t, instance);
  const one = await a.tool('open_chat', { text: 'x', folder: 'first', worktree: true, key: 'one' });
  assert.equal(one.error, undefined, JSON.stringify(one));
  assert.ok(fs.existsSync(path.join(one.folder, 'first.txt')));
  const refused = await a.tool('open_chat', { text: 'x', folder: other, worktree: true, key: 'two' });
  assert.equal(refused.error, 'other-repository', JSON.stringify(refused));
  assert.match(refused.detail, /one repository/);
  assert.ok(!refused.detail.includes(other) && !refused.detail.includes(first), 'the detail names no path');
  assert.equal(fs.existsSync(path.join(path.dirname(one.folder), 'two')), false, 'no folder was made from the sprint clone');
  const same = await a.tool('open_chat', { text: 'x', folder: first, worktree: true, key: 'three' });
  assert.equal(same.error, undefined, 'the same repository, named absolute: ' + JSON.stringify(same));
  console.log('PASS Worker folders one repository per sprint');
});

// SECURITY.md § Worker folders, "Who cleans up": the desktop's route cleans one sprint with the store's own rules, and
// refuses while a worker of that sprint runs or while its lead is in a turn.
test('Worker folders A6: the desktop\'s clean-up route refuses while the sprint runs, then removes the merged folder and keeps the unmerged one, saying why', { timeout: 120000 }, async (t) => {
  const instance = await daemon(t, undefined, false, async () => ({ args: ['--acp-override', fake] }));
  const repo = path.join(instance.workspace, 'repo');
  fs.mkdirSync(repo); g(repo, 'init', '-q', '-b', 'main'); write(path.join(repo, 'a.txt'), 'a\n'); g(repo, 'add', 'a.txt'); g(repo, 'commit', '-qm', 'a');
  await call(instance, '/delegation', 'POST', { start: 'agent' });
  await call(instance, '/file-protection', 'POST', { on: false });
  const a = await agent(t, instance), clean = () => call(instance, '/sprints/' + a.conversation + '/clean', 'POST', {});
  const done = await a.tool('open_chat', { text: 'cwd', folder: 'repo', worktree: true, key: 'done' });
  const open = await a.tool('open_chat', { text: 'cwd', folder: 'repo', worktree: true, key: 'open' });
  assert.equal(done.error ?? open.error, undefined, JSON.stringify([done, open]));
  write(path.join(open.folder, 'o.txt'), 'o\n'); g(open.folder, 'add', 'o.txt'); g(open.folder, 'commit', '-qm', 'not merged');
  const running = await clean();
  assert.equal(running.status, 409, JSON.stringify(running.body));
  assert.equal(running.body.error, 'sprint-running');
  assert.ok(fs.existsSync(done.folder) && fs.existsSync(open.folder), 'nothing removed while workers run');
  for (const w of [done, open]) assert.equal((await a.tool('stop_chat', { chat: w.chat, close: true })).action, 'stopped');
  // The lead in a turn may be making a worker folder: refused too.
  await call(instance, `/chat/${a.conversation}/prompt`, 'POST', { text: 'slow' });
  const conv = async () => (await call(instance, '/chat')).body.conversations.find((c) => c.id === a.conversation);
  for (let i = 0; i < 100 && (await conv()).state !== 'turn'; i += 1) await new Promise((r) => setTimeout(r, 100));
  assert.equal((await clean()).body.error, 'sprint-running', 'the lead is in a turn');
  await call(instance, `/chat/${a.conversation}/cancel`, 'POST', {});
  for (let i = 0; i < 100 && (await conv()).state === 'turn'; i += 1) await new Promise((r) => setTimeout(r, 100));
  const result = await clean();
  assert.equal(result.status, 200, JSON.stringify(result.body));
  assert.deepEqual(result.body.removed, ['done']);
  assert.deepEqual(result.body.kept.map((k) => [k.item, k.why]), [['open', 'not in the main line']]);
  assert.ok(result.body.kept[0].bytes > 0);
  assert.equal(fs.existsSync(done.folder), false, 'the merged folder is gone');
  assert.ok(fs.existsSync(open.folder), 'the unmerged folder is kept');
  assert.equal((await call(instance, '/sprints/not-a-chat/clean', 'POST', {})).status, 400);
  console.log('PASS Worker folders clean route');
});

// The route's refusals, against a stand-in chat: a lead with a message waiting refuses (it may be about to make a worker
// folder); a worker stopped or moved to another computer counts as finished, any other state refuses.
test('Worker folders A6: the clean-up route refuses while the lead has a message waiting or a worker runs; stopped and moved workers are finished', { timeout: 10000 }, async () => {
  const routes = {}, record = { get() {}, post(route, handler) { routes[route] = handler; } };
  const ask = async (lead, workers, closed = null) => {
    let cleaned = false;
    const chat = { info: () => lead, family: () => workers.map((state, i) => ({ id: 'w' + i, title: 'w' + i, parent: ID, state })), projects: { closed: () => closed }, workers: { clean: async (_, how) => { cleaned = how?.bundle ? 'bundle' : true; return { removed: [], kept: [] }; } } };
    setupRoutes({ app: record, api: record, chat });
    let status;
    const body = await routes['/sprints/:id/clean']({ req: { param: () => ID }, json: (value, code = 200) => { status = code; return value; } });
    return [status, body.error ?? null, cleaned];
  };
  const idle = { state: 'running', busy: false };
  assert.deepEqual(await ask(idle, ['stopped', 'moved']), [200, null, true], 'stopped and moved workers are finished');
  assert.deepEqual(await ask({ state: 'running', busy: true }, ['stopped']), [409, 'sprint-running', false], 'the lead has a message waiting');
  assert.deepEqual(await ask({ state: 'turn', busy: false }, []), [409, 'sprint-running', false], 'the lead is in a turn');
  for (const state of ['running', 'turn', 'idle', 'stopping', 'moving']) assert.deepEqual(await ask(idle, ['stopped', state]), [409, 'sprint-running', false], 'a worker ' + state);
  assert.deepEqual(await ask(null, []), [200, null, true], 'a deleted lead starts no worker');
  // Close bundles: a closed sprint's Clean up (a chat of it closed it, so Close cleaned nothing) bundles as Close does.
  assert.deepEqual(await ask(idle, ['stopped'], { at: 1, by: 'w0' }), [200, null, 'bundle'], 'a closed sprint bundles');
});

test('Worker folders A1: a sprint clones from an address the owner set, without reading a folder; only https and ssh forms pass, and git is held to the same transports', { timeout: 60000 }, async (t) => {
  for (const ok of ['https://example.com/a/b.git', 'ssh://git@example.com/a/b.git', 'ssh://git@example.com:22/a.git', 'git@example.com:a/b.git']) assert.equal(remoteOk(ok), true, ok);
  for (const bad of ['ext::sh -c id', 'ext::sh', 'file:///etc', 'http://example.com/a', 'git://example.com/a', '-oProxyCommand=x', 'git@-host:x', 'ssh://-oProxyCommand=x/y', 'ssh://-user@example.com/x', 'git@example.com:-x', '-git@example.com:x', 'host:path', 'a@b::c',
    'https://example.com/a b', 'https://user:pw@example.com/a', 'https://example.com', '/abs/folder', '', 7, null, 'https://example.com/' + 'a'.repeat(2000)]) assert.equal(remoteOk(bad), false, String(bad).slice(0, 40));
  const { remote, owner, home } = repos(t);
  // What P9's git and the ssh under it are given: no prompt in a terminal, no password window, no agent socket.
  const given = (await git(remote, ['-c', 'alias.given=!env', 'given'])).out;
  for (const line of ['GIT_TERMINAL_PROMPT=0', 'SSH_ASKPASS_REQUIRE=never']) assert.ok(given.split('\n').includes(line), line);
  assert.doesNotMatch(given, /^(SSH_ASKPASS|GIT_ASKPASS|SSH_AUTH_SOCK)=/m);
  const before = ownerState(owner), address = 'file://' + remote.split(path.sep).join('/').replace(/^(?!\/)/, '/');
  // The shipped rule refuses a local path before git runs: nothing is made.
  const shipped = await createWorkerFolders({ home }).make(ID, 'item-a', null, '', address);
  assert.equal(shipped.error, 'source-refused');
  assert.equal(fs.existsSync(path.join(home, ID, 'clone')), false);
  // The test's door (file allowed): the clone comes straight from the address, with no folder given at all.
  const folders = createWorkerFolders({ home, protocols: ['file'] });
  const a = await folders.make(ID, 'item-a', null, 'echo ready> setup.txt', address);
  assert.equal(a.error, undefined, a.detail);
  assert.equal(g(a.folder, 'remote', 'get-url', 'origin'), address, 'origin is the address');
  assert.equal(g(a.folder, 'rev-parse', 'HEAD'), g(remote, 'rev-parse', 'main'), 'started from the address\'s main line');
  assert.equal(g(a.folder, 'branch', '--show-current'), 'sprint/0123abcd/item-a');
  assert.equal(fs.readFileSync(path.join(a.folder, 'setup.txt'), 'utf8').trim(), 'ready');
  assert.equal(ownerState(owner), before, 'the owner\'s folder was not touched');
  // git itself is held to https and ssh. The owner's own git settings rewrite an ssh address to a local path here: the
  // address passes P9's check, and git refuses the transport it ends on (without the pin this clone succeeds).
  const fakeHome = path.join(path.dirname(home), 'git-home');
  write(path.join(fakeHome, '.gitconfig'), `[url "${address}"]\n\tinsteadOf = ssh://git@p9-test.invalid/repo.git\n`);
  const kept = { HOME: process.env.HOME, XDG_CONFIG_HOME: process.env.XDG_CONFIG_HOME };
  process.env.HOME = fakeHome; delete process.env.XDG_CONFIG_HOME;
  t.after(() => { for (const [key, value] of Object.entries(kept)) if (value === undefined) delete process.env[key]; else process.env[key] = value; });
  const other = ID.replace('1', '3');
  const held = await createWorkerFolders({ home }).make(other, 'x', null, '', 'ssh://git@p9-test.invalid/repo.git');
  assert.equal(held.error, 'clone-failed', JSON.stringify(held));
  assert.match(held.detail, /transport 'file' not allowed/);
  assert.equal(fs.readdirSync(path.join(home, other)).filter((name) => name.startsWith('clone')).length, 0, 'nothing is left of the refused clone');
  console.log('PASS Worker folders A1 address');
});

// daemon-4: the owner clears the project's address mid-sprint. The sprint's later workers still get the address clone,
// whatever the folder's own origin says (here the plain path, the address its file:// spelling); a folder sprint keeps
// its one-repository check.
test('Worker folders daemon-4: a sprint cloned from an address keeps its clone after the owner clears the address; a folder sprint, also one whose address clone was removed, still has one repository', { timeout: 60000 }, async (t) => {
  const { remote, owner, home, dir } = repos(t);
  const address = 'file://' + remote.split(path.sep).join('/').replace(/^(?!\/)/, '/');
  const folders = createWorkerFolders({ home, protocols: ['file'] });
  const a = await folders.make(ID, 'item-a', null, '', address);
  assert.equal(a.error, undefined, a.detail);
  const before = ownerState(owner);
  const b = await folders.make(ID, 'item-b', owner, '', '');
  assert.equal(b.error, undefined, 'address cleared: ' + JSON.stringify(b));
  assert.equal(g(b.folder, 'remote', 'get-url', 'origin'), address, 'the address clone, not one from the folder');
  assert.equal(ownerState(owner), before, 'the owner\'s folder was not touched');
  const other = path.join(dir, 'other'); fs.mkdirSync(other); g(other, 'init', '-q', '-b', 'main'); write(path.join(other, 'o.txt'), 'o\n'); g(other, 'add', '.'); g(other, 'commit', '-qm', 'o');
  // A folder sprint: no mark, and a folder of another repository is still refused.
  const sprint = ID.replace('1', '4');
  assert.equal((await folders.make(sprint, 'x', owner, '', '')).error, undefined);
  assert.equal(fs.readdirSync(path.join(home, sprint, 'clone', '.git')).includes('p9-from-address'), false, 'a folder clone is not marked as an address clone');
  assert.equal((await folders.make(sprint, 'y', other, '', '')).error, 'other-repository');
  // Reviewer on #245: the address clone goes (an interrupted Clean up removes only the clone) and the address is cleared.
  // The next worker builds a folder clone; nothing of the address clone's mark is left to skip its check.
  fs.rmSync(path.join(home, ID, 'clone'), { recursive: true, force: true });
  assert.equal((await folders.make(ID, 'item-c', owner, '', '')).error, undefined);
  assert.equal(g(path.join(home, ID, 'clone'), 'remote', 'get-url', 'origin'), g(owner, 'remote', 'get-url', 'origin'), 'a folder clone now');
  assert.equal((await folders.make(ID, 'item-d', other, '', '')).error, 'other-repository', 'the removed address clone left nothing that skips the check');
  console.log('PASS Worker folders daemon-4');
});

test('Worker folders A1 A4: a project\'s sprint source and setup command are set on the desktop route only, checked there, and used by open_chat', { timeout: 120000 }, async (t) => {
  const instance = await daemon(t, undefined, false, async () => ({ args: ['--acp-override', fake] }));
  const repo = path.join(instance.workspace, 'repo');
  fs.mkdirSync(repo); g(repo, 'init', '-q', '-b', 'main'); write(path.join(repo, 'a.txt'), 'a\n'); g(repo, 'add', 'a.txt'); g(repo, 'commit', '-qm', 'a');
  await call(instance, '/delegation', 'POST', { start: 'agent', max: 5, workers: [], setup: 'echo all> setup.txt' });
  await call(instance, '/file-protection', 'POST', { on: false });
  const project = (await call(instance, '/projects', 'POST', { name: 'Site', work: { kind: 'linked', folder: 'repo' } })).body.project;
  assert.deepEqual(project.sprint, { source: '', setup: '' });
  const set = (body, id = project.id) => call(instance, '/projects/' + id + '/sprint-settings', 'POST', body);
  for (const bad of [{ source: 'ext::sh -c id', setup: '' }, { source: 'file:///etc', setup: '' }, { source: '-x', setup: '' }]) assert.deepEqual([(await set(bad)).status, (await set(bad)).body.error], [400, 'source-refused'], bad.source);
  for (const bad of [{ source: '' }, { source: '', setup: 7 }, { source: '', setup: 'x'.repeat(2001) }, { source: '', setup: '', more: 1 }, []]) assert.equal((await set(bad)).status, 400, JSON.stringify(bad).slice(0, 60));
  assert.equal((await set({ source: '', setup: '' }, ID)).status, 404);
  // No other project route writes it.
  assert.equal((await call(instance, '/projects/' + project.id, 'POST', { sprint: { source: 'https://example.com/a.git', setup: 'x' } })).status, 400);
  const a = await agent(t, instance);
  assert.equal((await call(instance, `/chat/${a.conversation}/project`, 'POST', { project: project.id })).status, 200);
  // The project's own setup command runs (one an older window sent to /delegation never does).
  assert.deepEqual((await set({ source: '', setup: 'echo mine> setup.txt' })).body.project.sprint, { source: '', setup: 'echo mine> setup.txt' });
  const made = await a.tool('open_chat', { text: 'cwd', folder: 'repo', worktree: true, key: 'item-1' });
  assert.equal(made.error, undefined, JSON.stringify(made));
  assert.equal(fs.readFileSync(path.join(made.folder, 'setup.txt'), 'utf8').trim(), 'mine');
  // A rename keeps the settings.
  assert.deepEqual((await call(instance, '/projects/' + project.id, 'POST', { name: 'Site 2' })).body.project.sprint, { source: '', setup: 'echo mine> setup.txt' });
  // With an address the folder is not what gets cloned: a second lead's sprint fails on the unreachable address.
  assert.equal((await set({ source: 'https://p9-test.invalid/none.git', setup: '' })).body.project.sprint.source, 'https://p9-test.invalid/none.git');
  const b = await agent(t, instance);
  await call(instance, `/chat/${b.conversation}/project`, 'POST', { project: project.id });
  assert.equal((await b.tool('open_chat', { text: 'cwd', folder: 'repo', worktree: true, key: 'item-1' })).error, 'folder-refused', 'a folder is not quietly dropped for the address');
  const far = await b.tool('open_chat', { text: 'cwd', worktree: true, key: 'item-1' });
  assert.equal(far.error, 'clone-failed', JSON.stringify(far));
  assert.equal(fs.existsSync(path.join(path.dirname(path.dirname(made.folder)), '..', b.conversation, 'clone')), false);
  console.log('PASS Worker folders project sprint settings');
});
