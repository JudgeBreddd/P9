// The Sprint View's words for one status answer (GET /sprints/<id>/status, what sprint_status gives an agent), shared by the
// old screen's sprint-view.mjs and /next's Sprint page (next/sprint-page.tsx). Nothing here counts on its own: every
// number is in that answer. Its own module, not helpers.mjs, so the shell's startup bundle does not carry it.
// Usage: compact counts, the cost only when one was reported; a field not reported counts as 0.
const k = new Intl.NumberFormat('en', { notation: 'compact', maximumFractionDigits: 1 });
export const usedText = u => u === null ? 'Nothing reported yet' : `${k.format(u.inputTokens || 0)} in · ${k.format(u.outputTokens || 0)} out · ${k.format(u.cachedTokens || 0)} cached${u.costUsd > 0 ? ` · $${u.costUsd.toFixed(2)}` : ''}`;
// A chat's context is its newest usage_update's used of size (chat.mjs gauge), so its limit is the size; null until reported.
export const ctxPct = c => c?.size > 0 ? Math.round(c.used / c.size * 100) : null;
export const ctxText = c => ctxPct(c) === null ? 'Nothing reported yet' : `${k.format(c.used)} of ${k.format(c.size)} tokens · ${ctxPct(c)}%`;
// 3 725 000 ms reads "1 h 2 min".
export const span = ms => { const m = Math.floor(ms / 60000), h = Math.floor(m / 60); return h ? `${h} h ${m % 60} min` : m ? `${m} min` : 'under a minute'; };
const WORD = { working: 'Working', idle: 'Idle', stopped: 'Stopped', failed: 'Failed' };
// What a worker's row says: a review's answer first, then a question to you, then what the chat is doing.
export const stands = w => w.verdict?.result === 'fix' ? ['fix', 'Fix asked'] : w.waiting ? ['asked', 'Waiting for you'] : w.ready && !w.verdict ? ['ready', 'Ready for review'] : [w.state, WORD[w.state] ?? w.state];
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
  ...('spent' in s ? [['spent', 'Used', usedText(s.spent)]] : [])];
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
