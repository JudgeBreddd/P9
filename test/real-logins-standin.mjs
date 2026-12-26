// The real-agent tests' setup and teardown with a stand-in for the logins folder: the same links, the same daemon and
// the same hooks, and no agent. real-logins.test.mjs runs it and checks what is left. Skipped unless it is given a folder.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { daemon, fixture } from './helpers.mjs';
import { linkLogins, unlinkLogins } from './real-logins.mjs';

const REAL = process.env.P9_STANDIN_HOME, MODE = process.env.P9_STANDIN_MODE, OUT = process.env.P9_STANDIN_OUT;
// A file saved the way a sign-in is refreshed: written beside the old one, then moved over it.
const replace = (file, text) => { fs.writeFileSync(file + '.tmp', text); fs.renameSync(file + '.tmp', file); };

test('a stand-in run of the real-agent setup', { skip: !REAL && 'P9_STANDIN_HOME is not set' }, async (t) => {
  if (MODE === 'kill') {
    // Killed with the links in place: no hook runs, so only the removal of the folder is left to keep the logins.
    const { directory } = await fixture();
    linkLogins(REAL, directory);
    fs.writeFileSync(OUT, directory);
    process.kill(process.pid, 'SIGKILL');
  }
  const instance = await daemon(t, undefined, false, async ({ workspace }) => {
    const home = path.dirname(workspace);
    linkLogins(REAL, home);
    return { env: { HOME: home } };
  });
  unlinkLogins(t, instance);
  const home = instance.directory;
  fs.writeFileSync(OUT, home);
  fs.writeFileSync(path.join(home, '.claude', 'new-session'), 'written during the run');
  replace(path.join(home, '.claude', '.credentials.json'), 'refreshed');
  replace(path.join(home, '.codex', 'auth.json'), 'refreshed');
  replace(path.join(home, '.gemini', 'antigravity-cli', 'antigravity-oauth-token'), 'refreshed');
  replace(path.join(home, '.config', 'antigravity', 'credential-user-scope'), 'refreshed');
  replace(path.join(home, '.claude.json'), 'replaced');
  if (MODE === 'fail') assert.fail('the stand-in fails partway');
});
