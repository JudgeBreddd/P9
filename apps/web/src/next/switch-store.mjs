// Changing a chat's agent, past the reducer. A started chat switches: the other agents its menu lists and why one is
// off, the question before the switch, the call with its refusals, and the x that switches back. An empty chat is
// replaced by a new one (replace). The live store loads this when a chat's menu is first drawn or a change-over
// starts, so the startup JS carries none of it.
import { agentKey } from '../chat-events.mjs';
import { chatFailed } from '../helpers.mjs';
import { lastModels } from '../model-lists.mjs';

const WHY = { 'turn-running': 'this chat is working: stop it or wait for it to end', 'waiting-on-user': 'this chat waits on your answer', 'tasks-running': 'its background tasks are still running', 'mode-refused': 'it has no mode as narrow as this chat’s',
  'agent-lock-on': 'the agent lock is on', 'chat-archived': 'this chat is archived', 'handed-off': 'this chat is handed off to Remote Control' };
// Why the agent a chat left wrote no handover of its own (the daemon's `handover` event), after "<agent> wrote no handover: ".
const NONE = { 'no-session': 'it had no session to go back to', 'signed-out': 'it is signed out', 'no-room': 'it has none of its plan left', 'agent-lock-on': 'the agent lock is on', timeout: 'it did not answer in time',
  empty: 'it answered with nothing', failed: 'it could not be asked', unavailable: 'it could not be asked', skipped: 'it was skipped', stopped: 'the chat was stopped', interrupted: 'P9 closed while it wrote' };

// The store's own parts: chats, call, emit, busy and live as the store has them; agents (null until the daemon's list
// is read), profiles, plan and stopped read what the store holds now; names: the agents' names; profileAgent: the
// agent a profile runs on; swaps: the chats being replaced. For an empty chat's replacement: made and hidden (the new
// chats not yet handed over), stubOf (a chat's row before it is read), swappers
// (the page's moves of the box), show, active (the open chat's ID), created and swapEnd (the store's two ends of it),
// fresh (an empty chat that can be replaced) and begin (the store's start of a replacement, which then calls replace here),
// saved (gives a chat its agent's saved New chats defaults).
export function makeSwitch(chats, call, emit, busy, live, agents, profiles, plan, stopped, names, profileAgent, swaps, made, hidden, stubOf, swappers, show, active, created, swapEnd, fresh, begin, saved) {
  let ask = null;
  // A chat with a message in it: only that one switches. An empty chat is replaced instead (the live store).
  const started = s => !!s?.loaded && !!agents() && !swaps.has(s.id) && (s.more !== undefined || s.events.some(e => e.t === 'user'));
  const going = new Set();
  // Why an agent takes no work now, from the last plan reading (the daemon's rule, limits.mjs noRoom): signed out, or a
  // fresh reading with one plan-wide window full. null when it can, or when nothing has been read: the daemon says then.
  const noRoom = (agent) => {
    const now = plan();
    if (now?.signedOut?.includes(agent)) return 'signed-out';
    const r = now?.[agent], used = r && !r.stale ? [r.fiveHour, r.sevenDay].map(w => w?.usedPercent).filter(Number.isFinite) : [];
    return used.length && Math.round(Math.max(0, 100 - Math.max(...used))) === 0 ? 'no-room' : null;
  };
  // Why the chat cannot switch to an agent now, or '': its menu greys that agent's rows and says this. The daemon
  // checks again at the switch. A profile has no plan reading.
  const offWhy = (s, g, name) => busy(s) ? 'Switch after this turn: stop it or wait for it to end.' : s.tasks ? 'Switch after this chat’s background tasks end.'
    : (no => no === 'signed-out' ? `${name} is signed out.` : no === 'no-room' ? `${name} has none of its plan left.` : '')(g.startsWith('profile:') ? null : noRoom(g));
  const strings = p => (p.models ?? []).filter(m => typeof m === 'string');
  // pick: the model row picked, which goes with the next message as any pick, once the chat is on that agent.
  const takePick = (s) => { const m = s.toPick; s.toPick = null; if (m && !s.profile && live(s).options.some(o => o.value === m)) { s.modelPick = m; s.chose = true; } };
  // The daemon switches at once and starts nothing: the new agent starts with the next message, which carries the
  // handover. A refusal is said on the line above the box.
  const go = async (s, to, name, pick = null) => {
    if (going.has(s.id)) return;
    going.add(s.id); s.swapNote = null; s.toPick = pick; emit();
    const mode = live(s).modeNow; // what the Mode menu shows: a mode picked and not sent yet is known only here
    const r = await call('switch', { id: s.id, ...to, ...(mode && { mode }) });
    going.delete(s.id); const c = chats.get(s.id); if (!c || stopped()) return;
    if (r?.status === 200) { if (agentKey(c.agent, c.profile) === agentKey(to.provider, to.profile && { id: to.profile, model: to.model })) takePick(c); }
    else { c.toPick = null; const e = r?.body?.error, no = e === 'provider-refused' && (r.body.why === 'signed-out' ? 'it is signed out' : r.body.why === 'no-room' ? 'it has none of its plan left' : null);
      c.swapNote = `Not switched to ${name}: ${no || WHY[e] || (e === 'outcome-unknown' ? 'P9 did not answer' : e || (r?.status ? 'HTTP ' + r.status : 'no answer from P9'))}.`; }
    emit();
  };
  // The agents a started chat can switch to, each with its model rows. me: the chat's own rail, which a profile chat
  // keeps for its profile's other models.
  const others = (s, me) => [...agents().filter(a => a.id !== me).map(a => ({ id: a.id, name: a.name, rows: lastModels[a.id]?.options?.length ? lastModels[a.id].options : [{ value: '', name: 'Default model' }] })),
      ...profiles().filter(p => strings(p).length).map(p => ({ id: 'profile:' + p.id, name: p.name, rows: strings(p).filter(m => !(s.profile?.id === p.id && m === s.profile.model)).map(m => ({ value: m, name: m })) }))];
  // The switch the chat's new agent is still owed its handover for, or null: the switch gave one, and nothing that can
  // carry it was sent since (the daemon's rule, chat.mjs: any message but a slash command; a note from another chat
  // starts nothing, and the turn that took it failing carried nothing, so the handover is owed again). took: the last
  // message is the one that took it.
  const owed = (s) => {
    const i = s.events.findLastIndex(e => e.t === 'switched'), d = s.events[i];
    // back: a Stop while the old agent wrote its handover gave the message that asked for it back, so it carried nothing.
    let sent = false, took = false, back = d?.wrote?.why === 'stopped';
    for (const e of d?.handover ? s.events.slice(i + 1) : []) {
      if (e.t === 'user' && !e.info) { took = !sent && !/^\/[\w-]+(\s|$)/.test(String(e.text ?? '').trimStart()); if (took && back) took = back = false; sent ||= took; }
      else if (e.t === 'error' && e.ends) { if (took) sent = false; took = false; }
    }
    return d?.handover && !sent ? d : null;
  };
  // The owed switch a switch straight back takes away whole (its divider goes and the mode comes back): only while
  // nothing came after it, the reducer's and the daemon's rule for a cancelled switch.
  const undoable = (s) => (d => d && d === s.events.at(-1) ? d : null)(owed(s));
  // The switch whose old agent is writing its handover now, or null: the chat's first message after it waits on that.
  // A chat that no longer works is not waited on (P9 closed meanwhile).
  const writing = (s) => (d => d?.wrote === 1 && busy(s) ? d : null)(s.events.findLast(e => e.t === 'switched'));
  const label = (a, p) => p?.name ?? names[a] ?? a;
  // A new agent (or a profile's other model) for an empty chat: a new chat is made where it was, then the empty one is
  // deleted only if it is still empty (the daemon checks); else the new one goes and the old stays (the old screen's
  // replaceEmpty). The page moves the box's draft and files (onReplaced) before the new chat is shown. folder: a picked
  // folder for the new chat (pickFolder), else the old one's.
  // project: the picked project for the new chat (pickProject, with no folder, so the daemon starts it in the project's work folder).
  // The store has already marked the chat as being replaced (swaps, the line above the box, creating).
  // target: what a pick in the model menu makes of an empty chat, as [agent, model, profile], or null for a pick that
  // changes nothing. A profile's row is a new chat on that profile and model (its first model when only the profile
  // was picked), another agent's row a new chat on that agent, and another of the chat's own profile's models a new
  // chat on that model.
  const target = (s, patch) => {
    const id = patch.modelId, g = patch.agentId, model = (id ?? '').replace(/^[^\n]*\n/, ''), p = typeof g === 'string' && g.startsWith('profile:') && profiles().find(q => 'profile:' + q.id === g);
    if (p) { const m = model || p.models?.[0]; return m ? [profileAgent, m, { id: p.id, name: p.name }] : null; }
    return agents()?.some(x => x.id === g) ? [g, model] : null; // the store has checked that this is not where the chat is
  };
  const replace = async (s, agent, model, profile = null, folder = s.folder, project = s.project) => {
    const old = s.id; let byName = false;
    // A pick in the model menu comes as the pick itself: one that changes nothing ends here, the chat as it was.
    if (typeof agent === 'object') { const to = target(s, agent); if (!to) { created(); return swapEnd(old, 0, null); } [agent, model, profile = null] = to; byName = !model; }
    // The folder goes too, so the new chat starts where the old one did ('' is the workspace itself); a ':' value is the daemon's own marker, found again from the project.
    const r = await call('create', { provider: agent, ...(project && { project }), ...(typeof folder === 'string' && !folder.startsWith(':') && { folder, replaces: old }), ...(profile && { profile: profile.id, model }) });
    const id = r?.status === 201 && r.body?.conversation;
    if (id) { made.add(id); hidden.add(id); }
    created();
    const end = words => swapEnd(old, id, words);
    if (!id) return end(chatFailed('create', r?.body, 0) ?? 'The chat could not be replaced.');
    if (!chats.has(id)) chats.set(id, { ...stubOf({ id, provider: agent, project, folder, created: Date.now(), profile: profile && { ...profile, model } }), loaded: true });
    // The quick note goes along. The delete takes the old chat's, so it is copied first, and a failed copy keeps the old
    // chat (404: a daemon with no quick notes). So does typing that never reached the machine (a failed save, an open choice).
    const settled = await import('./quick-note-state.mjs').then(m => m.settleNote(old, args => call('quickNote', { id: old, ...args }))).catch(() => false);
    const n = settled && await call('quickNote', { id: old });
    if (n?.status !== 404 && !(n?.status === 200 && (!n.body?.text || (await call('quickNote', { id, text: n.body.text, rev: 0 }))?.status === 200))) { call('deleteChat', { id, empty: true }); chats.delete(id); return end('The chat could not be replaced.'); }
    const d = await call('deleteChat', { id: old, empty: true });
    // Refused (a message got there first, a move, or the agent would not stop): the old one is still there, so the new goes.
    // An answer that never came (the connection dropped, or outcome-unknown at the call's deadline) may be a delete done: the box moves anyway, and the old chat, if
    // it is still there, stays in the list rather than take the draft with it.
    if (!s.gone && [400, 409, 500].includes(d?.status) && d.body?.error !== 'outcome-unknown') { call('deleteChat', { id, empty: true }); chats.delete(id); return end(d.body?.error === 'not-empty' ? 'This chat has a message now, so it stays as it was.' : d.body?.error === 'has-schedules' ? 'This chat has a scheduled prompt, so it stays as it was. Remove the prompt first, or start a new chat.' : 'The chat could not be replaced.'); }
    const c = chats.get(id); if (!profile && model) { c.modelPick = model; c.chose = true; } else if (profile) { c.modePick = s.modePick; c.chose = s.chose; } else if (byName) saved(c);
    // A new folder only (same agent and profile): the picks made in the box go along, as on the old screen.
    if (folder !== s.folder && agent === s.agent) Object.assign(c, { modelPick: s.modelPick, modePick: s.modePick, pick: s.pick, chose: s.chose });
    // The git repository folder set on the empty chat goes along (the delete took its own).
    if (typeof s.repo === 'string') await call('repoChat', { id, folder: s.repo }).then(r => { if (r?.status === 200) c.repo = s.repo; });
    await Promise.all([...swappers].map(fn => Promise.resolve(fn(old, id)).catch(() => {})));
    swaps.delete(old); made.delete(id); hidden.delete(id); s.swapNote = null;
    if (s.gone || d?.status === 200 || d?.status === 404) chats.delete(old);
    // A model picked meanwhile: the new chat's pick, and on a profile, whose chat runs on one model, one more change.
    const next = s.swapPick?.replace(/^[^\n]*\n/, ''), again = profile && next && next !== model;
    if (next && !profile) { c.modelPick = next; c.chose = true; }
    if (active() === old) show(id); else emit();
    if (again) await begin(c, { agentId: 'profile:' + profile.id, modelId: next });
  };
  return {
    replace,
    // A started chat's part of its model menu. a, name: its agent and the name its own rail has. me: its own rail, a
    // profile chat's being its profile's, so plain Claude is another agent it can switch to. agents: its own rail, then
    // the others, each with why its rows cannot be picked now. rows: the others' rows, as [rail, option, false, off].
    // null for a chat that is not started.
    menu(s, a, name) {
      if (!started(s)) return null;
      const me = s.profile ? 'profile:' + s.profile.id : a, all = others(s, me), rail = (id, name, why) => ({ id, name, ...(why && { off: why }) });
      return { me, agents: [rail(me, name, all.some(o => o.id === me && o.rows.length) && offWhy(s, me, name)), ...all.filter(o => o.id !== me).map(o => rail(o.id, o.name, offWhy(s, o.id, o.name)))],
        rows: all.flatMap(o => { const off = !!offWhy(s, o.id, ''); return o.rows.map(r => [o.id, r, false, off]); }) };
    },
    // What the divider of a switch says: who to whom with the model each was on, who asked, the mode when it had to
    // narrow, and the handover the new agent is given, to check.
    divider(e) {
      const to = label(e.to, e.profile), from = label(e.from, e.fromProfile), fromModel = e.fromProfile?.model ?? e.fromModel, toModel = e.profile?.model ?? e.toModel;
      return { from, to, ...(fromModel && { fromModel }), ...(toModel && { toModel }), by: !e.by || e.by === 'user' ? 'you' : chats.get(e.by)?.title ?? 'another chat',
        ...(e.narrowed && e.mode && { mode: `Mode: ${e.mode}` + (e.fromMode ? ` (${to} has no ${e.fromMode})` : '') }), ...(e.handover && { handover: e.handover }),
        // What the old agent wrote goes in front of P9's record, or why P9's record went alone.
        ...(e.handover && e.wrote?.by && { wrote: e.wrote.by === 'agent' ? { by: from, text: e.wrote.text } : { why: `${from} wrote no handover: ${NONE[e.wrote.why] ?? e.wrote.why}.` } }) };
    },
    // What the line above the box says, or null: both agents while the old one writes its handover, else the agent
    // still owed one.
    due: (s) => (d => d ? { writing: label(d.from, d.fromProfile), to: label(d.to, d.profile) } : owed(s) ? label(s.agent, s.profile) : null)(writing(s)),
    // The question the screen shows for the open chat, or null.
    ask: (active) => ask?.id === active ? { title: `Switch this chat to ${ask.name}?`, text: `${ask.name} gets a handover of this chat; pictures, reasoning and most tool output are not copied.` } : null,
    // A pick of another agent's row (agent + newline + model) on a started chat: it asks first. A row the menu shows
    // off does nothing. true when the pick was such a row, so the store does nothing more with it.
    pick(s, id) {
      if (typeof id !== 'string' || !id.includes('\n') || !started(s)) return false;
      const at = id.indexOf('\n'), g = id.slice(0, at), model = id.slice(at + 1), p = g.startsWith('profile:') && profiles().find(q => 'profile:' + q.id === g);
      const name = p ? p.name : agents().find(a => a.id === g)?.name;
      if (!name || (p ? !p.models?.includes(model) : g === s.agent && !s.profile) || offWhy(s, g, name)) return true;
      ask = { id: s.id, name, model, to: p ? { provider: profileAgent, profile: p.id, model } : { provider: g } };
      emit();
      return true;
    },
    // 'yes' switches the chat; anything else leaves it as it was.
    answer(answer) {
      const a = ask; ask = null; const s = a && chats.get(a.id);
      if (s && answer === 'yes') void go(s, a.to, a.name, a.to.profile ? null : a.model || null);
      emit();
    },
    // The x on the handover line: back to the agent the chat was on. Nothing was sent to the new one, so the daemon
    // gives the chat its mode back and the divider goes.
    // While the old agent writes, the line's button skips the wait instead: the message goes with P9's record alone.
    back: (s) => !!(writing(s) || undoable(s)),
    cancel(s) {
      if (s && writing(s)) return void call('skipHandover', { id: s.id });
      const d = s && undoable(s);
      if (d) void go(s, { provider: d.from, ...(d.fromProfile && { profile: d.fromProfile.id, model: d.fromProfile.model }) }, label(d.from, d.fromProfile));
    },
    // The folder picked for an empty chat (null: refused by the window's folder rules): the chat is replaced by one
    // there, the same agent and profile.
    folder(s, picked) {
      if (picked === null) { s.swapNote = 'P9 cannot start a chat in that folder. Check that it is available, or choose another folder.'; return emit(); }
      if (picked.failed) { s.swapNote = 'P9 could not check that folder. Try again; if it repeats, restart P9.'; return emit(); }
      if (typeof picked !== 'string' || picked === s.folder || chats.get(s.id) !== s) return;
      // A message went while the picker was open: the chat stays where it started, and the box says why.
      if (!fresh(s)) { s.swapNote = 'This chat has a message now, so it stays in its folder.'; return emit(); }
      return begin(s, s.agent, s.profile?.model, s.profile, picked);
    },
    // The chat's switched event came in: the pick waiting for it is the new agent's, unless the call's own answer takes it.
    landed(s) { if (s.toPick && !going.has(s.id)) takePick(s); },
  };
}
