// Git actions (SECURITY.md § Git actions): the card's git button. First the label and menu rules per git state
// (apps/web/src/git-state.mjs), then the daemon module (apps/server/git-actions.mjs) on a real temp repository with a bare
// remote and a fake GitHub CLI on PATH that records what it was asked.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, writeFile, readFile, rm, chmod, mkdir } from 'node:fs/promises';
import { execFileSync } from 'node:child_process';
import { readdirSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import os from 'node:os';
import path from 'node:path';
import { quickAction, menuItems, onDefault } from '../apps/web/src/git-state.mjs';
import { createGit, parsePorcelain, LIMITS } from '../apps/server/git-actions.mjs';
import { _electron } from '@playwright/test';
import { daemon, http, authenticated, root, versionSeen, closeApp } from './helpers.mjs';

const ST = (o = {}) => ({ branch: 'feat', op: null, isDefault: false, defaultBranch: 'main', files: [], upstream: 'origin/feat', ahead: 0, behind: 0, aheadOfDefault: 1, remote: 'origin', gh: 'ok', pr: null, ...o });
const one = [{ path: 'a.txt' }];

test('Git actions: the button follows the state, and each off step says why', () => {
  const q = (o) => { const r = quickAction(ST(o)); return r.disabled ? 'off:' + r.label : r.label + '>' + r.action; };
  assert.equal(q({ files: one }), 'Commit>commit');
  assert.equal(q({ files: one, pr: { state: 'open', url: 'u' } }), 'Commit>commit');
  assert.equal(quickAction(ST({ files: one, isDefault: true })).confirmDefault, true);
  assert.equal(quickAction(ST({ files: one })).confirmDefault, undefined);
  // A default branch P9 cannot tell counts as one; an unfinished merge turns Commit off.
  assert.equal(quickAction(ST({ files: one, defaultBranch: null })).confirmDefault, true); assert.equal(onDefault(ST({ defaultBranch: null })), true);
  assert.match(quickAction(ST({ files: one, op: 'merge' })).why, /merge is not finished/); assert.match(menuItems(ST({ files: one, op: 'rebase' }))[0].why, /rebase/);
  assert.equal(q({ pr: { state: 'open', url: 'https://x/pr/1' } }), 'View PR>view');
  assert.equal(quickAction(ST({ pr: { state: 'open', url: 'https://x/pr/1' } })).url, 'https://x/pr/1');
  assert.equal(q({}), 'off:No changes');
  assert.equal(q({ branch: null }), 'off:Commit');
  assert.equal(quickAction(null).disabled, true);
  assert.match(quickAction({ error: 'not-a-repo' }).why, /not a git repository/);
  const m = (o) => Object.fromEntries(menuItems(ST(o)).map(i => [i.action, i.why || 'on']));
  assert.deepEqual(m({ files: one }), { commit: 'on' });
  assert.deepEqual(m({}), { commit: 'No changes to commit.' });
  assert.match(m({ branch: null }).commit, /Detached/);
});

test('Git actions: porcelain v2 parse keeps renames whole and spaces in names', () => {
  const t = ['# branch.oid abc', '# branch.head feat', '# branch.upstream origin/feat', '# branch.ab +2 -1',
    '1 .M N... 100644 100644 100644 a b my file.txt', '2 R. N... 100644 100644 100644 a b R100 new.txt', 'old.txt', '? un tracked.md', ''].join('\0');
  assert.deepEqual(parsePorcelain(t), { branch: 'feat', head: 'abc', upstream: 'origin/feat', ahead: 2, behind: 1, files: [
    { path: 'my file.txt', xy: '.M' }, { path: 'new.txt', xy: 'R.', from: 'old.txt' }, { path: 'un tracked.md', xy: '??' }] });
  assert.equal(parsePorcelain('# branch.head (detached)\0').branch, null); assert.equal(parsePorcelain('# branch.oid (initial)\0').head, null);
});

// A real repository with a bare remote; the fake gh answers from a file and logs each call.
async function setup() {
  const top = await mkdtemp(path.join(os.tmpdir(), 'p9-git-')), repo = path.join(top, 'repo'), bare = path.join(top, 'remote.git'), bin = path.join(top, 'bin');
  const g = (cwd, ...a) => execFileSync('git', a, { cwd, encoding: 'utf8', env: { ...process.env, GIT_CONFIG_GLOBAL: os.devNull, GIT_CONFIG_NOSYSTEM: '1' } });
  await mkdir(repo); await mkdir(bin);
  g(top, 'init', '-q', '--bare', '-b', 'main', bare);
  g(repo, 'init', '-q', '-b', 'main'); g(repo, 'config', 'user.name', 'T'); g(repo, 'config', 'user.email', 't@example.invalid');
  g(repo, 'config', 'commit.gpgsign', 'false');
  // A github.com URL so PR steps apply, rewritten to the bare folder for the real fetch and push.
  g(repo, 'remote', 'add', 'origin', 'https://github.com/example/repo.git');
  g(repo, 'config', `url.${bare}.insteadOf`, 'https://github.com/example/repo.git');
  await writeFile(path.join(repo, 'base.txt'), 'base\n'); g(repo, 'add', '.'); g(repo, 'commit', '-qm', 'base');
  g(repo, 'push', '-q', '-u', 'origin', 'main'); g(repo, 'remote', 'set-head', 'origin', 'main');
  await writeFile(path.join(bin, 'gh'), `#!/bin/sh
echo "$@" >> "${top}/gh.log"
case "$1 $2" in
  "pr view") if [ -f "${top}/pr.json" ]; then cat "${top}/pr.json"; else echo 'no pull requests found for branch' >&2; exit 1; fi ;;
  "pr create") echo '{"number":7,"title":"t","url":"https://github.com/example/repo/pull/7","state":"OPEN","isDraft":false}' > "${top}/pr.json"; echo https://github.com/example/repo/pull/7 ;;
esac
`);
  await chmod(path.join(bin, 'gh'), 0o755);
  const id = randomUUID();
  const git = createGit({ link: { row: (x) => (x === id ? { id } : null), cwd: async () => repo } });
  const root = g(repo, 'rev-parse', '--show-toplevel').trim(); // the folder the card shows and every action names
  const head = () => g(repo, 'rev-parse', 'HEAD').trim();
  return { top, repo, root, bare, bin, id, git, g, head, ghLog: async () => (await readFile(path.join(top, 'gh.log'), 'utf8').catch(() => '')) };
}

test('Git actions: commit only the ticked files, refuse a moved branch, the default branch and a detached HEAD', async (t) => {
  const s = await setup(), PATH = process.env.PATH; process.env.PATH = s.bin + path.delimiter + PATH;
  t.after(async () => { process.env.PATH = PATH; await rm(s.top, { recursive: true, force: true }); });
  const { git, id, repo, g } = s;
  assert.equal((await git.status(randomUUID())).status, 404);
  await writeFile(path.join(repo, 'a.txt'), 'a\n'); await writeFile(path.join(repo, 'b.txt'), 'b\n');
  let st = await git.status(id);
  assert.equal(st.status, 200); assert.equal(st.branch, 'main'); assert.equal(st.isDefault, true); assert.equal(st.defaultBranch, 'main');
  assert.deepEqual(st.files.map(f => f.path).sort(), ['a.txt', 'b.txt']);
  // The default branch needs the person's yes; nothing changes without it.
  let r = await git.act(id, { root: s.root, action: 'commit', head: s.head(), branch: 'main', message: 'add a', files: ['a.txt'] });
  assert.equal(r.status, 409); assert.equal(r.error, 'default-branch');
  // The card showed another branch: nothing changes.
  r = await git.act(id, { root: s.root, action: 'commit', head: s.head(), branch: 'feat', message: 'add a', files: ['a.txt'], confirmDefault: true });
  assert.equal(r.error, 'branch-moved'); assert.equal(g(repo, 'rev-list', '--count', 'HEAD').trim(), '1');
  // A path the status did not list is refused.
  r = await git.act(id, { root: s.root, action: 'commit', head: s.head(), branch: 'main', message: 'x', files: ['../etc/passwd'], confirmDefault: true });
  assert.equal(r.error, 'file-not-changed');
  // The card showed another folder: nothing changes.
  r = await git.act(id, { root: path.join(s.top, 'elsewhere'), action: 'commit', head: s.head(), branch: 'main', message: 'x', files: ['a.txt'], confirmDefault: true });
  assert.equal(r.error, 'folder-moved'); assert.equal(g(repo, 'rev-list', '--count', 'HEAD').trim(), '1');
  // Commit on a new branch: only a.txt goes in; b.txt stays untracked, and a staged c.txt stays staged and out.
  await writeFile(path.join(repo, 'c.txt'), 'c\n'); g(repo, 'add', 'c.txt');
  r = await git.act(id, { root: s.root, action: 'commit', head: s.head(), branch: 'main', message: 'add a', files: ['a.txt'], newBranch: 'feat' });
  assert.equal(r.status, 200, JSON.stringify(r)); assert.deepEqual(r.done, ['commit', 'branch']);
  assert.equal(g(repo, 'branch', '--show-current').trim(), 'feat');
  assert.equal(g(repo, 'show', '--name-only', '--format=%s', 'HEAD').trim(), 'add a\n\na.txt');
  assert.match(g(repo, 'status', '--porcelain'), /^A {2}c\.txt$/m); assert.match(g(repo, 'status', '--porcelain'), /^\?\? b\.txt$/m);
  r = await git.act(id, { root: s.root, action: 'commit', head: s.head(), branch: 'feat', message: 'x', files: ['b.txt'], newBranch: 'feat' });
  assert.equal(r.error, 'branch-exists');
  r = await git.act(id, { root: s.root, action: 'commit', head: s.head(), branch: 'feat', message: 'x', files: ['b.txt'], newBranch: '-bad' });
  assert.equal(r.error, 'bad-branch');
  r = await git.act(id, { root: s.root, action: 'commit', head: s.head(), branch: 'feat', message: '  ', files: ['b.txt'] });
  assert.equal(r.error, 'bad-message');
  // Detached HEAD refuses.
  await writeFile(path.join(repo, 'b.txt'), 'b2\n'); g(repo, 'checkout', '-q', '--detach');
  r = await git.act(id, { root: s.root, action: 'commit', head: s.head(), branch: 'feat', message: 'x', files: ['b.txt'] });
  assert.equal(r.error, 'detached');
  r = await git.act(id, { root: s.root, action: 'push', branch: 'feat' });
  assert.equal(r.error, 'bad-action');
});

test('Git actions: a failing hook stops the commit and its output comes back', async (t) => {
  const s = await setup(), PATH = process.env.PATH; process.env.PATH = s.bin + path.delimiter + PATH;
  t.after(async () => { process.env.PATH = PATH; await rm(s.top, { recursive: true, force: true }); });
  await writeFile(path.join(s.repo, '.git/hooks/pre-commit'), '#!/bin/sh\necho "lint says no" >&2\nexit 1\n'); await chmod(path.join(s.repo, '.git/hooks/pre-commit'), 0o755);
  s.g(s.repo, 'switch', '-q', '-c', 'feat');
  await writeFile(path.join(s.repo, 'a.txt'), 'a\n');
  const r = await s.git.act(s.id, { root: s.root, action: 'commit', head: s.head(), branch: 'feat', message: 'a', files: ['a.txt'] });
  assert.equal(r.status, 409); assert.equal(r.error, 'step-failed'); assert.equal(r.step, 'hook'); assert.match(r.output, /lint says no/);
  assert.equal(s.g(s.repo, 'rev-list', '--count', 'HEAD').trim(), '1');
});

test('Git actions: the status names the branch\'s open PR, asked of the remote\'s own repository', async (t) => {
  const s = await setup(), PATH = process.env.PATH; process.env.PATH = s.bin + path.delimiter + PATH;
  t.after(async () => { process.env.PATH = PATH; await rm(s.top, { recursive: true, force: true }); });
  s.g(s.repo, 'switch', '-q', '-c', 'feat');
  // The status never asks GitHub: a slow gh cannot hold the git rows back.
  await writeFile(path.join(s.top, 'pr.json'), '{"number":7,"title":"t","url":"https://github.com/example/repo/pull/7","state":"OPEN","isDraft":false}');
  const st = await s.git.status(s.id);
  assert.equal(st.status, 200); assert.equal(st.pr, undefined); assert.equal(await s.ghLog(), '');
  const p = await s.git.pr(s.id);
  assert.equal(p.gh, 'ok'); assert.equal(p.pr.number, 7); assert.equal(p.branch, 'feat'); assert.equal(quickAction({ ...st, pr: p.pr }).label, 'View PR');
  assert.match(await s.ghLog(), /^pr view feat --repo example\/repo --json /m);
  // A fork: no PR in the branch's own repository; the parent has one for this fork's branch (owner:branch).
  await writeFile(path.join(s.bin, 'gh'), `#!/bin/sh
echo "$@" >> "${s.top}/gh.log"
case "$*" in
  "repo view example/repo"*) echo up/repo ;;
  "pr view example:feat --repo up/repo"*) echo '{"number":9,"title":"f","url":"https://github.com/up/repo/pull/9","state":"OPEN","isDraft":false}' ;;
  *) echo 'no pull requests found for branch' >&2; exit 1 ;;
esac
`);
  const f = await s.git.pr(s.id);
  assert.equal(f.pr?.number, 9, await s.ghLog());
});

test('Git actions: no gh, or gh signed out, says so and opens no PR', async (t) => {
  const s = await setup(), PATH = process.env.PATH;
  t.after(async () => { process.env.PATH = PATH; await rm(s.top, { recursive: true, force: true }); });
  s.g(s.repo, 'switch', '-q', '-c', 'feat');
  await writeFile(path.join(s.bin, 'gh'), '#!/bin/sh\necho "To get started with GitHub CLI, please run:  gh auth login" >&2\nexit 4\n');
  process.env.PATH = s.bin + path.delimiter + PATH;
  assert.equal((await s.git.pr(s.id)).gh, 'signed-out');
  await rm(path.join(s.bin, 'gh'));
  process.env.PATH = s.bin + path.delimiter + '/usr/bin' + path.delimiter + '/bin'; // git, no gh
  const st = await s.git.pr(s.id);
  if (st.gh !== 'missing') t.skip('a real gh is on /usr/bin here'); else assert.equal(st.pr, null);
});

test('Git actions: a picked name is never a pattern, a refused commit keeps the staging, reads run no filter, a package folder commits its repo path', async (t) => {
  const s = await setup(), PATH = process.env.PATH; process.env.PATH = s.bin + path.delimiter + PATH;
  t.after(async () => { process.env.PATH = PATH; await rm(s.top, { recursive: true, force: true }); });
  const { git, id, repo, g } = s;
  g(repo, 'switch', '-q', '-c', 'feat');
  // notes[1].txt picked, notes1.txt not: as a pattern the brackets would match notes1.txt too.
  await writeFile(path.join(repo, 'notes[1].txt'), 'x\n'); await writeFile(path.join(repo, 'notes1.txt'), 'y\n');
  let r = await git.act(id, { root: s.root, action: 'commit', head: s.head(), branch: 'feat', message: 'n', files: ['notes[1].txt'] });
  assert.equal(r.status, 200, JSON.stringify(r)); assert.equal(g(repo, 'show', '--name-only', '--format=', 'HEAD').trim(), 'notes[1].txt');
  assert.match(g(repo, 'status', '--porcelain'), /^\?\? notes1\.txt$/m);
  // A refused commit: the half-staged file keeps its staged copy, and the new file is not left in the index.
  await writeFile(path.join(repo, 'base.txt'), 'staged\n'); g(repo, 'add', 'base.txt'); await writeFile(path.join(repo, 'base.txt'), 'working\n');
  await writeFile(path.join(repo, '.git/hooks/pre-commit'), '#!/bin/sh\nexit 1\n'); await chmod(path.join(repo, '.git/hooks/pre-commit'), 0o755);
  r = await git.act(id, { root: s.root, action: 'commit', head: s.head(), branch: 'feat', message: 'b', files: ['base.txt', 'notes1.txt'] });
  assert.equal(r.error, 'step-failed'); assert.equal(r.step, 'hook');
  assert.equal(g(repo, 'show', ':base.txt'), 'staged\n'); assert.match(g(repo, 'status', '--porcelain'), /^\?\? notes1\.txt$/m);
  await rm(path.join(repo, '.git/hooks/pre-commit')); g(repo, 'reset', '-q'); g(repo, 'checkout', '-q', '--', 'base.txt');
  // A content filter on a file whose stat changed: the status read must not run it.
  const mark = path.join(s.top, 'filter-ran');
  g(repo, 'config', 'filter.mark.clean', `sh -c 'touch "${mark}"; cat'`); await writeFile(path.join(repo, '.gitattributes'), 'f.txt filter=mark\n');
  await writeFile(path.join(repo, 'f.txt'), 'f\n'); g(repo, 'add', '.gitattributes', 'f.txt'); g(repo, 'commit', '-qm', 'f'); await rm(mark, { force: true });
  const later = new Date(Date.now() + 5000); await import('node:fs/promises').then(fs => fs.utimes(path.join(repo, 'f.txt'), later, later));
  assert.equal((await git.status(id)).status, 200);
  await assert.rejects(readFile(mark), { code: 'ENOENT' }, 'the status read ran the clean filter');
  // A chat linked to a package folder: the card lists the repository path, and the commit takes it.
  await mkdir(path.join(repo, 'pkg')); await writeFile(path.join(repo, 'pkg', 'x.txt'), 'x\n');
  const pkg = createGit({ link: { row: (x) => (x === id ? { id } : null), cwd: async () => path.join(repo, 'pkg') } });
  const ps = await pkg.status(id); assert.equal(ps.root, s.root); assert.ok(ps.files.some(f => f.path === 'pkg/x.txt'), JSON.stringify(ps.files));
  r = await pkg.act(id, { root: s.root, action: 'commit', head: s.head(), branch: 'feat', message: 'pkg', files: ['pkg/x.txt'] });
  assert.equal(r.status, 200, JSON.stringify(r)); assert.equal(g(repo, 'show', '--name-only', '--format=', 'HEAD').trim(), 'pkg/x.txt');
  // A hook sees only what the commit holds, and a hook that edits a new file and refuses leaves it out of the index.
  await writeFile(path.join(repo, 'h1.txt'), 'h\n'); await writeFile(path.join(repo, 'h2.txt'), 'h\n');
  await writeFile(path.join(repo, '.git/hooks/pre-commit'), `#!/bin/sh\ngit diff --cached --name-only > "${s.top}/hook-saw"\necho more >> h1.txt\nexit 1\n`); await chmod(path.join(repo, '.git/hooks/pre-commit'), 0o755);
  r = await git.act(id, { root: s.root, action: 'commit', head: s.head(), branch: 'feat', message: 'h', files: ['h1.txt'] });
  assert.equal(r.error, 'step-failed');
  assert.equal((await readFile(path.join(s.top, 'hook-saw'), 'utf8')).trim(), 'h1.txt');
  assert.equal(g(repo, 'ls-files', '--stage', '--', 'h1.txt'), ''); assert.match(g(repo, 'status', '--porcelain'), /^\?\? h1\.txt$/m);
  await rm(path.join(repo, '.git/hooks/pre-commit'));
  assert.deepEqual(readdirSync(path.join(repo, '.git')).filter(n => n.startsWith('p9-commit-')), [], 'no private index left behind');
  // A staged submodule pointer change stays listed.
  const sha = g(repo, 'rev-parse', 'HEAD').trim(), sha2 = g(repo, 'rev-parse', 'HEAD~1').trim();
  g(repo, 'update-index', '--add', '--cacheinfo', `160000,${sha},sub`); g(repo, 'commit', '-qm', 'sub');
  g(repo, 'update-index', '--cacheinfo', `160000,${sha2},sub`);
  assert.ok((await git.status(id)).files.some(f => f.path === 'sub'), 'the staged pointer change is hidden');
  g(repo, 'update-index', '--cacheinfo', `160000,${sha},sub`);
  // Filters cannot be listed: the read stops instead of running with them on.
  const real = execFileSync('sh', ['-c', 'command -v git'], { encoding: 'utf8' }).trim();
  await writeFile(path.join(s.bin, 'git'), `#!/bin/sh\ncase "$*" in *--get-regexp*) exit 3 ;; esac\nexec "${real}" "$@"\n`); await chmod(path.join(s.bin, 'git'), 0o755);
  const bad = await git.status(id);
  assert.equal(bad.error, 'status-failed'); assert.equal(Array.isArray(bad.files), false);
  // Stopped by a signal (as a timeout stops it) with no output: not "no filter set" either.
  await writeFile(path.join(s.bin, 'git'), `#!/bin/sh\ncase "$*" in *--get-regexp*) kill -TERM $$ ;; esac\nexec "${real}" "$@"\n`);
  const killed = await git.status(id); await rm(path.join(s.bin, 'git'));
  assert.equal(killed.error, 'status-failed');
});

test('Git actions: the branch moves only from the commit the card saw, a hook cannot add files, an unfinished merge and an unknown default refuse', async (t) => {
  const s = await setup(), PATH = process.env.PATH; process.env.PATH = s.bin + path.delimiter + PATH;
  t.after(async () => { process.env.PATH = PATH; await rm(s.top, { recursive: true, force: true }); });
  const { git, id, repo, g } = s, hookAt = path.join(repo, '.git/hooks/pre-commit');
  const hookDoes = async (body) => { await writeFile(hookAt, '#!/bin/sh\n' + body + '\n'); await chmod(hookAt, 0o755); };
  const real = (cmd) => `env -u GIT_INDEX_FILE sh -c '${cmd}'`; // as another program in the checkout, on the real index
  g(repo, 'switch', '-q', '-c', 'feat');
  // Another program commits while P9 builds its commit: the branch keeps that commit, P9 adds none, staging untouched.
  await writeFile(path.join(repo, 'mine.txt'), 'm\n'); await writeFile(path.join(repo, 'theirs.txt'), 't\n');
  await hookDoes(real('git add theirs.txt && git -c core.hooksPath=/dev/null commit -qm agent'));
  const seen = s.head();
  let r = await git.act(id, { root: s.root, action: 'commit', head: seen, branch: 'feat', message: 'mine', files: ['mine.txt'] });
  assert.equal(r.error, 'branch-moved', JSON.stringify(r));
  assert.equal(g(repo, 'log', '-1', '--format=%s').trim(), 'agent'); assert.equal(g(repo, 'rev-parse', 'HEAD~1').trim(), seen);
  assert.match(g(repo, 'status', '--porcelain'), /^\?\? mine\.txt$/m);
  // The card's commit is not the branch's any more: refused before anything runs.
  r = await git.act(id, { root: s.root, action: 'commit', head: seen, branch: 'feat', message: 'mine', files: ['mine.txt'] });
  assert.equal(r.error, 'branch-moved');
  // Another program switches branch meanwhile: nothing lands on either branch.
  await hookDoes(real('git switch -q -c other'));
  const was = s.head();
  r = await git.act(id, { root: s.root, action: 'commit', head: was, branch: 'feat', message: 'mine', files: ['mine.txt'] });
  assert.equal(r.error, 'branch-moved'); assert.equal(g(repo, 'rev-parse', 'feat').trim(), was); assert.equal(g(repo, 'rev-parse', 'other').trim(), was);
  g(repo, 'switch', '-q', 'feat');
  // A hook that stages a file the person did not pick: refused, branch and staging as they were.
  await writeFile(path.join(repo, 'skip.txt'), 's\n'); await hookDoes('git add skip.txt');
  r = await git.act(id, { root: s.root, action: 'commit', head: was, branch: 'feat', message: 'mine', files: ['mine.txt'] });
  assert.equal(r.error, 'hook-added'); assert.deepEqual(r.files, ['skip.txt']); assert.equal(s.head(), was);
  assert.equal(g(repo, 'diff', '--cached', '--name-only').trim(), '');
  // A hook that edits a picked file: the commit holds what the hook staged, and the hook messages run.
  await hookDoes('echo fixed > mine.txt; git add mine.txt');
  await writeFile(path.join(repo, '.git/hooks/commit-msg'), '#!/bin/sh\necho "Signed: hook" >> "$1"\n'); await chmod(path.join(repo, '.git/hooks/commit-msg'), 0o755);
  r = await git.act(id, { root: s.root, action: 'commit', head: was, branch: 'feat', message: 'mine', files: ['mine.txt'] });
  assert.equal(r.status, 200, JSON.stringify(r)); assert.equal(g(repo, 'show', 'HEAD:mine.txt'), 'fixed\n');
  assert.equal(g(repo, 'log', '-1', '--format=%B').trim(), 'mine\nSigned: hook'); assert.equal(g(repo, 'status', '--porcelain', '--', 'mine.txt'), '');
  assert.match(g(repo, 'reflog', '-1', 'feat'), /commit: mine/);
  await rm(hookAt); await rm(path.join(repo, '.git/hooks/commit-msg'));
  // An unfinished merge: the status says so and Commit refuses; the merge stays for git to finish.
  g(repo, 'switch', '-q', '-c', 'side', 'main'); await writeFile(path.join(repo, 'base.txt'), 'side\n'); g(repo, 'commit', '-qam', 'side');
  g(repo, 'switch', '-q', 'feat'); await writeFile(path.join(repo, 'base.txt'), 'feat\n'); g(repo, 'commit', '-qam', 'feat');
  assert.throws(() => g(repo, 'merge', '-q', 'side'));
  await writeFile(path.join(repo, 'base.txt'), 'both\n'); g(repo, 'add', 'base.txt');
  const st = await git.status(id);
  assert.equal(st.op, 'merge'); assert.equal(quickAction(st).disabled, true);
  r = await git.act(id, { root: s.root, action: 'commit', head: s.head(), branch: 'feat', message: 'm', files: ['base.txt'] });
  assert.equal(r.error, 'in-progress'); assert.equal(g(repo, 'rev-parse', '-q', '--verify', 'MERGE_HEAD').trim().length > 0, true);
  g(repo, 'merge', '--abort');
  // A remote with no default P9 can read (trunk, no origin/HEAD, no main or master there): Commit needs the yes.
  g(repo, 'switch', '-q', '-c', 'trunk'); g(repo, 'push', '-q', '-u', 'origin', 'trunk'); g(repo, 'remote', 'set-head', 'origin', '-d');
  g(s.bare, 'symbolic-ref', 'HEAD', 'refs/heads/trunk'); g(s.bare, 'branch', '-q', '-D', 'main'); g(repo, 'branch', '-q', '-dr', 'origin/main');
  await writeFile(path.join(repo, 't.txt'), 't\n');
  const ts = await git.status(id); assert.equal(ts.defaultBranch, null); assert.equal(quickAction(ts).confirmDefault, true);
  r = await git.act(id, { root: s.root, action: 'commit', head: s.head(), branch: 'trunk', message: 't', files: ['t.txt'] });
  assert.equal(r.error, 'default-branch');
  r = await git.act(id, { root: s.root, action: 'commit', head: s.head(), branch: 'trunk', message: 't', files: ['t.txt'], confirmDefault: true });
  assert.equal(r.status, 200, JSON.stringify(r));
  assert.deepEqual(readdirSync(path.join(repo, '.git')).filter(n => n.startsWith('p9-commit-')), [], 'no private index or message left behind');
  assert.ok(LIMITS.actionMs < 600000);
});

// The card in the desktop window, on the real daemon: the rows follow the folder's status, and an unticked file stays out.
const fake = path.join(root, 'test/fake-acp-agent.mjs');
const call = (instance, route, method = 'GET', body) => http({ socketPath: path.join(instance.state, 'daemon.sock'), route, method,
  headers: { ...authenticated(instance.credentials), ...(body === undefined ? {} : { 'content-type': 'application/json', 'x-p9-op': randomUUID() }) },
  body: body === undefined ? undefined : JSON.stringify(body) }).then((r) => ({ status: r.status, body: r.text ? JSON.parse(r.text) : {} }));

const shot = async (page, app, name) => { await page.waitForTimeout(400); const png = await app.evaluate(async ({ BrowserWindow }) => (await BrowserWindow.getAllWindows()[0].webContents.capturePage()).toPNG().toString('base64')); if (!process.env.GITHUB_ACTIONS) console.log('P9_SHOT ' + name + ' ' + png); };

test('Git actions window: the card shows the branch and changes, and Commit with one file unticked commits only the other', { timeout: 180000 }, async (t) => {
  const instance = await daemon(t, undefined, false, async () => ({ args: ['--acp-override', fake] }));
  const repo = path.join(instance.workspace, 'repo'), g = (...a) => execFileSync('git', a, { cwd: repo, encoding: 'utf8' });
  await mkdir(repo); g('init', '-q', '-b', 'main'); g('config', 'user.name', 'T'); g('config', 'user.email', 't@example.invalid'); g('config', 'commit.gpgsign', 'false');
  await writeFile(path.join(repo, 'base.txt'), 'base\n'); g('add', '.'); g('commit', '-qm', 'base'); g('switch', '-q', '-c', 'feat');
  await writeFile(path.join(repo, 'a.txt'), 'a\n'); await writeFile(path.join(repo, 'b.txt'), 'b\n');
  // A chat on the folder with no project: the git rows come from the folder, not from a project.
  const chat = (await call(instance, '/chat', 'POST', { provider: 'claude', folder: 'repo' })).body.conversation;
  const st = await call(instance, `/chat/${chat}/git`);
  assert.equal(st.status, 200, JSON.stringify(st.body)); assert.equal(st.body.branch, 'feat'); assert.equal(st.body.files.length, 2);
  assert.equal((await call(instance, `/chat/${chat}/git`, 'POST', { action: 'nope', branch: 'feat' })).body.error, 'bad-action');

  const profile = path.join(await mkdtemp(path.join(os.tmpdir(), 'p9-git-card-')), 'profile');
  let app = null;
  t.after(async () => { if (app) await closeApp(app); await rm(path.dirname(profile), { recursive: true, force: true }); });
  await mkdir(profile, { recursive: true });
  await writeFile(path.join(profile, 'p9-settings.json'), JSON.stringify({ zoom: 1, closeOnSend: false, focus: { chat: true, dev: false, mission: true }, name: '' }));
  await versionSeen(profile);
  const env = { ...process.env }; delete env.ELECTRON_RUN_AS_NODE;
  app = await _electron.launch({ args: [path.join(root, 'apps/desktop/start.cjs'), '--state', instance.state, '--user-data-dir=' + profile], env, chromiumSandbox: true, timeout: 20000 });
  const page = await app.firstWindow();
  const errors = []; page.on('pageerror', (error) => errors.push(error.message));
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setContentSize(2000, 900));
  await page.locator('#dataNote', { hasText: 'Chat live' }).waitFor({ timeout: 20000 });
  await page.locator(`#navList [data-chat="${chat}"]`).click({ timeout: 15000 });
  const card = page.locator(`.pane[data-id="${chat}"] > .pcard`);
  if (await card.getAttribute('data-folded') === 'true') await card.locator('[data-sprint-fold]').click();
  const git = card.locator('[data-git]');
  await git.locator('[data-git-changes="2"]').waitFor({ timeout: 15000 });
  assert.match(await git.locator('.pc-gitrow b').innerText(), /^feat$/);
  await shot(page, app, 'git-card');
  // The button is Commit; the menu holds Commit… (no PR: no View PR).
  assert.equal(await git.locator('[data-git-go]').innerText(), 'Commit');
  await git.locator('[data-git-menu]').click();
  const menu = page.locator('.lp-menu.git-menu');
  assert.deepEqual(await menu.locator('[data-git-item]').evaluateAll(l => l.map(b => b.dataset.gitItem)), ['commit']);
  await shot(page, app, 'git-menu');
  await page.keyboard.press('Escape');

  await git.locator('[data-git-go]').click();
  const dlg = page.locator('#gitDlg');
  await dlg.locator('.git-files label').nth(1).waitFor({ timeout: 5000 });
  await dlg.locator('label', { hasText: 'b.txt' }).locator('input').uncheck();
  await shot(page, app, 'git-dialog');
  // An empty message is refused in the dialog; nothing is sent.
  await dlg.locator('[data-git-ok]').click();
  assert.equal(await dlg.locator('.git-err').innerText(), 'Write a commit message.');
  await dlg.locator('textarea[name=msg]').fill('add a');
  await dlg.locator('[data-git-ok]').click();
  await git.locator('[data-git-changes="1"]').waitFor({ timeout: 15000 });
  assert.equal(g('show', '--name-only', '--format=%s', 'HEAD').trim(), 'add a\n\na.txt');
  assert.match(g('status', '--porcelain'), /^\?\? b\.txt$/m);
  await page.locator('#toasts', { hasText: 'Committed' }).waitFor({ state: 'attached', timeout: 5000 });
  assert.deepEqual(errors, []);
});
