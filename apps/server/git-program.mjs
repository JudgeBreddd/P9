// The one place that says whether P9 may start git. On a Mac without Apple's command line tools /usr/bin/git is only a
// stand-in: starting it opens Apple's "install the command line developer tools" window, which nobody asked for when P9 only
// reads a folder's branch. There git counts as not installed and is never started. A git found earlier on PATH (Homebrew's) is used.
import { execFile } from 'node:child_process';
import { constants } from 'node:fs';
import { access, realpath, stat } from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';
import { childEnv } from './child-env.mjs';

const exec = promisify(execFile);
// The Mac's own names; a test puts its stand-ins here. againMs: how long a no holds, so an install is noticed. askMs: the
// longest the look may take, inside shell-edits.mjs's LIMIT_MS.
export const mac = { on: process.platform === 'darwin', git: '/usr/bin/git', select: '/usr/bin/xcode-select', againMs: 30_000, askMs: 2500 };
let asked = null; // { at, tools: a promise of true or false }
// ponytail: a PATH whose git may be started stays so while P9 runs. Tools removed meanwhile are noticed at the next start of P9.
const good = new Set();

// xcode-select -p names the tools' folder and never opens the window. After a macOS upgrade it can name one that is gone.
const tools = () => {
  if (!asked || Date.now() - asked.at >= mac.againMs || Date.now() < asked.at) {
    const mine = asked = { at: Date.now(), tools: null };
    mine.tools = exec(mac.select, ['-p'], { timeout: mac.askMs, env: childEnv() })
      .then(({ stdout }) => access(path.join(stdout.trim(), 'usr/bin/git'), constants.X_OK)).then(() => true, (e) => {
        if (e.killed || ['EAGAIN', 'EMFILE', 'ENFILE', 'ENOMEM'].includes(e.code)) { if (asked === mine) asked = null; } // no answer: the next start asks again
        return false;
      });
  }
  return asked.tools;
};

// The git a start with this PATH runs, or null.
async function found(PATH = '/usr/bin:/bin') {
  for (const dir of PATH.split(':').filter(path.isAbsolute)) {
    const file = path.join(dir, 'git');
    try { await access(file, constants.X_OK); if ((await stat(file)).isFile()) return await realpath(file); } catch {}
  }
  return null;
}

// True when git may be started with env at once: the look below already said so, or no look is needed.
export const gitReady = (env) => !mac.on || good.has(env.PATH);

// Null when git may be started with env, else the error a missing program gives, so each caller answers as for no git.
export async function noGit(env) {
  if (gitReady(env)) return null;
  const file = await found(env.PATH);
  if (file !== await realpath(mac.git).catch(() => mac.git) || await tools()) { if (file) good.add(env.PATH); return null; }
  return Object.assign(new Error('git is not installed: this Mac has no command line developer tools'), { code: 'ENOENT', stdout: '', stderr: '' });
}

// git with these arguments, as promisified execFile: resolves { stdout, stderr }, rejects with its error. options.env is
// needed. The look counts against options.timeout.
export async function runGit(args, options) {
  const at = Date.now(), none = await noGit(options.env); if (none) throw none;
  return exec('git', args, options.timeout ? { ...options, timeout: Math.max(50, options.timeout - (Date.now() - at)) } : options);
}
