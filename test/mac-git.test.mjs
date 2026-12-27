// On a Mac without Apple's command line tools, /usr/bin/git is a stand-in that opens Apple's install window when it is
// started. P9 never starts it: a chat turn, a folder read and every other read answer as for a machine with no git. Here the
// Mac's two programs are stand-ins in a temp folder (git-program.mjs's mac), and the stand-in git notes each start in a file.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { daemon, http, authenticated, root } from './helpers.mjs';
import { gitReady, mac, noGit, runGit } from '../apps/server/git-program.mjs';
import { childEnv } from '../apps/server/child-env.mjs';
import { createGit } from '../apps/server/git-actions.mjs';
import { git } from '../apps/server/folder-copy.mjs';
import { createXfer } from '../apps/server/xfer.mjs';
import { LIMIT_MS } from '../apps/server/shell-edits.mjs';

const posix = { skip: process.platform === 'win32' && 'the stand-ins are shell scripts' };
const realGit = process.platform === 'win32' ? null : execFileSync('sh', ['-c', 'command -v git'], { encoding: 'utf8' }).trim();
const script = (file, text) => { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, '#!/bin/sh\n' + text); fs.chmodSync(file, 0o755); };

// apple: the folder on PATH with the stand-in git; its xcode-select names tools/, which is there after install().
function fakeMac(t) {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'p9-macgit-')));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const apple = path.join(dir, 'apple'), tools = path.join(dir, 'tools'), log = path.join(dir, 'started'), asks = path.join(dir, 'asked');
  // The stand-in: Apple's window without the tools, git with them.
  script(path.join(apple, 'git'), `if [ -x '${tools}/usr/bin/git' ]; then exec '${tools}/usr/bin/git' "$@"; fi\necho "$*" >> '${log}'\nexit 1\n`);
  script(path.join(dir, 'xcode-select'), `echo "$*" >> '${asks}'\n[ -d '${tools}' ] || exit 2\necho '${tools}'\n`);
  const lines = (file) => (fs.existsSync(file) ? fs.readFileSync(file, 'utf8').trim().split('\n') : []);
  return { dir, tools, PATH: apple + ':' + process.env.PATH, set: { on: true, git: path.join(apple, 'git'), select: path.join(dir, 'xcode-select'), againMs: 0 },
    started: () => lines(log), asked: () => lines(asks), install: () => script(path.join(tools, 'usr/bin/git'), `exec '${realGit}' "$@"\n`) };
}
const shipped = mac.askMs;
// The same in this process, put back after the test.
function here(t, m, set = {}) {
  const was = { ...mac }, PATH = process.env.PATH;
  t.after(() => { Object.assign(mac, was); process.env.PATH = PATH; });
  Object.assign(mac, m.set, set); process.env.PATH = m.PATH;
}
function repo(m) {
  const folder = path.join(m.dir, 'work', 'proj'); fs.mkdirSync(folder, { recursive: true });
  const g = (...args) => execFileSync(realGit, ['-C', folder, '-c', 'user.name=t', '-c', 'user.email=t@example.invalid', ...args]);
  g('init', '-q', '-b', 'main'); fs.writeFileSync(path.join(folder, 'a.txt'), 'a\n'); g('add', '-A'); g('commit', '-qm', 'one');
  return folder;
}

test('without the tools, Apple\'s stand-in for git is never started and each read says git is missing; after an install git answers', posix, async (t) => {
  const m = fakeMac(t), folder = repo(m), id = randomUUID(); here(t, m);
  const card = createGit({ link: { row: (x) => (x === id ? { id } : null), cwd: async () => folder } });
  const xfer = createXfer({ workspace: path.dirname(folder), ownership: null, recovery: null });
  assert.equal((await git(folder, ['symbolic-ref', '-q', '--short', 'HEAD'])).code, -1);
  assert.equal((await card.status(id)).error, 'git-missing-mac');
  assert.equal((await xfer.manifest({ folder: 'proj' })).status, 200, 'the transfer walks the folder instead');
  await assert.rejects(runGit(['--version'], { env: { PATH: m.PATH } }), { code: 'ENOENT' });
  assert.deepEqual(m.started(), []);

  m.install();
  assert.equal((await git(folder, ['symbolic-ref', '-q', '--short', 'HEAD'])).out.trim(), 'main');
  assert.equal((await card.status(id)).branch, 'main');
  assert.deepEqual(m.started(), []);
});

test('another git first on PATH is used without the tools; a tools folder that is gone is no tools; an answer holds for a while', posix, async (t) => {
  const m = fakeMac(t); here(t, m);
  assert.equal(await noGit({ PATH: path.dirname(realGit) + ':' + m.PATH }), null);
  assert.deepEqual(m.asked(), [], 'the tools do not matter to another git');
  fs.mkdirSync(m.tools);
  assert.equal((await noGit({ PATH: m.PATH }))?.code, 'ENOENT', 'xcode-select names a folder with no git in it');
  mac.againMs = 60_000;
  const before = m.asked().length;
  await Promise.all([noGit({ PATH: m.PATH }), noGit({ PATH: m.PATH }), noGit({ PATH: m.PATH })]);
  assert.equal(m.asked().length, before, 'asked once');
  mac.on = false;
  assert.equal(await noGit({ PATH: m.PATH }), null, 'only a Mac has the stand-in');
});

test('once the tools are found git starts with no second look; a look that got no answer is not kept as a no', posix, async (t) => {
  const m = fakeMac(t), folder = repo(m), id = randomUUID(); here(t, m, { askMs: 300 });
  assert.ok(shipped < LIMIT_MS, 'the shipped look ends inside the snapshot limit');
  m.install();
  const select = fs.readFileSync(m.set.select, 'utf8');
  script(m.set.select, 'exec /bin/sleep 20\n');
  const at = Date.now();
  await assert.rejects(runGit(['--version'], { env: { PATH: m.PATH } }), { code: 'ENOENT' });
  assert.ok(Date.now() - at < 5000, 'the look has its own limit');
  assert.equal(gitReady({ PATH: m.PATH }), false);
  mac.askMs = shipped; mac.againMs = 60_000; // a no kept now would still hold below
  fs.writeFileSync(m.set.select, select);
  const card = createGit({ link: { row: (x) => (x === id ? { id } : null), cwd: async () => folder } });
  assert.equal((await card.status(id)).branch, 'main', 'asked again at once');
  mac.againMs = 0; script(m.set.select, 'exit 2\n'); // a second look would now say no
  assert.equal(gitReady(childEnv()), true);
  assert.equal((await card.status(id)).branch, 'main');
  assert.equal(m.asked().length, 1);
  assert.deepEqual(m.started(), []);
});

test('a chat turn and its folder read never start the stand-in', { ...posix, timeout: 90000 }, async (t) => {
  let m;
  const entry = path.join(root, 'test', 'mac-git-daemon.mjs');
  const instance = await daemon(t, entry, false, async ({ workspace }) => {
    m = fakeMac(t); fs.cpSync(repo(m), path.join(workspace, 'proj'), { recursive: true });
    return { args: ['--acp-override', path.join(root, 'test/fake-acp-agent.mjs')], env: { PATH: m.PATH, MAC_GIT_TEST: JSON.stringify(m.set) } };
  });
  const call = async (route, method = 'GET', body) => { const r = await http({ socketPath: instance.credentials.socketPath, route, method,
    headers: { ...authenticated(instance.credentials), ...(body && { 'content-type': 'application/json' }) }, body: body && JSON.stringify(body) }); return JSON.parse(r.text); };
  const { conversation: id } = await call('/chat', 'POST', { provider: 'claude', folder: 'proj' });
  await call('/chat/' + id + '/prompt', 'POST', { text: 'hello' });
  for (const end = Date.now() + 30000; ; await new Promise((r) => setTimeout(r, 100))) {
    if ((await call('/chat/events?after=0&only=' + id)).events.some((e) => e.type === 'turn-end')) break;
    assert.ok(Date.now() < end, 'the turn ended');
  }
  assert.equal((await call('/chat/' + id + '/folder')).branch, null);
  assert.ok(m.asked().length > 0, 'P9 looked for the tools');
  assert.deepEqual(m.started(), []);
  m.install();
  assert.equal((await call('/chat/' + id + '/folder')).branch, 'main', 'an install is noticed without a restart');
});

// git-actions.mjs's own run() asks gitReady, and git-switch.mjs is given that run.
test('every git the daemon starts goes through git-program.mjs', () => {
  const dir = path.join(root, 'apps/server');
  const own = fs.readdirSync(dir).filter((f) => f.endsWith('.mjs') && !['git-program.mjs', 'git-actions.mjs', 'git-switch.mjs'].includes(f) && /\b(?:execFile|execFileSync|spawn|spawnSync|exec|git|run)\(\s*['"`]git['"`]/.test(fs.readFileSync(path.join(dir, f), 'utf8')));
  assert.deepEqual(own, []);
});
