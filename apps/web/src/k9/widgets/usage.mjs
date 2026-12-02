// P9's Usage panel: each agent's plan windows (5 hours, 7 days) as rings, from the bridge's usage() call, read again every
// 60 s while the tile is on the board.
import { esc } from '../html.mjs';
import { head, minLine, panel, poll, shapeHtml } from './data.mjs';

const NAMES = { claude: 'Claude', codex: 'Codex' };
const WINDOWS = [['fiveHour', '5 h'], ['sevenDay', '7 days']];

const ringsOf = (u) => Object.entries(u.limits ?? {}).filter(([, v]) => v && typeof v === 'object' && !Array.isArray(v))
    .flatMap(([who, v]) => WINDOWS.filter(([w]) => Number.isFinite(v[w]?.usedPercent))
      .map(([w, label]) => ({ label: (NAMES[who] ?? who) + ' ' + label, percent: v[w].usedPercent })));
const off = (u) => !u || typeof u !== 'object' || u.error || u.state === 'unavailable';
// Minimal: the fullest plan window.
export const usageLine = (u) => {
  if (off(u)) return 'Not available';
  const top = ringsOf(u).sort((a, b) => b.percent - a.percent)[0];
  return top ? `${top.label} ${Math.round(top.percent)}%` : 'No limits yet';
};
export const usageHtml = (u) => {
  if (off(u)) return '<p class="k9-note">Usage is not available right now.</p>';
  const rings = ringsOf(u), t = u.totals ?? {};
  return (rings.length ? shapeHtml({ shape: { type: 'rings', rings } }) : '<p class="k9-note">No plan limits recorded yet.</p>')
    + (Number.isFinite(t.outputTokens) ? `<p class="k9-note">${esc(t.outputTokens.toLocaleString('en-US'))} output tokens · $${esc((Number(t.costUsd) || 0).toFixed(2))} recorded</p>` : '');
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
