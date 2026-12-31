// Child chats on a linked machine (SECURITY.md § Child chats on a linked machine). One daemon plays both sides: serve() is
// what a linked machine's agents may do here, the rest is what this machine's agents ask of a linked one.
//
// Who keeps what. The machine the worker runs on keeps the worker, whose parent is elsewhere (link_children), and the news
// for that parent until the parent's machine has said it has it (link_outbox). The parent's machine keeps which chats its
// own started where (link_workers) and the last piece of news it delivered (link_seen). News is delivered, then its number
// is stored, then the next poll tells the other side: a stop in between delivers again, never loses it.
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { FRONT_NAME } from './agents.mjs';
import { LINK_ROUNDS } from './links.mjs';
import { quote } from './macro-tools.mjs';
import { networkPath } from './path-links.mjs';

const ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const HOLD_MS = 8000; // how long one call is held, under the link's 10 s
const JOB_MS = 120_000; // how long a caller waits for a call that changes something
const KEEP_MS = 600_000; // how long a finished call's answer is kept for a caller that missed it
const NEWS = 50; // pieces of news a poll carries
const TEXT = 100_000;
const KEPT = 200; // messages and notes kept for one machine's workers while their parent cannot take them
const clean = (title) => String(title ?? 'untitled').replace(/[\[\]"\n\r]/g, ' ').slice(0, 80);
const str = (value, max) => typeof value === 'string' && value.length > 0 && value.length <= max;
const pause = (ms) => new Promise((resolve) => { setTimeout(resolve, ms).unref?.(); });

const SAY = {
  'machine-offline': (name) => `${name} did not answer: it is off, asleep or not on the network. Nothing was started there or anywhere else. Try again when it is on, or ask the user.`,
  'machine-too-old': (name) => `P9 on ${name} is too old for this. Nothing was started there or anywhere else. The user updates P9 there first.`,
  'machine-not-linked': (name) => `${name} is not linked to this machine any more. The user links it again in Settings > Your machines.`,
  'machine-no-address': (name) => `This machine has no address for ${name}: it was linked from there while its phone address was off. The user links them again.`,
  'link-read-only': (name) => `${name} lets this machine's agents read only. The user changes that on ${name}, in Settings > Your machines.`,
  'link-not-yours': (name) => `${name} lets this machine's agents act only on the workers they started there. The user changes that on ${name}, in Settings > Your machines.`,
};

// d: delegate.mjs's own functions, so both sides follow the rules a local worker does.
export function createLinkChats({ db, chat, links, d }) {
  db.exec(`CREATE TABLE IF NOT EXISTS link_children (
      machine TEXT NOT NULL, req TEXT NOT NULL, chat TEXT UNIQUE, parent TEXT NOT NULL, parent_title TEXT NOT NULL,
      depth INTEGER NOT NULL, sent INTEGER NOT NULL DEFAULT 0, created INTEGER NOT NULL, PRIMARY KEY (machine, req));
    CREATE TABLE IF NOT EXISTS link_outbox (
      id INTEGER PRIMARY KEY AUTOINCREMENT, machine TEXT NOT NULL, chat TEXT NOT NULL, parent TEXT NOT NULL,
      kind TEXT NOT NULL, body TEXT NOT NULL, due INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS link_workers (
      machine TEXT NOT NULL, req TEXT NOT NULL, chat TEXT, parent TEXT NOT NULL, key TEXT, title TEXT NOT NULL,
      provider TEXT, state TEXT NOT NULL, archived INTEGER NOT NULL DEFAULT 0, stopping INTEGER NOT NULL DEFAULT 0, created INTEGER NOT NULL,
      PRIMARY KEY (machine, req));
    CREATE TABLE IF NOT EXISTS link_seen (machine TEXT PRIMARY KEY, id INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS link_kept (
      id INTEGER PRIMARY KEY AUTOINCREMENT, machine TEXT NOT NULL, chat TEXT NOT NULL, parent TEXT NOT NULL, body TEXT NOT NULL);`);
  // One open worker per key, whoever asks at the same time.
  db.exec('CREATE UNIQUE INDEX IF NOT EXISTS link_workers_key ON link_workers (parent, machine, key) WHERE key IS NOT NULL AND archived = 0');
  db.exec('DELETE FROM link_children WHERE chat IS NULL'); // P9 stopped between the row and its chat: never started, so its place is free
  const one = (sql, ...args) => db.prepare(sql).get(...args), all = (sql, ...args) => db.prepare(sql).all(...args), run = (sql, ...args) => db.prepare(sql).run(...args);
  const peers = () => links.list().links;
  const nameOf = (machine) => peers().find((p) => p.machineId === machine)?.name ?? 'a machine no longer linked';
  // Words from the other machine, before an agent here reads them: none of them can pass as a line P9 wrote.
  const marked = (value, depth = 0) => {
    if (typeof value === 'string') return chat.quoted(value.slice(0, TEXT));
    if (!value || typeof value !== 'object') return value;
    if (depth > 12) return null;
    if (Array.isArray(value)) return value.slice(0, 1000).map((v) => marked(v, depth + 1));
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [chat.quoted(k.slice(0, 200)), marked(v, depth + 1)]));
  };
  const word = (value) => (/^[a-z][a-z0-9-]{0,59}$/.test(value ?? '') ? value : 'unknown');
  const said = (machine, result) => {
    if (!result || typeof result !== 'object' || Array.isArray(result)) return { error: 'request-refused' };
    const out = marked(result);
    if (out.guidance !== undefined) out.guidance = d.CROSS_CHAT;
    if (!result.error) return out;
    out.error = word(result.error);
    return Object.hasOwn(SAY, out.error) && !out.detail ? { ...out, machine: nameOf(machine), detail: SAY[out.error](nameOf(machine)) } : out;
  };
  const locked = { error: 'agent-lock-on', detail: 'The agent lock is on on that machine.' };

  links.onEnded((machine) => {
    for (const table of ['link_children', 'link_outbox', 'link_workers', 'link_seen', 'link_kept']) run(`DELETE FROM ${table} WHERE machine = ?`, machine);
  });

  // ---- The machine the worker runs on ----

  const childOf = (id) => one('SELECT * FROM link_children WHERE chat = ?', id) ?? null;
  const senders = new Map(); // 'far:<machine>:<chat>' -> the title it last gave, for a chat that started nothing here
  const senderOf = (machine, body) => {
    const from = `far:${machine}:${body.parent}`;
    senders.set(from, clean(body.parentTitle));
    return from;
  };
  // Whether a far sender and a chat here stand in for parent and worker: only then may its message enter a running turn.
  const near = (from, id) => {
    const [, machine, sender] = String(from).split(':'), child = childOf(id), worker = workerOf(sender);
    return Boolean((child && child.machine === machine && child.parent === sender) || (worker && worker.machine === machine && worker.parent === id));
  };
  // The loop guard for a chat there that started nothing here (delegate.mjs pairCount's rule): LINK_ROUNDS messages with no
  // word from the user in either chat. ponytail: in memory, so a restart starts the count again.
  const rounds = new Map(); // machine + ':' + parent + ':' + chat -> { n, word }
  const words = new Map(); // chat here -> when the user last wrote in it
  const heard = (id) => { words.set(id, Date.now()); for (const key of rounds.keys()) if (key.endsWith(':' + id)) rounds.delete(key); };
  function round(machine, body) {
    const key = machine + ':' + body.parent + ':' + body.chat, at = Number.isSafeInteger(body.word) ? body.word : 0, had = rounds.get(key);
    const it = had && had.word >= at ? had : { n: 0, word: at };
    if (it.n >= LINK_ROUNDS) return { error: 'waiting-for-user', detail: `You wrote to it ${LINK_ROUNDS} times. It opens again when the user next writes in either chat. Go on without it, or end your turn.` };
    it.n += 1; rounds.set(key, it);
    return { undo: () => { it.n -= 1; } };
  }
  // One linked machine's running workers here, over all its chats: what it says of its chats is its own word, so the cap is on the machine.
  const seats = new Set(); // stopped workers being started again
  const crowded = (machine) => (all('SELECT chat FROM link_children WHERE machine = ?', machine).filter((r) => !r.chat || holds(r.chat) || seats.has(r.chat)).length < d.MAX_CHILDREN ? null
    : { error: 'too-many-chats', detail: `At most ${d.MAX_CHILDREN} running workers here for one linked machine. An idle one holds its place: stop_chat with close: true frees it.` });
  // A chat's own mode brought down to a tier, or the refusal.
  const fit = (target, ceiling) => {
    const mode = target.mode && d.tierOf(target.provider, target.mode) <= ceiling ? target.mode : d.under(target.provider, ceiling);
    const tier = mode === undefined ? undefined : d.runsIn(target.provider, mode);
    return tier === undefined || tier > ceiling ? { error: 'mode-escalation', detail: 'That machine offers no mode for it that is not wider than yours.' } : { mode };
  };

  // May this link act on that chat? tasks: only on a worker the asking chat started. full: on any chat here.
  function mayAct(peer, body, level = links.levelOf(peer.machine_id)) {
    if (level === 'read' || level === null) return { error: 'link-read-only' };
    if (!ID.test(body.chat ?? '') || !chat.info(body.chat) || chat.hidden?.(body.chat)) return { error: 'chat-not-found' };
    const own = childOf(body.chat), mine = own?.machine === peer.machine_id && own.parent === body.parent;
    if (!mine && level !== 'full') return { error: 'link-not-yours' };
    return { mine, level };
  }

  // A call that changes something may outlive one request: it runs once under its number, and the caller asks again.
  const jobs = new Map(); // machine + ':' + req -> the call's promise
  async function once(peer, body, act) {
    if (!ID.test(body.req ?? '')) return { error: 'request-refused' };
    const key = peer.machine_id + ':' + body.req;
    if (!jobs.has(key)) {
      // Asked again after this P9 restarted (a start is found by its row instead): whether it was done is not known, so it is not done twice.
      if (body.again && body.op !== 'open') return { error: 'outcome-unknown', detail: 'P9 restarted on that machine before it answered. Read the chat to see whether it was done.' };
      const job = Promise.resolve().then(act).catch(() => ({ error: 'failed-there' }));
      jobs.set(key, job);
      void job.then(() => setTimeout(() => jobs.delete(key), KEEP_MS).unref?.());
    }
    return Promise.race([jobs.get(key), pause(HOLD_MS).then(() => ({ pending: true }))]);
  }

  const approvedFolders = new Map();
  // A folder on another computer is looked at only once the parent's machine has asked its user: the first call gets a number
  // for this machine and this exact path, good for one look (openHere's own look has the folder the user agreed to: known).
  const folderAsks = new Map(); // number -> { machine, folder, until }
  function lookFirst(machine, folder, number) {
    for (const [key, ask] of folderAsks) if (ask.until < Date.now()) folderAsks.delete(key);
    const ask = folderAsks.get(number);
    if (ask?.machine === machine && ask.folder === folder) { folderAsks.delete(number); return null; }
    if (folderAsks.size >= 100) folderAsks.delete(folderAsks.keys().next().value);
    const made = randomUUID();
    folderAsks.set(made, { machine, folder, until: Date.now() + KEEP_MS });
    return { error: 'folder-ask-first', number: made, detail: 'That folder is on another computer, so the user is asked first. Update P9 on the machine that starts the worker, or try again.' };
  }
  async function workerFolder(peer, folder, number, known) {
    const level = links.levelOf(peer.machine_id);
    if (!level || level === 'read') return { error: 'link-read-only' };
    if (chat.lock().on) return locked;
    if (!str(folder, 4096) || folder.includes('\0')) return { error: 'request-refused' };
    const name = path.isAbsolute(folder) ? chat.workspaceFolderName(folder) : folder;
    if (!path.isAbsolute(name)) return { folder: name };
    if (networkPath(name) && known !== path.resolve(name)) {
      const first = lookFirst(peer.machine_id, folder, number);
      if (first) return first;
    }
    const target = await chat.outsideFolder(name);
    return target ? { folder: target.folder, outside: target } : { error: 'folder-refused', detail: 'Choose an existing folder outside P9’s private data.' };
  }

  async function openHere(peer, body) {
    if (body.chatSafety !== 1) return { error: 'machine-too-old', detail: 'Update the linked parent machine before starting its worker.' };
    const machine = peer.machine_id;
    const had = one('SELECT * FROM link_children WHERE machine = ? AND req = ?', machine, body.req);
    if (had) return had.chat && had.sent ? { chat: had.chat, title: chat.info(had.chat)?.title, state: d.stateOf(chat.info(had.chat) ?? { state: 'stopped' }) } : { error: 'chat-not-sendable', ...(had.chat && { chat: had.chat }), detail: 'It was not started.' };
    const { me, args } = body;
    if (!me || typeof me !== 'object' || !args || typeof args !== 'object' || !ID.test(body.parent ?? '') || !str(args.text, TEXT)
      || !Number.isSafeInteger(body.ceiling) || (body.tier !== undefined && !Number.isSafeInteger(body.tier)) || !Number.isSafeInteger(body.depth) || body.depth < 1
      || ['title', 'provider', 'model', 'effort', 'mode', 'folder'].some((k) => args[k] !== undefined && typeof args[k] !== 'string')
      || (me.model !== undefined && !str(me.model, 200)) || (me.effort !== undefined && !(str(me.effort?.id, 200) && str(me.effort?.value, 200)))
      || !Object.hasOwn(d.TIER, args.provider ?? me.provider ?? '')) return { error: 'request-refused' };
    const gate = () => {
      const level = links.levelOf(machine);
      if (level === null) return { error: 'machine-not-linked' };
      if (level === 'read') return { error: 'link-read-only' };
      if (chat.lock().on) return locked;
      if (chat.delegation().start === 'off') return { error: 'delegate-off', detail: 'The user turned workers off on that machine (Settings > Chat Focus, Who may start workers).' };
      return null;
    };
    const shut = gate();
    if (shut) return shut;
    if (body.depth > d.MAX_DEPTH) return { error: 'too-many-chats', detail: `Workers go at most ${d.MAX_DEPTH} levels deep.` };
    const busy = crowded(machine);
    if (busy) return busy;
    // The parent's provider, model and effort stand in for a local parent's; its folder and profile mean nothing here.
    const picked = d.pick({ provider: String(me.provider), model: me.model, effort: me.effort, profile: null }, args);
    const full = args.provider !== undefined ? await d.noRoomFor(picked.provider) : null;
    if (full) return { error: 'provider-refused', field: 'provider', detail: full.detail };
    if (args.effort !== undefined && !picked.effortId) return { error: 'effort-unknown', detail: 'That agent\'s effort list is not known yet on that machine; leave effort out.' };
    // The mode the parent's machine picked, held here to the tier it has there and to the parent's own: the two machines'
    // lists of modes may differ. One the parent named is refused above that; one it did not name comes down.
    const live = await links.chats(machine, { op: 'parent-tier', req: body.req, parent: body.parent }).catch(() => null);
    if (!Number.isInteger(live?.tier) || live.tier < 0 || live.tier > 4)
      return { error: 'parent-mode-unknown', detail: 'Reconnect the parent machine and start the worker again.' };
    const limit = Math.min(body.ceiling, body.tier ?? body.ceiling, live.tier), over = (m) => { const t = d.runsIn(picked.provider, m); return t === undefined || t > limit; };
    let mode = args.mode;
    if (mode === undefined || (!body.named && over(mode))) mode = d.under(picked.provider, limit);
    const tier = mode === undefined ? undefined : d.runsIn(picked.provider, mode);
    if (tier === undefined) return { error: 'request-refused', detail: 'mode: that machine does not offer it.' };
    if (tier > limit) return { error: 'mode-escalation', detail: 'A worker is never wider than you, and that mode is wider on that machine than on yours.' };
    const target = args.folder === undefined ? null : await workerFolder(peer, args.folder, undefined, live.folder?.folder);
    if (target?.error) return target;
    if (target?.outside && (live.folder?.folder !== target.folder
      || JSON.stringify(live.folder?.identity) !== JSON.stringify(target.outside.identity)))
      return { error: 'folder-refused', detail: 'The worker folder changed. Choose the folder again on the destination.' };
    const again = gate() ?? crowded(machine);
    if (again) return again;
    const title = clean(args.title ?? args.text.trim().split('\n')[0].slice(0, 60)), from = senderOf(machine, body);
    // The row goes first: from here on the parent's machine learns of this worker by its next poll, whatever happens to the answer.
    run('INSERT INTO link_children (machine, req, parent, parent_title, depth, created) VALUES (?, ?, ?, ?, ?, ?)', machine, body.req, body.parent, clean(body.parentTitle), body.depth, Date.now());
    const undo = () => run('DELETE FROM link_children WHERE machine = ? AND req = ?', machine, body.req);
    let made;
    try { made = await chat.create({ provider: picked.provider, title, ...(target && { folder: target.folder }) }, undefined, { far: { machine, chat: body.parent }, ceiling: limit, outside: target?.outside }); } catch (error) { undo(); throw error; }
    if (made.status !== 201) { undo(); return { error: args.folder !== undefined ? 'folder-refused' : made.error ?? 'request-refused' }; }
    if (!run('UPDATE link_children SET chat = ? WHERE machine = ? AND req = ?', made.conversation, machine, body.req).changes) return { error: 'machine-not-linked' }; // unlinked meanwhile: the chat is the user's, never prompted
    chat.startNote(made.conversation, `[P9: you were started by the chat "${clean(body.parentTitle)}" (chat ${body.parent}) on the linked machine ${clean(peer.name)}. send_chat to that chat id reaches it when that machine is online. It reads your reply when your turn ends. Its files are on its machine, not here.]\n\n`);
    const { model, effort, effortId } = picked;
    const sent = await chat.prompt(made.conversation, { text: args.text, mode, ...(model && { model }), ...(effort && effortId && { config: { [effortId]: effort } }) }, undefined, from);
    if (sent.status !== 202) return { error: sent.error ?? 'chat-not-sendable', chat: made.conversation, detail: 'The chat was made, but the message was not sent; send_chat can try again.' };
    run('UPDATE link_children SET sent = 1 WHERE machine = ? AND req = ?', machine, body.req);
    return { chat: made.conversation, title, provider: picked.provider, mode, folder: await chat.startFolder(made.conversation) };
  }
  const holds = (id) => { const c = chat.info(id); return Boolean(c) && !c.archived && !['stopped', 'moved'].includes(c.state); };

  async function sendHere(peer, body) {
    const may = mayAct(peer, body);
    if (may.error) return may;
    if (chat.lock().on) return locked;
    if (!str(body.text, TEXT) || !Number.isSafeInteger(body.ceiling) || !['auto', 'steer', 'queue', 'now', 'note'].includes(body.when ?? 'auto')) return { error: 'request-refused' };
    const target = { ...chat.info(body.chat), mode: chat.ownModeName(body.chat) }, from = senderOf(peer.machine_id, body);
    if (d.shelved(body.chat)) return { error: 'chat-archived', detail: 'It is archived. Bring it back first: archive_chat with archived: false.' };
    if (body.when === 'note') {
      if (body.text.length > d.NOTE_MAX) return { error: 'request-refused', detail: `A note is at most ${d.NOTE_MAX} characters.` };
      const counted = may.mine ? null : round(peer.machine_id, body);
      if (counted?.error) return counted;
      const noted = await chat.note(body.chat, body.text, from);
      if (noted.status !== 202) counted?.undo();
      return noted.status === 202 ? { chat: body.chat, sent: 'as a note' } : { error: 'chat-not-sendable', reason: noted.error };
    }
    if (!may.mine && ['stopped', 'moved'].includes(target.state)) return { error: 'chat-stopped', detail: 'It is stopped, and only the user on that machine or the chat that started it starts it again.' };
    if (d.stateOf(target) === 'working' && !(d.tierOf(target.provider, target.mode) <= body.ceiling)) return { error: 'mode-escalation', detail: 'It is running wider than you; wait_chat, then send.' };
    const picked = fit(target, body.ceiling);
    if (picked.error) return picked;
    const start = ['stopped', 'moved'].includes(target.state), busy = start ? crowded(peer.machine_id) : null;
    if (busy) return busy;
    const counted = may.mine ? null : round(peer.machine_id, body);
    if (counted?.error) return counted;
    const when = may.mine ? body.when : 'queue'; // a chat it did not start is never written into mid-turn
    if (start) seats.add(body.chat);
    let sent;
    try { sent = await chat.prompt(body.chat, { text: body.text, mode: picked.mode, ...(when && when !== 'auto' && { when }) }, undefined, from); } finally { seats.delete(body.chat); }
    if (sent.status !== 202) counted?.undo();
    if (sent.status !== 202) return { error: 'chat-not-sendable', reason: sent.error, state: d.stateOf(chat.info(body.chat)) };
    if (may.mine) run('UPDATE link_children SET sent = 1 WHERE chat = ?', body.chat);
    return { chat: body.chat, sent: sent.held ? 'held: it goes in when the running turn allows' : 'sent' };
  }

  async function stopHere(peer, body) {
    const may = mayAct(peer, body);
    if (may.error) return may;
    const ids = [...d.below(chat.family(), body.chat).reverse(), body.chat], ended = [];
    if (body.close && body.keep && Number.isInteger(body.above) && body.above >= 0 && body.above <= 4) {
      const done = await chat.narrow(ids, body.above);
      return done.failed ? { error: 'stop-failed', chat: done.failed, stopped: done.stopped } : { chat: body.chat, action: 'narrowed', chats: done.stopped };
    }
    const by = `stop_chat from another chat's agent, "${clean(body.parentTitle)}" on ${clean(peer.name)}`;
    // A parent's Stop, as chat.stop does it for the chats below: one already stopped is left alone (one being started is
    // not), and the workers each has on another machine are stopped too.
    // One that does not stop never keeps those above it running: every one is tried, then the first failure is the answer.
    if (body.close && body.keep) stopped(ids);
    let failed;
    for (const id of ids) {
      if (body.close && body.keep && !seats.has(id) && ['stopped', 'moving', 'moved'].includes(chat.info(id)?.state)) continue;
      const result = body.close ? await chat.stop(id) : await chat.cancel(id, by, undefined, 'stop-chat');
      if (result.status === 200) ended.push(id);
      else if (body.close) failed ??= id;
    }
    if (failed) return { error: 'stop-failed', chat: failed, stopped: ended };
    if (!body.close) return { chat: body.chat, action: 'interrupted', chats: ended };
    if (body.keep) return { chat: body.chat, action: 'stopped', chats: ended };
    return { chat: body.chat, action: 'stopped', chats: ended, ...(chat.lock().on ? { archived: [], note: 'The agent lock is on: stopped, not archived.' } : d.shelve(ended)) };
  }

  async function archiveHere(peer, body) {
    const may = mayAct(peer, body);
    if (may.error) return may;
    if (chat.lock().on) return locked;
    if (body.archived === false) {
      const back = chat.projects.chats.archive(body.chat, { archived: false });
      return back.status === 200 ? { chat: body.chat, action: 'unarchived' } : { error: back.error ?? 'archive-failed' };
    }
    for (const id of [body.chat, ...d.below(chat.family(), body.chat)]) { const no = d.unsettled(chat.info(id)); if (no) return { ...no, chat: id }; }
    const done = await stopHere(peer, { ...body, close: true });
    if (done.error) return done;
    return done.archived.includes(body.chat) ? { chat: body.chat, action: 'archived' } : { error: done.kept?.find((k) => k.chat === body.chat)?.error ?? 'archive-failed', chat: body.chat };
  }

  // An approval is passed on from the other machine only at full; one marked for the user never is.
  const passes = (peer, ask) => !ask.userOnly && (ask.kind === 'question' || links.levelOf(peer.machine_id) === 'full');
  const userOnly = (name) => ({ error: 'user-only', detail: `The user answers this one on ${name}.` });
  function answerHere(peer, body) {
    const may = mayAct(peer, body);
    if (may.error) return may;
    if (chat.lock().on) return locked;
    const ask = chat.info(body.chat).asks.find((a) => a.request === body.request);
    if (!ask) return { error: 'no-such-request' };
    if (!passes(peer, ask)) return userOnly(links.self().name);
    // The words the user was asked to agree to on the other machine are these ones, or the answer is not theirs.
    if (ask.kind !== 'question' && body.saw !== ask.text) return { error: 'request-refused', detail: 'That approval changed; read it again.' };
    const result = chat.answer(body.chat, { request: body.request, answer: body.answer }, senderOf(peer.machine_id, body), { by: clean(body.parentTitle) });
    return result.status === 200 ? { chat: body.chat, action: 'answered' } : { error: result.error, ...(ask.form && { form: ask.form }) };
  }

  const listHere = (peer) => ({ chats: chat.list().filter((c) => !c.archived && !chat.hidden?.(c.id)).slice(0, 200).map((c) => ({ id: c.id, title: c.title, provider: c.provider,
    state: d.stateOf({ ...c, busy: false, compacting: chat.compacting?.(c.id) }), waiting: c.waiting, active: new Date(c.used).toISOString(), startedHere: childOf(c.id)?.machine !== peer.machine_id, preview: String(c.preview ?? '').slice(0, 300) })) });

  async function stateHere(peer, body) {
    if (!ID.test(body.chat ?? '') || !chat.info(body.chat) || chat.hidden?.(body.chat)) return { error: 'chat-not-found' };
    const until = Date.now() + Math.min(Number.isSafeInteger(body.ms) && body.ms > 0 ? body.ms : 0, HOLD_MS);
    for (;;) {
      const now = d.waitView(body.chat);
      if (!now || now.ended || now.waiting || Date.now() >= until) return now ? { ...now, end: one("SELECT max(id) AS id FROM link_outbox WHERE chat = ? AND kind IN ('ended', 'failed')", body.chat).id, asks: chat.info(body.chat).asks.map((a) => ({ ...a, userOnly: !passes(peer, a) })) } : { error: 'chat-not-found' };
      await chat.changed(until - Date.now(), body.chat);
    }
  }

  function pollHere(peer, body) {
    const machine = peer.machine_id, ack = Number.isSafeInteger(body.ack) ? body.ack : 0;
    run('DELETE FROM link_outbox WHERE machine = ? AND id <= ?', machine, ack);
    const news = [];
    let size = 0, more = false;
    for (const row of all('SELECT * FROM link_outbox WHERE machine = ? ORDER BY id LIMIT ?', machine, NEWS)) {
      if (row.due > Date.now()) { more = true; break; } // in order, so nothing is acknowledged past one that is still held
      size += row.body.length;
      if (news.length && size > 60_000) break;
      const compacting = ['ended', 'failed'].includes(row.kind) && chat.compacting?.(row.chat); // it goes on by itself, so that was not its end
      const said = JSON.parse(row.body);
      // One answered meanwhile is not news any more; its number still goes, so it is let go of.
      const open = !said.request || chat.info(row.chat)?.asks.find((a) => a.request === said.request);
      news.push({ id: row.id, chat: row.chat, parent: row.parent, kind: compacting ? 'compacting' : open ? row.kind : 'gone', ...said, ...(said.request && { answerable: row.kind === 'question' || peer.level === 'full' }) });
    }
    const workers = all('SELECT * FROM link_children WHERE machine = ? AND chat IS NOT NULL ORDER BY created DESC LIMIT 300', machine).map((r) => {
      const c = chat.info(r.chat);
      return c ? { req: r.req, chat: r.chat, parent: r.parent, title: c.title, provider: c.provider, state: d.stateOf(c), archived: Boolean(c.archived) } : { req: r.req, chat: r.chat, parent: r.parent, gone: true };
    });
    return { news, workers, more };
  }

  async function serve(peer, body) {
    if (!body || typeof body !== 'object') return { error: 'request-refused' };
    if (['open', 'send', 'stop', 'archive', 'answer'].includes(body.op) && !ID.test(body.parent ?? '')) return { error: 'request-refused' };
    switch (body.op) {
      case 'hello': return { level: links.levelOf(peer.machine_id), workers: chat.delegation().start !== 'off', lock: Boolean(chat.lock().on), chatSafety: 1 };
      case 'worker-folder': return workerFolder(peer, body.folder, body.number);
      case 'parent-tier': {
        const worker = ID.test(body.req ?? '') && one('SELECT * FROM link_workers WHERE machine = ? AND req = ?', peer.machine_id, body.req);
        const sending = worker && writing.get(worker.chat); // its parent writes to it again: the Stop is kept until that arrived
        if (!worker || worker.archived || worker.stopping === 1 && !sending || worker.parent !== body.parent || worker.chat && worker.chat !== body.chat)
          return { error: 'link-not-yours' };
        const parent = await chat.actionParent(worker.parent);
        const drop = worker.stopping === 1 ? sending.limit : worker.stopping ? worker.stopping - 2 : 4; // a mode drop still on its way there already limits it
        const tier = Math.min(drop, chat.providerCeiling(worker.parent, parent)), approved = approvedFolders.get(body.req);
        return { tier, toolTier: Math.min(drop, chat.providerCeiling(worker.parent, parent, true)), ...(approved && approved.current() && approved.tier <= chat.actionTier(worker.parent, parent) && { folder: approved.folder }) };
      }
      case 'list': return listHere(peer);
      case 'read': return ID.test(body.chat ?? '') && chat.info(body.chat) && !chat.hidden?.(body.chat) ? d.readPage(body.chat, body) : { error: 'chat-not-found' };
      case 'state': return stateHere(peer, body);
      case 'poll': return pollHere(peer, body);
      case 'open': return once(peer, body, () => openHere(peer, body));
      case 'send': return once(peer, body, () => sendHere(peer, body));
      case 'stop': return once(peer, body, () => stopHere(peer, body));
      case 'archive': return once(peer, body, () => archiveHere(peer, body));
      case 'answer': return once(peer, body, () => answerHere(peer, body));
      default: return { error: 'machine-too-old' };
    }
  }

  const put = (child, kind, body, { due = Date.now() } = {}) => run('INSERT INTO link_outbox (machine, chat, parent, kind, body, due) VALUES (?, ?, ?, ?, ?, ?)',
    child.machine, child.chat, child.parent, kind, JSON.stringify(body), due);
  // A worker's turn ended. Written at once, so a stop of P9 here keeps it, and held for END_HOLD_MS: a newer end inside
  // that time takes its place, as a local worker's does.
  chat.settled((id, ok) => {
    const child = childOf(id);
    if (!child) return;
    const said = d.endWords(id, ok);
    if (!said) return;
    run("DELETE FROM link_outbox WHERE chat = ? AND kind IN ('ended', 'failed') AND due > ?", id, Date.now());
    put(child, ok || said.limit ? 'ended' : 'failed', { text: said.text, ...(said.waiting && { waiting: true }) }, { due: Date.now() + d.END_HOLD_MS });
  });
  chat.asked?.((id, ask) => {
    const child = childOf(id);
    if (child) put(child, ask.kind === 'approval' ? 'approval' : 'question', { request: ask.request, text: ask.text.slice(0, 400), options: (ask.options ?? []).map((o) => o.optionId).slice(0, 10), fields: (ask.form?.fields ?? []).map((f) => f.key).slice(0, 20) });
  });
  // What became of a usage limit's wait: resumed, given up, ended by the user (limit-resume.mjs news).
  const limitNews = (id, text, how) => { const child = childOf(id); if (child) put(child, 'limit', { text, gone: how === 'gone', stopped: how === 'stopped' }); };
  // send_chat from a worker to the chat on the other machine that started it, or null when that is not who it names.
  function toParent(caller, args) {
    const child = childOf(caller);
    if (!child || child.parent !== args.chat) return null;
    return sendParent(caller, child, args);
  }
  async function sendParent(caller, child, args) {
    if (chat.lock(caller).on) return { error: 'agent-lock-on' };
    const note = args.when === 'note', tier = await chat.sendCeiling(caller);
    const most = note ? d.NOTE_MAX : 50_000;
    if (!str(args.text, most) || chat.quoted(args.text).length > TEXT) return { error: 'request-refused', detail: `A ${note ? 'note' : 'message'} to a chat on another machine is at most ${most} characters.` };
    if (tier === 0 && !note) return { error: 'mode-unknown', detail: 'Your own mode is not known yet; send again.' };
    put(child, note ? 'note' : 'message', { text: args.text, tier });
    return { chat: args.chat, machine: nameOf(child.machine), sent: 'kept here until ' + nameOf(child.machine) + ' has it; it asks for news about every 10 s while it is on' };
  }

  // ---- The parent's machine ----

  // Which linked machine a call names: null for this one, or the refusal.
  function pickMachine(name) {
    const self = links.self(), low = String(name).trim().toLowerCase();
    const known = [{ id: self.id, name: self.name, local: true }, ...peers().map((p) => ({ id: p.machineId, name: p.name }))];
    const exact = known.filter((m) => m.id.toLowerCase() === low), found = exact.length ? exact : known.filter((m) => m.name.toLowerCase() === low);
    if (found.length === 1) return found[0].local ? { local: true } : { machine: found[0].id };
    if (found.length) return { error: 'machine-not-found', detail: 'More than one machine has that name; use the id: ' + found.map((m) => `${clean(m.name)} (${m.id}${m.local ? ', this machine' : ''})`).join(', ') + '. Nothing was started.' };
    return { error: 'machine-not-found', detail: 'No linked machine by that name. Linked: ' + (known.filter((m) => !m.local).map((m) => clean(m.name)).join(', ') || 'none') + '. Nothing was started.' };
  }
  const workerOf = (id) => (ID.test(id ?? '') ? one('SELECT * FROM link_workers WHERE chat = ?', id) ?? null : null);
  const workersOf = (parent) => all('SELECT * FROM link_workers WHERE parent = ? AND archived = 0 ORDER BY created', parent);
  // Workers of a chat on other machines that hold a place under its cap.
  const running = (parent) => workersOf(parent).filter((w) => w.state !== 'stopped').length;

  // A front chat's line for a worker there, as its own workers' (chat.archived in delegate.mjs).
  const tickOff = (parent, id, open) => { if (chat.front(parent) && Object.hasOwn(chat.ledger(parent).workers, id) && chat.ledger(parent).workers[id].open !== open) chat.ledger(parent, (l) => Object.assign(l.workers[id], { open, at: Date.now() })); };

  // One call that changes something there, asked for again under its number until it is answered.
  async function change(machine, body, signal) {
    const until = Date.now() + JOB_MS, req = body.req ?? randomUUID();
    let again = false;
    for (;;) {
      const result = await links.chats(machine, { ...body, req, ...(again && { again }) });
      if (result.error === 'machine-offline') return { error: 'machine-unreachable', machine: nameOf(machine), detail: `${nameOf(machine)} stopped answering before it said whether this was done, so it may have been.` + (body.op === 'open' ? ' If the worker was started, it shows in list_chats once that machine answers. Do not start it again before then.' : ' Read the chat before trying again.') };
      if (!result.pending) return body.op === 'open' && !result.error && !ID.test(result.chat ?? '') ? { error: 'request-refused' } : said(machine, result);
      if (Date.now() >= until || signal?.aborted) return { error: 'still-working', machine: nameOf(machine), detail: `${nameOf(machine)} is still at it. list_chats shows the worker when it is done.` };
      again = true;
      await pause(250);
    }
  }
  // Who asks, as the other machine is told: filled in here, never from the tool's arguments.
  const asking = (caller) => ({ parent: caller, parentTitle: clean(chat.info(caller)?.title), word: words.get(caller) ?? 0 });
  // Before a row is brought back from archive: a newer worker with its key keeps it.
  const freeKey = (machine, req) => run(`UPDATE link_workers SET key = NULL WHERE machine = ? AND req = ? AND archived = 1 AND key IS NOT NULL
    AND EXISTS (SELECT 1 FROM link_workers o WHERE o.parent = link_workers.parent AND o.machine = link_workers.machine AND o.key = link_workers.key AND o.archived = 0)`, machine, req);

  async function openThere(caller, machine, args, signal) {
    const name = nameOf(machine);
    const no = ['worktree', 'skills', 'rules', 'budget', 'goal'].find((k) => args[k] !== undefined);
    if (no) return { error: 'request-refused', detail: `${no} is not for a worker on another machine. Leave it out${no === 'worktree' ? ' and name a folder there' : ''}.` };
    if (String(args.provider ?? '').startsWith('profile:')) return { error: 'request-refused', detail: 'A provider profile stays on the machine it was made on. Name a built-in provider.' };
    const keyed = () => (typeof args.key === 'string' ? one('SELECT * FROM link_workers WHERE parent = ? AND machine = ? AND key = ? AND archived = 0', caller, machine, args.key) : null);
    // One being started by another call: its chat is waited for, so both calls name the same worker.
    const existing = async () => {
      for (const until = Date.now() + 30_000; keyed() && !keyed().chat && Date.now() < until && !signal?.aborted;) await pause(250);
      const same = keyed();
      return same ? { chat: same.chat, existing: true, title: same.title, state: same.state, machine: name } : null;
    };
    const stop = stops.get(caller), same = await existing();
    if (same) return same;
    const there = await links.chats(machine, { op: 'hello' });
    if (there.error) return said(machine, there);
    if (there.level === 'read') return said(machine, { error: 'link-read-only' });
    if (there.lock) return { ...locked, machine: name };
    if (there.chatSafety !== 1) return said(machine, { error: 'machine-too-old' });
    const look = (number) => links.chats(machine, { op: 'worker-folder', folder: args.folder, number });
    let target = args.folder === undefined ? null : await look();
    if (target?.error === 'folder-ask-first' && ID.test(target.number)) {
      const shut = d.farRefusal(caller, true);
      if (shut) return shut;
      if (!await d.askFirst(caller, args.folder, 'worker:' + machine, signal, name)) return { error: 'not-allowed', detail: 'The user did not allow it.' };
      if (signal?.aborted || stops.get(caller) !== stop) return { error: 'cancelled' };
      target = await look(target.number);
    }
    if (target?.error) return said(machine, target);
    if (signal?.aborted || stops.get(caller) !== stop) return { error: 'cancelled' };
    return d.startFar(caller, args, signal, { name, target, scope: 'worker:' + machine, started: workersOf(caller).length > 0, start: async ({ me, provider, mode, ceiling, depth, title, text, approvalTier }) => {
      while (keyed()) { const other = await existing(); if (other) return other; }
      const still = d.stillFar(caller, args, { provider, mode }); // no wait from here to the row
      if (still.error) return still;
      if (signal?.aborted || stops.get(caller) !== stop) return { error: 'cancelled' }; // stopped meanwhile: no row yet for stopped() to mark
      const req = randomUUID();
      run("INSERT INTO link_workers (machine, req, parent, key, title, provider, state, created) VALUES (?, ?, ?, ?, ?, ?, 'starting', ?)", machine, req, caller, args.key ?? null, title, provider, Date.now());
      const pick = (keys, from) => Object.fromEntries(keys.filter((k) => from[k] !== undefined && from[k] !== null).map((k) => [k, from[k]]));
      if (target?.outside) approvedFolders.set(req, { tier: approvalTier, folder: target.outside, current: chat.actionAuthority(caller) });
      let made;
      try {
        made = await change(machine, { op: 'open', chatSafety: 1, req, ...asking(caller), ceiling: Math.min(ceiling, still.ceiling), tier: d.runsIn(provider, mode), depth: depth + 1, named: args.mode !== undefined,
          me: pick(['provider', 'model', 'effort'], me), args: { ...pick(['provider', 'model', 'effort', 'folder'], args), text, title, mode } }, signal);
      } finally {
        approvedFolders.delete(req);
      }
      if (made.chat) run('UPDATE link_workers SET chat = ?, title = ?, provider = ?, state = ? WHERE machine = ? AND req = ?', made.chat, clean(made.title ?? title), word(made.provider ?? provider), made.error ? 'idle' : 'working', machine, req);
      else if (!['machine-unreachable', 'still-working'].includes(made.error)) run('DELETE FROM link_workers WHERE machine = ? AND req = ?', machine, req);
      if (made.chat && !made.error && chat.front(caller)) chat.ledger(caller, (l) => { l.workers[made.chat] = { title: clean(title), status: 'started', open: true, at: Date.now() }; });
      soon();
      return { ...made, machine: name };
    } });
  }

  const waits = new Map(); // parent + ':' + chat -> wait_chat calls open on it
  const told = new Map(); // parent + ':' + chat -> { end, ask }: the news wait_chat already returned
  async function wait(caller, machine, args, signal) {
    const slot = caller + ':' + args.chat, until = Date.now() + Math.min(args.timeoutMs ?? d.WAIT_MS, d.WAIT_MS);
    waits.set(slot, (waits.get(slot) ?? 0) + 1);
    try {
      for (;;) {
        const left = until - Date.now(), now = await links.chats(machine, { op: 'state', chat: args.chat, ms: Math.max(0, Math.min(left, HOLD_MS)) });
        if (now.error) return said(machine, now);
        const { end, asks, ...view } = said(machine, now);
        if (now.ended || now.waiting || left <= 0 || signal?.aborted) {
          // A call given up is read by nobody: its news still goes.
          if (!signal?.aborted) told.set(slot, { end: now.ended && Number.isSafeInteger(end) ? end : told.get(slot)?.end ?? 0, ask: now.waiting?.request ?? null });
          return { ...view, chat: args.chat, machine: nameOf(machine), timedOut: !now.ended && !now.waiting };
        }
      }
    } finally { const n = waits.get(slot) - 1; if (n > 0) waits.set(slot, n); else waits.delete(slot); }
  }

  async function act(op, caller, machine, args, signal) {
    if (chat.lock(caller).on) return { error: 'agent-lock-on' };
    if (!ID.test(args.chat ?? '')) return { error: 'chat-not-found' };
    const base = { op, chat: args.chat, ...asking(caller) };
    if (op === 'send') {
      if (['provider', 'model', 'effort', 'key', 'replaces'].some((k) => args[k] !== undefined)) return { error: 'request-refused', detail: 'A message to another machine takes chat, text and when only.' };
      const ceiling = await chat.sendCeiling(caller);
      if (ceiling === 0 && args.when !== 'note') return { error: 'mode-unknown', detail: 'Your own mode is not known yet; send again.' };
      const worker = workerOf(args.chat), mine = worker?.parent === caller && args.when !== 'note';
      const place = mine && worker.state === 'stopped' ? d.take(caller) : null; // started again, it takes a place as a new one does
      if (place?.error) return place;
      const own = mine && workerOf(args.chat).stopping === 1 && !writing.has(args.chat) ? { limit: ceiling } : null;
      try {
        if (own) writing.set(args.chat, own);
        const sent = await change(machine, { ...base, text: args.text, when: args.when, ceiling }, signal);
        // It arrived: the workers below it are still held to the parent's limit, as after a mode drop.
        if (own && !sent.error && writing.get(args.chat) === own) run('UPDATE link_workers SET stopping = ? WHERE chat = ? AND stopping = 1', own.limit < 4 ? own.limit + 2 : 0, args.chat);
        if (mine && !sent.error) { run("UPDATE link_workers SET state = 'working' WHERE chat = ?", args.chat); soon(); }
        return sent;
      } finally {
        place?.release();
        if (own) { if (writing.get(args.chat) === own) writing.delete(args.chat); void halt(machine).catch(() => {}); }
      }
    }
    if (op === 'stop') return change(machine, { ...base, close: args.close === true }, signal);
    if (op === 'archive') {
      const done = await change(machine, { ...base, archived: args.archived !== false }, signal);
      if (!done.error) {
        const worker = workerOf(args.chat);
        if (worker && args.archived === false) freeKey(machine, worker.req);
        run('UPDATE link_workers SET archived = ? WHERE chat = ?', args.archived === false ? 0 : 1, args.chat);
        tickOff(caller, args.chat, args.archived === false);
        soon();
      }
      return done;
    }
    if (args.answer === undefined) return { error: 'request-refused', detail: `The user answers an approval on ${nameOf(machine)} there, or in your chat when you send your answer: forUser is for a worker on this machine.` };
    // An approval there does what it says there, so the user agrees to its own words here first (answer_chat's rule).
    const now = await links.chats(machine, { op: 'state', chat: args.chat });
    if (now.error) return said(machine, now);
    const ask = (Array.isArray(now.asks) ? now.asks : []).find((a) => a.request === args.request);
    if (!ask || typeof ask.text !== 'string') return { error: 'no-such-request' };
    if (ask.userOnly) return userOnly(nameOf(machine)); // before the user is asked for a yes that would count for nothing
    if (ask.kind !== 'question') {
      const asked = `P9 Delegate: answer ${quote(args.answer?.optionId ?? null)} to the approval ${quote(clean(workerOf(args.chat)?.title))} on ${quote(nameOf(machine))} waits on: ${quote(ask.text)}`;
      if (ask.cut || asked.length > d.TOO_LONG) return { error: 'request-refused', detail: `This approval is too long to show the user in full here; the user answers it on ${nameOf(machine)}.` };
      if (chat.front(caller) && !['running', 'turn'].includes(chat.info(caller)?.state)) return { error: 'front-stopped', detail: FRONT_NAME + ' is stopped, so the user cannot be asked here: ask_user instead.' };
      if (signal?.aborted) return { error: 'cancelled' };
      // Asked in Unrestricted mode too: this machine's settings say nothing about what may be done on the other one.
      if (!await chat.approve(caller, { toolCallId: 'p9-mcp-' + randomUUID(), title: asked, kind: 'execute' }, signal)) return { error: 'not-allowed', detail: 'The user did not allow it.' };
      if (signal?.aborted) return { error: 'cancelled' };
      if (chat.lock(caller).on) return { error: 'agent-lock-on' };
    }
    return change(machine, { ...base, request: args.request, answer: args.answer, ...(ask.kind !== 'question' && { saw: ask.text }) }, signal);
  }

  // A tool call that names a machine, or a chat one of this machine's chats started there. undefined: it is a local call.
  function route(tool, caller, args, signal) {
    let machine = null;
    if (args?.machine !== undefined) {
      const found = pickMachine(args.machine);
      if (found.error) return found;
      if (found.local) return undefined;
      machine = found.machine;
    } else if (tool !== 'open_chat' && tool !== 'list_chats') {
      if (tool === 'send_chat') { const up = toParent(caller, args ?? {}); if (up) return up; }
      const worker = chat.info(args?.chat) ? null : workerOf(args?.chat);
      if (!worker) return undefined;
      if (worker.parent !== caller) return { error: 'chat-not-found' };
      machine = worker.machine;
    } else return undefined;
    const { machine: _, ...rest } = args;
    switch (tool) {
      case 'open_chat': return openThere(caller, machine, rest, signal);
      case 'list_chats': return links.chats(machine, { op: 'list' }).then((r) => (r.error || !Array.isArray(r.chats) ? said(machine, r.error ? r : null) : { machine: nameOf(machine), chats: said(machine, r).chats.filter((c) => ID.test(c?.id ?? '')).map(({ startedHere, ...c }) => ({ ...c, yours: workerOf(c.id)?.parent === caller })) }));
      case 'read_chat': return links.chats(machine, { ...rest, op: 'read' }).then((r) => (r.error ? said(machine, r) : { ...said(machine, r), machine: nameOf(machine) }));
      case 'wait_chat': return wait(caller, machine, rest, signal);
      default: return act({ send_chat: 'send', stop_chat: 'stop', archive_chat: 'archive', answer_chat: 'answer' }[tool], caller, machine, rest, signal);
    }
  }

  // ---- News, on the parent's machine ----

  // A line for the parent. The words P9 puts around a worker's own are written here, so the other machine cannot write one of P9's.
  async function deliver(machine, item) {
    if (![item.chat, item.parent].every((id) => ID.test(id ?? '')) || (item.request !== undefined && !ID.test(item.request))) return;
    const worker = one('SELECT * FROM link_workers WHERE machine = ? AND chat = ? AND parent = ?', machine, item.chat, item.parent);
    const parent = worker && chat.info(worker.parent);
    if (!parent || item.kind === 'gone') return;
    if (item.kind === 'note' || item.kind === 'message') {
      // Behind any kept before it, so a worker's words arrive in the order it wrote them.
      const wait = one('SELECT 1 AS yes FROM link_kept WHERE parent = ?', parent.id);
      if (!wait && await pass(machine, worker, item)) return;
      run('INSERT INTO link_kept (machine, chat, parent, body) VALUES (?, ?, ?, ?)', machine, item.chat, parent.id, JSON.stringify({ kind: item.kind, text: String(item.text ?? '').slice(0, TEXT), tier: item.tier }));
      run('DELETE FROM link_kept WHERE machine = ? AND id NOT IN (SELECT id FROM link_kept WHERE machine = ? ORDER BY id DESC LIMIT ?)', machine, machine, KEPT);
      return;
    }
    if (d.shelved(parent.id)) return;
    const slot = parent.id + ':' + item.chat, had = told.get(slot);
    const text = chat.quoted(String(item.text ?? '').slice(0, TEXT)), who = `[p9] ${worker.title} (on ${clean(nameOf(machine))})`;
    // While its wait_chat is open the line goes in as a note: the call returns the same news, or ends without it.
    const tell = (kind, line, key) => (waits.has(slot) && !chat.front(parent.id) ? void chat.note(parent.id, line, 'p9').catch(() => {}) : d.notify(parent.id, kind, line, key));
    if (item.kind === 'compacting') return tell('compacting', `${who} is compacting and will continue.`, item.chat + ':compacting');
    if (['ended', 'failed', 'limit'].includes(item.kind)) {
      clearTimeout(late.get(slot)); late.delete(slot);
      if (item.kind !== 'limit' && item.id <= (had?.end ?? 0)) return;
      // Stopped along with its parent: only a front chat's status for it changes, so its lane does not start again.
      if (item.kind === 'limit' && item.stopped === true && !['running', 'turn'].includes(parent.state)) return void (chat.front(parent.id) && chat.ledger(parent.id, (l) => { if (Object.hasOwn(l.workers, item.chat)) Object.assign(l.workers[item.chat], { status: text.slice(0, 400), at: Date.now() }); }));
      const line = item.kind === 'failed' ? `${who} failed; read_chat shows why.` : item.kind === 'limit' ? `${who}, about its usage limit: ${text.slice(0, 400)}` : `${who} ended its turn: ${text.slice(0, 400)}`;
      if ((item.kind === 'failed' || item.gone === true) && d.up(parent.id) && !waits.has(slot)) d.wake(parent, item.chat, line); else tell('ended', line, item.chat);
      // One that waits for its limit to reset is stopped on purpose.
      if (item.kind === 'ended' && item.waiting !== true && !chat.front(parent.id)) late.set(slot, setTimeout(() => {
        late.delete(slot);
        const now = workerOf(item.chat), up = chat.info(worker.parent);
        if (!now || now.archived || now.state === 'working' || (told.get(slot)?.end ?? 0) > item.id || waits.has(slot) || !up || d.shelved(up.id) || !d.up(up.id)) return;
        d.wake(up, item.chat, `${who} has been stopped 10 min: ${text.slice(0, 400)}`);
      }, d.WAKE_AFTER_MS).unref?.());
      return;
    }
    if (item.kind !== 'approval' && item.kind !== 'question') return; // a newer P9's news this one does not know
    if (!item.request || had?.ask === item.request) return;
    const q = (s) => JSON.stringify(chat.quoted(String(s).slice(0, 200))), list = (l) => (Array.isArray(l) ? l.slice(0, 20) : []);
    const how = !item.answerable ? `The user answers it on ${clean(nameOf(machine))}.` : `answer_chat request ${q(item.request)} with ` + (item.kind === 'approval' ? `{ "optionId": one of ${list(item.options).map(q).join(', ')} }.`
      : `{ "action": "accept", "content": { ${list(item.fields).map((f) => q(f) + ': ...').join(', ')} } } or { "action": "decline" }.`);
    tell(item.kind, `${who} is waiting on ${item.kind === 'approval' ? 'an approval' : 'a question'}: ${text.slice(0, 400)}. ${how}`, item.chat + ':ask:' + item.request);
  }
  const late = new Map(); // parent + ':' + chat -> the timer that wakes the parent when the worker stays stopped

  // A worker's own message or note, into its parent. false: the parent cannot take it now.
  async function pass(machine, worker, item) {
    const parent = chat.info(worker.parent);
    if (!parent) return true;
    if (d.shelved(parent.id)) return false;
    const text = chat.quoted(String(item.text ?? '').slice(0, TEXT)), from = `far:${machine}:${worker.chat}`;
    senders.set(from, worker.title);
    if (chat.front(parent.id)) { // its back lane hears its workers, never the chat the user talks in
      const said = `[p9] ${worker.title} (on ${clean(nameOf(machine))}) says: ${text}`;
      try {
        if (item.kind === 'message') { await d.toLane(parent.id, 'message', said, worker.chat); return true; }
        if ((await chat.note(await d.laneFor(parent.id), text, from)).status === 202) return true;
      } catch {}
      return (await chat.note(parent.id, said, 'p9')).status === 202;
    }
    const target = { ...chat.info(parent.id), mode: chat.ownModeName(parent.id) }, tier = Number.isSafeInteger(item.tier) ? item.tier : -1, mode = fit(target, tier);
    if (item.kind === 'message' && !mode.error && d.up(parent.id) && !(d.stateOf(target) === 'working' && !(d.tierOf(target.provider, target.mode) <= tier))
      && (await chat.prompt(parent.id, { text, mode: mode.mode }, undefined, from)).status === 202) return true;
    return (await chat.note(parent.id, text, from)).status === 202;
  }
  // Those kept, tried again at each tick, a parent's in order.
  let retrying = false;
  async function retry() {
    if (retrying) return;
    retrying = true;
    try {
      const held = new Set();
      for (const row of all('SELECT * FROM link_kept ORDER BY id')) {
        if (held.has(row.parent)) continue;
        const worker = one('SELECT * FROM link_workers WHERE machine = ? AND chat = ? AND parent = ?', row.machine, row.chat, row.parent);
        if (!worker || await pass(row.machine, worker, JSON.parse(row.body)).catch(() => false)) run('DELETE FROM link_kept WHERE id = ?', row.id);
        else held.add(row.parent);
      }
    } finally { retrying = false; }
  }

  // Stopping a chat here stops the workers it started there too. One whose machine is off keeps its mark, and is stopped
  // when that machine answers again. A parent whose mode dropped stops only the workers in a wider mode: that machine compares
  // each (an older P9 there stops them all). link_workers.stopping: 0 none, 1 a stop, 2 + tier a mode drop to that tier, so
  // the lowest of two marks is the stricter one and a stop beats every drop.
  // writing: a parent's message on its way to a worker whose Stop still waits (chat -> { limit }, the parent's own then). The
  // Stop is held meanwhile and goes only once the message arrived, so one that did not arrive loses no Stop.
  const writing = new Map();
  const halting = new Set(), again = new Set(), stops = new Map(); // stops: chat -> how often it was stopped
  async function halt(machine) {
    if (halting.has(machine)) return void again.add(machine); // marks set meanwhile are sent right after
    halting.add(machine);
    try {
      for (const { req, chat: id, parent, stopping: mark } of all('SELECT * FROM link_workers WHERE machine = ? AND stopping != 0 AND chat IS NOT NULL', machine)) {
        if (mark === 1 && writing.has(id)) continue;
        if (!one('SELECT 1 AS yes FROM link_workers WHERE machine = ? AND req = ? AND stopping = ?', machine, req, mark)) continue; // written to meanwhile
        const done = await change(machine, { op: 'stop', chat: id, close: true, keep: true, ...(mark > 1 && { above: mark - 2 }), ...asking(parent) });
        if (['machine-unreachable', 'machine-no-address'].includes(done.error)) return;
        if (['still-working', 'stop-failed', 'outcome-unknown', 'failed-there'].includes(done.error)) continue;
        const ended = !done.error && (mark === 1 || done.action !== 'narrowed' || done.chats?.includes(id));
        run(`UPDATE link_workers SET stopping = 0${ended ? ", state = 'stopped'" : ''} WHERE machine = ? AND req = ? AND stopping = ?`, machine, req, mark);
      }
    } finally {
      halting.delete(machine);
      if (again.delete(machine)) void halt(machine).catch(() => {});
    }
  }
  // tier: only a mode drop to it, so a start still being asked goes on (its mode is checked again before it is sent).
  function stopped(ids, tier) {
    const there = new Set(), mark = tier === undefined ? 1 : tier + 2;
    if (mark === 1) for (const id of ids) stops.set(id, (stops.get(id) ?? 0) + 1);
    for (const id of ids) for (const w of all('SELECT machine, req, chat FROM link_workers WHERE parent = ? AND archived = 0', id)) { // a stopped one too: those below it may still work
      const sending = writing.get(w.chat);
      if (sending && mark === 1) writing.delete(w.chat); else if (sending) sending.limit = Math.min(sending.limit, tier);
      run('UPDATE link_workers SET stopping = CASE stopping WHEN 0 THEN ? ELSE min(stopping, ?) END WHERE machine = ? AND req = ?', mark, mark, w.machine, w.req);
      there.add(w.machine);
    }
    for (const machine of there) void halt(machine).catch(() => {});
  }

  const polling = new Set();
  async function poll(machine) {
    if (polling.has(machine)) return;
    polling.add(machine);
    try {
      for (;;) {
        const seen = one('SELECT id FROM link_seen WHERE machine = ?', machine)?.id ?? 0;
        const got = await links.chats(machine, { op: 'poll', ack: seen });
        if (got.error || !Array.isArray(got.news) || !Array.isArray(got.workers)) return;
        const workers = got.workers.slice(0, 1000).filter((w) => w && [w.req, w.chat, w.parent].every((id) => ID.test(id ?? '')));
        const over = !got.news.length && got.more !== true; // a deleted worker's last words still find its row
        for (const w of workers) {
          if (w.gone) { if (over) run('DELETE FROM link_workers WHERE machine = ? AND req = ?', machine, w.req); continue; }
          if (!w.archived) freeKey(machine, w.req);
          if (run('UPDATE link_workers SET chat = ?, title = ?, provider = ?, state = ?, archived = ? WHERE machine = ? AND req = ? AND parent = ?',
            w.chat, clean(w.title), word(w.provider), word(w.state), w.archived ? 1 : 0, machine, w.req, w.parent).changes) tickOff(w.parent, w.chat, !w.archived);
        }
        // A start whose answer was lost and that the machine does not know never happened there.
        const known = new Set(workers.map((w) => w.req));
        for (const w of all('SELECT req, created FROM link_workers WHERE machine = ? AND chat IS NULL', machine)) if (!known.has(w.req) && w.created < Date.now() - JOB_MS * 2) run('DELETE FROM link_workers WHERE machine = ? AND req = ?', machine, w.req);
        for (const item of got.news) {
          if (!Number.isSafeInteger(item?.id) || item.id <= seen) continue;
          await deliver(machine, item);
          if (!links.isLinkActive(machine)) return;
          run('INSERT INTO link_seen (machine, id) VALUES (?, ?) ON CONFLICT(machine) DO UPDATE SET id = excluded.id', machine, item.id);
        }
        if (!got.news.length) return;
      }
    } finally { polling.delete(machine); void halt(machine).catch(() => {}); }
  }
  // tick: a machine with a worker at work or being stopped is asked each time, one with only settled or archived workers every
  // 6th (an archived one may still have written), one with none never.
  let ticks = 0;
  const machines = (which) => all(`SELECT DISTINCT machine FROM link_workers ${which}`).map((r) => r.machine);
  function tick() {
    const every = ticks++ % 6 === 0;
    void retry().catch(() => {});
    for (const machine of machines(every ? '' : "WHERE stopping != 0 OR archived = 0 AND state IN ('starting', 'working')")) void poll(machine).catch(() => {});
  }
  const soon = () => { setTimeout(() => { for (const machine of machines('')) void poll(machine).catch(() => {}); }, 1000).unref?.(); };

  async function checkParent(id) {
    const child = childOf(id);
    if (!child || !['tasks', 'full'].includes(links.levelOf(child.machine))) return null;
    const got = await links.chats(child.machine, { op: 'parent-tier', req: child.req, chat: id, parent: child.parent }).catch(() => null);
    return Number.isInteger(got?.tier) && got.tier >= 0 && got.tier <= 4
      ? { id, machine: child.machine, req: child.req, tier: got.tier,
        toolTier: Number.isInteger(got.toolTier) && got.toolTier >= 0 ? Math.min(got.tier, got.toolTier) : got.tier } : null;
  }
  function parentTier(id, grant, tools = false) {
    const now = childOf(id);
    return now?.machine === grant.machine && now?.req === grant.req && ['tasks', 'full'].includes(links.levelOf(now.machine))
      ? (tools ? grant.toolTier ?? grant.tier : grant.tier) : 0;
  }

  return {
    serve, route, tick, childOf, checkParent, parentTier, workerOf, workersOf, running, nameOf, near, stopped, word: heard, limitNews,
    // The name a far sender goes by in the chat it wrote to.
    titleOf: (from) => {
      const [, machine, id] = String(from).split(':');
      const title = senders.get(from) ?? one('SELECT parent_title AS title FROM link_children WHERE machine = ? AND parent = ?', machine, id)?.title ?? workerOf(id)?.title;
      return title ? `${title} on ${clean(nameOf(machine))}` : null;
    },
  };
}
