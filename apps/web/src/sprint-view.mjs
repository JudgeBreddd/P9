// Sprint View: where a started sprint stands, and Sprint Setup's Roles rows, for projects-view.mjs. Loaded when a sprint's page opens, so its
// code is not parsed at startup (test/shell-bundle.test.mjs).
// It draws one answer: the body of GET /sprints/<id>/status, which is what the sprint_status tool gives an agent
// (apps/server/sprint-hooks.mjs, view). Nothing here counts on its own: every number on the page is in that answer.
import { svg, runnerPicks, modes, LOOSE, copy } from './helpers.mjs';
import { usedText, ctxPct, stands, itemTag, tally, facts, phaseText, byPhase, closedLine, CLOSE_ASK, CLOSE_TITLE, CHANGE, unnamedText, copyAsk, closeSaid, applySaid, MERGE_LABEL, MERGE_TITLE, roleAbout, isWorker, rolesWhy, STALE, STOPPED, NO_EDITOR, NO_MOVE, ACTS, texted, actPress, repickLists, repickPress, lookFacts, lookItems, notesOf } from './sprint-view-rules.mjs';
export { usedText, span, cleanText } from './sprint-view-rules.mjs';
const R = 16, C = +(2 * Math.PI * R).toFixed(2);
const ring = (done, total, label, kind = '') => `<span class="sv-ring ${kind}" role="img" aria-label="${label}"><svg viewBox="0 0 40 40" aria-hidden="true"><circle class="t" cx="20" cy="20" r="${R}"/>${done && total ? `<circle class="a" cx="20" cy="20" r="${R}" stroke-dasharray="${+(C * Math.min(1, done / total)).toFixed(2)} ${C}"/>` : ''}</svg><b>${done}/${total}</b></span>`;

// I1: the phase line (sprint-view-rules.mjs phaseText). A plan with none has no line.
function phaseLine(s, esc) {
  const t = phaseText(s, esc);
  if (!t) return '';
  return byPhase(s) ? `<button type="button" class="sv-phase" data-sv-phase data-sv-plan="${esc(s.sprint.id)}" aria-expanded="${planOpen.has(s.sprint.id)}" title="Show every item in its phase, then each phase in full">${t}</button>` : `<span class="sv-phase" data-sv-phase>${t}</span>`;
}
// I1 plan view: the phase line opens every item nested in its phase with its tick, then each phase's section in full (its
// checks and evidence, as sprint.md has them). A record saved before items carried a phase has none: the flat list only.
// Open stays open across the 5 s redraws: this module keeps which sprints are open and its own click listener, so the
// startup JS (projects-view.mjs) carries none of it.
const planOpen = new Set();
globalThis.document?.addEventListener('click', e => {
  const b = e.target.closest?.('[data-sv-plan]'), v = b?.closest('.sv'), pv = v?.querySelector('[data-sv-planview]'); if (!pv) return;
  const id = b.dataset.svPlan, on = !planOpen.delete(id) && !!planOpen.add(id);
  b.setAttribute('aria-expanded', on); pv.hidden = !on; v.querySelector('[data-sv-flat]').hidden = on;
});
const planView = (s, plan, row, esc) => `<div data-sv-planview${planOpen.has(s.sprint.id) ? '' : ' hidden'}><h3>Plan by phase</h3>
      ${[...s.phases.map((p, k) => [p.title, plan.filter(i => i.phase === k)]), ['Outside every phase', plan.filter(i => i.phase == null)]].filter(([t, is], k) => is.length || k < s.phases.length)
        .map(([t, is]) => `<h4>${esc(t)}</h4>${is.length ? `<ul class="sv-items">${is.map(i => row(i, 'data-sv-pitem')).join('')}</ul>` : '<p class="hint">No items in this phase.</p>'}`).join('')}
      ${s.phases.some(p => typeof p.text === 'string') ? '<h3>Each phase in full</h3>' : ''}${s.phases.map(p => typeof p.text === 'string' ? `<section class="sv-ptext" data-sv-phasetext><h4>${esc(p.title)}</h4>${p.text ? `<pre>${esc(p.text)}</pre>` : p.truncated ? '' : '<p class="hint">Nothing is written under this heading.</p>'}${p.truncated ? '<p class="hint">Cut at 4000 characters here; the rest is in sprint.md.</p>' : ''}</section>` : '').join('')}</div>`;
// I3 worker window: Model or effort under a chat's row moves it to another model or effort from its next turn, as a message
// you send that chat (sprint-view-rules.mjs repickPress). The page cannot call send_chat: that is the lead's path, open only
// to a worker's parent. o: the shell's agent lists (projects-view.mjs). picks: per chat, open or not, the values picked and
// what came back, kept across the 5 s redraws; this module's own listeners, so the startup JS carries none of it.
const picks = new Map(), pk = id => picks.get(id) ?? (picks.set(id, {}), picks.get(id));
// go: the bridge's chat call for one chat; a throw answers as a refusal with its message.
const goFor = id => (what, body) => window.p9.chat(what, { id, ...body }).catch(e => ({ status: 0, body: { error: e?.message || String(e) } }));
function repick(w, o, esc) {
  const k = pk(w.chat), L = repickLists(w, o);
  const sel = (kind, opts, now, pick = now, more = '') => opts.length ? `<label class="set-pick">${kind[0].toUpperCase() + kind.slice(1)}<select data-slot="input" data-sv-r="${kind}" data-now="${esc(now ?? '')}"${more}${k.busy ? ' disabled' : ''} aria-label="${esc(`${w.key ?? w.title} ${kind}`)}">${opts.map(([v, n]) => `<option value="${esc(v)}"${v === pick ? ' selected' : ''}>${esc(n)}</option>`).join('')}</select></label>` : '';
  // data-now: what it runs on, so Send compares against that, not against a pick kept across a redraw.
  const body = sel('model', L.models, w.model, k.model ?? w.model) + (L.effort ? sel('effort', L.effort.choices, w.effort, k.effort ?? w.effort, ` data-id="${esc(L.effort.id)}"`) : '');
  return `<button type="button" data-slot="button" data-variant="ghost" data-size="sm" data-sv-pick aria-expanded="${!!k.open}" title="Moves this chat to another model or effort from its next turn, with a message from you">Model or effort</button>`
    + `<div class="sv-repick" data-sv-repick${k.open ? '' : ' hidden'}>${body ? body + `<button type="button" data-slot="button" data-variant="outline" data-size="sm" data-sv-apply${k.busy ? ' disabled' : ''}>Send with a message</button>` : `<span class="hint">Start one ${esc(o.names[L.a] ?? L.a)} chat first: its models and efforts are listed here after that.</span>`}<span class="hint" data-sv-rsaid role="status">${esc(k.said ?? '')}</span></div>`;
}
globalThis.document?.addEventListener('change', e => { const x = e.target.closest?.('[data-sv-r]'), id = x?.closest('li[data-key]')?.dataset.key; if (id) pk(id)[x.dataset.svR] = x.value; });
globalThis.document?.addEventListener('click', e => {
  const b = e.target.closest?.('[data-sv-pick], [data-sv-apply]'), li = b?.closest('li[data-key]'); if (!li) return;
  const k = pk(li.dataset.key), f = li.querySelector('[data-sv-repick]'), said = t => { k.said = t; f.querySelector('[data-sv-rsaid]').textContent = t; };
  if (b.dataset.svPick !== undefined) { k.open = f.hidden; f.hidden = !k.open; return b.setAttribute('aria-expanded', k.open); }
  // Only what you picked and changed is sent: a select showing what the chat runs on, or with none known only its first option,
  // sends nothing. While a send is out the picks are disabled (kept through the redraw by busy), so the 202's clear loses no newer pick.
  const got = x => x && k[x.dataset.svR] !== undefined && x.value !== x.dataset.now ? x.value : '', mx = f.querySelector('[data-sv-r="model"]'), ef = f.querySelector('[data-sv-r="effort"]'), m = got(mx), e2 = got(ef);
  if (!m && !e2) return said('Pick another model or effort first.');
  const lock = on => { b.disabled = k.busy = on; f.querySelectorAll('[data-sv-r]').forEach(x => { x.disabled = on; }); };
  lock(true); said('Sending…');
  repickPress({ model: m, effort: e2, effortId: ef?.dataset.id, to: [mx?.value, ef?.value].filter(Boolean).join(' · ') }, goFor(li.dataset.key))
    .then(r => { if (r.ok) { delete k.model; delete k.effort; } said(r.said); lock(false); });
});
// I3 worker window, what it reads (look: sprint-hooks.mjs view, kept 15 s per chat): Details under a chat's row opens
// its role, folder, branch, head and changed files, its items with each review, ready and verdict, a question waiting,
// its notes file's last lines and its last reply. Open or shut is kept per chat across the 5 s redraws (looking).
const looking = new Set();
const lookHtml = (w, s, esc, acts) => {
  const L = w.look, mine = lookItems(w, s);
  return `<div class="sv-look" data-sv-look${looking.has(w.chat) ? '' : ' hidden'}><dl class="sv-facts">`
    + lookFacts(w).map(([k, v]) => `<div><dt>${k}</dt><dd>${esc(v)}</dd></div>`).join('') + '</dl>'
    + `<h4>Its items</h4>${mine.length ? `<ul class="sv-items sv-mine">${mine.map(([id, text, tag]) => `<li data-sv-litem="${esc(id)}"><span class="sv-text">${esc(text)}</span><span class="tag">${esc(tag)}</span></li>`).join('')}</ul>` : '<p class="muted sm">No items in the plan for this role.</p>'}`
    + `<h4>Notes${L?.notes ? ` <span class="muted sm mono">${esc(L.notes.file)}</span>` : ''}</h4>${L?.notes?.tail.length ? `<pre class="sv-pre" data-sv-notes>${esc(L.notes.tail.join('\n'))}</pre>` : `<p class="muted sm">${L?.notes ? 'The notes file is empty.' : 'No notes file.'}</p>`}`
    + `<h4>Last reply</h4>${L?.reply ? `<pre class="sv-pre" data-sv-reply>${esc(L.reply)}</pre>` : '<p class="muted sm">No reply yet.</p>'}`
    + (acts ? actsHtml(w, esc) : '') + '</div>';
};
// I3 worker window, part B: what the owner can do to one chat from its Details, with no lead in between
// (sprint-view-rules.mjs actPress). The text, a send going out and what it answered are kept per chat across the 5 s
// redraws (acting).
const acting = new Map(), ak = id => acting.get(id) ?? (acting.set(id, {}), acting.get(id));
function actsHtml(w, esc) {
  const k = ak(w.chat), dis = k.busy ? ' disabled' : '', b = (act, label, title, more = '') => `<button type="button" data-slot="button" data-variant="outline" data-size="sm" data-sv-act="${act}" title="${title}"${more}${act === 'copy' ? '' : dis}>${label}</button>`;
  const cp = w.folder ? b('copy', 'Copy path', 'Copies its folder\'s path, to open it in your editor', ` data-path="${esc(w.folder)}"`) : '';
  // data-chat: the same open as a press on its row (projects-view.mjs, the page's click listener); a stopped chat opens too.
  const open = `<button type="button" data-slot="button" data-variant="outline" data-size="sm" data-chat="${esc(w.chat)}" title="Opens this chat, as a press on its row does">Open chat</button>`;
  return `<h4>Do</h4><div class="sv-acts" data-sv-acts>` + (w.state === 'stopped'
    ? `<p class="hint" data-sv-stopped>${STOPPED}</p><div class="sv-btns">${open}${cp}</div>`
    : `<textarea data-slot="input" data-sv-msg rows="2" maxlength="20000"${dis} aria-label="${esc(`Message or note to ${w.key ?? w.title ?? 'this chat'}`)}" placeholder="A message or a note for this chat">${esc(k.text ?? '')}</textarea>`
      + `<div class="sv-btns">${open}${ACTS.map(([a, l, ti]) => b(a, l, ti, a === 'restart' ? ` data-notes="${esc(notesOf(w))}"` : '')).join('')}${cp}</div>`)
    + (w.folder ? `<p class="hint" data-sv-noeditor>${NO_EDITOR}</p>` : '')
    + `<p class="hint">${NO_MOVE}</p><span class="hint" data-sv-asaid role="status">${esc(k.said ?? '')}</span></div>`;
}
globalThis.document?.addEventListener('input', e => { const x = e.target.closest?.('[data-sv-msg]'), id = x?.closest('li[data-key]')?.dataset.key; if (id) ak(id).text = x.value; });
globalThis.document?.addEventListener('click', e => {
  const b = e.target.closest?.('[data-sv-act]'), li = b?.closest('li[data-key]'); if (!li) return;
  const act = b.dataset.svAct, id = li.dataset.key, k = ak(id), box = li.querySelector('[data-sv-acts]'), ta = box.querySelector('[data-sv-msg]');
  const said = t => { k.said = t; box.querySelector('[data-sv-asaid]').textContent = t; };
  if (act === 'copy') return copy(b.dataset.path, b);
  if (k.busy) return;
  const text = (ta?.value ?? '').trim();
  if (texted(act) && !text) return said('Write a message first.');
  const lock = on => { k.busy = on; box.querySelectorAll('[data-sv-act]:not([data-sv-act="copy"]), [data-sv-msg]').forEach(x => { x.disabled = on; }); };
  lock(true); said('Sending…');
  actPress(act, text, b.dataset.notes, goFor(id)).then(r => {
    if (r.ok && texted(act)) { k.text = ''; const t2 = li.querySelector('[data-sv-msg]'); if (t2) t2.value = ''; }
    said(r.said); lock(false); });
});
globalThis.document?.addEventListener('click', e => {
  const b = e.target.closest?.('[data-sv-lookbtn]'), li = b?.closest('li[data-key]'); if (!li) return;
  const f = li.querySelector('[data-sv-look]'), open = f.hidden; f.hidden = !open; b.setAttribute('aria-expanded', open);
  if (open) looking.add(li.dataset.key); else looking.delete(li.dataset.key);
});
// Close sprint: the closed page's words and the press (projects-view.mjs), here with the button statusHtml draws so the
// shell's startup JS does not carry them. closePress answers null for a Cancel, '' for closed, else why it was refused;
// out() is called once the press is going out.
export const closedAbout = 'This sprint is closed. Its record is first: what it built and its numbers, as they stood at Close; an agent reads the same with sprint_status. Its files are below, read only.';
// b: the pressed button. One with data-item is the Close on one of the owner's own lines (O164 part (3)): it closes only
// that line, with no confirm (nothing stops) and no out(); P9 records the click, no merge or review is involved.
export async function closePress(b, confirmIt, call, out, got) { // got(answer): Close's answer, which says what it cleaned up
  const lead = b.dataset.lead, item = b.dataset.item, said = closeSaid;
  if (item) return said(await call('ownerDone', { sprint: lead, item }, { quiet: true }).catch(() => ({})));
  if (!await confirmIt({ title: 'Close this sprint?', body: CLOSE_ASK, ok: 'Close sprint', danger: true })) return null;
  out();
  const r = await call('closeSprint', { sprint: lead }, { quiet: true }).catch(() => ({})); got?.(r);
  return said(r);
}
export function statusHtml(s, esc, opts = {}, o = null) {
  // tally, facts: sprint-view-rules.mjs, shared with /next's Sprint page.
  const { dn, total, doneWord, plan, head, line } = tally(s);
  // closed: the answer is the sprint's record, as it stood at Close. opts.closing: a Close press is out; opts.said: why the last one was refused.
  const end = s.closed;
  const row = (i, a = 'data-sv-item') => `<li data-key="${esc(i.id)}" ${a}="${esc(i.id)}" data-review="${esc(i.review?.state ?? '')}"><span class="box" aria-hidden="true">${i.ticked ? '☑' : '☐'}</span><span class="sv-text">${esc(i.text)}</span><span class="muted">${esc(i.role ?? 'no role')}</span><span class="tag">${esc(itemTag(i))}</span></li>`;
  return `<section class="sec sv" data-sv="${end ? 'closed' : 'open'}" aria-label="${end ? 'Closed sprint' : 'Sprint View'}: ${esc(s.sprint.title ?? '')}">
    <div class="sv-top">${ring(dn, total, `${dn} of ${total} items ${doneWord}`, 'big')}
      <div class="sv-say"><b data-sv-done>${head}</b>
        <span class="muted">${line}</span>${phaseLine(s, esc)}</div>
      <dl class="sv-facts">${facts(s).map(([k, t, v]) => `<div><dt>${t}</dt><dd data-sv-fact="${k}">${esc(v)}</dd></div>`).join('')}</dl></div>
    ${end ? `<p class="hint" data-sv-closed>${closedLine(end)}</p>`
      : `<div class="sv-ctl"><button type="button" data-slot="button" data-variant="ghost" data-size="sm" data-pj="spclose" data-lead="${esc(s.sprint.id)}"${opts.closing ? ' disabled' : ''} title="${CLOSE_TITLE}">${opts.closing ? 'Closing…' : 'Close sprint'}</button>${opts.said ? `<span class="hint" data-sv-said role="status">${esc(opts.said)}</span>` : ''}</div>`}
    ${end ? copyHtml(s, esc, opts) : ''}
    <h3>Chats</h3>
    <ul class="sv-rows">${s.workers.map(w => { const [st, word] = stands(w), q = w.work;
      return `<li data-key="${esc(w.chat)}"><button type="button" class="sv-row" data-chat="${esc(w.chat)}" data-sv-worker="${esc(w.key ?? '')}" data-status="${esc(st)}" title="Open this chat">${q && q.total ? ring(q.done, q.total, `${q.done} of ${q.total} of its items ${doneWord}`) : '<span class="sv-ring none" aria-hidden="true"></span>'}
        <span class="sv-main"><b>${esc(w.key ?? w.title ?? '')}</b><span class="muted">${esc([w.model, w.effort].filter(Boolean).join(' · '))}${ctxPct(w.context) === null ? '' : ` · context ${ctxPct(w.context)}%`}${w.spent ? ' · ' + usedText(w.spent, w.budget) : ''}</span></span>
        <span class="sv-item">${esc(w.task?.item ?? (q && q.total ? (q.next ? 'Next: ' + q.next : q.next === null ? 'All its items passed review' : 'No item taken yet') : 'No items in the plan for this role'))}</span>
        <span class="tag" data-sv-state>${esc(word)}</span></button><button type="button" data-slot="button" data-variant="ghost" data-size="sm" data-sv-lookbtn aria-expanded="${looking.has(w.chat)}" title="Everything about this chat: role, folder, branch, items, notes, last reply">Details</button>${!end && o ? repick(w, o, esc) : ''}${lookHtml(w, s, esc, !end)}</li>`; }).join('')}</ul>
    ${s.owner && s.owner.total ? `<h3>Your items</h3><ul class="sv-rows"><li class="sv-owner-row" data-sv-owner>${ring(s.owner.done, s.owner.total, `${s.owner.done} of ${s.owner.total} of your items closed`)}
      <ul class="sv-items">${s.owner.items.map(i => `<li data-key="${esc(i.id)}" data-sv-item="${esc(i.id)}" data-owner="${i.done ? 'closed' : 'open'}"><span class="sv-text">${esc(i.text)}</span>${i.done ? '<span class="tag">Closed by you</span>' : end ? '<span class="tag">Open at Close</span>' : `<button type="button" data-slot="button" data-variant="ghost" data-size="sm" data-pj="spclose" data-lead="${esc(s.sprint.id)}" data-item="${esc(i.id)}" title="Closes this item. It is yours: no review and no merge is involved, and the plan's box stays as it is.">Close</button>`}</li>`).join('')}</ul></li></ul>` : ''}
    ${plan.length ? `<div data-sv-flat${byPhase(s) && planOpen.has(s.sprint.id) ? ' hidden' : ''}><h3>Plan items</h3><ul class="sv-items">${plan.map(i => row(i)).join('')}</ul></div>${byPhase(s) ? planView(s, plan, row, esc) : ''}` : ''}
  </section>`;
}

// O233: a closed sprint from a folder with no remote shows its change on its page, with the same preview and yes as the
// Folder sprints review (sprint-copy-view.mjs): until applied it says the change is not in the owner's folder. A closed page
// has no Close press, so opts.closing and opts.said serve its Save press.
function copyHtml(s, esc, opts) {
  const c = s.copy, li = items => items.length ? `<ul>${items.map(i => `<li>${i}</li>`).join('')}</ul>` : '<p class="sm muted">None.</p>';
  if (!c) return '';
  // O233 (the count, Lead's A): an item counts only by P9's own evidence; commits on the copy's main line that no review names are said, not counted.
  const un = c.unnamed ? `<p class="sm" data-sv-unnamed>${unnamedText(c)}</p>` : '';
  if (c.applied) return `<div data-sv-copy="applied"><h3>Your folder</h3>${un}${(c.lines ?? []).map(l => `<p class="sm" role="status">${esc(l)}</p>`).join('')}${c.pending ? ''
    : `<h3>Written</h3>${li(c.written.map(p => `<code>${esc(p)}</code>`))}${c.rolledBack.length ? `<h3>Rolled back</h3>${li(c.rolledBack.map(p => `<code>${esc(p)}</code>`))}` : ''}${c.left.length ? `<h3>Left or failed</h3>${li(c.left.map(l => `<code>${esc(l.path)}</code>: ${esc(l.reason)}`))}` : ''}`}</div>`;
  if (c.refused) return `<div data-sv-copy="refused"><h3>Your folder</h3>${un}<p class="sm" role="status">This sprint's change is not in your folder, and P9 cannot show it: ${esc(c.refused)}.</p></div>`;
  return `<div data-sv-copy="waiting"><h3>Your folder</h3>${un}<p data-sv-copy-say>${copyAsk(esc(c.source))}</p>`
    + li(c.changes.map(x => `${CHANGE[x.status] ?? esc(x.status)} <code>${esc(x.path)}</code>`)) + ((c.left ?? []).length ? `<h3>Not copied from your folder</h3>${li(c.left.map(l => `<code>${esc(l.path)}</code>: ${esc(l.reason)}`))}` : '')
    + (c.changes.length ? `<p class="sm muted">A file changed since this was shown is refused.</p><div class="sv-ctl"><button type="button" data-slot="button" data-size="sm" data-pj="spapply" data-lead="${esc(s.sprint.id)}" data-shown="${esc(c.shown)}"${opts.closing ? ' disabled' : ''}>${opts.closing ? 'Saving…' : 'Yes, save to my folder'}</button>${opts.said ? `<span class="hint" data-sv-apply-said role="status">${esc(opts.said)}</span>` : ''}</div>` : '') + '</div>';
}
// The yes: the change shown (its digest), applied only by the owner's press. Answers '' when applied, else why not.
export const applyPress = async b => { const r = await Promise.resolve().then(() => window.p9.mission('sprintApply', { id: b.dataset.lead, shown: b.dataset.shown })).catch(e => ({ body: { error: e?.message } }));
  return applySaid(r); };

// H2 (SECURITY.md § Standing merge): the owner's switch, on Sprint Setup; only this page sets it, no agent tool does.
export const mergeHtml = (sp, esc) => sp.closed ? '' : `<label class="set-pick" data-sp-merge title="${MERGE_TITLE}"><input type="checkbox" data-pj="spmerge" data-lead="${esc(sp.lead)}"${sp.merge ? ' checked' : ''}> ${MERGE_LABEL}</label>`;
// H1-H3: Sprint Setup's Roles rows, for projects-view.mjs (moved here so they are not parsed at startup:
// test/shell-bundle.test.mjs). roles: the parsed roles.json list, null when it does not read.
// H2 (the setup window): each Setup file an agent wrote, or one changed outside P9's Setup tools, until the owner has seen
// that text: "Written by <writer> · not seen" and a Seen press. Its click is handled here, so the page's startup code
// is unchanged. A file changed since the page showed it is refused (409) and its mark comes back with the new text.
const shown = new Map();
let bound = false;
function marksHtml(sp, o, esc) {
  shown.set(sp.lead, sp);
  if (!bound) { bound = true; document.addEventListener('click', e => seenPress(e.target.closest?.('[data-sp-seen]'), o)); }
  return sp.files.filter(f => f.unseen).map(f => `<p class="hint" data-sp-mark="${esc(f.name)}"><span class="mono">${esc(f.name)}</span>: Written by ${esc(f.unseen)} · not seen <button data-slot="button" data-variant="outline" data-size="sm" data-sp-seen data-lead="${esc(sp.lead)}" data-name="${esc(f.name)}" data-hash="${esc(f.hash)}">Seen</button></p>`).join('');
}
async function seenPress(b, o) {
  if (!b || b.disabled) return;
  const { lead, name, hash } = b.dataset;
  b.disabled = true;
  const r = await o.liveChat.call('sprintSeen', { sprint: lead, name, hash }, { quiet: true }).catch(() => null);
  if (r?.status === 200) { const f = shown.get(lead)?.files.find(x => x.name === name && x.hash === hash); if (f) delete f.unseen; b.closest('[data-sp-mark]')?.remove(); return; }
  b.disabled = false;
  b.textContent = r?.status === 409 ? 'Changed since: look again' : 'Not saved: try again';
}
export function rolesHtml(sp, roles, o, esc) { return marksHtml(sp, o, esc) + rolesBody(sp, roles, o, esc); }
function rolesBody(sp, roles, o, esc) {
  // A prep is made with its roles.json, so one gone was deleted: it says so, and the file is listed to make again
  // (FIX1). Any other sprint folder (a chat's notes, made without one) shows no roles.
  if (!sp.prep && !sp.files.some(f => f.name === 'roles.json')) return '';
  if (!roles) return `<p class="hint" data-sp-roles-bad role="status">roles.json does not read: <span class="mono" data-sp-roles-why>${esc(rolesWhy(sp))}</span>. Fix it in its file below; the rows show again when it reads.</p>`;
  const row = r => { const worker = isWorker(r.key), p = runnerPicks(o, { agent: String(r.provider ?? ''), model: String(r.model ?? ''), effort: String(r.effort ?? '') },
    { first: ['', 'Not set'], attr: k => `data-spr="${k}" data-role="${esc(r.key)}" data-lead="${esc(sp.lead)}"`, aria: k => `${r.key} ${k}` });
    // H3: its permissions (the mode Start opens it in; Not set: P9's usual one) and what it owns, for the lead to send work by.
    const mode = String(r.mode ?? ''), ms = modes[p.a] ?? [], mo = [['', 'Not set'], ...ms.map(m => [m, m]), ...(mode && !ms.includes(mode) ? [[mode, mode]] : [])];
    const pick = r.provider ? `<label class="set-pick">Mode<select data-slot="input" data-spr="mode" data-role="${esc(r.key)}" data-lead="${esc(sp.lead)}" aria-label="${esc(r.key)} mode"${LOOSE[mode] ? ` title="${esc(LOOSE[mode])}"` : ''}>${mo.map(([v, n]) => `<option value="${esc(v)}"${v === mode ? ' selected' : ''}>${esc(n)}</option>`).join('')}</select></label>` : '';
    return `<div class="set-row sp-role" data-role-row="${esc(r.key)}"><span><strong class="mono">${esc(r.key)}</strong><span class="muted sm">${esc(roleAbout(r.key))}${p.empty ? `. Start one ${esc(o.names[p.a] ?? p.a)} chat first: its models and efforts are listed here after that.` : ''}</span></span>${p.html}`
      + (worker ? `<button class="rm" data-pj="sprole-rm" data-lead="${esc(sp.lead)}" data-role="${esc(r.key)}" title="Remove the role ${esc(r.key)}" aria-label="Remove the role ${esc(r.key)}">${svg.x}</button>` : '')
      + `<span class="sp-role2"><label class="set-pick sp-owns">Owns<input data-slot="input" data-sp-owns data-role="${esc(r.key)}" data-lead="${esc(sp.lead)}" maxlength="500" spellcheck="false" autocomplete="off" placeholder="for example: the window, Settings" aria-label="${esc(r.key)} owns" value="${esc(String(r.owns ?? ''))}"></label>${pick}</span></div>`; };
  return `<div class="sp-roles" data-sp-roles><h3>Roles</h3>${roles.map(row).join('')}`
    + `<div class="sp-add"><input data-slot="input" class="mono" data-sp-newkey data-lead="${esc(sp.lead)}" maxlength="64" spellcheck="false" autocomplete="off" placeholder="worker name, for example docs" aria-label="New worker's name"><button data-slot="button" data-variant="ghost" data-size="sm" data-pj="sprole-add" data-lead="${esc(sp.lead)}">${svg.plus}Add worker</button></div></div>`;
}
