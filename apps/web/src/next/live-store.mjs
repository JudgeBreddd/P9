// /next's live chats: the daemon's chat list, its projects, and each opened chat's newest events, read through the
// window's bridge (window.p9.chat, via liveCall) and rebuilt by the same applyEvent the old Chat screen uses. Everything
// not wired yet (the Files and Tasks panels, a project's scripts) still comes from base, the fake
// store, until its own PR (MIGRATION-PLAN.md, Phase 3 Part 2). Same shape as the fake store, so NextApp reads either.
import { applyEvent, agentKey, SWITCHED, said as saidAt, toBox, TAIL, tailed, earlierAsk, earlierEvents, prependPage, senderName, answerContent } from '../chat-events.mjs';
import { msSince, stamp as moment } from '../composer.mjs';
import { liveCall } from '../live-call.mjs';
import { defaultEffort } from '../../../../packages/protocol/effort.mjs';
import { raises } from '../../../../packages/protocol/index.mjs';
import { chatFailed, modes, LOOSE, imgSrc, md, filesRoot, shownInput, fenceClosed, touchScreen } from '../helpers.mjs';
import { artifactInfo } from '../artifact.mjs';
import { liveCard } from './live-card.mjs';
// A provider profile chat runs on Claude: the daemon starts one only there.
const PROFILE_AGENT = 'claude';
import { ownPrompts } from './prompt-recall.mjs';
import { isReport, openReport, reportKey, SHUT } from '../pinned.mjs';
import { fillAgents, sentMode, startMode, NO_MOVE } from '../security.mjs';
import { lastModels, lastPickers, listState, listsAt, listDef, listMark, takeLists, newLists, pickerKind } from '../model-lists.mjs';
import { readPhoneCache, writePhoneCache } from './phone-cache.mjs';
import { shownChat } from './phone-chat.mjs';
import { phoneReturn } from './phone-return.mjs';
const PHONE_TAIL = 30;
const isRemotePhone = () => !globalThis.window?.p9?.chat && !!globalThis.document?.querySelector?.('meta[name="p9-remote"]');

// Names until GET /agents answers; loadAgents adds every catalog agent's short name.
const NAMES = { claude: 'Claude', codex: 'Codex' };
const two = n => String(n).padStart(2, '0');
const hhmm = at => { const d = new Date(at); return `${two(d.getHours())}:${two(d.getMinutes())}`; };
// A message's time (the old screen's msgWhen): HH:MM from today, the short date before it when earlier; timeFull for its hover.
// ponytail: "today" is when the chat's rows were made, so a chat left open past midnight keeps HH:MM until it is read again.
const DAY = new Intl.DateTimeFormat([], { month: 'short', day: 'numeric' }), FULL = new Intl.DateTimeFormat([], { year: 'numeric', month: 'short', day: 'numeric' });
const stamp = at => { const d = new Date(at); if (Number.isNaN(d.getTime())) return {}; const t = hhmm(at);
  return { time: d.toDateString() === new Date().toDateString() ? t : DAY.format(d) + ' ' + t, timeFull: FULL.format(d) + ' ' + d.toTimeString().slice(0, 8) }; };
// The list's short age, as the fake store writes it: now, 5m, 3h, 2d.
export const ago = (at, now = Date.now()) => {
  const m = Math.floor((now - at) / 60000);
  return !at || m < 1 ? 'now' : m < 60 ? `${m}m` : m < 1440 ? `${Math.floor(m / 60)}h` : `${Math.floor(m / 1440)}d`;
};
// The labels an ask's buttons show: one shared by two options gets its place added (Allow, Allow (2)), skipping a label already in use, since the card
// answers by label and the daemon by option ID; the store finds the option by the same label.
const labels = options => {
  const seen = new Set(options.map(o => o[1]));
  return options.map((o, i, all) => {
    if (all.findIndex(x => x[1] === o[1]) === i) return o[1];
    let n = i + 1; while (seen.has(`${o[1]} (${n})`)) n++;
    seen.add(`${o[1]} (${n})`); return `${o[1]} (${n})`;
  });
};
const stepStatus = s => s === 'completed' || s === 'ended' ? 'done' : s === 'failed' ? 'error' : 'running';
// An Ask (asks.mjs) as a block, applied here and not in chat-events.mjs: only /next draws one, and that file is the old
// shell's startup JS too (test/next-bundle.test.mjs). The block stays where it was first asked, each later change
// (answered, withdrawn) updating it there; the event also comes on a chat an answer opened in the asker's place, which
// draws no block for it. 'ask' is in NOT_USE; an open one raises its chat in the list, as the daemon's list (raises).
// A tool call still going when its turn ends (a Stop writes no closing update for it) is over too, so it stops running;
// one that does go on (a background task) says so with its next update. Here and not in chat-events.mjs, as the Ask below.
const SETTLES = ['turn-end', 'moving', 'exited', 'stopped', 'interrupted'];
const endTools = (s) => { for (const e of s.events) if (e.t === 'tool' && e.status !== 'completed' && e.status !== 'failed') e.status = 'ended'; };
// What ends a chat's wait after a usage limit (server limit-resume.mjs waitOf): its row goes at once, not at P9's next word.
const endsLimit = (type, d) => (type === 'user' && !d?.ask) || type === 'archived' || type === 'handed-off' || (type === 'stopped' && !d?.by && !d?.quit);
export const apply = (s, ev, into, on) => { const d = ev.data;
  if (ev.type === 'limit-wait') { s.limit = d?.limit ?? null; return null; }
  if (s.limit && endsLimit(ev.type, d)) s.limit = null;
  if (ev.type === 'user' && s.events?.length) { const i = s.events.findIndex(x => x.opt != null && x.text === (d?.text ?? '')); if (i >= 0) s.events.splice(i, 1); }
  if (ev.type !== 'ask') { const r = applyEvent(s, ev, into, on); if (SETTLES.includes(ev.type) || (ev.type === 'error' && d?.ends)) { endTools(s); s.endSeen = true; } return r; }
  if (raises(ev.type, d)) s.raised = Math.max(s.raised || 0, ev.at);
  if (d?.chat === s.id && typeof d.id === 'string') { const e = s.events.find(x => x.t === 'userAsk' && x.ask.id === d.id); if (e) e.ask = d; else s.events.push({ t: 'userAsk', ask: d, at: ev.at }); } };
// A tool's diff rows (chat-events.mjs toolDiff) as the unified patch a step draws as a diff: a file's name and a mark
// (Deleted, Renamed from…) read as hunk lines; rows with no hunk of their own start one. A hunk's header gets its line
// counts, so a removed line starting "-- " after it is drawn as a line, not taken for a file's header.
const patchOf = rows => {
  const out = rows.map(([k, l], i) => {
    if (k === 'file') return `@@ ${l}`;
    if (k !== 'hunk') return (k === 'add' ? '+' : k === 'del' ? '-' : ' ') + l;
    const h = /^@@ -(\d+) \+(\d+) @@$/.exec(l);
    if (!h) return l.startsWith('@@') ? l : `@@ ${l}`;
    const end = rows.findIndex(([k], j) => j > i && (k === 'hunk' || k === 'file'));
    const body = rows.slice(i + 1, end < 0 ? rows.length : end);
    return `@@ -${h[1]},${body.filter(([k]) => k !== 'add').length} +${h[2]},${body.filter(([k]) => k !== 'del').length} @@`;
  });
  // toolDiff keeps the first 200 rows; a diff at that cap says the rest is not shown (its step's count is marked partial).
  if (rows.length >= 200) out.push('@@ Only the first 200 lines are shown');
  return (out[0]?.startsWith('@@') ? out : ['@@', ...out]).join('\n');
};
// The agent's plan (its last plan update) as the goal bar's steps, done when finished. ponytail: with no goal the bar
// reads "Goal: Plan" (the pinned bar always says Goal:); its own label waits for the design pass.
const planSteps = s => (s.events?.find(e => e.t === 'plan')?.entries ?? []).map(([st, text, m], i) => ({ id: `${s.id}:plan:${i}`, label: text, done: st === 'completed', ...(m?.needs && { needs: m.needs }), ...(m?.link && { link: m.link }) }));
// A front chat's bar is its Status: one line per worker (chat.mjs planBar), titled by how many need the user.
const statusOf = steps => { const needs = steps.filter(x => x.needs).length, working = steps.filter(x => !x.done && !x.needs).length;
  return { title: [needs && `${needs} need${needs === 1 ? 's' : ''} you`, working && `${working} working`].filter(Boolean).join(' · ') || 'All done', label: 'Status', steps }; };
// The scheduled jobs whose failure this device was told of, by its time: a page opened again puts it in the bell with no toast.
const JOBS_SAID = 'p9-jobs-said';
const heardJobs = () => { try { return JSON.parse(localStorage.getItem(JOBS_SAID)) || {}; } catch { return {}; } };
const keepJob = (k, at) => { try { localStorage.setItem(JOBS_SAID, JSON.stringify({ ...heardJobs(), [k]: at })); } catch {} };
// The plan entries as Markdown for the Plan view (the old screen's openPlan): a ticked box per finished one, the artifact
// view's kind plan strikes its label.
export const planMd = s => (s.events?.find(e => e.t === 'plan')?.entries ?? []).map(([st, t]) => `- [${st === 'completed' ? 'x' : ' '}] ${t}${st === 'in_progress' ? ' *(in progress)*' : ''}`).join('\n');

// What an approval's card shows beside its title (approval-card.tsx). A tool's input is left out where a plan or a change
// already shows it, a command never. row: the change is its call's row's, cut there at 200 lines with no count of the rest.
const approvalParts = (e, row) => {
  const isCommand = typeof e.toolCall?.rawInput?.command === 'string', left = row ? row.length >= 200 : e.left, missing = !row && (e.missing || e.said?.missing);
  return { ...Object.fromEntries(['why', 'reason', ...(isCommand || !(e.plan || e.diff?.length) ? ['input'] : []), 'more'].filter(k => e[k]).map(k => [k, e[k]])), ...(e.files?.length && { files: e.files }), ...(isCommand && { isCommand }), ...(left && { left }), ...(missing && { missing }) };
};
// The change in an approval's own call's row, for a request that brings none.
const rowChange = (e, s) => !e.diff?.length && e.toolCall?.toolCallId && s.events.find(x => x.t === 'tool' && x.id === e.toolCall.toolCallId && x.diff)?.diff || null;
// One chat's rebuilt events as /next's messages: a run of tool rows is one steps group; notices, warnings, errors and
// reports are a divider line; an approval or a question is an ask (answered in PR 3). A thought is a Thinking row
// on its own row, closed, its text inside (the old screen's Thinking block); the plan goes on the goal bar (planSteps).
// titleOf(id): a chat's title now, for a sender that left no title.
// A message's id is its event's, given once (the old screen's quote keeps the event itself): Show earlier puts a page in
// front and keeps the events it has, so an id there, a quote's link to its reply, does not move.
const eventIds = new WeakMap();
let eventNo = 0;
// A reply's text cut at its artifact blocks (```<type> artifact …, artifact.mjs): text pieces, and each block as an
// artifact the page draws as a chip (the block itself never runs in the chat). Top-level blocks only; null when the text
// has none. Kept per reply and its length, so a redraw does not read the text again.
const cuts = new WeakMap();
const partsOf = e => {
  const c = cuts.get(e); if (c?.n === e.text?.length) return c.parts;
  const text = (e.text ?? '').replace(/\r\n?/g, '\n'); /* as the lexer reads it, so each block's raw text is found */
  let parts = null, at = 0;
  if (text.includes('artifact')) for (const t of md.lexer(text)) {
    const a = t.type === 'code' && artifactInfo(t.lang), i = a ? text.indexOf(t.raw, at) : -1; if (i < 0) continue;
    (parts ||= []).push(...(text.slice(at, i).trim() ? [{ text: text.slice(at, i).trim() }] : []), { artifact: { ...a, src: t.text, closed: fenceClosed(t) } }); at = i + t.raw.length;
  }
  if (parts && text.slice(at).trim()) parts.push({ text: text.slice(at).trim() });
  cuts.set(e, { n: e.text?.length, parts }); return parts;
};
// Plain data (a message as toMessages makes it) equal all the way down.
export const same = (a, b) => a === b || (!!a && !!b && typeof a === 'object' && typeof b === 'object' && Array.isArray(a) === Array.isArray(b)
  && Object.keys(a).length === Object.keys(b).length && Object.keys(a).every(k => Object.hasOwn(b, k) && same(a[k], b[k])));
const REPEAT = 'sent again after a restart, may be a repeat';
// What P9 puts before a chat's own scheduled prompt (delegate.mjs), for the agent: not drawn.
const SCHEDULED = /^\[P9: your scheduled prompt [^\]]*\]\n\n/;
// A message's first line, P9's without its own mark: "[p9] words" and "[P9: words]" both read as words.
const firstLine = (text, who) => { const line = (text ?? '').trim().split('\n')[0]; return who === 'p9' ? line.replace(/^\[p9\] */i, '').replace(/^\[p9: *(.*?)\]?$/i, '$1') : line; };
// Where the lane line's opened list starts: at the entry it started with (from, its id), so one hidden or dropped before
// it moves nothing, and never with fewer than the newest 10. null: all of them.
export const laneStart = (events, from) => from === null ? 0 : Math.min(events.findIndex(e => e.id === from) >>> 0, Math.max(0, events.length - 10)); // >>> 0: an entry not found counts as past the end
export function toMessages(s, titleOf = () => null, skip = null, div = null) {
  const out = [], lane = [];
  // A reply is named by the agent that wrote it: in a switched chat, the ones above a divider by the agent it left.
  // A fork's copied reply says its agent itself (by).
  const first = s.events.find(e => e.t === 'switched')?.from ?? s.agent;
  let author = NAMES[first] ?? first;
  let ending = null; // the newest reply since the last message: where any reply can be forked (s.forks 'any'), the last one before each message is offered
  let front = null; // the chat agent's newest reply, where the back lane's line goes
  let newest = null; // the newest reply with no tool call or message after it: the one a fork can be cut at with no point from the agent
  let last = null; // that reply while later text would still join it (chat-events sameReply): a working agent may still add to it
  // An Ask (apply's 'ask', above): one block, where it was first asked, in its newest state (Show earlier can put an older
  // copy of it in front).
  const asks = new Map(), open = [];
  for (const e of s.events) if (e.t === 'userAsk') asks.set(e.ask.id, e.ask);
  const tooOld = s.events.findLast((e) => e.t === 'error' && / is too old for P9, which needs /.test(e.text));
  let steps = null;
  // A reply's visual pictures (s.pics, by the cursor of its turn's user message). ponytail: a reply whose user message is
  // not loaded yet takes the newest turn with pictures before it, so a turn of its own with none could show an older copy.
  const turns = Object.keys(s.pics ?? {}).map(Number).sort((x, y) => x - y);
  let turn = null;
  const picsOf = cur => s.pics?.[turn ?? (cur == null ? NaN : turns.findLast(t => t < cur))];
  s.events.forEach(e => {
    if (!eventIds.has(e)) eventIds.set(e, `${s.id}:${++eventNo}`);
    const id = eventIds.get(e);
    if (!(e.t === 'tool' && e.sub) && e.t !== 'lane') last = null;
    if (e.woken || e.t === 'user' && !(e.info && e.cur == null)) { if (ending?.cur != null && s.forks === 'any') ending.fork = true; ending = null; }
    if (e.t === 'tool' || e.woken || e.t === 'user' && !(e.info && e.cur == null)) newest = null; // a note (told, with no place in the chat's order) starts no turn
    if (e.t === 'tool') {
      // A failed or killed command's exit (helpers.mjs exitTag) leads its line, as the old screen's red tag, so a long command cut short still shows it.
      const step = { id: String(e.id ?? id), label: e.exit ? `${e.exit} · ${e.title}` : e.title, status: stepStatus(e.status), ...(e.output && { output: e.output }), ...(shownInput(e) && { detail: shownInput(e) }), ...(e.plan && { plan: e.plan }), ...(e.diff?.length && { patch: patchOf(e.diff) }), ...(e.diff?.length >= 200 && { partial: true }) };
      if (steps) steps.steps.push(step); else out.push(steps = { id, role: 'steps', steps: [step] });
      // A tool's pictures (a data: address, or shot:<place> fetched by imageOf) show under its group of steps.
      if (e.images?.length) steps.images = [...steps.images ?? [], ...e.images];
      return;
    }
    if (e.t === 'thought') {
      if (!e.text?.trim()) return;
      // On its own row: a tool call after it starts its own group, so a thought being read is not folded away.
      out.push({ id, role: 'steps', steps: [{ id, label: 'Thinking', status: 'done', detail: e.text, detailLabel: 'Thought' }] });
      steps = null;
      return;
    }
    if (e.t === 'plan') return;
    // A back-lane turn: a row of the chat's one back-lane line (below), named by the event it took; opened, the events and
    // what the lane did. It draws nothing here, so it splits no group of steps.
    if (e.t === 'lane') {
      const first = (e.events[0] ?? 'A message from you').replace(/^\[p9\] /, '').split('\n')[0].slice(0, 120);
      lane.push({ id, label: first + (e.events.length > 1 ? ` (+${e.events.length - 1})` : ''), status: 'done', detail: [...e.events, '', e.reply].join('\n').trim(), detailLabel: 'What the back lane did' });
      return;
    }
    // An open ask is drawn last (below), so it does not split the steps around its place into two groups side by side.
    const above = steps;
    if (e.t !== 'approval' && e.t !== 'question') steps = null;
    if (e.t === 'user') {
      if (e.cur != null) turn = e.cur;
      // Another chat's note, message or question, or what P9 tells the agent, is not the user's: it is an entry in the
      // lane's line, named by its kind, sender, time and first words (cut between characters; without P9's own mark), so the thread holds only what the user and the agent said.
      // A row that is not drawn (other) marks where its turn starts, for what reads a turn from its start. Nothing is drawn
      // between that turn's steps and a group right above it, so they go on in that group, the row before it.
      // ponytail: until the new turn's first step, the group's last step reads as that turn's (the phone's current step).
      // In the thread as before: P9's word to the user (it names no sender id), and a scheduled prompt, which the reply after it answers.
      const who = e.ask || e.info || e.from, scheduled = who === 'p9' && SCHEDULED.test(e.text ?? '');
      if (typeof who === 'string' && !scheduled) {
        const row = { id, role: 'user', text: e.text ?? '', other: true };
        lane.push({ id, label: [`${e.ask ? 'Question' : e.info || who === 'p9' ? 'Note' : 'Message'} from ${senderName(who, e.fromTitle, titleOf)}`, stamp(e.at).time, e.repeat && REPEAT, [...firstLine(e.text, who).trimEnd()].slice(0, 80).join('')].filter(Boolean).join(' · '), status: 'done', detail: e.text ?? '', other: true, ...(e.cur != null && { cur: e.cur }) });
        if (above) { out.splice(-1, 0, row); steps = above; } else out.push(row); // an open group is always the last row
        return;
      }
      // Sent pictures by their hash (drawn from the daemon's copy, imageOf); files by name. An old event without the hash names them.
      const pics = (Array.isArray(e.images) ? e.images : []).map(i => i?.hash).filter(h => typeof h === 'string');
      const attached = [...(e.files ?? []).map(f => f?.name ?? 'file'), ...(Array.isArray(e.images) ? e.images : []).filter(i => typeof i?.hash !== 'string').map((_, k) => `picture ${k + 1}`)];
      // P9's own note says so. A message P9 sent again after a restart (repeat) says so too, as the agent was told.
      const by = [scheduled ? 'Scheduled prompt' : who ? senderName(who, e.fromTitle, titleOf) : e.repeat && 'You', e.repeat && REPEAT].filter(Boolean).join(' · ') || null;
      out.push({ id, role: 'user', text: scheduled ? e.text.replace(SCHEDULED, '') : e.text ?? '', ...(e.cur != null && { cur: e.cur }), ...(by && { author: by }), ...(e.at && stamp(e.at)), ...(attached.length && { attached }), ...(pics.length && { images: pics }) });
    } else if (e.t === 'agent') { const parts = partsOf(e); out.push(front = last = newest = ending = { id, role: 'assistant', author: e.by ? NAMES[e.by] ?? e.by : author, text: e.text ?? '', ...(e.cur != null && { cur: e.cur }), ...(e.fork && s.forks && e.cur > (s.switchedAt ?? 0) && !s.owed && { fork: true }), ...(e.forkAt != null && { forkAt: e.forkAt }), ...(parts && { parts }), ...(e.at && stamp(e.at)), ...(e.images?.length && { images: e.images }), ...(picsOf(e.cur) && { pics: picsOf(e.cur) }) }); }
    else if (e.t === 'userAsk') { if (asks.has(e.ask.id)) { out.push({ id: `${s.id}:userAsk:${e.ask.id}`, role: 'steps', userAsk: asks.get(e.ask.id) }); asks.delete(e.ask.id); } }
    else if (e === skip) return; // the open worker report: shown above the composer instead (the old screen's rule)
    // A worker report stays in the chat as a message under its own name, drawn as Markdown (the old screen's report block).
    else if (e.t === 'report') out.push({ id, role: 'assistant', author: 'Worker report', text: e.text ?? '', ...(e.at && stamp(e.at)) });
    // An agent not signed in here: its error has the old screen's Sign in, which opens the setup wizard.
    // tooOld: the agent's program is too old here; the newest such error has Update (updates-popover.tsx TooOld).
    // level colours it (an error red, a warning amber); restart: an agent asked for a restart of P9 (request_restart).
    // A switch to another agent: one line where it happened. div: its words (switch-store.mjs divider), once that has loaded.
    else if (e.t === 'switched') { author = NAMES[e.to] ?? e.to; if (div) out.push({ id, role: 'steps', switched: div(e), ...(e.at && stamp(e.at)) }); }
    else if (['notice', 'warn', 'error'].includes(e.t)) out.push({ id, role: 'steps', divider: e.text, level: e.t, ...(e.origin && { origin: e.origin }), ...(e.t === 'error' && / is not signed in on this computer\./.test(e.text) && { signIn: true }), ...(e === tooOld && { tooOld: true }), ...(e.t === 'notice' && e.restart && { restart: true }) });
    // An ask's ID names its request, not its place, so a card clicked after Show earlier answers the request it showed.
    // What an approval asks to approve shows above its buttons: Claude's plan, else the edit's diff (the old card's marks).
    // ponytail: as plain text, not a drawn diff; Claude's plan also opens as Markdown in the Plan view (ask.plan).
    // Only open asks are in s.events (answered drops them), drawn last: a subagent's ask leaves the parent working, and
    // later work would push it out of sight (the old screen pins it under the transcript).
    else if (e.t === 'approval' || e.t === 'question') { const row = rowChange(e, s); open.push({ id: `${s.id}:ask:${e.request}`, role: 'assistant', author, text: e.plan ?? ((row ?? e.diff ?? []).map(([k, l]) => k === 'file' || k === 'hunk' ? l : (k === 'add' ? '+ ' : k === 'del' ? '− ' : '  ') + l).join('\n')), ask: { ...(e.said && { said: e.said }), ...(e.t === 'question' ? { question: e.title, fields: e.fields, unsupported: e.unsupported } : { question: e.title, options: labels(e.options ?? []), ...(e.plan && { plan: e.plan }), ...approvalParts(e, row) }), ...(e.at && { at: e.at }) } }); }
  });
  // The lane's line sits directly above the newest front reply (none yet: at the end) and holds the back lane's newest 10
  // turns, and every entry from another chat or P9.
  const old = lane.filter(x => !x.other).slice(0, -10);
  if (lane.length) out.splice(front ? out.indexOf(front) : out.length, 0, { id: `${s.id}:lane`, role: 'lane', events: lane.filter(x => !old.includes(x)), dropped: !!old.length });
  // Fork is offered on the newest reply of a chat at rest whose agent can fork, and on each older reply its agent gave a point for.
  if (newest?.cur != null && newest.cur > (s.switchedAt ?? 0) && !s.owed && s.forks && !s.working && !s.pending) newest.fork = true;
  if (ending?.cur != null && s.forks === 'any' && !s.working && !s.pending) ending.fork = true;
  // The reply still being written has no controls (NextApp's row under a message).
  if (s.working && last) last.writing = true;
  // An ask open holds the turn: its running steps are waiting on you, not working (the old screen's Needs you).
  if (s.pending) for (const m of out) if (m.steps?.some(x => x.status === 'running')) m.summary = s.pending === 'approval' ? 'Waiting for your OK' : 'Waiting for your answer';
  // What the daemon holds for the end of the run (a send while it works): shown as waiting until it runs or comes back.
  for (const h of s.held ?? []) out.push({ id: `${s.id}:held:${h.id}`, role: 'user', text: h.from === 'p9' ? (h.text ?? '').replace(SCHEDULED, '') : h.text ?? '', author: [h.from && (h.from === 'p9' && SCHEDULED.test(h.text ?? '') ? 'Scheduled prompt' : senderName(h.from, h.fromTitle, titleOf)), h.info ? 'Note · waiting' : h.when === 'pause' ? 'Waiting for the sprint to resume' : h.compacting ? 'Sends after compacting' : 'Waiting for this turn to end'].filter(Boolean).join(' · '), held: { id: h.id, back: !h.from, at: h.at, now: !h.info && h.when !== 'pause', edit: !h.from && !h.info && !h.fixed && h.when !== 'pause' } }); // back: the daemon hands it to the box (toBox)
  out.push(...open);
  return out;
}

// New chat's refusals in its own words (the daemon's create, chat.mjs): it sends no folder, so a refused request is a project
// that is gone (chatFailed's words are about a folder), and a project whose folder is gone has no words there.
const NEW_WHY = { 'request-refused': 'This project is gone from P9. Pick a project in the list again.', 'folder-unavailable': 'This project\'s folder is not there now. Check where the project points before starting a chat in it.' };
// A chat from the daemon's list, its events not read yet (the old screen's stubOf, the fields /next draws). named: the
// title stays over the agent's. waiting: an ask not answered yet; turn or unprompted: a run is going (the daemon's state
// 'turn', or a run nobody prompted). Its events, once loaded or as they come, keep both current. The daemon's 'turn' is
// a prompted turn in a live session: the store's state for that is 'running' with prompted set, as chat-events.mjs
// leaves it after a prompt, so the replayed tail (an error that does not end the turn, a costed usage line) keeps it working.
// taken: null marks a /next chat, whose picks end only by the latest accepted send's record (chat-events.mjs); the old screen keeps none.
// A sprint worker's review record and work queue, as the daemon's list carries them (the old card's sprintFields).
const sprintOf = c => c.parent ? { task: c.task ?? null, ready: c.ready ?? null, verdict: c.verdict ?? null, idleSince: c.idleSince ?? null, work: c.queue ?? null, paused: !!c.paused } : null;
// quiet: stopped or moved before anything was sent (the daemon's sent: false; a row without it is shown), so the list leaves it out until it is opened (the old panel's rule).
// past: a chat from before P9 that nobody opened yet (server import-run.mjs): on its project's page and in search, not in the list.
const stubOf = c => ({ sprint: sprintOf(c), taken: null, id: c.id, quiet: c.sent === false && !c.wasArchived && ['stopped', 'moved'].includes(c.state), past: !!c.imported, agent: c.provider, title: c.title, named: !!c.named, project: c.project ?? null, folder: c.folder ?? '',
  created: c.created, state: c.state === 'turn' ? 'running' : c.state ?? 'idle', prompted: c.state === 'turn', used: c.used, said: Object.hasOwn(c, 'said') ? c.said : c.used, raised: c.raised ?? null, pinned: !!c.pinned, repo: c.repo ?? null, archived: !!c.archived, askable: !!c.askable, prWake: c.prWake, links: c.links ?? [], front: !!c.front, forks: c.forks ?? false, parent: c.parent ?? null, far: c.far?.chat ?? null, sprintClosed: !!c.sprintClosed, goal: c.goal ?? null, limit: c.limit ?? null, profile: c.profile ?? null, ...(c.profile?.model && { model: c.profile.model }),
  pending: c.waiting ? 'question' : null, working: c.state === 'turn' || !!c.unprompted, tasks: c.tasks ?? 0, taskList: c.taskList ?? [], turnAt: c.state === 'turn' || c.unprompted ? c.turnAt ?? null : null, events: [], loaded: false });
// The daemon's page of live events (ledger.mjs after()): one this full means more were left for the next read.
const PAGE = 500;
const NOT_RESUMED = 'Not changed', LIMIT_WHY = { 'waiting-for-user': 'this chat waits for your answer first', 'turn-running': 'this chat is working already', 'sprint-paused': 'its sprint is paused', 'agent-lock-on': 'the agent lock is on',
  'no-limit': 'this chat no longer waits on a limit', 'not-waiting': 'this chat no longer waits on a limit', 'no-reset-time': 'P9 does not know when the limit resets', closed: 'its sprint is closed', 'sprint-closed': 'its sprint is closed',
  'too-many-chats': 'too many workers run at once now', cancelled: 'the resume was stopped' };
// P9 itself said no, in its own words; no answer at all is daemon-unavailable (phone-chat.mjs, the desktop's failedReply).
const ownWord = r => typeof r?.body?.error === 'string' && r.body.error !== 'daemon-unavailable';
const isDown = name => `P9 isn't answering${name ? ' on ' + name : ''}. Retrying…`, RECONNECTING = 'Reconnecting…';
// Why a read brought nothing. No answer is no word on P9: it may be this device's own network.
const why = r => r?.body?.error === 'daemon-outdated' ? 'P9 is out of date. Update or restart it. Retrying…'
  : r?.status === 401 || r?.status === 403 ? `P9 refused this window (${r.body?.error || 'HTTP ' + r.status}). Retrying…`
  : ownWord(r) ? `Cannot load chats (${r.body.error}). Retrying…` : r?.gateway ? isDown() : RECONNECTING;

// A refusal P9 (or its sign-in) gave, which waiting does not end: said at once, while no answer at all waits (GRACE).
const refuses = r => [401, 403, 423].includes(r?.status) || r?.body?.error === 'daemon-outdated';
// Seconds with the page on screen and no good answer before anything is said: a phone on a slow network needs them.
export const GRACE = 30;
// Seconds of them tried about once a second, and seconds until the line also says what to check.
const QUICK = 10, LONG = 120;
// A sign that a machine answers holds this long, in ms: a live poll is answered every 8 s.
export const FRESH = 12000;
// The first list and a chat's first read with no answer after this long are asked again: far longer than a slow real one takes.
const READ_CAP = 60000;

// sendCap: how long a send keeps asking under its one ID (liveCall); a source checkout's test run can shorten it.
// usage: the plan windows' read (window.p9.usage) for the card (live-card.mjs). pickFolder: the window's folder picker.
// loadSwitch: reads the part that changes a chat's agent (switch-store.mjs), which is not in the startup JS.
export function createLiveStore(base, chat = globalThis.window?.p9?.chat, sendCap = globalThis.window?.p9?.sendCap || 600000, preload = globalThis.window?.p9?.agents, usage = globalThis.window?.p9?.usage, pickFolder = globalThis.window?.p9?.pickFolder, peer = false, loadSwitch = () => import('./switch-store.mjs')) {
  const chats = new Map(), listeners = new Set();
  const cachedTails = new Map();
  let cachedConvs = null, cacheTimer = null, prefetching = false, userPicked = false;
  // The saved projects by ID, { name, icon, color }: drawn (nameOf, markOf) until the projects are read, and never used to pick one.
  const savedProjects = new Map();
  const saveCache = () => {
    if (peer || !isRemotePhone() || stopped) return; // one saved list, this page's own P9's: not a linked machine's
    if (cacheTimer) return;
    cacheTimer = setTimeout(() => {
      cacheTimer = null;
      if (!stopped && cachedConvs) writePhoneCache({ active, conversations: cachedConvs.map(c => { const project = (chats.get(c.id) ?? c).project; return { ...c, project, projectName: nameOf(project), ...markOf(project) }; }), tails: Object.fromEntries(cachedTails) });
    }, 250);
  };
  // Kept by chat ID, not on the chat, since a read replaces the chat's object: sends on their way (Sending…), the last
  // send's promise (a chat's sends go one at a time, in order, as the old screen sends them), the last refusal, the asks
  // answered, and the words of an answer that failed (cleared when its retry goes through).
  const goals = new Map(), GOAL_FAIL = 'The goal line was not saved', EDIT = 'Your edit of a queued message';
  // Chats whose send was refused as handed off to Remote Control (handed), and those the user took back since,
  // whose next send carries takeBack (taking).
  const handed = new Set(), taking = new Set();
  const sending = new Map(), shares = new Map(), lines = new Map(), refused = new Map(), answered = new Set(), backs = new Set(), failedAnswer = new Map(), failedMacro = new Map();
  // Asks (asks.mjs) by ID, as the daemon last showed each (its list, its 'ask' events, an answer's reply): the Asks button,
  // the list's badges and every block read them, so a change seen anywhere shows everywhere. askSending: an answer on its
  // way from here; askError: why the last one was refused, under its block. An Ask being delivered (state 'delivering',
  // answered by any window) stays in the chat's list, its buttons off, but is no longer counted as open.
  const asks = new Map(), askSending = new Set(), askError = new Map(), askTouched = new Set(), NOT_SENT = 'Your answer was not sent', ON_ITS_WAY = 'Your answer is still on its way. This updates when it lands.', NOT_CONFIRMED = 'P9 has not confirmed the dismissal yet. This Ask updates when it does.',
    OTHER_SENDING = 'Another answer to this Ask is being sent. If it fails, the Ask opens again.';
  const openAsks = id => [...asks.values()].filter(a => a.chat === id && (a.state === 'open' || a.state === 'delivering')).sort((a, b) => a.at < b.at ? -1 : 1);
  const askOf = a => ({ ...(asks.get(a.id) ?? a), ...(askSending.has(a.id) && { sending: true }), ...(askError.has(a.id) && { error: askError.get(a.id) }) });
  // Text going back in a chat's box (a refused send, or a held one the daemon hands back unsent): the page puts it there.
  // keep: what the screen gave with the send (sendMessage opts.keep), handed back with it untouched.
  const back = (id, text, files = [], keep) => { for (const fn of backs) fn(id, text, files, keep); };
  // A queued message edited where it waits: held ID -> { chat, text, was,
  // saving }. was: the daemon's words the edit started from (a save sends it, so another window's save meanwhile is a
  // 409 changed, never overwritten); saving: the words sent, the box read-only until the answer.
  const edits = new Map();
  // On a phone, an open edit's changed words are also in its storage (EK + chat ID: held ID -> { text, was, lost }), so a reload,
  // an app the phone killed or a sign-in opens the edit again (editsBack, once its chat is read). Called after every change to e.
  const EK = 'p9-next-held-edits:', keptEdits = chat => { try { return JSON.parse(localStorage.getItem(EK + chat)) || {}; } catch { return {}; } };
  const keepEdit = e => {
    if (!isRemotePhone()) return;
    const all = keptEdits(e.chat);
    if (edits.get(e.held) === e && e.text !== e.was) all[e.held] = { text: e.text, was: e.was, lost: e.saving ?? e.lost }; else delete all[e.held];
    try { if (Object.keys(all).length) localStorage.setItem(EK + e.chat, JSON.stringify(all)); else localStorage.removeItem(EK + e.chat); } catch {}
  };
  const closeEdit = e => { edits.delete(e.held); keepEdit(e); };
  // waiting: the chat's held messages as just read. Words the daemon already has (the page went before the save's answer) need no editor.
  const editsBack = (chat, waiting) => {
    if (isRemotePhone()) for (const [held, k] of Object.entries(keptEdits(chat))) {
      if (edits.has(held) || typeof k?.text !== 'string' || typeof k.was !== 'string') continue;
      const e = { chat, held, text: k.text, was: k.was, base: k.was, saving: null, op: null, lost: k.lost ?? null };
      if (waiting.some(h => h.id === held && h.text === k.text)) closeEdit(e); else edits.set(held, e);
    }
  };
  // An edit's words: text (typed), was (what the save's guard sends), base (the daemon's newest), saving (out), op (its save's),
  // lost (words of a save with no sure answer). The note line says what became of it.
  const editNote = (chat, text) => { if (text) refused.set(chat, text); else if (refused.get(chat)?.startsWith(EDIT)) refused.delete(chat); };
  const editSeen = (e, d) => {
    if (d.op && d.op === e.op) { editNote(e.chat, e.lost != null && EDIT + ' that got no sure answer was saved.'); if (e.saving != null || e.text === d.text) edits.delete(d.id); else { e.was = e.base = d.text; e.lost = null; } return keepEdit(e); }
    if (e.text === e.was) e.text = e.was = d.text;
    e.base = d.text;
  };
  // Its message left: a take-back returns the changed words for the box; else words the daemon does not have go in the box.
  const editGone = (e, toBack) => {
    closeEdit(e); const changed = e.text !== e.base;
    if (toBack) return changed ? e.text : undefined;
    if (!changed || !e.text.trim()) return editNote(e.chat, null);
    back(e.chat, e.text, []);
    editNote(e.chat, e.text === e.lost ? EDIT + ' had no sure answer when the message left, so it may have gone with these words. They are in the box; check before sending.'
      : EDIT + ' was not saved: the message left first (sent, dropped or stopped). Your words are in the box.');
  };
  // imgs: sent pictures read from the daemon (hash -> data URL); tries: failed reads of one, for its wait before the next.
  // gone: hashes the daemon answered 404 for, read again when a new message sends that picture again. reads: hash -> the read
  // on its way; a new message with that picture starts over, and the older read's answer is dropped.
  const imgs = new Map(), tries = new Map(), gone = new Set(), reads = new Map(), owner = new Map();
  let drawn = null; // the chat imageOf last drew for: the page draws one chat's pictures at a time
  // A held send's files and keep wait with it (carry: held ID -> { files, keep }) until the daemon sends it or hands it back. One handed back
  // or sent before its 202 came is marked (taken: 1 = its files go back in the box, 0 = sent, none kept): the old screen's
  // sentImgs and takenBack. ponytail: IDs whose 202 never comes here (other windows', text-only ones) stay in taken; a few bytes each.
  const carry = new Map(), taken = new Map();
  // A message handed back while a send with files still waits for its answer may be that send: its text waits (parked:
  // held ID -> chat and text) so text and files go back in one piece, never text alone to be sent again without them.
  // filing: chat -> sends with files not yet answered. Unclaimed once they all answered, the text goes back alone.
  // They go back in the order the daemon handed them back: one claimed by its 202 waits behind an earlier one still parked.
  const parked = new Map(), filing = new Map();
  // Held messages (IDs) a Stop or a Take back of this page asked back: each is on its way to its box until its event is in, or
  // the daemon refused; no answer is no refusal.
  const coming = new Set(), askBack = ids => { ids.forEach(h => coming.add(h)); return r => { if (r?.status >= 400 && r.status !== 503) ids.forEach(h => coming.delete(h)); return r; }; };
  const heldOf = s => (s?.held ?? []).map(h => h.id);
  // Which chat the messages in carry were seen waiting in: read again, it drops the files of those that no longer wait (loadNow).
  const seenHeld = s => { for (const h of heldOf(s)) if (carry.has(h)) carry.get(h).chat = s.id; };
  // A Stop (stops: chat -> { done, end }) lasts from its cancel to that chat's turn-end, or STOP_WAIT for one that never comes;
  // sends made meanwhile wait behind it in the chat's line. ours: chat -> IDs of our sends the daemon holds (their 202), until
  // sent or handed back. A send refused turn-stopping left after them (sends go one at a time), so its text waits (later:
  // chat -> put-backs) until they are all sent or handed back, and any of theirs parked has gone back, then goes in the box
  // behind them; STOP_WAIT for one never handed back.
  const stops = new Map(), ours = new Map(), later = new Map(), STOP_WAIT = 20000, halts = new Set();
  const behind = (id, force) => { const l = later.get(id); if (!l || !force && (ours.get(id)?.size || [...parked.values()].some(p => p.chat === id))) return; later.delete(id); clearTimeout(l.t); if (!stopped) for (const b of l.backs) b(); };
  const flush = (id, all) => { for (const [h, p] of parked) if (p.chat === id) { if (!all && !p.files) break; parked.delete(h); if (!stopped) back(id, p.text, p.files ?? [], p.keep); } behind(id); };
  let projects = [], active = null, cursor = 0, error = null, denied = false, stopped = false, projectsRead = null, projectsAgain = false, projectsSeen, githubSeen = -1, notesSeen, noteStamp = 0, heard = {};
  const toldJobs = heardJobs();
  // Split view's right pane (view): its calls and its state run as if its chat were the open one, and the open chat stays.
  // lent: the open chat while a pane's call runs, so what it emits still draws the open chat in the main pane.
  let lent = null;
  const panes = new Map();
  const under = (id, fn) => { const was = active; active = id; try { return fn(); } finally { active = was; } };
  const as = (id, fn) => { const outer = lent; lent ??= active; try { return under(id, fn); } finally { lent = outer; } };
  // P9's own events as bottom-right notices that stay in the bell (say.ts, loaded only when one is said): its health
  // readings and their return (heard: each one's last notice), a chat P9 stopped, P9 going down, not answering and back
  // up. boot: the daemon's start its feed last named; down: what was
  // said about it going away ('closing' or 'lost').
  let boot = null, down = null, memory = null;
  // others: what the page knows beyond this store (multi-store.mjs): name(), this machine's; far(), the same for a linked one only; answering(), another P9 answers
  // this page now (for a linked machine: this page's own does); mayTell(), it may be said now that this one does not.
  let others = {}, heardAt = 0;
  // machine: the linked machine this store is for, on each of its notices. formatNotice(n, now) answers null while the
  // machine's name is not known: the notice then waits (held), 5 s at most and only once a page (late). One held gives way
  // to a newer one about the same thing, and a warning over before it was said goes with its end.
  // ponytail: asked again four times a second while one waits, so nothing has to say when the name is known.
  let formatNotice = n => n, machine, held = [], holding = null, late = false;
  const bell = fn => { import('./say').then(fn, () => {}); };
  // A failed job is said once on this device: noted when it is said, not while it waits.
  const noted = n => { if (n.key?.startsWith('health:job:')) keepJob(n.key.slice(7), n.at); };
  const release = () => {
    held = held.filter(n => { const said = !stopped && formatNotice(n, late); if (said) bell(({ say, notices }) => { (n.at && toldJobs[n.key?.slice(7)] === n.at ? notices.again : say)({ ...said, machine }); noted(n); }); return !stopped && !said; });
    if (!held.length) { clearInterval(holding); holding = null; }
  };
  const tell = n => {
    const was = n.key && held.find(x => x.key === n.key);
    held = held.filter(x => x !== was);
    if (!was || was.level === 'ok' || n.level !== 'ok') held.push(n); else noted(n);
    release();
    if (held.length && !holding) { const since = Date.now(); holding = setInterval(() => { late ||= Date.now() - since > 5000; release(); }, 250); }
  };
  // A P9 restarted, or a linked machine back after its store was ended: what was said about it before that no longer
  // holds leaves the bell. A scheduled job's failure happened once, so it stays.
  const clearStale = health => bell(({ notices }) => notices.clear(machine, a => {
    const about = a.key?.slice(machine ? machine.length + 1 : 0) ?? '', reading = about.startsWith('health:') && about.slice(7);
    return about === 'up' || !!reading && !reading.startsWith('job:') && (health[reading]?.level ?? 'ok') === 'ok';
  }));
  // The unused-chats check's quiet line in the bell (archive-notice.ts).
  const archive = fn => { import('./archive-notice').then(fn, () => {}); };
  // Its read goes straight through the desktop bridge, or a phone's own calls, with an empty body (an op would make it a save).
  const readArchived = () => { const own = globalThis.window?.p9?.chat, raw = own ?? chat; if (raw) archive(m => m.readArchived((a, b) => raw(a, b).catch(() => ({})), own ? undefined : machine)); };
  // newSay: why the last New chat was not made, or that it waits for the daemon (shown where the daemon's word goes, until a
  // chat is opened or New chat is pressed again); newBusy: one out; newWait: a press made before the daemon answered and the
  // agents are known, kept and made then (the old screen's waitingNew; the newest press wins); ready: the first list is in; savedList: the phone's saved one was drawn before it;
  // making: the create out, { op, agent, def: its saved defaults, id once claimed }, until its chat took them; starts: the last
  // good read of the saved New chats defaults.
  // userName: Settings' "Your name", off the chat list (a phone's greeting); null until the first list is in or fails.
  // ponytail: read at load and at a full catch-up only, so a page left open keeps the old name until it is opened again.
  let userName = null;
  let newSay = null, newWhy = null, newBusy = false, newWait = null, newOut = null, ready = false, savedList = false, making = null, starts = null;
  // The front chat's switch and name (GET /front), read once the daemon answers and again when Settings saves the switch
  // ('p9:front'); null until read or on a P9 without it, so its button stays hidden.
  let front = null;
  const readFront = () => call('front', {}).then(r => { if (!stopped && r?.status === 200 && r.body) { front = r.body; emit(); } }, () => {});
  // Suggest my next message (GET /next-message), read as the front chat's is; off until read, or on a P9 without it.
  // { on, codex }: an agent with a switch of its own goes by it, any other by on.
  let guesses = {};
  const readGuesses = () => call('nextMessage', {}).then(r => { if (!stopped && r?.status === 200) { guesses = r.body ?? {}; emit(); } }, () => {});
  const call = (action, body) => liveCall(chat, action, body).then(x => x.r, () => ({}));
  const sure = p => p.then(r => r?.status ? r : { status: 503, body: { error: 'daemon-unavailable' } });
  // How long P9 has not answered, in seconds the page was on screen: over at GRACE, long at LONG. Hidden time does not count,
  // and it starts again each time the page is shown. Counted by the second: a laptop's sleep runs one late timer, not all.
  // start(after): counting from now, or once `after` seconds pass (a long poll P9 may hold); one already counting goes on.
  // holds: a second it says no to starts the count again.
  const clocks = new Set();
  const clock = (onOver, holds = () => true) => {
    let timer = null, n = 0, on = false;
    const c = {
      over: false, long: false, quick: () => n < QUICK,
      start(after = 0) { n = on ? Math.max(n, -after) : -after; on = true; if (!timer && !c.long && !globalThis.document?.hidden && !stopped) tick(); },
      again() { const was = c.over; clearTimeout(timer); timer = null; n = 0; c.over = c.long = false; if (on) c.start(); return was; },
      end() { clearTimeout(timer); timer = null; on = c.over = c.long = false; },
    };
    const tick = () => { timer = setTimeout(() => {
      timer = null; n = c.over || holds() ? n + 1 : Math.min(n, 0);
      if (n < LONG) tick();
      if (n === GRACE) { c.over = true; onOver(); } else if (n === LONG) { c.long = true; onOver(); }
    }, 1000); };
    clocks.add(c);
    return c;
  };
  // P9 itself: error is why its last answer was no good, own that P9 said so itself. Two clocks run until a full good answer
  // (reached). reach: no good answer. silent: no good answer while something shows it is P9 and not this device's network: the
  // address answered without its P9 (a proxy's 502, until sign), another P9 answers this page, or P9 is on this same computer
  // (here: the desktop's own, until a failure names an SSH host). A linked machine is only judged while this page's own answers.
  // unreached() is what the store and the other machines go by, at once; lost() (P9 is down, or refuses) and slow() are said.
  let own = false, sign = 0, here = !peer && !!chat && chat === globalThis.window?.p9?.chat;
  const silent = clock(() => { sayLost(); emit(); }, () => !own && (!!others.answering?.() || !peer && (here || Date.now() < sign)));
  const reach = clock(() => emit());
  const unreached = () => !!error || reach.over, lost = () => denied || silent.over || own && reach.over, slow = () => reach.over && !lost();
  const line = () => denied || own && reach.over ? error : silent.over ? isDown(others.name?.())
    : reach.over ? RECONNECTING + (reach.long ? ` Check this ${isRemotePhone() ? 'phone' : 'computer'}'s connection. P9 may also be off.` : '') : null;
  // Asked again at each failure: one held back (mayTell) is said later if P9 is still down.
  const sayLost = () => { if (silent.over && ready && !down && others.mayTell?.() !== false) { down = 'lost'; tell({ key: 'up', kind: 'P9', level: 'bad', txt: "P9 isn't answering. This window keeps trying and says when it is back." }); return true; } };
  const waiting = (after = 0) => { silent.start(after); reach.start(after); };
  const failed = r => {
    const moved = error !== why(r) || denied !== refuses(r);
    error = why(r); denied = refuses(r); own = ownWord(r); sign = r?.gateway ? Date.now() + FRESH : 0;
    if (r?.status && !own) here &&= !r.body?.host;
    waiting(); if (sayLost() || moved) emit();
  };
  const reached = () => { error = null; denied = own = false; sign = 0; heardAt = Date.now(); silent.end(); reach.end(); };
  // Between tries: about a second at first, then two.
  const again = c => pause(!c.quick() || globalThis.document?.hidden ? 2000 : 1000), retry = () => again(reach);
  // A retry's wait ends early when a remote first answers (p9:remote-up), so the chats load as the connecting layer closes,
  // and when the page is shown again or back online (onWake).
  const pause = ms => new Promise(res => {
    const done = () => { clearTimeout(timer); wakes.delete(done); globalThis.removeEventListener?.('p9:remote-up', done); res(); };
    const timer = setTimeout(done, ms);
    wakes.add(done); globalThis.addEventListener?.('p9:remote-up', done);
  });
  const macroBusy = new Set(), clicked = new Map(); // macroBusy: chat:macro with a run, stop or send still out; clicked: its last start
  const TWICE = 500; // ponytail: a second start of one macro this soon is a double click's second half, not a new run
  const card = liveCard({ call, usage, chat: id => chats.get(id), emit: () => { if (!stopped) emit(); } });
  // The window came back: every chat's folder is due again (a checkout removed or restored outside P9 has no event until
  // the daemon's next probe), so the open chat's draw reads it; a read already out stays ordered by its cursor (folderTakes).
  // The page shown again or back online asks again at once: it ends every wait, and every read out (orWoke), which a sleep may have cut.
  let era = 0;
  const wakes = new Set(), WOKE = {}, wake = () => { for (const w of [...wakes]) w(WOKE); }, onWake = () => { if (globalThis.document?.hidden) return; wake(); openFirst(); };
  // Each return to P9 on this phone, timed for its log. ponytail: this page's own P9 only; with a linked machine's chat drawn there is no line.
  const timed = !peer && isRemotePhone() ? phoneReturn() : null;
  const allDrawn = () => { if (!isDrawn()) timed?.skip(); const s = chats.get(active); if (!s || s.loaded && !s.stale && !s.reading) timed?.drawn(); };
  const onShown = () => { if (!document.hidden) timed?.show(cursor); if (!isDrawn()) timed?.skip(); if (document.hidden) timed?.hide(cursor); if ([...clocks].filter(c => c.again()).length) emit(); onWake(); };
  // side: a chat's own read, asked beside the live poll, so it is no further try.
  const orWoke = async (p, ms, side) => {
    if (!side) timed?.asked();
    let w, late; const woke = new Promise(res => { wakes.add(w = res); if (ms) late = setTimeout(res, ms, {}); });
    try { const r = await Promise.race([p, woke]); if (r?.status === 200) timed?.answered(); return r; } finally { wakes.delete(w); clearTimeout(late); }
  };
  globalThis.document?.addEventListener?.('visibilitychange', onShown); globalThis.addEventListener?.('online', onWake);
  // Settings' New chats save says what it kept, so the menus' "(Default)" marks follow at once, as on the old screen.
  const onStarts = e => { if (e?.detail && typeof e.detail === 'object') { starts = e.detail; emit(); } };
  if (!peer) globalThis.addEventListener?.('p9-new-chat-defaults', onStarts); // Settings saves to this page's own P9, not a linked machine's
  const onFocus = () => { for (const c of chats.values()) c.folderAsked = false; card.refresh(); readGuesses(); emit(); }; // the setting may have changed on another screen
  globalThis.addEventListener?.('focus', onFocus);
  globalThis.addEventListener?.('p9:front', readFront);
  globalThis.addEventListener?.('p9:next-message', readGuesses);
  // Pinned first, then the last message the user sent (or when the chat was made): a send moves a row; output, a turn
  // starting or ending, and the agent asking do not, so the list holds still while chats run.
  const order = () => [...chats.values()].filter(c => !hidden.has(c.id) && (!(c.quiet || c.past) || c.id === active)).sort((a, b) => !!b.pinned - !!a.pinned || saidAt(b) - saidAt(a));
  // One way a chat is opened, by a click, at startup or when the open one is deleted: shown, then its events read.
  // Picked for you: the chat last written in that is not archived, else any; a pin does not open it first.
  const pick = () => { const o = order().sort((a, b) => saidAt(b) - saidAt(a)); return o.find(s => !s.archived)?.id ?? o[0]?.id ?? null; };
  // A phone's page opened anew goes back to the chat the saved list names as open, else stays on the one it showed first from
  // that list, unless it was archived or deleted since. The page cannot tell a phone that dropped it from a user who closed it.
  let reopened = null;
  const stillOpen = () => order().find(s => s.id === reopened && !s.archived)?.id ?? null;
  // emit may open a linked chat instead (want); then that one's history is read, not this one's.
  // An earlier chat the user opened: listed from now on, also after the next read of the list, once the daemon has it.
  const openedHere = async c => { if (!c?.past) return; c.past = false; for (let i = 0; i < 5 && !stopped; i++) { const r = await call('importChats', { opened: c.id }); if (r?.status === 200 || r?.status === 404) return; await pause(2000); } };
  // closed: no chat is open since the open one went, by P9's own word; the page opens none by itself then.
  let closed = false;
  const show = (id, say = null) => { const was = active; active = id; newSay = say; closed = !!say; if (was !== id && chats.get(was)?.away) chats.delete(was); const c = chats.get(id); if (c) { c.quiet = false; openedHere(c); } if (was !== id) { drop(was); saveCache(); } emit(); if (id && active === id) load(chats.get(id)); allDrawn(); };
  // The open chat was deleted elsewhere. With something in its box it stays, as last read, until another chat is opened.
  const GONE = 'This chat was deleted.';
  const lose = s => { if (shownChat.id === s.id && shownChat.words) { s.away = GONE; chats.set(s.id, s); emit(); } else show(null, 'The chat you had open was deleted.'); };
  // A chat left on no pane, grown past one page (Show earlier, or a long run while open), keeps only what an unopened one
  // would: its newest TAIL boxes and its open asks; it is read again when opened. One page or less stays loaded, so
  // switching between two chats does not read each again.
  const drop = id => {
    const s = chats.get(id);
    if (!s?.loaded || s.reading || s.fetching || panes.has(id) || !(s.pages || s.events.length > TAIL * 2)) return;
    if ([...edits.values()].some(e => e.chat === id)) return;
    const ask = e => e.t === 'userAsk' || e.t === 'approval' || e.t === 'question';
    s.events = s.events.filter((e, i, all) => i >= all.length - TAIL || ask(e));
    Object.assign(s, { loaded: false, pages: 0, earlierError: null }); // held stays: the list's busy reads it; load() rebuilds it
  };
  // A "Continue on phone" link, #chat=<uuid> (also after its sign-in), opens that chat, once it is listed: a cold link whose
  // chat the first list lacks opens from a later one (emit). Only an exact uuid, as the login page passes on.
  const linked = () => /^#chat=([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/i.exec(globalThis.location?.hash ?? '')?.[1] ?? null;
  let want = linked();
  // A Continue-on-phone link is used once: when it opens its chat, or a chat you open wins over it, it leaves the address,
  // so a reload or a restored tab opens what you picked, not the link again.
  const dropLink = () => { want = null; if (linked()) try { history.replaceState(history.state, '', location.pathname + location.search); } catch {} };
  // A chat you choose (a pick, a search result, a notice, New chat).
  const openChat = id => { if (!ready) userPicked = true; dropLink(); show(id); };
  const onHash = () => { want = linked(); emit(); };
  globalThis.addEventListener?.('hashchange', onHash);
  // The unseen marks, under the old screen's key so either screen keeps what the other set: done, a turn ended with the chat
  // off screen (the bell's "<agent> finished"); failed, it errored. A chat on screen in a focused window is seen (emit).
  // mark saves one chat's over what is stored now: another window's or machine's older copy brings no cleared one back.
  const storedUnseen = () => { try { return JSON.parse(localStorage.getItem('p9-unseen') || '{}') || {}; } catch { return {}; } };
  let unseen = storedUnseen();
  const mark = (id, kind) => { const all = storedUnseen(); for (const m of [unseen, all]) { if (kind) m[id] = kind; else delete m[id]; } try { localStorage.setItem('p9-unseen', JSON.stringify(all)); } catch {} };
  // isDrawn: whether this store's open chat is the one drawn (multi-store.mjs draws one machine's at a time).
  let isDrawn = () => true;
  let clearing = false; // one draw for all the marks cleared together is on its way
  // Another window saved the marks: this one takes them over, storage wins. Its Dismiss all saves once for each chat, hence the wait.
  const onMarks = e => {
    if (e.key !== 'p9-unseen') return;
    unseen = storedUnseen();
    if (!clearing) { clearing = true; setTimeout(() => { clearing = false; emit(); }, 50); }
  };
  globalThis.addEventListener?.('storage', onMarks);
  const onScreen = id => (id === active && isDrawn() || panes.has(id)) && base.getState().focus === 'chat' && !globalThis.document?.hidden && (globalThis.document?.hasFocus?.() ?? true);
  const seen = id => { if (id && unseen[id] && onScreen(id)) mark(id); };
  // A turn that ends with no held message that starts the next one, off screen, leaves its mark; with the window in the
  // background, also a desktop notice that opens the chat. A note and a message waiting for a paused sprint start no turn
  // (server chat.mjs drain), so they do not hold the notice back. Only P9's words, never reply text (the old screen's finished()).
  const finished = s => {
    if (s.held?.some(h => !h.info && h.when !== 'pause') || onScreen(s.id)) return;
    if (unseen[s.id] !== 'failed') mark(s.id, 'done'); // failed outranks done
    if (globalThis.document?.hasFocus?.() !== false || typeof Notification !== 'function') return;
    const n = new Notification((NAMES[s.agent] ?? s.agent) + ' finished', { body: s.title || 'New chat' });
    n.onclick = () => { window.focus(); base.setFocus('chat'); if (chats.has(s.id)) openChat(s.id); };
  };
  // Live events only (a history replay never deletes the chat it is reading).
  // modes: a chat's report of its agent's mode list; a changed one reads GET /agents again (the old screen's rule), so modes
  // an agent lists only once it has run show without a reload.
  const seenModes = {};
  // macroList: a run started (the card's Last run); usage: a turn reported new plan limits.
  const lastCommands = {};
  const on = { deleted: s => { if (swaps.has(s.id)) return void (s.gone = true); chats.delete(s.id); card.forget(s.id); for (const e of edits.values()) if (e.chat === s.id) closeEdit(e); try { localStorage.removeItem(EK + s.id); } catch {} try { localStorage.removeItem('p9-note:' + s.id); } catch {} if (unseen[s.id]) mark(s.id); if (active === s.id) queueMicrotask(() => { if (active === s.id) s.ownDelete ? show(pick()) : lose(s); }); }, lists: newLists,
    macroList: s => card.macroList(s), usage: () => card.usage(),
    modes: (s, m) => { if (seenModes[s.agent] !== (seenModes[s.agent] = JSON.stringify(m))) loadAgents(); },
    commands: (agent, list) => { lastCommands[agent] = list; } };
  // Busy: a turn runs, a question waits, a send is out or a message is held, so a pick of what the
  // chat is on now may still be needed (a held message can change it before the next send).
  const sendNo = new Map();
  // An empty chat (its whole history read, no message, nothing on its way) may still change agent, or a profile's model: the
  // old screen's started() the other way round. swaps: chats being replaced; profiles: GET /profiles (ids, names, model names).
  // hidden: a replacement not yet handed over (and, while a create is out, any chat that appears: it may be that one), kept
  // out of the list so nothing is typed into it before the box moves; creating: creates still out.
  const swaps = new Set(), hidden = new Set(), made = new Set();
  let creating = 0;
  let profiles = [];
  const fresh = s => !!s?.loaded && s.more === undefined && !busy(s) && !swaps.has(s.id) && !s.events.some(e => e.t === 'user');
  // The menu of an empty chat, also while it is being replaced (swapTo: the agent it goes to, shown as picked until the change ends).
  const offers = s => !!s && !!agentList && (fresh(s) || swaps.has(s.id));
  // A chat's own name in its menu: its agent, or its provider profile.
  const railOf = s => s?.profile ? 'profile:' + s.profile.id : s?.agent;
  const busy = s => s.working || s.pending || sending.get(s.id) || s.held?.length;
  // A chat with a message in it keeps its thread when another agent's model is picked in its menu (the daemon's
  // switch), where an empty chat is replaced. Both (switch-store.mjs) load when a chat's menu is first drawn, or with
  // the first change-over, and the screen draws again then. A load that failed is tried again after 3 s, not at every draw.
  let sw = null, swLoad = null;
  const needSw = () => swLoad ??= loadSwitch().then(m => { sw = m.makeSwitch(chats, call, emit, busy, live, () => agentList, () => profiles, card.limits, () => stopped, NAMES, PROFILE_AGENT, swaps, made, hidden, stubOf, swappers, show, () => active, created, swapEnd, fresh, replace, s => saved(s, starts?.[s.agent])); emit(); }, () => { setTimeout(() => { swLoad = null; }, 3000); });
  // What the chat itself still runs: the turn, an ask it waits on, or background tasks past the turn. The side bar's Stop session
  // shows for it and the status line counts it as running.
  const runs = s => s.state !== 'stopped' && !!(s.working || s.pending || s.tasks);
  const state = s => s.pending ? 'needs-review' : s.working || sending.get(s.id) ? 'running' : ['stopped', 'moved'].includes(s.state) ? 'stopped' : 'idle';
  // The worker report shown above the composer: the newest, unless it was closed here or on the old screen (the same kept
  // keys) or its worker was archived. Its line in the chat is left out while it shows there.
  const reportOf = s => openReport(s, SHUT.get(), id => !!chats.get(id.slice(6))?.archived);
  const reportLine = (s, c) => { const e = s.events.findLast(x => x.t === 'report'); return c && e?.id === c.id && e.text === c.text ? e : null; };
  // A worker's open approval or question is drawn in the chat that started it too (and in that chat's own parent), under
  // the worker's title: the worker's own ask, so answering here answers it there. A worker whose ask came before this
  // page loaded is read first (load does nothing while it reads or once it has).
  const kin = (id, seen = new Set([id])) => [...chats.values()].filter(k => k.parent === id && !seen.has(k.id)).flatMap(k => (seen.add(k.id), [k, ...kin(k.id, seen)]));
  // The open Asks a chat stands for, for its row's count and its Asks list alike: a front chat's are its workers' (theirs
  // too, however deep) and then its own; any other chat's, its own.
  const asksFor = s => [...(s?.front ? kin(s.id).flatMap(k => openAsks(k.id)) : []), ...openAsks(s?.id)];
  const workerAsks = s => kin(s.id).filter(k => k.pending && k.state !== 'stopped' && !k.archived).flatMap(k => {
    const own = toMessages(k).filter(m => m.ask);
    if (!own.length && !k.loaded) load(k);
    return own.map(m => ({ ...m, ask: { ...m.ask, from: k.title || 'New chat' } }));
  });
  // a message equal to the one drawn last time is that same object, so the screen skips redrawing it (NextApp.tsx
  // keeps each drawn row by its message); one streamed batch then redraws only the reply that grew.
  let shownMsgs = new Map();
  const keep = list => { const was = shownMsgs; shownMsgs = new Map(); return list.map(m => { const old = was.get(m.id), out = old && same(old, m) ? old : m; shownMsgs.set(m.id, out); return out; }); };
  // The chats with a worker still running (busy or holding background tasks): their side bar menu offers Stop session.
  const workersRunning = () => new Set([...chats.values()].filter(c => c.parent && (busy(c) || c.tasks) && c.state !== 'stopped').map(c => c.parent));
  const rows = () => { const held = workersRunning(); return order().map(s => thread(s, held)); };
  const pastRows = () => [...chats.values()].filter(c => c.past && c.id !== active && !hidden.has(c.id)).sort((a, b) => saidAt(b) - saidAt(a)).map(s => ({ ...head(s), state: state(s) }));
  // The linked chats' names its messages may hold: as they are called now, and as they were when a link in what is loaded was made.
  const namesOf = s => [...new Map([...(s.linkNames ?? []), ...(s.links ?? []).flatMap(id => chats.get(id)?.title ? [[chats.get(id).title, id]] : [])])].map(([title, id]) => ({ title, agent: chats.get(id)?.agent }));
  // What a list, a search and a project's page draw of a chat: all an earlier one that nobody opened needs, however many there are.
  // Empty while it is not known: never a made-up word.
  const nameOf = id => [...projects, ...shelved].find(p => p.id === id)?.name ?? savedProjects.get(id)?.name ?? '';
  // Its icon and colour for the phone's saved list. None for an archived project: the page draws none there either.
  const markOf = id => { const { icon, color } = projects.find(p => p.id === id) ?? savedProjects.get(id) ?? {}; return { ...(icon && { projectIcon: icon }), ...(color && { projectColor: color }) }; };
  const head = s => ({ id: s.id, title: s.title || 'New chat', agent: NAMES[s.agent] ?? s.agent, agentId: s.agent, projectId: s.project,
    projectName: s.project ? nameOf(s.project) : 'No project', updated: ago(s.used ?? s.created), usedAt: s.used ?? s.created ?? 0, saidAt: saidAt(s), pinned: !!s.pinned, archived: !!s.archived });
  const thread = (s, held) => ({ ...head(s), ...(savedProjects.has(s.project) && markOf(s.project)),
    lastEvent: s.events?.findLast(e => e.t !== 'lane')?.t ?? null, model: s.model ?? '', branch: s.branch ?? '',
    asks: asksFor(s).filter(a => a.state === 'open').length, ...(s.front && { ownAsks: openAsks(s.id).filter(a => a.state === 'open').length }), state: state(s), ...(state(s) === 'running' && s.turnAt && { since: s.turnAt }), unseen: unseen[s.id] ?? null, pr: card.prMark(s.id), repo: s.repo ?? null, askable: !!s.askable, prWake: s.prWake, links: s.links ?? [], ...(s.id === active && { names: namesOf(s) }), ...(s.front && { front: true }), ...(s.limit && { limit: s.limit }), ...(s.compacting && { compacting: true }), worker: !!s.parent, parentId: s.parent ?? s.far ?? null, ...(s.far && { far: true }), ...(s.sprint && { sprint: s.sprint }),
    // The cards its agent pinned (pin_card), in the order they came; a worker report is not one of them (it is drawn apart).
    ...(s.sprintClosed && { sprintClosed: true }), // a closed sprint's lead: its Workers keep Clear this chat
    cards: [...(s.cards?.values() ?? [])].filter(c => !isReport(c.id)),
    report: (c => c ? { key: reportKey(s, c), text: c.text, worker: chats.get(c.id.slice(6))?.title ?? null } : null)(reportOf(s)),
    goal: (plan => s.front && plan.length ? statusOf(plan) : s.goal?.objective ? { title: s.goal.objective, steps: plan, ...(plan.length && { plan: planMd(s) }), agent: { status: s.goal.status ?? 'active', checks: s.goal.iterations ?? 0, lastCheck: s.goal.lastReason ?? null, fixed: !sendable(s) } } : plan.length ? { title: 'Plan', steps: plan, plan: planMd(s) } : null)(planSteps(s)),
    messages: s.id === active && s.loaded ? keep([...toMessages(s, id => chats.get(id)?.title, reportLine(s, reportOf(s)), sw?.divider), ...phoneQueue(s.id), ...workerAsks(s)].map(m => m.ask && answered.has(m.id.replace(':ask:', ':')) ? { ...m, ask: { ...m.ask, sending: true } } : m.userAsk ? { ...m, userAsk: askOf(m.userAsk) } : m)) : [], loading: s.id === active && !s.loaded,
    // The user's own prompts, oldest first, for Up and Down in the box: not another chat's, a note, an answer or one joined from several senders.
    ...(s.away && { away: s.away }),
    prompts: s.id === active ? ownPrompts(s.events) : [],
    // The agent's guess at the next message, for the empty box; not one the user dismissed (dropGuess), nor behind a send on its way, nor where nothing can be sent.
    guess: s.id === active && (guesses[s.agent] ?? guesses.on) === true && s.guess && s.guess.cur !== s.noGuess && !sending.get(s.id) && !s.profile?.gone ? s.guess.text : null,
    loadError: s.id === active && (s.loadDenied || s.loadClock?.over) ? s.loadError ?? why() : null, more: s.id === active && !!s.loaded && s.more !== undefined,
    earlierError: s.id === active ? s.earlierError ?? null : null, pages: s.pages ?? 0, // pages: Show earlier pages put in front
    sending: !!sending.get(s.id), sendShare: shares.get(s.id) ?? null, sendError: refused.get(s.id) ?? null, handedOff: handed.has(s.id) && !taking.has(s.id), takingBack: taking.has(s.id),
    canStop: !!(s.loaded && (s.working || s.pending)), stopping: stops.has(s.id), // Stop: on a turn the daemon confirmed
    // The side bar's Stop session: anything still running (the turn, background tasks past it, a worker it started) ends.
    running: state(s) === 'running' || runs(s), canHalt: runs(s) || s.state !== 'stopped' && held.has(s.id), halting: halts.has(s.id),
    // The agent's slash commands (name and what it does), or the last list this agent kind sent before this chat sends its
    // own, as the old screen's lastCommands: the list above the box, and a command goes without the box's quotes.
    commands: s.commands ?? lastCommands[s.agent],
    ...(s.id === active && s.folderToConfirm && { folderToConfirm: s.folderToConfirm }),
    folderPick: !s.project && fresh(s), // an empty chat outside a project can start again in another folder (pickFolder)
    fresh: fresh(s), // an empty chat, which can start again on another machine (the box's machine chip)
    // The lost picks, also on the line above the box: a send from the box with the menu shut still says what goes without.
    pickNote: s.id === active ? [said(live(s).lost), wentSay(s), s.swapNote].filter(Boolean).join(' ') || null : null,
    // A switched chat whose new agent is still owed its handover: it goes in front of the next message. The line above
    // the box says so, and its x switches back (cancelSwitch).
    handoverTo: s.id === active && sw?.due(s) || null,
    handoverBack: s.id === active && !!sw?.back(s),
  });
  // The card's rows are the open chat's, never the seeded ones: empty until the chat has loaded.
  const NO_CARD = { goal: null, macros: [], macrosRead: false, usage: { windows: [] }, artifacts: [], changes: [], workspace: { folder: '', hasGit: false, branch: null, status: '', scripts: [] }, git: { st: null, run: null } };
  // The card with no open chat: the git line says why there is no status (the list or a chat still loading, or none open).
  const noCard = () => ({ ...NO_CARD, workspace: { ...NO_CARD.workspace, status: active || !ready ? 'Loading…' : 'No chat open' } });
  // An ask by its card's ID (an ask's ID names its request), and one answer sent for it (answerApproval, answerQuestion).
  // An Ask drawn from a chat's events that the list did not bring (its read failed).
  const findAsk = id => { for (const c of chats.values()) { const e = c.events.find(x => x.t === 'userAsk' && x.ask.id === id); if (e) return e.ask; } return null; };
  const askerOf = messageId => String(messageId).split(':ask:')[0]; // an ask's ID starts with the chat that asked
  const asked = (chatId, messageId, t) => { const req = String(messageId).split(':ask:')[1]; return chats.get(chatId)?.events.find(x => x.t === t && String(x.request) === req); };
  // to: the chat that asked (a worker's ask is answered from its parent's screen); chatId: the one shown, which says a failure.
  const answerOnce = (chatId, e, answer, to = chatId) => {
    const key = to + ':' + e.request;
    if (!ready || answered.has(key)) return false; // a saved ask may be over: it waits for the fresh list
    answered.add(key); emit();
    call('answer', { id: to, request: e.request, answer }).then(r => {
      // A retry that went through clears the failed try's words: only that request's, and only while they are still the
      // ones shown (a send's or a macro's refusal since, or another card's, stays).
      const [k, words] = failedAnswer.get(chatId) ?? [];
      if (r?.status < 400) { if (k === key && refused.get(chatId) === words) { refused.delete(chatId); failedAnswer.delete(chatId); emit(); } return; }
      const text = chatFailed('answer', r?.body, 0) ?? `Could not send your answer (${r?.body?.error || 'no answer'}).`;
      answered.delete(key); refused.set(chatId, text); failedAnswer.set(chatId, [key, text]); emit();
    });
    return true;
  };
  // The Files panel's Current project (next/files.tsx): its root and the line above the tree, as the old screen's.
  const fileRootOf = s => { const p = s?.project ? projects.find(x => x.id === s.project) : null, root = filesRoot(p) ?? (s?.folder && !s.folder.startsWith(':') ? s.folder : '');
    return { root, label: root.startsWith(':project-files/') ? p.work.kind !== 'p9' ? p.work.folder : p.name + ' / files' : root || 'Workspace' }; };
  // The card's Background tasks: the open chat's, as the daemon lists them (a start time, not a clock: the list is not redrawn each second).
  const taskRows = s => (s?.state === 'stopped' ? [] : s?.taskList ?? []).map(t => ({ id: t.id, title: t.title, kind: t.kind, status: 'running',
    elapsed: Number.isFinite(t.at) ? 'since ' + new Date(t.at).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }) : 'running' }));
  // openAsks: a front chat lists its workers' Asks too, each with the worker's title (from).
  const getState = (cardToo = true) => ({ ...base.getState(), ...((cardToo ? card.view(chats.get(active)) : null) ?? noCard()), tasks: taskRows(chats.get(active)), chats: rows(), past: pastRows(), activeChatId: active, closed, userName, noteStamp, openAsks: asksFor(chats.get(active)).map(a => ({ ...askOf(a), ...(a.chat !== active && { from: chats.get(a.chat)?.title ?? 'A worker' }) })), projects, archivedProjects: shelved, front: front && { on: front.on === true, name: String(front.name ?? ''), open: [...chats.values()].find(c => c.front && !c.archived)?.id ?? null }, fileRoot: fileRootOf(chats.get(active)), live: { error: line() ?? newSay, ready, listed: projectsIn, saved: savedList && !ready, offline: unreached(), lost: lost(), slow: slow(), told: !!down, away: globalThis.navigator?.onLine === false, memory: memory && formatNotice({ key: 'health:working', txt: memory }, true).txt }, switchAsk: sw?.ask(active) ?? null, modeAsk: ask?.id === active ? { title: `Turn on ${ask.mode} for ${menu(chats.get(active)).agents.find(a => a.id === railOf(chats.get(active)))?.name}?`, text: LOOSE[ask.mode] } : null, ...menu(chats.get(active)) });
  // The model menu, for the open chat, as the old screen's Model and Effort pills read it: the chat's own lists (its 'config'
  // event), else its agent's last (model-lists.mjs); a pick waits on the chat (modelPick, pick) and goes with its next send.
  // ponytail: the first Fast-mode picker is the Speed toggle, and no row is marked Default yet.
  // The chat's lists as the old screen reads them: a profile chat has its one model; otherwise its
  // own report, with the agent's newer list's options when that is newer. A pick the lists no longer offer, or one that is
  // what the chat reported it is on, is no pick: it is not shown pending and not sent.
  const live = s => {
    const a = s.agent, kept = lastModels[a], m = s.profile?.model;
    const pm = s.profile && fresh(s) && profiles.find(p => p.id === s.profile.id)?.models?.filter(x => typeof x === 'string') || null;
    const own = s.profile ? m ? { current: m, options: (pm ? pm.includes(m) ? pm : [m, ...pm] : [m]).map(x => ({ value: x, name: x })) } : null
      : s.models && kept && (s.modelsAt || 0) < (listsAt[a] || 0) ? { current: s.models.current, options: kept.options } : s.models || kept || null;
    const pk = (s.profile ? s.pickers : s.pickers ?? lastPickers[a]) || [], options = own?.options ?? [];
    // Only the chat's own report says what it is on: the agent's list says what can be picked (a new chat starts on the
    // agent's default, not on what another chat last reported).
    const mine = s.profile ? m : s.models?.current, modelPick = s.modelPick && !over(s, '', s.modelPick, mine) && options.some(o => o.value === s.modelPick) ? s.modelPick : null, pick = {};
    for (const p of pk) { const v = s.pick?.[p.id]; if (v !== undefined && (!s.pickers || !over(s, p.id, v, p.current)) && p.options.some(o => o.value === v)) pick[p.id] = v; }
    // A stored pick the lists no longer offer (its picker by id, or its option, is gone) is lost: settle moves it to the
    // notice.
    const lostModel = s.modelPick && s.modelPick !== mine && own && !options.some(o => o.value === s.modelPick) ? s.modelPick : null;
    const lostIds = Object.keys(s.pick ?? {}).filter(k => !pk.some(p => p.id === k && p.options.some(o => o.value === s.pick[k])));
    const lost = [...new Set([...Object.values(s.unoffered ?? {}).map(n => n.v), lostModel, ...lostIds.map(k => s.pick[k])].filter(Boolean))];
    // The mode: the chat's own (its 'mode' event; an unsent one that has reported none starts as a new chat does, startMode;
    // a sent one whose mode is not in the events read keeps the daemon's saved mode, so none is shown or sent), and a pick
    // of one its agent lists (GET /agents) that it is not on. An agent whose modes have no Plan (Codex) gets its Plan from its collaboration picker's plan option, on top of
    // that mode (the old Mode pill's planOn), so it is shown, picked and left through that picker.
    const modePick = s.modePick && s.modePick !== s.mode && modes[a]?.includes(s.modePick) ? s.modePick : null;
    const planP = !modes[a]?.includes('Plan') ? pk.find(p => pickerKind(p) === 'collab') : null, plan = planP && (planP.options.find(o => /plan/i.test(o.value)) || planP.options.find(o => /plan/i.test(o.name)));
    const planOn = !!plan && (pick[planP.id] ?? (s.pickers && planP.current)) === plan.value;
    const own0 = s.mode || (!s.sent && s.more === undefined ? startMode(a) : undefined), modeNow = planOn ? 'Plan' : modePick || own0;
    return { own, options, pk, modelPick, pick, mine, lost, lostModel, lostIds, modePick, planP, plan, planOn, modeNow, own0 };
  };
  const menu = s => {
    const a = s?.agent, { own, options = [], pk = [], modelPick, pick = {}, mine, lost = [], modePick, planP, plan, modeNow } = s ? live(s) : {};
    const eff = pk.find(p => pickerKind(p) === 'effort'), fast = pk.find(p => pickerKind(p) === 'model'), runner = agentList?.find(x => x.id === a);
    const startEffort = eff && (starts ? defaultEffort(eff.options, starts, a, runner?.effortDefaultFrom) : listMark[a]?.pickers?.[eff.id]);
    const val = p => pick[p.id] ?? (s.pickers ? p.current ?? '' : p === eff && runner?.effortDefaultFrom && fresh(s) ? startEffort || '' : '');
    // "(Default)" marks what a new chat starts on (the old screen's isDefault): the saved New chats default while the agent
    // still offers it, else the agent's own start value. A save in this window's Settings (starts) counts at once; else the
    // daemon's list says it (listMark). Once this window has
    // Settings' answer, a cleared default is the agent's own value, not the list's older mark.
    // Not on a profile's rows, nor on a row the agent already calls default.
    const startOn = (g, p) => { const mine = p ? p === eff && startEffort : starts?.[g]?.model, m = starts ? listDef[g] : listMark[g] ?? listDef[g];
      return mine && (p ? p.options : lastModels[g]?.options)?.some(o => o.value === mine) ? mine : p ? m?.pickers?.[p.id] : m?.model; };
    const dflt = (g, p, o) => !(p && s?.profile) && !String(g).startsWith('profile:') && !/default/i.test(o.name) && o.value === startOn(g, p) ? o.name + ' (Default)' : o.name;
    const name = s?.profile?.name || runner?.name || NAMES[a] || a;
    // sm: a started chat's rail and the other agents' rows (switch-store.mjs menu), once that has loaded; until then the
    // chat lists only its own agent.
    const sm = (s && (sw ?? void needSw()))?.menu(s, a, name), me = railOf(s);
    const choices = p => p ? p.options.map(o => ({ value: o.value, label: dflt(a, p, o) })) : [];
    const v = modelPick || mine, named = x => options.find(o => o.value === x)?.name || x;
    const next = [modelPick && named(modelPick), modePick, ...[eff, fast, planP].filter(p => p && pick[p.id] !== undefined).map(p => p.options.find(o => o.value === pick[p.id])?.name || pick[p.id])].filter(Boolean);
    const st = s?.profile ? '' : listState[a], gone = own && v && !options.some(o => o.value === v) ? s.model || v : '';
    const status = st === 'loading' ? `Reading ${name}'s models…`
      : st === 'failed' ? (options.length ? `Could not read ${name}'s models just now. This is the last list it reported.` : `Could not read ${name}'s models. Is ${name} signed in?`) : '';
    const readP9Permissions = s ? async () => {
      const r = await call('chatSafety', { id: s.id });
      if (r?.status !== 200) return 'P9 permissions could not be checked.';
      const { tier, locked, keepAsking, capped } = r.body;
      if (locked) return 'Agent lock is on. P9 tools can read.';
      const selected = modeNow === 'Plan' ? 0 : agentModes[a]?.find(m => m.name === modeNow)?.tier;
      const effective = tier ?? (keepAsking && selected > 0 && selected < 4 ? 1 : selected);
      const hint = ['P9 tools can read.', 'P9 asks before making changes.',
        'P9 allows project edits and asks before running commands.', 'P9 allows routine work and asks before sensitive changes.',
        'P9 allows routine and sensitive actions. Owner-only actions still need you.'][effective];
      if (!hint) return 'P9 will check permissions when this chat starts.';
      return [keepAsking && effective === 1 && 'Keep asking is on.', capped && 'This worker is limited by its parent chat.', hint].filter(Boolean).join(' ');
    } : undefined;
    const perms = [...(s && agentModes[a] || []).filter(m => modes[a]?.includes(m.name)).map(m => ({ value: m.name, label: m.name, tier: m.tier, hint: LOOSE[m.name] || TIERS[m.tier] })),
      ...(plan && modes[a]?.length ? [{ value: 'Plan', label: 'Plan', tier: 0, hint: 'Plans with you first: changes nothing until you go on.' }] : []),
      // An agent with no Plan mode of its own (Codex) whose running chat has not offered its collaboration picker yet: Plan is
      // shown off, with why (the old Mode menu's noPlan).
      ...(!plan && s?.pickers && modes[a]?.length && !modes[a].includes('Plan') ? [{ value: 'Plan', label: 'Plan', tier: 0, hint: '', off: `${name} has not offered its plan mode in this chat yet` }] : [])];
    const note = !s ? '' : [status, s.profile?.gone && 'This profile was removed in Settings, so this chat can be read but not continued.', gone && `This chat was on ${gone}, which ${name} no longer lists. Pick one of these.`, said(lost),
      next.length && `${next.join(', ')} pending: it applies with your next message.`].filter(Boolean).join(' ');
    return {
      // An empty chat offers every agent and the models each last listed; picking one replaces the chat. The click on a
      // name is a pick too (byName, and setModelConfig with no model): the chat goes to that agent on its default model.
      // The names keep one order whichever the chat is on: a click must not put another name under the pointer.
      // A started chat's names only browse: its pick is always a row.
      // The provider profiles that list a model follow (Claude behind another provider's models), as 'profile:<id>' (the old
      // New chat menu's rows).
      // A started chat offers them too: a pick there switches the chat, after a confirm (setModelConfig). off: why an
      // agent's rows cannot be picked now. A profile chat's own profile can list other models: they are rows of its rail.
      agents: !s ? [] : sm ? sm.agents
        : (l => l.some(x => x.id === me) ? l : [{ id: me, name }, ...l])(offers(s) ? [...agentList.map(x => ({ id: x.id, name: x.name })), ...profiles.filter(p => p.models?.some(m => typeof m === 'string')).map(p => ({ id: 'profile:' + p.id, name: p.name }))] : []),
      // Another agent's row has the ID agent + newline + model (no model ID holds a newline): the menu hands back only the
      // ID, so a star or a pick says whose row it was, and the chat's own model lights only its own row.
      models: [...options.map(o => [me, o, true]), ...(sm?.rows ?? []), ...(offers(s) ? agentList : []).filter(x => x.id !== me).flatMap(x => (lastModels[x.id]?.options ?? []).map(o => [x.id, o])),
        ...(offers(s) ? profiles : []).filter(p => 'profile:' + p.id !== me).flatMap(p => (p.models ?? []).filter(m => typeof m === 'string').map(m => ['profile:' + p.id, { value: m, name: m }]))]
        .map(([g, o, mine, off]) => ({ id: mine ? o.value : g + '\n' + o.value, name: dflt(g, null, o), agentId: g, favorite: favs.has(g + ':' + o.value), shortcut: '', ...(off && { off }) }))
        // The menu tells rows apart by name for the keyboard (model-menu's cmdk value, which it trims), so no two rows share
        // one once trimmed: a name an earlier row has gets its agent's name, then a number, until none has it.
        .map(function (r) { const g = agentList?.find(x => x.id === r.agentId)?.name || profiles.find(p => 'profile:' + p.id === r.agentId)?.name || r.agentId, b = r.name.trim(); let n = b, k = 1;
          while (this.has(n)) n = `${b} (${g}${k > 1 ? ' ' + k : ''})`, k++; this.add(n); return n === r.name ? r : { ...r, name: n }; }, new Set()),
      modelConfig: { agentId: (offers(s) && swaps.has(s.id) ? s.swapTo : me) ?? '', modelId: v ?? '', effort: eff ? val(eff) : '', speed: fast ? val(fast) : '', permission: modeNow || '' },
      modelMenu: { efforts: choices(eff), speeds: choices(fast), permission: !!perms.length, permissions: perms, readP9Permissions, p9Chat: s?.id, note, byName: offers(s), leaving: swaps.has(s?.id) },
    };
  };
  // Every chat is settled before each draw: a report, history or list read for one chat changes the agent's shared list,
  // which can end or drop another chat's pick.
  const emit = () => {
    if (want && ready && chats.has(want)) { const id = want; dropLink(); return show(id); }
    const main = lent ?? active;
    seen(main); for (const id of panes.keys()) seen(id); for (const c of chats.values()) settle(c);
    // A listener may read the state again itself (multi-store.mjs), so in a pane's call it runs with the open chat back too.
    const say = () => { const snap = getState(); for (const fn of listeners) fn(snap); };
    if (lent) under(lent, say); else say();
  };

  // One live event: a new chat comes in as loaded (it has no history); an event for a chat being read is also kept to
  // apply again on top of what the read returns. An unopened chat takes events too (title, pin, archive, working),
  // trimmed to the tail. Projects are read again when a chat's project may have changed (the old screen's rule).
  // /next's one rule for a pick: it is used once the message that carried it no longer waits (s.taken, what the last accepted
  // send carried and the held ID it waits under). Until then nothing the page reads ends it, and one picked after the send is
  // the next message's. A pick no message waits with also ends when the chat reports it is on it, unless the chat is busy. One
  // the menu no longer offers moves, by the setting it was for ('' for the model, else the picker id), to the notice and
  // is not kept, so a later list cannot bring it back unasked. The notice ends when that setting is picked again or a send
  // is taken. Each notice is its own entry ({ v }), so a send ends only the ones it went without, not a later drop of the
  // same value. The shared handler is main's: it ends only a pick the chat reports it is on.
  const settle = (s, was = picks(s)) => {
    if (s.modePick && over(s, MODE, s.modePick, s.mode)) s.modePick = null;
    if (!was.modelPick && !Object.keys(was.pick).length) return;
    s.modelPick = over(s, '', was.modelPick, s.models?.current) ? null : was.modelPick;
    s.pick = {}; for (const k in was.pick) if (!over(s, k, was.pick[k], s.pickers?.find(p => p.id === k)?.current)) s.pick[k] = was.pick[k];
    const { lostModel, lostIds } = live(s);
    if (!lostModel && !lostIds.length) return;
    s.unoffered = { ...s.unoffered };
    if (lostModel) { s.unoffered[''] = { v: lostModel }; s.modelPick = null; }
    for (const k of lostIds) { s.unoffered[k] = { v: s.pick[k] }; delete s.pick[k]; }
  };
  // s.taken holds a value by picker id ('' the model, MODE the mode); HELD: the ID its message waits under, null once it went,
  // undefined when the daemon did not say; SENT: that ID once it went, until its settings are in; AT: when it was accepted,
  // to compare with when the cursor was asked for (askedAt).
  const MODE = Symbol('mode'), HELD = Symbol('held'), SENT = Symbol('sent'), AT = Symbol('at'); let tick = 0, askedAt = 0;
  const over = (s, k, v, now) => v == null || v === now && (s.taken?.[k] === v ? !s.taken[HELD] : !busy(s) && !localQ(s.id).length);
  const unsent = (s, k) => { if (s.taken) s.taken = { ...s.taken, [k]: undefined }; s.anew = { ...s.anew, [k]: undefined }; s.went = null; }; // anew: picked since the last send began
  // how: 1 handed back before this answer came, 0 gone already.
  const accepted = (c, b, carried, how = b?.held && taken.get(b.held)) => {
    c.went = null; c.taken = how === 1 ? null : { ...carried, ...c.anew, [HELD]: b?.held && how !== 0 ? b.held : b?.held || b?.turn ? null : undefined, [SENT]: how === 0 ? b.held : null, [AT]: ++tick };
  };
  // The message went: what it carried is no longer picked. say: it left the queue where the page could not see how, so what
  // the chat is not on is said (s.went) until the next pick or send.
  const use = (s, say = false) => {
    const t = s.taken, went = [], end = (k, v, now, o) => { if (v == null || t[k] !== v) return false; if (say && now != null && v !== now) went.push(o?.find(x => x.value === v)?.name ?? v); return true; };
    if (end(MODE, s.modePick, s.mode)) s.modePick = null;
    if (end('', s.modelPick, s.models?.current, s.models?.options)) s.modelPick = null;
    s.pick = { ...s.pick }; for (const k in s.pick) { const p = s.pickers?.find(x => x.id === k); if (end(k, s.pick[k], p?.current, p?.options)) delete s.pick[k]; }
    s.taken = { ...t, [HELD]: null, [SENT]: null }; if (went.length) s.went = went;
  };
  const wentSay = ({ went }) => went ? `${went.join(', ')} ${went.length > 1 ? 'are' : 'is'} no longer picked: ${went.length > 1 ? 'their' : 'its'} message left the queue.` : null;
  // What events say of the message the last send became. Handed back: its picks wait again. Sent: the daemon writes that before
  // it sets the model, mode and effort, any of which can fail, so a pick ends at its report (over), or all of them at the
  // turn's first output or end. True: it went, and neither is in yet.
  const judge = (s, events) => {
    const h = s.taken?.[HELD] ?? s.taken?.[SENT]; let left = false; if (!h) return left;
    for (const e of events) {
      if (e.type === 'unheld' && e.data?.id === h) { s.taken = null; return false; }
      if (e.type === 'user' && e.data?.held?.includes?.(h)) { left = true; s.taken = { ...s.taken, [HELD]: null, [SENT]: h }; }
      else if (s.taken[SENT] && (e.type === 'turn-end' || ['agent_message_chunk', 'agent_thought_chunk', 'tool_call'].includes(e.data?.sessionUpdate))) { use(s); return false; }
    }
    return left;
  };
  // A mode pick goes with the next send; the last pick is kept per agent for new
  // chats (the old Mode pill's p9-mode:).
  let ask = null;
  const store = (k, v) => { try { return v === undefined ? localStorage.getItem(k) : localStorage.setItem(k, v); } catch { return null; } };
  // The phone's own queue: a message sent with the phone offline, or on the
  // phone while the chat waits on a question or approval (sent then, it would decline it), waits in this phone's storage,
  // through a reload, and goes once it can, with when 'queue' under its own operation ID (its qid): a lost answer or a
  // reload sends it again under that ID and the daemon replays it, never a second copy. One behind it queues too, so the
  // order holds. Its picks are the ones at the press, as a send's. A refusal puts it back in the box ("Not sent"), as there.
  // ponytail: text only, as the old one (a message with files is sent as ever); the same key, so one it kept goes too.
  const QK = 'p9-queue:', qGoing = new Set(), qDone = new Set(), qBusy = new Set(), qWait = new Map();
  const offline = () => globalThis.navigator?.onLine === false;
  // qDone: sent, or taken back, even if storage refused the write that removes it, so it never goes twice.
  // 0.1.8's desktop kept its queue as plain strings under the same key. Each reads as an entry whose qid is its chat,
  // position and words, the same on every read and in every window with nothing saved first: a failed save cannot drop
  // it. The first send's keepQ writes the rest back as entries.
  const localQ = id => { try { let a = JSON.parse(localStorage.getItem(QK + id) ?? '[]'); if (!Array.isArray(a)) return [];
    a = a.map((x, i) => typeof x === 'string' ? { qid: id + '\0' + i + '\0' + x, text: x } : x);
    return a.filter(x => typeof x?.text === 'string' && typeof x.qid === 'string' && !qDone.has(x.qid)); } catch { return []; } };
  const keepQ = (id, items) => { try { if (items.length) localStorage.setItem(QK + id, JSON.stringify(items)); else localStorage.removeItem(QK + id); return true; } catch { return false; } };
  const phoneQueue = id => localQ(id).map(q => ({ id: `${id}:local:${q.qid}`, role: 'user', text: q.text,
    author: qGoing.has(q.qid) ? 'Sending…' : offline() ? 'Queued on this phone until it is online' : chats.get(id)?.pending ? 'Queued until you answer' : 'Queued on this phone',
    held: { id: 'local:' + q.qid, back: !qGoing.has(q.qid), at: q.at, now: false } }));
  // One chat's queue, oldest first, one at a time, while online and no ask is open. turn-running (a turn still stopping) is
  // final for its ID, so it takes a new one; no answer keeps its ID. Both wait, doubling from 2 s to a minute.
  // Only a chat in the list that can take a message (not leaving or moved): another's waits until it shows up, as the old
  // page drained only its conversations. A refusal stops the line, so the ones behind it stay queued.
  const sendable = c => c && !c.leaving && c.state !== 'moving' && c.state !== 'moved';
  const drainQ = async (id) => {
    if (qBusy.has(id) || stopped) return;
    qBusy.add(id);
    try {
      for (let q = localQ(id)[0]; q && !stopped && !offline() && sendable(chats.get(id)) && !chats.get(id).pending; q = localQ(id)[0]) {
        qGoing.add(q.qid); emit();
        // After a send of this chat still on its way, or a Stop, so it never goes before them.
        await lines.get(id); await stops.get(id)?.done;
        // An entry with no `at` is 0.1.8's (old-phone.mjs): it goes under the operation ID 0.1.8 sent it under, or one made
        // from its qid, the same on every try. Not loaded, it is not sent under another ID: it waits for the next drain.
        let op = q.qid;
        if (!q.at) try { op = (await import('./old-phone.mjs')).oldOp(id, q); } catch { qGoing.delete(q.qid); break; }
        // In 0.1.8's key order: the daemon matches a replayed operation by its exact body.
        const { model, mode, config } = q;
        const { r } = await liveCall(chat, 'prompt', { id, text: q.text, ...(mode && { mode }), ...(model && { model }), ...(config && Object.keys(config).length && { config }), ...(q.links && { links: q.links }), ...(q.typed && { typed: q.typed }), when: 'queue', op }, sendCap).catch(() => ({ r: {} }));
        qGoing.delete(q.qid);
        const e = r.body?.error;
        if (!r.status || r.status === 503 || r.status === 409 && (e === 'turn-running' || e === 'outcome-unknown')) {
          if (e === 'turn-running' && !keepQ(id, localQ(id).map(x => x.qid === q.qid ? { ...x, qid: crypto.randomUUID(), at: x.at ?? Date.now() } : x))) refused.set(id, "Still queued: this phone's storage is full, so it cannot try again yet.");
          const w = Math.min(60000, (qWait.get(id) ?? 1000) * 2); qWait.set(id, w); setTimeout(() => void drainQ(id), w); break;
        }
        qWait.delete(id); qDone.add(q.qid); keepQ(id, localQ(id));
        if (r.status !== 200 && r.status !== 202) { refused.set(id, `Not sent: ${chatFailed('prompt', r.body, 0) ?? e ?? 'HTTP ' + r.status}`); back(id, q.text, [], q.names && { names: q.names }); break; }
        const c = chats.get(id); if (c) { accepted(c, r.body, { ...config, '': model, [MODE]: mode }); refused.delete(id); c.earlierError = null; }
      }
    } finally { qBusy.delete(id); emit(); }
  };
  // The machine is not linked any more: what waits on this phone for one of its chats goes back in the box.
  const unqueue = id => { const all = localQ(id).filter(q => !qGoing.has(q.qid)); for (const q of all) { qDone.add(q.qid); back(id, q.text, [], q.names && { names: q.names }); } if (all.length) { keepQ(id, localQ(id)); emit(); } };
  const drainAll = () => { if (offline() || stopped) return; try { for (let i = 0; i < localStorage.length; i++) { const k = localStorage.key(i); if (k?.startsWith(QK)) void drainQ(k.slice(QK.length)); } } catch {} };
  const onOffline = () => emit();
  globalThis.addEventListener?.('online', () => { emit(); drainAll(); });
  globalThis.addEventListener?.('offline', onOffline);
  // Codex's Plan is a pick of its collaboration picker, and any other mode turns it off (the old setMode); Plan is not kept for
  // new chats.
  const setMode = (s, m) => {
    const { planP, plan, planOn } = live(s), to = v => { unsent(s, planP.id); s.pick = { ...s.pick }; if (s.pickers && v === planP.current && !busy(s)) delete s.pick[planP.id]; else s.pick[planP.id] = v; };
    if (plan && m === 'Plan') return to(plan.value);
    // Also while the chat is read again and does not say yet whether Plan is on.
    if (planOn || plan && s.pickers && planP.current === undefined) to(planP.options.find(o => o !== plan).value);
    unsent(s, MODE); s.modePick = m === s.mode && !busy(s) ? null : m; store('p9-mode:' + s.agent, m);
  };
  const TIERS = ['Reads only: changes nothing.', 'Asks before each action.', 'Edits files.', 'Acts with a reviewer.'];
  const picks = s => ({ modelPick: s.modelPick, pick: { ...s.pick } });
  // Plays a chat's read history into f. One that holds a switch is played from the agent the chat had before it, with
  // none of the lists it has now, so each agent's model list is filed as its own; it ends on the chat's agent as the list gave it.
  const replay = (f, events) => {
    const d = events.find(e => e.type === 'switched')?.data, now = [f.agent, f.profile, f.modePick];
    if (d) { f.agent = d.from; f.profile = d.fromProfile ?? null; for (const k of SWITCHED) f[k] = undefined; }
    for (const ev of events) try { apply(f, ev, null, { lists: newLists, commands: on.commands }); } catch {}
    if (d) [f.agent, f.profile, f.modePick] = now;
  };
  const said = lost => lost.length ? `No longer offered: ${lost.join(', ')}. Your next message goes without it; pick again.` : null;
  const take = ev => {
    // The open chat's own read (openFirst) can bring an event before the live poll does: each is played once, whichever comes first.
    const had = chats.get(ev.conversation); if (had) { if (ev.cursor <= had.upTo) return; had.upTo = ev.cursor; }
    if (ev.type === 'archived' && ev.data?.archived && ev.data.auto) archive(m => m.autoArchived({ ...ev.data.auto, ids: [ev.conversation] }, machine));
    // An Ask's change comes on the asking chat, or on a chat its answer opened: it is kept by its ID either way.
    if (ev.type === 'ask' && typeof ev.data?.id === 'string') { asks.set(ev.data.id, ev.data); askTouched.add(ev.data.id);
      globalThis.dispatchEvent?.(new Event('p9:asks')); // Bento's widgets that use Asks read them again (k9/widgets/card.mjs)
      // A note goes when the Ask ends (answered, withdrawn), never on 'delivering': that push and the reopen can both land
      // after the reply. On 'open' an own answer still on its way did not land; a note about another window's answer goes with
      // it (the buttons are back); an own not-sent note stays.
      const st = ev.data.state, note = askError.get(ev.data.id);
      if (st === 'open') { if (note === ON_ITS_WAY) askError.set(ev.data.id, `${NOT_SENT}. Try again.`); else if (!note?.startsWith(NOT_SENT)) askError.delete(ev.data.id); }
      else if (st !== 'delivering') askError.delete(ev.data.id); }
    if (ev.type === 'project' || ev.type === 'deleted' || (ev.type === 'created' && ev.data?.project)) loadProjects();
    if (ev.type === 'created') {
      const d = ev.data ?? {}, c = chats.get(ev.conversation), st = stubOf({ id: ev.conversation, ...d, created: ev.at });
      // An agent change's create hides the rows that come in meanwhile; New chat's own row (its op) is never one of them.
      // A row New chat drew from the create's answer first takes the front mark here too (else the front chat has no headset until a reload).
      if (creating && !c && !(making && d.op === making.op)) hidden.add(ev.conversation);
      if (!c) chats.set(ev.conversation, { ...st, loaded: !st.past }); else for (const k of ['title', 'named', 'project', 'folder', 'created', 'front']) if (d[k] !== undefined) c[k] = st[k];
      if (making && d.op === making.op) claim(making, ev.conversation);
      return;
    }
    const s = chats.get(ev.conversation); if (!s) return;
    // A sprint's close comes as its lead's sprint-state (server delegate.mjs closeSprint): its card then offers Clear this chat.
    if (ev.type === 'sprint-state' && ev.data?.sprintClosed) s.sprintClosed = true;
    if (ev.type === 'repo') { s.repo = ev.data?.folder ?? null; card.gitMoved(s); } // only /next shows it: kept out of the shared applyEvent
    if (s.reading) s.buf.push(ev);
    const was = picks(s), mode0 = s.mode;
    try { apply(s, ev, null, on); } catch {}
    // The agent runs another mode for the picked one on this model: the pick ends there, or each message would ask for it
    // again. One waiting to go with another model stays.
    const other = ev.type === 'mode' && s.modePick && ev.data?.asked === s.modePick && (!s.modelPick || s.modelPick === s.models?.current) && !(s.taken?.[HELD] && s.taken[MODE] === s.modePick);
    if (other) s.modePick = s.mode;
    // A mode the user picked, taken by the chat as it happens, is said in the chat (the old screen's turnEnd notice).
    if (ev.type === 'project') card.gitMoved(s);
    if (ev.type === 'mode' && s.modePick && s.mode !== mode0 && s.mode === s.modePick) s.events.push({ t: 'notice', text: `Mode is now ${s.mode}.`, at: ev.at });
    if (other) s.modePick = null;
    if (ev.type === 'turn-end') { card.turnEnded(s); stops.get(s.id)?.end(); finished(s); }
    if (ev.type === 'error' || (ev.type === 'exited' && ev.data?.code)) mark(s.id, 'failed');
    // A chat P9 stopped by itself (server idle-stop.mjs, for idle time or memory) says which one and why; an archived one is done with.
    const by = ev.type === 'stopped' && !s.archived && ev.data?.by, name = `${NAMES[s.agent] ?? s.agent} chat “${s.title || 'New chat'}”`;
    if (by === 'idle') tell({ kind: 'chat stopped', txt: `${name} stopped after ${ev.data.minutes} minutes unused, to free its agent. A message resumes it.` });
    if (by === 'folder') tell({ kind: 'chat stopped', txt: `${name} stopped: you took back its project's folder.` });
    if (by === 'memory') tell({ kind: 'chat stopped', level: 'warn', txt: `${name} stopped to free memory. A message resumes it.` });
    if (ev.type === 'macro' && ev.data?.run?.id && ev.data.run.state !== 'running') card.turnEnded(s); // a finished run may have changed files too
    // A macro's end, once, as it happens (the old screen's carry): finished is a quiet toast, failed a red one, lost a warning;
    // all stay in the bell. A Stop the user pressed says nothing.
    const run = ev.type === 'macro' && ev.data?.run, end = run && { exited: [undefined, ' finished'], failed: ['bad', run.why === 'launch' ? ' could not start' : ' failed with exit code ' + run.code], lost: ['warn', ': P9 lost track of it'] }[run.state];
    if (end) tell({ kind: 'macro', txt: run.name + end[1], ...(end[0] && { level: end[0] }) });
    // A switch changed the agent: the picks from before it were the old agent's (the reducer keeps or drops them).
    if (ev.type === 'switched') { sw?.landed(s); s.went = null; settle(s); } else settle(s, was);
    judge(s, [ev]);
    // The old screen's rule (toBox): a held message of the user's own, taken back or cancelled by a Stop, goes back in the box.
    // An open edit against the event, in stream order (the old screen's editSeen): its own save's held-text (its op) closes it,
    // another window's moves an untouched editor along and leaves typing alone; its message leaving closes it (editGone).
    let edited;
    const ed = ev.type === 'held-text' && edits.get(ev.data?.id);
    if (ed) editSeen(ed, ev.data);
    if (ev.type === 'unheld' || ev.type === 'user') for (const h of (ev.type === 'unheld' ? [ev.data?.id] : ev.data?.held) || []) {
      const e = edits.get(h); if (e) edited = editGone(e, ev.type === 'unheld' && toBox(ev.data) && !stopped) ?? edited;
    }
    if (ev.type === 'unheld' && toBox(ev.data) && !stopped) {
      const h = ev.data.id, text = edited ?? ev.data.text ?? '', c = carry.get(h);
      // One whose files are known waits behind one parked before it, so they all go back in the order handed back.
      if (c) { parked.set(h, { chat: ev.conversation, text, files: c.files, keep: c.keep }); flush(ev.conversation, false); }
      else { taken.set(h, 1); if (filing.get(ev.conversation)) parked.set(h, { chat: ev.conversation, text }); else back(ev.conversation, text, []); }
    }
    if (ev.type === 'opened') s.past = false; // an earlier chat, opened in any window
    if (ev.type === 'user') s.quiet = s.past = false; // a message reached it (sent from elsewhere too): listed again, as the old panel's sent rule
    if (ev.type === 'archived') s.quiet = false; // a hidden empty chat: in Archived, and in the list once brought back
    if (ev.type === 'user') for (const i of Array.isArray(ev.data?.images) ? ev.data.images : []) if (gone.delete(i?.hash) | reads.delete(i?.hash)) imgs.delete(i.hash);
    if (ev.type === 'unheld' || ev.type === 'user') for (const h of ev.data?.held || [ev.data?.id]) if (h && !carry.delete(h) && !taken.has(h)) taken.set(h, 0);
    if (ev.type === 'unheld' || ev.type === 'user') { for (const h of ev.data?.held || [ev.data?.id]) ours.get(ev.conversation)?.delete(h); behind(ev.conversation); }
    // A chat moved in from another P9 comes as its whole old history, then 'moved-in' (applyEvent: stopped, no project, not
    // archived). Its transcript is then read the normal way, through that boundary (the poll's cursor is not moved yet; the
    // rest of this poll's events go to the read's buffer), not kept from the live events.
    if (ev.type === 'moved-in' && s.loaded && !s.reading) { s.loaded = false; s.events = []; if (s.id === active || panes.has(s.id)) load(s, ev.cursor); }
    if (!s.loaded && s.events.length > TAIL) s.events.splice(0, s.events.length - TAIL);
  };
  // A chat's newest TAIL events up to the live cursor, then what came in while they loaded, on a fresh copy that keeps
  // the list's fields (title, named, pin, archive, project, the asks and run it said were open; its history and the
  // events after it update them). more: the daemon left older events out (tailed). A failed read keeps trying and says why.
  const prefetchRecent = async () => {
    if (!isRemotePhone() || prefetching || stopped) return;
    prefetching = true;
    try {
      const top = order().filter(c => !c.archived && c.id !== active && (!c.loaded || c.stale) && !c.reading).slice(0, 2);
      for (const c of top) {
        if (stopped || chats.get(c.id) !== c || (c.loaded && !c.stale) || c.reading) continue;
        await load(c, cursor, [], true);
      }
    } finally { prefetching = false; }
  };
  // Not before the first list: until then there is no cursor to read up to, and the chat opened then is read after it (show).
  const load = async (s, until = cursor, buf = [], bg = false) => {
    if (!ready && until !== null || !s || s.reading || (s.loaded && !s.stale)) return;
    const c = s.loadClock = clock(() => emit()); c.start();
    try { await loadNow(s, until, buf, bg); } finally { c.end(); clocks.delete(c); }
  };
  // A phone shown again, or back online, asks for the open chat's missed events beside the live poll, so it is drawn before the other chats'
  // are in. The poll's cursor stays: the poll brings the same events again, and take skips them. One too far behind is read
  // as a page. An answer for a chat replaced meanwhile (a catch-up replaces them all) is dropped.
  const openFirst = async () => {
    const s = chats.get(active);
    if (!isRemotePhone() || !isDrawn() || !ready || stopped || catching || !s?.loaded || s.stale || s.reading) return;
    const r = await orWoke(call('events', { after: cursor, only: [s.id], far: true }), READ_CAP, true);
    if (stopped || r?.status !== 200 || !Array.isArray(r.body?.events) || chats.get(s.id) !== s || s.reading) return;
    if (r.body.far || r.body.events.length >= PAGE) { s.stale = true; await load(s, null, [], true); s.stale = false; return; } // not read: the poll's own answer still brings them
    for (const ev of r.body.events) take(ev);
    timed?.caughtUp(r.body.cursor);
    emit(); allDrawn();
  };
  // The open chat's page read beside the list or the live poll (load with until null), { id, read }. The list replaces every chat,
  // so the chat now in its place takes this read over, done or still on its way, instead of asking again.
  let early = null;
  const loadNow = async (s, until, buf, bg) => {
    s.reading = true; s.buf = buf;
    const pageTail = isRemotePhone() ? PHONE_TAIL : TAIL;
    // until null: up to the newest, wherever the answer says that is.
    let r = null, kept = until !== null && early?.id === s.id ? early.read : null;
    if (kept) early = null;
    while (!r) {
      const over = kept, read = over ?? call('events', { after: 0, only: [s.id], ...(until !== null && { until }), tail: pageTail });
      kept = null; if (until === null) early = { id: s.id, read };
      r = await orWoke(read, READ_CAP, true);
      if (r?.status !== 200 && early?.read === read) early = null;
      if (chats.get(s.id) !== s || stopped) return;
      // One taken over that ends before the list does gets only this chat's events in between. A chat moved in there has its
      // whole history in them once more, so then the page is read again.
      if (over && r?.status === 200 && r.body?.cursor < until) {
        const more = await orWoke(call('events', { after: r.body.cursor, only: [s.id], until }), READ_CAP, true);
        if (chats.get(s.id) !== s || stopped) return;
        if (more?.status === 200 && more.body?.cursor >= until && more.body.events?.every(e => e.type !== 'moved-in')) r = { status: 200, body: { ...r.body, events: [...r.body.events, ...more.body.events], cursor: more.body.cursor } };
      }
      // A read taken over that failed, or still ends before the list does, is asked for again as any other.
      if (r === WOKE || over && !(r?.body?.cursor >= until)) { r = null; continue; }
      if (r?.status === 200 && Array.isArray(r.body?.events)) break;
      if (r?.status === 400) { r = null; break; } // the old screen's rule: a refused ID leaves the chat empty, not stuck
      if (bg) { s.reading = false; return; }
      if (s.loadError !== why(r)) { s.loadError = why(r); s.loadDenied = refuses(r); emit(); }
      await again(s.loadClock);
      if (chats.get(s.id) !== s || stopped) return;
      r = null;
    }
    // What came in meanwhile and is on this page already is not played twice.
    const top = Math.max(until ?? 0, r?.body?.cursor ?? 0); if (r) s.buf = s.buf.filter(e => e.cursor > top);
    // A move that landed during this read brought its whole history through the buffer, past the page: read again through
    // moved-in, keeping only what came after it.
    const mv = s.buf.findLast(e => e.type === 'moved-in');
    if (mv) { s.reading = false; return load(s, mv.cursor, s.buf.slice(s.buf.indexOf(mv) + 1), bg); }
    const was = picks(s), opts = s.events.filter(e => e.opt != null);
    const f = { ...s, events: [], held: [], loose: undefined, early: undefined, buf: undefined, reading: false, loadError: null, loadDenied: false, loadClock: null, loaded: true, stale: false, endSeen: false, guess: null, upTo: s.buf.at(-1)?.cursor ?? top };
    tailed(f, r?.body ?? { events: [] });
    replay(f, [...r?.body.events ?? [], ...s.buf]);
    if (s.goal !== undefined) f.goal = s.goal; // the list's goal is newer than an older one in the tail (the old screen's rule)
    if (s.limit !== undefined) f.limit = s.limit;
    f.tasks = s.tasks; // likewise the list's count of background tasks: the tail's last one may be from a process now gone
    f.taskList = s.taskList;
    for (const o of opts) if (!f.events.some(e => e.t === 'user' && e.text === o.text)) f.events.push(o);
    settle(f, was);
    const left = judge(f, [...r?.body.events ?? [], ...s.buf]);
    // Nothing in the read says how it left, and the read is newer than the send: it went, or was handed back, in the part left out.
    // While any message waits the pick stays: a paused sprint's Resume gives a message a new ID.
    if (r && !left && until !== null && f.taken?.[AT] < askedAt) if (f.taken[HELD] === null) use(f); else if (f.taken[HELD] && !f.held.length) use(f, true);
    seenHeld(s); // a read names every message still waiting, however old
    if (r) for (const [h, c] of carry) if (c.chat === s.id && !heldOf(f).includes(h)) carry.delete(h);
    if (chats.get(s.id) === s) chats.set(s.id, f);
    if (isRemotePhone() && r?.body?.events) {
      cachedTails.delete(s.id);
      cachedTails.set(s.id, { events: r.body.events.slice(-40), more: r.body.more?.[s.id] });
      while (cachedTails.size > 5) cachedTails.delete(cachedTails.keys().next().value);
      saveCache();
    }
    // An open edit whose message left in events this read skipped is settled here; one still waiting meets its newest words.
    // A save in flight is settled by its answer instead.
    editsBack(s.id, f.held);
    for (const e of [...edits.values()]) if (e.chat === s.id) { const h = f.held.find(h => h.id === e.held); if (h) editSeen(e, { id: h.id, text: h.text }); else if (e.saving == null) editGone(e, false); }
    if (until === null) timed?.caughtUp(top);
    emit();
    allDrawn();
    if (!bg && s.id === active && isRemotePhone()) setTimeout(prefetchRecent, 50);
  };
  // Show earlier (the old screen's, chat-events.mjs): the TAIL events before the oldest one loaded go in front of what is
  // drawn. A failed read keeps the transcript and the button and says why; a reload meanwhile drops the page.
  const earlier = async s => {
    if (s.fetching) return;
    s.fetching = true; s.earlierError = null; const from = s.more;
    const r = await call('events', earlierAsk(s));
    s.fetching = false;
    if (chats.get(s.id) !== s || stopped || s.more !== from) return;
    if (r?.status !== 200 || !Array.isArray(r.body?.events)) { s.earlierError = why(r).replace(RECONNECTING, 'Cannot reach P9. Retrying…').replace('Retrying…', 'Press Show earlier to try again.'); emit(); return; }
    const old = { ...stubOf({ id: s.id, provider: s.agent }), loaded: true };
    for (const ev of earlierEvents(s, r.body)) try { apply(old, ev, old, {}); } catch {}
    // An older page holds no open asks: one still open is in the newest events, and an answer below this page would
    // never reach its approval here, which would come back as Needs your decision.
    old.events = old.events.filter(e => e.t !== 'approval' && e.t !== 'question');
    prependPage(s, old);
    if (old.linkNames) s.linkNames = new Map([...old.linkNames, ...(s.linkNames ?? [])]);
    // A turn already ended below this page, so every turn on it is over: a tool still open here (stopped, its
    // closing update never written) stops running too, after its updates drawn below were put on it.
    if (s.endSeen) endTools(old);
    if (old.endSeen) s.endSeen = true; // a turn end on this page ends the open tools on the pages above it
    tailed(s, r.body);
    s.pages = (s.pages ?? 0) + 1;
    emit();
  };
  // The daemon's projects, read again when they may have changed; a failed read keeps the last list and tries again.
  // Asked again while a read is out, it reads once more after it: that read may have left before the change.
  // shelved: the archived projects, for the sidebar's Archived projects (Unarchive puts one back).
  let shelved = [], projectsIn = false;
  const loadProjects = () => { if (projectsRead) { projectsAgain = true; return projectsRead; } return projectsRead = (async () => {
    do {
      projectsAgain = false;
      for (;;) {
        const r = await call('projects', {});
        if (stopped) break;
        if (r?.status === 200 && Array.isArray(r.body?.projects)) {
          const bindings = new Map(projects.map(p => [p.id, p.github]));
          const changed = new Set(r.body.projects.filter(p => {
            const before = bindings.get(p.id), after = p.github;
            return before?.folder !== after?.folder || before?.repo !== after?.repo;
          }).map(p => p.id));
          projectsIn = true; projects = r.body.projects.filter(p => !p.archived).map(p => ({ id: p.id, name: p.name, folder: p.folder, work: p.work, ...(p.github && { github: p.github }), ...(p.needsLabel && { needsLabel: p.needsLabel }), ...(p.icon && { icon: p.icon }), ...(p.color && { color: p.color }) }));
          shelved = r.body.projects.filter(p => p.archived).map(p => ({ id: p.id, name: p.name, ...(p.icon && { icon: p.icon }), ...(p.color && { color: p.color }) }));
          savedProjects.clear(); saveCache(); // a renamed project, or a chat moved to another
          for (const chat of chats.values()) if (changed.has(chat.project)) card.gitMoved(chat);
          emit(); break;
        }
        await pause(2000);
      }
    } while (projectsAgain && !stopped);
    projectsRead = null;
  })(); };
  // GET /agents names the agents (a failed read, the daemon still starting, asks again every 10 s); favorites are this
  // computer's. While the daemon reads an agent's models fresh, the list is asked again every 1.5 s until it is done.
  let agentList = null, asking = false, agentsAsk = 0;
  // Each agent's modes as GET /agents lists them ({ name, tier }); fillAgents fills the shared tables (modes, LOOSE).
  const agentModes = {};
  // Until GET /agents answers, this computer's catalog over the preload, so a first send
  // made before it answers starts in the start mode.
  const seed = agents => { for (const a of agents) if (/^[a-z0-9-]+$/.test(a?.id)) agentModes[a.id] = Array.isArray(a.modes) ? a.modes : []; };
  if (Array.isArray(preload?.agents)) { fillAgents(preload.agents, preload.local === true); seed(preload.agents); }
  const favs = new Set((() => { try { return JSON.parse(localStorage.getItem('p9-next-favorite-models')) || []; } catch { return []; } })());
  // Every agent the daemon sent a list for (a key that is not an agent id is skipped).
  const ids = lists => Object.keys(lists ?? {}).filter(a => /^[a-z0-9-]+$/.test(a));
  // Every call reads (the old screen's loadAgents), and only the newest call's answer is kept: a mode list reported while
  // a read is out is read again, never overwritten by the older answer.
  const loadAgents = async () => {
    const me = ++agentsAsk;
    for (;;) {
      const r = await call('agents', {});
      if (stopped || me !== agentsAsk) return;
      if (r?.status === 200 && Array.isArray(r.body?.agents)) {
        const ok = r.body.agents.filter(a => /^[a-z0-9-]+$/.test(a.id));
        agentList = ok.map(a => ({ id: a.id, name: NAMES[a.id] = a.short || a.name, handOff: !!a.handOff, effortDefaultFrom: a.effortDefaultFrom })); fillAgents(ok);
        seed(ok);
        emit(); flushNew(); readFront(); readGuesses(); return;
      }
      await pause(10000);
      if (me !== agentsAsk) return;
    }
  };
  // Read at start, and again every 3 s until a read works (a refusal ends it; outcome-unknown is no answer, so it does not).
  // ponytail: a profile saved later shows its other models after a reload.
  const loadProfiles = async () => { for (;;) { const r = await call('profiles', {}); if (stopped) return;
    if (r?.status === 200 && Array.isArray(r.body?.profiles)) { profiles = r.body.profiles; emit(); return; }
    if (r?.status && r.status < 500 && r.body?.error !== 'outcome-unknown') return; await pause(3000); } };
  const onShared = () => void loadProfiles(); // another machine may have changed them (fleet-window.ts)
  if (!peer) globalThis.addEventListener?.('p9:shared', onShared);
  // An empty chat's change to another agent, profile, folder or project: a new chat is made where it was and the empty
  // one goes (switch-store.mjs replace, which says how). Its start is here, in the click's own tick, so a message sent
  // meanwhile waits in the box and a second pick starts nothing; the rest loads with the switch. created: a create
  // came back. swapEnd: the change-over ended with words for the line above the box. A file that would not load ends
  // it the same way, with the old chat and its box as they were.
  const created = () => { if (!--creating) for (const x of hidden) if (!made.has(x)) hidden.delete(x); };
  const swapEnd = (old, id, words) => { swaps.delete(old); made.delete(id); hidden.delete(id); const c = chats.get(old); if (c) { c.swapNote = words; if (c.gone) on.deleted(c); } emit(); };
  const NOSWAP = 'The chat could not be replaced.';
  const replace = async (s, ...to) => {
    swaps.add(s.id); s.swapTo = to[0].agentId ?? (to[2] ? 'profile:' + to[2].id : to[0]); s.swapPick = null; s.swapNote = 'Changing over… Your message waits in the box.'; emit();
    creating++;
    if (!sw) await needSw();
    return sw ? sw.replace(s, ...to) : (created(), swapEnd(s.id, 0, NOSWAP));
  };
  const swappers = new Set();
  let remotePick = null, inputsAsk = null, previewOpen = null;
  // What only a click runs (store-clicks.mjs) loads once the page is up (run), or at a click before that: a page left open across
  // an update has it already. NO_CODE: why a click did nothing when it did not load. A failed load is dropped, so the next click tries again.
  const NO_CODE = 'this part of P9 did not load; if P9 was updated, reload the page';
  let clickCode = null;
  const clicks = () => { clickCode ??= import('./store-clicks.mjs').then(m => m.storeClicks({ call, chats, card, refused, macroSaid, clicked, edits, keepEdit, closeEdit, editGone, editNote,
    emit, EDIT, GOAL_FAIL, draw: () => { if (!stopped) emit(); }, gone: s => on.deleted(s), askInputs: m => inputsAsk?.(m), preview: (m, chat) => previewOpen?.(m, chat) })); clickCode.catch(() => { clickCode = null; }); return clickCode; };
  // Why a macro did not start or stop, in the chat's note line; no text: its own words go, not a newer or another message.
  const macroSaid = (id, macro, text) => {
    const [m, was] = failedMacro.get(id) ?? [];
    if (text) { refused.set(id, text); failedMacro.set(id, [macro, text]); } else if (m === macro && refused.get(id) === was) { refused.delete(id); failedMacro.delete(id); }
    emit();
  };
  const pickLost = id => { const s = chats.get(id); if (s) { s.swapNote = `The folder was not changed: ${NO_CODE}.`; emit(); } };
  // A worker's events may move its review record or queue (ready, a verdict, an item merged), which only the list carries:
  // read it again, at most once a second and a half while workers are busy (the old screen reads it again the same way).
  let sprintTimer = null;
  const sprintLater = () => { sprintTimer ??= setTimeout(async () => {
    const l = await call('list', {}).catch(() => null); sprintTimer = null;
    if (stopped || l?.status !== 200) return;
    let moved = false;
    for (const c of l.body.conversations ?? []) { const s = chats.get(c.id), n = sprintOf(c); if (s && JSON.stringify(n) !== JSON.stringify(s.sprint ?? null)) { s.sprint = n; moved = true; } }
    if (moved) emit();
  }, 1500); };
  const readLists = async lists => {
    const more = takeLists(lists, ids(lists));
    if (!more || asking) return;
    asking = true;
    // Each read is drawn as it comes: an agent whose list is in shows it while another's still loads.
    for (let i = 0; i < 60 && !stopped; i++) { await pause(1500); const l = await call('list', {}); if (stopped) break; if (l?.status === 200) { const more = takeLists(l.body.lists, ids(l.body.lists)); emit(); if (!more) break; } }
    // The lists' read also lists the agents' modes (a probe's new ones come with no chat event): read the agents again, as
    // the old screen does once its lists' read ends.
    asking = false; if (!stopped) { emit(); loadAgents(); }
  };
  // Both reads' answers; null when the page was shown again meanwhile (or the store stopped): asked again from the start.
  const headAndList = async () => {
    const list = () => orWoke(call('list', {}), READ_CAP), top = () => orWoke(call('events', { after: 0, only: [], tail: isRemotePhone() ? PHONE_TAIL : TAIL }), READ_CAP);
    let head, l;
    if (isRemotePhone()) {
      l = await list();
      if (l?.status === 200 && Number.isSafeInteger(l.body?.cursor)) return [{ status: 200, body: { cursor: l.body.cursor, memory: l.body.memory } }, l];
      if (l === WOKE || stopped) return null;
      if (!l?.status) return [l, l]; // no answer in time: a failed read, not another wait
    }
    head = await top(); if (head === WOKE || stopped) return null; if (!head?.status) return [head, head];
    l = await list(); return l === WOKE || stopped ? null : [head, l];
  };
  // The head cursor first, then the list: any event after the head applies on top of the list's chats (the old jump's order).
  // Every chat goes back to a stub; the shown one reads its newest events again (show). False (and why) when a read failed.
  const readNow = async () => {
    const began = ++tick; waiting(); const before = new Set(chats.keys());
    let got; while (!(got = await headAndList()) && !stopped);
    if (stopped) return true;
    const [head, l] = got;
    if (head?.status !== 200 || l?.status !== 200) { userName ??= ''; failed(head?.status === 200 ? l : head); return false; }
    userName = l.body.name ?? '';
    era++; cursor = head.body.cursor; askedAt = began; timed?.caughtUp(cursor); memory = head.body.memory?.txt ?? null;
    // The picks made for the next message are the user's, not the daemon's: a rebuilt chat keeps them, with its own lists, which say
    // what it offers until it is read (the agent's last list can be another chat's, on another model). Which one it is on now only the read knows.
    const was = new Map(chats); chats.clear();
    for (const c of l.body.conversations ?? []) {
      const o = was.get(c.id), s = stubOf(c);
      seenHeld(o);
      if (o && agentKey(o.agent, o.profile) === agentKey(s.agent, s.profile)) { for (const k of ['modelPick', 'pick', 'modePick', 'models', 'modelsAt', 'pickers', 'taken', 'anew', 'went']) if (o[k] !== undefined) s[k] = o[k]; if (s.models) s.models = { ...s.models, current: undefined }; s.pickers = s.pickers?.map(p => ({ ...p, current: undefined })); } // not a chat switched meanwhile: they were the other agent's
      // Keep cached/loaded events on screen while the fresh tail loads in the background so reopening never flashes blank.
      if (o?.loaded && isRemotePhone()) Object.assign(s, { events: o.events, held: o.held ?? [], more: o.more, early: o.early, loaded: true, stale: true });
      chats.set(c.id, s);
    }
    for (const [id, s] of was) if (!before.has(id) && !chats.has(id)) chats.set(id, s); // made while the list was read
    openedHere(chats.get(active)); // opened while the daemon could not be told
    cachedConvs = l.body.conversations ?? [];
    saveCache();
    readLists(l.body.lists);
    // The open Asks, once here and after each catch-up, not waited on; their changes come as 'ask' events (no polling),
    // and one that came while the list was read is newer than the list. A daemon without Asks answers 404: none.
    const mine = era; askTouched.clear();
    // A failed read (a weak link) is tried again every 2 s, 5 times, so the count does not stay missing until the next catch-up.
    (async () => { for (let i = 0; i < 5; i++) {
      const q = await call('asks', {});
      if (mine !== era || stopped) return;
      if (q?.status === 200 && Array.isArray(q.body?.asks)) {
        for (const id of asks.keys()) if (!askTouched.has(id)) { asks.delete(id); askError.delete(id); }
        for (const a of q.body.asks) if (!askTouched.has(a.id)) asks.set(a.id, a);
        return emit();
      }
      if (q?.status && q.status < 500) return; await pause(2000);
    } })();
    return true;
  };
  // Catch-up (as the old phone page's jump does): a live read that comes back a full page means this window fell behind (a
  // phone asleep, a dropped link), so it reads the current state instead of every page of the gap; the user's Reload too.
  // The gap's events are not played: the list's states say which chats moved. A failed read keeps what is drawn.
  // ponytail: a turn that ended in the gap leaves no unseen mark, and a message handed back in it does not go back in the box.
  let catching = null;
  const catchUp = () => catching ||= (async () => {
    const open = chats.get(active);
    if (await readNow() && !stopped) { reached(); waiting(8); card.refresh(); loadProjects(); readArchived(); if (chats.has(active)) show(active); else if (open && open.id === active) lose(open); else if (!closed) show(shownChat.typed ? null : pick()); }
  })().finally(() => { catching = null; });
  const run = async () => {
    // Hydrate phone cache immediately so reopening on a slow cellular link paints in milliseconds while fresh data syncs.
    if (isRemotePhone()) {
      const cached = peer ? null : readPhoneCache();
      if (cached?.conversations?.length) {
        for (const c of cached.conversations) {
          const s = stubOf(c), t = cached.tails?.[c.id]; if (c.projectName) savedProjects.set(c.project, { name: c.projectName, icon: c.projectIcon, color: c.projectColor });
          if (t?.events?.length) {
            replay(s, t.events);
            s.loaded = true; s.stale = true; s.more = t.more;
            cachedTails.set(c.id, t);
          }
          chats.set(c.id, s);
        }
        cachedConvs = cached.conversations; savedList = true;
        reopened = cached.active ?? null; reopened = active = stillOpen() ?? pick();
        emit();
        load(chats.get(active), null, [], true); // beside the list, so its newest messages do not wait for it
      }
      loadProjects(); loadAgents(); loadProfiles();
    }
    const picked = () => userPicked && chats.get(active);
    let open = picked();
    while (!(await readNow())) { await retry(); open = picked(); }
    if (stopped) return;
    reached(); if (!ready) setTimeout(drainAll); ready = true;
    if (!isRemotePhone()) { loadProjects(); loadAgents(); loadProfiles(); }
    readArchived();
    // A New chat already asked for, with words typed: no other chat is shown first, the words stay in view until it opens.
    if (open && open.id === active && !chats.has(active)) lose(open); else show(userPicked && chats.has(active) ? active : newWait && shownChat.typed ? null : stillOpen() ?? pick()); flushNew();
    setTimeout(() => { if (!stopped) clicks().catch(() => {}); }, 2000); // after the first paint and the first reads
    let first = true, woke = false;
    // The live poll: failed for GRACE, it says so above the chat (what is drawn stays) until one goes through.
    while (!stopped) {
      // The daemon holds it up to 8 s: one with no answer after 20 (a link a phone's sleep cut) is dropped and asked again, and
      // the page shown again or back online asks again at once. One that answers after a catch-up (era) is from the old cursor.
      // After a failure, or shown again, P9 is asked to answer at once (wait: 1), so the next word on it does not take 8 s.
      const began = ++tick, was0 = era, quick = woke || unreached(); waiting(quick ? 0 : 8);
      // look: the chats being looked at, so a phone gets no alert about one.
      const r = await orWoke(call('events', { after: cursor, wait: quick ? 1 : 8000, ...(isRemotePhone() && { far: true }), ...(!globalThis.document?.hidden && { github: githubSeen }), look: [active, ...panes.keys()].filter(onScreen) }), 20000);
      if (stopped) return;
      if (r === WOKE || was0 !== era || catching) { woke = r === WOKE; await catching; continue; }
      woke = false;
      if (r?.status !== 200 || !Array.isArray(r.body?.events)) { failed(r); first ||= lost(); await retry(); continue; } // first: back after it was called lost, its old notices are looked at anew
      // P9 near its memory cap (server memory-guard.mjs): its notice rides each answer while it lasts; the phone keeps a banner.
      if ((r.body.memory?.txt ?? null) !== memory) { memory = r.body.memory?.txt ?? null; emit(); }
      // The daemon says it is going down (server chat.mjs closing), or answers again: under a new boot, it restarted.
      const b = r.body.boot, again = boot != null && b != null && b !== boot; if (b != null) boot = b;
      if (again || (first && machine)) clearStale(r.body.health ?? {});
      first = false;
      if (r.body.closing) { if (down !== 'closing') { down = 'closing'; tell({ key: 'up', kind: 'P9', level: 'warn', txt: 'P9 is restarting or shutting down. This window reconnects by itself and says when it is back.' }); } }
      else if (down || again && !peer) { down = null; tell({ key: 'up', kind: 'P9', level: 'ok', txt: again ? 'P9 restarted and is back up.' : 'P9 is answering again.' }); }
      if (r.body.far || r.body.events.length >= PAGE) { await catchUp(); if (error) await retry(); continue; }
      const was = unreached(); reached();
      for (const ev of r.body.events) take(ev);
      if (r.body.events.some(ev => chats.get(ev.conversation)?.parent)) sprintLater();
      if (r.body.events.length) drainAll(); // an ask answered lets a queue kept on this phone go
      // A project saved or deleted (a rename has no chat event): the daemon's count moved, so read the projects again. The
      // first reply reads once too: a change between the first read and it has no other sign.
      if (r.body.projects !== projectsSeen) loadProjects();
      projectsSeen = r.body.projects;
      // Something P9 keeps of GitHub changed (server github-cache.mjs): the card asks for its PR again, and an open list or the
      // GitHub page reads again on the event. The poll says this page is on screen by asking (github), which is what keeps
      // P9 reading GitHub; a hidden page asks nothing and hears of it when it is shown.
      if (r.body.github !== undefined && r.body.github !== githubSeen && !globalThis.document?.hidden) {
        githubSeen = r.body.github;
        if (githubSeen) { card.githubMoved(); globalThis.dispatchEvent?.(new Event('p9-github-seen')); }
      }
      // Same settings on all my machines (fleet-window.ts): this page follows the daemon's settings, and sends an edit made here.
      if (!peer && r.body.fleet !== undefined) globalThis.dispatchEvent?.(new CustomEvent('p9-fleet', { detail: r.body.fleet }));
      // Some note was saved, here or on another device (or the daemon restarted): an open note box reads again.
      if (r.body.quickNotes !== notesSeen || again) { notesSeen = r.body.quickNotes; noteStamp++; emit(); }
      // P9's health readings (server memory-guard.mjs health(): memory, total memory, a slow P9): each notice is said once,
      // and a back to normal only in a window that heard that reading go wrong.
      for (const [k, n] of Object.entries(r.body.health ?? {})) { const was = heard[k]; heard[k] = n.at; if (n.at === was) continue; const a = { ...n, key: 'health:' + k }; if (n.level !== 'ok' || was !== undefined) tell(a); else noted(a); }
      cursor = r.body.cursor; askedAt = began; timed?.caughtUp(cursor);
      if (r.body.events.length || was) emit();
      allDrawn();
    }
  };

  // A send: one operation ID for as long as it keeps asking (liveCall), so a slow or dropped answer never sends it twice.
  // While a run goes it waits in the daemon behind it ('queue', as the box says). Resolves to null once the daemon took
  // it (its own user event draws it), or to the reason it was not, the text going back in the box (the old screen's words).
  // macro: { id, rev } of a prompt macro (the card's run): sent as the entry is now; refused, nothing goes back in the box.
  const macroWrite = async (pid, asked, gone) => {
    const r = await asked;
    if (!r?.status) return { status: 503, body: { error: 'daemon-unavailable' } };
    if (r.status === 200) { card.macroSaved(pid, r.body?.macro, gone); emit(); }
    return r;
  };
  // The picks a send carries, as they are now: the model, the mode (always, so two messages waiting under different modes are
  // never run as one) and the config, with Codex's Plan as the menu shows it.
  const picksOf = (s) => {
    const { modelPick: model, pick, modePick, planP, plan, planOn, own0 } = live(s), mode = sentMode(s.agent, modePick || own0),
      config = plan ? { ...pick, [planP.id]: planOn ? plan.value : pick[planP.id] ?? (s.pickers ? planP.current : planP.options.find(o => o !== plan).value) } : pick;
    return { model, mode, config };
  };
  const send = (id, text, files = [], keep, macro, how, links, typed) => {
    // A send still on its way counts as a run (it starts one): the next goes 'queue' too, never bare into a busy refusal.
    // An open question or approval: sent bare, the daemon steers it in and declines the ask, as the old screen's send does
    // (queued, it would wait behind an ask nobody answers); with messages already waiting, the daemon holds it behind them
    // and still declines. Otherwise one behind a send still on its way or a message the daemon holds queues, as there.
    // how: a mid-turn button's pick (the old screen's chip). Interrupt goes 'now': the daemon holds it first, stops the turn and
    // sends it at that end. Steer goes into the turn when its step ends, but only with nothing ahead of it: one behind a send on
    // its way or a held message still queues, never past them.
    // 'idle' (Create PR, as the old screen sends it): the daemon takes it only while no turn runs or waits on an ask. A refusal
    // puts nothing back in the box and adds no line under it; the caller gets the daemon's code (null once taken), and says it.
    // 'queue' (the PR view's Explain and Fix findings): waits its turn, behind an open ask too (sent bare it would decline it).
    // A refusal is the caller's to say, as with 'idle', but in words.
    const s = chats.get(id), mid = !s.pending && !!s.working, behind = sending.get(id) || !s.pending && s.held?.length;
    const when = how === 'idle' || how === 'queue' ? how : how === 'now' && mid ? 'now' : behind ? 'queue' : mid ? (how === 'steer' ? 'steer' : 'queue') : undefined;
    store('p9-agent-last', s.agent); // the old screen's usedAgent: New chat starts on the agent last sent to
    // The picks as they are now go with it (the old screen's rule): one changed while it waits is the next message's. The mode
    // always goes (as the old screen sends it), so two messages waiting under different modes are never run as one; so does
    // Codex's collaboration value as the menu shows it (Plan or not), so Plan picked again before the chat reports leaving it
    // is still sent.
    settle(s);
    const { pick } = live(s), told = s.unoffered, { model, mode, config } = picksOf(s);
    // A new send is what the line under the box is about now: an old Show earlier failure goes (its button still retries).
    const no = sendNo.set(id, (sendNo.get(id) ?? 0) + 1).get(id); s.anew = null;
    const optimistic = !files.length && !macro && !when && !s.pending && !s.held?.length && text.trim();
    if (optimistic) s.events.push({ t: 'user', text, at: Date.now(), opt: no });
    s.guess = null; s.earlierError = null; s.swapNote = null; refused.delete(id); failedAnswer.delete(id); sending.set(id, (sending.get(id) ?? 0) + 1); emit();
    // cargo: files or a keep, which go back with the message's text if the daemon hands it back.
    const cargo = files.length || keep !== undefined;
    if (cargo) filing.set(id, (filing.get(id) ?? 0) + 1);
    const go = async () => {
      // attach.mjs inside the catch: a failed load is a send not made (back in the box), never a broken line of sends.
      // A big file goes up first (sendBigFiles); one that fails is this send's refusal.
      const body = async () => { const m = files.length && await import('../attach.mjs'), failed = m && await m.sendBigFiles(files, p => liveCall(chat, 'upload', { id, ...p }).then(x => x.r), n => { shares.set(id, n); emit(); });
        return failed ? { failed } : { id, text, ...(macro && { macro: macro.id, rev: macro.rev }), ...(taking.has(id) && { takeBack: true }), ...(when && { when }), ...(model && { model }), ...(mode && { mode }), ...(Object.keys(config).length && { config }), ...(links?.length && { links }), ...(typed && { typed }), ...(m && m.attachBody(files)) }; };
      const { r, start } = await body().then(b => b.failed ? { r: b.failed, start: Date.now() } : liveCall(chat, 'prompt', b, sendCap)).catch(() => ({ r: {}, start: Date.now() }));
      code = r.body?.error; answer = r.body; gone = answer?.held && taken.get(answer.held);
      if (code === 'handed-off') handed.add(id); else if (r.status === 200 || r.status === 202) { handed.delete(id); taking.delete(id); }
      if (r.status === 202 && r.body?.held) {
        const cur = chats.get(id);
        if (optimistic && cur) cur.events = cur.events.filter(e => e.opt !== no);
      }
      if (r.status === 202 && r.body?.held && taken.get(r.body.held) === undefined) { if (!ours.has(id)) ours.set(id, new Set()); ours.get(id).add(r.body.held); }
      if (r.status === 202 && cargo && r.body?.held) { const h = r.body.held, was = taken.get(h), p = parked.get(h); taken.delete(h); if (p) { p.files = files; p.keep = keep; flush(id, false); } else if (was && !stopped) back(id, '', files); else if (was === undefined) carry.set(h, { files, keep }); }
      return r.status === 200 || r.status === 202 ? null : chatFailed('prompt', r.body, Date.now() - start, macro ?? (how === 'queue' && 'button')) ?? `Not sent (${r.body?.error || (r.status ? 'HTTP ' + r.status : 'no answer')}).${macro || how === 'queue' ? '' : ' It is back in the box.'}`;
    };
    let code, answer, gone; const stop = stops.get(id)?.done;
    const mine = (lines.get(id) ?? Promise.resolve()).then(() => stop).then(go);
    lines.set(id, mine);
    return mine.then(why => {
      sending.set(id, sending.get(id) - 1); shares.delete(id);
      if (cargo && !filing.set(id, filing.get(id) - 1).get(id)) flush(id, true);
      if ((how === 'idle' || how === 'queue') && why) { if (!stopped) emit(); return how === 'queue' ? why : code || 'outcome-unknown'; }
      if (why) {
        const cur = chats.get(id);
        if (optimistic && cur) cur.events = cur.events.filter(e => e.opt !== no);
        refused.set(id, why); failedAnswer.delete(id);
        const put = () => back(id, text, files, keep);
        if (!stopped && !macro) if (code === 'turn-stopping' && ours.get(id)?.size) { const l = later.get(id) ?? { backs: [], t: setTimeout(() => { ours.delete(id); behind(id, true); }, STOP_WAIT) }; l.backs.push(put); later.set(id, l); } else put();
      }
      // A taken send ends the notices it went without; a refused one keeps them for the retry, as one recorded meanwhile.
      const c = chats.get(id); if (!why && c && sendNo.get(id) === no) accepted(c, answer, { ...pick, '': model, [MODE]: mode }, gone); if (!why && c?.unoffered) { c.unoffered = { ...c.unoffered }; for (const k in told) if (c.unoffered[k] === told[k]) delete c.unoffered[k]; }
      if (!stopped) emit();
      return why;
    });
  };

  // New chat (the old screen's New button): on the agent last sent to on this device (p9-agent-last, the old screen's key),
  // else the first agent; in the project picked in the list (passed as picked, so the daemon refuses one that is gone), none
  // for All projects. Shown once the daemon made it, on the saved New chats defaults its agent offers (the old screen's
  // startDefaults; a pick made in the chat after wins). A refusal says the old screen's words. One at a time: a second
  // click while one is out makes nothing. agent and title: a chat asked for by name (Bento's Omakase), made on
  // that agent, or not at all when it is not one P9 offers. quiet (the board's chats): the open chat stays open and the Chat
  // screen says nothing; a press while connecting, busy or refused just resolves null (the board offers the prompt to copy).
  // front (CAPCOM-PLAN phase 3): the chat starts as the front chat, set at create only.
  // mode: the chat's mode instead of startMode (Bento's approved sends), on this chat only: the agent's last pick is untouched.
  // folder (Work on PR): where the chat starts instead of its project's start folder; the daemon checks it as any chat folder.
  const makeChat = ({ projectId = null, agent: asked = null, title = null, quiet = false, front: asFront = false, mode, folder } = {}) => {
    const ids = (agentList ?? preload?.agents ?? []).map(a => a.id), last = store('p9-agent-last');
    const agent = asked ?? (ids.includes(last) ? last : ids[0]), project = projectId || null;
    newWhy = null;
    if (stopped || newBusy) return Promise.resolve(null);
    if (!quiet) dropLink(); // asked for now, so a link still waiting does not take over while it is made
    if (!ready || !ids.length) {
      if (quiet) return Promise.resolve(null);
      newWait?.res(null); newSay = 'Connecting to the P9 daemon. Your new chat opens once it answers.'; emit();
      return new Promise(res => { newWait = { projectId, agent: asked, title, front: asFront, folder, res }; });
    }
    // An agent this P9 does not offer (asked for from another machine's list): said, not dropped. newWhy holds the last
    // refusal's words for a quiet caller, which shows nothing here.
    if (!ids.includes(agent)) { newWhy = 'P9 has no ' + (NAMES[agent] || agent) + ' agent to start this chat with.'; if (!quiet) { newSay = newWhy; emit(); } return Promise.resolve(null); }
    newBusy = true; if (!quiet) newSay = null; emit();
    // The saved defaults are read first, and the create carries its own op: the daemon's 'created' (which carries op) comes
    // before or after its answer, and whichever comes first applies them, so the row is never sendable without them.
    return call('newChatDefaults', {}).then(d => {
      if (stopped) { newBusy = false; return null; }
      // A failed read keeps the last good one (the old screen keeps its read); with none, the chat starts on its agent's own.
      if (d?.status === 200 && d.body && typeof d.body === 'object') starts = d.body;
      const op = crypto.randomUUID(), m = making = { op, agent, def: starts?.[agent] ?? null, id: null, mode, quiet };
      return call('create', { op, provider: agent, ...(project && { project }), ...(title && { title }), ...(asFront && { front: true }), ...(typeof folder === 'string' && { folder }) }).then(r => {
        newBusy = false;
        const id = r?.status === 201 && r.body?.conversation;
        if (stopped || !id) making = null;
        if (stopped) return null;
        if (!id) { newWhy = r?.body?.taken && r.body.detail || (NEW_WHY[r?.body?.error] ?? chatFailed('create', r?.body, 0) ?? 'Could not start the chat: ' + String(r?.body?.detail ?? r?.body?.error ?? r?.status ?? 'no answer from P9').replace(/\.?$/, '.')); if (!quiet) newSay = newWhy; emit(); return null; }
        // Claimed by its 'created' first: the row is the daemon's, and gone if something removed it since (an agent change's
        // delete); the answer never draws it again.
        if (m.id) { if (!chats.has(id)) return null; } else {
          if (!chats.has(id)) chats.set(id, { ...stubOf({ id, provider: agent, project, created: Date.now(), ...(typeof folder === 'string' && { folder }) }), loaded: true });
          claim(m, id);
        }
        if (!quiet) openChat(id); return id;
      });
    });
  };
  // newOut: the New chat the user has out, until its answer. join (Send with no chat open): that one's answer is this one's
  // too, and so is a later press's that took its place while connecting.
  const newChat = ({ join = false, ...opts } = {}) => {
    const follow = out => out.then(id => id ?? (newOut && newOut !== out ? follow(newOut) : null));
    if (join && newOut) return follow(newOut);
    const mine = !opts.quiet && !newBusy, out = makeChat(opts);
    if (mine) { newOut = out; out.then(() => { if (newOut === out) newOut = null; }); }
    return join ? follow(out) : out;
  };
  // The chat this New chat made takes the saved defaults its agent offers, once (the old screen's claimFresh and startDefaults);
  // a pick made in the chat after is never overwritten.
  const claim = (m, id) => {
    const s = chats.get(id); m.id = id; if (making === m) making = null;
    // Words typed while no chat was open are this chat's (box ''): the page moves them before its row is drawn, as for a replaced chat.
    if (!m.quiet) swappers.forEach(fn => fn('', id));
    if (s) { s.modePick = m.mode; saved(s, m.def); } // live() drops a mode the agent does not list
  };
  // An empty chat moved to an agent by name takes them too (switch-store.mjs replace).
  const saved = (s, def) => {
    const agent = s.agent; if (!def) return;
    const eff = lastPickers[agent]?.find(x => pickerKind(x) === 'effort');
    if (def.model && lastModels[agent]?.options.some(o => o.value === def.model)) s.modelPick = def.model;
    if (!agentList?.find(a => a.id === agent)?.effortDefaultFrom && def.effort && eff?.options.some(o => o.value === def.effort)) s.pick = { ...s.pick, [eff.id]: def.effort };
  };
  // A press kept while connecting is made once the daemon answered and an agent is known.
  const flushNew = () => { if (!newWait || !ready || stopped || !(agentList ?? preload?.agents ?? []).length) return; const w = newWait; newWait = null; makeChat(w).then(w.res); };
  // project:fields -> its newest updateProject call: a 409 retry it overtook hands back its answer. One entry per project
  // and field set, never cleared (a cleared one would leave that retry with no answer).
  const lastSave = new Map();
  return {
    ...base,
    subscribe(fn) { listeners.add(fn); const off = base.subscribe(() => emit()); return () => { listeners.delete(fn); off(); }; },
    getState,
    // The chat's quick note: args {} reads it, { text, rev } saves it (quick-note-state.mjs holds the box's state).
    quickNote: (id, args) => call('quickNote', { id, ...args }),
    selectChat(chatId) { if (!chats.has(chatId)) return false; openChat(chatId); return true; },
    // A chat of another machine was opened: a deleted one kept open here for its words goes.
    leave() { if (chats.get(active)?.away) { show(null); closed = true; } },
    // A chat with something unsent in its box is listed, one stopped before anything was sent (quiet) too. False: no such chat.
    keepListed(chatId) { const c = chats.get(chatId); if (!c || hidden.has(chatId)) return false; if (c.quiet) { c.quiet = false; emit(); } return true; },
    // The bell's x and Dismiss all: one chat a call (multi-store.mjs routes it by the id), drawn once for them all.
    dismissUnseen(id) { mark(id); if (!clearing) { clearing = true; queueMicrotask(() => { clearing = false; emit(); }); } },
    setDrawn(fn) { isDrawn = fn; },
    setNoticeFormatter(fn, linked) { formatNotice = fn; machine = linked; },
    // told: it was already said to be gone, by the store this one takes over from.
    setOthers(o, told) { others = o; if (told) down = 'lost'; },
    heardAt: () => error ? 0 : heardAt, // 0: not answering now
    // A chat in split view's right pane: the store as that pane sees it, its history read. A chat it opens (pick) replaces
    // the pane's, not the open chat. Its state leaves the Workspace card out: the card is the open chat's.
    view(id, pick) {
      const t = this, s = chats.get(id); if (s && !s.loaded) load(s);
      return new Proxy(t, { get(_, k) {
        if (k === 'getState') return () => as(id, () => getState(false));
        if (k === 'subscribe') return fn => {
          const w = () => { if (chats.has(id)) fn(as(id, () => getState(false))); }; // gone: the pane moves on or closes, and draws no other chat till then
          listeners.add(w); panes.set(id, (panes.get(id) ?? 0) + 1); const off = base.subscribe(() => emit());
          return () => { listeners.delete(w); off(); const n = panes.get(id) - 1; if (n) panes.set(id, n); else { panes.delete(id); if (id !== active) drop(id); } };
        };
        if (k === 'selectChat') return c => chats.has(c) && (pick(c), true);
        if (k === 'view') return t.view;
        const v = t[k];
        return typeof v === 'function' ? (...a) => as(id, () => v.apply(t, a)) : v;
      } });
    },
    // Open Asks across every chat on this daemon, oldest first, for multi-machine Ask views.
    allOpenAsks: () => [...asks.values()].filter(a => a.state === 'open' || a.state === 'delivering').sort((a, b) => a.at < b.at ? -1 : 1).map(a => ({ ...askOf(a), chatTitle: chats.get(a.chat)?.title || 'New chat' })),
    // An Ask's answer (the block's buttons, its box, None of these); text null: dismissed, with no answer. via: 'chat' from its block, 'list' from the Asks list.
    // One at a time per Ask; the daemon's reply shows at once, its event says the same to every window. False when one is
    // already on its way, and before the first list: an Ask on the phone's saved screen may be answered already.
    answerAsk(id, text, via) {
      if (!ready || askSending.has(id) || !asks.has(id) && !findAsk(id)) return false;
      askSending.add(id); askError.delete(id); emit();
      const no = text === null;
      call(no ? 'withdrawAsk' : 'answerAsk', no ? { id } : { id, text, via }).then(r => {
        askSending.delete(id);
        const was = asks.get(id) ?? findAsk(id);
        if (r?.status === 200 && r.body?.ask) { asks.set(id, r.body.ask); askTouched.add(id); }
        // Answered or withdrawn meanwhile (another window, the agent): shown as the daemon has it. Another window's answer
        // still being delivered may yet fail and open the Ask again (its event says so): this one says why it waits.
        else if (r?.status === 409 && r.body?.error === 'ask-closed' && r.body.state) asks.set(id, { ...was, state: r.body.state });
        else if (r?.status === 409 && r.body?.error === 'ask-delivering') { asks.set(id, { ...was, state: 'delivering' }); askError.set(id, OTHER_SENDING); }
        // Still on its way at the call's deadline (a stopped chat slow to resume): its 'ask' event says how it ends.
        else if (r?.body?.error === 'outcome-unknown') askError.set(id, no ? NOT_CONFIRMED : ON_ITS_WAY);
        else if (r?.status === 404 && r.body?.error === 'ask-not-found') { asks.set(id, { ...was, state: 'withdrawn' }); askError.set(id, 'This Ask is no longer there: the agent or P9 removed it.'); }
        else askError.set(id, `${no ? 'This Ask was not dismissed' : NOT_SENT} (${r?.body?.error || 'no answer from P9'}). Try again.`);
        if (!stopped) emit();
      });
      return true;
    },
    showEarlier(chatId) { const s = chats.get(chatId); if (s?.loaded && s.more !== undefined) earlier(s); },
    // The top bar's search: the daemon's matches in what was said in every chat (chat.mjs search), { status, body }.
    // warm: the box was clicked, so the index catches up while the words are typed; quick: what is found within a moment.
    searchChats: (q, o) => call('search', { q, ...o }),
    // A search result opened: the chat shown, then paged back as Show earlier does until the event at cursor is loaded.
    // 'left' when another chat was opened meanwhile (nothing to say); false when a page it asked for failed, or it is still
    // not loaded after 100 pages. An earlier Show earlier's failure does not stop it: it asks again.
    async reveal(chatId, cursor) {
      if (!chats.has(chatId)) return false;
      openChat(chatId);
      for (let n = 0, pages = 0, failed = false; n < 600 && pages < 100 && !stopped; n++) {
        const s = chats.get(chatId);
        if (active !== chatId) return 'left';
        if (!s || failed) return false;
        if (s.loaded && (s.more === undefined || s.more <= cursor)) return true;
        if (s.loaded && !s.fetching) { pages++; await earlier(s); failed = !!s.earlierError; } else await pause(100);
      }
      return false;
    },
    listChats: rows,
    listProjects: () => projects.map(p => ({ ...p })),
    readProject: id => call('project', { id }),
    // A new sprint to prepare, and every sprint's settings.
    newSprint: (id, title) => call('newSprint', { id, title }),
    sprintSettings: (id, source, setup) => call('sprintSettings', { id, source, setup }),
    linkPreview: (_id, url) => chat('linkPreview', { url }).then(r => r.status === 200 ? r.body : null, () => null),
    // The paths the daemon finds in a chat's reply (chat-paths.mjs pathAsk.ask): its found list, or null with no answer.
    // look: the path on another computer the user just said yes to.
    paths: (id, list, look) => call('chatPaths', { id, paths: list, ...(look && { look }) }).then(r => r?.status === 200 && Array.isArray(r.body?.found) ? r.body.found : null),
    // The daemon sends no event for a rename or a delete, so the list (the rows' and breadcrumb's names) is read again.
    // A save that meets another read-then-save of the project is refused 409 locating, never queued (projects.mjs locked):
    // it goes once more after a moment, and only a second refusal is shown. A newer save of the same fields sent meanwhile
    // wins: the retry hands back its answer instead of writing the older text over it.
    updateProject: (id, body) => {
      const key = id + ':' + Object.keys(body).sort().join(',');
      const save = call('updateProject', { id, ...body })
        .then(r => r?.status !== 409 || r.body?.error !== 'locating' ? r : new Promise(go => setTimeout(go, 300))
          .then(() => lastSave.get(key) === save ? call('updateProject', { id, ...body }) : lastSave.get(key)))
        .then(r => { if (r?.status === 200 && ['name', 'archived', 'icon', 'color'].some(k => k in body)) loadProjects(); return r; });
      lastSave.set(key, save);
      return save;
    },
    // Locate…: a project whose folder moved points at the picked one; its chats in the old folder start in the new one.
    async projectGithub(id, unlink) {
      const folder = unlink ? null : await this.pickDir('GitHub checkout', 'Link checkout', 'project');
      if (folder === undefined || (!unlink && folder === null)) return folder;
      const r = await call('projectGithub', { id, folder });
      if (r?.status === 200) loadProjects();
      return r;
    },
    locateProject: (id, folder) => call('locateProject', { id, folder }).then(r => { if (r?.status === 200) loadProjects(); return r; }),
    // The one yes for a project's folder outside the workspace (projects.mjs folderYes): folder asks and gives it, null takes it back.
    projectFolder: (id, folder) => clicks().then(c => c.projectFolder(id, folder, remotePick)).then(r => { if (r?.status === 200) loadProjects(); return r; }),
    deleteProject: id => call('deleteProject', { id }).then(r => { if (r?.status === 200) loadProjects(); return r; }),
    // New project (next/new-project.tsx, the old screen's dialog): the list is read again once one is made.
    createProject: body => call('createProject', body).then(r => { if (r?.status === 201) loadProjects(); return r; }),
    startedIn: folder => call('startedIn', { folder }),
    addProjectFile: (id, name, data) => call('addProjectFile', { id, name, data }),
    removeProjectFile: (id, name) => call('removeProjectFile', { id, name }),
    // Skills: a project's (id) or the all-chats ones (null).
    skills: (id) => call('skills', { id }),
    addSkill: (id, folder) => call('addSkill', { id, folder }),
    skillText: (id, name) => call('skillText', { id, name }),
    setSkill: (id, name, on, digest) => call('setSkill', digest ? { id, name, on, digest } : { id, name, on }),
    removeSkill: (id, name) => call('removeSkill', { id, name }),
    addChat: newChat,
    // The page clears the box on a truthy answer: here a promise of null (taken) or the reason the text goes back.
    // files: what readAttachment (attach.mjs) read, sent beside the text as the old screen sends them; files alone send too.
    sendMessage(chatId, text, role = 'user', opts = {}) { const files = opts.files ?? []; const c = chats.get(chatId); if (!(role === 'user' && c?.loaded && !c.leaving && c.state !== 'moving' && c.state !== 'moved' && (text.trim() || files.length) && !swaps.has(chatId))) return null;
      // On the phone offline, or behind one already waiting, a message waits on this phone (phoneQueue); with an ask open
      // it declines it and goes, as on the desktop.
      // a full store sends it as ever. One with files is refused there, and stays in the box, as the old phone page.
      if ((opts.phone && offline() || localQ(chatId).length) && opts.when !== 'idle') {
        if (files.length) { refused.set(chatId, `Not sent: attachments go only with a message sent now. Send again when ${offline() ? 'this phone is online' : 'the agent is free'}.`); emit(); return null; }
        settle(c); if (keepQ(chatId, [...localQ(chatId), { qid: crypto.randomUUID(), text, at: Date.now(), ...picksOf(c), ...(opts.links?.length && { links: opts.links, names: opts.keep?.names }), ...(opts.typed && { typed: opts.typed }) }])) { c.anew = null; c.earlierError = null; refused.delete(chatId); emit(); void drainQ(chatId); return Promise.resolve(null); }
      }
      return send(chatId, text, files, opts.keep, undefined, opts.when, opts.links, opts.typed); },
    // A sent picture from the daemon's copy, as a data URL (the old screen's loadImg): asked once a hash, '' while it reads or
    // if it is gone. A failed read is asked again while the picture is drawn: the page redraws after a wait that doubles to a
    // minute, and a picture no longer drawn asks nothing.
    // An agent's or a tool's picture comes as a data: address (drawn as it is) or as shot:<place>, read with 'shot' the same way.
    // Another chat's pictures are let go once the page draws a different chat (as the old screen let go of the ones its
    // events no longer name), so a session of screenshot-heavy chats holds one chat's; going back reads them again.
    // One still reading, or gone, is kept.
    imageOf(chatId, hash) {
      if (hash.startsWith('data:')) return hash;
      if (drawn !== chatId) { drawn = chatId; for (const [k, c] of owner) if (c !== chatId && !reads.has(k) && !gone.has(k)) { imgs.delete(k); owner.delete(k); } }
      owner.set(hash, chatId);
      const shot = hash.startsWith('shot:') && hash.slice(5);
      if (!imgs.has(hash)) { const me = {}; imgs.set(hash, ''); reads.set(hash, me); call(shot ? 'shot' : 'image', shot ? { id: chatId, shot } : { id: chatId, hash }).then(r => { if (reads.get(hash) !== me) return; reads.delete(hash); const src = r?.status === 200 && r.body?.data && (shot ? imgSrc({ type: 'image', ...r.body }) : `data:${r.body.mimeType};base64,${r.body.data}`); if (src) { imgs.set(hash, src); emit(); } else if (r?.status === 404 || (shot && r?.status === 200 && r.body?.data)) gone.add(hash); /* gone, or a place whose data is not a picture */ else { const n = (tries.get(hash) ?? 0) + 1; tries.set(hash, n); setTimeout(() => { imgs.delete(hash); if (!stopped) emit(); }, Math.min(1000 * 2 ** (n - 1), 60000)); } }); }
      return imgs.get(hash);
    },
    // Send to remote (next/move.tsx): the fields the old screen's button reads, and its notices under the chat.
    // leaving: a send from this window is between the press and main's answer (one notice, the button off).
    moveOf(chatId) {
      const s = chats.get(chatId);
      return s && { session: s.session ?? null, state: s.state, moves: !NO_MOVE.has(s.agent), movedTo: s.movedTo ?? '', carried: !!s.carried, profile: !!s.profile, title: s.title, folder: s.folder ?? '',
        busy: s.state === 'running' && !s.pending && !!s.working, leaving: !!s.leaving };
    },
    moveNote(chatId, text, on = true) {
      const s = chats.get(chatId); if (!s) return;
      if (on) s.events.push({ t: 'notice', text }); else s.events = s.events.filter(e => !(e.t === 'notice' && e.text === text));
      if (!stopped) emit();
    },
    setLeaving(chatId, on) { const s = chats.get(chatId); if (s) { s.leaving = on; if (!stopped) emit(); } },
    // Stop: only a turn the daemon confirmed (working, or an ask open), never one our send only may start, so a send still on
    // its way never hides it. One per chat at a time. No turn (409 no-turn): it already ended, as the old screen reads it.
    // No answer or an error says so under the box: the turn may still be running.
    // The chat row's menu, on the old screen's routes. The answer is applied as it comes; the daemon's event says the same
    // to every window. Resolves to null when it worked, else the daemon's error word (or the status when it gave none).
    chatAction(chatId, what, v) { return clicks().then(c => c.chatAction(chatId, what, v), () => NO_CODE); },
    // Hand off: the daemon stops the chat and opens a terminal in its folder with claude --resume … --remote-control typed in.
    // Resolves to the daemon's answer: terminal when one opened, else command (run it by hand) or message, or error.
    async handoff(chatId) {
      const r = await call('handoff', { id: chatId });
      const far = r?.body?.terminal && others.far?.();
      if (far) return { message: `The chat stopped, and its terminal is on ${far}. Open P9 on ${far} and press Enter in that terminal to go on.` };
      return r?.status === 200 ? r.body ?? {} : { ...r?.body, error: r?.body?.error ?? String(r?.status ?? 'no-answer') };
    },
    // Fork: a new chat holding this one up to the reply whose first event is at (msg-fork.tsx opens it).
    fork: (id, at) => call('fork', { id, at }),
    // reason: what sent the stop, written on the turn's end and said in the chat (helpers.mjs stopSaid): Escape says so.
    toggleThreadState(chatId, reason = 'next-stop') {
      const s = chats.get(chatId);
      if (!s?.loaded || !(s.working || s.pending)) return false;
      if (stops.has(chatId)) return true;
      let end; const st = { done: new Promise(r => { end = r; }) };
      st.end = () => { if (stops.get(chatId) !== st) return; stops.delete(chatId); clearTimeout(st.t); end(); if (!stopped) emit(); };
      stops.set(chatId, st); refused.delete(chatId); emit();
      call('cancel', { id: chatId, reason }).then(askBack(heldOf(s))).then(r => {
        if (r?.status === 200) { if (stops.get(chatId) === st) st.t = setTimeout(st.end, STOP_WAIT); return; }
        if (r?.status === 409 && r.body?.error === 'no-turn') { const c = chats.get(chatId); if (c && !sending.get(chatId)) { c.working = c.prompted = false; c.turnAt = c.pending = null; } }
        else refused.set(chatId, 'Not stopped (' + (r?.body?.error || (r?.status ? 'HTTP ' + r.status : 'no answer from P9')) + '). The turn may still be running.');
        st.end();
      });
      return true;
    },
    // The agents a new chat can start on: the daemon's list, the preload's until it answers (as newChat picks from).
    newWhy: () => newWhy,
    startable: () => (agentList ?? preload?.agents ?? []).filter(a => /^[a-z0-9-]+$/.test(a?.id)).map(a => ({ id: a.id, name: NAMES[a.id] || a.name || a.id })),
    // Session controls' Stop sessions: the daemon's Stop all (every P9-owned agent, script and terminal); each chat's own
    // 'stopped' event draws it. One that did not finish says why in the bell.
    stopAll() {
      call('stopAll', {}).then(askBack([...chats.values()].flatMap(heldOf))).then(r => { if (!stopped && r?.status !== 200) tell({ kind: 'stop all', txt: 'Stop all did not finish (' + (r?.body?.error || r?.body?.result || (r?.status ? 'HTTP ' + r.status : 'no answer from P9')) + ').', level: 'bad' }); });
    },
    // The side bar's Stop session: the daemon's Stop ends the chat's whole process tree (and the chats it started); its
    // 'stopped' event says what ended. The next message starts the agent again on the same session.
    haltChat(chatId) {
      if (!chats.has(chatId) || halts.has(chatId)) return false;
      halts.add(chatId); refused.delete(chatId); emit();
      call('stop', { id: chatId }).then(askBack(heldOf(chats.get(chatId)))).then(r => {
        halts.delete(chatId);
        if (r?.status !== 200) {
          const why = r?.body?.error || (r?.status ? 'HTTP ' + r.status : 'no answer from P9'), s = chats.get(chatId);
          refused.set(chatId, `Not stopped (${why}).`);
          // Stopped from the side bar on a chat that is neither open nor in split view's right pane: its message box is not on screen, so the bell says it.
          if (!stopped && chatId !== active && !panes.has(chatId) && s) tell({ kind: 'stop session', level: 'bad', txt: `${NAMES[s.agent] ?? s.agent} chat “${s.title || 'New chat'}” was not stopped (${why}).` });
        }
        if (!stopped) emit();
      });
      return true;
    },
    // A macro row's button on the open chat: a running one stops (the run the card
    // shows), a prompt macro is sent as a message, a command macro starts a run. A refusal says why under the box. One
    // request per macro at a time (the old card disabled its button), so a double click never starts or stops twice.
    // The card shows the plan windows (NextApp, while its usage section is on screen); the returned function stops it.
    watchUsage() { return card.watch(); },
    // A git action on the open chat's folder (next/git-actions.tsx): the daemon's answer, or null when none was sent.
    gitAct(act, label) { const s = chats.get(active); return s?.loaded ? card.gitAct(s, act, label) : Promise.resolve(null); },
    // Write it in the commit and Open PR dialogs (git-write.mjs writeInto): the writer in Settings > Git drafts the text;
    // nothing runs and the status is not read. No answer reads as daemon-unavailable; null with no open chat.
    gitWrite(act) {
      const s = chats.get(active);
      return s?.loaded ? call('gitAct', { id: s.id, act: { action: 'write', ...act } }).then(r => r?.status ? r : { status: 503, body: { error: 'daemon-unavailable' } }) : Promise.resolve(null);
    },
    // The macro form (next/macro-form.tsx) for the open chat's project: its id, name and macros; null with none.
    macroProject() {
      const s = chats.get(active);
      return s?.loaded && s.project ? { id: s.project, name: projects.find(p => p.id === s.project)?.name ?? 'Project', macros: card.macros(s) } : null;
    },
    // A save or delete from that form, for the project it opened on (the old form's saveMacro and deleteMacro). No answer
    // reads as daemon-unavailable; a 200 puts the daemon's macro in the card's list.
    saveMacro: (pid, macro, rev, fields) => macroWrite(pid, call('saveMacro', { id: pid, macro, ...(rev && { rev }), fields })),
    deleteMacro: (pid, macro, rev) => macroWrite(pid, call('deleteMacro', { id: pid, macro, rev }), macro),
    // A chat's scheduled prompts: no answer reads as daemon-unavailable.
    schedules: id => sure(call('schedules', { id })),
    saveSchedule: (id, schedule) => sure(call('saveSchedule', { id, schedule })),
    removeSchedule: (id, schedule, by) => sure(call('removeSchedule', { id, schedule, by })),
    // Scheduled jobs (next/jobs.tsx): none lists them, an id removes one, fields save one; no answer reads as daemon-unavailable.
    jobs: (job) => sure(call('jobs', { job })),
    // The Library page's reads and its Run now (next/library-rows.tsx).
    allSchedules: () => sure(call('allSchedules', {})),
    clearSchedules: (ids) => sure(call('clearSchedules', { ids })),
    runSchedule: (schedule) => sure(call('runSchedule', { schedule })),
    // What P9 remembers (next/memory.tsx): the rules, the ideas, and one project's decisions and ideas.
    memory: (body = {}) => sure(call('memory', body)),
    memoryIdeas: () => sure(call('memoryIdeas', {})),
    memoryLines: (body) => sure(call('memoryLines', body)),
    projectMemory: (id) => sure(call('projectMemory', { id })),
    // A macro job's runs and what it was approved with; stop: ends the run it has going.
    jobRuns: (job, stop) => sure(call('jobRuns', { job, ...(stop && { stop }) })),
    projectMacros: (id) => sure(call('macros', { id })),
    // The lazy git and pull request views' own calls about a chat (shownChat.call): multi-store.mjs sends each to its machine.
    chatCall: (id, action, body) => call(action, body),
    gitPr() { const s = chats.get(active); if (s?.loaded) card.gitPr(s); },
    // The open chat's git status alone, without asking GitHub (a file was written).
    gitRead() { const s = chats.get(active); if (s?.loaded) card.gitMoved(s); },
    viewPr() { const s = chats.get(active); return s?.loaded ? card.viewPr(s) : Promise.resolve({ why: 'Open a chat first.' }); },
    // want: 'run' (the row) or 'stop' (its Stop button); a row clicked as its run starts does not stop it. A run whose
    // macro was removed can still be stopped.
    // Esc on the guess in the box: gone until the agent's next one. In memory: a reload brings it back.
    dropGuess(id) { const s = chats.get(id); if (s?.guess) { s.noGuess = s.guess.cur; emit(); } },
    // The report's x: closed in this browser until a newer report comes; it stays in the chat as its line.
    closeReport(id) {
      const s = chats.get(id), c = s && reportOf(s);
      if (c) { SHUT.add(reportKey(s, c)); emit(); }
    },
    // A row's Output: an ended run is its kept end ({ run }); a running one is a P9 terminal on its own session ({ terminal }),
    // made by the daemon; else why not ({ say }). name: the row's title.
    async macroOutput(macroId) {
      const s = chats.get(active), run = s?.loaded ? card.lastRun(s, macroId) : null;
      return run && clicks().then(c => c.macroOutput(s, macroId, run, others.far?.()), () => ({ name: run.name ?? 'Macro', say: `Output did not show: ${NO_CODE}.` }));
    },
    // The open chat's goal line: one save at a time per chat, and the newest text always goes; a
    // refused save says why in the chat's note line and keeps the text in the box (goal-line.tsx holds the draft until the saved text comes back).
    // Answers whether the newest text was saved.
    saveGoal(id, text) {
      const s = chats.get(id); if (!s?.loaded) return Promise.resolve(false);
      const g = goals.get(s.id) ?? { busy: false }; g.want = text.trim(); goals.set(s.id, g);
      if (g.busy) return g.done;
      g.busy = true;
      return g.done = clicks().then(c => c.saveGoal(s.id, g), () => { g.busy = false; refused.set(s.id, `${GOAL_FAIL} (${NO_CODE}).`); emit(); return false; });
    },
    // The agent's goal line's buttons (the old screen's data-goal, server chat.mjs setGoal): set sends the stored goal to the
    // agent again, clear clears it here and in the agent. The line follows the agent's report; a refusal goes in the chat's
    // note line, worded as the old screen's notice.
    // Take it back (under the box, after a send refused as handed off): the next send resumes the session here.
    takeBack(id) { if (handed.has(id)) { taking.add(id); refused.delete(id); emit(); } },
    async goalAct(id, action) {
      const r = await call('goal', { id, action });
      if (r?.status !== 200) { refused.set(id, 'Goal not ' + (action === 'set' ? 'sent' : 'cleared') + ' (' + (r?.body?.error || r?.status || 'no answer from P9') + ')'); emit(); }
      else if (refused.get(id)?.startsWith('Goal not ')) { refused.delete(id); emit(); }
    },
    // The buttons of the row under a usage limit's line (limit-line.tsx): at-reset, now or cancel.
    async limitAct(id, action) {
      const r = await call('limitAct', { id, action }), s = chats.get(id);
      if (r?.status === 200) { if (s) s.limit = r.body.limit; if (refused.get(id)?.startsWith(NOT_RESUMED)) refused.delete(id); }
      else refused.set(id, `${NOT_RESUMED}: ${LIMIT_WHY[r?.body?.error] ?? (r?.status ? 'P9 could not do that now. Try again in a moment' : 'no answer from P9')}.`);
      emit();
    },
    // trigger: 'key' when the macro's own key ran it (the daemon records how a run started), else 'click'.
    toggleMacro(macroId, want, trigger = 'click') {
      const s = chats.get(active), m = s?.loaded && card.macro(s, macroId), key = s?.id + ':' + macroId;
      const run = s?.loaded ? card.run(s, macroId) : null;
      if (!m && !run || macroBusy.has(key)) return false;
      if (want && (want === 'stop') !== !!run) return true;
      // A command changed outside P9 runs only through the window's own confirmation, which shows what it runs (a click
      // cannot pass it; no confirm, no run).
      if (!run && m.kind === 'command' && m.trusted === false && !globalThis.confirm?.(`${m.name} was changed outside P9. It runs:\n\n${m.command}\n\nRun it?`)) return true;
      if (!run && msSince(clicked.get(key)) < TWICE) return true;
      if (!run) clicked.set(key, moment());
      macroBusy.add(key); const done = () => macroBusy.delete(key);
      if (!run && m.kind === 'prompt') send(s.id, m.text, [], undefined, { id: m.id, rev: m.rev }).then(why => { done(); if (why) card.macroList(s); });
      else {
        const stop = run && call('stopMacro', { id: s.id, macro: run.macro, run: run.id }); // a Stop goes at once, whatever loads
        clicks().then(c => c.toggleMacro(s, macroId, m, stop, trigger, done), async () => {
          const r = await stop; done();
          if (stop) return macroSaid(s.id, macroId, r?.status !== 200 && `Not stopped (${r?.body?.error || (r?.status ? 'HTTP ' + r.status : 'no answer')}).`);
          clicked.delete(key); macroSaid(s.id, macroId, `${m.name} did not start: ${NO_CODE}.`);
        });
      }
      return true;
    },
    // An approval, by the option clicked (labels: two that share a label are told apart); a question, by its form's
    // values (chat-events.mjs answerContent), or declined (vals null). Each request is answered once (a second click
    // sends nothing); a failed answer can be sent again. The daemon's answer event closes the card.
    answerApproval(chatId, messageId, choice) {
      const to = askerOf(messageId), e = asked(to, messageId, 'approval'), option = e && e.options[labels(e.options).indexOf(choice)];
      return !!option && answerOnce(chatId, e, { optionId: option[0] }, to);
    },
    answerQuestion(chatId, messageId, vals, touched) {
      const to = askerOf(messageId), e = asked(to, messageId, 'question');
      if (!e || (vals && e.unsupported)) return false;
      return answerOnce(chatId, e, vals ? { action: 'accept', content: answerContent(e.fields, vals, touched) } : { action: 'decline' }, to);
    },
    // A waiting message's Take back, or its Drop (drop: true): the old screen's x (unhold); the daemon hands it back unsent.
    // now: its Send now (the old screen's bolt): the daemon stops the turn and sends it at once.
    // The open edit of a queued message (null: none), its opening (text: the words it starts from) or closing (null), what
    // was typed (no redraw: the box keeps its own), and Enter's save.
    heldEdit(held) { return edits.get(held) ?? null; },
    // Whether an open edit, in any chat, has changed words.
    editsLeft: () => [...edits.values()].some(e => e.text !== e.was),
    // Whether words are on their way in any chat, in no box and not sure to be on the server: a send, one refused that waits
    // to go back in the box, a Stop or Take back whose messages have not come back yet, a chat being replaced.
    going: () => [stops, halts, later, parked, swaps].some(m => m.size) || [...sending.values()].some(Boolean) || [...chats.values()].some(s => s.held?.some(h => coming.has(h.id))),
    // Whether a queued message has files: this page alone holds them for a Take back.
    heldFiles: () => [...carry.values()].some(c => c.files?.length),
    // Whether a chat's next message is set to go with a mode, model, effort or speed picked here: only this page knows it.
    picked: () => [...chats.values()].some(s => { if (s.archived || s.state === 'moved' || s.quiet && s.id !== active) return false; const { modelPick, modePick, pick, lost } = live(s); return !!(modelPick || modePick || s.modePick && !over(s, MODE, s.modePick, s.mode) || lost.length || Object.keys(pick).length); }),
    // Whether the question of this card still waits for its answer.
    questionOpen: id => !!asked(askerOf(id), id, 'question') && !answered.has(id.replace(':ask:', ':')),
    editHeld(chatId, held, text) {
      if (text != null) edits.set(held, { chat: chatId, held, text, was: text, base: text, saving: null, op: null, lost: null });
      else { const e = edits.get(held); if (e?.saving == null) { if (e) closeEdit(e); editNote(chatId, null); } }
      emit();
    },
    editText(held, text) { const e = edits.get(held); if (e && e.saving == null) { e.text = text; keepEdit(e); } },
    async saveHeld(held) {
      const e = edits.get(held); if (!e || e.saving != null) return;
      if (e.text === e.was) { closeEdit(e); return emit(); }
      // A phone with no signal is told at once: the call would hold the editor shut while it tries again.
      if (isRemotePhone() && offline()) { editNote(e.chat, EDIT + ' was not saved: this phone is offline. It is still open.'); return emit(); }
      const lost = e.lost;
      e.saving = e.text; e.op = crypto.randomUUID(); e.lost = null; keepEdit(e); emit();
      await clicks().then(c => c.saveHeld(e, held), () => {
        if (edits.get(held) !== e) return;
        const s = chats.get(e.chat); e.saving = null; e.lost = lost;
        if (s?.loaded && !s.held?.some(h => h.id === held)) editGone(e, false); // its message left meanwhile
        else { editNote(e.chat, EDIT + ` was not saved (${NO_CODE}). It is still open.`); keepEdit(e); }
        emit();
      });
    },
    unhold(chatId, held, drop, now) {
      // One waiting on this phone: Take back puts it in the box once storage no longer has it (a reopened app would send
      // it), Drop removes it.
      if (held.startsWith('local:')) { const qid = held.slice(6), q = localQ(chatId).find(x => x.qid === qid); if (!q || qGoing.has(qid)) return Promise.resolve(null);
        if (!keepQ(chatId, localQ(chatId).filter(x => x.qid !== qid))) { refused.set(chatId, 'Not taken back: this phone\'s storage refused the change. It is still queued.'); emit(); return Promise.resolve(null); }
        qDone.add(qid); if (!drop) back(chatId, q.text, [], q.names && { names: q.names }); emit(); return Promise.resolve(null); }
      return call('unhold', { id: chatId, held, ...(drop && { drop: true }), ...(now && { now: true }) }).then(askBack(drop ? [] : [held])); }, // dropped: unheld why 'dropped', back in no box
    onPutBack(fn) { backs.add(fn); return () => backs.delete(fn); },
    // A chat replaced by one on another agent (old ID, new ID): the page moves its box over; the new chat shows once it has.
    onReplaced(fn) { swappers.add(fn); return () => swappers.delete(fn); },
    // The page's server folder picker, for pickFolder when the window says the agent is on the server: a folder, or undefined.
    // The page's inputs ask for a macro with inputs (next/macro-form.tsx MacroInputs): the values in order, or null.
    onAskInputs(fn) { inputsAsk = fn; return () => { if (inputsAsk === fn) inputsAsk = null; }; },
    // The page's preview tab or card (next/preview.tsx), for a macro with Open preview on run once its run has started.
    onOpenPreview(fn) { previewOpen = fn; return () => { if (previewOpen === fn) previewOpen = null; }; },
    onPickRemote(fn) { remotePick = fn; return () => { if (remotePick === fn) remotePick = null; }; },
    // The window's folder picker: a folder, null when its folder rules refuse the pick, undefined on Cancel. An agent on the
    // server: the page's server folder picker (onPickRemote, next/remote-folders.tsx), titled title and its foot naming the folder as verb when given; Cancel is undefined.
    async pickDir(title, verb, ...kind) {
      // No window picker (a phone): its folders are the server's, so the page's server folder walk picks.
      const picked = pickFolder ? await pickFolder(...kind).catch(() => undefined) : { remote: true };
      if (!picked?.remote) return picked;
      const [kindName, chat] = kind;
      const authorize = kindName === 'project'
        ? (path, token) => call('allowProjectFolder', { path, ...(token ? { token } : { check: true }) })
        : chat && (kindName === 'chat' || kindName === 'repo')
        ? (path, token) => call('allowFolder', { chat, use: kindName === 'repo' ? 'repo' : 'work', path, ...(token ? { token } : { check: true }) })
        : undefined;
      return remotePick?.(title, verb, authorize).catch(() => undefined);
    },
    // The old screen's folder button on an empty chat (pickChatFolder): the window's folder picker, then the empty chat is
    // replaced by one in that folder, the same agent and profile. null: refused by the window's folder rules.
    async pickFolder(id) {
      const s = chats.get(id); if (!s || s.project || !fresh(s)) return;
      if (s.swapNote) { s.swapNote = null; emit(); } // a new pick clears the last one's words
      const picked = await this.pickDir(undefined, undefined, 'chat', id);
      if (picked === undefined) return;
      // What the pick comes to (refused, the same folder, a message sent meanwhile, a new chat there) loads with the switch.
      if (!sw) await needSw();
      if (sw) return sw.folder(s, picked);
      s.swapNote = NOSWAP; emit();
    },
    async confirmSavedFolder(id) {
      const s = chats.get(id);
      const folder = s?.folderToConfirm;
      if (!folder || !remotePick) return;
      if (s.folderProject) { // the project's to give, for all its chats
        const r = await this.projectFolder(s.folderProject, folder).catch(() => null);
        if (r === undefined) return;
        if (r?.status === 200) { s.folderToConfirm = s.folderProject = null; s.folderAsked = false; refused.delete(id); }
        s.swapNote = r?.status === 200 ? null : 'P9 could not open that folder. Try again.';
        return emit();
      }
      const authorize = (path, token) => call('allowFolder', { chat: id, use: 'work', path, ...(token ? { token } : { check: true }) });
      const picked = await remotePick('Confirm this chat’s folder', 'Use this folder', authorize, folder).catch(() => undefined);
      if (picked === undefined) return;
      if (picked === folder && s.folderToConfirm === folder) {
        s.folderToConfirm = null;
        s.folderAsked = false;
        s.swapNote = null;
        refused.delete(id);
      } else s.swapNote = 'Select the folder already saved for this chat.';
      emit();
    },
    // The chat's git repository folder, from the Workspace card's menu: the window's folder picker (clear: the chat's own
    // folder again), checked by the daemon as a chat folder is. A refusal is said on the line above the box (swapNote).
    pickRepo(id, clear) { return clicks().then(c => c.pickRepo(this, id, clear), () => pickLost(id)); },
    // The machine chip started this empty chat again on another machine (multi-store pickMachine) and the box has moved
    // there: the empty one goes, if it is still empty (the daemon checks). One with a quick note stays, since the delete
    // would take the note.
    // ponytail: the note is not carried to the other machine; the chat that holds it stays in the list.
    async dropEmpty(id) {
      const s = chats.get(id); if (!s || !fresh(s)) return;
      const settled = await import('./quick-note-state.mjs').then(m => m.settleNote(id, args => call('quickNote', { id, ...args }))).catch(() => false);
      const n = settled && await call('quickNote', { id });
      if (n?.status !== 404 && !(n?.status === 200 && !n.body?.text)) return;
      const d = await call('deleteChat', { id, empty: true });
      if ((d?.status === 200 || d?.status === 404) && chats.get(id) === s) { s.ownDelete = true; on.deleted(s); if (!stopped) emit(); }
    },
    // L167: the Project line on an empty chat. The chat is made again in the picked project (or none) with no folder, so it
    // starts where New chat in that project starts; false: not an empty chat, the page moves it instead.
    async pickProject(id, project) {
      const s = chats.get(id); if (!s || !fresh(s)) return false;
      if ((s.project ?? null) !== (project ?? null)) await replace(s, s.agent, s.profile?.model, s.profile, null, project ?? null);
      return true;
    },
    // A pick in the model menu, for the open chat: kept until the chat reports it (the old screen's pillPick). Picking what
    // the chat itself reported it is on clears the pick. On a started chat, another agent's model asks, then switches the
    // chat to that agent (switch-store.mjs).
    setModelConfig(patch) {
      const s = chats.get(active); if (!s) return;
      if (sw?.pick(s, patch.modelId)) return;
      // Another agent's row, a profile's, or another of a profile's models, on an empty chat: the chat is replaced.
      // Which chat it becomes loads with the switch (switch-store.mjs target); the start is here, in the click's tick,
      // and so is the check that the profile offers the model, which the chat's list stops showing once it is marked.
      // swapPick: a model of the agent the chat is already on its way to, taken once it is there (switch-store.mjs replace).
      const me = railOf(s), { agentId = me, modelId } = patch, other = agentId !== me;
      if (other || s.profile && modelId) {
        if (!fresh(s)) { if (modelId && agentId === s.swapTo) s.swapPick = modelId; }
        else if (other || modelId !== s.profile.model && live(s).options.some(o => o.value === modelId)) replace(s, { agentId, modelId });
        return;
      }
      const { options, pk, mine } = live(s); s.unoffered = { ...s.unoffered };
      if (patch.modelId !== undefined && options.some(o => o.value === patch.modelId)) { unsent(s, ''); s.modelPick = patch.modelId === mine && !busy(s) ? null : patch.modelId; delete s.unoffered['']; }
      for (const [k, kind] of [['effort', 'effort'], ['speed', 'model']]) {
        const p = patch[k] !== undefined && pk.find(x => pickerKind(x) === kind);
        if (p && p.options.some(o => o.value === patch[k])) { unsent(s, p.id); s.pick = { ...s.pick }; delete s.unoffered[p.id]; if (s.pickers && patch[k] === p.current && !busy(s)) delete s.pick[p.id]; else s.pick[p.id] = patch[k]; }
      }
      if (patch.permission === 'Plan' && live(s).plan) setMode(s, 'Plan');
      else if (patch.permission !== undefined && modes[s.agent]?.includes(patch.permission)) {
        if (LOOSE[patch.permission] && !store('p9-mode-ok:' + patch.permission)) ask = { id: s.id, mode: patch.permission };
        else setMode(s, patch.permission);
      }
      emit();
    },
    // The red question before a loosened mode: 'yes' turns it on for this chat, 'never' also stops asking on this device
    // (the old dialog's key, which Settings' warning switch clears); anything else keeps the mode as it was.
    answerMode(answer) {
      const a = ask; ask = null; const s = a && chats.get(a.id);
      if (s && (answer === 'yes' || answer === 'never')) { if (answer === 'never') store('p9-mode-ok:' + a.mode, '1'); setMode(s, a.mode); }
      emit();
    },
    // The question before a switch, answered ('yes' switches), and the x on "Handover to … when you send" (switch-store.mjs).
    answerSwitch(answer) { sw?.answer(answer); },
    cancelSwitch(id) { sw?.cancel(chats.get(id)); },
    // A sprint's role rows: the agents and provider profiles a worker can run on (each agent's models and efforts are
    // model-lists' tables, filled as its chats report them).
    // The row menu's Hand off to Remote Control: an agent the catalog says can (GET /agents handOff).
    canHandOff: id => !!agentList?.find(a => a.id === id)?.handOff,
    runners: () => ({ agents: agentList ?? [], profiles }),
    // Settings > Provider profiles: after a save or a remove, so the New chat menu has the change.
    reloadProfiles: () => loadProfiles(),
    // Reload chats: the list and the shown chat read again (catch-up), for a window that looks out of date.
    reload: () => ready ? catchUp() : Promise.resolve(),
    toggleFavoriteModel(id) {
      const at = id.indexOf('\n'), k = at < 0 ? railOf(chats.get(active)) + ':' + id : id.slice(0, at) + ':' + id.slice(at + 1); if (!favs.delete(k)) favs.add(k);
      try { localStorage.setItem('p9-next-favorite-models', JSON.stringify([...favs])); } catch {}
      emit();
    },
    // The saved New chats defaults, read once so the menus can mark what a new chat starts on ("(Default)").
    unqueue,
    start() { run(); call('newChatDefaults', {}).then(d => { if (!stopped && !starts && d?.status === 200 && d.body && typeof d.body === 'object') { starts = d.body; emit(); } }, () => {}); return this; },
    stop() { stopped = true; newWait?.res(null); newWait = null; card.stop(); globalThis.removeEventListener?.('hashchange', onHash); globalThis.removeEventListener?.('storage', onMarks); globalThis.removeEventListener?.('focus', onFocus); globalThis.removeEventListener?.('p9:front', readFront); globalThis.removeEventListener?.('p9:next-message', readGuesses); globalThis.removeEventListener?.('online', onWake); globalThis.removeEventListener?.('p9-new-chat-defaults', onStarts); globalThis.removeEventListener?.('p9:shared', onShared); globalThis.removeEventListener?.('online', drainAll); globalThis.removeEventListener?.('offline', onOffline); globalThis.document?.removeEventListener?.('visibilitychange', onShown); for (const c of clocks) c.end(); wake(); },
  };
}
// The sentence around a pick at [at, at + n) of a reply's text: what is before it back to the last sentence end (or the
// whole sentence before, when the pick starts one), and after it up to the next (or the sentence after). ponytail: a
// sentence ends at . ! ? before a space, or a line break; each side at most 300 characters.
const SENT = /[.!?]["')\]]*\s+|\n+/g;
export const quoteContext = (full, at, n) => {
  const pre = full.slice(Math.max(0, at - 600), at), post = full.slice(at + n, at + n + 600);
  const ends = [...pre.matchAll(SENT)].map(m => m.index + m[0].length);
  let from = ends.at(-1) ?? 0; if (!pre.slice(from).trim()) from = ends.at(-2) ?? 0;
  const first = [...post.matchAll(SENT)], k = first[0] && !post.slice(0, first[0].index + 1).replace(/[.!?"')\]]/g, '').trim() ? 1 : 0;
  const to = first[k] ? first[k].index + first[k][0].length : post.length;
  const before = pre.slice(from).replace(/^\s+/, '').slice(-300), after = post.slice(0, to).replace(/\s+$/, '').slice(0, 300);
  return { ...(before && { before }), ...(after && { after }) };
};
// Where a quote's text is in a reply now: the match nearest where it was picked (the reply may have changed since), or -1.
export const nearestAt = (full, text, at = 0) => {
  let best = -1;
  for (let i = full.indexOf(text); i >= 0; i = full.indexOf(text, i + 1)) if (best < 0 || Math.abs(i - at) < Math.abs(best - at)) best = i;
  return best;
};
