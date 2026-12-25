// Ending a real-agent test never reaches the logins it linked: after a pass, after a failure partway and after a kill,
// every file of the logins folder is still there, and what an agent saved through a linked folder is kept.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { LOGINS } from './real-logins.mjs';

// Linking a file needs a right of its own on Windows, and the real-agent tests do not run there.
const skip = process.platform === 'win32' && 'file links need a right of their own on Windows';
const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const FILES = {
  '.claude/.credentials.json': 'claude sign-in', '.claude/projects/one/session.jsonl': 'an old session', '.claude.json': 'claude settings',
  '.codex/auth.json': 'codex sign-in', '.codex/sessions/old.jsonl': 'an old session',
  '.gemini/antigravity-cli/antigravity-oauth-token': 'agy sign-in', '.gemini/antigravity-cli/log/cli-1.log': 'a log',
  '.config/antigravity/credential-user-scope': 'agy credential',
};
const REFRESHED = ['.claude/.credentials.json', '.codex/auth.json', '.gemini/antigravity-cli/antigravity-oauth-token', '.config/antigravity/credential-user-scope'];
const standIn = () => {
  const real = fs.mkdtempSync(path.join(os.tmpdir(), 'p9-logins-'));
  for (const [name, text] of Object.entries(FILES)) { fs.mkdirSync(path.dirname(path.join(real, name)), { recursive: true }); fs.writeFileSync(path.join(real, name), text); }
  fs.symlinkSync(path.join('log', 'cli-1.log'), path.join(real, '.gemini', 'antigravity-cli', 'cli.log'));
  return real;
};
// Every file under the folder with its words, links not followed.
const read = (folder, at = '') => fs.readdirSync(path.join(folder, at), { withFileTypes: true }).flatMap((e) => {
  const name = path.posix.join(at, e.name);
  return e.isDirectory() ? read(folder, name) : [[name, e.isSymbolicLink() ? 'link to ' + fs.readlinkSync(path.join(folder, name)) : fs.readFileSync(path.join(folder, name), 'utf8')]];
});
const run = (real, mode, wrapped) => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'p9-standin-')), out = path.join(real, '..', path.basename(tmp) + '.home');
  const env = { ...process.env, P9_STANDIN_HOME: real, P9_STANDIN_MODE: mode, P9_STANDIN_OUT: out, TMPDIR: tmp, TEMP: tmp, TMP: tmp };
  // A run of its own, not a part of this one: it makes and removes its own temp folders.
  delete env.NODE_TEST_CONTEXT; delete env.P9_FILE_TMP;
  // By the name node, so the wrapper also gives the file its own temp folder, as in a normal run.
  const args = ['node', '--test', '--test-concurrency=1', 'test/real-logins-standin.mjs'];
  const done = spawnSync(process.execPath, wrapped ? ['scripts/with-tmp.mjs', ...args] : args.slice(1), { cwd: ROOT, env, encoding: 'utf8', timeout: 150000 });
  return { done, tmp, home: fs.readFileSync(out, 'utf8') };
};
const kept = (real, changed) => Object.fromEntries([...Object.entries(FILES), ['.gemini/antigravity-cli/cli.log', 'link to log/cli-1.log'], ...changed].sort());
const after = (real) => Object.fromEntries(read(real).sort());

for (const mode of ['pass', 'fail']) test(`the logins are whole after a run that ends in a ${mode}, and keep what was saved through a linked folder`, { timeout: 170000, skip }, () => {
  const real = standIn(), { done, home } = run(real, mode, true);
  assert.equal(done.status === 0, mode === 'pass', done.stdout.slice(-1500) + done.stderr.slice(-500));
  assert.equal(fs.existsSync(home), false, "the test's home is gone");
  // A file linked by itself is replaced in the test's home only: the folder given keeps its own.
  assert.deepEqual(after(real), kept(real, [['.claude/new-session', 'written during the run'], ...REFRESHED.map((name) => [name, 'refreshed'])]));
});

test("the logins are whole after a killed run, when the test's home is removed with the links still in it", { timeout: 60000, skip }, () => {
  const real = standIn(), { done, tmp, home } = run(real, 'kill', false);
  assert.notEqual(done.status, 0);
  const links = LOGINS.filter((name) => fs.lstatSync(path.join(home, name)).isSymbolicLink());
  assert.deepEqual(links, LOGINS, 'every link is still in place');
  // The removal the runner's wrapper does when a run ends.
  for (const folder of [home, tmp]) fs.rmSync(folder, { recursive: true, force: true, maxRetries: 3 });
  assert.equal(fs.existsSync(home), false);
  assert.deepEqual(after(real), kept(real, []));
});
