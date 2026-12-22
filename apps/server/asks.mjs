// Asks: a question an agent puts to the user without stopping (ask_user). P9 keeps which chat asked, and the user's
// answer, from the chat, the Asks list or a widget, goes back to that chat as the user's own message.
// Kept in the ledger's database, as scheduled prompts are: it survives a restart, and an answer claims its Ask with one
// UPDATE ... WHERE state = 'open', so two answers at once cannot both be delivered.
import { randomUUID } from 'node:crypto';
import { FRONT_NAME } from './agents.mjs';

export const QUESTION_MAX = 500, OPTION_MAX = 120, OPTIONS_MAX = 6, WHY_MAX = 500, OPEN_MAX = 10, ANSWER_MAX = 10_000;
const KEEP_MS = 7 * 24 * 60 * 60_000; // answered and withdrawn Asks are listed this long, then pruned
const OFF = { error: 'asks-off', detail: 'Asks are off in Settings. Ask in your reply, or as a question that waits.' };
const VIA = /^(chat|list|capcom|widget:[^\n]{1,60})$/;
export const NONE = 'None of these'; // the Ask's always-there answer (ask-block.tsx)
const words = (value, max) => typeof value === 'string' && value.trim().length > 0 && value.length <= max;

// chat: chat.mjs's api (db, info, lastMode, prompt, create, note, askChanged).
// told(kind, ask): 'answered' after the user's answer is delivered (not the front chat's own, via capcom); 'changed' when an
// Ask is withdrawn or open again after a failed delivery.
export function createAsks({ chat, now = () => Date.now(), told = () => {} }) {
  const { db } = chat;
  db.exec(`CREATE TABLE IF NOT EXISTS asks (id TEXT PRIMARY KEY, chat TEXT NOT NULL, folder TEXT NOT NULL, project TEXT, provider TEXT NOT NULL,
    question TEXT NOT NULL, recommended TEXT, options TEXT, why TEXT, at INTEGER NOT NULL, state TEXT NOT NULL, answer TEXT, answeredAt INTEGER,
    via TEXT, closed INTEGER, withdrawnBy TEXT, mode TEXT, opened TEXT) STRICT`);
  // ticked: a tick-all-or-some Ask (pick: 'some'), the options it offers ticked. perms: the permissions list its answer becomes
  // (the front chat's hands_off, keyed by the worker's project): one list per key, a new answer replacing the old.
  for (const column of ['ticked', 'perms']) if (!db.prepare('PRAGMA table_info(asks)').all().some((c) => c.name === column)) db.exec(`ALTER TABLE asks ADD COLUMN ${column} TEXT`);
  // An answer is 'delivering' between its claim and the chat taking it. A restart in that gap leaves the answer unknown:
  // open again, so the user can answer once more (at worst the chat gets it twice; never not at all).
  const reopened = db.prepare("SELECT id FROM asks WHERE state = 'delivering'").all().map((r) => r.id);
  db.exec("UPDATE asks SET state = 'open', answer = NULL, answeredAt = NULL, via = NULL, closed = NULL WHERE state = 'delivering'");
  const get = (id) => (typeof id === 'string' ? db.prepare('SELECT * FROM asks WHERE id = ?').get(id) : undefined);
  // opened and mode are internal (deliver); the rest is the Ask as the routes and the 'ask' event show it.
  const shown = (r) => ({ id: r.id, chat: r.chat, folder: r.folder, ...(r.project && { project: r.project }), question: r.question,
    ...(r.recommended && { recommended: r.recommended }), ...(r.options && { options: JSON.parse(r.options) }), ...(r.why && { why: r.why }),
    ...(r.ticked !== null && { pick: 'some', ticked: JSON.parse(r.ticked) }), at: new Date(r.at).toISOString(), state: r.state, ...(r.answer !== null && { answer: r.answer }),
    ...(r.answeredAt && { answeredAt: new Date(r.answeredAt).toISOString() }), ...(r.via && { via: r.via }), ...(r.withdrawnBy && { withdrawnBy: r.withdrawnBy }) });
  // The live update (event 'ask', the Ask as shown) goes on the asking chat, or on the new chat an answer opened in its place.
  const push = (id, opened) => { const r = get(id); const at = opened ?? (chat.info(r.chat) ? r.chat : null); if (at) chat.askChanged(at, shown(r)); };
  for (const id of reopened) push(id); // an open window still shows it as being sent: its 'ask' event says it is open again
  const prune = () => db.prepare("DELETE FROM asks WHERE state IN ('answered', 'withdrawn') AND closed < ?").run(now() - KEEP_MS);
  const OPEN = "state IN ('open', 'delivering')";
  // Not claimed: being delivered is retryable (it opens again if delivery fails), answered or withdrawn is final.
  const taken = (id) => { const state = get(id).state; return state === 'delivering'
    ? { status: 409, error: 'ask-delivering', state, detail: 'An answer to this Ask is being delivered. If that fails, it opens again.' } : { status: 409, error: 'ask-closed', state }; };
  // A held Ask (a front chat worker's, held: ask) is closed as an open one is: the front chat answers it, or it is withdrawn.
  const close = (id, set, values) => db.prepare(`UPDATE asks SET ${set}, closed = ? WHERE id = ? AND state IN ('open', 'held')`).run(...values, now(), id).changes === 1;
  const on = () => db.prepare("SELECT value FROM prefs WHERE key = 'asks'").get()?.value === 'on';

  // perms (internal, hands_off): the key whose permissions list this Ask's answer becomes. held: a front chat worker's Ask,
  // kept from the user (no list, no bell) until the front chat's back lane answers it or shows it (release).
  function ask(caller, args, perms, held) {
    if (!on()) return OFF;
    const { question, recommended, options, why, pick, ticked } = args ?? {};
    if (!words(question, QUESTION_MAX)) return { error: 'request-refused', detail: 'question: 1 to ' + QUESTION_MAX + ' characters.' };
    if (recommended !== undefined && !words(recommended, OPTION_MAX)) return { error: 'request-refused', detail: 'recommended: 1 to ' + OPTION_MAX + ' characters.' };
    if (options !== undefined && (!Array.isArray(options) || !options.length || options.length > OPTIONS_MAX || !options.every((o) => words(o, OPTION_MAX))))
      return { error: 'request-refused', detail: 'options: 1 to ' + OPTIONS_MAX + ', each 1 to ' + OPTION_MAX + ' characters.' };
    if (why !== undefined && !words(why, WHY_MAX)) return { error: 'request-refused', detail: 'why: 1 to ' + WHY_MAX + ' characters.' };
    if (pick !== undefined && !['one', 'some'].includes(pick)) return { error: 'request-refused', detail: 'pick: one or some.' };
    const some = pick === 'some' || perms !== undefined;
    if (some && !options) return { error: 'request-refused', detail: 'pick some: options to tick.' };
    if (ticked !== undefined && (!some || !Array.isArray(ticked) || !ticked.every((o) => options.includes(o)))) return { error: 'request-refused', detail: 'ticked: some of options, with pick some.' };
    const me = chat.info(caller);
    if (!me) return { error: 'chat-not-found' };
    prune();
    if (db.prepare(`SELECT count(*) AS n FROM asks WHERE chat = ? AND (${OPEN} OR state = 'held')`).get(caller).n >= OPEN_MAX)
      return { error: 'asks-full', detail: 'This chat has ' + OPEN_MAX + ' open Asks. Withdraw one you no longer need (withdraw_ask), or wait for an answer.' };
    const id = randomUUID();
    // mode: the asker's, so a chat opened in its place (deliver) works no wider than the user let it.
    db.prepare("INSERT INTO asks (id, chat, folder, project, provider, question, recommended, options, why, at, state, mode, ticked, perms) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)")
      .run(id, caller, me.folder ?? '', me.project ?? null, me.provider, question.trim(), recommended?.trim() ?? null, options ? JSON.stringify(options.map((o) => o.trim())) : null, why?.trim() ?? null, now(), held ? 'held' : 'open',
        me.mode ?? chat.lastMode?.(caller) ?? null, some ? JSON.stringify((ticked ?? []).map((o) => o.trim())) : null, perms ?? null);
    if (!held) push(id);
    return { askId: id, detail: 'Asked. Keep working on what it does not touch: the answer comes into this chat as a message from the user.' };
  }

  // by: 'agent' (withdraw_ask, the caller must be the asker) or 'user' (the UI's dismiss, which tells the agent).
  function withdraw(id, by, caller) {
    const r = get(id);
    if (!r) return { status: 404, error: 'ask-not-found' };
    if (by === 'agent' && r.chat !== caller) return { status: 403, error: 'not-your-ask', detail: 'Only the chat that asked withdraws it.' };
    if (!close(id, "state = 'withdrawn', withdrawnBy = ?", [by])) return taken(id);
    push(id);
    told('changed', get(id));
    if (by === 'user' && chat.info(r.chat)) chat.note(r.chat, 'The user dismissed your Ask without answering it: ' + r.question, 'p9').catch(() => {});
    return { ask: shown(get(id)) };
  }

  // Delivery is the user's own message (chat.prompt with no sender, as Send and the user's scheduled prompts are): auto
  // steers into a running turn (one without steering takes it at the turn's end), starts one in an idle chat and resumes a
  // stopped one. While the agent waits on an approval or question there (info().asks), it waits for the turn's end
  // instead: a message steered in declines those, and the user answering from a list never saw them.
  // A chat that is archived, gone or moved gets a new chat in its folder that carries the work on, in the asker's mode.
  async function deliver(r, text) {
    const there = chat.info(r.chat), gone = !there || there.archived || ['moving', 'moved'].includes(there.state);
    if (!gone) {
      let sent = await chat.prompt(r.chat, { text, ...(there.asks?.length && { when: 'queue' }) });
      if (sent.status === 409 && !['chat-archived', 'moving', 'moved'].includes(sent.error)) sent = await chat.prompt(r.chat, { text, when: 'queue' });
      if (sent.status < 300) return { chat: r.chat };
      if (sent.status !== 404 && !['chat-archived', 'moving', 'moved'].includes(sent.error)) return { error: sent.error ?? 'not-delivered', status: sent.status };
    }
    // A chat opened for an earlier answer whose delivery failed is used again, so each retry does not leave another.
    const before = r.opened && chat.info(r.opened);
    let made = before && !before.archived && !['moving', 'moved'].includes(before.state) ? { status: 201, conversation: r.opened } : null;
    // The folder first, then the project's own, then none: a worktree that is gone or an archived project still gets the answer.
    const tries = [r.folder && { folder: r.folder, project: r.project ?? undefined }, r.project && { project: r.project }, {}].filter(Boolean);
    for (const where of made ? [] : tries) { made = await chat.create({ provider: r.provider, title: ('Ask: ' + r.question).slice(0, 120), ...where }); if (made.status === 201) break; }
    if (made.status !== 201) return { error: made.error ?? 'not-delivered', status: made.status };
    db.prepare('UPDATE asks SET opened = ? WHERE id = ?').run(made.conversation, r.id);
    const sent = await chat.prompt(made.conversation, { text: 'This carries on the work of chat ' + r.chat + (there ? ' (' + there.title + ')' : '')
      + ', which asked the question below and is ' + (there ? (there.archived ? 'archived' : 'moved') : 'gone') + '. Read it (read_chat) if you can, then carry on that work.\n\n' + text,
      ...(r.mode && { mode: r.mode }) });
    return sent.status < 300 ? { chat: made.conversation, opened: true } : { error: sent.error ?? 'not-delivered', status: sent.status };
  }

  async function answer(id, body) {
    const { text, via } = body ?? {};
    if (!words(text, ANSWER_MAX) || typeof via !== 'string' || !VIA.test(via)) return { status: 400, error: 'request-refused' };
    const r = get(id);
    if (!r) return { status: 404, error: 'ask-not-found' };
    if (!close(id, "state = 'delivering', answer = ?, answeredAt = ?, via = ?", [text, now(), via])) return taken(id);
    push(id);
    const widget = via.startsWith('widget:') ? '\n\n(answered from ' + via.slice(7) + ')' : via === 'capcom' ? '\n\n(answered by your ' + FRONT_NAME + ' chat, not the user)' : '';
    const delivered = await deliver(r, 'Answer to your Ask: ' + r.question + '\n\n' + text + widget).catch((error) => ({ error: error?.message ?? 'not-delivered' }));
    if (delivered.error) { // not delivered: open again, and say so to every window, so the user can answer once more
      db.prepare("UPDATE asks SET state = 'open', answer = NULL, answeredAt = NULL, via = NULL, closed = NULL WHERE id = ?").run(id);
      push(id);
      told('changed', get(id));
      return { status: delivered.status ?? 409, error: delivered.error };
    }
    db.prepare("UPDATE asks SET state = 'answered' WHERE id = ?").run(id);
    // The answer's lines replace the options the Ask offered: the ticked ones (the Ask's Send), or the user's own words;
    // None of these is none of them. What the list had that the Ask could not offer (too long, or past the cap) stays.
    if (r.perms !== null) { const offered = JSON.parse(r.options ?? '[]'), kept = perms(r.perms).filter((p) => !offered.includes(p));
      db.prepare('INSERT INTO prefs (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value')
        .run('perms:' + r.perms, JSON.stringify([...new Set([...(text.trim() === NONE ? [] : text.split('\n').map((l) => l.trim()).filter(Boolean)), ...kept])])); }
    push(id); // the asker's own history ends answered too, archived or not
    if (delivered.opened) push(id, delivered.chat);
    if (via !== 'capcom') told('answered', get(id));
    return { ask: shown(get(id)), delivered };
  }

  function list({ chat: one, all } = {}) {
    prune();
    const rows = db.prepare(`SELECT * FROM asks WHERE (? IS NULL OR chat = ?) AND ((? AND state <> 'held') OR ${OPEN}) ORDER BY at`).all(one ?? null, one ?? null, all ? 1 : 0);
    return { on: on(), asks: rows.map((r) => ({ ...shown(r), title: chat.info(r.chat)?.title ?? null, age: now() - r.at })) };
  }
  const setOn = (value) => {
    if (typeof value !== 'boolean') return { status: 400, error: 'request-refused' };
    db.prepare("INSERT INTO prefs (key, value) VALUES ('asks', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").run(value ? 'on' : 'off');
    return { on: on() };
  };
  // A held Ask, shown to the user (the front chat's lane could not answer it). held(id): its row while held, else null.
  const held = (id) => { const r = get(id); return r?.state === 'held' ? r : null; };
  const release = (id) => { if (db.prepare("UPDATE asks SET state = 'open' WHERE id = ? AND state = 'held'").run(id).changes) push(id); };
  // Every Ask a chat has open or held, withdrawn by P9 (its front chat worker was archived: nobody is left to need the answer).
  const closeAll = (one) => { for (const { id } of db.prepare("SELECT id FROM asks WHERE chat = ? AND state IN ('open', 'held')").all(one)) if (close(id, "state = 'withdrawn', withdrawnBy = 'p9'", [])) push(id); };
  const openOf = (one) => db.prepare("SELECT id, question FROM asks WHERE chat = ? AND state = 'open' ORDER BY at LIMIT 1").get(one) ?? null;
  const perms = (key) => JSON.parse(db.prepare('SELECT value FROM prefs WHERE key = ?').get('perms:' + key)?.value ?? '[]');
  return { ask, withdraw, answer, list, setOn, perms, held, release, closeAll, openOf };
}
