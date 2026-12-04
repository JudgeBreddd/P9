// Git actions (SECURITY.md § Git actions): the card's git button. First the label and menu rules per git state
// (apps/web/src/git-state.mjs), then the daemon module (apps/server/git-actions.mjs) on a real temp repository with a bare
// remote and a fake GitHub CLI on PATH that records what it was asked.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, writeFile, readFile, rm, chmod, mkdir } from 'node:fs/promises';
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import os from 'node:os';
import path from 'node:path';
import { quickAction, menuItems } from '../apps/web/src/git-state.mjs';
import { createGit, parsePorcelain } from '../apps/server/git-actions.mjs';
import { _electron } from '@playwright/test';
import { daemon, http, authenticated, root, versionSeen, closeApp } from './helpers.mjs';

const ST = (o = {}) => ({ branch: 'feat', isDefault: false, files: [], upstream: 'origin/feat', ahead: 0, behind: 0, aheadOfDefault: 1, remote: 'origin', gh: 'ok', pr: null, ...o });
const one = [{ path: 'a.txt' }];

test('Git actions: the button follows the state, and each off step says why', () => {
  const q = (o) => { const r = quickAction(ST(o)); return r.disabled ? 'off:' + r.label : r.label + '>' + r.action; };
  assert.equal(q({ files: one, upstream: null, ahead: 0, aheadOfDefault: 0 }), 'Commit, push & open PR>commit_push_pr');
  assert.equal(q({ files: one, pr: { state: 'open', url: 'u' } }), 'Commit & push>commit_push');
  assert.equal(q({ files: one, gh: 'missing' }), 'Commit & push>commit_push');
  assert.equal(q({ files: one, isDefault: true, branch: 'main' }), 'Commit & push>commit_push');
  assert.equal(quickAction(ST({ files: one, isDefault: true })).confirmDefault, true);
  assert.equal(q({ ahead: 2 }), 'Push & open PR>push_pr');
  assert.equal(q({ upstream: null, ahead: 1 }), 'Push & open PR>push_pr');
  assert.equal(q({ ahead: 2, pr: { state: 'open', url: 'u' } }), 'Push>push');
  assert.equal(q({}), 'Open PR>pr');
  assert.equal(q({ pr: { state: 'open', url: 'https://x/pr/1' } }), 'View PR>view');
  assert.equal(quickAction(ST({ pr: { state: 'open', url: 'https://x/pr/1' } })).url, 'https://x/pr/1');
  assert.equal(q({ behind: 1 }), 'Pull>pull');
  assert.equal(q({ behind: 1, files: one }), 'Commit>commit');
  assert.equal(q({ behind: 1, ahead: 1 }), 'off:Sync');
  assert.equal(q({ branch: null }), 'off:Commit');
  assert.equal(q({ remote: null, files: one }), 'Commit>commit');
  assert.equal(q({ remote: null }), 'off:Up to date');
  assert.equal(q({ isDefault: true, branch: 'main', aheadOfDefault: 0 }), 'off:Up to date');
  assert.equal(q({ aheadOfDefault: 0 }), 'off:Up to date');
  assert.equal(quickAction(null).disabled, true);
  assert.match(quickAction({ error: 'not-a-repo' }).why, /not a git repository/);

  const m = (o) => Object.fromEntries(menuItems(ST(o)).map(i => [i.action, i.why || 'on']));
  assert.deepEqual(m({ files: one, ahead: 1, upstream: 'origin/feat' }), { commit: 'on', push: 'on', pull: 'on', pr: 'Push the branch first.' });
  assert.deepEqual(m({}), { commit: 'No changes to commit.', push: 'Nothing to push.', pull: 'on', pr: 'on' });
  assert.match(m({ behind: 1 }).push, /behind/);
  assert.match(m({ gh: 'signed-out' }).pr, /gh auth login/);
  assert.match(m({ isDefault: true }).pr, /default branch/);
  assert.match(m({ pr: { state: 'open' } }).pr, /already has an open PR/);
  assert.match(m({ branch: null }).commit, /Detached/);
  assert.match(m({ upstream: null }).pull, /no upstream/);
});

test('Git actions: porcelain v2 parse keeps renames whole and spaces in names', () => {
  const t = ['# branch.oid abc', '# branch.head feat', '# branch.upstream origin/feat', '# branch.ab +2 -1',
    '1 .M N... 100644 100644 100644 a b my file.txt', '2 R. N... 100644 100644 100644 a b R100 new.txt', 'old.txt', '? un tracked.md', ''].join('\0');
  assert.deepEqual(parsePorcelain(t), { branch: 'feat', upstream: 'origin/feat', ahead: 2, behind: 1, files: [
    { path: 'my file.txt', xy: '.M' }, { path: 'new.txt', xy: 'R.', from: 'old.txt' }, { path: 'un tracked.md', xy: '??' }] });
  assert.equal(parsePorcelain('# branch.head (detached)\0').branch, null);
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
  return { top, repo, root, bare, bin, id, git, g, ghLog: async () => (await readFile(path.join(top, 'gh.log'), 'utf8').catch(() => '')) };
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
  let r = await git.act(id, { root: s.root, action: 'commit', branch: 'main', message: 'add a', files: ['a.txt'] });
  assert.equal(r.status, 409); assert.equal(r.error, 'default-branch');
  // The card showed another branch: nothing changes.
  r = await git.act(id, { root: s.root, action: 'commit', branch: 'feat', message: 'add a', files: ['a.txt'], confirmDefault: true });
  assert.equal(r.error, 'branch-moved'); assert.equal(g(repo, 'rev-list', '--count', 'HEAD').trim(), '1');
  // A path the status did not list is refused.
  r = await git.act(id, { root: s.root, action: 'commit', branch: 'main', message: 'x', files: ['../etc/passwd'], confirmDefault: true });
  assert.equal(r.error, 'file-not-changed');
  // The card showed another folder: nothing changes.
  r = await git.act(id, { root: path.join(s.top, 'elsewhere'), action: 'commit', branch: 'main', message: 'x', files: ['a.txt'], confirmDefault: true });
  assert.equal(r.error, 'folder-moved'); assert.equal(g(repo, 'rev-list', '--count', 'HEAD').trim(), '1');
  // Commit on a new branch: only a.txt goes in; b.txt stays untracked, and a staged c.txt stays staged and out.
  await writeFile(path.join(repo, 'c.txt'), 'c\n'); g(repo, 'add', 'c.txt');
  r = await git.act(id, { root: s.root, action: 'commit', branch: 'main', message: 'add a', files: ['a.txt'], newBranch: 'feat' });
  assert.equal(r.status, 200, JSON.stringify(r)); assert.deepEqual(r.done, ['branch', 'commit']);
  assert.equal(g(repo, 'branch', '--show-current').trim(), 'feat');
  assert.equal(g(repo, 'show', '--name-only', '--format=%s', 'HEAD').trim(), 'add a\n\na.txt');
  assert.match(g(repo, 'status', '--porcelain'), /^A {2}c\.txt$/m); assert.match(g(repo, 'status', '--porcelain'), /^\?\? b\.txt$/m);
  r = await git.act(id, { root: s.root, action: 'commit', branch: 'feat', message: 'x', files: ['b.txt'], newBranch: 'feat' });
  assert.equal(r.error, 'branch-exists');
  r = await git.act(id, { root: s.root, action: 'commit', branch: 'feat', message: 'x', files: ['b.txt'], newBranch: '-bad' });
  assert.equal(r.error, 'bad-branch');
  r = await git.act(id, { root: s.root, action: 'commit', branch: 'feat', message: '  ', files: ['b.txt'] });
  assert.equal(r.error, 'bad-message');
  // Detached HEAD refuses.
  g(repo, 'stash', '-q', '-u'); g(repo, 'checkout', '-q', '--detach');
  r = await git.act(id, { root: s.root, action: 'push', branch: 'feat' });
  assert.equal(r.error, 'detached');
});

test('Git actions: a failing hook stops the commit and its output comes back', async (t) => {
  const s = await setup(), PATH = process.env.PATH; process.env.PATH = s.bin + path.delimiter + PATH;
  t.after(async () => { process.env.PATH = PATH; await rm(s.top, { recursive: true, force: true }); });
  await writeFile(path.join(s.repo, '.git/hooks/pre-commit'), '#!/bin/sh\necho "lint says no" >&2\nexit 1\n'); await chmod(path.join(s.repo, '.git/hooks/pre-commit'), 0o755);
  s.g(s.repo, 'switch', '-q', '-c', 'feat');
  await writeFile(path.join(s.repo, 'a.txt'), 'a\n');
  const r = await s.git.act(s.id, { root: s.root, action: 'commit', branch: 'feat', message: 'a', files: ['a.txt'] });
  assert.equal(r.status, 409); assert.equal(r.error, 'step-failed'); assert.equal(r.step, 'commit'); assert.match(r.output, /lint says no/);
  assert.equal(s.g(s.repo, 'rev-list', '--count', 'HEAD').trim(), '1');
});

test('Git actions: commit, push and open PR in one go; the open PR is reused, unpushed work refused', async (t) => {
  const s = await setup(), PATH = process.env.PATH; process.env.PATH = s.bin + path.delimiter + PATH;
  t.after(async () => { process.env.PATH = PATH; await rm(s.top, { recursive: true, force: true }); });
  const { git, id, repo, g, bare } = s;
  g(repo, 'switch', '-q', '-c', 'feat');
  await writeFile(path.join(repo, 'a.txt'), 'a\n');
  let st = await git.status(id);
  assert.equal(st.gh, 'ok'); assert.equal(st.pr, null); assert.equal(st.upstream, null);
  assert.equal(quickAction(st).action, 'commit_push_pr');
  // PR before a push: refused, nothing created.
  g(repo, 'add', 'a.txt'); g(repo, 'commit', '-qm', 'local');
  let r = await git.act(id, { root: s.root, action: 'pr', branch: 'feat' });
  assert.equal(r.error, 'unpushed'); assert.doesNotMatch(await s.ghLog(), /pr create/);
  await writeFile(path.join(repo, 'b.txt'), 'b\n');
  r = await git.act(id, { root: s.root, action: 'commit_push_pr', branch: 'feat', message: 'add b', files: ['b.txt'] });
  assert.equal(r.status, 200, JSON.stringify(r)); assert.deepEqual(r.done, ['commit', 'push', 'pr']);
  assert.equal(r.pr.number, 7); assert.equal(r.pr.url, 'https://github.com/example/repo/pull/7');
  assert.equal(g(bare, 'rev-parse', 'refs/heads/feat').trim(), g(repo, 'rev-parse', 'HEAD').trim());
  assert.equal(g(repo, 'rev-parse', '--abbrev-ref', '@{u}').trim(), 'origin/feat');
  assert.match(await s.ghLog(), /^pr create --repo example\/repo --head feat --base main --fill$/m);
  // Now the button shows the PR, and a second open reuses it.
  st = await git.status(id); assert.equal(quickAction(st).label, 'View PR');
  r = await git.act(id, { root: s.root, action: 'pr', branch: 'feat' });
  assert.equal(r.reused, true); assert.equal((await s.ghLog()).match(/pr create/g).length, 1);
  // Behind its upstream: Pull fast-forwards.
  const other = path.join(s.top, 'other'); g(s.top, 'clone', '-q', '-b', 'feat', bare, other);
  g(other, 'config', 'user.name', 'T'); g(other, 'config', 'user.email', 't@example.invalid');
  await writeFile(path.join(other, 'c.txt'), 'c\n'); g(other, 'add', '.'); g(other, 'commit', '-qm', 'c'); g(other, 'push', '-q');
  g(repo, 'fetch', '-q');
  st = await git.status(id); assert.equal(st.behind, 1); assert.equal(quickAction(st).action, 'pull');
  r = await git.act(id, { root: s.root, action: 'pull', branch: 'feat' });
  assert.equal(r.status, 200, JSON.stringify(r)); assert.equal(r.status === 200 && (await git.status(id)).behind, 0);
});

test('Git actions: no gh, or gh signed out, says so and opens no PR', async (t) => {
  const s = await setup(), PATH = process.env.PATH;
  t.after(async () => { process.env.PATH = PATH; await rm(s.top, { recursive: true, force: true }); });
  s.g(s.repo, 'switch', '-q', '-c', 'feat');
  await writeFile(path.join(s.bin, 'gh'), '#!/bin/sh\necho "To get started with GitHub CLI, please run:  gh auth login" >&2\nexit 4\n');
  process.env.PATH = s.bin + path.delimiter + PATH;
  assert.equal((await s.git.status(s.id)).gh, 'signed-out');
  await rm(path.join(s.bin, 'gh'));
  process.env.PATH = s.bin + path.delimiter + '/usr/bin' + path.delimiter + '/bin'; // git, no gh
  const st = await s.git.status(s.id);
  if (st.gh !== 'missing') t.skip('a real gh is on /usr/bin here'); else assert.equal(menuItems(st).find(i => i.action === 'pr').disabled, true);
});

test('Git actions: a picked name is never a pattern, a refused commit keeps the staging, reads run no filter, a package folder commits its repo path, a push onto the remote default asks', async (t) => {
  const s = await setup(), PATH = process.env.PATH; process.env.PATH = s.bin + path.delimiter + PATH;
  t.after(async () => { process.env.PATH = PATH; await rm(s.top, { recursive: true, force: true }); });
  const { git, id, repo, g } = s;
  g(repo, 'switch', '-q', '-c', 'feat');
  // notes[1].txt picked, notes1.txt not: as a pattern the brackets would match notes1.txt too.
  await writeFile(path.join(repo, 'notes[1].txt'), 'x\n'); await writeFile(path.join(repo, 'notes1.txt'), 'y\n');
  let r = await git.act(id, { root: s.root, action: 'commit', branch: 'feat', message: 'n', files: ['notes[1].txt'] });
  assert.equal(r.status, 200, JSON.stringify(r)); assert.equal(g(repo, 'show', '--name-only', '--format=', 'HEAD').trim(), 'notes[1].txt');
  assert.match(g(repo, 'status', '--porcelain'), /^\?\? notes1\.txt$/m);
  // A refused commit: the half-staged file keeps its staged copy, and the new file is not left in the index.
  await writeFile(path.join(repo, 'base.txt'), 'staged\n'); g(repo, 'add', 'base.txt'); await writeFile(path.join(repo, 'base.txt'), 'working\n');
  await writeFile(path.join(repo, '.git/hooks/pre-commit'), '#!/bin/sh\nexit 1\n'); await chmod(path.join(repo, '.git/hooks/pre-commit'), 0o755);
  r = await git.act(id, { root: s.root, action: 'commit', branch: 'feat', message: 'b', files: ['base.txt', 'notes1.txt'] });
  assert.equal(r.error, 'step-failed');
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
  r = await pkg.act(id, { root: s.root, action: 'commit', branch: 'feat', message: 'pkg', files: ['pkg/x.txt'] });
  assert.equal(r.status, 200, JSON.stringify(r)); assert.equal(g(repo, 'show', '--name-only', '--format=', 'HEAD').trim(), 'pkg/x.txt');
  // A branch tracking the remote's default (main): the remote says main is its default, so the push asks; nothing is pushed.
  const before = g(s.bare, 'rev-parse', 'refs/heads/main').trim();
  g(repo, 'switch', '-q', '-c', 'work', '--track', 'origin/main'); await writeFile(path.join(repo, 'w.txt'), 'w\n'); g(repo, 'add', 'w.txt'); g(repo, 'commit', '-qm', 'w');
  r = await git.act(id, { root: s.root, action: 'push', branch: 'work' });
  assert.equal(r.error, 'default-branch'); assert.equal(r.target, 'main'); assert.equal(r.known, true);
  assert.equal(g(s.bare, 'rev-parse', 'refs/heads/main').trim(), before);
  r = await git.act(id, { root: s.root, action: 'push', branch: 'work', confirmDefault: true });
  assert.equal(r.status, 200, JSON.stringify(r)); assert.equal(g(s.bare, 'rev-parse', 'refs/heads/main').trim(), g(repo, 'rev-parse', 'HEAD').trim());
  assert.equal(g(s.bare, 'branch', '--list', 'work').trim(), '');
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
  const project = (await call(instance, '/projects', 'POST', { name: 'Repo', work: { kind: 'linked', folder: 'repo' } })).body.project.id;
  const chat = (await call(instance, '/chat', 'POST', { provider: 'claude', project })).body.conversation;
  const st = await call(instance, `/chat/${chat}/git`);
  assert.equal(st.status, 200, JSON.stringify(st.body)); assert.equal(st.body.branch, 'feat'); assert.equal(st.body.files.length, 2);
  assert.equal((await call(instance, `/chat/${chat}/git`, 'POST', { action: 'nope', branch: 'feat' })).body.error, 'bad-action');

  const profile = path.join(await mkdtemp(path.join(os.tmpdir(), 'p9-git-card-')), 'profile');
  await mkdir(profile, { recursive: true });
  await writeFile(path.join(profile, 'p9-settings.json'), JSON.stringify({ zoom: 1, closeOnSend: false, focus: { chat: true, dev: false, mission: true }, name: '' }));
  await versionSeen(profile);
  const env = { ...process.env }; delete env.ELECTRON_RUN_AS_NODE;
  const app = await _electron.launch({ args: [path.join(root, 'apps/desktop/start.cjs'), '--state', instance.state, '--user-data-dir=' + profile], env, chromiumSandbox: true, timeout: 20000 });
  t.after(async () => { await closeApp(app); await rm(path.dirname(profile), { recursive: true, force: true }); });
  const page = await app.firstWindow();
  const errors = []; page.on('pageerror', (error) => errors.push(error.message));
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setContentSize(2000, 900));
  await page.locator('#dataNote', { hasText: 'Chat live' }).waitFor({ timeout: 20000 });
  const zone = page.locator(`#navList [data-zone="${project}"]`);
  await zone.locator(`[data-proj="${project}"]`).waitFor({ timeout: 15000 });
  if (await zone.locator(`[data-chat="${chat}"]`).count() === 0) await zone.locator(`[data-toggle="${project}"]`).click();
  await zone.locator(`[data-chat="${chat}"]`).click({ timeout: 10000 });
  const card = page.locator(`.pane[data-id="${chat}"] > .pcard`);
  if (await card.getAttribute('data-folded') === 'true') await card.locator('[data-sprint-fold]').click();
  const git = card.locator('[data-git]');
  await git.locator('[data-git-changes="2"]').waitFor({ timeout: 15000 });
  assert.match(await git.locator('.pc-gitrow b').innerText(), /^feat$/);
  await shot(page, app, 'git-card');
  // No remote: the button is a plain Commit; the menu says why Push and Open PR are off.
  assert.equal(await git.locator('[data-git-go]').innerText(), 'Commit');
  await git.locator('[data-git-menu]').click();
  const menu = page.locator('.lp-menu.git-menu');
  assert.equal(await menu.locator('[data-git-item="push"]').getAttribute('title'), 'No remote to push to.');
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
