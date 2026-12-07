// P9's "Waiting on you" panel, by project (design round 5a, builder 2026-11-30; mockup dev/mock-items.html, style B).
// One row per project: how many wait and how old the oldest is, "N to decide" when items are past the limit (decide
// after N days, set in this tile's menu). A row opens the side panel: every item of that project with an answer box,
// past-limit ones first with Hand to Claude / Park 2 weeks / Drop. Save sends each answer or decision through P9's own
// mission('answer', { name, hash, answer }) and, if asked, starts one Claude chat for the project (omakase.mjs askAgent).
// Everything from P9 goes through esc. The grouping and the answer text are in waiting-items.mjs (pure, unit tested).
// Your record (phase 8): where the space has the record data tile, a button opens the same side panel with how fast
// waiting items get answered, read with mission('data', { id: RECORD_TILE }) like any data tile (Allow first).
import { esc } from '../html.mjs';
import { icon } from '../icons.mjs';
import { answerOf, head, list, minLine, panel } from './data.mjs';
import { askAgent } from '../omakase.mjs';
import {
  WAIT_LIMIT, WAIT_SORT, SORTS, LIMIT_DEFAULT, ANSWER_MAX, DECISIONS, groupWaiting, titleOf, oneLine, decisionText, claudePrompt, chatTitleFor,
  RECORD_TILE, recordOf, recordSummary, SWEEP_BUTTON, nextSweep, sweepWhen, choicesOf, choiceAnswer, sideInset,
} from '../waiting-items.mjs';

const limitOf = (d) => d?.[WAIT_LIMIT] ?? LIMIT_DEFAULT;
const sortOf = (d) => (SORTS.includes(d?.[WAIT_SORT]) ? d[WAIT_SORT] : SORTS[0]);
// Oldest / Newest first (phase 11): one setting for the tile's rows and the panel's cards, kept per space by k9.mjs.
const sortHtml = (d) => `<div class="k9-wait-sort" role="group" aria-label="Order">${SORTS.map((s) => `<button type="button" class="k9-action" data-k9w="sort" data-s="${s}" aria-pressed="${sortOf(d) === s}">${s === 'oldest' ? 'Oldest' : 'Newest'} first</button>`).join('')}</div>`;
// The title opens every waiting card (phase 11, builder: "regardless of minimal, reg, and expanded").
const ALL_ATTRS = 'data-k9w="all" aria-haspopup="dialog" aria-expanded="false" title="Show every waiting card"';
const queueOf = (d) => list(d?.queue).filter((x) => x && typeof x === 'object');
const plural = (n, one, many = one + 's') => `${n} ${n === 1 ? one : many}`;
// Your record shows only where the space has the record data tile (its script makes the numbers).
const hasRecord = (d) => list(d?.space).some((s) => list(s?.data).some((x) => x?.id === RECORD_TILE));
// Leave them for the sweep shows only where the space has the sweep's button (the 2-hourly sweep runs on that machine).
// P9's overview moves a section's buttons into scripts (each with its section), so look there, and in the space too.
const hasSweep = (d) => list(d?.scripts).some((x) => x?.id === SWEEP_BUTTON && !x.hidden) || list(d?.space).some((s) => list(s?.buttons).some((x) => x?.id === SWEEP_BUTTON));
const sweepAt = (now) => sweepWhen(nextSweep(now), now);

// The rows (also redrawn by mount after a save).
export function rowsHtml(d, view, today = Date.now()) {
  const limit = limitOf(d), ps = groupWaiting(queueOf(d), limit, today, sortOf(d));
  // Your record sits on the foot line, so it costs the tile no extra row.
  const rec = hasRecord(d) ? '<button type="button" class="k9-action k9-wait-rec" data-k9w="record" aria-haspopup="dialog" aria-expanded="false">Your record</button>' : '';
  if (!ps.length) return `<div class="k9-wait-foot"><p class="k9-note">Nothing in P9's waiting folder.</p>${rec}</div>`;
  const past = ps.filter((p) => p.due).length, newest = sortOf(d) === 'newest';
  // Every project, in a list that scrolls when the tile is short (phase 11: no "Expanded view shows all").
  return (ps.length > 1 ? sortHtml(d) : '')
    + `<ul class="k9-rows k9-wait-rows">${ps.map((p) => `<li><button type="button" class="k9-wrow" data-k9w="open" data-p="${esc(p.name)}" aria-haspopup="dialog">`
      + `<span class="k9-wrow-t"><span>${esc(p.name)}</span><small>${p.count} waiting · ${newest && p.count > 1 ? `newest ${p.newest} d · ` : ''}<span${p.oldest >= limit ? ' class="k9-old"' : ''}>oldest ${p.oldest} d</span></small></span>`
      + `${p.due ? `<em data-l="bad">${p.due} to decide</em>` : ''}</button></li>`).join('')}</ul>`
    + `<div class="k9-wait-foot"><p class="k9-note">Decide after ${limit} days · ${plural(past, 'project')} past it</p>${rec}</div>`;
}

export default {
  type: 'waiting',
  label: 'Waiting on you',
  instances: (d) => panel(d, 'waiting', 'Waiting on you', '!', list(d.queue).length ? { w: 4, h: 4 } : { w: 4, h: 2 }), // empty: one short tile
  render(inst, d, view) {
    const q = queueOf(d);
    if (view === 'min') {
      if (!q.length) return minLine(inst.title, inst.mark, 'Nothing waiting');
      const ps = groupWaiting(q, limitOf(d), Date.now(), sortOf(d)), due = ps.reduce((n, p) => n + p.due, 0);
      // Its line opens every card in the side panel, not the pop-up other Minimal tiles open.
      return minLine(inst.title, inst.mark, `${q.length} · ${plural(ps.length, 'project')}${due ? ` · ${due} to decide` : ` · ${titleOf(ps[0].items[0])}`}`, false, due ? 'bad' : '')
        .replace(/data-k9="peek" aria-haspopup="dialog" aria-expanded="false" title="[^"]*"/, ALL_ATTRS);
    }
    const top = q.length ? head(inst.title, inst.mark).replace(/<h2>(.*?)<\/h2>/, `<h2><button type="button" class="k9-wait-all" ${ALL_ATTRS}>$1</button></h2>`) : head(inst.title, inst.mark);
    return top + (q.length ? `<p class="k9-stat"><b>${q.length}</b><span>${q.length === 1 ? 'item' : 'items'}</span></p>` : '')
      + `<div class="k9-wait-list">${rowsHtml(d, view)}</div><p class="k9-note k9-wait-msg" role="status" aria-live="polite"></p>`;
  },
  mount: mountWaiting,
};

let panels = 0;
// Typed answers and pressed decisions by file name, kept across a repaint of the tile (Refresh, a view change, a new
// limit) until they are saved. In memory only: a reload starts clean. Keyed by file name alone: P9 shows one space at a
// time and a file name is unique in its _waiting folder, so two spaces would only share text for two same-named files.
const answers = new Map(), decided = new Map(), chosen = new Map(); // chosen: a pressed choice's number
// The question itself (A07): its Q. line on show, the whole file (escaped, as text) behind a fold, so an answer is never
// written to a title alone.
const askOf = (it, id) => {
  const lines = String(it?.content ?? '').split('\n'), q = lines.map((l) => l.trim()).find((l) => /^(\*\*)?Q\.(\*\*)?\s/.test(l));
  const rest = lines.slice(lines.findIndex((l) => l.trim()) + 1).join('\n').trim();
  return (q ? `<p class="k9-q-ask" id="${id}-q">${esc(q.replace(/^(\*\*)?Q\.(\*\*)?\s*/, ''))}</p>` : '')
    + (rest ? `<details class="k9-q-body"><summary>The whole question</summary><pre>${esc(rest)}</pre></details>` : '');
};
// ctx: { bridge, data, host (where the side panel goes: K9's root, for its tokens), openChat?, view }
function mountWaiting(box, inst, ctx) {
  const d = ctx.data, bridge = ctx.bridge, host = ctx.host ?? box.ownerDocument.body;
  if (!d) return () => {};
  const pid = 'k9-side-' + (++panels);
  const state = new Map(); // by file name: { kind: 'saved'|'conflict'|'error', why? }
  let side = null, cur = null, snap = null, at = 0, busy = false, veil = null; // veil: dims the board, a press on it closes the panel
  let rec = false, recAsk = 0; // rec: the panel shows Your record (no project); recAsk drops a late answer after a close
  let all = false; // all: the panel shows every project's cards (the title opened it, phase 11); cur is null then
  const today = () => Date.now();
  const groups = () => groupWaiting(queueOf(d), limitOf(d), today(), sortOf(d));
  // Every project as one snap: its items in the groups' order, each knowing its project.
  const allSnap = (ps) => {
    const items = ps.flatMap((p) => p.items.map((it) => ({ ...it, proj: p.name })));
    return { name: null, groups: ps, items, count: items.length, oldest: Math.max(0, ...items.map((it) => it.age)) };
  };
  const msg = (html) => { const m = box.querySelector('.k9-wait-msg'); if (m) m.innerHTML = html; };
  // Which row (or the title, or Your record) the open panel belongs to; a redraw makes the buttons anew, so it marks them again.
  const markOpen = () => {
    for (const b of box.querySelectorAll('[data-k9w="open"]')) b.setAttribute('aria-expanded', String(!!side && !all && b.dataset.p === cur));
    box.querySelector('[data-k9w="all"]')?.setAttribute('aria-expanded', String(!!side && all));
    box.querySelector('[data-k9w="record"]')?.setAttribute('aria-expanded', String(!!side && rec));
  };
  const redrawRows = () => {
    const l = box.querySelector('.k9-wait-list'); if (l) l.innerHTML = rowsHtml(d, ctx.view);
    const t = box.querySelector('.k9-wait-all'); if (t && !queueOf(d).length) t.replaceWith(...t.childNodes); // nothing left to show: the title is text again
    markOpen();
  };
  const rowOf = (name) => [...box.querySelectorAll('[data-k9w="open"]')].find((b) => b.dataset.p === name);

  const card = (it, i) => {
    const s = state.get(it.name), dec = decided.get(it.name), t = titleOf(it), id = `${pid}-a${i}`;
    const top = `<div class="k9-q-h"><b id="${id}-t">${esc(t)}</b><small${it.due ? ' class="k9-old"' : ''}>${it.age} d</small></div>`
      + `<p class="k9-q-file">${esc(it.name)} · ${it.written ? 'written ' + esc(it.written) : `changed ${it.age} d ago`}</p>`;
    if (s?.kind === 'saved') return `<div class="k9-q is-saved" data-q="${esc(it.name)}">${top}<p class="k9-q-st">${icon('check')}Saved${s.why ? ': ' + esc(s.why) : ''}</p></div>`;
    const note = s?.kind === 'conflict' ? '<p class="k9-q-st is-bad" role="alert">Changed on disk since it was shown. Close this panel: the board reads it again within half a minute. Then answer again.</p>'
      : s?.kind === 'error' ? `<p class="k9-q-st is-bad" role="alert">${esc(s.why)}</p>` : '';
    if (it.answerable === false) return `<div class="k9-q" data-q="${esc(it.name)}">${top}${askOf(it, id)}<p class="k9-note">This file has no empty A. line, so it can't be answered here. Open it in P9.</p></div>`;
    // Its choices: Yes / No, or the numbered options, the agent's pick marked but never
    // pressed for you. A pressed choice is the answer; typed words in "Something else" go instead of it.
    const c = choicesOf(it.content), got = dec ? undefined : chosen.get(it.name), n = esc(it.name); // a decision wins at save, so its card shows no choice
    const pickTag = '<small class="k9-pick">the agent\'s pick</small>';
    const choices = c.options.length ? `<div class="k9-q-opts${c.yesNo ? ' is-yn' : ''}" role="group" aria-label="${c.yesNo ? 'Yes or no' : 'Pick one'}: ${esc(t)}">`
      + c.options.map((o) => `<button type="button" class="k9-action k9-opt${o.n === c.pick ? ' is-pick' : ''}" data-k9w="opt" data-c="${o.n}" data-n="${n}" aria-pressed="${got === o.n}"${dec ? ' disabled' : ''}>`
        + (c.yesNo ? `<span>${o.text === 'yes' ? 'Yes' : 'No'}</span>` : `<b>${o.n}.</b><span>${esc(o.text)}</span>`) + (o.n === c.pick ? pickTag : '') + '</button>').join('')
      + '</div>' + (c.pick !== null && c.pickText && !/^\d{1,2}\.?$/.test(c.pickText) ? `<p class="k9-q-why">The agent's pick: ${esc(c.pickText)}</p>` : '') : '';
    const hint = c.options.length ? 'Something else… (sent instead of the choice)' : it.due ? 'Your answer (or decide below)' : 'Your answer (leave empty to skip)';
    return `<div class="k9-q${it.due ? ' is-due' : ''}${dec ? ' is-decided' : ''}${got ? ' is-chosen' : ''}" data-q="${n}">${top}${askOf(it, id)}${choices}`
      + `<textarea class="k9-q-ans" data-k9w="ans" data-n="${n}" aria-labelledby="${id}-t" aria-describedby="${id}-q" placeholder="${hint}"${dec ? ' disabled' : ''}>${esc(answers.get(it.name) ?? '')}</textarea>`
      + (it.due ? `<div class="k9-q-dec" role="group" aria-label="Or decide: ${esc(t)}"><span class="k9-or">or</span>${DECISIONS.map(([k, l]) => `<button type="button" class="k9-action" data-k9w="dec" data-d="${k}" data-n="${esc(it.name)}" aria-pressed="${dec === k}">${l}</button>`).join('')}</div>` : '')
      + note + '</div>';
  };
  // The items the old-item rule covers: a project's panel, all of them; the panel with every project, only the projects
  // the builder answered or decided something in (an untouched project waits, as it would on the tile).
  const ruled = () => {
    const items = snap?.items ?? [];
    if (!all) return items;
    const hit = new Set(items.filter((it) => state.get(it.name) || decided.get(it.name) || answerFor(it)).map((it) => it.proj));
    return items.filter((it) => hit.has(it.proj));
  };
  // Past-limit items an answer or a decision is still missing from (the ones that can be saved).
  const missing = () => ruled().filter((it) => it.due && it.answerable !== false && !state.get(it.name)
    && !decided.get(it.name) && !answerFor(it));
  // What an item sends without a decision: its typed words, else its pressed choice (yes / no, or the option's number).
  function answerFor(it) { return oneLine(answers.get(it.name)) || (chosen.has(it.name) ? choiceAnswer(choicesOf(it.content), chosen.get(it.name)) : ''); }
  const left = () => {
    const el = side?.querySelector('.k9-side-left'); if (!el) return;
    const n = missing().length, due = ruled().some((it) => it.due);
    const todo = (snap?.items ?? []).filter((it) => it.answerable !== false && !['saved', 'conflict'].includes(state.get(it.name)?.kind));
    const nd = todo.filter((it) => decided.get(it.name)).length, na = todo.filter((it) => !decided.get(it.name) && answerFor(it)).length;
    const what = na + nd ? `Save sends ${[na && plural(na, 'answer'), nd && plural(nd, 'decision')].filter(Boolean).join(' and ')}`
      + (side.querySelector('[data-k9w="send"]')?.checked ? ', then starts 1 Claude chat'
        : side.querySelector('[data-k9w="sweep"]')?.checked ? `; the next sweep runs at ${sweepAt(today())}` : '') : '';
    el.textContent = n ? `${plural(n, 'old item')} still need${n === 1 ? 's' : ''} a decision` : [due && 'Every old item has an answer or a decision.', what].filter(Boolean).join(' ');
  };
  const draw = (focus) => {
    const ps = groups(), i = ps.findIndex((p) => p.name === cur), limit = limitOf(d);
    const send = side.querySelector('[data-k9w="send"]')?.checked ?? true, sweep = hasSweep(d);
    const closeBtn = `<button type="button" class="k9-iconbtn" data-k9w="close" aria-label="Close (Esc)" title="Close (Esc)">${icon('x')}</button>`;
    const sorter = snap.items.length > 1 ? sortHtml(d) : '';
    let top, body;
    if (all) { // every project: a heading each, its cards in the chosen order; no previous / next
      top = `<div class="k9-side-nav"><span>Waiting on you · every project</span><span class="k9-side-navb">${closeBtn}</span></div>`
        + `<h2 id="${pid}-title" class="k9-side-title">Every waiting card</h2>`
        + `<p class="k9-side-from">${snap.count} waiting in ${plural(snap.groups.length, 'project')} · oldest ${snap.oldest} d</p>${sorter}`;
      body = snap.groups.map((p) => {
        const its = snap.items.filter((it) => it.proj === p.name), old = its.filter((it) => it.due).length;
        return `<section class="k9-side-proj" aria-label="${esc(p.name)}"><h3 class="k9-side-h">${esc(p.name)} <small>${p.count} waiting${p.fromFile ? ' · project from the file name' : ''}</small></h3>`
          + (old ? `<p class="k9-side-old">${plural(old, 'card')} older than ${limit} days: answer anything here and each one needs a decision.</p>` : '')
          + its.map((it) => card(it, snap.items.indexOf(it))).join('') + '</section>';
      }).join('');
    } else {
      const due = snap.items.filter((it) => it.due), fresh = snap.items.filter((it) => !it.due);
      top = `<div class="k9-side-nav"><span>Waiting on you · ${i >= 0 ? `project ${i + 1} of ${ps.length}` : 'saved'}</span><span class="k9-side-navb">`
        + `<button type="button" class="k9-iconbtn" data-k9w="prev" aria-label="Previous project (Up arrow)" title="Previous project">${icon('up')}</button>`
        + `<button type="button" class="k9-iconbtn" data-k9w="next" aria-label="Next project (Down arrow)" title="Next project">${icon('down')}</button>${closeBtn}</span></div>`
        + `<h2 id="${pid}-title" class="k9-side-title">${esc(cur)}</h2>`
        + `<p class="k9-side-from">${snap.count} waiting · oldest ${snap.oldest} d${snap.fromFile ? ' · project from the file name' : ''}</p>${sorter}`;
      body = (due.length ? `<h3 class="k9-side-h is-old">Older than ${limit} days: decide each one</h3>${due.map((it) => card(it, snap.items.indexOf(it))).join('')}` : '')
        + (fresh.length ? `<h3 class="k9-side-h">Newer</h3>${fresh.map((it) => card(it, snap.items.indexOf(it))).join('')}` : '');
    }
    side.innerHTML = top + body
      + `<fieldset class="k9-side-via"><legend>When I save</legend><label><input type="${sweep ? `radio" name="${pid}-via` : 'checkbox'}" data-k9w="send"${send ? ' checked' : ''}><span>Send to Claude now`
      + `<small>${all ? 'one Claude chat' : `one Claude chat for ${esc(cur)}`} with every answer and decision saved</small></span></label>`
      + (sweep ? `<label><input type="radio" name="${pid}-via" data-k9w="sweep"${send ? '' : ' checked'}><span>Leave them for the sweep`
        + '<small>every 2 hours a Claude run carries out plain answers; anything big (delete, publish, pay...) stays for you</small></span></label>' : '')
      + '</fieldset>'
      + `<div class="k9-side-save"><button type="button" class="k9-action is-primary" data-k9w="save"${busy ? ' disabled' : ''}>${busy ? 'Saving…' : 'Save'}</button><span class="k9-side-left" role="status" aria-live="polite"></span></div>`
      + '<p class="k9-err k9-side-err" role="alert"></p>';
    left();
    // A phone opens the keyboard (and may zoom in on a box with small text) when a box gets focus: there the panel itself takes it, the boxes wait for a tap.
    const touch = globalThis.matchMedia?.('(pointer: coarse)').matches;
    if (focus) ((typeof focus === 'string' && side.querySelector(focus)) || (touch ? side : side.querySelector('[data-k9w="opt"]:not(:disabled), textarea:not(:disabled), [data-k9w="save"]')))?.focus({ preventScroll: touch });
  };
  const show = (name, focus = true) => {
    if (busy) return; // a save names its project: nothing moves until it is done
    const p = groups().find((x) => x.name === name);
    if (!p) return close();
    cur = name; snap = p; at = groups().indexOf(p); rec = false; all = false;
    openSide(name);
    draw(focus);
  };
  const showAll = (focus = true) => {
    if (busy) return;
    const ps = groups();
    if (!ps.length) return close();
    cur = null; snap = allSnap(ps); rec = false; all = true;
    openSide(null);
    draw(focus);
  };
  // A new order (from the tile or the panel): kept per space, the rows and an open panel follow it.
  const setSort = (s) => {
    if (busy || !SORTS.includes(s) || s === sortOf(d)) return;
    d[WAIT_SORT] = s; ctx.keepSort?.(s);
    redrawRows(); // it makes the tile's sort buttons anew, so the pressed one gets focus back
    if (!side) return void box.querySelector(`[data-k9w="sort"][data-s="${s}"]`)?.focus();
    if (rec) return;
    const ps = groups();
    if (all) snap = allSnap(ps); else snap = ps.find((p) => p.name === cur) ?? snap;
    draw(`[data-k9w="sort"][data-s="${s}"]`);
  };
  // Fit the panel and its veil to the nearest box around the board that clips (P9's Bento pane), not the window.
  // A clipping box shorter than half the window (a small wrapper) is passed over; the walk stops below html and body.
  const fitSide = () => {
    if (!side) return;
    const doc = box.ownerDocument, win = doc.defaultView, root = doc.documentElement, winH = win.innerHeight;
    let clip = null;
    for (let el = host; el && el !== root && el !== doc.body; el = el.parentElement) {
      if (win.getComputedStyle(el).overflow === 'visible') continue;
      const r = el.getBoundingClientRect();
      if (r.height >= winH / 2) { clip = r; break; }
    }
    const ins = sideInset(clip, winH);
    for (const e of [side, veil]) { e.style.top = ins.top + 'px'; e.style.bottom = ins.bottom + 'px'; }
  };
  const openSide = (name) => {
    if (!side) {
      side = box.ownerDocument.createElement('aside');
      side.className = 'k9-side'; side.id = pid; side.tabIndex = -1; document.documentElement.classList.add('k9-side-open'); // a click on its text keeps the keys (Up, Down, Esc) here
      side.setAttribute('role', 'dialog'); side.setAttribute('aria-modal', 'true'); side.setAttribute('aria-labelledby', pid + '-title');
      side.addEventListener('click', onPanelClick); side.addEventListener('input', onInput); side.addEventListener('keydown', onKey);
      veil = box.ownerDocument.createElement('div'); veil.className = 'k9-side-veil';
      veil.addEventListener('click', () => { if (!busy) close(); });
      host.append(veil, side);
      fitSide(); box.ownerDocument.defaultView.addEventListener('resize', fitSide); // a resized or turned window fits it again
    }
    markOpen();
  };
  // Your record (phase 8, mockup dev/mock-items.html record()): the record tile's numbers, with this space's limit.
  const bar = (parts) => `<div class="k9-rec-bar" aria-hidden="true">${parts.map(([n, c]) => (n ? `<i class="${c}" style="flex:${n}"></i>` : '')).join('')}</div>`;
  const drawRecord = (a) => {
    const r = a && recordOf(a), limit = limitOf(d);
    let body;
    if (!a) body = '<p class="k9-note">Loading…</p>';
    else if (a.allow) body = `<p class="k9-note">P9 runs ${esc(a.allow)} for these numbers once you allow it.</p><button type="button" class="k9-action" data-k9w="rallow">Allow</button>`;
    else if (!r) body = `<p class="k9-note">Could not read the record${a.error || a.why ? `: ${esc(a.error || a.why)}` : ''}.</p>`;
    else {
      const s = recordSummary(r, limit);
      body = `<p>${esc(s.answered)}</p>${r.answered ? bar([[s.bars.answered[0], 'is-fast'], [s.bars.answered[1], 'is-mid'], [s.bars.answered[2], 'is-slow']]) : ''}`
        + `<p>${esc(s.open)}</p>${r.open.length ? bar([[s.bars.open[0], 'is-mid'], [s.bars.open[1], 'is-slow']]) : ''}`
        + (s.unknown ? `<p class="k9-note">${esc(s.unknown)}</p>` : '');
    }
    side.innerHTML = '<div class="k9-side-nav"><span>Waiting on you · your record</span><span class="k9-side-navb">'
      + `<button type="button" class="k9-iconbtn" data-k9w="close" aria-label="Close (Esc)" title="Close (Esc)">${icon('x')}</button></span></div>`
      + `<h2 id="${pid}-title" class="k9-side-title">How waiting items go</h2>`
      + '<p class="k9-side-from">Answered items from the waiting archive and git; open ones by their Written date.</p>'
      + `<div class="k9-rec" aria-live="polite">${body}</div>`;
  };
  const showRecord = async () => {
    if (busy) return;
    cur = null; snap = null; rec = true; all = false; openSide(null);
    drawRecord(null); side.focus({ preventScroll: true });
    const ask = ++recAsk;
    const r = await Promise.resolve().then(() => bridge.mission('data', { id: RECORD_TILE })).catch(() => null);
    if (side && rec && ask === recAsk) drawRecord(answerOf(r));
  };
  const allowRecord = async () => {
    const r = await Promise.resolve().then(() => bridge.mission('dataAllow', { id: RECORD_TILE })).catch(() => null);
    if (!side || !rec) return;
    if (r?.status === 200) return showRecord();
    drawRecord(answerOf(r));
  };
  const close = (back = true) => {
    const was = cur, wasRec = rec, wasAll = all; rec = false; all = false;
    document.documentElement.classList.remove('k9-side-open');
    box.ownerDocument.defaultView.removeEventListener('resize', fitSide);
    side?.remove(); veil?.remove(); side = null; veil = null; cur = null; snap = null;
    for (const b of box.querySelectorAll('[data-k9w="open"], [data-k9w="record"], [data-k9w="all"]')) b.setAttribute('aria-expanded', 'false');
    if (back) ((wasRec ? box.querySelector('[data-k9w="record"]') : null) ?? (wasAll ? box.querySelector('[data-k9w="all"]') : null) ?? rowOf(was) ?? box.querySelector('[data-k9w="open"]') ?? box.closest('.grid-stack-item')?.querySelector('[data-k9="menu"]'))?.focus();
  };
  const step = (dir) => {
    if (busy || rec || all) return;
    const ps = groups(); if (!ps.length) return close();
    const i = ps.findIndex((p) => p.name === cur), from = i >= 0 ? i : at - (dir > 0 ? 1 : 0);
    show(ps[(from + dir + ps.length * 2) % ps.length].name);
  };

  // A saved choice says what it was ("2. Drop it"); typed words are not repeated.
  const savedWhy = (it, answer) => {
    if (oneLine(answers.get(it.name)) || !chosen.has(it.name)) return '';
    const c = choicesOf(it.content), o = c.options.find((x) => x.n === chosen.get(it.name));
    return !o ? answer : c.yesNo ? (o.text === 'yes' ? 'Yes' : 'No') : o.n + '. ' + o.text;
  };
  async function save() {
    if (busy || !snap) return;
    const err = side.querySelector('.k9-side-err'); err.textContent = '';
    const open = snap.items.filter((it) => it.answerable !== false && !['saved', 'conflict'].includes(state.get(it.name)?.kind));
    const miss = missing();
    if (miss.length) {
      err.textContent = `${plural(miss.length, 'old item')} still need${miss.length === 1 ? 's' : ''} a decision: answer it, hand it to Claude, park it or drop it.`;
      return side.querySelector(`[data-q="${CSS.escape(miss[0].name)}"] textarea`)?.focus();
    }
    const out = open.map((it) => ({ it, answer: decided.get(it.name) ? decisionText(decided.get(it.name), today()) : answerFor(it) })).filter((x) => x.answer);
    if (!out.length) { err.textContent = 'Choose or write at least one answer first.'; return side.querySelector('textarea:not(:disabled)')?.focus(); }
    const long = out.find((x) => x.answer.length > ANSWER_MAX);
    if (long) { err.textContent = `That answer is too long: keep it under ${ANSWER_MAX} characters.`; return side.querySelector(`[data-q="${CSS.escape(long.it.name)}"] textarea`)?.focus(); }
    // The choice for after the save is read now: Esc during the save closes the panel and its radio buttons with it.
    const project = cur, send = !!side.querySelector('[data-k9w="send"]')?.checked, sweep = !!side.querySelector('[data-k9w="sweep"]')?.checked;
    busy = true; box.dataset.k9Busy = '1'; draw(false); side.focus({ preventScroll: true }); // the redraw dropped focus: keep Tab and Esc in the panel
    const saved = [];
    for (const { it, answer } of out) { // one at a time: a refusal on one never stops the others
      const r = await Promise.resolve().then(() => bridge.mission('answer', { name: it.name, hash: it.hash, answer })).catch(() => null);
      if (r?.status === 200) { state.set(it.name, { kind: 'saved', why: decided.get(it.name) ? answer.replace(/^Decision: /, '') : savedWhy(it, answer) }); saved.push(it.name); answers.delete(it.name); decided.delete(it.name); chosen.delete(it.name); }
      else if (r?.status === 409) state.set(it.name, { kind: 'conflict' });
      else state.set(it.name, { kind: 'error', why: `Not saved (${r?.body?.error || r?.status || 'no answer from P9'}).` });
    }
    // Answered items leave P9's queue; the tile drops them now (the board's next read of the overview agrees).
    if (saved.length) { const gone = new Set(saved); d.queue = queueOf(d).filter((q) => !gone.has(q.name)); redrawRows(); }
    let chatLine = '';
    if (saved.length && send) { // askAgent's default: P9's first agent (Claude Code in P9's list)
      const { how, chat } = await askAgent(bridge, claudePrompt(project, saved), { title: chatTitleFor(project) });
      chatLine = how === 'sent' ? ' · started a Claude chat' + (ctx.openChat ? `<button type="button" class="k9-action" data-k9w="chat" data-id="${esc(chat)}">${icon('out')}Open the chat</button>` : '')
        : ' · P9 could not start the Claude chat; the answers are saved';
    } else if (saved.length && sweep) chatLine = ` · the next sweep runs at ${sweepAt(today())}`;
    busy = false; delete box.dataset.k9Busy;
    const failed = out.length - saved.length;
    if (saved.length) msg(`Saved ${plural(saved.length, 'answer')}${project == null ? '' : ` for ${esc(project)}`}${chatLine}.`);
    if (!side) return;
    if (!failed) return close();
    draw(false);
    side.querySelector('.k9-side-err').textContent = `${saved.length ? `Saved ${saved.length}; ` : ''}${plural(failed, 'item')} not saved.`;
    (side.querySelector('.k9-q-st.is-bad')?.closest('.k9-q')?.querySelector('textarea, button') ?? side).focus();
  }

  function onPanelClick(e) {
    const b = e.target.closest('[data-k9w]');
    if (!b || b.disabled) return;
    const a = b.dataset.k9w;
    if (a === 'close') return close();
    if (busy) return;
    if (a === 'prev' || a === 'next') return step(a === 'next' ? 1 : -1);
    if (a === 'save') return void save();
    if (a === 'rallow') return void allowRecord();
    if (a === 'sort') return setSort(b.dataset.s);
    if (a === 'dec') {
      const n = b.dataset.n; if (decided.get(n) === b.dataset.d) decided.delete(n); else decided.set(n, b.dataset.d);
      return draw(`[data-k9w="dec"][data-d="${b.dataset.d}"][data-n="${CSS.escape(n)}"]`);
    }
    if (a === 'opt') { // press a choice: it is the answer, the typed words go; press it again: nothing chosen
      const n = b.dataset.n, v = Number(b.dataset.c);
      if (chosen.get(n) === v) chosen.delete(n); else { chosen.set(n, v); answers.delete(n); }
      return draw(`[data-k9w="opt"][data-c="${v}"][data-n="${CSS.escape(n)}"]`);
    }
  }
  function onInput(e) {
    const t = e.target;
    if (t.dataset?.k9w === 'ans') {
      answers.set(t.dataset.n, t.value);
      if (oneLine(t.value) && chosen.delete(t.dataset.n)) { // typing replaces the choice: unpress it in place (a redraw would move the caret)
        const q = t.closest('.k9-q'); q?.classList.remove('is-chosen');
        for (const o of q?.querySelectorAll('[data-k9w="opt"]') ?? []) o.setAttribute('aria-pressed', 'false');
      }
    }
    left();
  }
  function onKey(e) {
    if (e.key === 'Escape') { e.stopPropagation(); e.preventDefault(); return close(); }
    if (e.key === 'Tab') { // the panel keeps focus while it shows (it covers the board's right side)
      const tabbable = [...side.querySelectorAll('button:not(:disabled), textarea:not(:disabled), input:not(:disabled)')];
      const first = tabbable[0], last = tabbable[tabbable.length - 1];
      if (e.shiftKey && (document.activeElement === first || document.activeElement === side)) { e.preventDefault(); last?.focus(); }
      else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first?.focus(); }
      return;
    }
    if (e.target.matches('textarea, input')) return;
    if (all || rec) return; // a long list: the arrows scroll it
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); step(e.key === 'ArrowDown' ? 1 : -1); }
  }
  const onBox = (e) => {
    // Anywhere on the Minimal line opens every card, as other Minimal lines open their pop-up (not in Edit layout: a drag).
    const b = e.target.closest('[data-k9w]') ?? (box.closest('.k9-editing') ? null : e.target.closest('.k9-min')?.querySelector('[data-k9w="all"]'));
    if (!b || !box.contains(b)) return;
    if (b.dataset.k9w === 'open') return show(b.dataset.p);
    if (b.dataset.k9w === 'all') return box.closest('.k9-editing') ? undefined : showAll(); // Edit layout: the title is the drag handle
    if (b.dataset.k9w === 'sort') return setSort(b.dataset.s);
    if (b.dataset.k9w === 'record') return void showRecord();
    if (b.dataset.k9w === 'chat' && ctx.openChat) return void Promise.resolve().then(() => ctx.openChat(b.dataset.id)).catch(() => msg('P9 could not open the chat. It is in your chat list.'));
  };
  box.addEventListener('click', onBox);
  return () => { box.removeEventListener('click', onBox); close(false); };
}
