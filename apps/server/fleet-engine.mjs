// What an approved update (fleet-update.mjs) runs on this machine. For P9 itself, one of three:
//   window:    a P9 window is open here, so it is asked first (POST /update/window, the desktop's own route). It installs
//              its own version if it can (updater.mjs); else its yes lets this daemon go on.
//   checkout:  a source checkout under systemd rebuilds itself (update.mjs fetch), unless it holds work of its own.
//   installer: Windows with no window open runs the release's installer (windows-update.mjs).
// Any other machine waits until P9 is opened there. Agent programs run their own update command.
import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { latestCli, programHere, updateCli } from './deps.mjs';
import { CATALOG, CLI } from './agents.mjs';
import { childEnv, TOOL_NAMES } from './child-env.mjs';
import { toolPath } from './update.mjs';

// A window says every 5 s that it is open. One that said it is installing is gone while it does.
const OPEN_MS = 20_000, INSTALL_MS = 15 * 60_000;
const WINDOW = new Set(['asking', 'later', 'yes', 'downloading', 'restarting', 'failed']);
const CODE = /^[a-z][a-z0-9-]{0,59}$/;

// Work in the checkout that the update's swap would put aside: changed or new files, or commits no remote has.
export async function checkoutHasWork(root) {
  if (!existsSync(path.join(root, '.git'))) return false;
  const git = (...args) => new Promise((resolve) => execFile('git', ['-C', root, ...args], { timeout: 30_000, maxBuffer: 16 * 1024 * 1024, windowsHide: true, env: { ...childEnv(process.env, process.platform, TOOL_NAMES), PATH: toolPath() } },
    (error, stdout) => resolve(error ? null : String(stdout).trim())));
  const [files, commits] = await Promise.all([git('status', '--porcelain'), git('log', '--branches', 'HEAD', '--not', '--remotes', '--max-count=1', '--format=%H')]);
  return files !== '' || commits !== ''; // null: git did not answer, so nothing is known to be safe
}

// update: update.mjs. installer: { start(version), state(version) } or null.
export function createFleetEngine({ db, update, root, installer = null, now = Date.now }) {
  db.exec('CREATE TABLE IF NOT EXISTS fleet_window (id INTEGER PRIMARY KEY CHECK (id = 1), at INTEGER NOT NULL)');
  let window = null; // the open window's last word: { seen, state, error, for }
  let doing = null; // { version, at, pressed, by: 'window' | 'daemon' | 'installer' | 'open', since }
  let known = null; // update.status(), read before each round
  const open = () => !!window && now() - window.seen < OPEN_MS;
  const daemon = async (version, at) => {
    if (known?.supported) {
      if (await checkoutHasWork(root)) return { state: 'skipped', error: 'local-changes' };
      const done = await update.fetch({ version });
      if (done.status !== 202) return { error: done.error };
      doing = { ...doing, version, at, by: 'daemon' };
      return null;
    }
    if (installer) { doing = { ...doing, version, at, by: 'installer' }; const done = await installer.start(version); if (done?.error) { doing = null; return done; } return null; }
    doing = { ...doing, version, at, by: 'open' };
    return null;
  };
  const engine = {
    quiet: () => !open() && !!(known?.supported || installer),
    async refresh() { known = await update.status(); },
    async start(version, pressed, at) {
      doing = { version, at, pressed, by: null, since: now() };
      if (!open()) return daemon(version, at);
      // This window already went off to install this one and an older P9 came back: it is not asked again and again.
      if (db.prepare('SELECT at FROM fleet_window').get()?.at === at) { doing = null; return { error: 'install-not-finished' }; }
      doing.by = 'window';
      window.state = pressed ? 'yes' : 'asking'; window.error = null;
      return null;
    },
    state(version, at) {
      // The swap's result outlives the restart that ended doing.
      const r = known?.result;
      if (r && !r.ok && r.version === version && r.at >= at) return { state: 'rolled-back', error: CODE.test(r.reason ?? '') ? r.reason : 'swap-failed' };
      if (doing?.version !== version || doing.at !== at) return null;
      if (doing.by === 'window') {
        if (window.state === 'restarting' && now() - window.seen < INSTALL_MS) return { state: 'restarting' };
        if (!open()) { doing = null; return null; } // closed: nobody to ask, so it starts over without the window
        if (window.state === 'failed') return { state: 'failed', error: window.error ?? 'install-failed' };
        return { state: window.state === 'yes' ? 'downloading' : window.state };
      }
      if (doing.by === 'open') { if (open()) { doing = null; return null; } return { state: 'waiting-open' }; }
      if (doing.by === 'installer') return installer.state(version) ?? { state: 'downloading' };
      const job = known?.job;
      if (job?.version !== version) return { state: 'downloading' };
      if (job.phase === 'failed') return { state: 'failed', error: CODE.test(job.error ?? '') ? job.error : 'update-failed' };
      if (job.phase === 'waiting-turns') return { state: 'waiting-turns', turns: job.turns };
      return { state: { checking: 'downloading', downloading: 'downloading', building: 'building', restarting: 'restarting' }[job.phase] ?? 'building' };
    },
    // The desktop's window, every 5 s: { state?, error?, installs }. -> what it is to do: ask, install, or nothing (null).
    // installs: it can install a version by itself; if not, its yes is this daemon's.
    async window(body) {
      const { state, error, installs, ...rest } = body && typeof body === 'object' && !Array.isArray(body) ? body : { x: 1 };
      if (Object.keys(rest).length || typeof installs !== 'boolean' || (state !== undefined && !WINDOW.has(state)) || (error !== undefined && !CODE.test(error))) return { status: 400, error: 'request-refused' };
      const mine = doing?.by === 'window';
      window = { seen: now(), state: (mine && state) || (mine ? window?.state : null), error: error ?? null };
      if (!mine) return { status: 200, update: null };
      if (window.state === 'restarting') db.prepare('INSERT OR REPLACE INTO fleet_window (id, at) VALUES (1, ?)').run(doing.at);
      if (window.state === 'yes' && !installs) {
        const { version, at } = doing;
        const refused = await daemon(version, at);
        if (refused?.error) { doing = { version, at, by: 'window' }; Object.assign(window, { state: 'failed', error: refused.error }); }
        return { status: 200, update: null };
      }
      return { status: 200, update: { version: doing.version, at: doing.at, pressed: doing.pressed === true } };
    },
  };
  return engine;
}

// The agents' programs, for fleet-update.mjs. agy names no newest release anywhere P9 can read, so a press runs its own
// update command once on each machine and shows the version it reads afterwards.
export const updatingPrograms = new Set(); // one update a program at a time, the popover's own row's too (setup-routes.mjs)
export function fleetPrograms() {
  const own = (id) => !!CLI[id];
  const read = async (id) => { const { version, error } = await programHere(id); return { version, error }; };
  return {
    ids: CATALOG.map((a) => a.id).filter((id) => own(id) || id === 'agy'),
    name: (id) => CATALOG.find((a) => a.id === id).name, newest: latestCli, unnumbered: (id) => !own(id), read,
    async update(id) {
      if (updatingPrograms.has(id)) return { ...await read(id), error: 'update-running' };
      updatingPrograms.add(id);
      try {
        const done = await updateCli(id);
        return { version: done.after ?? undefined, error: done.failed ? 'update-failed' : done.after ? undefined : done.error };
      } finally { updatingPrograms.delete(id); }
    },
  };
}
