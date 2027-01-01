// An update approved on another machine (server fleet-update.mjs), the open window's half. This window tells its own
// computer's daemon that it is open, and is told when an update waits for it. The page then asks for a minute: Update now,
// Later (asked again in an hour), or no answer, which is a yes once the page kept what is not saved (update-ask.tsx). On the
// machine where Update was pressed the press was the yes, so the page only keeps. A window with an updater of its own
// (updater.mjs) downloads the version, waits for the daemon's go (no turn is running) and has the page keep once more.
import { randomUUID } from 'node:crypto';
import { UNPACK } from './mac.mjs';

export const ASK_MS = 60_000, AGAIN_MS = 3600_000;
const AGREED_MS = 10 * 60_000; // long enough for the same press in two windows at once, and no longer

// post(body): POST /update/window's answer, or null. updater(): updater.mjs's. show({ id, version, until } or null): the page's question.
export function fleetAsk({ post, updater, show, now = Date.now }) {
  let agreed = null; // { version, at }: Update all machines was pressed for it in this window, so its question here is answered already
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
    else if (q?.at !== update.at || q.version !== update.version) { q = { at: update.at, version: update.version, state: 'asking' }; ask(now() + (update.pressed || (update.version === agreed?.version && now() - agreed.at < AGREED_MS) ? 0 : ASK_MS)); }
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
    agree: (version) => { agreed = { version, at: now() }; },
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

// The update-ready window: 'now' installs here, 'all' has P9 updated on every linked machine through the Updates popover's own
// press (this window is then asked through fleetAsk, with its yes given), 'later' does nothing. next: the downloaded version,
// version: this app's. call(product?): the daemon's /machines/updates, read or pressed, or null with no answer. show(options): the
// native dialog, giving the button's number. agree: fleetAsk's. away: the window shows another computer's P9.
const OVER = ['stopped', 'done'], ENDED = ['current', 'failed', 'rolled-back', 'skipped'];
export async function readyAsk({ next, notes, version, call, show, agree, away = false, now = Date.now }) {
  const read = await call(), { machines = [], press, approved } = read?.status === 200 ? read.body : {}, own = machines[0]?.products?.p9;
  // A daemon of another version than this app would not have this app updated, so there the window is for this machine only.
  const linked = machines.length > 1 && own?.version === version;
  // This version was said yes to already, here before a restart or on another machine: this one's turn is coming. A newer one is
  // asked about also while the older press still goes, and a press for it takes that one's place. A yes older than AGAIN_MS may be
  // held up by a machine that never finishes: this one is offered it again. After an earlier press here that is over, a yes given
  // elsewhere is not seen: this window opens, and closes when the question for all machines comes.
  const going = linked && [approved?.p9?.stable, approved?.p9?.nightly].includes(next) && (press ? !OVER.includes(press.phase) : !ENDED.includes(own.state));
  if (going && !(now() - approved.p9.at > AGAIN_MS)) return 'later';
  const title = 'P9 is ready to update', here = 'closes P9, installs the update and opens P9 again by itself.';
  const pick = await show({ type: 'info', title, message: `P9 ${next} is ready to install.`,
    detail: (going ? 'P9 was to update on all machines, and that has not finished. To update this one now, choose Only this one.\n\n' : '') + (notes.length ? 'What changes:\n' + notes.map((line) => '• ' + line).join('\n') + '\n\n' : '')
      + (linked ? 'Update all machines updates P9 on the other machines that need it first and on this one last; a machine that is off updates when it is back. Only this one ' : 'Update now ') + here
      + ' Later asks again the next time you open P9. Your workspace, chats and settings stay.',
    buttons: linked ? ['Update all machines', 'Only this one', 'Later'] : ['Update now', 'Later'], defaultId: 0, cancelId: linked ? 2 : 1, noLink: true });
  if (!linked) return pick === 0 ? 'now' : 'later';
  if (pick !== 0) return pick === 1 ? 'now' : 'later';
  const sent = await call('p9');
  if (sent?.status === 202) {
    agree(next);
    await show({ type: 'info', title: 'P9 is updating your machines', message: 'P9 is updating your machines.',
      detail: 'Other machines that are on and need it go first, this one last. When its turn comes, P9 closes here and opens again by itself, without asking again. That can be within a minute.' + (away ? '' : ' Updates, at the bottom of the sidebar, shows how each machine is doing.'),
      buttons: ['OK'], defaultId: 0, cancelId: 0, noLink: true });
    return 'all';
  }
  const why = !sent ? 'P9 on this computer did not answer.' : sent.body?.error === 'check-failed' ? 'P9 could not check for the newest version.' : `P9 on this computer refused it (${sent.body?.error ?? 'HTTP ' + sent.status}).`;
  return await show({ type: 'warning', title, message: 'The update of all machines did not start.', detail: `${why} You can still update this machine: Only this one ${here}`,
    buttons: ['Only this one', 'Later'], defaultId: 0, cancelId: 1, noLink: true }) === 0 ? 'now' : 'later';
}
