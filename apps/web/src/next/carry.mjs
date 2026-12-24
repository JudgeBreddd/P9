// Send to server, carried by this page between two machines it is signed in to (threat model row 51; apps/server/move.mjs
// checks everything). Never two live copies: the chat stays frozen where it was until the other machine has it, and comes
// back there only once that machine said it does not have it and will refuse this move for good. An answer that never came
// leaves the chat paused; any signed-in page can then continue it or keep it.
const PAUSE = 2000, TRIES = 5, SYNC_WAIT = 120_000;
const CANCELLED = 'You cancelled the move. The chat stays here.';
const sleep = (/** @type {number} */ ms) => new Promise((resolve) => setTimeout(resolve, ms));
const unanswered = (/** @type {any} */ r) => !r?.status || [502, 503, 504].includes(r.status) && r.body?.error !== 'move-unavailable';

/** @typedef {(action: string, body: object) => Promise<any>} Call */
/** @typedef {{ moved?: true, kept?: true, paused?: true, refused?: true, ended?: true, message?: string }} Outcome */

// Every call here is safe to ask twice, so a dropped connection or a phone that slept is asked again before it counts as lost.
/** @param {Call} call @param {string} action @param {object} body @param {number} pause */
async function ask(call, action, body, pause) {
  for (let tries = TRIES; ; tries--) {
    const r = await call(action, body).catch(() => null);
    if (!unanswered(r) || tries <= 1) return r ?? { status: 503, body: {} };
    await sleep(pause);
  }
}

/** @param {string} name @param {any} body */
function words(name, body) {
  const error = body?.error;
  if (error === 'files-not-synced') {
    const more = body.count - body.files.length;
    return name + ' does not have the latest copy of ' + body.files.join(', ') + (more > 0 ? ' and ' + more + ' more' : '') + '. Get the files there first, then send the chat again. The chat stays here.';
  }
  if (error === 'folder-missing') return name + ' has no folder ' + (body.folder || 'for this chat') + '. The chat stays here.';
  if (error === 'outside-locked') return name + ' has the agent lock or File protection on, so it takes a chat only into its workspace, not ' + body.folder + '. The chat stays here.';
  if (error === 'moved-away') return 'This chat came here from ' + name + ', and a chat cannot go back. The chat stays here.';
  if (error === 'move-too-large' || error === 'body-too-large') return 'This chat is too large to move. The chat stays here.';
  return name + ' refused the chat (' + (error || 'no reason given') + '). The chat stays here.';
}

// The one way a move is given up, by Cancel, a refusal or Keep it here: the other machine first ends the move for good.
// One that has the chat already finishes the move instead.
/** @param {{ from: Call, to: Call, id: string, move: string, name: string, message?: string, pause?: number }} o @returns {Promise<Outcome>} */
export async function keepHere({ from, to, id, move, name, message = 'You kept the chat here.', pause = PAUSE }) {
  const r = await ask(to, 'moveCancel', { id, move }, pause);
  if (r.status === 409 && r.body?.error === 'already-here') return finish({ from, id, move, name, pause });
  if (r.status !== 200 || r.body?.dead !== true) return { paused: true, message: name + ' must be on and answer before the chat can stay here, because it may have the chat already.' };
  const back = await ask(from, 'moveDone', { id, move, ok: false, dead: true, message: message.slice(0, 600) }, pause);
  if (back.status === 200) return { kept: true, message };
  if (back.status === 409) return { ended: true };
  return { paused: true, message: 'The machine this chat is on did not answer. Press Keep it here again.' };
}

/** @param {{ from: Call, id: string, move: string, name: string, pause: number }} o @returns {Promise<Outcome>} */
async function finish({ from, id, move, name, pause }) {
  const r = await ask(from, 'moveDone', { id, move, ok: true }, pause);
  if (r.status === 200) return { moved: true };
  if (r.status === 409) return { ended: true };
  return { paused: true, message: name + ' has the chat, but the machine it came from did not answer. Press Continue to finish.' };
}

// tell(phase, sent, total): for drawing only. signal: Cancel, checked between calls, so a chat the other machine has taken
// is never cancelled half way.
/** @param {{ from: Call, to: Call, id: string, target: { id: string, name: string }, tell?: (phase: string, sent: number, total: number) => void, signal?: AbortSignal, syncWait?: number, pause?: number }} o @returns {Promise<Outcome>} */
export async function carry({ from, to, id, target, tell = () => {}, signal, syncWait = SYNC_WAIT, pause = PAUSE }) {
  const name = target.name;
  // Before the chat is paused: both machines answer, both know these routes, and the other does not have the chat.
  tell('checking', 0, 0);
  const here = await ask(from, 'moveState', { id }, pause);
  if (here.status !== 200) return { refused: true, message: unanswered(here) ? 'The machine this chat is on did not answer.' : here.body?.error === 'unknown-conversation' ? 'This chat is gone.' : 'Update P9 on the machine this chat is on, then send it again.' };
  if (here.body.no) return { refused: true, message: here.body.no };
  const going = here.body.state === 'moving';
  const no = (/** @type {string} */ message) => (going ? { paused: /** @type {true} */ (true), message } : { refused: /** @type {true} */ (true), message });
  const there = await ask(to, 'moveState', { id }, pause);
  if (unanswered(there)) return no('Could not reach ' + name + '.');
  if (there.status === 401 || there.status === 403 || there.status === 423) return no(name + ' did not let this page in. Open it under Your machines, then try again.');
  if (there.status === 200 && there.body.state !== 'moved') return going ? finish({ from, id, move: here.body.move, name, pause }) : no(name + ' already has this chat.');
  if (there.status === 200) return going ? keepHere({ from, to, id, move: here.body.move, name, message: words(name, { error: 'moved-away' }), pause }) : no(words(name, { error: 'moved-away' }));
  if (there.body?.error !== 'unknown-conversation') return no('Update P9 on ' + name + ', then try again.');
  if (signal?.aborted && !going) return { refused: true, message: CANCELLED };

  tell('stopping', 0, 0);
  const away = await ask(from, 'moveAway', { id, to: { machineId: target.id, name } }, pause);
  if (unanswered(away)) return { paused: true, message: 'The machine this chat is on did not answer.' };
  if (away.status !== 200) return no(away.body?.message || 'Not sent: ' + (away.body?.error || 'refused') + '.');
  const { status: _, ...manifest } = away.body, { move, parts } = manifest;
  const total = parts.transcript.bytes + parts.events.bytes;
  const giveUp = (/** @type {string} */ message) => keepHere({ from, to, id, move, name, message, pause });
  const ended = { ended: /** @type {true} */ (true) };

  // The commit, and the same question before any piece goes out (check). Files still on their way there are waited for.
  const land = async (/** @type {boolean} */ check) => {
    for (const start = Date.now(); ;) {
      if (signal?.aborted) return null;
      const r = await ask(to, 'moveLand', { id, ...manifest, ...(check && { check }) }, pause);
      if (r.status !== 409 || r.body?.error !== 'files-not-synced' || Date.now() - start >= syncWait) return r;
      tell('syncing', 0, total);
      await ask(from, 'moveState', { id, carry: move }, pause); // other pages see that this one is still carrying it
      await sleep(pause);
    }
  };
  const fits = await land(true);
  if (!fits) return giveUp(CANCELLED);
  if (unanswered(fits)) return { paused: true, message: 'Lost ' + name + '.' };
  if (fits.status !== 200) return giveUp(words(name, fits.body));

  for (let round = 0; ; round++) {
    let done = 0;
    for (const kind of ['transcript', 'events']) {
      for (let offset = 0; offset < parts[kind].bytes;) {
        if (signal?.aborted) return giveUp(CANCELLED);
        tell('sending', Math.min(total, done + offset), total);
        const piece = await ask(from, 'movePart', { id, move, kind, offset }, pause);
        if (unanswered(piece)) return { paused: true, message: 'The machine this chat is on stopped answering.' };
        if (piece.status === 409 && ['other-move', 'not-moving'].includes(piece.body?.error)) return ended;
        if (piece.status !== 200 || !piece.body.bytes) return giveUp('The chat could not be read (' + (piece.body?.error || 'empty') + '). The chat stays here.');
        const put = await ask(to, 'movePut', { id, move, kind, offset, data: piece.body.data }, pause);
        const error = put.body?.error;
        if (put.status === 200) offset = put.body.size;
        else if (put.status === 409 && error === 'offset' && put.body.size !== offset) offset = put.body.size;
        else if (put.status === 409 && error === 'busy') await sleep(pause);
        else if (put.status === 409 && error === 'already-here') break;
        else if (unanswered(put)) return { paused: true, message: 'Lost ' + name + '.' };
        else if (put.status === 429 || put.status === 401) return { paused: true, message: put.status === 429 ? name + ' asked this page to slow down. Continue in a while.' : name + ' signed this page out.' };
        else return giveUp(words(name, put.body));
      }
      done += parts[kind].bytes;
    }
    tell('landing', total, total);
    const landed = await land(false);
    if (!landed) return giveUp(CANCELLED);
    if (landed.status === 200) return finish({ from, id, move, name, pause });
    if (unanswered(landed) || landed.status === 401 || landed.status === 429) return { paused: true, message: 'Lost ' + name + ' before it answered.' };
    // A piece went wrong on the way: that machine threw them away, so they go once more.
    if (landed.body?.error === 'upload-mismatch' && round === 0) continue;
    return giveUp(words(name, landed.body));
  }
}

// The moves this page is carrying, kept outside the screen so opening another chat does not stop one.
/** @typedef {{ going: boolean, phase: string, sent: number, total: number, name: string, message?: string, stop: AbortController }} Live */
/** @type {Map<string, Live>} */
const live = new Map();
const listeners = new Set();
const set = (/** @type {string} */ id, /** @type {Partial<Live>} */ part) => { live.set(id, { .../** @type {Live} */ (live.get(id)), ...part }); for (const fn of listeners) fn(); };
export const carrying = {
  get: (/** @type {string} */ id) => live.get(id),
  subscribe: (/** @type {() => void} */ fn) => { listeners.add(fn); return () => { listeners.delete(fn); }; },
  cancel: (/** @type {string} */ id) => live.get(id)?.stop.abort(),
  // work: carry or keepHere. One at a time per chat; the outcome's words stay for the strip.
  /** @param {string} id @param {string} name @param {(o: { tell: (phase: string, sent: number, total: number) => void, signal: AbortSignal }) => Promise<Outcome>} work @returns {Promise<Outcome | null>} */
  async run(id, name, work) {
    if (live.get(id)?.going) return null;
    const stop = new AbortController();
    set(id, { going: true, phase: 'checking', sent: 0, total: 0, name, message: undefined, stop });
    // The screen stays on while the page carries a chat, where the browser allows it; the dialog asks for it either way.
    const lock = await /** @type {any} */ (globalThis.navigator)?.wakeLock?.request('screen').catch(() => null);
    /** @type {Outcome} */
    let out = { paused: true, message: 'The move stopped.' };
    try { out = await work({ tell: (phase, sent, total) => set(id, { phase, sent, total }), signal: stop.signal }); }
    catch { /* said as paused */ }
    finally { void lock?.release().catch(() => {}); set(id, { going: false, message: out.message }); }
    return out;
  },
};
