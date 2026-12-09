// One widget per P9 data tile (a section's data[]: Pulse, Due soon, While you were gone, Recurring, ...). The daemon runs
// the tile's script; K9 asks for its answer with p9.mission('data', { id }) every 30 s while the tile is on the board and
// draws the shape (stat, list, table, rings). Everything the script printed is text: it all goes through esc.
import { esc } from '../html.mjs';
import { icon } from '../icons.mjs';
import { foldedInto } from './section.mjs';

export const list = (v) => (Array.isArray(v) ? v : []);
// P9 draws a built-in panel where a section names it: widget (the section is the panel) or widgets (it sits inside one).
export const named = (d, id) => list(d.space).find((s) => s?.widget === id) ?? list(d.space).find((s) => list(s?.widgets).includes(id));
// The panel's one tile, titled by the section that is the panel, else by P9's own name for it.
export const panel = (d, id, label, mark, size) => {
  const s = named(d, id);
  return s ? [{ key: 'p9:' + id, title: (s.widget === id && s.title) || label, mark, size }] : [];
};
const web = (u) => typeof u === 'string' && /^https?:\/\/\S+$/.test(u);
export const EVERY = 30000;

// The daemon's reply -> { shape } | { json } | { why, printed } | { allow, every } | { error } (P9's tileAnswer, same words).
export const answerOf = (r) => !r || typeof r !== 'object' ? { error: 'no answer from P9' }
  : r.status === 200 && r.body && typeof r.body === 'object' ? r.body
    : r.body?.error === 'allow-required' ? { allow: r.body.script ?? 'its script', every: r.body.every }
      : { error: r.body?.detail || r.body?.error || String(r.status) };
export const levelOf = (a) => { const v = a?.shape || a?.json; return v && typeof v === 'object' && ['warn', 'bad'].includes(v.level) ? v.level : ''; };

// A row badge's urgency: the row's own level if its script sends one, else the badge's words (ASAP, overdue, late, failed,
// down = red; due, today, tomorrow, soon, in 0-3 d = amber). Anything else ("every month") stays neutral. Builder 2026-11-29: tint urgent ones.
export const badgeLevel = (x) => (['bad', 'warn'].includes(x?.level) ? x.level
  : /\b(asap|overdue|late|urgent|failed|failing|down|error)\b/i.test(String(x?.badge ?? '')) ? 'bad'
    : /\b(due|today|tomorrow|soon|in [0-3] ?d(ays?)?)\b/i.test(String(x?.badge ?? '')) ? 'warn' : '');
const badge = (x) => { const l = badgeLevel(x); return `<em${l ? ` data-l="${l}"` : ''}>${esc(x.badge)}</em>`; };

const titleHtml = (x) => web(x.link)
  ? `<a class="k9-link" href="${esc(x.link)}" target="_blank" rel="noopener noreferrer">${esc(x.title)}</a>`
  : `<span>${esc(x.title)}</span>`;

export function shapeHtml(a, what = 'tile') {
  if (!a) return '<p class="k9-note">Loading…</p>';
  if (a.allow) return `<p class="k9-note">Runs ${esc(a.allow)} every ${esc(a.every ?? 30)} s while Mission Control shows this ${what}.</p>`
    + '<button type="button" class="k9-action" data-k9="allow" data-k9-allow>Allow</button>';
  if (a.error) return `<p class="k9-note">Could not run it: ${esc(a.error)}</p>`;
  if (a.why) return `<p class="k9-note">This ${what}'s script ${esc(a.why)}${a.printed ? ':' : '.'}</p>${a.printed ? `<pre class="k9-printed">${esc(a.printed)}</pre>` : ''}`;
  const s = a.shape;
  if (!s || typeof s !== 'object') return '<p class="k9-note">Nothing to show yet.</p>';
  if (s.type === 'stat') return `<p class="k9-stat"><b>${esc(s.value)}</b>${s.unit ? `<span>${esc(s.unit)}</span>` : ''}</p>${s.label ? `<p class="k9-note">${esc(s.label)}</p>` : ''}`;
  if (s.type === 'list') {
    const rows = list(s.rows).filter((x) => x && typeof x === 'object');
    return rows.length ? `<ul class="k9-rows">${rows.map((x) => `<li><div>${titleHtml(x)}${x.subtitle ? `<small>${esc(x.subtitle)}</small>` : ''}</div>`
      + `${x.badge !== undefined ? badge(x) : ''}</li>`).join('')}</ul>` : '<p class="k9-note">Nothing listed.</p>';
  }
  if (s.type === 'table') return `<div class="k9-table"><table><thead><tr>${list(s.columns).map((c) => `<th>${esc(c)}</th>`).join('')}</tr></thead>`
    + `<tbody>${list(s.rows).map((row) => `<tr>${list(row).map((c) => `<td>${esc(c)}</td>`).join('')}</tr>`).join('')}</tbody></table></div>`;
  if (s.type === 'rings') return `<div class="k9-rings">${list(s.rings).map((x) => { const p = Math.max(0, Math.min(100, Math.round(Number(x?.percent) || 0)));
    return `<figure><svg viewBox="0 0 36 36" aria-hidden="true"><circle cx="18" cy="18" r="15.9" pathLength="100"/>`
      + `<circle cx="18" cy="18" r="15.9" pathLength="100" stroke-dasharray="${p} 100"/></svg><b>${p}%</b><figcaption>${esc(x?.label)}</figcaption></figure>`; }).join('')}</div>`;
  return '<p class="k9-note">This tile drew a shape K9 does not know yet.</p>';
}

// One instance per item of a section's data[] or cards[] (key kind:id); the first carries the section's text if it folds.
export const heldBy = (d, kind, field, size) => { const seen = new Set(); return list(d.space).filter((s) => s && s.id && !s.widget).flatMap((s) => {
  const into = foldedInto(s, d);
  return list(s[field]).filter((x) => x?.id).map((x) => ({ key: kind + ':' + x.id, id: x.id, title: x.title || s.title || x.id, mark: s.icon, size, tone: 'live',
    ...(into === x.id ? { text: String(s.text) } : {}) })).filter((i) => !seen.has(i.key) && seen.add(i.key)); // one tile per id
}); };
// What a tile is for (its section's sentence) sits behind an (i) on the title, so the board stays calm; the text opens
// over the tile. Builder 2026-11-29: "tuck behind an info button".
export const infoButton = (title) => `<button type="button" class="k9-info" data-k9="about" aria-expanded="false" aria-label="What ${esc(title)} is for" title="What this tile is for">${icon('info')}</button>`;
export const aboutOf = (text) => (text ? `<p class="k9-about" hidden>${esc(text)}</p>` : '');
export const textOf = (inst) => aboutOf(inst.text);

// Minimal view (views.mjs): one line. A button (icon + title) opens the peek; sum is the key number or next item.
// frame: a card's box instead of a summary (the card draws its own one line). K9 adds the level dot where it knows one.
export const minLine = (title, mark, sum = '', frame = false, level = '') => `<div class="k9-min"><button type="button" class="k9-min-open" data-k9="peek" aria-haspopup="dialog" aria-expanded="false" title="Show ${esc(title)}">`
  + `<span class="k9-icon" aria-hidden="true">${esc(mark || String(title).slice(0, 1).toUpperCase())}</span><b>${esc(title)}</b></button>`
  + (frame ? '<div class="k9-cardbox" data-k9-body></div>' : `<span class="k9-min-sum" data-k9-sum>${esc(sum)}</span>`)
  + `<span class="k9-lvl" data-l="${esc(level)}"></span></div>`;

// One short line for a data tile's answer: the number, else how many and the first one, else what went wrong.
export function summaryOf(a) {
  if (!a) return 'Loading…';
  if (a.allow) return 'Needs your OK to run';
  if (a.error) return 'Could not run';
  if (a.why) return 'Its script ' + String(a.why).slice(0, 60);
  const s = a.shape;
  if (!s || typeof s !== 'object') return 'Nothing yet';
  if (s.type === 'stat') return [s.value, s.unit].filter((x) => x !== undefined && x !== '').join(' ') + (s.label ? ' · ' + s.label : '');
  if (s.type === 'list') {
    const rows = list(s.rows).filter((x) => x && typeof x === 'object');
    return rows.length ? `${rows.length} · ${rows[0].title ?? ''}${rows[0].badge !== undefined ? ' (' + rows[0].badge + ')' : ''}` : 'Nothing listed';
  }
  if (s.type === 'table') { const n = list(s.rows).length; return `${n} ${n === 1 ? 'row' : 'rows'}`; }
  if (s.type === 'rings') {
    const top = list(s.rings).filter((x) => Number.isFinite(Number(x?.percent))).sort((x, y) => y.percent - x.percent)[0];
    return top ? `${top.label ?? ''} ${Math.round(top.percent)}%`.trim() : 'No rings';
  }
  return 'Open to see it';
}

export const head = (title, mark, about) => `<header class="k9-head"><span class="k9-icon" aria-hidden="true">${esc(mark || String(title).slice(0, 1).toUpperCase())}</span>`
  + `<h2>${esc(title)}</h2>${about ? infoButton(title) : ''}<span class="k9-lvl" data-l=""></span></header>`;

// Whether el can be seen: the window is showing and nothing above it is hidden (P9 hides a pane that is not in front
// with visibility: hidden, which el inherits; a pane set to display: none leaves el no boxes at all).
export const onScreen = (el) => !globalThis.document?.hidden && (typeof globalThis.getComputedStyle !== 'function' || getComputedStyle(el).visibility !== 'hidden')
  && (typeof el.getClientRects !== 'function' || el.getClientRects().length > 0);
// Ask, draw, and ask again every 30 s while el is on the page. While it can't be seen (Chat in front, the window hidden),
// nothing is asked: P9 runs a feeder script whose answer has aged out, so a hidden board must not keep it busy.
// Returns a stop function.
export function poll(el, ask, draw, every = EVERY) {
  let stopped = false, t = 0;
  const tick = async () => {
    if (stopped || !el.isConnected) return;
    if (!onScreen(el)) { t = setTimeout(tick, Math.min(every, 2000)); return; }
    let a;
    try { a = answerOf(await ask()); } catch { a = { error: 'P9 did not answer' }; }
    if (stopped) return;
    draw(a);
    t = setTimeout(tick, every);
  };
  tick();
  return () => { stopped = true; clearTimeout(t); };
}

export default {
  type: 'data',
  label: 'Data tile',
  instances: (d) => heldBy(d, 'data', 'data', { w: 4, h: 4 }),
  render: (inst, d, view) => (view === 'min' ? minLine(inst.title, inst.mark, 'Loading…')
    : head(inst.title, inst.mark, inst.text) + textOf(inst) + '<div class="k9-body" data-k9-body><p class="k9-note">Loading…</p></div>'),
  mount(el, inst, { bridge, onLevel }) {
    const body = el.querySelector('[data-k9-body]'), sum = el.querySelector('[data-k9-sum]'), lvl = el.querySelector('.k9-lvl');
    let last = '';
    const draw = (a) => {
      const html = body ? shapeHtml(a) : summaryOf(a);
      if (html !== last) { last = html; if (body) body.innerHTML = html; else if (sum) sum.textContent = html; }
      const l = levelOf(a); // the dot has words for screen readers: colour alone says nothing
      lvl.dataset.l = l; lvl.setAttribute('role', l ? 'img' : 'none'); lvl.setAttribute('aria-label', l === 'bad' ? 'Needs a look now' : l === 'warn' ? 'Worth a look' : '');
      if (!a.error) onLevel?.(l); // the board moves red and amber tiles up (a failed ask keeps the last level)
    };
    const ask = () => bridge.mission('data', { id: inst.id });
    let stop = poll(el, ask, draw), gone = false;
    const onAllow = async (e) => {
      if (!e.target.closest?.('[data-k9="allow"]')) return;
      e.stopPropagation();
      const r = await Promise.resolve().then(() => bridge.mission('dataAllow', { id: inst.id })).catch(() => null);
      if (gone) return;
      if (r?.status === 200) { stop(); stop = poll(el, ask, draw); } else draw(answerOf(r));
    };
    el.addEventListener('click', onAllow); // el is the tile's box, which outlives a repaint: the listener goes with this mount
    return () => { gone = true; stop(); el.removeEventListener('click', onAllow); };
  },
};
