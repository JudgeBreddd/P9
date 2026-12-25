// Switch branch on the Git card (SECURITY.md § Git actions): the list, the switch, and each thing that stops it, against
// real repositories with a bare folder as their remote; then the dialog, on a desktop and a phone.
import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { chmod, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createGit } from '../apps/server/git-actions.mjs';
import { inFlight } from '../apps/server/git-switch.mjs';
import { failText, gitSaid, switchOff } from '../apps/web/src/git-state.mjs';

const REPO = 'example/repo', URL = 'git@github.com:example/repo.git';
async function setup(t) {
  const top = await mkdtemp(path.join(os.tmpdir(), 'p9-switch-')), repo = path.join(top, 'repo'), bare = path.join(top, 'remote.git');
  t.after(() => rm(top, { recursive: true, force: true }));
  const g = (cwd, ...a) => execFileSync('git', a, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], env: { ...process.env, GIT_CONFIG_GLOBAL: os.devNull, GIT_CONFIG_NOSYSTEM: '1' } }).trim();
  const commit = async (cwd, file, text = file) => { await writeFile(path.join(cwd, file), text + '\n'); g(cwd, 'add', '-f', file); g(cwd, 'commit', '-qm', file); };
  await mkdir(repo); g(top, 'init', '-q', '--bare', '-b', 'main', bare); g(repo, 'init', '-q', '-b', 'main');
  // origin keeps GitHub's address, which a linked checkout must have (insteadOf would rewrite what git says it is): its ssh
  // is a stand-in that serves the bare folder.
  const ssh = `f() { case "$*" in *receive-pack*) git receive-pack "${bare.replaceAll('\\', '/')}" ;; *) git upload-pack "${bare.replaceAll('\\', '/')}" ;; esac; }; f`;
  for (const [k, v] of [['user.name', 'T'], ['user.email', 't@example.invalid'], ['commit.gpgsign', 'false'], ['core.sshCommand', ssh], ['ssh.variant', 'simple']]) g(repo, 'config', k, v);
  g(repo, 'remote', 'add', 'origin', URL);
  await commit(repo, 'base.txt'); g(repo, 'push', '-q', '-u', 'origin', 'main'); g(repo, 'remote', 'set-head', 'origin', 'main');
  g(repo, 'branch', 'side');
  // theirs: on the remote only, and never fetched here.
  g(repo, 'switch', '-q', '-c', 'theirs'); await commit(repo, 'theirs.txt'); g(repo, 'push', '-q', 'origin', 'theirs');
  const tip = g(repo, 'rev-parse', 'HEAD'); g(repo, 'switch', '-q', 'main'); g(repo, 'branch', '-q', '-D', 'theirs'); g(repo, 'update-ref', '-d', 'refs/remotes/origin/theirs');
  const id = randomUUID(), w = { linked: true, busy: new Set(), chats: [] };
  const git = createGit({ link: { row: (x) => (x === id ? { id } : null), cwd: async () => repo, gitCheckout: async (f) => f, githubOf: () => (w.linked ? { repo: REPO, folder: g(repo, 'rev-parse', '--show-toplevel') } : null),
    chatWorking: (x) => w.busy.has(x), workingChats: async () => w.chats } });
  // The switch as the dialog sends it, from what the list showed.
  const go = async (to, more = {}) => { const l = await git.branches(id); return git.act(id, { action: 'switch-branch', root: l.root, branch: l.branch, head: l.head, to, ...more }); };
  return { top, repo, bare, g, commit, id, git, w, go, tip, on: () => g(repo, 'branch', '--show-current') };
}

test('Switch branch lists local and remote branches, and switches to either', { timeout: 60000 }, async (t) => {
  const { repo, bare, g, git, id, go, tip, on } = await setup(t);
  let l = await git.branches(id);
  assert.equal(l.status, 200, JSON.stringify(l));
  assert.deepEqual([l.branch, l.head, l.stale, l.more, l.off], ['main', g(repo, 'rev-parse', 'HEAD'), false, 0, null]);
  assert.deepEqual(l.branches, [{ name: 'main' }, { name: 'side' }, { name: 'theirs', remote: true }]);
  assert.throws(() => g(repo, 'rev-parse', '--verify', 'refs/remotes/origin/theirs'), 'the list fetched');
  let r = await go('side');
  assert.equal(r.status, 200, JSON.stringify(r)); assert.deepEqual([r.done, r.made, r.git.branch, on()], [['switch'], false, 'side', 'side']);
  assert.equal(gitSaid({ action: 'switch-branch' }, { status: 200, body: r }).txt, 'Switched to side.');
  // Only on the remote: fetched, made at its tip and tracking it, also where the clone fetches main alone.
  g(repo, 'config', 'remote.origin.fetch', '+refs/heads/main:refs/remotes/origin/main');
  r = await go('theirs');
  assert.equal(r.status, 200, JSON.stringify(r)); assert.deepEqual([r.done, r.made, r.git.branch, on(), g(repo, 'rev-parse', 'HEAD')], [['fetch', 'switch'], true, 'theirs', 'theirs', tip]);
  assert.deepEqual([g(repo, 'config', 'branch.theirs.remote'), g(repo, 'config', 'branch.theirs.merge')], ['origin', 'refs/heads/theirs']);
  // From a detached HEAD whose commit a branch holds.
  g(repo, 'switch', '-q', '--detach'); r = await go('main'); assert.equal(r.status, 200, JSON.stringify(r)); assert.equal(on(), 'main');
  // A remote that does not answer: its branches as last fetched, and it says so.
  await rm(bare, { recursive: true, force: true }); g(repo, 'update-ref', 'refs/remotes/origin/kept', 'HEAD');
  l = await git.branches(id);
  assert.equal(l.stale, true); assert.deepEqual(l.branches.filter((b) => b.remote), [{ name: 'kept', remote: true }]);
  r = await go('kept'); assert.deepEqual([r.error, r.step, on()], ['step-failed', 'fetch', 'main']);
});

test('Switch branch is refused for each thing that stops it, says which, and changes nothing', { timeout: 120000 }, async (t) => {
  const { top, repo, g, commit, git, id, w, go, on } = await setup(t);
  const stops = async (error, words) => {
    const before = g(repo, 'rev-parse', 'HEAD'), was = on(), l = await git.branches(id), r = await go('side');
    assert.equal(l.off?.error, error, JSON.stringify(l.off)); assert.deepEqual([r.status, r.error], [409, error], JSON.stringify(r));
    assert.deepEqual([g(repo, 'rev-parse', 'HEAD'), on()], [before, was]);
    assert.match(switchOff(l.off), words); assert.match(failText({ status: 409, body: r }), words); assert.doesNotMatch(switchOff(l.off), /Nothing was changed/);
  };
  // This chat is working.
  w.busy.add(id); await stops('chat-working', /^This chat is working/); w.busy.clear();
  // Another chat works in the folder, or below it. One in another worktree, in a folder beside it, or this chat's own row does not count.
  const inner = path.join(repo, 'inner'), other = { id: randomUUID(), title: 'Prices in cents' };
  await mkdir(path.join(repo, '.git', 'info'), { recursive: true }); await writeFile(path.join(repo, '.git', 'info', 'exclude'), 'inner\npkg\n.env\n');
  await mkdir(path.join(repo, 'pkg'));
  for (const folders of [[repo], [path.join(repo, 'pkg')], [top, repo]]) { w.chats = [{ ...other, folders }]; await stops('folder-in-use', /Prices in cents, is working in this folder/); }
  // One that starts outside the repository, in a project linked to this folder, works here too.
  w.chats = [{ ...other, folders: [top], linked: repo }]; await stops('folder-in-use', /Prices in cents/);
  g(repo, 'worktree', 'add', '-q', '-b', 'held', inner);
  w.chats = [{ ...other, folders: [inner] }, { ...other, folders: [repo + '-2'] }, { ...other, folders: [] }, { ...other, folders: [inner], linked: repo }, { id, title: 'me', folders: [repo] }];
  assert.equal((await git.branches(id)).off, null); w.chats = [];
  // A branch open in another folder is listed with that folder, and refused with it.
  const at = g(inner, 'rev-parse', '--show-toplevel');
  assert.deepEqual((await git.branches(id)).branches.find((b) => b.name === 'held'), { name: 'held', folder: at });
  let r = await go('held'); assert.deepEqual([r.error, r.folder, on()], ['branch-elsewhere', at, 'main']); assert.ok(failText({ status: 409, body: r }).includes(at));
  // Changes: an untracked file counts.
  await writeFile(path.join(repo, 'new.txt'), 'new\n'); await stops('dirty', /uncommitted changes/); await rm(path.join(repo, 'new.txt'));
  await writeFile(path.join(repo, 'base.txt'), 'mine\n'); await stops('dirty', /uncommitted changes/); g(repo, 'checkout', '-q', '--', 'base.txt');
  // A merge under way, with nothing left to change in the files.
  g(repo, 'update-ref', 'refs/heads/other', 'HEAD'); await writeFile(path.join(repo, '.git', 'MERGE_HEAD'), g(repo, 'rev-parse', 'HEAD') + '\n');
  await stops('in-progress', /^A merge is not finished/); await rm(path.join(repo, '.git', 'MERGE_HEAD'));
  g(repo, 'bisect', 'start'); await stops('in-progress', /^A bisect is not finished/); g(repo, 'bisect', 'reset');
  // Commits on no branch.
  g(repo, 'switch', '-q', '--detach'); await commit(repo, 'stray.txt'); await stops('detached-commits', /commits on no branch/); g(repo, 'switch', '-q', 'main');
  // An ignored file the other branch tracks is kept: git stops.
  g(repo, 'switch', '-q', '-c', 'env'); await commit(repo, '.env', 'theirs'); g(repo, 'switch', '-q', 'main'); await writeFile(path.join(repo, '.env'), 'secret\n');
  assert.equal((await git.branches(id)).off, null);
  r = await go('env'); assert.deepEqual([r.error, r.step, on()], ['step-failed', 'switch', 'main'], JSON.stringify(r)); assert.equal(await readFile(path.join(repo, '.env'), 'utf8'), 'secret\n');
  // What the list showed is no longer so, a bad name, the branch it is on, a folder field, and a project with no link.
  for (const [to, more, error] of [['side', { root: top }, 'folder-moved'], ['side', { branch: 'env' }, 'branch-moved'], ['side', { head: 'a'.repeat(40) }, 'branch-moved'], ['main', {}, 'same-branch'],
    ['--force', {}, 'bad-branch'], ['a..b', {}, 'bad-branch'], ['@{-1}', {}, 'bad-branch'], [undefined, {}, 'bad-branch'], ['side', { head: 5 }, 'bad-head'], ['side', { folder: at }, 'bad-folder']]) {
    r = await go(to, more); assert.equal(r.error, error, `${to} ${JSON.stringify(more)}: ${JSON.stringify(r)}`); assert.equal(on(), 'main');
  }
  r = await go('nowhere'); assert.deepEqual([r.error, r.step], ['step-failed', 'fetch']);
  const l = await git.branches(id); w.linked = false;
  assert.equal((await git.branches(id)).error, 'github-not-linked');
  assert.equal((await git.act(id, { action: 'switch-branch', root: l.root, branch: l.branch, head: l.head, to: 'side' })).error, 'github-not-linked'); assert.equal(on(), 'main');
});

test('Switch branch checks again after a fetch, and a failing post-checkout hook does not hide a finished switch', { timeout: 60000, skip: process.platform === 'win32' && 'the stand-in git is a script' }, async (t) => {
  const { top, repo, git, id, w, go, on } = await setup(t), PATH = process.env.PATH, bin = path.join(top, 'bin'), mark = path.join(top, 'fetching'), l = await git.branches(id);
  t.after(async () => { process.env.PATH = PATH; await rm(mark, { force: true }); });
  const real = execFileSync('sh', ['-c', 'command -v git'], { encoding: 'utf8' }).trim();
  await mkdir(bin); await writeFile(path.join(bin, 'git'), `#!/bin/sh\ncase " $* " in *" fetch "*) : > "${mark}"; while [ -e "${mark}" ]; do sleep 0.05; done ;; esac\nexec "${real}" "$@"\n`); await chmod(path.join(bin, 'git'), 0o755);
  process.env.PATH = bin + path.delimiter + PATH;
  const body = { action: 'switch-branch', root: l.root, branch: l.branch, head: l.head, to: 'theirs' }, going = git.act(id, body);
  let early; void going.then((r) => { early = r; });
  while (!existsSync(mark)) { assert.equal(early, undefined, 'it ended before the fetch: ' + JSON.stringify(early)); await new Promise((res) => setTimeout(res, 20)); }
  assert.equal((await git.act(id, { ...body, to: 'side' })).error, 'busy');
  w.chats = [{ id: randomUUID(), title: '', folders: [repo] }]; await rm(mark); // another chat starts there meanwhile
  let r = await going; process.env.PATH = PATH; w.chats = [];
  assert.equal(r.error, 'folder-in-use', JSON.stringify(r)); assert.equal(on(), 'main'); assert.match(failText({ status: 409, body: r }), /Untitled chat/);
  await writeFile(path.join(repo, '.git', 'hooks', 'post-checkout'), '#!/bin/sh\necho no luck >&2\nexit 1\n', { mode: 0o755 });
  r = await go('side');
  assert.equal(r.status, 200, JSON.stringify(r)); assert.equal(on(), 'side');
  const said = gitSaid({ action: 'switch-branch' }, { status: 200, body: r }); assert.equal(said.level, 'warn'); assert.match(said.txt, /^Switched to side, but .*no luck/);
});

test('a chat counts as working while anything of it is in flight or it is in a terminal, not when it is idle or archived', () => {
  const chat = (live, idle, handed) => ({ isLive: () => live, idleLive: () => (idle ? ['c'] : []), handedOff: () => handed });
  const of = (state, live, idle, handed = false, archived = 0) => inFlight({ id: 'c', state, archived }, chat(live, idle, handed));
  assert.deepEqual([of('turn', true, false), of('stopping', true, false), of('moving', false, false), of('running', true, false), of('idle', false, false, true)], [true, true, true, true, true]);
  assert.deepEqual([of('running', true, true), of('idle', false, false), of('turn', true, false, false, 1)], [false, false, false]);
});

test('the Git card\'s Switch branch dialog lists, finds and switches, and says what stops it, on a desktop and a phone', { timeout: 90000 }, async (t) => {
  const { openDist, LIST, HISTORY } = await import('./next-live-shared.mjs');
  const { server, browser } = await openDist(t);
  for (const width of [1440, 390]) {
    const phone = width === 390, page = await browser.newPage({ viewport: { width, height: 844 }, ...(phone && { hasTouch: true, isMobile: true }) }), errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    await page.addInitScript(({ LIST, HISTORY }) => {
      const ST = { root: '/srv/work/card-shop', branch: 'main', isDefault: true, defaultBranch: 'main', head: 'a'.repeat(40), remote: 'origin', upstream: 'origin/main', ahead: 0, behind: 0, stamp: 's1', files: [] };
      window.st = ST; window.sent = []; window.off = null;
      window.p9 = { openLink: async () => ({ opened: true }), chat: async (action, body) => {
        if (action === 'list') return { status: 200, body: { conversations: LIST, lists: {} } };
        if (action === 'projects') return { status: 200, body: { projects: [{ id: 'p1', name: 'Card shop', github: { repo: 'example/shop', folder: 'checkout' } }] } };
        if (action === 'events' && body.only) return { status: 200, body: { events: HISTORY.filter((e) => body.only.includes(e.conversation)), cursor: 8 } };
        if (action === 'gitStatus') return { status: 200, body: window.st };
        if (action === 'gitPr') return { status: 200, body: { root: ST.root, remote: 'origin', branch: 'main', local: 'main', gh: 'ok', pr: null } };
        if (action === 'gitBranches') return { status: 200, body: { root: ST.root, branch: window.st.branch, head: ST.head, more: 0, stale: false, off: window.off, branches: [
          { name: 'main' }, { name: 'prices-in-cents' }, { name: 'checkout-totals', folder: '/srv/work/card-shop-pr-20' }, { name: 'a-branch-with-a-very-long-name-that-does-not-fit-on-a-phone-at-all' },
          ...Array.from({ length: 120 }, (_, i) => ({ name: `bot/update-${i}`, remote: true }))] } };
        if (action === 'gitAct') { window.sent.push(body.act); window.st = { ...ST, branch: body.act.to, isDefault: false }; return { status: 200, body: { done: ['switch'], branch: body.act.to, made: false, git: window.st } }; }
        if (action === 'macros') return { status: 200, body: { macros: [] } };
        if (action === 'macroRuns') return { status: 200, body: { runs: [] } };
        if (action === 'chatFolder') return { status: 200, body: { folder: ST.root, branch: 'main', cursor: 8 } };
        return new Promise(() => {});
      } };
    }, { LIST, HISTORY });
    await page.goto(`http://127.0.0.1:${server.address().port}/next/`);
    const shot = async (name) => { if (process.env.GITHUB_ACTIONS) return; for (const theme of ['', '-light']) {
      await page.evaluate((light) => document.documentElement.classList.toggle('dark', !light), !!theme); await page.waitForTimeout(300);
      console.log(`P9_SHOT ${name}-${width}${theme} ` + (await page.screenshot()).toString('base64'));
    } await page.evaluate(() => document.documentElement.classList.add('dark')); };
    const open = async (menu = false) => {
      const panels = page.getByRole('button', { name: 'Open workspace panels', exact: true });
      if (phone && !await page.locator('[data-slot="git-menu"]').isVisible()) await panels.click({ timeout: 15000 });
      await page.locator('[data-slot="git-menu"]').click({ timeout: 15000 });
      await page.locator('[data-git-item="branches"]').waitFor(); if (menu) await shot('git-switch-menu');
      await page.locator('[data-git-item="branches"]').click();
    };
    const dialog = page.getByRole('dialog', { name: 'Switch branch' }), row = (name) => dialog.locator(`[data-branch="${name}"]`);
    await open(true); await row('main').waitFor();
    assert.deepEqual([await row('main').isDisabled(), await row('checkout-totals').isDisabled(), await row('prices-in-cents').isDisabled()], [true, true, false]);
    assert.match(await row('checkout-totals').innerText(), /Open in \/srv\/work\/card-shop-pr-20/); assert.match(await row('bot/update-1').innerText(), /on GitHub/);
    await dialog.getByText('24 more: type part of a name to find one.').waitFor({ state: 'attached' });
    assert.equal(await dialog.evaluate((d) => d.scrollWidth > d.clientWidth), false, 'the dialog scrolls sideways');
    const box = await dialog.boundingBox(); assert.ok(box.x >= 0 && box.x + box.width <= width && box.y >= 0 && box.y + box.height <= 844, JSON.stringify(box));
    await shot('git-switch');
    // Find narrows the list to a branch past the first hundred.
    await dialog.getByLabel('Find a branch').fill('update-119'); assert.equal(await dialog.locator('[data-branch]').count(), 1); assert.equal(await row('bot/update-119').isDisabled(), false);
    await dialog.getByLabel('Find a branch').fill('');
    await row('prices-in-cents').click();
    await page.locator('[data-slot="toast-title"]').filter({ hasText: 'Switched to prices-in-cents.' }).waitFor();
    assert.deepEqual(await page.evaluate(() => window.sent), [{ action: 'switch-branch', root: '/srv/work/card-shop', branch: 'main', head: 'a'.repeat(40), to: 'prices-in-cents' }]);
    // Something stops it: the dialog says what, and no branch can be pressed.
    await page.evaluate(() => { window.off = { error: 'folder-in-use', chat: { id: 'x', title: 'Prices in cents' } }; });
    await open(); await dialog.locator('[data-slot="git-switch-off"]').filter({ hasText: 'Another chat, Prices in cents, is working in this folder, or open there in a terminal.' }).waitFor();
    assert.equal(await dialog.locator('[data-branch]:not([disabled])').count(), 0);
    await shot('git-switch-off');
    assert.deepEqual(errors, []);
    await page.close();
  }
});
