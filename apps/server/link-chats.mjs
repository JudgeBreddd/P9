// Child chats on a linked machine (SECURITY.md § Child chats on a linked machine). One daemon plays both sides: serve() is
// what a linked machine's agents may do here, the rest is what this machine's agents ask of a linked one.
//
// Who keeps what. The machine the worker runs on keeps the worker, whose parent is elsewhere (link_children), and the news
// for that parent until the parent's machine has said it has it (link_outbox). The parent's machine keeps which chats its
// own started where (link_workers) and the last piece of news it delivered (link_seen). News is delivered, then its number
// is stored, then the next poll tells the other side: a stop in between delivers again, never loses it.
import { randomUUID } from 'node:crypto';
import { quote } from './macro-tools.mjs';

const ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const HOLD_MS = 8000; // how long one call is held, under the link's 10 s
const JOB_MS = 120_000; // how long a caller waits for a call that changes something
const KEEP_MS = 600_000; // how long a finished call's answer is kept for a caller that missed it
const NEWS = 50; // pieces of news a poll carries
const TEXT = 100_000, NOTE = 8000;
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
      kind TEXT NOT NULL, body TEXT NOT NULL, asked INTEGER, due INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS link_workers (
      machine TEXT NOT NULL, req TEXT NOT NULL, chat TEXT, parent TEXT NOT NULL, key TEXT, title TEXT NOT NULL,
      provider TEXT, state TEXT NOT NULL, asked INTEGER, archived INTEGER NOT NULL DEFAULT 0, created INTEGER NOT NULL,
      PRIMARY KEY (machine, req));
    CREATE TABLE IF NOT EXISTS link_seen (machine TEXT PRIMARY KEY, id INTEGER NOT NULL);`);
  db.exec('DELETE FROM link_children WHERE chat IS NULL'); // P9 stopped between the row and its chat: never started, so its place is free
  const one = (sql, ...args) => db.prepare(sql).get(...args), all = (sql, ...args) => db.prepare(sql).all(...args), run = (sql, ...args) => db.prepare(sql).run(...args);
  const peers = () => links.list().links;
  const nameOf = (machine) => peers().find((p) => p.machineId === machine)?.name ?? 'a machine no longer linked';
  const said = (machine, result) => (result?.error && SAY[result.error] && !result.detail ? { ...result, machine: nameOf(machine), detail: SAY[result.error](nameOf(machine)) } : result);
  const locked = { error: 'agent-lock-on', detail: 'The agent lock is on on that machine.' };

  links.onEnded((machine) => {
    for (const table of ['link_children', 'link_outbox', 'link_workers', 'link_seen']) run(`DELETE FROM ${table} WHERE machine = ?`, machine);
  });

  // ---- The machine the worker runs on ----

  const childOf = (id) => one('SELECT * FROM link_children WHERE chat = ?', id) ?? null;
  const senders = new Map(); // 'far:<machine>:<chat>' -> the title it last gave, for a chat that started nothing here
  const senderOf = (machine, body) => {
    const from = `far:${machine}:${body.parent}`;
    senders.set(from, clean(body.parentTitle));
    return from;
  };
  // A chat's own mode brought down to a tier, or the refusal.
  const fit = (target, ceiling) => {
    const mode = target.mode && d.tierOf(target.provider, target.mode) <= ceiling ? target.mode : d.under(target.provider, ceiling);
    const tier = mode === undefined ? undefined : d.runsIn(target.provider, mode);
    return tier === undefined || tier > ceiling ? { error: 'mode-escalation', detail: 'That machine offers no mode for it that is not wider than yours.' } : { mode };
  };
  const last = (id) => { const info = chat.info(id); return { ...info, mode: info.mode ?? chat.lastMode?.(id) ?? null }; };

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

  async function openHere(peer, body) {
    const machine = peer.machine_id;
    const had = one('SELECT * FROM link_children WHERE machine = ? AND req = ?', machine, body.req);
    if (had) return had.chat && had.sent ? { chat: had.chat, title: chat.info(had.chat)?.title, state: d.stateOf(chat.info(had.chat) ?? { state: 'stopped' }) } : { error: 'chat-not-sendable', ...(had.chat && { chat: had.chat }), detail: 'It was not started.' };
    const { me, args } = body;
    if (!me || typeof me !== 'object' || !args || typeof args !== 'object' || !ID.test(body.parent ?? '') || !str(args.text, TEXT)
      || !Number.isSafeInteger(body.ceiling) || !Number.isSafeInteger(body.depth) || body.depth < 1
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
    const holding = all('SELECT chat FROM link_children WHERE machine = ? AND parent = ?', machine, body.parent).filter((r) => !r.chat || holds(r.chat));
    if (holding.length >= d.MAX_CHILDREN) return { error: 'too-many-chats', detail: `At most ${d.MAX_CHILDREN} running workers per chat.` };
    // The parent's provider, model and effort stand in for a local parent's; its folder and profile mean nothing here.
    const picked = d.pick({ provider: String(me.provider), model: me.model, effort: me.effort, profile: null }, args);
    const full = args.provider !== undefined ? await d.noRoomFor(picked.provider) : null;
    if (full) return { error: 'provider-refused', field: 'provider', detail: full.detail };
    if (args.effort !== undefined && !picked.effortId) return { error: 'effort-unknown', detail: 'That agent\'s effort list is not known yet on that machine; leave effort out.' };
    // The mode the parent's machine picked, held here once more to the parent's own tier by this machine's list of modes.
    let mode = args.mode;
    if (mode === undefined || (!body.named && d.runsIn(picked.provider, mode) === undefined)) mode = d.under(picked.provider, body.ceiling);
    const tier = mode === undefined ? undefined : d.runsIn(picked.provider, mode);
    if (tier === undefined) return { error: 'request-refused', detail: 'mode: that machine does not offer it.' };
    if (tier > body.ceiling) return { error: 'mode-escalation', detail: 'A worker is never wider than you.' };
    const again = gate();
    if (again) return again;
    const title = clean(args.title ?? args.text.trim().split('\n')[0].slice(0, 60)), from = senderOf(machine, body);
    // The row goes first: from here on the parent's machine learns of this worker by its next poll, whatever happens to the answer.
    run('INSERT INTO link_children (machine, req, parent, parent_title, depth, created) VALUES (?, ?, ?, ?, ?, ?)', machine, body.req, body.parent, clean(body.parentTitle), body.depth, Date.now());
    const undo = () => run('DELETE FROM link_children WHERE machine = ? AND req = ?', machine, body.req);
    let made;
    try { made = await chat.create({ provider: picked.provider, title, ...(args.folder !== undefined && { folder: args.folder }) }, undefined, { far: { machine, chat: body.parent } }); } catch (error) { undo(); throw error; }
    if (made.status !== 201) { undo(); return { error: args.folder !== undefined ? 'folder-refused' : made.error ?? 'request-refused' }; }
    if (!run('UPDATE link_children SET chat = ? WHERE machine = ? AND req = ?', made.conversation, machine, body.req).changes) return { error: 'machine-not-linked' }; // unlinked meanwhile: the chat is the user's, never prompted
    chat.startNote(made.conversation, `[P9: you were started by the chat "${clean(body.parentTitle)}" (chat ${body.parent}) on the linked machine ${clean(peer.name)}. send_chat to that chat id reaches it, also when that machine is off: it is kept here until it is back. It reads your reply when your turn ends. Its files are on its machine, not here.]\n\n`);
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
    const target = last(body.chat), from = senderOf(peer.machine_id, body);
    if (d.shelved(body.chat)) return { error: 'chat-archived', detail: 'It is archived. Bring it back first: archive_chat with archived: false.' };
    if (body.when === 'note') {
      const noted = await chat.note(body.chat, body.text.slice(0, NOTE), from);
      return noted.status === 202 ? { chat: body.chat, sent: 'as a note' } : { error: 'chat-not-sendable', reason: noted.error };
    }
    if (!may.mine && ['stopped', 'moved'].includes(target.state)) return { error: 'chat-stopped', detail: 'It is stopped, and only the user on that machine or the chat that started it starts it again.' };
    if (d.stateOf(target) === 'working' && !(d.tierOf(target.provider, target.mode) <= body.ceiling)) return { error: 'mode-escalation', detail: 'It is running wider than you; wait_chat, then send.' };
    const picked = fit(target, body.ceiling);
    if (picked.error) return picked;
    const sent = await chat.prompt(body.chat, { text: body.text, mode: picked.mode, ...(body.when && body.when !== 'auto' && { when: may.mine ? body.when : 'queue' }) }, undefined, from);
    if (sent.status !== 202) return { error: 'chat-not-sendable', reason: sent.error, state: d.stateOf(chat.info(body.chat)) };
    if (may.mine) run('UPDATE link_children SET sent = 1 WHERE chat = ?', body.chat);
    return { chat: body.chat, sent: sent.held ? 'held: it goes in when the running turn allows' : 'sent' };
  }

  async function stopHere(peer, body) {
    const may = mayAct(peer, body);
    if (may.error) return may;
    const ids = [...d.below(chat.family(), body.chat).reverse(), body.chat], stopped = [];
    const by = `stop_chat from another chat's agent, "${clean(body.parentTitle)}" on ${clean(peer.name)}`;
    for (const id of ids) {
      const result = body.close ? await chat.stop(id) : await chat.cancel(id, by, undefined, 'stop-chat');
      if (result.status === 200) stopped.push(id);
      else if (body.close) return { error: 'stop-failed', chat: id, stopped };
    }
    if (!body.close) return { chat: body.chat, action: 'interrupted', chats: stopped };
    return { chat: body.chat, action: 'stopped', chats: stopped, ...(chat.lock().on ? { archived: [], note: 'The agent lock is on: stopped, not archived.' } : d.shelve(stopped)) };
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
    const result = chat.answer(body.chat, { request: body.request, answer: body.answer }, senderOf(peer.machine_id, body));
    return result.status === 200 ? { chat: body.chat, action: 'answered' } : { error: result.error, ...(ask.form && { form: ask.form }) };
  }

  const listHere = (peer) => ({ chats: chat.list().filter((c) => !c.archived && !chat.hidden?.(c.id)).slice(0, 200).map((c) => ({ id: c.id, title: c.title, provider: c.provider,
    state: d.stateOf({ ...c, busy: false, compacting: chat.compacting?.(c.id) }), waiting: c.waiting, active: new Date(c.used).toISOString(), startedHere: childOf(c.id)?.machine !== peer.machine_id, preview: String(c.preview ?? '').slice(0, 300) })) });

  async function stateHere(peer, body) {
    if (!ID.test(body.chat ?? '') || !chat.info(body.chat) || chat.hidden?.(body.chat)) return { error: 'chat-not-found' };
    const until = Date.now() + Math.min(Number.isSafeInteger(body.ms) && body.ms > 0 ? body.ms : 0, HOLD_MS);
    for (;;) {
      const now = d.waitView(body.chat);
      if (!now || now.ended || now.waiting || Date.now() >= until) return now ? { ...now, asked: chat.info(body.chat).asked, asks: chat.info(body.chat).asks.map((a) => ({ ...a, userOnly: !passes(peer, a) })) } : { error: 'chat-not-found' };
      await chat.changed(until - Date.now(), body.chat);
    }
  }

  function pollHere(peer, body) {
    const machine = peer.machine_id, ack = Number.isSafeInteger(body.ack) ? body.ack : 0;
    run('DELETE FROM link_outbox WHERE machine = ? AND id <= ?', machine, ack);
    const news = [];
    let size = 0;
    for (const row of all('SELECT * FROM link_outbox WHERE machine = ? ORDER BY id LIMIT ?', machine, NEWS)) {
      if (row.due > Date.now()) break; // in order, so nothing is acknowledged past one that is still held
      size += row.body.length;
      if (news.length && size > 60_000) break;
      const said = JSON.parse(row.body);
      // One answered meanwhile is not news any more; its number still goes, so it is let go of.
      const open = !said.request || chat.info(row.chat)?.asks.find((a) => a.request === said.request);
      news.push({ id: row.id, chat: row.chat, parent: row.parent, kind: open ? row.kind : 'gone', ...said, asked: row.asked, ...(said.request && { answerable: row.kind === 'question' || peer.level === 'full' }) });
    }
    const workers = all('SELECT * FROM link_children WHERE machine = ? AND chat IS NOT NULL ORDER BY created DESC LIMIT 300', machine).map((r) => {
      const c = chat.info(r.chat);
      return c ? { req: r.req, chat: r.chat, parent: r.parent, title: c.title, provider: c.provider, state: d.stateOf(c), asked: c.asked, archived: Boolean(c.archived) } : { req: r.req, chat: r.chat, parent: r.parent, gone: true };
    });
    return { news, workers };
  }

  async function serve(peer, body) {
    if (!body || typeof body !== 'object') return { error: 'request-refused' };
    if (['open', 'send', 'stop', 'archive', 'answer'].includes(body.op) && !ID.test(body.parent ?? '')) return { error: 'request-refused' };
    switch (body.op) {
      case 'hello': return { level: links.levelOf(peer.machine_id), workers: chat.delegation().start !== 'off', lock: Boolean(chat.lock().on) };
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

  const put = (child, kind, body, { asked = null, due = Date.now() } = {}) => run('INSERT INTO link_outbox (machine, chat, parent, kind, body, asked, due) VALUES (?, ?, ?, ?, ?, ?, ?)',
    child.machine, child.chat, child.parent, kind, JSON.stringify(body), asked, due);
  // A worker's turn ended. Written at once, so a stop of P9 here keeps it, and held for END_HOLD_MS: a newer end inside
  // that time takes its place, as a local worker's does.
  chat.settled((id, ok) => {
    const child = childOf(id);
    if (!child) return;
    const said = d.endWords(id, ok);
    if (!said) return;
    run("DELETE FROM link_outbox WHERE chat = ? AND kind IN ('ended', 'failed') AND due > ?", id, Date.now());
    put(child, ok || said.limit ? 'ended' : 'failed', { text: said.text }, { asked: chat.info(id)?.asked ?? null, due: Date.now() + d.END_HOLD_MS });
  });
  chat.asked?.((id, ask) => {
    const child = childOf(id);
    if (child) put(child, ask.kind === 'approval' ? 'approval' : 'question', { request: ask.request, text: ask.text.slice(0, 400), options: (ask.options ?? []).map((o) => o.optionId).slice(0, 10), fields: (ask.form?.fields ?? []).map((f) => f.key).slice(0, 20) });
  });
  // send_chat from a worker to the chat on the other machine that started it, or null when that is not who it names.
  function toParent(caller, args) {
    const child = childOf(caller);
    if (!child || child.parent !== args.chat) return null;
    if (chat.lock(caller).on) return { error: 'agent-lock-on' };
    const note = args.when === 'note', me = last(caller), tier = d.tierOf(me.provider, me.mode);
    if (!str(args.text, note ? NOTE : 50_000)) return { error: 'request-refused', detail: `A message to a chat on another machine is at most ${note ? NOTE : 50_000} characters.` };
    if (tier === undefined) return { error: 'mode-unknown', detail: 'Your own mode is not known yet; send again.' };
    put(child, note ? 'note' : 'message', { text: args.text, tier });
    return { chat: args.chat, machine: nameOf(child.machine), sent: 'kept here until ' + nameOf(child.machine) + ' has it; it asks for news about every 10 s while it is on' };
  }

  // ---- The parent's machine ----

  // Which linked machine a call names: null for this one, or the refusal.
  function pickMachine(name) {
    const self = links.self(), low = String(name).trim().toLowerCase();
    if (low === self.id || low === self.name.toLowerCase()) return { local: true };
    const found = peers().filter((p) => p.machineId === low || p.name.toLowerCase() === low);
    if (found.length === 1) return { machine: found[0].machineId };
    const known = (found.length ? found : peers()).map((p) => found.length ? `${p.name} (${p.machineId})` : p.name).join(', ');
    return { error: 'machine-not-found', detail: found.length ? 'More than one linked machine has that name; use the id: ' + known + '.' : 'No linked machine by that name. Linked: ' + (known || 'none') + '. Nothing was started.' };
  }
  const workerOf = (id) => (ID.test(id ?? '') ? one('SELECT * FROM link_workers WHERE chat = ?', id) ?? null : null);
  const workersOf = (parent) => all('SELECT * FROM link_workers WHERE parent = ? AND archived = 0 ORDER BY created', parent);
  // Workers of a chat on other machines that hold a place under its cap.
  const running = (parent) => workersOf(parent).filter((w) => w.state !== 'stopped').length;

  // A front chat's line for a worker there, as its own workers' (chat.archived in delegate.mjs).
  const tickOff = (parent, id, open) => { if (chat.front(parent) && chat.ledger(parent).workers[id] && chat.ledger(parent).workers[id].open !== open) chat.ledger(parent, (l) => Object.assign(l.workers[id], { open, at: Date.now() })); };

  // One call that changes something there, asked for again under its number until it is answered.
  async function change(machine, body, signal) {
    const until = Date.now() + JOB_MS, req = body.req ?? randomUUID();
    let again = false;
    for (;;) {
      const result = await links.chats(machine, { ...body, req, ...(again && { again }) });
      if (result.error === 'machine-offline') return { error: 'machine-unreachable', machine: nameOf(machine), detail: `${nameOf(machine)} stopped answering before it said whether this was done, so it may have been.` + (body.op === 'open' ? ' If the worker was started, it shows in list_chats once that machine answers. Do not start it again before then.' : ' Read the chat before trying again.') };
      if (!result.pending) return said(machine, result);
      if (Date.now() >= until || signal?.aborted) return { error: 'still-working', machine: nameOf(machine), detail: `${nameOf(machine)} is still at it. list_chats shows the worker when it is done.` };
      again = true;
      await pause(250);
    }
  }
  // Who asks, as the other machine is told: filled in here, never from the tool's arguments.
  const asking = (caller) => ({ parent: caller, parentTitle: clean(chat.info(caller)?.title) });

  async function openThere(caller, machine, args, signal) {
    const name = nameOf(machine);
    const no = ['worktree', 'skills', 'rules', 'budget', 'goal'].find((k) => args[k] !== undefined);
    if (no) return { error: 'request-refused', detail: `${no} is not for a worker on another machine. Leave it out${no === 'worktree' ? ' and name a folder there' : ''}.` };
    if (String(args.provider ?? '').startsWith('profile:')) return { error: 'request-refused', detail: 'A provider profile stays on the machine it was made on. Name a built-in provider.' };
    const same = args.key !== undefined ? one('SELECT * FROM link_workers WHERE parent = ? AND machine = ? AND key = ? AND archived = 0', caller, machine, args.key) : null;
    if (same) return { chat: same.chat, existing: true, title: same.title, state: same.state, machine: name };
    return d.startFar(caller, args, signal, { name, started: workersOf(caller).length > 0, start: async ({ me, provider, mode, ceiling, depth, title, text }) => {
      // Asked before anything is kept or sent: a machine that is off or too old gets nothing, and nothing starts elsewhere.
      const there = await links.chats(machine, { op: 'hello' });
      if (there.error) return said(machine, there);
      if (there.level === 'read') return said(machine, { error: 'link-read-only' });
      if (there.lock) return { ...locked, machine: name };
      const changed = d.stillFar(caller, args, { provider, mode });
      if (changed) return changed;
      const req = randomUUID();
      run("INSERT INTO link_workers (machine, req, parent, key, title, provider, state, created) VALUES (?, ?, ?, ?, ?, ?, 'starting', ?)", machine, req, caller, args.key ?? null, title, provider, Date.now());
      const pick = (keys, from) => Object.fromEntries(keys.filter((k) => from[k] !== undefined && from[k] !== null).map((k) => [k, from[k]]));
      const made = await change(machine, { op: 'open', req, ...asking(caller), ceiling, depth: depth + 1, named: args.mode !== undefined,
        me: pick(['provider', 'model', 'effort'], me), args: { ...pick(['provider', 'model', 'effort', 'folder'], args), text, title, mode } }, signal);
      if (made.chat) run('UPDATE link_workers SET chat = ?, title = ?, provider = ?, state = ? WHERE machine = ? AND req = ?', made.chat, clean(made.title ?? title), made.provider ?? provider, made.error ? 'idle' : 'working', machine, req);
      else if (!['machine-unreachable', 'still-working'].includes(made.error)) run('DELETE FROM link_workers WHERE machine = ? AND req = ?', machine, req);
      if (made.chat && !made.error && chat.front(caller)) chat.ledger(caller, (l) => { l.workers[made.chat] = { title: clean(title), status: 'started', open: true, at: Date.now() }; });
      soon();
      return { ...made, machine: name };
    } });
  }

  const waits = new Map(); // parent + ':' + chat -> wait_chat calls open on it
  const told = new Map(); // chat -> asked of the end wait_chat already returned
  async function wait(caller, machine, args, signal) {
    const slot = caller + ':' + args.chat, until = Date.now() + Math.min(args.timeoutMs ?? d.WAIT_MS, d.WAIT_MS);
    waits.set(slot, (waits.get(slot) ?? 0) + 1);
    try {
      for (;;) {
        const left = until - Date.now(), now = await links.chats(machine, { op: 'state', chat: args.chat, ms: Math.max(0, Math.min(left, HOLD_MS)) });
        if (now.error) return said(machine, now);
        const { asked, asks, ...view } = now;
        if (now.ended || now.waiting || left <= 0 || signal?.aborted) {
          if (now.ended) told.set(args.chat, asked);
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
      const me = last(caller), ceiling = d.tierOf(me.provider, me.mode);
      if (ceiling === undefined) return { error: 'mode-unknown', detail: 'Your own mode is not known yet; send again.' };
      told.delete(args.chat);
      return change(machine, { ...base, text: args.text, when: args.when, ceiling }, signal);
    }
    if (op === 'stop') return change(machine, { ...base, close: args.close === true }, signal);
    if (op === 'archive') {
      const done = await change(machine, { ...base, archived: args.archived !== false }, signal);
      if (!done.error) { run('UPDATE link_workers SET archived = ? WHERE chat = ?', args.archived === false ? 0 : 1, args.chat); tickOff(caller, args.chat, args.archived === false); }
      return done;
    }
    // An approval there does what it says there, so the user agrees to its own words here first (answer_chat's rule).
    const now = await links.chats(machine, { op: 'state', chat: args.chat });
    if (now.error) return said(machine, now);
    const ask = (Array.isArray(now.asks) ? now.asks : []).find((a) => a.request === args.request);
    if (!ask) return { error: 'no-such-request' };
    if (ask.userOnly) return userOnly(nameOf(machine)); // before the user is asked for a yes that would count for nothing
    if (ask.kind !== 'question') {
      const asked = `P9 Delegate: answer ${quote(args.answer?.optionId ?? null)} to the approval ${quote(clean(workerOf(args.chat)?.title))} on ${quote(nameOf(machine))} waits on: ${quote(ask.text)}`;
      if (ask.cut || asked.length > d.TOO_LONG) return { error: 'request-refused', detail: `This approval is too long to show the user in full here; the user answers it on ${nameOf(machine)}.` };
      if (!await d.allowed(caller, { toolCallId: 'p9-mcp-' + randomUUID(), title: asked, kind: 'execute' }, signal)) return { error: 'not-allowed', detail: 'The user did not allow it.' };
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
      case 'list_chats': return links.chats(machine, { op: 'list' }).then((r) => (r.error ? said(machine, r) : { machine: nameOf(machine), chats: r.chats.map(({ startedHere, ...c }) => ({ ...c, yours: workerOf(c.id)?.parent === caller })) }));
      case 'read_chat': return links.chats(machine, { ...rest, op: 'read' }).then((r) => (r.error ? said(machine, r) : { ...r, machine: nameOf(machine) }));
      case 'wait_chat': return wait(caller, machine, rest, signal);
      default: return act({ send_chat: 'send', stop_chat: 'stop', archive_chat: 'archive', answer_chat: 'answer' }[tool], caller, machine, rest, signal);
    }
  }

  // ---- News, on the parent's machine ----

  // A line for the parent. The words P9 puts around a worker's own are written here, so the other machine cannot write one of P9's.
  async function deliver(machine, item) {
    const worker = one('SELECT * FROM link_workers WHERE machine = ? AND chat = ? AND parent = ?', machine, item.chat, item.parent);
    const parent = worker && chat.info(worker.parent);
    if (!parent || item.kind === 'gone' || d.shelved(parent.id)) return true;
    if (waits.has(parent.id + ':' + item.chat)) return false; // its wait_chat is about to return this
    const text = chat.quoted(String(item.text ?? '').slice(0, TEXT)), who = `[p9] ${worker.title} (on ${clean(nameOf(machine))})`;
    if (item.kind === 'note' || item.kind === 'message') {
      const from = `far:${machine}:${item.chat}`;
      senders.set(from, worker.title);
      const target = last(parent.id), mode = fit(target, Number.isSafeInteger(item.tier) ? item.tier : -1);
      if (item.kind === 'message' && !mode.error && d.up(parent.id) && !(d.stateOf(target) === 'working' && !(d.tierOf(target.provider, target.mode) <= item.tier))) {
        const body = { text, mode: mode.mode };
        if ((await chat.prompt(parent.id, body, undefined, from)).status === 202) return true;
      }
      await chat.note(parent.id, text, from);
      return true;
    }
    if (['ended', 'failed'].includes(item.kind)) {
      if (told.get(item.chat) === item.asked) return true;
      const line = item.kind === 'failed' ? `${who} failed; read_chat shows why.` : `${who} ended its turn: ${text.slice(0, 400)}`;
      if (item.kind === 'failed' && d.up(parent.id)) d.wake(parent, item.chat, line); else d.notify(parent.id, item.kind, line, item.chat);
      if (item.kind === 'ended' && !chat.front(parent.id)) setTimeout(() => {
        const now = workerOf(item.chat), up = chat.info(worker.parent);
        if (!now || now.archived || now.asked !== item.asked || now.state === 'working' || !up || d.shelved(up.id) || !d.up(up.id)) return;
        d.wake(up, item.chat, `${who} has been stopped 10 min: ${text.slice(0, 400)}`);
      }, d.WAKE_AFTER_MS).unref?.();
      return true;
    }
    if (item.kind !== 'approval' && item.kind !== 'question') return true; // a newer P9's news this one does not know
    const q = (s) => JSON.stringify(String(s)), list = (l) => (Array.isArray(l) ? l : []);
    const how = !item.answerable ? `The user answers it on ${clean(nameOf(machine))}.` : `answer_chat request ${q(item.request)} with ` + (item.kind === 'approval' ? `{ "optionId": one of ${list(item.options).map(q).join(', ')} }.`
      : `{ "action": "accept", "content": { ${list(item.fields).map((f) => q(f) + ': ...').join(', ')} } } or { "action": "decline" }.`);
    d.notify(parent.id, item.kind, `${who} is waiting on ${item.kind === 'approval' ? 'an approval' : 'a question'}: ${text.slice(0, 400)}. ${how}`, item.chat + ':ask:' + item.request);
    return true;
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
        for (const w of got.workers) {
          if (w.gone) run('DELETE FROM link_workers WHERE machine = ? AND req = ?', machine, w.req);
          else if (run('UPDATE link_workers SET chat = ?, title = ?, provider = ?, state = ?, asked = ?, archived = ? WHERE machine = ? AND req = ? AND parent = ?',
            String(w.chat), clean(w.title), String(w.provider), String(w.state), Number.isSafeInteger(w.asked) ? w.asked : null, w.archived ? 1 : 0, machine, String(w.req), String(w.parent)).changes) tickOff(String(w.parent), String(w.chat), !w.archived);
        }
        // A start whose answer was lost and that the machine does not know never happened there.
        const known = new Set(got.workers.map((w) => w.req));
        for (const w of all('SELECT req, created FROM link_workers WHERE machine = ? AND chat IS NULL', machine)) if (!known.has(w.req) && w.created < Date.now() - JOB_MS * 2) run('DELETE FROM link_workers WHERE machine = ? AND req = ?', machine, w.req);
        for (const item of got.news) {
          if (!Number.isSafeInteger(item.id) || item.id <= seen) continue;
          if (!await deliver(machine, item)) return;
          if (!links.isLinkActive(machine)) return;
          run('INSERT INTO link_seen (machine, id) VALUES (?, ?) ON CONFLICT(machine) DO UPDATE SET id = excluded.id', machine, item.id);
        }
        if (!got.news.length) return;
      }
    } finally { polling.delete(machine); }
  }
  // tick: a machine with a worker at work here is asked each time, one with only settled workers every 6th, one with none never.
  let ticks = 0;
  const machines = (which) => all(`SELECT DISTINCT machine FROM link_workers WHERE archived = 0 ${which}`).map((r) => r.machine);
  function tick() {
    const every = ticks++ % 6 === 0;
    for (const machine of machines(every ? '' : "AND state IN ('starting', 'working')")) void poll(machine).catch(() => {});
  }
  const soon = () => { setTimeout(() => { for (const machine of machines('')) void poll(machine).catch(() => {}); }, 1000).unref?.(); };

  return {
    serve, route, tick, childOf, workerOf, workersOf, running, nameOf,
    // The name a far sender goes by in the chat it wrote to.
    titleOf: (from) => {
      const [, machine, id] = String(from).split(':');
      const title = senders.get(from) ?? one('SELECT parent_title AS title FROM link_children WHERE machine = ? AND parent = ?', machine, id)?.title ?? workerOf(id)?.title;
      return title ? `${title} on ${clean(nameOf(machine))}` : null;
    },
  };
}
