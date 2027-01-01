// What an approved update (fleet-update.mjs) runs on this machine. For P9 itself, one of three:
//   window:    a P9 window is open here, so it is asked first (POST /update/window, the desktop's own route). It installs
//              its own version if it can (updater.mjs); else its yes lets this daemon go on.
//   checkout:  a source checkout under systemd rebuilds itself (update.mjs fetch), unless it holds work of its own.
//   installer: Windows with no window open runs the release's installer (windows-update.mjs).
// Any other machine waits until P9 is opened there. Agent programs run their own update command.
import { existsSync } from 'node:fs';
import path from 'node:path';
import { agentCli, latestCli, updateCli } from './deps.mjs';
import { CATALOG } from './agents.mjs';
import { childEnv } from './child-env.mjs';
import { runGit } from './git-program.mjs';
import { fileHere, toolPath } from './update.mjs';

// A window says every 5 s that it is open. One that said it is installing is gone while it does.
const OPEN_MS = 20_000, INSTALL_MS = 15 * 60_000;
const WINDOW = new Set(['asking', 'later', 'yes', 'downloading', 'ready', 'restarting', 'failed']);
const CODE = /^[a-z][a-z0-9-]{0,59}$/;
// update.mjs's phases while it runs, in fleet-update.mjs's words.
const PHASE = { checking: 'downloading', downloading: 'downloading', building: 'building', 'waiting-turns': 'waiting-turns', restarting: 'restarting' };

// Work in the checkout that the update's swap would put aside: changed or new files, or commits no remote has.
export async function checkoutHasWork(root) {
  if (!existsSync(path.join(root, '.git'))) return false;
  const git = (...args) => runGit(['-C', root, ...args], { timeout: 30_000, maxBuffer: 16 * 1024 * 1024, windowsHide: true, env: { ...childEnv(), PATH: toolPath() } })
    .then(({ stdout }) => stdout.trim(), () => null);
  const [files, commits] = await Promise.all([git('status', '--porcelain'), git('log', '--branches', 'HEAD', '--not', '--remotes', '--max-count=1', '--format=%H')]);
  return files !== '' || commits !== ''; // null: git did not answer, so nothing is known to be safe
}

// update: update.mjs. installer: windows-update.mjs, or null.
export function createFleetEngine({ db, update, root, installer = null, now = Date.now }) {
  db.exec('CREATE TABLE IF NOT EXISTS fleet_window (id INTEGER PRIMARY KEY CHECK (id = 1), at INTEGER NOT NULL)');
  let window = null; // the open window's last word: { seen, state }
  let doing = null; // { version, at, pressed, by: 'window' | 'daemon' | 'installer' | 'open' }, and for a window: { turns, went, failed }.
  // failed: how it ended there. The window is told it is over, so its later words change nothing.
  let known = null; // update.status(), read before each round
  const open = () => !!window && now() - window.seen < OPEN_MS;
  const gone = (d, error) => { back(); d.failed = error; };
  const daemon = async (version, at, wanted) => {
    if (known?.supported) {
      if (await checkoutHasWork(root)) return { state: 'skipped', error: 'local-changes' };
      const done = await update.fetch({ version }, wanted);
      if (done.status !== 202) { doing = null; return { error: done.error }; }
      doing = { ...doing, version, at, by: 'daemon' };
      return null;
    }
    if (installer) { const asked = doing.by === 'window'; doing = { ...doing, version, at, by: 'installer' }; const done = await installer.start(version, at, () => !asked && open(), wanted); if (done?.error) { doing = null; return done; } return null; }
    if (open()) return { error: 'no-way-to-update' };
    doing = { ...doing, version, at, by: 'open' };
    return null;
  };
  // The window has the update downloaded: it installs once the running turns ended, with new ones held until then.
  const settleTurns = async (d) => {
    d.turns = 0;
    const on = () => doing === d && open() && window.state === 'ready';
    if (d.wanted && !await d.wanted().catch(() => false)) { if (on()) gone(d, 'press-stopped'); delete d.turns; return; }
    void update.turnsEnd((n) => { d.turns = n; }, on).then((ended) => {
      if (ended && on()) d.went = now();
      else { if (ended) update.letGo(); if (on()) gone(d, 'turn-never-ended'); delete d.turns; }
    });
  };
  // An install that did not come, or was put off: new turns may start again.
  const back = () => { if (doing?.went) { update.letGo(); delete doing.went; delete doing.turns; } };
  const engine = {
    // Both are asked of a machine with nothing under way too, before any round has read `known`.
    quiet: () => !open() && !!(update.supported() || installer),
    // The release file this machine installs (update.mjs RELEASE_FILES); none: a checkout builds itself.
    file: () => (update.supported() ? 'none' : fileHere()),
    async refresh() { known = await update.status(); },
    // The approval is over for this machine: a question or a wait for its window ends. One already installing goes on.
    drop() {
      if (!['window', 'open'].includes(doing?.by) || (doing.by === 'window' && window.state === 'restarting')) return;
      back(); doing = null;
    },
    // wanted(): whether it is still to be installed, asked once it is ready.
    async start(version, pressed, at, wanted) {
      back(); // turns held for an older version
      doing = { version, at, pressed, by: null, wanted };
      if (!open()) return daemon(version, at, wanted);
      // This window already went off to install this one and an older P9 came back: it is not asked again and again.
      if (db.prepare('SELECT at FROM fleet_window').get()?.at === at) { doing = null; return { error: 'install-not-finished' }; }
      doing.by = 'window';
      window.state = pressed ? 'yes' : 'asking';
      return null;
    },
    state(version, at) {
      // The swap's result outlives the restart that ended doing.
      const r = known?.result;
      if (r && !r.ok && r.version === version && r.at >= at) return { state: 'rolled-back', error: CODE.test(r.reason ?? '') ? r.reason : 'swap-failed' };
      const job = known?.job;
      if (doing?.version !== version || doing.at !== at) {
        // Another approval's install that is still under way comes to its end first.
        if (doing?.by === 'window' && window.state === 'restarting' && now() - doing.went <= INSTALL_MS) return { state: 'restarting' };
        const said = doing?.by === 'installer' ? installer.state(doing.version) : null;
        if (said && !['failed', 'window'].includes(said.state)) return said;
        return PHASE[job?.phase] ? { state: PHASE[job.phase], ...(job.phase === 'waiting-turns' && { turns: job.turns }) } : null;
      }
      if (doing.by === 'window') {
        if (doing.went && now() - doing.went > INSTALL_MS) gone(doing, 'install-not-finished');
        if (doing.failed) return { state: 'failed', error: doing.failed };
        if (window.state === 'restarting') return { state: 'restarting' };
        if (!open()) { back(); doing = null; return null; } // closed: nobody to ask, so it starts over without the window
        if (window.state === 'ready') return doing.went ? { state: 'restarting' } : { state: 'waiting-turns', turns: doing.turns ?? 0 };
        return { state: window.state === 'yes' ? 'downloading' : window.state };
      }
      if (doing.by === 'open') { if (open()) { doing = null; return null; } return { state: 'waiting-open' }; }
      if (doing.by === 'installer') {
        const said = installer.state(version);
        if (said?.state === 'window') { doing = null; return null; } // it starts over with the window opened meanwhile
        return said ?? { state: 'downloading' };
      }
      if (job?.version !== version) return { state: 'downloading' };
      if (job.phase === 'failed') return { state: 'failed', error: CODE.test(job.error ?? '') ? job.error : 'update-failed' };
      if (job.phase === 'waiting-turns') return { state: 'waiting-turns', turns: job.turns };
      return { state: PHASE[job.phase] ?? 'building' };
    },
    // The desktop's window, every 5 s: { at?, state?, error?, installs }. -> what it is to do (go: install now), or nothing (null).
    // at: the approval its state is about. installs: it can install a version by itself; if not, or if this daemon updates its own
    // checkout, its yes is this daemon's.
    async window(body) {
      const { at: about, state, error, installs, ...rest } = body && typeof body === 'object' && !Array.isArray(body) ? body : { x: 1 };
      if (Object.keys(rest).length || typeof installs !== 'boolean' || (state !== undefined && !WINDOW.has(state)) || (error !== undefined && !CODE.test(error)) || (about !== undefined && !Number.isSafeInteger(about))) return { status: 400, error: 'request-refused' };
      const mine = doing?.by === 'window' && !doing.failed;
      const said = mine && about === doing.at && state;
      window = { seen: now(), state: said || (mine ? window?.state : null) };
      if (mine && said === 'failed') gone(doing, error ?? 'install-failed');
      if (!mine || doing.failed) return { status: 200, update: null };
      if (window.state === 'restarting') db.prepare('INSERT OR REPLACE INTO fleet_window (id, at) VALUES (1, ?)').run(doing.at);
      if (window.state === 'ready') { if (doing.turns === undefined) settleTurns(doing); } else if (window.state !== 'restarting') back();
      if (window.state === 'yes' && (known?.supported || !installs)) {
        const { version, at, wanted } = doing;
        const refused = await daemon(version, at, wanted);
        // One already building is waited for: the window's yes stands, and is tried again when it next says it is open.
        if (refused?.error) doing = { version, at, by: 'window', wanted, ...(refused.error === 'update-running' ? {} : { failed: refused.error }) };
        return { status: 200, update: null };
      }
      return { status: 200, update: { version: doing.version, at: doing.at, pressed: doing.pressed === true, ...(doing.went ? { go: true } : {}) } };
    },
  };
  return engine;
}

// The agents' programs, for fleet-update.mjs.
export const updatingPrograms = new Set(); // one update a program at a time, the popover's own row's too (setup-routes.mjs)
export function fleetPrograms() {
  const read = async (id) => { const { version, error } = await agentCli(id); return { version, error }; };
  return {
    ids: CATALOG.filter((a) => a.cli).map((a) => a.id),
    name: (id) => CATALOG.find((a) => a.id === id).name, newest: latestCli, read,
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
