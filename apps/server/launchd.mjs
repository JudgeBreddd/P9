// P9's background service on a Mac: a LaunchAgent of this user, what the p9-foundation unit is on Linux. It runs the daemon
// from inside the app with the app's own Node, so an update is a new plist and a reload. Used by the window (teh.mjs, Setup's
// Change the folder), p9 doctor and uninstall-service.mjs. No npm package: it ships unbundled (bundle-daemon.mjs).
import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { appendFile, chmod, mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import os from 'node:os';
import path from 'node:path';
import { childEnv } from './child-env.mjs';

export const LABEL = 'com.judgebreddd.p9'; // the app's own id, so macOS files the service under P9
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// The .p9 folder in the home folder stands in for Linux's /run/user/<id> (start.cjs): short enough for a Mac's 103-byte socket paths.
export const macPlaces = (home = os.homedir()) => ({ plist: path.join(home, 'Library', 'LaunchAgents', LABEL + '.plist'), runtime: path.join(home, '.p9'),
  state: path.join(home, '.p9', 'p9-foundation'), log: path.join(home, '.p9', 'daemon.log'), installLog: path.join(home, '.local', 'share', 'p9', 'service-install.log') });

const escape = (text) => text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
const unescape = (text) => text.replaceAll('&lt;', '<').replaceAll('&gt;', '>').replaceAll('&amp;', '&');
function xml(value) {
  if (value === true) return '<true/>';
  if (Number.isInteger(value)) return `<integer>${value}</integer>`;
  if (Array.isArray(value)) return '<array>' + value.map(xml).join('') + '</array>';
  if (typeof value === 'object') return '<dict>\n' + Object.entries(value).map(([key, each]) => `<key>${escape(key)}</key>${xml(each)}\n`).join('') + '</dict>';
  if (/[\0-\x08\x0b-\x1f]/.test(value)) throw new Error('invalid-service-argument');
  return `<string>${escape(value)}</string>`;
}

// daemon: the app's Resources/daemon. The version is in there so one comparison of the whole text says whether to reload.
export function plistText({ daemon, workspace, version, PATH, home = os.homedir() }) {
  const { runtime, state, log } = macPlaces(home), node = path.join(daemon, 'node');
  return '<?xml version="1.0" encoding="UTF-8"?>\n<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">\n<plist version="1.0">\n' + xml({
    Label: LABEL,
    AssociatedBundleIdentifiers: [LABEL],
    ProgramArguments: [node, path.join(daemon, 'apps', 'server', 'main.mjs'), '--workspace', workspace, '--state', state,
      '--recovery', path.join(home, '.local', 'state', 'p9-foundation', 'conflicts')],
    EnvironmentVariables: { PATH, XDG_RUNTIME_DIR: runtime, LANG: 'en_US.UTF-8', P9_SERVICE_VERSION: version },
    RunAtLoad: true,
    // Kept running for as long as the app is there: with P9 in the Trash, launchd stops trying.
    KeepAlive: { PathState: { [node]: true } },
    // As the unit's KillMode=process: terminals (tmux) outlive the daemon.
    AbandonProcessGroup: true,
    // Without it macOS slows a background job down, and every chat with it.
    ProcessType: 'Interactive',
    ExitTimeOut: 20,
    Umask: 0o077,
    StandardOutPath: log,
    StandardErrorPath: log,
  }) + '\n</plist>\n';
}

// What our own plist says, or null.
export function readPlist(text) {
  const one = (pattern) => { const m = pattern.exec(text ?? ''); return m ? unescape(m[1]) : null; };
  const workspace = one(/<string>--workspace<\/string><string>([^<]*)<\/string>/), node = one(/<key>ProgramArguments<\/key><array><string>([^<]*)<\/string>/);
  return workspace && node ? { workspace, node, PATH: one(/<key>PATH<\/key><string>([^<]*)<\/string>/) ?? '', version: one(/<key>P9_SERVICE_VERSION<\/key><string>([^<]*)<\/string>/) } : null;
}
export const installedPlist = (home) => readFile(macPlaces(home).plist, 'utf8').then(readPlist, () => null);

// An app macOS opened from Finder has none of the person's PATH, so their login shell is asked: that is where Homebrew,
// nvm and the agents' own programs are. The app's tmux goes last, so an installed one wins.
export const searchPath = (shell, daemon) => [...new Set([...(shell ?? '').split(':').filter((dir) => dir.startsWith('/') && !dir.endsWith('.app/Contents/Resources/tmux')),
  '/opt/homebrew/bin', '/usr/local/bin', '/usr/bin', '/bin', '/usr/sbin', '/sbin']), path.join(daemon, '..', 'tmux')].join(':');
export const shellPath = (shell = process.env.SHELL || '/bin/zsh') => new Promise((resolve) => {
  // The marks keep a greeting the shell's own files print out of the answer.
  const child = execFile(shell, ['-ilc', 'printf "\\n<p9>%s</p9>\\n" "$(/usr/bin/printenv PATH)"'], { env: childEnv(), encoding: 'utf8', timeout: 15_000, killSignal: 'SIGKILL' },
    (_error, stdout) => resolve(/<p9>([^\n]+)<\/p9>/.exec(stdout ?? '')?.[1] ?? null));
  child.stdin?.end(); // a shell file that asks a question gets no answer instead of waiting
});

const launchctl = (...args) => new Promise((resolve) => execFile('/bin/launchctl', args, { env: childEnv(), encoding: 'utf8', timeout: 30_000 },
  (error, stdout, stderr) => resolve({ ok: !error, out: stdout, why: (stderr || error?.message || '').trim() })));
const domain = () => 'gui/' + process.getuid(), target = () => domain() + '/' + LABEL;

// launchd's own answer: { installed, loaded, running, pid, runs, detail }.
export function readStatus({ ok, out }) {
  const one = (name) => new RegExp(`^\\t${name} = (.+)$`, 'm').exec(ok ? out : '')?.[1] ?? null;
  const state = one('state'), exit = one('last exit code');
  return { loaded: ok, running: state === 'running', pid: Number(one('pid')) || 0, runs: Number(one('runs')) || 0,
    detail: ok ? [state, exit && !/never/.test(exit) && 'last exit ' + exit].filter(Boolean).join(', ') : 'not loaded' };
}
export const macStatus = async (run = launchctl) => ({ installed: existsSync(macPlaces().plist), ...readStatus(await run('print', target())) });

// bootout stops the daemon (SIGTERM, then SIGKILL after ExitTimeOut) and returns before it has gone, so launchd is asked until
// it no longer knows the service. False: still there after 60 tries, half a second apart.
// ponytail: a print that fails for another reason counts as gone too; matching launchd's wording could block an uninstall if it changes.
async function bootout(run, wait) {
  await run('bootout', target());
  for (let i = 0; i < 60; i++) {
    if (!(await run('print', target())).ok) return true;
    await wait(500);
  }
  return false;
}
// Out and in again: a bootstrap before the old one has gone is refused.
export async function reload({ run = launchctl, wait = sleep, plist = macPlaces().plist } = {}) {
  await bootout(run, wait);
  await run('enable', target());
  let last;
  for (let i = 0; i < 10; i++) {
    last = await run('bootstrap', domain(), plist);
    if (last.ok || (await run('print', target())).ok) return { ok: true };
    await wait(500);
  }
  return { error: 'service-refused', detail: last.why };
}
// Whether the service has gone. One that stays keeps its plist, unless force.
export async function unload({ run = launchctl, wait = sleep, plist = macPlaces().plist, force = false } = {}) {
  const gone = await bootout(run, wait);
  if (gone || force) await rm(plist, { force: true });
  return gone;
}

// The daemon this copy of P9 carries: the app's resources, or the folder this file runs from (p9 doctor). null in a source
// checkout, and for an app opened from its disk image or its download folder, whose path is gone after it quits (mac-swap.mjs).
export function carriedDaemon(resources = process.resourcesPath) {
  const found = [resources && path.join(resources, 'daemon'), fileURLToPath(new URL('../..', import.meta.url)).replace(/\/$/, '')].find((dir) => dir && existsSync(path.join(dir, 'node')));
  return found && !found.includes('/AppTranslocation/') && !found.startsWith('/Volumes/') ? found : null;
}

// Sets the service up, or brings it onto this app: { ok, changed } or { error, detail }. Every open of the app calls it.
// workspace: Change the folder's; else the one it has, else ~/P9. force (Repair): a new plist and a reload even when nothing
// changed. A plain open keeps the PATH it has, so a slow shell file does not hold up every start.
export async function setUpMac({ daemon = carriedDaemon(), workspace, force = false, home = os.homedir(), run = launchctl, ask = shellPath, wait = sleep } = {}) {
  const places = macPlaces(home);
  const say = (text) => appendFile(places.installLog, new Date().toISOString() + ' ' + text + '\n').catch(() => {});
  try {
    await mkdir(path.dirname(places.installLog), { recursive: true, mode: 0o700 });
    if (!daemon) return { error: 'service-missing', detail: 'P9 is not running from its app in Applications' };
    const version = JSON.parse(await readFile(path.join(daemon, 'package.json'), 'utf8')).version;
    const before = await readFile(places.plist, 'utf8').catch(() => null), had = readPlist(before);
    const folder = workspace ?? had?.workspace ?? path.join(home, 'P9');
    if (folder === path.join(home, 'P9')) await mkdir(folder, { recursive: true });
    const stale = force || !had || had.version !== version || had.node !== path.join(daemon, 'node');
    const text = plistText({ daemon, workspace: folder, version, home, PATH: searchPath((stale ? await ask() : null) ?? had?.PATH, daemon) });
    if (!force && text === before) {
      const now = readStatus(await run('print', target()));
      if (now.running) return { ok: true, changed: false };
      await say('not running (' + now.detail + '), started again');
      if (now.loaded) return (await run('kickstart', target())).ok ? { ok: true, changed: true } : { error: 'service-refused' };
    } else {
      await mkdir(places.runtime, { recursive: true, mode: 0o700 });
      await chmod(places.runtime, 0o700);
      await mkdir(path.dirname(places.plist), { recursive: true });
      await writeFile(places.plist + '.new', text, { mode: 0o644 });
      await rename(places.plist + '.new', places.plist);
      await say('daemon ' + version + ' in ' + folder + (had ? ', before it ' + had.version : ''));
    }
    const done = await reload({ run, wait, plist: places.plist });
    await say(done.ok ? 'the service runs' : 'launchd refused the service: ' + done.detail);
    return done.ok ? { ok: true, changed: true } : done;
  } catch (error) { await say('failed: ' + error.message); return { error: 'service-failed', detail: error.message }; }
}
