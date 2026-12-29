// Asks: a question an agent puts to the user without stopping (ask_user). P9 keeps which chat asked, and the user's
// answer, from the chat, the Asks list or a widget, goes back to that chat as the user's own message.
// Kept in the ledger's database, as scheduled prompts are: it survives a restart, and an answer claims its Ask with one
// UPDATE ... WHERE state = 'open', so two answers at once cannot both be delivered.
import { randomUUID } from 'node:crypto';
import { FRONT_NAME, SHORT } from './agents.mjs';
import { authority } from './authority.mjs';
import { PR_URL } from './git-actions.mjs';
import { createKeepWarm } from './keep-warm.mjs';

export const QUESTION_MAX = 500, OPTION_MAX = 120, OPTIONS_MAX = 6, WHY_MAX = 500, OPEN_MAX = 10, ANSWER_MAX = 10_000;
export const CHOICE_MAX = 800, MINUTES = 10, MINUTES_MAX = 7 * 24 * 60; // CHOICE_MAX fits every option of a tick-some Ask, one a line
const MINUTE = 60_000; // also how far ahead the timer is armed at most, so a changed clock is caught, and when a choice not told is tried again
const KEEP_MS = 7 * 24 * 60 * 60_000; // answered and withdrawn Asks are listed this long, then pruned
const OFF = { error: 'asks-off', detail: 'Asks are off in Settings. Ask in your reply, or as a question that waits.' };
const VIA = /^(chat|list|capcom|widget:[^\n]{1,60})$/;
export const NONE = 'None of these'; // the Ask's always-there answer (ask-block.tsx)
const kept = (r, text) => text.trim() === r.chosen;
const words = (value, max) => typeof value === 'string' && value.trim().length > 0 && value.length <= max;

// chat: chat.mjs's api (db, info, lastMode, halted, prompt, steerIn, create, remark, askChanged).
// told(kind, ask): 'answered' after the user's answer is delivered (not the front chat's own, via capcom); 'dismissed'
// when the user closed an agent's Ask with no answer; 'changed' when an Ask is otherwise withdrawn, open again after a
// failed delivery, or shows what its agent went with.
// asleep(chat): why nothing may wake that chat now (a closed sprint; again: true, ask again in a minute), else null.
// wake(chat): { error } while P9 itself may not start a turn there (agent lock, paused sprint, no worker place free), else a
// place held for it, with release().
// acts: what an answer to P9's own question does (raise), by its act's kind: (act, text or null when dismissed, row) =>
// { error, status } (open again), { chat } (done), or the text its chat gets as the user's message.
// leads(caller, chat): whether caller started that chat, itself or through chats it started.
export function createAsks({ chat, now = () => Date.now(), told = () => {}, asleep = () => null, wake = () => null, acts = {}, leads = () => false }) {
  const { db } = chat;
  db.exec(`CREATE TABLE IF NOT EXISTS asks (id TEXT PRIMARY KEY, chat TEXT NOT NULL, folder TEXT NOT NULL, project TEXT, provider TEXT NOT NULL,
    question TEXT NOT NULL, recommended TEXT, options TEXT, why TEXT, at INTEGER NOT NULL, state TEXT NOT NULL, answer TEXT, answeredAt INTEGER,
    via TEXT, closed INTEGER, withdrawnBy TEXT, mode TEXT, opened TEXT) STRICT`);
  // ticked: a tick-all-or-some Ask (pick: 'some'), the options it offers ticked. perms: the permissions list its answer becomes
  // (the front chat's hands_off, keyed by the worker's project): one list per key, a new answer replacing the old.
  // act: P9's own question about the chat (raise), as JSON { kind, ... }: no agent withdraws it, chooses for it or is counted for it.
  // What the agent goes with when no answer comes. fallback and minutes: its ifNoAnswer (null: wait). due: when P9 goes
  // with fallback; set while the timer runs, and until the agent was told, so a restart in between tells it again. chosen: what
  // the agent went with, by P9's timer or chose_ask (chosenBy), with why and when. The Ask stays open: the user can still answer.
  for (const [column, type] of Object.entries({ ticked: 'TEXT', perms: 'TEXT', fallback: 'TEXT', minutes: 'INTEGER', due: 'INTEGER', chosen: 'TEXT', chosenWhy: 'TEXT', chosenAt: 'INTEGER', chosenBy: 'TEXT', act: 'TEXT', warmOff: 'TEXT', merges: 'TEXT' }))
    if (!db.prepare('PRAGMA table_info(asks)').all().some((c) => c.name === column)) db.exec(`ALTER TABLE asks ADD COLUMN ${column} ${type}`);
  // An answer is 'delivering' between its claim and the chat taking it. A restart in that gap leaves the answer unknown:
  // open again, so the user can answer once more (at worst the chat gets it twice; never not at all).
  const reopened = db.prepare("SELECT id FROM asks WHERE state = 'delivering'").all().map((r) => r.id);
  db.exec("UPDATE asks SET state = 'open', answer = NULL, answeredAt = NULL, via = NULL, closed = NULL WHERE state = 'delivering'");
  const get = (id) => (typeof id === 'string' ? db.prepare('SELECT * FROM asks WHERE id = ?').get(id) : undefined);
  // opened and mode are internal (deliver); the rest is the Ask as the routes and the 'ask' event show it.
  const shown = (r) => ({ id: r.id, chat: r.chat, folder: r.folder, ...(r.project && { project: r.project }), question: r.question,
    ...(r.recommended && { recommended: r.recommended }), ...(r.options && { options: JSON.parse(r.options) }), ...(r.why && { why: r.why }), ...(r.merges && { merges: r.merges }),
    ...(r.ticked !== null && { pick: 'some', ticked: JSON.parse(r.ticked) }), at: new Date(r.at).toISOString(), state: r.state, ...(r.act !== null && { p9: true }), ...(r.answer !== null && { answer: r.answer }),
    ...(r.answeredAt && { answeredAt: new Date(r.answeredAt).toISOString() }), ...(r.via && { via: r.via }), ...(r.withdrawnBy && { withdrawnBy: r.withdrawnBy }),
    // agent: the short name the Ask is shown with ("Claude went with ..."). ifNoAnswer: what P9 goes with, and when.
    agent: SHORT[r.provider] ?? 'The agent', ...(r.chosen !== null ? { chose: { choice: r.chosen, ...(r.chosenWhy && { why: r.chosenWhy }), by: r.chosenBy, at: new Date(r.chosenAt).toISOString() } }
      : r.due !== null && { ifNoAnswer: { choice: r.fallback, at: new Date(r.due).toISOString() } }) });
  // The live update (event 'ask', the Ask as shown) goes on the asking chat, or on the new chat an answer opened in its place.
  const push = (id, opened) => { const r = get(id); const at = opened ?? (chat.info(r.chat) ? r.chat : null); if (at) chat.askChanged(at, shown(r)); };
  // Told once, when the user first sees an Ask (alerts, push.mjs).
  const openedHooks = new Set();
  const isOpen = (id) => { for (const hook of openedHooks) { try { hook(shown(get(id))); } catch {} } };
  for (const id of reopened) push(id); // an open window still shows it as being sent: its 'ask' event says it is open again
  const prune = () => db.prepare("DELETE FROM asks WHERE state IN ('answered', 'withdrawn') AND closed < ?").run(now() - KEEP_MS);
  const OPEN = "state IN ('open', 'delivering')";
  // Not claimed: being delivered is retryable (it opens again if delivery fails), answered or withdrawn is final.
  const taken = (id) => { const state = get(id).state; return state === 'delivering'
    ? { status: 409, error: 'ask-delivering', state, detail: 'An answer to this Ask is being delivered. If that fails, it opens again.' } : { status: 409, error: 'ask-closed', state }; };
  // A held Ask (a front chat worker's, held: ask) is closed as an open one is: the front chat answers it, or it is withdrawn.
  const close = (id, set, values) => db.prepare(`UPDATE asks SET ${set}, closed = ? WHERE id = ? AND state IN ('open', 'held')`).run(...values, now(), id).changes === 1;
  const on = () => db.prepare("SELECT value FROM prefs WHERE key = 'asks'").get()?.value === 'on';
  // held is every reason P9 may not start a turn there by itself (the timer's own checks below).
  // gate: may P9 start a turn there now; { release } (a stopped worker's place under Workers per chat, which wake()
  // takes) or null. Keep-warm only asks, and gives the place straight back.
  const gate = (id, forWake) => { const place = wake(id); if (asleep(id) || chat.halted?.(id, forWake) || place?.error) { place?.release?.(); return null; } return { release: () => place?.release?.() }; };
  const warm = createKeepWarm({ chat, now, asksOn: on, held: (id) => { const place = gate(id); place?.release(); return !place; } });
  // P9's own message to an Ask's chat, never the user's: may it go now? never: nobody there, or the chat was stopped on
  // purpose, which P9 must not undo. {}: not now (a paused sprint, the agent lock, no worker place, an approval open). Else
  // tell(line), called at once, as it holds a worker's place: into the running turn, or refused there; with none, it starts one.
  const room = (id) => {
    const at = chat.info(id), stop = asleep(id);
    if (!at || at.archived || at.state === 'moved' || (stop && !stop.again) || chat.halted?.(id)) return { never: true };
    if (at.state === 'moving' || stop || at.asks?.length) return {};
    const place = wake(id);
    return place?.error ? {} : { tell: (line) => (at.state === 'turn' && chat.steerIn ? chat.steerIn(id, line) : chat.prompt(id, { text: line, ...(at.state === 'turn' && { when: 'steer' }) }, undefined, 'p9')).catch(() => ({ status: 500 })).finally(() => place?.release?.()) };
  };
  const answered = []; // told the chat once its answer is delivered (server.mjs: pr-wake.mjs's held news goes along)

  // perms (internal, hands_off): the key whose permissions list this Ask's answer becomes. held: a front chat worker's Ask,
  // kept from the user (no list, no bell) until the front chat's back lane answers it or shows it (release).
  function ask(caller, args, perms, held) {
    if (!on()) return OFF;
    const { question, recommended, options, why, pick, ticked, merges } = args ?? {};
    if (!words(question, QUESTION_MAX)) return { error: 'request-refused', detail: 'question: 1 to ' + QUESTION_MAX + ' characters.' };
    if (recommended !== undefined && !words(recommended, OPTION_MAX)) return { error: 'request-refused', detail: 'recommended: 1 to ' + OPTION_MAX + ' characters.' };
    if (options !== undefined && (!Array.isArray(options) || !options.length || options.length > OPTIONS_MAX || !options.every((o) => words(o, OPTION_MAX))))
      return { error: 'request-refused', detail: 'options: 1 to ' + OPTIONS_MAX + ', each 1 to ' + OPTION_MAX + ' characters.' };
    if (why !== undefined && !words(why, WHY_MAX)) return { error: 'request-refused', detail: 'why: 1 to ' + WHY_MAX + ' characters.' };
    if (pick !== undefined && !['one', 'some'].includes(pick)) return { error: 'request-refused', detail: 'pick: one or some.' };
    if (merges !== undefined && (typeof merges !== 'string' || !PR_URL.test(merges))) return { error: 'request-refused', detail: 'merges: a GitHub PR link, https://github.com/<owner>/<repo>/pull/<number>.' };
    const some = pick === 'some' || perms !== undefined;
    if (some && !options) return { error: 'request-refused', detail: 'pick some: options to tick.' };
    if (ticked !== undefined && (!some || !Array.isArray(ticked) || !ticked.every((o) => options.includes(o)))) return { error: 'request-refused', detail: 'ticked: some of options, with pick some.' };
    // A permissions list is only ever the user's: no timer, whatever was asked.
    let fallback = null, minutes = null;
    if (perms === undefined && args?.ifNoAnswer !== 'wait') {
      const none = args?.ifNoAnswer, refused = (detail) => ({ error: 'request-refused', detail: 'ifNoAnswer: ' + detail });
      if (!none || typeof none !== 'object' || Array.isArray(none)) return refused('wait, or { choice, minutes }: what you go with when no answer comes. wait for anything that cannot be undone, and money, merges, sudo, logins, hardware and deleting.');
      fallback = none.choice ?? ((some && ticked?.length ? ticked.join('\n') : null) ?? recommended); minutes = none.minutes ?? MINUTES;
      if (!words(fallback, CHOICE_MAX)) return refused('choice: 1 to ' + CHOICE_MAX + ' characters, or give recommended.');
      if (!Number.isInteger(minutes) || minutes < 1 || minutes > MINUTES_MAX) return refused('minutes: 1 to ' + MINUTES_MAX + ', whole.');
    }
    const me = chat.info(caller);
    if (!me) return { error: 'chat-not-found' };
    prune();
    if (db.prepare(`SELECT count(*) AS n FROM asks WHERE chat = ? AND act IS NULL AND (${OPEN} OR state = 'held')`).get(caller).n >= OPEN_MAX)
      return { error: 'asks-full', detail: 'This chat has ' + OPEN_MAX + ' open Asks. Withdraw one you no longer need (withdraw_ask), or wait for an answer.' };
    const id = randomUUID();
    // mode: the asker's, so a chat opened in its place (deliver) works no wider than the user let it.
    db.prepare("INSERT INTO asks (id, chat, folder, project, provider, question, recommended, options, why, at, state, mode, ticked, perms, fallback, minutes, due, merges) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)")
      .run(id, caller, me.folder ?? '', me.project ?? null, me.provider, question.trim(), recommended?.trim() ?? null, options ? JSON.stringify(options.map((o) => o.trim())) : null, why?.trim() ?? null, now(), held ? 'held' : 'open',
        me.mode ?? chat.lastMode?.(caller) ?? null, some ? JSON.stringify((ticked ?? []).map((o) => o.trim())) : null, perms ?? null,
        fallback?.trim() ?? null, minutes, fallback === null || held ? null : now() + minutes * MINUTE, merges?.toLowerCase() ?? null); // held: its time starts when the user sees it (release)
    if (!held) { push(id); arm(); isOpen(id); }
    return { askId: id, detail: 'Asked. Keep working on what it does not touch: the answer comes into this chat as a message from the user.'
      + (fallback === null ? '' : ` With none ${minutes} min after the user sees it, P9 tells you to go on with your choice. Going on sooner: chose_ask.`) };
  }

  // P9's own question to the user about a chat, there with Asks off too: P9 waits for its answer. No timer.
  function raise(about, { question, options, why, act }) {
    const me = chat.info(about), id = randomUUID();
    db.prepare("INSERT INTO asks (id, chat, folder, project, provider, question, options, why, at, state, act) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'open', ?)")
      .run(id, about, me.folder, me.project ?? null, me.provider, question, JSON.stringify(options), why ?? null, now(), JSON.stringify(act));
    push(id); isOpen(id);
    return id;
  }
  const raised = (match) => db.prepare(`SELECT id, act FROM asks WHERE act IS NOT NULL AND ${OPEN}`).all().map((r) => ({ id: r.id, act: JSON.parse(r.act) })).filter((r) => match(r.act));
  // Nothing left to decide (the link it was about is gone): taken back by P9.
  const lower = (match) => raised(match).filter(({ id }) => close(id, "state = 'withdrawn', withdrawnBy = 'p9'", []) && (push(id), true)).map((r) => r.act);

  // P9 saw a pull request merged: the Asks to merge it (merges, set by the asker, never read from the words) are settled,
  // whoever asked. Each asker is told, which starts no turn. One whose answer is being delivered is left to it.
  function merged(repo, number) {
    for (const { id, chat: asker, question } of db.prepare("SELECT id, chat, question FROM asks WHERE merges = ? AND state IN ('open', 'held')").all(`https://github.com/${repo}/pull/${number}`.toLowerCase())) {
      if (!close(id, "state = 'withdrawn', withdrawnBy = 'merged'", [])) continue;
      push(id); told('changed', get(id));
      if (chat.info(asker)) chat.remark?.(asker, `Pull request #${number} was merged, so your Ask closed and no answer comes: ` + question).catch(() => {});
    }
  }

  // The pull requests the Asks on the user's list would merge, each once: what P9 looks up (delegate.mjs prWatch).
  const merging = () => db.prepare("SELECT DISTINCT merges FROM asks WHERE merges IS NOT NULL AND state = 'open'").all().map((r) => r.merges);

  // by: 'agent' (withdraw_ask: the asker, or a chat above it) or 'user' (the UI's dismiss). An asker that did not do it is told.
  function withdraw(id, by, caller) {
    const r = get(id);
    if (!r) return { status: 404, error: 'ask-not-found' };
    if (by === 'agent' && (r.act !== null || (r.chat !== caller && !leads(caller, r.chat)))) return { status: 403, error: 'not-your-ask', detail: 'Only the chat that asked, or a chat above it, withdraws it.' };
    if (by === 'agent' && r.chat !== caller && chat.lock?.(caller).on) return { status: 409, error: 'agent-lock-on' };
    if (!close(id, "state = 'withdrawn', withdrawnBy = ?", [by])) return taken(id);
    push(id);
    told(by === 'user' && r.act === null ? 'dismissed' : 'changed', get(id));
    if (r.act !== null) { const act = JSON.parse(r.act); acts[act.kind]?.(act, null, r); }
    else if (by === 'user' && chat.info(r.chat)) {
      const line = 'The user dismissed your Ask without answering it: ' + r.question + '\n\nThat is not an answer: not a yes and not a no, and none will come. Do nothing that needed a yes; go on with the rest.';
      // It may have ended its turn to wait, or be about to, so it is told in its running turn, else in one P9 starts (after
      // this turn, for an agent that takes nothing in the middle of one). Where P9 may start none (room), or the agent went on
      // with its choice and waits for nothing, it is a remark: in the running turn, else with the chat's next message.
      const { tell } = r.chosen === null ? room(r.chat) : {}, running = chat.info(r.chat).state === 'turn';
      void (async () => {
        let sent = await tell?.(line);
        if (running && sent?.status === 409) sent = await chat.prompt(r.chat, { text: line, when: 'queue' }, undefined, 'p9').catch(() => null);
        if (!(sent?.status < 300)) await chat.remark?.(r.chat, line);
      })().catch(() => {});
    }
    // Starts no turn: the chat above it may archive or stop it next.
    else if (by === 'agent' && r.chat !== caller) chat.remark?.(r.chat, 'A chat above yours withdrew your Ask, so no answer comes: ' + r.question).catch(() => {});
    return { ask: shown(get(id)) };
  }

  // The agent went on without the user's answer: what it went with, shown on the Ask, which stays open.
  function chose(caller, { askId, choice, why } = {}) {
    if (!words(choice, CHOICE_MAX)) return { error: 'request-refused', detail: 'choice: 1 to ' + CHOICE_MAX + ' characters.' };
    if (why !== undefined && !words(why, WHY_MAX)) return { error: 'request-refused', detail: 'why: 1 to ' + WHY_MAX + ' characters.' };
    const r = get(askId);
    if (!r) return { error: 'ask-not-found' };
    if (r.chat !== caller || r.act !== null) return { error: 'not-your-ask', detail: 'Only the chat that asked says what it went with.' };
    if (r.perms !== null) return { error: 'request-refused', detail: 'Only the user ticks a permissions list.' };
    if (!db.prepare("UPDATE asks SET chosen = ?, chosenWhy = ?, chosenAt = ?, chosenBy = 'agent', due = NULL WHERE id = ? AND state IN ('open', 'held')").run(choice.trim(), why?.trim() ?? null, now(), askId).changes) {
      const { status, ...out } = taken(askId); return out; }
    if (r.state === 'open') { push(askId); told('changed', get(askId)); }
    return { ask: shown(get(askId)), detail: 'The Ask shows it and stays open. The user keeps it or picks another; either comes here as a message.' };
  }

  // The timer: each Ask past its due is given its fallback as the choice, and its agent told. due goes a minute on before the
  // send, so a crash or a refused send tries again, and is cleared once the send is taken: a chat that then fails to start
  // is told once, and the Ask waits for the user. It never waits in a queue: an answer
  // steered into the turn would pass it there. So behind an approval or question, or in a turn that takes no steering, it
  // tries again in a minute, with no choice on the Ask until the agent is told it. An answer being delivered is left alone: if
  // that fails the Ask opens again, and arms again.
  let timer = null, firing = false;
  function arm() {
    clearTimeout(timer);
    const next = db.prepare("SELECT min(due) AS due FROM asks WHERE state = 'open'").get().due;
    if (next === null) return;
    // P9's own timer, not the request's that armed it: a phone signed out later must not stop it.
    timer = authority.exit(() => setTimeout(() => run().catch(() => {}), Math.max(0, Math.min(next - now(), MINUTE))));
    timer.unref?.();
  }
  async function run() {
    if (firing) return;
    firing = true;
    try {
      const next = db.prepare("SELECT * FROM asks WHERE state = 'open' AND due <= ? ORDER BY due LIMIT 1"), cutoff = now();
      for (let r = next.get(cutoff); r; r = next.get(cutoff)) {
        const { never, tell } = room(r.chat), due = (when) => db.prepare('UPDATE asks SET due = ? WHERE id = ?').run(when, r.id);
        // It waits for the user, whose answer opens a chat in the place of one that is gone (deliver).
        if (never) { due(null); push(r.id); continue; }
        due(now() + MINUTE);
        if (!tell) continue;
        const fresh = r.chosen === null;
        if (fresh) db.prepare("UPDATE asks SET chosen = fallback, chosenAt = ?, chosenBy = 'timer' WHERE id = ?").run(now(), r.id);
        const line = `[p9] No answer yet to your Ask: ${r.question}\n\nGo on with: ${r.chosen ?? r.fallback}\n\nThis is P9's timer (your ifNoAnswer), not the user's answer or approval. The Ask stays open and the user can still change it.`;
        const sent = await tell(line);
        if (sent.status < 300) due(null);
        else if (fresh) db.prepare("UPDATE asks SET chosen = NULL, chosenAt = NULL, chosenBy = NULL WHERE id = ? AND state = 'open' AND chosenBy = 'timer'").run(r.id);
        if (sent.status < 300 && get(r.id).state === 'open') { push(r.id); told('changed', get(r.id)); }
      }
    } finally { firing = false; arm(); }
  }

  // What the agent reads. With a choice on the Ask, the answer says whether it stands: the same words keep it.
  function answerText(r, text, via) {
    const who = via === 'capcom' ? FRONT_NAME : 'The user';
    const from = via.startsWith('widget:') ? '\n\n(answered from ' + via.slice(7) + ')' : via === 'capcom' ? '\n\n(answered by your ' + FRONT_NAME + ' chat, not the user)' : '';
    const said = r.chosen === null ? text + from + (r.perms === null ? '\n\nIf you already went another way, say so before you redo anything.' : '')
      : kept(r, text) ? `${who} kept your choice: ${r.chosen}${from}\n\nNothing needs redoing.`
      : `${who} picked: ${text}${from}\n\nYou went with: ${r.chosen}\n\nChange it, as a follow-up fix.`;
    return 'Answer to your Ask: ' + r.question + '\n\n' + said;
  }

  // Delivery is the user's own message (chat.prompt with no sender, as Send and the user's scheduled prompts are): auto
  // steers into a running turn (one without steering takes it at the turn's end), starts one in an idle chat and resumes a
  // stopped one. While the agent waits on an approval or question there (info().asks), it waits for the turn's end
  // instead: a message steered in declines those, and the user answering from a list never saw them.
  // A chat that is archived, gone or moved gets a new chat in its folder that carries the work on, in the asker's mode.
  async function deliver(r, text, via) {
    // The front chat's answer goes as the user's does, but it is not the user's word (chat.relay, links.mjs).
    const send = (to, body) => (via === 'capcom' && chat.relay ? chat.relay(to, body) : chat.prompt(to, body));
    const there = chat.info(r.chat), gone = !there || there.archived || ['moving', 'moved'].includes(there.state);
    if (!gone) {
      let sent = await send(r.chat, { text, ...(there.asks?.length && { when: 'queue' }) });
      if (sent.status === 409 && !['chat-archived', 'moving', 'moved'].includes(sent.error)) sent = await send(r.chat, { text, when: 'queue' });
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
    const act = r.act !== null && JSON.parse(r.act);
    const delivered = await (async () => { const did = act ? await acts[act.kind]?.(act, text, r) : answerText(r, text, via);
      return typeof did === 'string' ? deliver(r, did, via) : did ?? { error: 'not-delivered' }; })().catch((error) => ({ error: error?.message ?? 'not-delivered' }));
    if (delivered.error) { // not delivered: open again, and say so to every window, so the user can answer once more
      db.prepare("UPDATE asks SET state = 'open', answer = NULL, answeredAt = NULL, via = NULL, closed = NULL WHERE id = ?").run(id);
      push(id);
      arm();
      told('changed', get(id));
      return { status: delivered.status ?? 409, error: delivered.error };
    }
    db.prepare("UPDATE asks SET state = 'answered' WHERE id = ?").run(id);
    for (const hook of answered) void Promise.resolve(hook(delivered.chat)).catch(() => {});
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
    return { on: on(), ...(!warm.on() && { warm: false }), asks: rows.map((r) => ({ ...shown(r), title: chat.info(r.chat)?.title ?? null, age: now() - r.at })) };
  }
  // The Settings switches: Asks (value), or keeping waiting chats warm (keep), one a call.
  const setOn = (value, keep) => {
    const [key, set] = keep === undefined ? ['asks', value] : ['keep-warm', keep];
    if (typeof set !== 'boolean' || (keep !== undefined && value !== undefined)) return { status: 400, error: 'request-refused' };
    db.prepare('INSERT INTO prefs (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').run(key, set ? 'on' : 'off');
    return key === 'asks' ? { on: on() } : { warm: warm.on() };
  };
  // A held Ask, shown to the user (the front chat's lane could not answer it). held(id): its row while held, else null.
  const held = (id) => { const r = get(id); return r?.state === 'held' ? r : null; };
  const release = (id) => { if (db.prepare("UPDATE asks SET state = 'open', due = CASE WHEN chosen IS NULL THEN ? + minutes * ? END WHERE id = ? AND state = 'held'").run(now(), MINUTE, id).changes) { push(id); arm(); isOpen(id); } };
  // Every Ask a chat had open or held at before, withdrawn by P9 (another chat started it, and it was archived: nobody is left to need the answer).
  const closeAll = (one, before) => { for (const { id, state } of db.prepare("SELECT id, state FROM asks WHERE chat = ? AND at <= ? AND state IN ('open', 'held')").all(one, before))
    if (close(id, "state = 'withdrawn', withdrawnBy = 'p9'", [])) { if (state === 'held') unseen.add(id); push(id); } };
  // ponytail: the held Asks closeAll took, whose alert is still to come if reopen shows them. In memory: brought back after a restart, one opens with no alert.
  const unseen = new Set();
  const openOf = (one) => db.prepare("SELECT id, question FROM asks WHERE chat = ? AND state = 'open' ORDER BY at LIMIT 1").get(one) ?? null;
  // That chat brought back: what closeAll took is open again, its time started over. A held one too, now shown to the user, as
  // no lane is told of it again. Not P9's own questions (act): lower took those back for good.
  const reopen = (one) => { for (const { id } of db.prepare("SELECT id FROM asks WHERE chat = ? AND act IS NULL AND state = 'withdrawn' AND withdrawnBy = 'p9'").all(one)) {
    db.prepare("UPDATE asks SET state = 'open', withdrawnBy = NULL, closed = NULL, due = CASE WHEN chosen IS NULL THEN ? + minutes * ? END WHERE id = ?").run(now(), MINUTE, id);
    push(id); told('changed', get(id)); arm(); if (unseen.delete(id)) isOpen(id); } };
  // What an agent may withdraw (withdraw_ask) on these chats: list_chats shows a lead its workers' ones, and an archive says which it took.
  const openIn = (chats) => db.prepare("SELECT id, chat, question FROM asks WHERE act IS NULL AND state IN ('open', 'held') ORDER BY at").all().filter((r) => chats.includes(r.chat));
  // The Asks that wait on the user: one its agent already went on from waits for nothing.
  const waiting = () => db.prepare("SELECT id, chat FROM asks WHERE state = 'open' AND chosen IS NULL").all();
  // A question the chat still waits on: not one it went on from with its own choice, nor P9's own.
  const unanswered = (one) => Boolean(db.prepare("SELECT 1 FROM asks WHERE chat = ? AND state = 'open' AND chosen IS NULL AND act IS NULL LIMIT 1").get(one));
  const perms = (key) => JSON.parse(db.prepare('SELECT value FROM prefs WHERE key = ?').get('perms:' + key)?.value ?? '[]');
  arm();
  return { ask, raise, raised, lower, chose, merging, merged, withdraw, answer, list, setOn, perms, held, release, closeAll, reopen, openIn, openOf, unanswered, waiting, opened: (hook) => { openedHooks.add(hook); }, warm, gate, onAnswered: (hook) => answered.push(hook), stop: () => clearTimeout(timer) };
}
