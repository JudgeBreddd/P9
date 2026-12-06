#!/usr/bin/env node
// p9: open the P9 app connected to the daemon. p9 edit <file>[:line] | p9 diff <a> <b>: open workspace files in its Dev Focus (threat model row 14).
// p9 doctor [--yes]: what is wrong with P9 on this computer, and the fixes (scripts/doctor.mjs); it needs only Node, no app.
// Checked here for a clear error, and again in the desktop, which is the boundary.
import { spawn } from 'node:child_process';
import { realpath, stat } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import path from 'node:path';
import { health } from './teh.mjs';
import { windowsStateRoot } from '../apps/server/windows.mjs';

const fail = message => { console.error('p9: ' + message); process.exit(2); };
const USAGE = 'usage: p9 | p9 doctor [--yes] [--state <folder>] | p9 edit <file>[:line] | p9 diff <a> <b>';
// A typing slip (--state with no folder, an unknown option) gets the usage line, never a stack trace.
let args;
try { args = parseArgs({ allowPositionals: true, options: { state: { type: 'string' }, yes: { type: 'boolean', default: false } } }); }
catch (error) { fail(error.message.split('\n')[0].replace(/^Option '(?:-\w, )?(--\w+)[^']*' argument missing.*/, '$1 needs a value').replace(/^Unknown option '([^']+)'.*/, 'unknown option $1') + '\n' + USAGE); }
const { values, positionals } = args;
const state = values.state ?? (process.platform === 'win32' ? path.join(windowsStateRoot(), 'runtime')
  : process.env.XDG_RUNTIME_DIR && path.join(process.env.XDG_RUNTIME_DIR, 'p9-foundation'));
const [verb, ...files] = positionals;
if (verb === 'doctor' && !files.length) {
  if (!state) fail('no daemon state folder; pass --state');
  process.exit(await (await import('./doctor.mjs')).main({ state, from: values.state ? 'from --state' : 'the default', yes: values.yes }));
}
if (values.yes) fail('--yes goes with p9 doctor');
if (verb !== undefined && !(verb === 'edit' && files.length === 1) && !(verb === 'diff' && files.length === 2)) fail(USAGE);
if (!state) fail('no daemon state folder; pass --state');
let workspace, open;
if (verb) try { workspace = await realpath((await health(state)).workspace); } catch { fail('the P9 daemon is not answering'); }
const check = async file => {
  const real = await realpath(path.resolve(file)).catch(() => fail(file + ': no such file'));
  if (!real.startsWith(workspace + path.sep)) fail(file + ': outside the workspace (' + workspace + ')');
  if (!(await stat(real)).isFile()) fail(file + ': not a file');
  return real;
};
if (verb === 'edit') {
  const [, name, line] = files[0].match(/^(.*?)(?::(\d+))?$/);
  open = { open: 'edit', path: await check(name), line: line ? Number(line) : 1 };
  if (!(open.line >= 1 && open.line <= 10000000)) fail('line must be 1 to 10,000,000');
} else if (verb === 'diff') open = { open: 'diff', a: await check(files[0]), b: await check(files[1]) };
// A running app takes the request over Electron's single-instance lock and this process exits; otherwise it becomes the app.
// The AppImage's p9 (teh.mjs writeCommand) runs from the daemon copy, which has no Electron: it opens the AppImage kept
// for that version, P9_APP, which reads the same arguments (start.cjs).
const app = process.env.P9_APP;
let start;
try { start = app ? [app] : [createRequire(import.meta.url)('electron'), fileURLToPath(new URL('../apps/desktop/start.cjs', import.meta.url))]; }
catch { fail('this p9 runs only p9 doctor here; open P9 from its app'); }
if (app && !existsSync(app)) fail('P9\'s app is not kept at ' + app + '; open P9 from its AppImage');
const env = { ...process.env };
delete env.ELECTRON_RUN_AS_NODE;
spawn(start[0], [...start.slice(1), '--state', state, ...(open ? ['--p9-open', JSON.stringify(open)] : [])],
  { detached: true, stdio: 'ignore', env }).unref();
