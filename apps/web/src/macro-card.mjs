// U11 macro card (#645): the card at the top right of a chat pane, its menu, Project Controls, run rows, Output and goal line,
// and the sprint section it carries. Moved out of chat-view.mjs so the shell's startup JS stays inside its budget
// (shell-bundle.test.mjs): chat-view loads this file with the first chat pane it draws, then draws the card from here.
import { esc, svg, cardRows, cardLoader } from './helpers.mjs';
import { NEED_TMUX, MACRO_WHY, RUN_LABEL } from './macro-words.mjs';
import { projectOf } from './panel.mjs';
import { SHUT, reportKey } from './pinned.mjs';
import { macroForm, keyHint, askInputs } from './macro-form.mjs';
import { openPreview } from './preview-panel.mjs';
import { installGit } from './git-card.mjs';
import { canonKey } from '../../../packages/protocol/index.mjs';

// outer: the shell's names (chat-view.mjs's own); the rest are chat-view's: redraw, a chat by id, a chat's workers, open a
// chat, an agent's dot, a time as its age, and the one run merge applyChat uses too.
export function installCard(outer, { renderChats, sess, kin, show, agentDot, since, mergeRun }) {
// Row 722 (the work queue): a worker holding a role works its role's plan items in order, so its row says Work Queue and
// names the first item not yet passed, even over an open_chat task (nightly 11: a start task hid the queue's item).
// Its text is the plan line as planItems reads it, id included ("O7: do thing. Role w"), so the id is not added again.
const itemLine = k => { const q = k.work?.items; if (!q?.length) return k.task?.item || 'No item set';
  const next = q.find(i => i.state !== 'passed'); return 'Work Queue · ' + (next ? next.text || next.id || 'next item' : 'all ' + q.length + ' passed'); };
const SP_LABEL = { paused: 'Paused', working: 'Working', idle: 'Idle', asked: 'Asked', ready: 'Ready', passed: 'Passed', fix: 'Fix', stopped: 'Stopped' };
// A verdict belongs to one exact commit (spec C): one for an older commit than the one reported ready is not a pass of this version.
const verdictOf = k => k.verdict?.commit && k.ready?.commit && k.verdict.commit === k.ready.commit ? k.verdict : null; // no ready commit, or no commit on the verdict: nothing is verified
function workerStatus(k) {
  const v = verdictOf(k);
  if (k.pending && k.state === 'running') return ['asked', null];
  if (k.paused && k.state !== 'stopped') return ['paused', null]; // S13: a paused sprint's worker; a running turn still finishes
  if (v) return [v.result === 'pass' ? 'passed' : 'fix', v.at ?? null];
  if (k.ready) return ['ready', k.ready.at ?? null];
  if (k.state === 'stopped' || k.state === 'stopping') return ['stopped', null];
  if (k.idleSince) return ['idle', k.idleSince];
  return [k.state === 'running' ? 'working' : 'idle', null];
}
// 712: what the card can clear, one rule for the row x, the count and Clear all: a stopped chat, whatever its report or verdict says (a stopping one is still in flight).
const clearable = k => k.state === 'stopped';
const ring = (status, done, total) => { const R = 10, C = +(2 * Math.PI * R).toFixed(2), f = total ? done / total : 0;
  return `<span class="sp-ring" data-status="${status}" role="img" aria-label="${done} of ${total} items merged"><svg viewBox="0 0 28 28" aria-hidden="true"><circle class="t" cx="14" cy="14" r="${R}"/><circle class="a" cx="14" cy="14" r="${R}" stroke-dasharray="${+(C * f).toFixed(2)} ${C}"/></svg><b>${done}/${total}</b></span>`; };
// A worker's own open request, with when it came (the event's time; F3: how long it has waited).
const askOf = k => { const e = k.events.find(x => x.t === k.pending); return e && { k, e, kind: k.pending, at: e.at ?? null }; };
// U11 Macros: the card at the top right of every chat pane (the sprint card, generalized). Its head is the split button
// (the project's last-run macro, or Stop with its time while that runs) and its menu; its body the goal line, why nothing
// can run, the last run of each macro, then the sprint section while the chat has workers. Its state is the daemon's
// records only (#645 rules, u11-card-rules): the project's list (read once per project, again when the menu opens or a
// run or a macro's message is recorded), the chat's runs (its macro events, plus one read) and the workers. A click
// changes nothing until the daemon answers. It keeps only what is folded and which tails are open.
// ponytail: folded per chat for this window only; unchosen, placeSprints folds it where it would cover the text.
const PCARD = { folded: new Map(), macros: new Map(), tails: new Set() };
const GIT = installGit(outer, { renderChats }); // the card's git rows (git-card.mjs)
// The card's scheduled prompts (schedule-card.mjs), loaded on the first live card drawn so the shell page's JS stays
// in its budget (test/shell-bundle.test.mjs). A failed load is tried again on the next draw.
let SCHED = null, schedLoad = null;
const sched = () => schedLoad ??= import('./schedule-card.mjs').then(m => { SCHED = m.installSchedules(outer, { renderChats }); renderChats(); return SCHED; }, () => { schedLoad = null; return null; });
const reads = cardLoader((action, payload) => outer.liveChat.call(action, payload, { quiet: true }), (fn, ms) => outer.setTimeout(() => { fn(); renderChats(); }, ms));
const LIVE = ['starting', 'running', 'ending'];
const macroIcon = m => Object.hasOwn(svg, m.icon) ? svg[m.icon] : m.kind === 'prompt' ? svg.send : svg.play;
// The one loader (reads, above): the runs read lands into the chat, the list through setMacros; a failure says so and is read again.
function loadCard(s, project) {
  if (!s.live) return;
  reads.load('runs:' + s.id, 'macroRuns', { id: s.id }, b => { for (const r of b.runs) mergeRun(s, r); s.mrefused = b.refused ?? null; s.msaved = !!b.saved; s.goalLine ??= b.goal ?? ''; refillMenu(x => x.id === s.id); renderChats(); });
  if (project) reads.load('macros:' + project.id, 'macros', { id: project.id }, b => setMacros(project.id, b), () => setMacros(project.id, { ...PCARD.macros.get(project.id), macros: PCARD.macros.get(project.id)?.macros ?? [], failed: true }));
}
// The list again: after a run started, a macro's message was recorded, a refused stale send, or the menu opened.
// also: another project to read again, the one a macro message marked Last run in (#645 r6 2: the chat moved since it was sent).
const reloadList = (s, also) => { const ps = (outer.S.projects || []).filter(p => !p.archived), project = projectOf(s, ps);
  for (const p of new Set([project, ps.find(x => x.id === also)])) if (p) { reads.forget('macros:' + p.id); loadCard(s, p); } };
// A list or runs read landing redraws the card and, open, the menu too (#645 B5): its rows are the read now, never the one it opened with.
// One focus rule for the redraw (#645 r2 2): every row has a data-pc-key (a macro's id, or setup / dev / add); focus in the
// menu goes back to the row with the same key, or to the first one that works when that row is gone or off.
function refillMenu(match) {
  const menu = document.querySelector('.lp-menu.pc-menu'), s = menu && sess(menu.dataset.chat);
  if (!s || !match(s)) return;
  const inside = menu.contains(document.activeElement), f = document.activeElement?.closest?.('[data-pc-key]')?.dataset.pcKey;
  fillMenu(menu, s);
  if (inside) (f && menu.querySelector(`[data-pc-key="${CSS.escape(f)}"]:not(:disabled)`) || menu.querySelector('button:not(:disabled)'))?.focus({ preventScroll: true });
}
function setMacros(pid, list) {
  PCARD.macros.set(pid, list);
  macroKeys();
  refillMenu(s => projectOf(s, (outer.S.projects || []).filter(p => !p.archived))?.id === pid);
  renderChats();
}
const macroFail = (r, what) => { const why = MACRO_WHY[r.body?.error]; outer.toast({ kind: 'macro', txt: what + (why ? ': ' + why : ' (' + (r.body?.error || r.status) + ').'), level: 'warn' }, true); };
// The goal line's save. #645 B7: the edit stays (goalDraft) until the daemon has it; a refused save keeps it in the box to fix
// or retry (Enter saves again). #645 R2-4: one save at a time per chat, and the newest text always goes: an edit made while
// one is on its way is sent after it, and only the reply to the newest send counts.
const GOALS = new Map();
async function saveGoal(s, value) {
  const id = s.id, g = GOALS.get(id) ?? { busy: false }; g.want = value.trim(); GOALS.set(id, g);
  if (g.busy) return; g.busy = true;
  let r, text;
  try { do { text = g.want; r = s.live ? await outer.liveChat.call('goalLine', { id, text }, { quiet: true }) : { status: 200, body: { goal: text } }; } while (text !== g.want); }
  finally { g.busy = false; }
  const now = sess(id) ?? s;
  if (r.status === 200) { now.goalLine = r.body.goal; if (now.goalDraft?.trim() === text) now.goalDraft = null; } else macroFail(r.status === 400 ? { body: { error: 'goal-refused' } } : r, 'The goal line was not saved');
  renderChats();
}
// "Last run" is the daemon's (#645 B4): a started run or a recorded macro message marks it, and the list is read again.
async function runMacro(s, m, trigger = 'click') {
  if (m.kind === 'prompt') { const sent = s.live && await outer.liveChat.prompt(s, m.text, [], s.state === 'running' && s.working ? 'queue' : undefined, undefined, { id: m.id, rev: m.rev }); if (['macro-changed', 'unknown-macro'].includes(sent)) reloadList(s); return; } // #645 R2-2: any refusal of the shown macro
  if (!s.live) return;
  const inputs = m.args?.length ? await askInputs(m) : undefined; // a macro with inputs asks for them first; Cancel runs nothing
  if (inputs === null) return;
  const r = await outer.liveChat.call('runMacro', { id: s.id, macro: m.id, rev: m.rev, trigger, ...(inputs && { inputs }) }, { quiet: true });
  if (r.status === 201) { mergeRun(s, r.body.run); reloadList(s); if (m.openPreview && m.url) openPreview(outer, m); }
  // #645 fresh 6: a run's macros-need-tmux (one failed unit query can say it) is told, not kept: the next click asks again.
  else { if (r.body?.error === 'macro-changed' || r.body?.error === 'unknown-macro') reloadList(s); macroFail(r, m.name + ' did not start'); }
  renderChats();
}
// Stop and Output name the run the card shows (#645 N10), so a stale card never reaches a run started since.
async function stopMacro(s, run, b) {
  if (!s.live || !run) return; b.disabled = true;
  const r = await outer.liveChat.call('stopMacro', { id: s.id, macro: run.macro, run: run.id }, { quiet: true });
  if (r.status === 200) { if (r.body.run) mergeRun(s, r.body.run); } else macroFail(r, 'Not stopped');
  renderChats();
}
// Output: a running macro's own session in a P9 terminal; a finished one shows the tail its end kept.
// ponytail: no full log (S6 not built); a finished run keeps its last 40 lines, 4,000 characters at most.
async function macroOutput(s, run) {
  if (!run) return;
  const r = await outer.liveChat.call('macroOutput', { id: s.id, macro: run.macro, run: run.id }, { quiet: true });
  if (r.body?.terminal) outer.showTerminal(r.body.terminal); else macroFail(r, 'Output did not open');
}
// U11 PR3: Add macro and each row's gear open the form. A file P9 could not read whole is never written (the daemon
// refuses it too), and the list must have loaded, so the form's key and role checks see every entry.
const DAMAGED = 'Some entries in this project\'s macros file could not be read, so P9 does not change the file.';
const addOff = (project, list) => !project || !list || list.failed || list.damaged;
function openForm(s, project, m) {
  const list = project && PCARD.macros.get(project.id); if (addOff(project, list) && !m) return;
  macroForm(outer, { project, macros: list?.macros ?? [], macro: m, saved: () => reloadList(s), run: x => runMacro(sess(s.id) ?? s, x) });
}
// U11 PR3: each macro with a key is a registry entry (commands.mjs), and every macro a palette row, for a chat of its project:
// the chat holding the focus, or for the palette the one that held it last (lastFocus: the palette's own box is not a chat).
// A key or a palette row runs the macro it was made from, with that rev (a palette row outlives a reread): one changed since
// is refused, told, and the list read again registers them anew. One changed outside P9 opens the menu that shows it.
let lastFocus = null;
addEventListener('focusin', e => { if (!e.target.closest?.('#palette')) lastFocus = e.target; });
addEventListener('focusout', e => { if (!e.relatedTarget && !e.target.closest?.('#palette')) lastFocus = null; });
const chatAt = e => { const p = (e ? e.target : lastFocus)?.closest?.('.pane[data-id]'), s = p && sess(p.dataset.id); return s?.live && !s.stub && !macroBare(s, !!p.closest('#mdlBody')) ? s : null; };
GIT.commands(chatAt); // the git steps as registry entries, for the focused chat
function macroKeys() {
  outer.cmds?.set('macros', [...PCARD.macros].flatMap(([pid, l]) => (l.macros ?? []).map(m => [m.name, e => {
    const s = chatAt(e); if (!s) return;
    if (m.trusted !== false) return runMacro(s, m, e ? 'key' : 'click');
    const b = document.querySelector(`.pane[data-id="${CSS.escape(s.id)}"] [data-pc-menu]`);
    b ? macroMenu(s, b) : outer.toast({ kind: 'macro', txt: m.name + ' was changed outside P9. Check what it runs in the macros menu first.', level: 'warn' }, true);
  }, { hint: m.key ? keyHint(m.key) + ' · Macro' : 'Macro', ...(m.key && { key: e => canonKey(e) === canonKey(m.key) }), when: e => { const s = chatAt(e); return !!s && projectOf(s, (outer.S.projects || []).filter(p => !p.archived))?.id === pid; } }])));
}
// The card's menu button carries data-more="pcard-<chat>": the panel's window click leaves open a menu a [data-more] opened,
// and closeMenu finds its opener by it wherever it is (panel.mjs, #645 N11).
// Each row shows what it runs or sends (#645 B1, S3): a hand-edited entry (trusted false) says so.
function fillMenu(menu, s) {
  const project = projectOf(s, (outer.S.projects || []).filter(p => !p.archived)), list = project && PCARD.macros.get(project.id), macros = list?.macros ?? [];
  const live = mid => s.mruns?.find(r => r.macro === mid && LIVE.includes(r.state))?.state, host = outer.serverInfo?.host;
  const dev = outer.focusOn?.('dev');
  menu.innerHTML = `<div class="lbl">${project ? 'Macros · ' + esc(project.name) : 'Macros'}</div>`
    + macros.map(m => { const off = m.kind === 'command' && s.mrefused; return `<div class="pc-row"><button role="menuitem" data-pc-item="${esc(m.id)}" data-pc-key="${esc(m.id)}"${off ? ` disabled title="${NEED_TMUX}"` : ''}>${macroIcon(m)}<span class="pc-mi"><span>${esc(m.name)}</span>${m.trusted === false ? '<em class="pc-edited">Changed outside P9</em>' : ''}<code class="pc-cmd" data-kind="${m.kind === 'prompt' ? 'prompt' : 'command'}">${esc(m.kind === 'prompt' ? m.text : m.command)}</code></span>${live(m.id) ? `<i class="pc-dot" data-state="${live(m.id)}" aria-label="${RUN_LABEL[live(m.id)]}"></i>` : ''}${m.key ? `<kbd>${esc(keyHint(m.key))}</kbd>` : ''}</button>${m.url ? `<button class="pc-gear" data-pc-preview="${esc(m.id)}" data-pc-key="preview:${esc(m.id)}" title="Open preview: ${esc(m.url)}" aria-label="Open preview of ${esc(m.name)}">${svg.ext}</button>` : ''}<button class="pc-gear" data-pc-edit="${esc(m.id)}" data-pc-key="edit:${esc(m.id)}" title="Edit ${esc(m.name)}" aria-label="Edit ${esc(m.name)}">${svg.gear}</button></div>`; }).join('')
    + (project && !macros.length ? `<div class="note">${list?.failed ? 'The macros did not load. P9 tries again in a few seconds.' : 'No macros in this project yet.'}</div>` : '')
    + `<button role="menuitem" data-pc-key="add" data-pc-add${addOff(project, list) ? ' disabled' : ''}>${svg.plus}<span>Add macro</span></button>${(off => off ? `<div class="note">${off}</div>` : '')(!project ? 'Macros belong to a project. Move this chat to one first.' : list?.damaged ? DAMAGED : !list ? 'The macros are loading.' : list.failed && macros.length ? 'The macros did not load. P9 tries again in a few seconds.' : '')}`
    + `<button role="menuitem" data-pc-key="sched" data-pc-sched${s.live ? ' title="A prompt P9 sends here later, once or on repeat"' : ' disabled title="This chat is not running in P9"'}>${svg.send}<span>Schedule a prompt…</span></button>`
    + `<div class="sep"></div><div class="lbl">Project Controls</div>`
    + `<button role="menuitem" data-pc-key="setup" data-pc-setup${project ? ' title="Sprint scripts and your script library"' : ' disabled title="This chat has no project"'}>${svg.gear}<span>Sprint Setup</span></button>`
    + `<button role="menuitem" data-pc-key="dev" data-pc-dev${dev ? ' title="Open this chat\'s folder in Dev Focus"' : ' disabled title="Dev Focus is off in Settings"'}>${svg.files}<span>Open in Dev Focus</span></button>`
    + `<div class="note pc-host">Runs on ${host ? esc(host) : 'this computer'}</div>`;
  const done = fn => () => { outer.closeMenu(true); fn(); };
  // The macro as the list is when clicked, with its rev now: one removed meanwhile does nothing.
  menu.querySelectorAll('[data-pc-item]').forEach(x => x.onclick = done(() => { const m = PCARD.macros.get(project?.id)?.macros?.find(m => m.id === x.dataset.pcItem); if (m) runMacro(s, m); }));
  menu.querySelector('[data-pc-add]').onclick = done(() => openForm(s, project));
  menu.querySelector('[data-pc-sched]').onclick = done(async () => { const S = await sched(); if (S) S.edit(s); else outer.toast({ kind: 'load', txt: 'Reload P9 (Ctrl R) to finish loading it.', level: 'bad' }); });
  menu.querySelectorAll('[data-pc-preview]').forEach(x => x.onclick = done(() => { const m = PCARD.macros.get(project?.id)?.macros?.find(m => m.id === x.dataset.pcPreview); if (m?.url) openPreview(outer, m); }));
  menu.querySelectorAll('[data-pc-edit]').forEach(x => x.onclick = done(() => { const m = PCARD.macros.get(project?.id)?.macros?.find(m => m.id === x.dataset.pcEdit); if (m) openForm(s, project, m); }));
  menu.querySelector('[data-pc-setup]').onclick = done(() => outer.openSprintScripts?.(project.id, [s.id, s.parent].filter(Boolean)));
  menu.querySelector('[data-pc-dev]').onclick = done(() => openInDev(s));
}
// Open in Dev Focus (F10 a): the chat's folder becomes Dev Focus's folder, with Open Folder's checks (main's p9:dev-open-chat),
// then Dev Focus shows. A host without the bridge (the browser) only switches. Cancel on the outside-folder ask stays put.
const DEV_WHY = {
  'folder-unavailable': 'this chat\'s folder is not there any more',
  'root-refused': 'it holds the workspace, your home folder or P9\'s own files. Turn on Unrestricted mode in Settings to open it',
  'root-not-found': 'the folder is not there any more',
  'daemon-unavailable': 'P9\'s background service is not answering. Try again in a few seconds',
  'daemon-outdated': 'the P9 on the server is older than this app. Update it first',
};
async function openInDev(s) {
  const devOpen = globalThis.window?.p9?.devOpenChat;
  if (!devOpen) return outer.setFocus('dev');
  const r = await devOpen(s.id).catch(() => ({ error: 'daemon-unavailable' }));
  if (r?.ok) return outer.setFocus('dev');
  if (r?.error) outer.toast({ kind: 'macro', txt: 'Dev Focus did not open this chat\'s folder: ' + (DEV_WHY[r.error] ?? r.error) + '.', level: 'warn' }, true);
}
function macroMenu(s, b) {
  if (document.querySelector('.lp-menu.pc-menu')) return outer.closeMenu(true);
  const r = b.getBoundingClientRect();
  outer.openMenu('', { x: r.right - 240, y: r.bottom + 4 }, b);
  const menu = document.querySelector('.lp-menu'); menu.classList.add('pc-menu'); menu.dataset.chat = s.id; fillMenu(menu, s);
  menu.querySelector('button:not(:disabled)')?.focus({ preventScroll: true });
  const pr = b.closest('.pane')?.getBoundingClientRect(); // a pane under 600 px (phone width): a bottom sheet across that pane
  if (pr && pr.width < 600) { menu.classList.add('pc-sheet'); Object.assign(menu.style, { left: pr.left + 'px', width: pr.width + 'px', top: 'auto' }); }
  else { const m = menu.getBoundingClientRect(); menu.style.left = Math.max(8, Math.min(r.right - 240, innerWidth - m.width - 8)) + 'px'; menu.style.top = Math.max(8, Math.min(r.bottom + 4, innerHeight - m.height - 8)) + 'px'; }
  if (s.live) { reads.forget('runs:' + s.id); reloadList(s); SCHED?.refresh(s); } // the list and runs again (edits made since; a terminal service back up, #645 fresh 6); each redraws this menu
}
function runRow(s, r) {
  const ended = !LIVE.includes(r.state), label = r.state === 'failed' && r.why === 'launch' ? 'Could not start' : RUN_LABEL[r.state] ?? r.state;
  const code = r.state === 'failed' && r.code != null ? ' · exit ' + r.code : '', open = PCARD.tails.has(r.id);
  const out = ended ? `<button type="button" class="pc-act" data-pc-tail="${esc(r.id)}" aria-expanded="${open}"${r.tail ? '' : ' disabled title="No output was kept"'}>Output</button>`
    : `<button type="button" class="pc-act" data-pc-out="${esc(r.id)}"${s.msaved ? ' disabled title="Its output shows here when it ends"' : r.state === 'running' ? ' title="Open its terminal"' : ' disabled'}>Output</button>`;
  const stop = ended ? '' : `<button type="button" class="pc-act" data-pc-stop="${esc(r.id)}"${r.state === 'running' ? '' : ` disabled title="${r.state === 'starting' ? 'Still starting: Stop works once it runs' : 'Stopping'}"`}>Stop</button>`;
  return `<li class="pc-run" data-key="${esc(r.id)}" data-state="${esc(r.state)}"><span class="pc-dot" data-state="${esc(r.state)}"></span><span class="sp-main"><b class="truncate">${esc(r.name)}</b><span class="sp-item">${label}${code} · ${since(r.ended ?? r.started)}</span></span><span class="pc-acts">${stop}${out}</span>${open && r.tail ? `<pre class="pc-tail" aria-label="Last lines of its output">${esc(r.tail)}</pre>` : ''}</li>`;
}
function sprintSection(s, workers, project) {
  // O235 (Reviewer fix 1): a closed sprint's lead still listed with no worker left keeps Clear, so the lead can still be cleared here.
  if (!workers.length) return s.sprintClosed ? `<section class="pc-sprint"><div class="pc-sec"><span class="eyebrow">Sprint</span><span class="sp-sum">Closed · no workers left</span></div><button type="button" class="sp-files sp-clearall" data-sprint-clear="*" title="Archive this lead chat: the sprint is closed">Clear this chat</button></section>` : '';
  const rows = workers.map(k => { const [st, at] = workerStatus(k), items = k.work?.total ?? (k.task?.item ? 1 : 0), passed = k.work ? k.work.done : st === 'passed' ? 1 : 0; // 709: a queue worker's ring is its plan items, done as P9's review record counts them
    return { k, st, at, html: `<li data-key="${esc(k.id)}"><button type="button" class="sp-row" data-status="${st}" data-sprint-open="${esc(k.id)}" title="Open ${esc(k.title)}">${ring(st, passed, items || 1)}<span class="sp-main"><span class="sp-name">${agentDot(k.agent)}<b class="truncate">${esc(k.title)}</b></span><span class="sp-item truncate"${k.work?.items?.length ? ' data-work-queue' : ''}>${esc(itemLine(k))}</span></span><span class="sp-st"><span class="sp-label">${SP_LABEL[st]}</span>${since(at)}</span></button>${clearable(k) ? `<button type="button" class="sp-clear" data-sprint-clear="${esc(k.id)}" title="Clear from the card (archives the chat)" aria-label="Clear ${esc(k.title)}">×</button>` : ''}</li>` }; });
  const asks = workers.filter(k => k.pending && k.state === 'running').map(askOf).filter(Boolean).sort((a, b) => (a.at ?? Infinity) - (b.at ?? Infinity));
  const n = workers.filter(clearable).length;
  return `<section class="pc-sprint"><div class="pc-sec"><span class="eyebrow">Sprint</span><button type="button" class="sp-files" data-sprint-files ${project ? 'title="Open this sprint\'s Sprint View"' : 'disabled title="This chat has no project"'}>Sprint view</button></div><ul class="sp-rows">${rows.map(r => r.html).join('')}</ul>${n > (s.sprintClosed ? 0 : 1) ? `<button type="button" class="sp-files sp-clearall" data-sprint-clear="*" title="Archive every stopped worker${s.sprintClosed ? ', then this lead chat: the sprint is closed' : ''}">Clear ${n} stopped${s.sprintClosed ? ' and this chat' : ''}</button>` : ''}
    ${asks.length ? `<div class="sp-asks"><h5 class="eyebrow">Waiting on you</h5><ul>${asks.map(a => `<li data-key="${esc(a.k.id)}"><button type="button" data-sprint-ask="${esc(a.k.id)}"><span class="sp-akind" data-blocking="${a.kind === 'approval'}">${a.kind === 'approval' ? 'Approval' : 'Question'}</span><span class="sp-atxt truncate">${esc(a.k.title)}: ${esc(a.e.title)}</span>${a.at ? `<span class="sp-wait">waited ${since(a.at)}</span>` : ''}</button></li>`).join('')}</ul></div>` : ''}</section>`;
}
// bare: the chat dialog (#mdlBody). #645 r6 3: it keeps the sprint section, as the sprint card had there; the macro head,
// its menu, the goal and the runs are the panes' only.
// No macro actions (card, keys, Ctrl K) in the chat dialog or an archived chat: an archived chat runs nothing.
const macroBare = (s, bare) => !!bare || !!s.archived;
function macroCard(s, bare) {
  if (s.stub) return '';
  // 712: an archived worker leaves the card, as it leaves the sidebar (listedChats).
  const workers = kin(s.id).filter(k => !k.archived);
  // #645 r7, main's rule: an archived lead (its pane stays open) keeps the sprint section while a worker is left, and only
  // that: an archived chat runs nothing, so it gets the dialog's sprint-only card.
  if (s.archived && !workers.length) return '';
  bare = macroBare(s, bare);
  if (bare ? !workers.length && !s.sprintClosed : !s.live && !outer.sampleView && !workers.length) return ''; // a history P9 only reads has nothing to run
  const project = projectOf(s, (outer.S.projects || []).filter(p => !p.archived)); if (!bare) loadCard(s, project);
  const list = !bare && project && PCARD.macros.get(project.id), macros = list?.macros ?? [];
  const rows = cardRows(bare ? [] : s.mruns || []), last = new Map(rows.map(r => [r.macro, r])); // one row per macro, live first (#645 B9)
  const main = macros.find(m => m.id === list?.last) ?? macros[0], live = main && last.get(main.id), on = live && LIVE.includes(live.state);
  const refusedMain = main?.kind === 'command' && s.mrefused;
  const head = !project ? `<button type="button" class="pc-main" disabled title="This chat has no project">${svg.play}<span>No project</span></button>`
    : !main ? `<button type="button" class="pc-main" data-pc-add${addOff(project, list) ? ` disabled title="${list?.damaged ? DAMAGED : 'The macros did not load yet'}"` : ' title="Add a command or prompt for this project"'}>${svg.plus}<span>${list ? 'Add macro' : 'Macros'}</span></button>`
    : on ? `<button type="button" class="pc-main" data-pc-stop="${esc(live.id)}" data-state="${live.state}"${live.state === 'running' ? ` title="Stop ${esc(main.name)}"` : ` disabled title="${live.state === 'starting' ? 'Still starting: Stop works once it runs' : 'Stopping'}"`}>${svg.stop}<span>${esc(main.name)}</span>${since(live.started)}</button>`
    // #645 B1: one changed outside P9 never runs from here; the button opens the menu, which shows what it runs.
    : main.trusted === false ? `<button type="button" class="pc-main" data-pc-check data-more="pccheck-${esc(s.id)}" aria-haspopup="menu" title="${esc(main.name)} was changed outside P9: check what it runs in the menu">${macroIcon(main)}<span>${esc(main.name)}</span><em class="pc-edited">Check</em></button>`
    : `<button type="button" class="pc-main" data-pc-run="${esc(main.id)}"${refusedMain ? ` disabled title="${NEED_TMUX}"` : ` title="${esc((main.kind === 'prompt' ? 'Sends: ' + main.text : 'Runs: ' + main.command).slice(0, 300))}"`}>${macroIcon(main)}<span>${esc(main.name)}</span></button>`;
  const asks = workers.filter(k => k.pending && k.state === 'running').length, ready = workers.filter(k => workerStatus(k)[0] === 'ready').length;
  const running = rows.filter(r => LIVE.includes(r.state)).length;
  const sum = workers.length ? [workers.length + (workers.length === 1 ? ' worker' : ' workers'), asks && asks + ' need you', ready && ready + ' ready'].filter(Boolean).join(' · ')
    : s.sprintClosed ? 'Sprint closed' : running ? running + ' running' : project?.name ?? 'Macros';
  const why = bare ? '' : !project ? `<p class="pc-why">Macros belong to a project; this chat has none. <button type="button" class="sp-files" data-pc-move data-more="pcmove-${esc(s.id)}" aria-haspopup="menu">Move to a project…</button></p>`
    : list?.failed ? '<p class="pc-why">The macros did not load. P9 tries again in a few seconds.</p>'
    : list && !macros.length ? '<p class="pc-why">No macros yet. A macro is a project command or prompt you run from here.</p>' : '';
  const choice = PCARD.folded.get(s.id), folded = choice ?? false;
  return `<aside class="pcard" data-key="pcard" data-pcard data-folded="${folded}" data-auto="${choice === undefined}" data-open-asks="${asks}" aria-label="${bare ? 'Sprint' : 'Macros'}">
    <div class="sp-headbar">${bare ? '' : `<span class="pc-split" data-on="${!!on}">${head}<button type="button" class="pc-more" data-more="pcard-${esc(s.id)}" data-pc-menu aria-haspopup="menu" aria-expanded="${!!document.querySelector(`.lp-menu.pc-menu[data-chat="${CSS.escape(s.id)}"]`)}" aria-label="Macros and Project Controls">${svg.chev}</button></span>`}<button type="button" class="sp-head" data-sprint-fold aria-expanded="${!folded}"><span class="sp-sum">${esc(sum)}</span>${svg.chev}</button></div>
    <div class="sp-body">${!bare && (s.live || outer.sampleView) ? `<label class="pc-goal"><span class="eyebrow">Goal</span><input name="pcGoal" maxlength="500" placeholder="What this chat is for" title="Only you see this; it is never sent to the agent" value="${esc(s.goalDraft ?? s.goalLine ?? '')}"></label>` : ''}${why}
    ${s.mrefused && macros.some(m => m.kind === 'command') ? `<p class="pc-why" data-refused>${NEED_TMUX}</p>` : ''}${list?.damaged ? '<p class="pc-why" data-damaged>Some entries in this project\'s macros file could not be read. The others still run.</p>' : ''}
    ${rows.length ? `<ul class="sp-rows pc-runs">${rows.map(r => runRow(s, r)).join('')}</ul>` : ''}${!bare && s.live ? (SCHED?.section(s) ?? (sched(), '')) + GIT.section(s) : ''}${sprintSection(s, workers, project)}</div>
  </aside>`;
}
// Per pane: the card takes the width the pane has and (unless the person chose) opens only when it does not cover the
// centered text column.
const ROOM = new WeakMap(); // pane: the room its folded card last needed above the text
let spObs; // made on first use: the controller's observe() is not there yet when this module loads
function placeSprints() {
  spObs ||= outer.observe(() => placeSprints());
  for (const p of document.querySelectorAll('.pane')) {
    const sp = p.querySelector(':scope > .pcard'); if (!sp) continue;
    // Hidden (another page shown), it measures 0: keep the room it had, so the text does not move when it shows again.
    if (!p.getClientRects().length) { p.style.setProperty('--pc-room', ROOM.get(p) ?? '0px'); continue; }
    spObs.observe(p);
    const pr = p.getBoundingClientRect(), right = 18, top = 46;
    const w = Math.max(120, Math.min(296, Math.floor(pr.width - right - 10)));
    sp.style.setProperty('--sp-top', top + 'px'); sp.style.setProperty('--sp-room', Math.max(120, Math.floor(pr.height - top - 10)) + 'px');
    sp.style.setProperty('--sp-right', right + 'px'); sp.style.setProperty('--sp-w', w + 'px');
    if (sp.dataset.auto === 'true') {
      const colWidth = Math.min(760, pr.width - 40), colLeft = (pr.width - colWidth) / 2, colRight = (pr.width + colWidth) / 2;
      sp.dataset.folded = String(pr.width - right - w < colRight && pr.width - right > colLeft);
    }
    const open = sp.dataset.folded === 'false';
    // A folded card over the text column moves the column's start below it, so it never hides the chat's first lines.
    const c = sp.getBoundingClientRect(), h = p.querySelector('.hist'), col = h?.querySelector('.col')?.getBoundingClientRect();
    const was = parseFloat(ROOM.get(p)) || 0; // the last room set (a paint's morph clears the style, not this)
    ROOM.set(p, !open && col && c.left < col.right && c.right > col.left ? Math.max(0, Math.ceil(c.bottom - h.getBoundingClientRect().top - 10)) + 'px' : '0px');
    const st = h?.scrollTop; // read before the room changes
    p.style.setProperty('--pc-room', ROOM.get(p));
    // The room is a spacer above the column (shell.css), so the browser's scroll anchoring keeps a reader scrolled into the
    // chat on the same text when it changes outside a paint, and a smooth scroll on its way keeps its target. At the very
    // top nothing is anchored and the text moves with it; a reader less than the room from the top goes back to the top,
    // so the chat's first lines are never left under the card.
    const room = parseFloat(ROOM.get(p)), grew = room - was, v = outer.view[p.parentElement?.id + ':' + p.dataset.id];
    if (grew && st > 0) {
      if (st < room) h.scrollTo({ top: 0, behavior: 'instant' }); // .hist scrolls smoothly; a paint mid-glide would stop it short
      else if (!CSS.supports('overflow-anchor', 'auto')) h.scrollTo({ top: st + grew, behavior: 'instant' }); // no scroll anchoring (WebKit)
      // The paint's record moves with the text: a hand scroll up since the last paint still reads as reading up.
      if (v) v.at = (v.at ?? v.top) + grew;
    }
    sp.querySelector('[data-sprint-fold]')?.setAttribute('aria-expanded', String(open));
  }
}
// The card's buttons in pane p (chat-view.mjs paint calls it on every redraw); bare: the chat dialog.
function wire(p, s, bare) {
  if (!bare) { GIT.wire(p, s); SCHED?.wire(p, s); }
  // U11: the card's split button, menu, run rows and goal line (the daemon's answer redraws it; a macro event too).
  const byId = mid => PCARD.macros.get(s.project)?.macros?.find(m => m.id === mid);
  p.querySelectorAll('[data-pc-run]').forEach(b => b.onclick = () => { const m = byId(b.dataset.pcRun); if (m) runMacro(s, m); });
  const runOf = id => s.mruns?.find(r => r.id === id);
  p.querySelectorAll('[data-pc-stop]').forEach(b => b.onclick = () => stopMacro(s, runOf(b.dataset.pcStop), b));
  p.querySelectorAll('[data-pc-out]').forEach(b => b.onclick = () => macroOutput(s, runOf(b.dataset.pcOut)));
  p.querySelectorAll('[data-pc-tail]').forEach(b => b.onclick = () => { PCARD.tails.has(b.dataset.pcTail) ? PCARD.tails.delete(b.dataset.pcTail) : PCARD.tails.add(b.dataset.pcTail); renderChats(); });
  p.querySelectorAll('[data-pc-menu]').forEach(b => b.onclick = () => macroMenu(s, b));
  p.querySelectorAll('.pc-main[data-pc-add]').forEach(b => b.onclick = () => openForm(s, projectOf(s, (outer.S.projects || []).filter(p => !p.archived))));
  p.querySelectorAll('[data-pc-check]').forEach(b => b.onclick = () => macroMenu(s, b));
  p.querySelectorAll('[data-pc-move]').forEach(b => b.onclick = () => { const r = b.getBoundingClientRect(); outer.chatMenu(s.id, { x: r.left, y: r.bottom + 4 }, b); });
  const goal = p.querySelector('[name=pcGoal]');
  if (goal) { goal.oninput = () => { s.goalDraft = goal.value; }; goal.onkeydown = e => { if (e.key === 'Enter') { saveGoal(s, goal.value); goal.blur(); } if (e.key === 'Escape') { s.goalDraft = null; goal.value = s.goalLine ?? ''; goal.blur(); } };
    goal.onchange = () => saveGoal(s, goal.value); }
  p.querySelectorAll('[data-sprint-fold]').forEach(b => b.onclick = () => { PCARD.folded.set(s.id, b.getAttribute('aria-expanded') === 'true'); renderChats(); });
  p.querySelectorAll('[data-sprint-files]').forEach(b => b.onclick = () => outer.openProject?.(s.project, s.id));
  // 712: clearing a worker archives its chat (the daemon's archive, so every window and the sidebar agree; Archived view undoes it).
  p.querySelectorAll('[data-sprint-clear]').forEach(b => b.onclick = async () => {
    const ws = b.dataset.sprintClear === '*' ? kin(s.id).filter(k => !k.archived && clearable(k)) : outer.S.sessions.filter(k => k.id === b.dataset.sprintClear);
    // 712: a cleared worker's report closes with it (SHUT, as its own x does); another worker's report stays.
    // O235 (Reviewer fix 1): a refused archive already says why (liveChat.call's toast); a rejected call says so here, and the
    // ones that did go stay cleared, so the redraw below shows where it stopped and Clear can be pressed again.
    const archive = id => outer.liveChat.call('archiveChat', { id, archived: true }).then(r => r.status === 200,
      () => (outer.toast({ kind: 'chat', txt: 'A chat could not be archived. Press Clear again.', level: 'bad' }, true), false));
    for (const k of ws) { if (!(await archive(k.id))) continue; k.archived = true; const c = s.cards?.get('ready-' + k.id); if (c) SHUT.add(reportKey(s, c)); }
    // O235: Close stopped every chat of the sprint, so once no worker is left on the card its lead clears too.
    if (b.dataset.sprintClear === '*' && s.sprintClosed && !kin(s.id).some(k => !k.archived) && await archive(s.id)) s.archived = true;
    outer.renderTabs(); renderChats(); });
  // #645 r6 3: in the chat dialog the worker opens there, with Back to its lead; a pane shows it in Chat Focus.
  p.querySelectorAll('[data-sprint-open]').forEach(b => b.onclick = () => { if (bare) return outer.openModal({ kind: 'chat', id: b.dataset.sprintOpen, back: outer.S.modal }); show(b.dataset.sprintOpen); outer.renderTabs(); renderChats(); });
  p.querySelectorAll('[data-sprint-ask]').forEach(b => b.onclick = () => p.querySelector(`[data-ask="${CSS.escape(b.dataset.sprintAsk)}"]`)?.scrollIntoView({ block: 'center', behavior: 'smooth' }));
}
return { draw: macroCard, wire, place: placeSprints, reloadList, setMacros, reset: () => reads.reset() };
}
