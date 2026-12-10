// Git actions, written text (SECURITY.md § Git actions, "Written text"): Write it in the git card has the agent from
// Settings > Git (or the chat's own) write a commit message or a PR's title and body. First the module on a real repository
// with a stand-in writer (what the prompt holds, what it never does), then the daemon starting the real writer session
// (the fake agent) in its no-write mode with no MCP server.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, writeFile, rm, mkdir } from 'node:fs/promises';
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import os from 'node:os';
import path from 'node:path';
import { createGit } from '../apps/server/git-actions.mjs';
import { NARROW } from '../apps/server/agents.mjs';
import { _electron } from '@playwright/test';
import { daemon, http, authenticated, root } from './helpers.mjs';

const env = { ...process.env, GIT_CONFIG_GLOBAL: os.devNull, GIT_CONFIG_NOSYSTEM: '1' };
// A repository on branch feat, one commit past main, with a bare remote whose HEAD names main, and a PR template on main.
async function repoAt(repo, top) {
  const g = (...a) => execFileSync('git', a, { cwd: repo, encoding: 'utf8', env }), bare = path.join(top, 'remote.git');
  await mkdir(repo, { recursive: true });
  execFileSync('git', ['init', '-q', '--bare', '-b', 'main', bare], { env });
  g('init', '-q', '-b', 'main'); g('config', 'user.name', 'T'); g('config', 'user.email', 't@example.invalid'); g('config', 'commit.gpgsign', 'false');
  g('remote', 'add', 'origin', bare);
  await mkdir(path.join(repo, '.github')); await writeFile(path.join(repo, '.github/pull_request_template.md'), '## What\nPR-TEMPLATE-MARK\n');
  await writeFile(path.join(repo, 'base.txt'), 'base\n'); await writeFile(path.join(repo, 'old.txt'), 'old\n'); g('add', '.'); g('commit', '-qm', 'base');
  g('push', '-q', '-u', 'origin', 'main'); g('remote', 'set-head', 'origin', 'main');
  g('switch', '-q', '-c', 'feat'); await writeFile(path.join(repo, 'base.txt'), 'base\nmore\n'); g('commit', '-qam', 'LOG-MARK the feature');
  // Changes for a commit: two edited files, one new, one renamed.
  await writeFile(path.join(repo, 'base.txt'), 'base\nmore\nand more\n'); await writeFile(path.join(repo, 'b.txt'), 'b\n'); g('add', 'b.txt'); g('commit', '-qm', 'b');
  await writeFile(path.join(repo, 'b.txt'), 'b changed\n'); await writeFile(path.join(repo, 'new.txt'), 'new\n'); g('mv', 'old.txt', 'moved.txt');
  return g;
}

test('Git write: the prompt holds only the picked files\' changes, or the branch\'s commits and template, and nothing changes', async (t) => {
  const top = await mkdtemp(path.join(os.tmpdir(), 'p9-gitw-')), repo = path.join(top, 'repo');
  t.after(() => rm(top, { recursive: true, force: true }));
  const g = await repoAt(repo, top), id = randomUUID(), asked = [];
  let who = { provider: 'claude', model: 'model-a', effort: 'high', style: 'Use the imperative mood.' }, answer = { text: 'Add the thing\n\nBecause.' };
  const git = createGit({ link: { row: (x) => (x === id ? { id } : null), cwd: async () => repo }, writer: { who: () => who, write: async (w, prompt, cwd) => { asked.push({ w, prompt, cwd }); return answer; } } });
  const before = g('status', '--porcelain=v2', '-z'), head = g('rev-parse', 'HEAD');
  // Commit: base.txt, the new file and the rename (its old name with it); b.txt is not picked, so its diff is not sent.
  let r = await git.act(id, { action: 'write', kind: 'commit', files: ['base.txt', 'new.txt', 'moved.txt'] });
  assert.equal(r.status, 200, JSON.stringify(r)); assert.equal(r.message, 'Add the thing\n\nBecause.');
  const p = asked.at(-1).prompt;
  assert.deepEqual([...p.matchAll(/^diff --git a\/(\S+)/gm)].map((m) => m[1]).sort(), ['base.txt', 'new.txt', 'old.txt']);
  assert.match(p, /^rename from old\.txt$/m, 'a rename is sent as a move, not a delete and a new file');
  assert.doesNotMatch(p, /b changed/); assert.match(p, /\+and more/); assert.match(p, /\+new/);
  assert.match(p, /^The person's own instructions for how to write it: Use the imperative mood\.$/m);
  assert.equal(asked.at(-1).cwd, g('rev-parse', '--show-toplevel').trim()); assert.deepEqual(asked.at(-1).w, who);
  // A fenced answer comes back without the fence.
  answer = { text: '```\nFenced line\n```' };
  assert.equal((await git.act(id, { action: 'write', kind: 'commit', files: ['new.txt'] })).message, 'Fenced line');
  // PR: the branch's commits past the remote's default and its template; the first line is the title.
  // The base is the Open PR dialog's target, read under the remote whose URL is that repository: the source (o/r), or a
  // fork's parent (up/r) whose main already holds the feature's first commit, so only the second is the PR's.
  g('remote', 'add', 'gh', 'https://github.com/o/r.git'); g('update-ref', 'refs/remotes/gh/main', 'main');
  g('remote', 'add', 'up', 'git@github.com:Up/R.git'); g('update-ref', 'refs/remotes/up/main', 'HEAD~1');
  const pr = { action: 'write', kind: 'pr', base: 'o/r', baseBranch: 'main' };
  answer = { text: '# The title\n\nThe body\nmore' };
  r = await git.act(id, pr);
  assert.deepEqual(r, { status: 200, title: 'The title', body: 'The body\nmore' });
  assert.match(asked.at(-1).prompt, /LOG-MARK the feature/); assert.match(asked.at(-1).prompt, /PR-TEMPLATE-MARK/); assert.match(asked.at(-1).prompt, /^Branch: feat, into o\/r main$/m);
  await git.act(id, { ...pr, base: 'up/r' });
  assert.doesNotMatch(asked.at(-1).prompt, /LOG-MARK/, "a parent's own commit was written up as the PR's"); assert.match(asked.at(-1).prompt, /^b$/m);
  // A target this clone has no copy of, or none at all: nothing to compare.
  assert.equal((await git.act(id, { ...pr, base: 'other/r' })).error, 'base-unfetched');
  assert.equal((await git.act(id, { ...pr, baseBranch: 'dev' })).error, 'base-unfetched');
  assert.equal((await git.act(id, { action: 'write', kind: 'pr' })).error, 'no-base');
  // No style: no instructions line.
  who = { ...who, style: '' }; await git.act(id, pr);
  assert.doesNotMatch(asked.at(-1).prompt, /own instructions/);
  // Refusals: no files, an unknown kind, a file with no changes, the writer's own error, no writer.
  assert.equal((await git.act(id, { action: 'write', kind: 'commit', files: [] })).error, 'no-files');
  assert.equal((await git.act(id, { action: 'write', kind: 'push' })).error, 'bad-kind');
  assert.equal((await git.act(id, { action: 'write', kind: 'commit', files: ['not-here.txt'] })).error, 'nothing-to-write');
  answer = { error: 'writer-timeout' }; assert.equal((await git.act(id, { action: 'write', kind: 'commit', files: ['new.txt'] })).error, 'writer-timeout');
  who = null; assert.equal((await git.act(id, { action: 'write', kind: 'commit', files: ['new.txt'] })).error, 'writer-unavailable');
  assert.equal((await git.act(randomUUID(), pr)).status, 404);
  // Nothing was staged, committed or moved by any of it.
  assert.equal(g('status', '--porcelain=v2', '-z'), before); assert.equal(g('rev-parse', 'HEAD'), head);
});

// A first commit's message reads the working files the commit takes, not an older staged copy; a picked name is that file,
// never a glob over others.
test('Git write: a rename\'s old name not picked is only taken out, never read from disk, as the commit takes it', async (t) => {
  const top = await mkdtemp(path.join(os.tmpdir(), 'p9-gitw-')), repo = path.join(top, 'repo');
  t.after(() => rm(top, { recursive: true, force: true }));
  const g = await repoAt(repo, top), id = randomUUID(), asked = [];
  const git = createGit({ link: { row: (x) => (x === id ? { id } : null), cwd: async () => repo }, writer: { who: () => ({ provider: 'claude' }), write: async (w, prompt) => { asked.push(prompt); return { text: 'Move it' }; } } });
  // git mv old.txt moved.txt, then a new old.txt marked intent-to-add: only moved.txt is picked.
  await writeFile(path.join(repo, 'old.txt'), 'NEW-OLD-MARK\n'); g('add', '-N', 'old.txt');
  const r = await git.act(id, { action: 'write', kind: 'commit', files: ['moved.txt'] });
  assert.equal(r.status, 200, JSON.stringify(r));
  const p = asked.at(-1);
  assert.doesNotMatch(p, /NEW-OLD-MARK/, 'the unpicked file now at the old name is not sent');
  assert.match(p, /^deleted file mode \d+$/m, 'the old name is sent as taken out');
  assert.match(p, /^-old$/m, 'with HEAD\'s copy of it');
  assert.deepEqual([...p.matchAll(/^diff --git a\/(\S+)/gm)].map((m) => m[1]).sort(), ['moved.txt', 'old.txt']);
});

test('Git write: a first commit reads the working files, and picked names are literal paths', async (t) => {
  const top = await mkdtemp(path.join(os.tmpdir(), 'p9-gitw-')), repo = path.join(top, 'repo');
  t.after(() => rm(top, { recursive: true, force: true }));
  await mkdir(repo);
  const g = (...a) => execFileSync('git', a, { cwd: repo, encoding: 'utf8', env }), id = randomUUID(), asked = [];
  g('init', '-q', '-b', 'main'); g('config', 'user.name', 'T'); g('config', 'user.email', 't@example.invalid'); g('config', 'commit.gpgsign', 'false');
  const git = createGit({ link: { row: (x) => (x === id ? { id } : null), cwd: async () => repo },
    writer: { who: () => ({ provider: 'claude' }), write: async (w, prompt) => { asked.push(prompt); return { text: 'm' }; } } });
  await writeFile(path.join(repo, 'a.txt'), 'STAGED-COPY\n'); g('add', 'a.txt'); await writeFile(path.join(repo, 'a.txt'), 'WORKING-COPY\n');
  let r = await git.act(id, { action: 'write', kind: 'commit', files: ['a.txt'] });
  assert.equal(r.status, 200, JSON.stringify(r));
  assert.match(asked.at(-1), /\+WORKING-COPY/); assert.doesNotMatch(asked.at(-1), /STAGED-COPY/);
  await writeFile(path.join(repo, '[id].txt'), 'x\n'); await writeFile(path.join(repo, 'i.txt'), 'y\n'); g('add', '-A'); g('commit', '-qm', 'first');
  await writeFile(path.join(repo, '[id].txt'), 'x2\n'); await writeFile(path.join(repo, 'i.txt'), 'NOT-PICKED\n');
  r = await git.act(id, { action: 'write', kind: 'commit', files: ['[id].txt'] });
  assert.equal(r.status, 200, JSON.stringify(r));
  assert.deepEqual([...asked.at(-1).matchAll(/^diff --git a\/(\S+)/gm)].map((m) => m[1]), ['[id].txt']); assert.doesNotMatch(asked.at(-1), /NOT-PICKED/);
});

const fake = path.join(root, 'test/fake-acp-agent.mjs');
const call = (instance, route, method = 'GET', body) => http({ socketPath: path.join(instance.state, 'daemon.sock'), route, method,
  headers: { ...authenticated(instance.credentials), ...(body === undefined ? {} : { 'content-type': 'application/json', 'x-p9-op': randomUUID() }) },
  body: body === undefined ? undefined : JSON.stringify(body) }).then((r) => ({ status: r.status, body: r.text ? JSON.parse(r.text) : {} }));

test('Git write: the writer runs in its agent\'s no-write mode with no MCP server, on the chat\'s agent or the one Settings > Git names', { timeout: 120000 }, async (t) => {
  const instance = await daemon(t, undefined, false, async () => ({ args: ['--acp-override', fake] }));
  const repo = path.join(instance.workspace, 'repo'), g = await repoAt(repo, instance.workspace);
  const chat = (await call(instance, '/chat', 'POST', { provider: 'claude', folder: 'repo' })).body.conversation;
  g('remote', 'add', 'gh', 'https://github.com/o/r.git'); g('update-ref', 'refs/remotes/gh/main', 'main');
  const write = async (kind, files) => (await call(instance, `/chat/${chat}/git`, 'POST', { action: 'write', kind, ...(files ? { files } : { base: 'o/r', baseBranch: 'main' }) })).body;
  const said = (text) => JSON.parse(text.split('\n')[0].replace(/^wrote /, ''));
  assert.deepEqual((await call(instance, '/git-writer')).body, { provider: null, model: null, effort: null, style: '' });
  // The chat's own agent: Claude, in its no-write mode, no MCP server, only the picked files.
  let r = await write('commit', ['base.txt', 'new.txt']);
  assert.ok(r.message, JSON.stringify(r));
  let w = said(r.message);
  assert.equal(w.mode, NARROW.claude); assert.equal(w.mcp, 0); assert.deepEqual(w.files.sort(), ['base.txt', 'new.txt']); assert.equal(w.style, null);
  // Settings > Git: Codex on a model and effort, with a style.
  // The fake agent offers model-a only when the workspace lists it.
  await writeFile(path.join(instance.workspace, 'models.json'), JSON.stringify([{ value: 'default', name: 'Default' }, { value: 'model-a', name: 'Model A' }]));
  const set = { provider: 'codex', model: 'model-a', effort: 'high', style: 'Short and plain.' };
  assert.deepEqual((await call(instance, '/git-writer', 'POST', set)).body, set);
  assert.deepEqual((await call(instance, '/git-writer')).body, set);
  w = said((await write('commit', ['new.txt'])).message);
  assert.deepEqual({ mode: w.mode, model: w.model, effort: w.effort, mcp: w.mcp, style: w.style }, { mode: NARROW.codex, model: 'model-a', effort: 'high', mcp: 0, style: 'Short and plain.' });
  // A PR: the title is the first line, the body the rest; the prompt held the template and the branch's commits.
  r = await write('pr');
  w = said(r.title); assert.equal(w.template, true); assert.equal(w.log, true); assert.equal(r.body, 'written body');
  // A model or effort the agent does not offer is left: it writes on its own default.
  await call(instance, '/git-writer', 'POST', { ...set, model: 'no-such-model', effort: 'max' });
  w = said((await write('commit', ['new.txt'])).message); assert.equal(w.model, 'default'); assert.equal(w.effort, 'medium');
  // Refused settings: an unknown provider, an unknown key, a style too long. The saved one stays.
  assert.equal((await call(instance, '/git-writer', 'POST', { provider: 'nope' })).body.error, 'unknown-provider');
  assert.equal((await call(instance, '/git-writer', 'POST', { provider: null, extra: 1 })).status, 400);
  assert.equal((await call(instance, '/git-writer', 'POST', { provider: null, style: 'x'.repeat(2001) })).status, 400);
  assert.equal((await call(instance, '/git-writer')).body.provider, 'codex');
  // Back to the chat's own; a writer that answers nothing, and the agent lock, fill nothing.
  await call(instance, '/git-writer', 'POST', { provider: null, style: '' });
  await writeFile(path.join(repo, '.git', 'info', 'exclude'), 'writer-silent\n'); await writeFile(path.join(repo, 'writer-silent'), '');
  assert.equal((await write('commit', ['new.txt'])).error, 'writer-empty');
  await rm(path.join(repo, 'writer-silent'));
  // Claude's adapter sends the streamed answer again under its result's id: written once.
  await writeFile(path.join(repo, '.git', 'info', 'exclude'), 'writer-twice\n'); await writeFile(path.join(repo, 'writer-twice'), '');
  assert.equal((await write('commit', ['new.txt'])).message, 'Done, merged.');
  await rm(path.join(repo, 'writer-twice'));
  await call(instance, '/agent-lock', 'POST', { on: true });
  assert.equal((await write('commit', ['new.txt'])).error, 'agent-lock-on');
  await call(instance, '/agent-lock', 'POST', { on: false });
  // Nothing was committed.
  assert.equal(g('log', '--format=%s', '-1').trim(), 'b');
  // Stop All while a writer is still answering: it ends the writer at once instead of waiting out its three minutes.
  await writeFile(path.join(repo, '.git', 'info', 'exclude'), 'writer-silent\nwriter-slow\n'); await writeFile(path.join(repo, 'writer-slow'), '');
  const pending = write('commit', ['new.txt']);
  await new Promise((go) => setTimeout(go, 3000));
  const t0 = Date.now(), stopped = await call(instance, '/stop-all', 'POST', {});
  assert.equal(stopped.status, 200, JSON.stringify(stopped.body)); assert.ok(Date.now() - t0 < 20000, `Stop All took ${Date.now() - t0} ms`);
  assert.equal((await pending).error, 'writer-failed');
});

// Settings > Git in the window: picking a provider, a model and a style saves them to the daemon; "The chat's own agent"
// clears the provider and hides Model and Effort. Shots of the page in both themes.
test('Git write: Settings > Git picks the writer\'s provider, model and style, and the daemon keeps them', { timeout: 120000 }, async (t) => {
  const instance = await daemon(t, undefined, false, async ({ workspace }) => {
    await writeFile(path.join(workspace, 'models.json'), JSON.stringify([{ value: 'default', name: 'Default' }, { value: 'model-a', name: 'Model A' }]));
    return { args: ['--acp-override', fake] };
  });
  const env = { ...process.env }; delete env.ELECTRON_RUN_AS_NODE;
  const app = await _electron.launch({ args: [path.join(root, 'apps/desktop/start.cjs'), '--state', instance.state, '--user-data-dir=' + await mkdtemp(path.join(os.tmpdir(), 'p9-gw-'))], env, chromiumSandbox: true, timeout: 20000 });
  const proc = app.process();
  t.after(async () => { await Promise.race([app.close(), new Promise((resolve) => setTimeout(resolve, 15000))]); proc.kill(); });
  const page = await app.firstWindow(); await page.locator('#rChat').waitFor();
  const shot = async (name) => { if (!process.env.GITHUB_ACTIONS) { await page.waitForTimeout(400); console.log('P9_SHOT ' + name + ' ' + (await page.screenshot()).toString('base64')); } };
  const saved = async (want, what) => { for (const end = Date.now() + 10000; ; await new Promise((r) => setTimeout(r, 100))) { const got = (await call(instance, '/git-writer')).body; if (Object.entries(want).every(([k, v]) => got[k] === v)) return; if (Date.now() > end) assert.fail(what + ': ' + JSON.stringify(got)); } };
  await page.click('#setBtn'); await page.locator('#setDlg[open]').waitFor(); await page.click('[data-set-page="Git"]');
  const agent = page.locator('#setGit [data-gw-agent]');
  await page.locator('#setGit [data-gw-agent]:not([disabled])').waitFor({ timeout: 10000 });
  assert.equal(await agent.inputValue(), '', 'it starts on the chat\'s own agent');
  assert.equal(await page.locator('#setGit [data-gw-model]').count(), 0, 'no Model while the chat\'s own agent writes');
  await agent.selectOption('codex'); await saved({ provider: 'codex' }, 'Codex saved');
  const model = page.locator('#setGit [data-gw-model]');
  await page.locator('#setGit [data-gw-model] option[value="model-a"]').waitFor({ state: 'attached', timeout: 20000 });
  await model.selectOption('model-a'); await saved({ provider: 'codex', model: 'model-a' }, 'the model saved');
  await page.fill('#setGitStyle', 'Short and plain.'); await page.locator('#setGitStyle').blur();
  await saved({ provider: 'codex', model: 'model-a', style: 'Short and plain.' }, 'the style saved');
  for (const theme of ['event-horizon-prime', 'daylight']) {
    await page.keyboard.press('Escape'); await page.locator('#setDlg').waitFor({ state: 'hidden', timeout: 5000 });
    await page.click('#themeBtn'); await page.click('[data-theme-pick="' + theme + '"]'); await page.keyboard.press('Escape');
    await page.click('#setBtn'); await page.locator('#setDlg[open]').waitFor(); await page.click('[data-set-page="Git"]');
    assert.equal(await page.locator('#setGit [data-gw-model]').inputValue(), 'model-a', 'the saved model shows when Settings opens again');
    assert.equal(await page.locator('#setGit [data-gw-who]').innerText(), 'Codex, for every chat\'s Write it.', 'the line under Who writes it names the pick');
    await shot('g3-settings-git-' + theme);
  }
  await page.locator('#setGit [data-gw-agent]').selectOption(''); await saved({ provider: null, model: null, effort: null, style: 'Short and plain.' }, 'back to the chat\'s own');
  assert.equal(await page.locator('#setGit [data-gw-model]').count(), 0, 'Model hides again');
  await page.locator('#setGit [data-gw-who]', { hasText: 'The chat\'s own agent' }).waitFor({ timeout: 5000 });
});
