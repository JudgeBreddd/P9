// The Sprint View's words for one status answer (GET /sprints/<id>/status, what sprint_status gives an agent), shared by the
// old screen's sprint-view.mjs and /next's Sprint page (next/sprint-page.tsx). Nothing here counts on its own: every
// number is in that answer. Its own module, not helpers.mjs, so the shell's startup bundle does not carry it.
import { bytes } from './helpers.mjs';
// Usage: compact counts, the cost only when one was reported; a field not reported counts as 0.
const k = new Intl.NumberFormat('en', { notation: 'compact', maximumFractionDigits: 1 });
// With a budget (US dollars, the plan's Budget line) the cost reads "$11.65 of $40 budget (29%)"; with no cost reported, "no cost
// reported of $40 budget", never a $0.00 that looks like a reading.
const usd = n => Number.isInteger(n) ? `$${n}` : `$${n.toFixed(2)}`;
export const usedText = (u, budget = null) => {
  const cost = u?.costUsd > 0 ? u.costUsd : 0,
    of = budget > 0 ? (cost ? `$${cost.toFixed(2)} of ${usd(budget)} budget (${Math.round(cost / budget * 100)}%)` : `no cost reported of ${usd(budget)} budget`) : '';
  if (u === null) return budget > 0 ? `Nothing reported yet · ${usd(budget)} budget` : 'Nothing reported yet';
  return `${k.format(u.inputTokens || 0)} in · ${k.format(u.outputTokens || 0)} out · ${k.format(u.cachedTokens || 0)} cached${of ? ` · ${of}` : cost ? ` · $${cost.toFixed(2)}` : ''}`;
};
// A chat's context is its newest usage_update's used of size (chat.mjs gauge), so its limit is the size; null until reported.
export const ctxPct = c => c?.size > 0 ? Math.round(c.used / c.size * 100) : null;
export const ctxText = c => ctxPct(c) === null ? 'Nothing reported yet' : `${k.format(c.used)} of ${k.format(c.size)} tokens · ${ctxPct(c)}%`;
// 3 725 000 ms reads "1 h 2 min".
export const span = ms => { const m = Math.floor(ms / 60000), h = Math.floor(m / 60); return h ? `${h} h ${m % 60} min` : m ? `${m} min` : 'under a minute'; };
const WORD = { working: 'Working', idle: 'Idle', stopped: 'Stopped', failed: 'Failed' };
// What a worker's row says: a review's answer first, then a question to you, then what the chat is doing.
export const stands = w => w.verdict?.result === 'fix' ? ['fix', 'Fix asked'] : w.waiting ? ['asked', 'Waiting for you'] : w.ready && !w.verdict ? ['ready', 'Ready for review'] : [w.state, WORD[w.state] ?? w.state];
// A chat row's item line: its task's item, else the next item of its queue (work.next, as ready picks it; null = every one passed).
export const workLine = w => w.task?.item ?? (w.work?.total ? (w.work.next ? 'Next: ' + w.work.next : w.work.next === null ? 'All its items passed review' : 'No item taken yet') : 'No items in the plan for this role');
export const REVIEW = { passed: 'Passed', fix: 'Fix asked', ready: 'In review' };
const n = (c, one, many) => `${c} ${c === 1 ? one : many}`;
// A plan item's tag: its review, else whether its box is ticked.
export const itemTag = i => i.review ? (REVIEW[i.review.state] ?? i.review.state) + (i.review.fixes ? ` · ${n(i.review.fixes, 'fix', 'fixes')}` : '') : i.ticked ? 'Ticked, not reviewed' : 'Open';

// Owner lines leave the worker counts and the Plan list only where the record has its owner projection
// (s.owner); a record saved before it keeps every row as it stood. A record saved before done meant merged counts reviews.
export function tally(s) {
  const d = s.done, legacy = d.merged === undefined, dn = d.merged ?? d.passed ?? 0, plan = s.owner ? s.items.filter(i => i.role !== 'owner') : s.items,
    open = legacy ? plan.filter(i => i.review?.state !== 'passed') : plan.filter(i => i.review?.merged !== true), doneWord = legacy ? 'passed review' : 'merged';
  const head = d.total ? `${dn} of ${n(d.total, 'item', 'items')} ${doneWord}` : 'The plan has no items yet';
  const line = (d.total ? (legacy ? `This record was saved before done meant merged: these counts are its reviews, not merge evidence.${open.length ? ` ${n(open.length, 'item', 'items')} never passed review.` : ''}`
    : (open.length ? `${n(open.length, 'item', 'items')} to go. An item counts when its work reaches the main line, not when its box is ticked or its review passes.` : 'Every item\'s work is in the main line.'))
    : 'An item is a line "- [ ] id: what; role key" in sprint.md.') + (d.unproven ? ` ${n(d.unproven, 'item', 'items')} cannot be proven merged: P9 holds no clone or copy of this repo.` : '');
  return { dn, total: d.total, doneWord, plan, head, line };
}
// The numbers beside the ring: [key, label, value]. Rows a record saved before they were counted does not have are left out.
export const facts = s => [
  ['time', s.closed ? 'Ran' : 'Running', s.running_ms === null ? 'Not started' : span(s.running_ms)],
  ['ticked', 'Ticked in the plan', `${s.done.ticked} of ${s.done.total}`],
  ['chats', 'Chats', String(s.workers.length)],
  ['scripts', 'Scripts', s.scripts.waiting ? `${s.scripts.running} running, ${s.scripts.waiting} waiting for you` : String(s.scripts.running)], // running already counts the additional ones
  ...('prs_per_hour' in s ? [['rate', 'PRs an hour', s.prs_per_hour === null ? 'Not started' : String(s.prs_per_hour)]] : []),
  ...('spent' in s ? [['spent', 'Used', usedText(s.spent, s.budget)]] : [])];
// "N of N steps in phase X, N of N phases", from the plan's "## Phase" headings; '' for a plan with none. esc for HTML.
export function phaseText(s, esc = x => x) {
  const ps = s.phases ?? [], now = ps[s.phase_now];
  if (!ps.length) return '';
  // A record saved before done meant merged carries passed counts, not merged ones: read either, never rewrite the record.
  const m = p => p.merged ?? p.passed ?? 0, done = ps.filter(p => m(p) >= p.total).length;
  return `${now ? `${m(now)} of ${now.total} steps in ${esc(now.title)}, ` : s.done.merged === undefined ? 'Every phase passed review: ' : 'Every phase merged: '}${done} of ${ps.length} phases`;
}
// The plan view: each phase with its items; a record saved before items carried a phase has none: the flat list only.
export const byPhase = s => s.phases?.length > 0 && s.items.some(i => 'phase' in i && !(s.owner && i.role === 'owner'));
export const closedLine = end => `Closed ${new Date(end.at).toLocaleString([], { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' })} by ${end.by === 'owner' ? 'you' : 'a chat\'s agent, on your yes'}. This is its record: everything here is as it stood at Close and no longer changes. Its chats are stopped; its files stay, and so do the worker folders Close kept (work not saved or not yet in the main line).`;
export const CLOSE_ASK = 'Every chat of this sprint is stopped, its record is kept and its scripts are turned off. Worker folders with nothing unsaved whose work is merged are removed; the rest and the sprint\'s files stay. A closed sprint is not started again.';
export const CLOSE_TITLE = 'Stops every chat of this sprint, keeps its record, turns its scripts off and removes its finished worker folders (merged, nothing unsaved). An agent does the same with close_sprint, after asking you.';
// A closed folder sprint's change, the same words on both screens.
export const CHANGE = { A: 'added', M: 'changed', D: 'removed' };
export const unnamedText = c => c.unnamed ? `The copy's main line has ${c.unnamed} ${c.unnamed === 1 ? 'commit' : 'commits'} since the sprint started that no review names: P9 cannot tie ${c.unnamed === 1 ? 'it' : 'them'} to an item, so the count above leaves ${c.unnamed === 1 ? 'it' : 'them'} out.` : '';
export const copyAsk = source => `Not applied: this sprint's change is only in P9's copy, not in ${source}. These are the files that were edited during the sprint. Do you want to save them to your linked project folder?`;
// The Folder sprints list and one copy's review (mission-sprint.mjs, sprint-copy-view.mjs and next/folder-sprints.tsx): plain
// text, each screen escapes it. A copy is named by its folder's last part; a record that does not read, by its id.
export const copyFolder = c => (c.source || '').split(/[\\/]/).filter(Boolean).pop() || c.id;
export const copyState = c => c.applied ? 'Applied' : 'Review change';
export const copiesFailed = (where, r) => `P9 could not list the folder sprints on ${where} (${r.body?.error || r.status}).`;
export const copiesNone = where => `No folder sprints on ${where}.`;
export const COPY_SHOWN = 'These are the files that were edited during the sprint, only in P9. Do you want to save them to your linked project folder?';
export const COPY_STALE = 'A file changed since this was shown is refused.';
export const copyRefusal = b => b?.refused || b?.error || b?.cause || 'refused';
export const copyChanges = p => p.changes.map(c => `${c.status} ${c.path}`);
export const closeSaid = r => r.status === 200 ? '' : 'Not closed: ' + (r.body?.detail || r.body?.error || r.status || 'no answer');
export const applySaid = r => r.status === 200 ? '' : 'Not saved: ' + (r.body?.refused || r.body?.detail || r.body?.error || r.status || 'no answer');
// Sprint Setup's Roles rows, both screens: why roles.json does not read, and what each role is.
export const rolesWhy = sp => { const t = sp.files.find(f => f.name === 'roles.json')?.text;
  if (t == null) return 'it is missing'; if (!t.trim()) return 'it is empty'; try { const d = JSON.parse(t); return Array.isArray(d?.roles) ? 'a row has no "key"' : 'it has no "roles" list'; } catch (e) { return e.message; } };
const ROLE = { lead: 'Lead: runs the sprint, merges what passed review', review: 'Reviewer: reviews each piece, gets no worker folder' };
export const roleAbout = key => ROLE[key] ?? `Worker: its own folder on branch sprint/…/${key}`;
export const isWorker = key => key !== 'lead' && key !== 'review';
// The user's standing-merge switch (SECURITY.md § Standing merge): only Sprint Setup on the desktop sets it, no agent tool does.
export const MERGE_LABEL = 'Standing merge: the lead may merge';
export const MERGE_TITLE = 'On: the lead may merge a PR that passed review, once the sprint\'s before-merge scripts allow it. Off: the lead is told merge is yours and asks you. A new sprint starts with it off; a sprint made before this switch existed keeps merge on. It binds a lead that reports before it merges (sprint_event), as the sprint rules tell it to; it cannot stop git itself.';

// The worker window, both screens: Details under a chat's row (what it reads, from the status answer's look), what you
// send that one chat with no lead in between, and Model or effort. Each press is a route the chat window already uses
// (prompt, cancel, a note); go(action, body) is the screen's own bridge call with the chat's id, answering
// { status, body } and never throwing. Plain text: the old screen escapes it.
// A press on a chat stopped since the page last read it: the daemon refuses it (chat-stopped). A message would start it again
// past the sprint's place limit, which only the lead's send_chat checks, so a stopped chat gets no press here at all.
export const STALE = 'Not sent: it was stopped since this page last read it, so it holds no worker place. Its lead\'s send_chat starts it under the limit.';
export const STOPPED = 'Stopped: it holds no worker place, so nothing here starts it again (that would pass the sprint\'s place limit). Its lead\'s send_chat starts it under the limit; or open its chat.';
export const NO_EDITOR = 'Opening its folder in Dev Focus is not here: Dev Focus\'s Open Folder picks the folder itself. Copy path, then pick it there.';
export const NO_MOVE = 'Moving an item to another chat is not here: P9 has no route for it. Change the item\'s role in the plan, or ask the lead.';
// [press, label, title]; the first three send the text in the box.
export const ACTS = [['steer', 'Steer now', 'Into its running turn now'], ['queue', 'Send after its turn', 'Waits for its running turn to end'], ['note', 'Note', 'Information only: starts no turn; it reads it in its running turn or with its next message'],
  ['stop', 'Stop turn', 'Stops its running turn; it keeps its folder and its place'], ['restart', 'Restart from notes', 'Stops its running turn, then tells it to read its notes file and carry on'],
  ['review', 'Send for review', 'Tells it to send its work for review with ready (ready checks it as always)']];
export const texted = act => ['steer', 'queue', 'note'].includes(act);
export const notesOf = w => `notes/${w.key ?? w.chat}.md`;
export const answerSaid = (act, r) => r.status === 202 || r.status === 200 ? (act === 'stop' ? 'Stopped its turn.' : act === 'note' ? (r.body?.steered ? 'Noted, into its running turn.' : 'Noted: it reads it with its next message.')
  : r.body?.held ? 'Sent: it gets it when its running turn ends.' : r.body?.steered ? 'Sent into its running turn.' : 'Sent: it started a turn.')
  : act === 'stop' && r.body?.error === 'no-turn' ? 'It has no turn running.'
  : r.body?.error === 'chat-stopped' ? STALE : `Not sent: ${r.body?.error || r.status}.`;
// One press. notes: its notes file (notesOf). ok: it went, so a sent text can leave the box.
export async function actPress(act, text, notes, go) {
  if (texted(act) && !text) return { ok: false, said: 'Write a message first.' };
  const r = await (act === 'note' ? go('note', { text }) : act === 'stop' ? go('cancel', { reason: 'sprint-stop' })
    : act === 'review' ? go('prompt', { placed: true, when: 'queue', text: 'The owner asks you, from the Sprint View, to send your work for review now: call ready with your row id, the commit and each check. If it is not finished, say what is left instead.' })
    // Restart: its turn stops (none running is fine), then a message waits for the turn's end and starts the next one.
    : act === 'restart' ? go('cancel', { reason: 'sprint-restart' }).then(r => r.status === 200 || r.body?.error === 'no-turn' ? go('prompt', { placed: true, when: 'queue', text: `The owner restarted you from the Sprint View: read ${notes} in the sprint folder first, then carry on with your work.` }) : r)
    : go('prompt', { placed: true, text, when: act }));
  const ok = r.status === 202 || r.status === 200;
  return { ok, said: act === 'restart' && ok ? 'Restarted: its turn stopped and it reads its notes next.' : answerSaid(act, r) };
}
// Model or effort: its agent's lists, [value, name] (grouped models flattened). A provider profile chat runs claude and keeps
// the model it started on (SECURITY.md § Delegate): effort only. What it runs on, when no list offers it, comes first.
// l: model-lists.mjs (lastModels, lastPickers, pickerKind), the page's own copy.
const flat = xs => xs.flatMap(x => Array.isArray(x.options) ? flat(x.options) : [[x.value, x.name]]);
export function repickLists(w, l) {
  const a = w.profile ? 'claude' : w.provider, ep = l.lastPickers[a]?.find(p => l.pickerKind(p) === 'effort');
  const has = (opts, now) => now && opts.length && !opts.some(([v]) => v === now) ? [[now, now], ...opts] : opts;
  return { a, models: w.profile ? [] : has(flat(l.lastModels[a]?.options ?? []), w.model), effort: ep ? { id: ep.id, choices: has(flat(ep.options ?? []), w.effort) } : null };
}
// It goes as a message you send that chat (its own pick path), queued, so a running turn keeps its own and the
// message waits for its end. model and effort: only what was picked and differs from what it runs on; to: what it will run on.
export async function repickPress({ model, effort, effortId, to }, go) {
  if (!model && !effort) return { ok: false, said: 'Pick another model or effort first.' };
  const r = await go('prompt', { placed: true, when: 'queue', text: `You now run on ${to} (changed by the owner in the Sprint View), from this turn on. Carry on with your work.`,
    ...(model && { model }), ...(effort && { config: { [effortId]: effort } }) });
  return { ok: r.status === 202, said: r.status === 202 ? `Sent: ${to} from its next turn.` : r.body?.error === 'chat-stopped' ? STALE : `Not sent: ${r.body?.error || r.status}.` };
}
// Details: [label, text] rows, then its own items of the plan with each one's review.
export function lookFacts(w) {
  const L = w.look, g = L?.git, v = w.verdict, said = v ? `${v.result ?? ''}${v.note ? ': ' + v.note : ''}` : '';
  const where = !w.folder ? 'No folder' : !L ? 'Not read for this record' : !g ? 'Not a git folder, or git did not answer in time'
    : `${g.branch === null ? 'No branch (detached)' : g.branch} · ${g.head ? g.head.slice(0, 8) : 'no commit yet'}`;
  return [['Role', [w.key ?? 'no role', w.profile && `profile ${w.profile}`, w.mode && `mode ${w.mode}`].filter(Boolean).join(' · ')],
    ['Folder', w.folder ?? 'none'], ['Branch', where],
    ...(g ? [['Changed', g.changed.count ? `${g.changed.count} not committed: ${g.changed.files.join(', ')}${g.changed.count > g.changed.files.length ? ', …' : ''}` : 'Nothing uncommitted']] : []),
    ['Review', w.ready ? `Ready: ${w.ready.item ?? ''} at ${String(w.ready.commit ?? '').slice(0, 8)}` + (v ? ' · ' + said : '') : v ? said : 'Nothing sent for review'],
    ['Tokens used', usedText(w.spent ?? null)], ['Context', ctxText(w.context)],
    ...(w.waiting ? [['Question', 'It is waiting for you: open its chat to answer.']] : [])];
}
export const lookItems = (w, s) => s.items.filter(i => i.role && i.role === w.key).map(i => [i.id, i.text, i.review ? (REVIEW[i.review.state] ?? i.review.state) + (i.review.merged ? ', merged' : '') + (i.review.fixes ? ` · ${n(i.review.fixes, 'fix', 'fixes')}` : '') : i.ticked ? 'Ticked, not reviewed' : 'Open']);
// Clean up worker folders (SECURITY.md § Worker folders, "Who cleans up"): what its answer removed and kept.
export const cleanText = r => r.status === 200 ? (r.body.removed.length || r.body.kept.length
  ? [r.body.removed.length && 'Removed: ' + r.body.removed.join(', ') + '.', r.body.kept.length && 'Kept: ' + r.body.kept.map(k => `${k.item} (${k.why}, ${bytes(k.bytes)})`).join(', ') + '.'].filter(Boolean).join(' ')
  : 'No worker folders to clean up.') : 'Not cleaned: ' + (r.body?.detail || r.body?.error || r.status || 'P9 did not answer');
