// The one place that says whether P9 may start git. On a Mac without Apple's command line tools /usr/bin/git is only a
// stand-in: starting it opens Apple's "install the command line developer tools" window, which nobody asked for when P9 only
// reads a folder's branch. There git counts as not installed and is never started. A git found earlier on PATH (Homebrew's) is used.
import { execFile } from 'node:child_process';
import { constants } from 'node:fs';
import { access, realpath, stat } from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';

const exec = promisify(execFile);
// The Mac's own names; a test puts its stand-ins here. againMs: how long an answer holds, so an install is noticed.
export const mac = { on: process.platform === 'darwin', git: '/usr/bin/git', select: '/usr/bin/xcode-select', againMs: 30_000 };
let asked = null; // { at, tools: a promise of true or false }

// xcode-select -p names the tools' folder and never opens the window. After a macOS upgrade it can name one that is gone.
const tools = () => {
  if (!asked || Date.now() - asked.at >= mac.againMs || Date.now() < asked.at) asked = { at: Date.now(), tools: exec(mac.select, ['-p'], { timeout: 5000, env: {} })
    .then(({ stdout }) => access(path.join(stdout.trim(), 'usr/bin/git'), constants.X_OK)).then(() => true, () => false) };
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

// Null when git may be started with env, else the error a missing program gives, so each caller answers as for no git.
export async function noGit(env) {
  if (!mac.on || await found(env.PATH) !== await realpath(mac.git).catch(() => mac.git) || await tools()) return null;
  return Object.assign(new Error('git is not installed: this Mac has no command line developer tools'), { code: 'ENOENT', stdout: '', stderr: '' });
}

// git with these arguments, as promisified execFile: resolves { stdout, stderr }, rejects with its error. options.env is needed.
export async function runGit(args, options) {
  const none = await noGit(options.env); if (none) throw none;
  return exec('git', args, options);
}
