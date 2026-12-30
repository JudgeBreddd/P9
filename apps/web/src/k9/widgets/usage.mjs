// P9's Usage panel: each agent's plan windows (5 hours, 7 days, monthly, etc.) as rings plus reset, stale, and
// not-reported states, from the bridge's usage() call, read again every 60 s while the tile is on the board.
import { esc } from '../html.mjs';
import { limitLines } from '../limits.mjs';
import { windowState } from '../window-state.mjs';
import { head, minLine, panel, poll, shapeHtml } from './data.mjs';
import { NAMES } from '../omakase.mjs'; // the catalog's names, read when the board mounts
const WINDOWS = [['fiveHour', '5 h'], ['sevenDay', '7 days'], ['daily', 'Daily'], ['monthly', 'Monthly'], ['budget', 'Budget'], ['credits', 'Credits']];

function collectStates(u, now = Date.now()) {
  const rings = [], resets = [], stale = [], notReported = [], spent = [];
  for (const l of limitLines(u.limits ?? {}, NAMES, now)) {
    const v = u.limits?.[l.id];
    if (!v || typeof v !== 'object' || Array.isArray(v)) continue;
    if (l.spent) spent.push(l);
    if (v.notReported) { notReported.push(l); continue; }
    if (l.stale) { stale.push(l); continue; }
    for (const [w, label] of WINDOWS) {
      const st = windowState(v[w], now);
      if (!st) continue;
      const fullLabel = `${l.name} ${label}`;
      if (st.fresh) resets.push({ label: fullLabel, word: st.label });
      else rings.push({ label: fullLabel, percent: st.used });
    }
  }
  return { rings, resets, stale, notReported, spent };
}
const off = (u) => !u || typeof u !== 'object' || u.error || (u.state === 'unavailable' && !u.limits);
// Minimal: the fullest active plan window, else a reset window, stale reading, or not-reported account.
export const usageLine = (u, now = Date.now()) => {
  if (off(u)) return 'Not available';
  const { rings, resets, stale, notReported } = collectStates(u, now);
  const top = rings.sort((a, b) => b.percent - a.percent)[0];
  if (top) return `${top.label} ${Math.round(top.percent)}%`;
  if (resets[0]) return `${resets[0].label}: ${resets[0].word}`;
  if (stale[0]) return `${stale[0].name}: stale`;
  if (notReported[0]) return `${notReported[0].name}: not reported`;
  return 'No limits yet';
};
export const usageHtml = (u, now = Date.now()) => {
  if (off(u)) return '<p class="k9-note">Usage is not available right now.</p>';
  const { rings, resets, stale, notReported, spent } = collectStates(u, now), t = u.totals ?? {};
  const ringsHtml = rings.length ? shapeHtml({ shape: { type: 'rings', rings } }) : '';
  const notes = [
    ...resets.map((r) => `<p class="k9-note"><b>${esc(r.label)}</b>: ${esc(r.word)}</p>`),
    ...spent.map((l) => `<p class="k9-note"><b>${esc(l.name)}</b>: ${esc(l.spent.slice(3))}</p>`),
    ...stale.map((l) => `<p class="k9-note"><b>${esc(l.name)}</b> (stale): ${esc(l.text)}</p>`),
    ...notReported.map((l) => `<p class="k9-note"><b>${esc(l.name)}</b>: ${esc(l.text)}</p>`),
  ].join('');
  const empty = !rings.length && !notes ? '<p class="k9-note">No plan limits recorded yet.</p>' : '';
  const tokens = u.state !== 'unavailable' && Number.isFinite(t.outputTokens)
    ? `<p class="k9-note">${esc(t.outputTokens.toLocaleString('en-US'))} output tokens · $${esc((Number(t.costUsd) || 0).toFixed(2))} recorded</p>` : '';
  return ringsHtml + notes + empty + tokens;
};

export default {
  type: 'usage',
  label: 'Usage',
  instances: (d) => panel(d, 'usage', 'Usage', '%', { w: 4, h: 3 }),
  render: (inst, d, view) => (view === 'min' ? minLine(inst.title, inst.mark, 'Loading…')
    : head(inst.title, inst.mark) + '<div class="k9-body" data-k9-body><p class="k9-note">Loading…</p></div>'),
  mount(el, inst, { bridge }) {
    const body = el.querySelector('[data-k9-body]'), sum = el.querySelector('[data-k9-sum]');
    const draw = (a) => { if (body) body.innerHTML = usageHtml(a); else if (sum) sum.textContent = usageLine(a); };
    if (typeof bridge?.usage !== 'function') { draw(null); return () => {}; }
    return poll(el, () => bridge.usage(), draw, 60000);
  },
};
