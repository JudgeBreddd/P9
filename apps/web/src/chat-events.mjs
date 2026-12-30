// One daemon event applied to one chat's state: its blocks, tool rows, waiting messages, asks and settings. Shared by
// every screen that draws a chat; what a screen does beyond the chat's own state comes in through on (all optional):
// turn(s) a user turn counted, macroList(s, project) the macro card's list, modes(s, modes) the agent's mode list,
// lists(agent, at, model, pickers) the newest model lists, commands(agent, list) its slash commands, usage() and
// queue() after a turn, deleted(s) the chat removed.
import { imgSrc, agentWarning, toolImages, exitTag, upKept, folderTakes, mergeRun as mergeRuns, cutText, grow, inputText, textIn, stopSaid } from './helpers.mjs';
import { applyCard, isReport } from './pinned.mjs';
import { diffRows, diffCreated, diffDeleted, diffLine } from './composer.mjs';
import { NOT_USE, raises, TAIL_MAX } from '../../../packages/protocol/index.mjs';

// P20: a chat loads its newest TAIL events, and each Show earlier reads the TAIL before the oldest one loaded: one read
// each, the most the daemon gives (TAIL_MAX). Every screen pages a chat with these, so the old Chat screen and /next agree.
export const TAIL = TAIL_MAX;
// A history read's answer: s.more is the first cursor loaded when older events were left out (undefined: the chat is whole);
// s.early, the older events that came along anyway (cards, the latest mode, plan and commands), so Show earlier does not add
// them twice. A daemon without tail sends no more, and the chat loads whole.
export function tailed(s, body) {
  const from = body.more?.[s.id];
  s.more = from;
  s.early = new Set([...(s.early ?? []), ...(from === undefined ? [] : body.events.filter(e => e.conversation === s.id && e.cursor < from).map(e => e.cursor))]);
}
// Show earlier's read: the TAIL events before the oldest one loaded.
export const earlierAsk = s => ({ after: 0, only: [s.id], until: s.more - 1, tail: TAIL });
// The page's events not loaded already (s.early).
export const earlierEvents = (s, body) => body.events.filter(ev => !s.early?.has(ev.cursor));
// One older page goes in front of s's events. old: a fresh state the page's events were applied to (each screen rebuilds it
// with its own applyEvent hooks). Then tailed(s, body) with the page's answer.
export function prependPage(s, old) {
  // O267b: updates whose call was not loaded yet (s.loose, oldest first: this page's, then the newer ones) go on the
  // call's row here, before the repeat's below, so they apply in the order they came; the rest wait for an older page.
  const loose = new Map(old.loose ?? []);
  for (const [id, l] of s.loose ?? []) loose.set(id, [...(loose.get(id) ?? []), ...l]);
  for (const e of old.events) { const l = e.t === 'tool' && loose.get(e.id); if (!l) continue; loose.delete(e.id); putLoose(e, l); }
  s.loose = loose;
  // A call sent again after a compaction can have its first on this page and its second below: one row, where it
  // first ran. The newer row came from the repeated call, which the live rules skip, so only its own updates (ups) go on
  // the older row, by the live rule (toolUpdate); what the repeated call alone carried is not added.
  const below = new Map(s.events.filter(e => e.t === 'tool' && e.id != null).map(e => [e.id, e]));
  old.events = old.events.map(e => {
    const n = e.t === 'tool' && below.get(e.id); if (!n) return e;
    s.events.splice(s.events.indexOf(n), 1);
    const row = { ...e, ups: [...(e.ups ?? []), ...(n.ups ?? [])] };
    for (const d of n.ups ?? []) toolUpdate(row, d);
    return row;
  });
  // A switch at the page's end and the switch straight back that starts the drawn part are a cancelled switch: no divider.
  const out = old.events.at(-1), home = s.events[0];
  if (out?.t === 'switched' && home?.t === 'switched' && agentKey(out.from, out.fromProfile) === agentKey(home.to, home.profile)) { old.events.pop(); s.events.shift(); }
  // What was written for a switch at this page's end goes on its divider (case 'handing'), and on no older page's.
  if (s.wrote) { const sw = old.events.findLast(e => e.t === 'switched'); if (sw) sw.wrote = s.wrote; }
  s.wrote = old.wrote;
  s.switchedAt = Math.max(s.switchedAt ?? 0, old.switchedAt ?? 0); // the newest switch
  s.owed ??= old.owed;
  // One plan, the newest: a page's older plan goes when the drawn part has one (a cleared one too).
  if (s.events.some(e => e.t === 'plan')) old.events = old.events.filter(e => e.t !== 'plan');
  s.events = [...old.events, ...s.events];
  if (old.pics) s.pics = { ...old.pics, ...s.pics };
}
// O73: who a message not typed by the user came from (a user event's info: the sending chat's ID, 'p9', or true): its
// title when it sent (fromTitle), else titleOf(id) (its title now), else "a deleted chat"; P9's own notes say P9.
export const senderName = (id, title, titleOf = () => null) =>
  title || (id === 'p9' ? 'P9' : titleOf(id)) || (typeof id === 'string' ? 'a deleted chat' : 'another chat');

export const mergeRun = (s, run) => { s.mruns = mergeRuns(s.mruns || [], run); };
const toolDiff = content => { const rows = diffRows(content, 200); return rows.length ? rows : null; };
// What an approval's card shows of its change: diff (its first 200 lines, each file named), left (how many more there are)
// and files (the paths the request names that those lines do not).
const askDiff = call => {
  const list = x => Array.isArray(x) ? x : [], all = diffRows(list(call?.content), Infinity, true), diff = all.slice(0, 200), raw = call?.rawInput;
  const seen = new Set(diff.filter(([k]) => k === 'file').map(([, p]) => p));
  const files = [...list(call?.content).filter(c => c?.type === 'diff' && !seen.has(c.path)).flatMap(c => [c.path, c._meta?.from]), ...list(call?.locations).map(l => l?.path), raw?.file_path, raw?.notebook_path];
  return { diff, left: all.length - diff.length, files: [...new Set(files)].filter(p => typeof p === 'string' && p && !seen.has(p)) };
};
// Chat files: the files an edit call (Write, Edit, NotebookEdit; ACP kind edit, both adapters) wrote, from its rawInput, locations
// and diffs, as the agent named them (absolute, or relative to the chat's folder). Created: a diff that made its file (diffCreated), else a Write.
// Deleted: a v2 diff that removed it (diffDeleted); an update with no diff for it keeps the mark it had,
// a later diff for it decides again; across calls the newest write's mark wins.
// ponytail: a Write over a file that was already there, with no diff, reads as created.
// Each file keeps its own line diff for the Changes tab (an update with no content keeps the one it had).
// ponytail: up to 2,000 rows a file, against the chat's 200.
const editFiles = (d, tool) => {
  if (tool.kind !== 'edit') return tool.files;
  const diffs = (Array.isArray(d.content) ? d.content : []).filter(c => c?.type === 'diff' && typeof c.path === 'string');
  const rows = p => { const r = diffRows(diffs.filter(c => c.path === p), 2000); return r.length ? r : tool.files?.find(f => f.path === p)?.diff; };
  const paths = [d.rawInput?.file_path, d.rawInput?.notebook_path, ...(Array.isArray(d.locations) ? d.locations.map(l => l?.path) : []), ...diffs.map(c => c.path), ...(tool.files ?? []).map(f => f.path)].filter(p => typeof p === 'string' && p);
  const was = p => tool.files?.find(f => f.path === p), created = p => { const c = diffs.find(c => c.path === p); return c ? diffCreated(c) : was(p)?.created ?? /^Write\b/.test(tool.title); };
  const deleted = p => { const c = diffs.find(c => c.path === p); return c ? diffDeleted(c) : !!was(p)?.deleted; };
  // Create PR: a rename's old path (the diff's _meta.from: git's, absolute and unquoted by the daemon) goes with the file.
  const from = p => { const c = diffs.find(c => c.path === p); return c ? c._meta?.from : was(p)?.from; };
  // Where Changes > Open in Dev puts the cursor (diffLine): the file's first diff in the call, from the line the call's locations
  // report for it. The reported line is kept (at), since it may come with the call and the diff with a later update.
  const at = p => (Array.isArray(d.locations) ? d.locations : []).find(l => l?.path === p && Number.isSafeInteger(l.line))?.line ?? was(p)?.at;
  const line = p => { const c = diffs.find(c => c.path === p); return c ? diffLine(c, at(p)) : was(p)?.line ?? at(p); };
  return paths.length ? [...new Set(paths)].slice(0, 50).map(p => ({ path: p, created: created(p), ...(deleted(p) && { deleted: true }), ...(typeof from(p) === 'string' && { from: from(p) }), diff: rows(p), line: line(p), ...(at(p) !== undefined && { at: at(p) }) })) : tool.files;
};
const toolText = content => cutText(textIn(content));
// Plan view: Claude's plan-mode plan (ExitPlanMode: the adapter's "Approve Plan" call, kind switch_mode), kept whole.
const planText = (d, kind = d?.kind) => kind === 'switch_mode' && d.content?.filter(c => c.type === 'content' && c.content?.type === 'text').map(c => c.content.text).join('\n').slice(0, 200000) || undefined;
// One tool_call_update on its row, the live rule. ups: the row's own updates, so Show earlier can put them on the row where
// the call first ran, after a compaction sent it again. A run of streamed pieces is kept as one (cut as the row cuts it, grow),
// so a noisy command keeps one update, not thousands. ponytail: other updates are kept whole while the chat is open.
export function toolUpdate(tool, d) { if (typeof d.status === 'string') tool.status = d.status; if (d.title) tool.title = String(d.title); if (typeof d.kind === 'string') tool.kind = d.kind; tool.files = editFiles(d, tool); const input = inputText(d.rawInput); if (input) tool.input = input; if (d._meta?.['p9/append'] === true) tool.output = grow(tool.output ?? '', textIn(d.content)); else if (d.content) { tool.diff = toolDiff(d.content); tool.output = toolText(d.content); tool.images = toolImages(d.content); tool.plan = planText(d, tool.kind) || tool.plan; } const exit = exitTag(d._meta?.['p9/exit']); if (exit) tool.exit = exit; }
// Updates kept for a row not drawn yet (s.loose) go on it one by one, each under the guard every event
// has (the caller's try), so a malformed one is skipped and the rest still apply, on this Show earlier and every later one.
// Only one a row could take is kept (tried on a blank row), as a drawn row keeps only those (its ups, after toolUpdate).
function putLoose(tool, list) { for (const d of list) try { toolUpdate(tool, d); upKept(tool.ups ??= [], d); } catch {} }
const rowTakes = d => { try { toolUpdate({ t: 'tool' }, d); return true; } catch { return false; } };
// Another agent's rows (a background Agent's commands, marked with the call that started it) can land between the
// pieces of one reply. A piece of the same message (messageId) goes back onto that reply, so its rows sit after it and
// a fenced block is never cut in two. The reply's own rows, or anything else between, still start a new block. A back-lane
// turn (lane) is not drawn where it lands, so it cuts nothing: the next piece joins what came before it.
const sameReply = (events, mid) => { if (mid == null) return null; for (let i = events.length - 1; i >= 0; i--) { const e = events[i]; if (e.t === 'agent') return e.mid === mid ? e : null; if (!(e.t === 'tool' && e.sub) && e.t !== 'lane') return null; } return null; };
// Why a held message the daemon hands back unsent goes into the box with its files: taken back, cancelled by a Stop, or
// stopped (the chat closed, stopped or exited before its turn). Anything else is told as not sent.
// Only the user's own: one another chat or P9 sent (from) is told as not sent, never put in the user's box.
const BACK = ['removed', 'cancelled', 'stopped'];
// A question form's reply, for both screens. vals: the form's fields by name (f<i>; a multi's boxes f<i>~<j>, there when
// ticked); touched: the names of the fields the user changed. An untouched optional field is left out: no answer is not
// '', [] or the first choice. A text or multi field the user touched sends its '' or [] as given; a choice's '' is the
// "No answer" option, never a value (formSpec refuses '' choices). A number box is read trimmed: spaces alone are blank,
// never Number('  '), which is 0.
export function answerContent(fields, vals, touched) {
  const content = [];
  fields.forEach((f, i) => {
    const num = f.type === 'number' || f.type === 'integer', raw = vals['f' + i] ?? '';
    const v = f.kind === 'multi' ? f.options.filter((o, j) => vals[`f${i}~${j}`] !== undefined).map(o => o[0]) : num ? raw.trim() : raw;
    const empty = v === '' || (Array.isArray(v) && !v.length);
    if (!f.required && empty && (f.kind === 'radio' || num || !touched?.has('f' + i))) return;
    content.push([f.key, v === '' ? v : num ? Number(v) : f.type === 'boolean' ? v === 'true' : v]);
  });
  return Object.fromEntries(content);
}
export const toBox = (d) => BACK.includes(d?.why) && !d.from;
// Applies one daemon event to the chat s; returns s when a turn ended (so queued messages can go). on: what the window
// does beyond the chat. into: s holds Show earlier's older blocks; those count no turn, set no shared model list and
// remove no chat (on.turn, on.lists, on.deleted), while the macro, mode, command, usage and queue hooks still run.
// The user's own message: not one an agent or P9 sent (from), a note (info) or a command (the goal buttons). As chat.mjs list's said.
const mine = d => !d.from && !d.info && !d.command;
// A switched chat (the daemon's switch): what of a chat is its agent's own, and so changes with the agent. lastEnd: the cache clock runs from the agent's own last output.
export const SWITCHED = ['models', 'modelsAt', 'pickers', 'pick', 'modelPick', 'modePick', 'unoffered', 'model', 'session', 'context', 'commands', 'lastEnd'];
// An agent as the daemon tells them apart (agents.mjs agentKey): a profile's other model is another agent.
export const agentKey = (agent, profile) => (profile ? `profile:${profile.id}/${profile.model}` : agent);
// The chat list's order, the old panel's and /next's: pinned first, then the chat the user wrote in last (said), or one
// never written in from when it was made, or the one whose turn ended or that asked something since (raised), whichever
// came later. An agent's output never moves a row. Opening a chat for you picks by said alone.
export const said = s => s.said || s.created || 0, top = s => Math.max(said(s), s.raised || 0), recent = (a, b) => !!b.pinned - !!a.pinned || top(b) - top(a);
// O(1) tool lookup per chat's events array; kept in a WeakMap so s.events stays a plain array.
const toolIndexes = new WeakMap();
const toolsOf = (events) => {
  let map = toolIndexes.get(events);
  if (!map) {
    map = new Map();
    for (const e of events) if (e.t === 'tool' && e.id != null) map.set(e.id, e);
    toolIndexes.set(events, map);
  }
  return map;
};
export function applyEvent(s, ev, into, on = {}) {
  const d = ev.data;
  // Last used, as the daemon's list counts it (History's order); a stub's older history can load after newer events.
  if (!NOT_USE.includes(ev.type) && !d?._meta?.['p9/ledger']) s.used = Math.max(s.used || 0, ev.at); // The front chat's bar is not use
  if (raises(ev.type, d)) s.raised = Math.max(s.raised || 0, ev.at);
  const last = s.events[s.events.length - 1], notice = text => s.events.push({ t: 'notice', text });
  const settle = () => { s.working = s.prompted = s.compacting = false; s.turnAt = s.pending = null; if (s.events.some(e => e.t === 'approval' || e.t === 'question')) s.events = s.events.filter(e => e.t !== 'approval' && e.t !== 'question'); };
  // The guess at the user's next message (session_info_update below) is spent once anything newer is said here.
  if (s.guess && (['user', 'note', 'uncapped'].includes(ev.type) || (ev.type === 'update' && ['agent_message_chunk', 'agent_thought_chunk', 'tool_call'].includes(d.sessionUpdate)))) s.guess = null;
  // A message takes the handover an agent switched to is owed (case 'switched'), and gives it back when it failed or never
  // reached the agent, as the daemon does (oweHandover). A steer or a typed command takes none.
  const untake = () => { if (s.took) { s.owed = s.took.was; s.took = null; } };
  switch (ev.type) {
    case 'user': if (mine(d) && !d.held?.length) s.said = Math.max(s.said || 0, ev.at); if (typeof d.note === 'string') s.events.push({ t: 'user', text: d.note.trim(), at: ev.at, info: 'p9' }); if (!d.steered && !/^\s*\/[\w-]+(\s|$)/.test(d.text ?? '')) { s.took = { was: s.owed }; s.owed = false; } if (typeof d.woken === 'string') s.events.push({ t: 'notice', text: 'Woken: ' + d.woken, woken: true }); else s.events.push({ t: 'user', text: d.text, images: d.images, files: d.files, at: ev.at, ...(ev.cursor != null && { cur: ev.cursor }), ...(d.ask && { ask: d.from ?? true }), ...(d.info && { info: d.from ?? true }), ...(d.from && { from: d.from, fromTitle: d.fromTitle }), ...(d.repeat === true && { repeat: true }) }); if (d._meta?.['p9/fork']) break; if (!s.profile?.gone) s.state = 'running'; s.turnAt = s.prompted && s.turnAt || ev.at; s.working = s.prompted = s.sent = true; if (!into) on.turn?.(s);
      if (Array.isArray(d.held)) s.held = s.held?.filter(h => !d.held.includes(h.id)); if (typeof d.macro === 'string') on.macroList?.(s, d.macroProject); break; // a macro's message recorded marks the last run
    // A message the daemon holds for this turn (composer.mjs), and its going back: taken back with its x or by a
    // cancel (loadChat puts the text back in the box), or not sent at all.
    case 'held': if (mine(d) && !d.again) s.said = Math.max(s.said || 0, ev.at); (s.held ||= []).push({ id: d.id, text: d.text, when: d.when, at: ev.at, ...(d.info && { info: true }), ...(d.fixed && { fixed: true }), ...(d.compacting && { compacting: true }), ...(d.from && { from: d.from, fromTitle: d.fromTitle }) }); break;
    case 'macro': if (d?.run?.id) { mergeRun(s, d.run); if (d.run.state === 'running') on.macroList?.(s); } break; // a macro run's start and its end (the card's rows); running marks the last run
    case 'held-text': for (const h of s.held || []) if (h.id === d.id) { h.text = d.text; if (d.when) h.when = d.when; } break;
    // P9 kept an idle chat's cache warm (its hour starts again), or compacted the chat: one line, updated in place.
    case 'idle-compacting': s.compacting = true; break; // P9 started it; idle-compact is its end, and a stop ends it too
    case 'warm': case 'idle-compact': {
      s.compacting = false;
      if (ev.type === 'idle-compact') for (const h of s.held || []) delete h.compacting; // over: what waits goes now
      if (d.off) break; // it did not work: nothing to show
      s.lastEnd = ev.at;
      const k = n => Math.round(n / 1000) + 'k';
      const line = ev.type === 'warm' ? { t: 'notice', warm: true, text: 'Kept warm ' + (d.n === 1 ? 'once' : d.n + ' times') + ' while ' + (d.idle ? 'idle' : 'waiting') }
        : { t: 'notice', text: 'Compacted while idle, ' + k(d.from) + (d.to ? ' to ' + k(d.to) : '') + ' · ' + new Date(ev.at).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }) };
      if (last?.warm) s.events[s.events.length - 1] = line; else s.events.push(line);
      break;
    }
    // A front chat's back-lane turn: the worker events it took and its reply, a row of the back lane's line.
    case 'lane': s.events.push({ t: 'lane', events: Array.isArray(d.events) ? d.events : [], reply: d.reply ?? '', at: ev.at }); break;
    // A note from another chat that waits for this chat's next message: shown where it arrived; it started nothing.
    case 'note': s.events.push({ t: 'user', text: d.text, at: ev.at, info: d.from ?? true, fromTitle: d.fromTitle }); break;
    // P9 speaking to the user, not to the agent: with no sender it stays in the thread, under P9's name.
    case 'uncapped': s.events.push({ t: 'user', text: d.text, at: ev.at, info: true, fromTitle: 'P9' }); break;
    case 'unheld': if (!s.held?.some(h => h.id === d.id)) untake(); /* the turn's own message, handed back */ s.held = s.held?.filter(h => h.id !== d.id); if (!toBox(d) && !/^(not|resum|replac|remov|dropp)ed$/.test(d.why)) notice('Not sent (' + d.why + '): ' + (d.idle ? d.text.split('\n')[0] : d.text)); break;
    case 'connected': notice('Connected over ACP'); s.state = 'running'; s.session = d.session; if (!into && d.fork != null && s.forks !== 'any') s.forks = d.fork; break; // no word (an older P9's start): the list's stands
    // The model the resumed session is really on, so a change shows (the Model pill follows the config event after it).
    case 'resumed': if (!into && d.fork != null && s.forks !== 'any') s.forks = d.fork; notice('Resumed natively (session/resume)' + (typeof d.model === 'string' ? ' on ' + d.model : '')); if (Array.isArray(d.restoreNotice) && d.restoreNotice.length) notice('Could not restore ' + d.restoreNotice.join(', ')); if (d.prompt) notice('This chat now has the new prompt. The conversation so far is kept.'); s.state = 'running'; s.session = d.session; break;
    // The mode the daemon last set for this chat (the phone's own rule), so after a restart or an update the Mode pill, and
    // the mode each message sends, are the chat's own and not a new chat's. The lock's mode is the lock's, not the chat's.
    // Taken as the daemon gave it, not checked against the catalog (it may not have answered yet, or a remote's
    // differs): the daemon only sets a mode from its own allowlist. Only what the user can pick comes from the catalog (modeMenu).
    case 'mode': if (!into && !d.lock && typeof d.name === 'string' && d.name) s.mode = d.name; break;
    // The chat goes on with another agent (the daemon's switch): a divider where it happened. From here the chat's agent,
    // profile and mode are the new one's. Its lists, picks and context were the old agent's: they stay with the divider,
    // and a switch straight back to that agent with nothing said between (a cancelled switch) puts them back and takes
    // the divider away. The event is kept whole (its handover text is what the new agent is given). An older page (into)
    // only draws its dividers.
    case 'switched': {
      s.owed = !!d.handover; // nor while the new agent has not read its handover: a typed command does not take it (the daemon's handoverDue)
      s.switchedAt = ev.cursor; // Fork is offered only after the newest switch, one switched straight back included: the daemon cuts nothing above it (forkPoint)
      const undo = last?.t === 'switched' && agentKey(last.from, last.fromProfile) === agentKey(d.to, d.profile);
      if (undo) s.events.pop();
      else s.events.push({ ...d, t: 'switched', at: ev.at, ...(!into && { kept: SWITCHED.map(k => s[k]) }) });
      if (into) { s.lastEnd = 0; break; }
      SWITCHED.forEach((k, i) => { s[k] = undo ? last.kept?.[i] : undefined; });
      if (s.taken) s.taken = null; // what the last send carried was the other agent's
      s.agent = d.to; s.profile = d.profile ? { ...d.profile } : null; if (typeof d.mode === 'string') s.mode = d.mode;
      break;
    }
    // What the agent the chat left wrote for the new one (1 while it writes), kept on that switch's event for its
    // divider. With the switch on an older page it waits for that page (prependPage).
    case 'handing': case 'handover': { const w = ev.type === 'handing' ? 1 : d, sw = s.events.findLast(e => e.t === 'switched'); if (sw) sw.wrote = w; else s.wrote = w; break; }
    // machine: a page carries it to a linked machine (next/carry.mjs); none: the desktop, to its remote.
    case 'moving': settle(); s.state = 'moving'; s.carried = !!d?.machine; s.movedTo = d?.host ?? ''; notice('Moving to ' + (d?.host || 'the remote') + ': this chat is paused here.'); break;
    case 'moved': s.state = 'moved'; s.movedTo = d.host; notice('Moved to ' + d.host + '. It carries on there: ' + (d.machine ? 'open it from the chats list.' : 'switch to Remote mode (the title-bar badge) and open it.')); break;
    case 'move-failed': s.state = 'stopped'; notice('Not moved' + (d.message ? ': ' + d.message : '.') + ' Send a message to carry on here.'); break;
    // The boundary between a moved chat's imported history and this computer: the daemon takes it in stopped, in no project
    // and not archived (move.mjs), so a project or archive from the other computer's history ends here; later events apply.
    case 'moved-in': s.state = 'stopped'; s.project = null; s.archived = false; notice('Moved here from another computer. Send a message to carry on where it left off.'); break;
    // The line where a fork begins, after its copied history: where it came from. origin: that chat, and whether it was working then (msg-fork.tsx says the
    // rest: the files are shared, and the way back).
    case 'forked': s.events.push({ t: 'notice', text: 'Forked from "' + String(d.title ?? '') + '".', origin: { id: d.from, working: !!d.working, ...(d.history && { history: true }) } }); break;
    // late: the agent refused the fork at its first message, after that line was written.
    case 'from-history': if (d.imported) notice('The agent goes on from the text above, shortened if it is long, not from its own session.'); else if (d.late) notice('The agent could not fork its own session, so it got the history above as text, shortened if it is long, not its full memory.'); break;
    case 'handed-off': notice('Handed off: press Enter in the terminal to start Claude Code Remote Control, then open this session in claude.ai or the Claude app. Resume here only after you end it there.'); break;
    case 'card': case 'unpin': applyCard(s, ev.type, d); if (ev.type === 'card' && isReport(String(d.id))) s.events.push({ t: 'report', id: String(d.id), text: String(d.text ?? ''), at: ev.at }); break; // pin_card and unpin_card, pinned above the composer
    // The agent's own mode list changed (agy, chat.mjs configOf): GET /agents again, which offers only those.
    // A switch's divider names the model the new agent starts on: the agent reports its default first and a model picked
    // for that message after it, so the name follows the list until the agent's first output.
    case 'config': if (Array.isArray(d.modes)) on.modes?.(s, d.modes);
      s.modelsAt = ev.at; if (!into && !s.profile) on.lists?.(s.agent, ev.at, Array.isArray(d.model?.options) && d.model, Array.isArray(d.pickers) && d.pickers);
      if (Array.isArray(d.model?.options)) { s.models = d.model; s.model = d.model.options.find(o => o.value === d.model.current)?.name || s.model; const sw = s.events.findLast(e => e.t === 'switched'); if (sw && s.model && !(sw.toModel && s.lastEnd)) sw.toModel = s.model; if (s.modelPick === d.model.current && (s.taken === undefined || s.taken?.[''] === s.modelPick)) s.modelPick = null; }
      if (Array.isArray(d.pickers)) { s.pickers = d.pickers; for (const p of d.pickers) if (s.pick?.[p.id] === p.current && (s.taken === undefined || s.taken?.[p.id] === p.current)) delete s.pick[p.id]; }
      break;
    case 'update':
      // Claude Code also runs turns nobody prompted (the continuation after a compaction, a background task's report): no
      // 'user' starts them and no 'turn-end' closes them. Agent output marks the chat working; that turn's closing
      // usage_update (the one with a cost) marks it done.
      // turnAt: when the turn started (the /next row counts from it), set by its first prompt or output, or for a run
      // already going when the list came by the list's turnAt; only a real end clears it (settle, this costed usage, a no-turn Stop).
      // A prompt sent into a running unprompted run starts the count again from the prompt (case 'user').
      // The list's server turnAt (chat.mjs, list) follows this same rule. Change both together.
      if (s.state === 'running' && ['agent_message_chunk', 'agent_thought_chunk', 'tool_call'].includes(d.sessionUpdate) && !d._meta?.['p9/ledger']) { s.turnAt ??= ev.at; s.working = true; }
      else if (d.sessionUpdate === 'usage_update' && d.cost && !s.prompted) s.working = false, s.turnAt = null;
      // Every agent request reads and re-warms the prompt cache, so the cache clock starts again from any agent output: a
      // turn nobody prompted (a background task's wake-up left the clock at 57 min) and a long prompted
      // turn alike (an agent working on its own for hours inside one turn left it cold); turn-end sets it once more.
      if (['agent_message_chunk', 'agent_thought_chunk', 'tool_call', 'tool_call_update'].includes(d.sessionUpdate)) s.lastEnd = ev.at;
      if (d.sessionUpdate === 'agent_message_chunk' || d.sessionUpdate === 'agent_thought_chunk') {
        const t = d.sessionUpdate === 'agent_message_chunk' ? 'agent' : 'thought', text = d.content?.type === 'text' ? d.content.text : '', img = t === 'agent' && imgSrc(d.content), warn = t === 'agent' && agentWarning(text);
        if (warn) s.events.push({ t: 'warn', text: warn }); // the adapter's warning, a notice line above the reply (helpers.mjs)
        else { const prev = last?.t === 'lane' && (t === 'thought' || d.messageId == null) ? s.events.findLast(e => e.t !== 'lane') : last, to = prev?.t === t ? prev : t === 'agent' && sameReply(s.events, d.messageId); if (to) { if (to.ended) { to.ended = to.fork = false; to.forkAt = ev.cursor; } to.text += text; if (img) (to.images ||= []).push(img); } else s.events.push({ t, text, at: ev.at, ...(ev.cursor != null && { cur: ev.cursor }), ...(img && { images: [img] }), ...(t === 'agent' && d.messageId != null && { mid: d.messageId }), ...(t === 'agent' && d._meta?.['p9/by'] && { by: d._meta['p9/by'] }) }); }
      } else if (d.sessionUpdate === 'tool_call' && d.toolCallId != null && toolsOf(s.events).has(d.toolCallId)) { /* after a compaction the adapter sends earlier calls again, pending, each followed by its update: the row it has is kept, not drawn twice and left pending */ }
      else if (d.sessionUpdate === 'tool_call') { const tool = { t: 'tool', id: d.toolCallId, at: ev.at, status: typeof d.status === 'string' ? d.status : 'pending', title: String(d.title || 'Tool call'), kind: d.kind, diff: toolDiff(d.content), output: toolText(d.content), input: inputText(d.rawInput), images: toolImages(d.content), plan: planText(d), ...(d._meta?.claudeCode?.parentToolUseId && { sub: true }) }; tool.files = editFiles(d, tool); s.events.push(tool); if (tool.id != null) toolsOf(s.events).set(tool.id, tool);
        const l = s.loose?.get(d.toolCallId); if (l) { s.loose.delete(d.toolCallId); putLoose(tool, l); } }
      // A command's streamed output comes as pieces to add; a failed or killed one's exit, a tag. One whose
      // call is not loaded (above the chat's newest blocks, or not drawn yet) is kept (s.loose) for when its row is drawn:
      // the row's own tool_call (a repeat after a compaction too, whose updates Show earlier carries up) or Show earlier.
      // ponytail: kept while the chat is open, as a row's ups are; a call that never loads keeps its updates in memory.
      else if (d.sessionUpdate === 'tool_call_update') { const tool = d.toolCallId != null ? toolsOf(s.events).get(d.toolCallId) : undefined; if (tool) { toolUpdate(tool, d); upKept(tool.ups ??= [], d); } else if (d.toolCallId != null && rowTakes(d)) { const l = s.loose ??= new Map(); if (!l.has(d.toolCallId)) l.set(d.toolCallId, []); upKept(l.get(d.toolCallId), d); } }
      // The daemon's copies of the local pictures a turn's visuals name, by src, kept by the cursor of the turn's user
      // message (chat.mjs visualImages): on the chat, not its events, so a reply on a page not loaded yet still finds them.
      else if (d.sessionUpdate === 'p9_visual_images' && Number.isFinite(d.turn) && Array.isArray(d.content)) {
        const pics = {}; for (const b of d.content) { const src = typeof b?.src === 'string' && imgSrc(b); if (src) pics[b.src] = src; }
        s.pics = { ...s.pics, [d.turn]: { ...s.pics?.[d.turn], ...pics } }; }
      else if (d.sessionUpdate === 'available_commands_update' && Array.isArray(d.availableCommands)) { s.commands = d.availableCommands.slice(0, 1000).map(c => ({ name: String(c?.name ?? ''), desc: String(c?.description ?? '') })).filter(c => c.name); on.commands?.(s.agent, s.commands); }
      // The agent's own title only on a chat the user never named, nor on a sprint chat's role name (the list's named, sprintFields),
      // nor on the front chat, which keeps its name (the daemon keeps it too, chat.mjs session_info_update).
      else if (d.sessionUpdate === 'session_info_update') { if (!s.named && !s.front && typeof d.title === 'string' && d.title.trim()) s.title = d.title.replace(/\s+/g, ' ').trim().slice(0, 120);
        // The agent's guess at the user's next message (claude-agent-acp sends it after a turn, an empty list to clear it): one
        // line of plain text. One over 500 characters is left out; cur tells it from the next guess with the same words.
        const guesses = d._meta?.promptSuggestions?.suggestions;
        if (Array.isArray(guesses)) { const text = typeof guesses[0]?.text === 'string' ? guesses[0].text.replace(/\s+/g, ' ').trim() : ''; s.guess = text && text.length <= 500 ? { text, cur: ev.cursor } : null; }
        // The agent's goal, as the daemon reads it (chat.mjs goalOf): null clears it, junk leaves the last one. Its
        // status shows when not active (the Claude adapter sends only active, and a met goal comes as a clear).
        const air = d._meta?.jetbrains?.air, g = air && typeof air === 'object' && Object.hasOwn(air, 'goal') ? air.goal : undefined;
        if (g === null) s.goal = null; else if (typeof g?.objective === 'string' && g.objective.trim()) s.goal = { objective: g.objective.trim().slice(0, 2000), status: typeof g.status === 'string' && g.status ? g.status.slice(0, 20) : 'active', ...(Number.isInteger(g.iterations) && g.iterations > 0 && { iterations: g.iterations }), ...(typeof g.lastReason === 'string' && g.lastReason.trim() && { lastReason: g.lastReason.trim().slice(0, 500) }) }; }
      else if (d.sessionUpdate === 'usage_update' && d.size > 0) { s.context = { used: Number(d.used) || 0, size: Number(d.size) }; if (d._meta?.['_claude/rateLimit']) on.usage?.(); }
      // The agent's fork point: the reply before it, with no tool call or message between, is one a fork can be cut at.
      else if (d.sessionUpdate === 'cursor_update' && d.capabilities?.fork) { const e = s.events.findLast(x => x.t === 'agent' || x.t === 'tool' || x.t === 'user' || x.woken); if (e?.t === 'agent') e.fork = true; }
      else if (d.sessionUpdate === 'plan') { const entries = (Array.isArray(d.entries) ? d.entries : []).map(x => { const m = x?._meta, needs = typeof m?.['p9/needs'] === 'string' ? m['p9/needs'].slice(0, 200) : null, link = typeof m?.['p9/link'] === 'string' && /^https:\/\//.test(m['p9/link']) ? m['p9/link'] : null; /* the front chat's Status bar: what a worker needs from the user, and its PR */ return needs || link ? [String(x?.status), String(x?.content ?? ''), { ...(needs && { needs }), ...(link && { link }) }] : [String(x?.status), String(x?.content ?? '')]; }), plan = s.events.find(e => e.t === 'plan'); if (plan) plan.entries = entries; else s.events.push({ t: 'plan', entries }); }
      break;
    // The same request again: the chat that started this one left it to the user, and it now opens with said (its sentence).
    // It comes without the change, so the first card stays and only gains the sentence.
    case 'approval': { const was = s.events.find(e => e.t === 'approval' && e.request === d.request);
      s.events = s.events.filter(e => e !== was);
      s.events.push(was && d.said ? { ...was, said: d.said, at: ev.at } : { ...d, t: 'approval', at: ev.at, title: d.toolCall?.title || 'Tool call', ...askDiff(d.toolCall), options: d.options.map(o => [o.optionId, o.name, o.kind]), plan: planText(d.toolCall) }); s.pending = 'approval'; break; }
    case 'question': {
      // The daemon's form (formSpec in chat.mjs) is the one P9 renders and checks; null means P9 cannot show it faithfully.
      // A required choice starts unpicked; an optional one starts on "No answer" (left out of the reply).
      const field = f => {
        const radio = options => f.required ? { kind: 'radio', options, def: null } : { kind: 'radio', options: [['', 'No answer'], ...options], def: '' };
        const shape = f.kind === 'choice' ? radio(f.options) : f.kind === 'boolean' ? radio([['true', 'Yes'], ['false', 'No']]) : f.kind === 'multi' ? { kind: 'multi', options: f.options } : { kind: 'text' };
        return { ...shape, key: f.key, label: f.label, hint: f.hint, required: f.required, type: f.kind, min: f.min, max: f.max };
      };
      s.events.push({ t: 'question', at: ev.at, request: d.request, title: d.message, unsupported: !d.form, fields: d.form ? d.form.fields.map(field) : [] }); s.pending = 'question'; break; }
    case 'answered': {
      // The button's own words, not its internal id (the id only when the approval is not in this replay).
      const id = d.answer.outcome?.optionId, option = s.events.find(e => e.request === d.request)?.options?.find(o => o[0] === id);
      s.events = s.events.filter(e => e.request !== d.request); s.pending = s.events.some(e => e.t === 'approval') ? 'approval' : s.events.some(e => e.t === 'question') ? 'question' : null;
      const said = option?.[1] || id;
      if (d.from) notice(`${d.by || 'Another chat'} ${d.why ? `${d.yes ? 'allowed this once' : 'said no'}: ${d.why}` : `answered: ${said || d.answer.action || 'cancelled'}`}`);
      else notice(d.answer.outcome ? (d.answer.outcome.outcome === 'selected' ? 'You chose: ' + said : 'Approval cancelled') : 'Question: ' + d.answer.action); break; }
    case 'auto-allowed': case 'lock-rejected': notice((ev.type === 'auto-allowed' ? `P9 answered Yes (${d.by === 'bypass' ? 'Bypass permissions' : "a read in this project's files"}): ` : d.ask ? 'Answering another chat (read-only): rejected ' : 'Agent lock: rejected ') + (d.toolCall?.title || 'a tool call')); break;
    case 'restart-request': s.events.push({ t: 'notice', text: 'The agent asks you to restart P9: ' + d.reason, restart: true }); break; // with a Restart button
    case 'steer-lost': notice('This message may not have reached the agent: ' + d.text); break;
    // Text the agent adds after this is drawn in the same reply, but the daemon forks it as a later one: forkAt, where it begins.
    case 'turn-end': { s.took = null; const said = s.events.findLast(e => e.t === 'agent'); if (said) said.ended = true; } settle(); s.lastEnd = ev.at; on.usage?.(); on.queue?.(); if (d.stopReason !== 'end_turn') notice(stopSaid(d, ': ')); return s;
    // An error that ends a prompt (ends: the daemon's prompt-error and refused-setting paths, which send no
    // turn-end) closes the turn the same way. Any other (a refused hand-off mid-turn) keeps the turn and its ask; it clears
    // Working as before, which the agent's next output sets again, and an older ledger's errors (no ends) still clear it.
    case 'error': if (d.ends) untake(); s.events.push({ t: 'error', text: d.message, ...(d.ends && { ends: true }) }); s.working = false; if (d.ends) { s.turnAt = null; if (s.prompted && !into) { settle(); return s; } } break;
    // The daemon's word on a chat's project, title, archive and removal, for every window (apps/server/projects.mjs).
    case 'project': s.project = d.project ?? null; s.folderAsked = false; break;
    case 'folder': if (folderTakes(ev.cursor, s.folderAt)) { s.folderAt = ev.cursor; s.cwd = d.folder ?? 'Folder unavailable'; s.branch = d.branch ?? null; s.folderToConfirm = d.folderToConfirm ?? null; s.folderProject = d.folderProject ?? null; } break;
    case 'renamed': s.title = d.title; s.named = true; break;
    case 'archived': s.archived = !!d.archived; break;
    case 'askable': s.askable = !!d.on; break;
    // A PR's news (server pr-wake.mjs): the chat menu's switch, and the line when P9 stops waking it.
    case 'pr-wake': s.prWake = !!d.on; break;
    case 'woken': notice(d.text); break;
    // A link with another chat, made or gone (server links.mjs). linkNames: what the user's messages called each, for its colour.
    case 'link': s.links = [...(d.on ? [d.chat] : []), ...(s.links ?? []).filter(x => x !== d.chat)]; if (d.on && d.title) (s.linkNames ??= new Map()).set(d.title, d.chat); break;
    case 'pinned': s.pinned = !!d.on; break;
    case 'deleted': if (!into) on.deleted?.(s); break;
    // Background work still running past the turn (the daemon's count); the header Stop shows while there is any.
    case 'tasks': s.tasks = d.n; s.taskList = Array.isArray(d.list) ? d.list : []; break;
    case 'exited': untake(); settle(); s.state = 'stopped'; s.tasks = 0; s.taskList = []; notice('The agent process exited' + (d.code != null ? ' (code ' + d.code + ')' : '') + '. Send again to resume.'); break;
    // ended: what was still running when the Stop came, so the chat says what it ended.
    case 'stopped': untake(); settle(); s.state = 'stopped'; s.tasks = 0; s.taskList = []; if (d.by === 'prompt' && d.result === 'stopped') break; /* a reload: the resumed line says it */ notice(d.result !== 'stopped' ? 'Stop could not confirm that everything ended.'
      : 'Stopped' + (d.ended ? ' ' + [d.ended.turn && 'the turn', d.ended.tasks && `${d.ended.tasks} background task${d.ended.tasks === 1 ? '' : 's'}`].filter(Boolean).join(' and ') : '') + '. Everything this session started has ended.' + (d.by === 'folder' ? ' You took back its project\'s folder.' : '')); break;
    case 'interrupted': settle(); s.state = 'stopped'; s.tasks = 0; s.taskList = []; notice('Interrupted: the P9 daemon restarted mid-turn. Send again to resume.');
      for (const h of s.held?.splice(0) ?? []) notice('Not sent (the daemon restarted): ' + h.text); break; // held only in the daemon's memory
  }
  return null;
}
