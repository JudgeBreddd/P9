// An update approved on another machine (server fleet-update.mjs), the open window's half. This window tells its own
// computer's daemon that it is open, and is told when an update waits for it. The page then asks for a minute: Update now,
// Later (asked again in an hour), or no answer, which is a yes once the page kept what is not saved (update-ask.tsx). On the
// machine where Update was pressed the press was the yes, so the page only keeps. A window with an updater of its own
// (updater.mjs) downloads the version, waits for the daemon's go (no turn is running) and has the page keep once more.
import { randomUUID } from 'node:crypto';
import { UNPACK } from './mac.mjs';

export const ASK_MS = 60_000, AGAIN_MS = 3600_000;

// post(body): POST /update/window's answer, or null. updater(): updater.mjs's. show({ id, version, until } or null): the page's question.
export function fleetAsk({ post, updater, show, now = Date.now }) {
  let q = null; // { at, version, state, error, id, until, again, checked, leaving }; id only while the page has a question
  const ask = (until) => { q.id = randomUUID(); q.until = until; };
  // Downloads it. The updater follows its own channel, so what it has may be newer still than the version asked for.
  const get = (u) => {
    const { state, available, reason } = u.read();
    if (['checking', 'downloading'].includes(state)) { q.checked = true; q.state = 'downloading'; }
    else if (state === 'ready' && (q.checked || available === q.version)) q.state = 'ready';
    else if (!q.checked) { q.checked = true; q.state = 'downloading'; u.check({ again: true }); }
    else { q.state = 'failed'; q.error = state === 'error' ? (reason === UNPACK ? 'unpack-failed' : 'download-failed') : 'not-offered'; }
  };
  async function round() {
    const u = await updater(), about = q;
    const got = await post({ installs: u.read().state !== 'off', ...(q ? { at: q.at, state: q.state, ...(q.error ? { error: q.error } : {}) } : {}) });
    if (!got || q !== about) return;
    const { update } = got;
    if (!update) q = null;
    else if (q?.at !== update.at || q.version !== update.version) { q = { at: update.at, version: update.version, state: 'asking' }; ask(now() + (update.pressed ? 0 : ASK_MS)); }
    else if (q.state === 'later' && now() >= q.again) { q.state = 'asking'; ask(now() + ASK_MS); }
    else if (q.state === 'yes' || q.state === 'downloading') get(u);
    else if (q.state === 'ready' && update.go && !q.leaving) { q.leaving = true; ask(now()); }
    // Still not answered a round later: the page waits for the user to save something. The daemon hears that it is asking,
    // so new turns start meanwhile, and the answer waits for the running ones again.
    else if (q.leaving && q.id) Object.assign(q, { state: 'asking', leaving: false });
    show(q?.id ? { id: q.id, at: q.at, version: q.version, until: q.until } : null);
  }
  let turn = Promise.resolve();
  const next = (job) => { turn = turn.then(job).catch(() => {}); return turn; };
  return {
    round: () => next(round),
    busy: () => !!q,
    // The page's answer to one question: now or later. False: that question is over.
    answer: (id, what) => {
      if (!q?.id || q.id !== id || !['now', 'later'].includes(what)) return false;
      q.id = null;
      if (what === 'later') Object.assign(q, { state: 'later', again: now() + AGAIN_MS, leaving: false });
      else q.state = q.leaving ? 'restarting' : 'yes';
      const leaves = q.state === 'restarting';
      void next(round).then(async () => { if (leaves) (await updater()).install(); });
      return true;
    },
  };
}
