// What stays in view above a chat's composer (AR1, AR2): the agent's latest plan, then the cards it pinned with the P9
// MCP server's pin_card (threat model row 42, apps/server/artifacts.mjs). A card's text goes only through mdOf, which is
// md() (helpers.mjs): HTML shows as text, a link as its text, an image as its alt text.
import { esc } from './helpers.mjs';

const mark = st => st === 'completed' ? '✓' : st === 'in_progress' ? '▸' : '○';
// O311 (desktop): the chats whose plan the user opened (this window); a redraw keeps it open. planToggle is each plan summary's
// onclick: a click (or Enter or Space on it) runs before the browser flips open, so it reads the state the click leaves. Not
// ontoggle: that event comes later, and a redraw's own change to open fires it too.
export const PLAN_OPEN = new Set();
export const planToggle = (e) => { const d = e.currentTarget.parentElement; if (d.open) PLAN_OPEN.delete(d.dataset.chat); else PLAN_OPEN.add(d.dataset.chat); };
// The step shown while folded: the one in progress, else the next one not done; none when every step is done.
const current = entries => entries.find(([st]) => st === 'in_progress') ?? entries.find(([st]) => st !== 'completed');
// O311: the folded plan's two parts, the count of steps done and the current step's text (the phone's Plan chip draws them).
export const planNow = entries => ({ done: entries.filter(([st]) => st === 'completed').length, now: current(entries)?.[1] ?? 'All done' });
const rows = entries => `<ul style="margin:0;padding:0">${entries.map(([st, t]) => `<li data-s="${esc(st)}"><span class="i">${mark(st)}</span><span>${esc(t)}</span></li>`).join('')}</ul>`;
const OPEN = `<button type="button" class="open-plan" data-open-plan="entries" title="Open the plan to comment on it">Open</button>`;
// flat (the phone, whose Plan chip is the folded line and opens this in its sheet): the whole list under its Open, as before O311.
const planHtml = (s, entries, flat) => {
  if (flat) return `<div class="plan fx-title fx-lift" data-key="plan"><div class="eyebrow">Plan ${OPEN}</div>${rows(entries)}</div>`;
  const now = current(entries), done = entries.filter(([st]) => st === 'completed').length;
  return `<details class="plan fx-title fx-lift" data-key="plan" data-chat="${esc(s.id ?? '')}"${PLAN_OPEN.has(s.id ?? '') ? ' open' : ''}><summary><span class="eyebrow">Plan ${done}/${entries.length}</span>`
    + `<span class="now" data-s="${esc(now?.[0] ?? 'completed')}"><span class="i">${mark(now?.[0] ?? 'completed')}</span>${now ? esc(now[1]) : 'All done'}</span></summary>`
    + OPEN + rows(entries) + '</details>';
};
export const isReport = id => /^ready-[0-9a-f-]{36}$/.test(id);
// O109: a worker report the user closed stays closed until it says something new (the same worker's next report, or another worker's).
export const reportKey = (s, c) => s.id + '|' + c.id + '|' + c.text.length + '|' + [...c.text].reduce((h, ch) => (h * 31 + ch.codePointAt(0)) | 0, 0);
// The closed report keys, kept in this browser (desktop and phone each keep their own).
export const SHUT = { keys: /** @type {Set<string> | null} */ (null), get() { if (!this.keys) try { this.keys = new Set(JSON.parse(localStorage.getItem('p9-reports-closed') || '[]')); } catch { this.keys = new Set(); } return this.keys; },
  add(k) { this.get().add(k); try { localStorage.setItem('p9-reports-closed', JSON.stringify([...this.keys])); } catch {} } };
// shut: the closed report keys (SHUT.get()). Given, only the newest worker report not closed is pinned, with a close button; the
// others scroll with the chat (chat-view's 'report' events). Not given (phone), every card is pinned as before.
// The worker report pinned now: the newest one, unless it was closed or its worker was archived (gone(card id), window-3: archived
// is the daemon's word, so archive_chat, the sidebar or another window takes it down too; the phone does not pass it yet).
export function openReport(s, shut, gone) {
  const top = [...(s.cards?.values() ?? [])].filter(c => isReport(c.id)).sort((a, b) => s.cardAt.get(b.id) - s.cardAt.get(a.id))[0];
  return top && !shut.has(reportKey(s, top)) && !gone?.(top.id) ? top : null;
}
// window-4 (row 730): the phone passes close (its report's x) and keeps the open report in the strip; the desktop passes none and
// the open report is drawn apart, folded to its title above the bottom (tuck.mjs, which draws its own x). TUCK: tuck.mjs's
// exports once loaded; want: a report waits for it (chat-view loads it then). Both keep the desktop's startup JS in its budget.
export const TUCK = {};
export function pinned(s, mdOf, shut, gone, close) {
  const plan = s.events.find(e => e.t === 'plan'), all = [...(s.cards?.values() ?? [])];
  const open = shut && openReport(s, shut, gone);
  const cards = shut ? all.filter(c => !isReport(c.id) || (c === open && close)) : all;
  const folded = !close && open ? TUCK.tab?.(s, open, mdOf) ?? (TUCK.want = 1, '') : '';
  if (!plan?.entries.length && !cards.length) return folded;
  return folded + `<div class="pinned" aria-label="Pinned">${plan?.entries.length ? planHtml(s, plan.entries, !!close) : ''}`
    + cards.map(c => `<div class="card-pin" data-key="card:${esc(c.id)}" data-card="${esc(c.id)}">${close && isReport(c.id) ? close(c) : ''}<div class="eyebrow">${isReport(c.id) ? 'Worker report' : `${esc(c.id)} · ${esc(c.kind)}`}</div><div class="msg agent">${mdOf(c)}</div></div>`).join('') + '</div>';
}

// The ledger's card events, applied in order: the same ID replaces that card in place, unpin removes it.
export function applyCard(s, type, d) {
  s.cards ||= new Map();
  if (type === 'unpin') s.cards.delete(d.id);
  // The arrival order lives beside the cards, not in them: the phone compares its cards as they are (its closed chip), so a card object stays { id, kind, text }.
  else { s.cards.set(d.id, { id: String(d.id), kind: String(d.kind), text: String(d.text ?? '') }); (s.cardAt ||= new Map()).set(d.id, (s.cardSeq = (s.cardSeq ?? 0) + 1)); }
}
