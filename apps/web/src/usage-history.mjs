// A3 (2): the Usage window's Tokens and Cost tabs, loaded the first time one opens (mission-view.mjs turnsBody), so the
// shell's startup bundle does not carry them. page: the /usage/turns answer (server usage-turns.mjs): one row per day,
// provider, model and profile, chats per provider. The figures are summed here; a sum covers only the turns that reported
// it, and the lines under each view say how many did. A cost is shown only where a turn has a price: no price is never $0.
const RANGES = [[1, 'Past 24h'], [7, '7 days'], [30, '30 days'], [90, '90 days']];
const TYPES = [['input', 'Input'], ['cacheRead', 'Cache read'], ['cacheWrite', 'Cache write'], ['output', 'Output']];
const COMPACT = new Intl.NumberFormat('en', { notation: 'compact', maximumFractionDigits: 2 });
const tokens = (n) => COMPACT.format(n);
const dollars = (n) => (n == null ? 'no price' : n < 0 ? '−' + dollars(-n) : n > 0 && n < 0.01 ? '&lt;$0.01' : '$' + n.toLocaleString('en', { minimumFractionDigits: 2, maximumFractionDigits: 2 }));
const sum = (rows, pick) => rows.reduce((total, row) => total + (pick(row) ?? 0), 0);
// null when no row has a price, so a group of unpriced turns reads "no price", not $0.00.
const cost = (rows, pick = (row) => row.usd) => (rows.some((row) => pick(row) != null) ? sum(rows, pick) : null);
const plural = (n, word) => `${n.toLocaleString()} ${word}${n === 1 ? '' : 's'}`;
const groupBy = (rows, key) => { const out = new Map(); for (const row of rows) { const k = key(row); out.set(k, [...(out.get(k) ?? []), row]); } return out; };
// Every date from the range's first day to its last, so a day with no turns still has its place on the chart. The ends
// are the daemon's (from, to), in the time zone it dates the rows in, which a remote's may not share with this desktop.
// A daemon from before from/to: this desktop's dates, stretched to the first and last row's day.
function daysOf({ from, to, since }, rows) {
  from ??= [new Date(since).toLocaleDateString('sv'), rows[0].day].sort()[0];
  to ??= [new Date().toLocaleDateString('sv'), rows.at(-1).day].sort()[1];
  const out = [];
  for (const d = new Date(from + 'T12:00:00'); out.at(-1) !== to && out.length < 100; d.setDate(d.getDate() + 1)) out.push(d.toLocaleDateString('sv'));
  return out;
}

// The Cost view's stored account key spend (page.keySpend: { from, to, rows, gaps }, server usage-history.mjs readSpend),
// one row per UTC day and account, over the named UTC days. It stands apart from the turns, so it shows while they
// cannot be read. A day adds up every key sampled that day, so it is a recorded total across keys, never one key's.
// gaps: an account whose key the poll cannot read, and why. Tokens per day need a management key, so the note says so.
function keySpendHtml(page, esc) {
  const { from, to, rows = [], gaps = [] } = page.keySpend ?? {};
  if (!rows.length && !gaps.length) return '';
  const day = (d) => `<span class="uh-day">${esc(d)}</span>`, days = (from === to ? day(to) : `${day(from)} to ${day(to)}`) + ' (UTC)', names = [...new Set([...rows, ...gaps].map((row) => row.name))].map(esc).join(' and ');
  const why = gaps.map((gap) => `<p class="sm muted" data-uh-spend-gap>No ${esc(gap.name)} spend recorded: ${esc(gap.reason)}.</p>`).join('');
  const head = `<h4 class="uh-h">Recorded spend across the ${names} keys P9 sampled, ${days}</h4>`;
  if (!rows.length) return `<div data-uh-spend>${head}${why}</div>`;
  const word = (row) => (row.partial ? ' <small class="muted">at least</small>' : row.today ? ' <small class="muted">so far</small>' : '');
  return `<div data-uh-spend>${head}<table class="uh-table"><thead><tr><th>Day (UTC)</th><th>Keys</th><th>Spent</th></tr></thead><tbody>`
    + rows.map((row) => `<tr><td>${esc(row.day)}</td><td>${Number(row.keys)}</td><td>${dollars(row.usd)}${word(row)}</td></tr>`).join('')
    + `<tr><td colspan="2"><b>Recorded total, ${days}</b></td><td><b>${dollars(sum(rows, (row) => row.usd))}</b>${rows.some((row) => row.partial) ? ' <small class="muted">at least</small>' : ''}</td></tr></tbody></table>`
    + `<p class="sm muted">What ${names} reports each key spent, in P9 or anywhere else it is used. P9 records it each time its usage poll reads the key. A day marked "at least" was last read before it ended. Days not read are left out. Tokens per day need a management key, which P9 does not use.</p>${why}</div>`;
}

// U: mission-view's UH ({ tab: 'tokens'|'cost', days, by: 'model'|'day', page }). names: agent id -> name.
export function historyHtml(U, esc, names) {
  const range = `<div class="uh-range" role="group" aria-label="Range">${RANGES.map(([days, label]) => `<button type="button" data-slot="button" data-variant="ghost" data-size="sm" data-uh-days="${days}" aria-pressed="${U.days === days}">${label}</button>`).join('')}</div>`;
  const page = U.page;
  if (page?.state === 'unsupported') return range + '<p class="empty" data-uh-state="unsupported">This P9 server is older than this app and keeps no usage history. Update it to see Tokens and Cost.</p>';
  if (!page || page.days !== U.days) return range + '<p class="sm muted">Loading…</p>';
  const spend = U.tab === 'cost' ? keySpendHtml(page, esc) : '';
  if (page.state === 'rebuilding') return range + '<p class="empty" data-uh-state="rebuilding">Building the usage history from your chat records. This runs once after an update; it shows here when done.</p>' + spend;
  if (page.state !== 'ok') return range + '<p class="empty" data-uh-state="unavailable">The usage history cannot be read right now. Try again in a minute.</p>' + spend;
  // A turn with no provider is 'unknown', the key the daemon counts its chats under.
  const rows = (page.rows ?? []).map((row) => (row.provider == null ? { ...row, provider: 'unknown' } : row));
  if (!rows.length) return range + '<p class="empty" data-uh-state="empty">No turns in this range.</p>' + spend;
  // A token figure no turn reported is null (shown —), never 0; known[type] counts the turns that reported each.
  const known = (list, type) => sum(list, (row) => row.known?.[type]);
  const count = (list, type) => (known(list, type) ? sum(list, (row) => row[type]) : null);
  const isCost = U.tab === 'cost', value = isCost ? (r) => cost(r) : (r) => count(r, 'total');
  const shown = (v) => (isCost ? dollars(v) : v == null ? '—' : tokens(v));
  const turns = sum(rows, (row) => row.turns), grand = value(rows);
  // A sum over only some of a group's turns is marked wherever it shows, in text a keyboard and a screen reader reach:
  // "k of N turns" in the totals, "k/N" elsewhere. A cost covers the priced turns; a token figure, the turns that reported
  // that count. A share is of what was counted (priced cost, reported tokens), so it needs no mark.
  const covered = (list, type) => (type === 'usd' ? sum(list, (row) => row.priced) : known(list, type));
  const partOf = (list, type) => { const k = covered(list, type), n = sum(list, (row) => row.turns); return k && k < n ? `${k.toLocaleString()} of ${plural(n, 'turn')}` : ''; };
  const mark = (list, type) => { const k = covered(list, type), n = sum(list, (row) => row.turns); return k && k < n ? ` <small class="uh-part" title="${k} of ${n} turns">${k}/${n}</small>` : ''; };
  const main = isCost ? 'usd' : 'total', fig = (list, type = main) => shown(type === main ? value(list) : count(list, type)) + mark(list, type);
  const part = (type) => { const p = partOf(rows, type); return p ? ` <small class="muted">${p}</small>` : ''; };
  const tokenStat = (type) => shown(count(rows, type)) + part(type), costStat = (pick) => dollars(cost(rows, pick)) + part('usd');
  const chats = Object.values(page.chats ?? {}).reduce((a, b) => a + b, 0);
  const name = (provider) => esc(names?.[provider] ?? provider);
  const share = (v) => (grand && v != null ? Math.round((v / grand) * 100) + '%' : '–');

  // Top: the total, and one line per provider (its chats, its share, its dollars).
  const providers = [...groupBy(rows, (row) => row.provider)].sort(([, a], [, b]) => (value(b) ?? -1) - (value(a) ?? -1));
  const head = `<div class="uh-head"><div class="uh-total"><b data-uh-total>${shown(grand)}</b><span>${isCost ? `API estimate · prices as of ${esc(page.pricesAsOf)}${page.openRouterPricesAsOf && rows.some((row) => row.pool === 'openrouter' && row.priced) ? ` · OpenRouter prices as of ${esc(page.openRouterPricesAsOf)}` : ''}` : `${plural(turns, 'turn')} · ${plural(chats, 'chat')}`}</span></div>`
    + `<ul class="uh-provs">${providers.map(([provider, list]) => `<li><span class="dot" data-agent="${esc(provider)}"></span><b>${name(provider)}</b><span>${plural(page.chats?.[provider] ?? 0, 'chat')}</span><span>${share(value(list))}</span><span>${fig(list)}</span></li>`).join('')}</ul></div>`;

  // The daily chart: a column a day, stacked by provider.
  const byDay = groupBy(rows, (row) => row.day), days = daysOf(page, rows);
  const dayValue = (list, provider) => value(list.filter((row) => row.provider === provider)) ?? 0;
  const top = Math.max(...days.map((day) => value(byDay.get(day) ?? []) ?? 0), 0);
  const chart = `<div class="uh-chart" role="img" aria-label="${isCost ? 'Estimated cost' : 'Tokens'} per day, by agent">${days.map((day) => {
    const list = byDay.get(day) ?? [];
    return `<span class="uh-col" title="${esc(day)}: ${list.length ? shown(value(list)) + (partOf(list, main) && ` (${partOf(list, main)})`) : 'no turns'}">${providers.map(([provider]) => { const v = dayValue(list, provider);
      return v && top ? `<i data-agent="${esc(provider)}" style="height:${((v / top) * 100).toFixed(1)}%"></i>` : ''; }).join('')}</span>`; }).join('')}</div>`
    + `<div class="uh-axis"><span>${esc(days[0])}</span><span>Today</span></div>`;

  // Totals, and the same split by token type as one bar.
  const stats = (pairs) => `<div class="stats">${pairs.map(([label, v]) => `<div><span>${label}</span><b>${v}</b></div>`).join('')}</div>`;
  const totals = isCost
    ? stats([['Estimated cost', costStat((row) => row.usd)], ...TYPES.map(([type, label]) => [label, costStat((row) => row.cost?.[type])])])
    : stats([['Processed tokens', tokenStat('total')], ['Cached input', tokenStat('cacheRead')], ['Uncached input', tokenStat('input')],
      ['Output', tokenStat('output')], ['Cache savings', costStat((row) => row.saved)]]);
  const parts = TYPES.map(([type, label]) => [type, label, isCost ? cost(rows, (row) => row.cost?.[type]) : count(rows, type)]);
  const whole = parts.reduce((a, p) => a + (p[2] ?? 0), 0);
  const bar = whole ? `<h4 class="uh-h">${isCost ? 'Cost' : 'Tokens'} by type</h4><div class="uh-type" role="img" aria-label="${parts.map(([, label, v]) => `${label} ${v == null ? 'not reported' : Math.round((v / whole) * 100) + '%'}`).join(', ')}">${parts.map(([type, , v]) => (v ? `<i data-type="${type}" style="width:${((v / whole) * 100).toFixed(1)}%"></i>` : '')).join('')}</div>`
    + `<ul class="uh-legend">${parts.map(([type, label, v]) => `<li><i data-type="${type}"></i>${label} <b>${shown(v)}${mark(rows, isCost ? 'usd' : type)}</b></li>`).join('')}</ul>` : '';

  // Breakdown by model or day, largest first; a group with no price sorts last on the Cost tab.
  const groups = [...groupBy(rows, U.by === 'day' ? (row) => row.day : (row) => `${row.provider}\u0000${row.model}\u0000${row.profile}\u0000${row.pool}`)]
    .map(([, list]) => ({ list, v: value(list), t: count(list, 'total') }))
    .sort((a, b) => (U.by === 'day' ? (a.list[0].day < b.list[0].day ? 1 : -1) : (b.v ?? -1) - (a.v ?? -1) || (b.t ?? -1) - (a.t ?? -1)));
  const label = ({ list: [row] }) => (U.by === 'day' ? esc(row.day)
    : `<span class="dot" data-agent="${esc(row.provider)}"></span>${esc(row.model ?? 'unknown model')}${row.profile ? ` <span class="muted">(profile${row.pool ? ' · ' + esc(row.pool === 'openrouter' ? 'OpenRouter' : row.pool) : ''})</span>` : ''}`);
  const by = `<div class="uh-by"><h4 class="uh-h">Breakdown</h4><div role="group" aria-label="Breakdown by">${[['model', 'Model'], ['day', 'Day']].map(([id, text]) => `<button type="button" data-slot="button" data-variant="ghost" data-size="sm" data-uh-by="${id}" aria-pressed="${U.by === id}">${text}</button>`).join('')}</div></div>`
    + `<table class="uh-table"><thead><tr><th>#</th><th>${U.by === 'day' ? 'Day' : 'Model'}</th><th>Cost</th><th>Share of ${isCost ? 'priced cost' : 'reported tokens'}</th><th>Tokens</th></tr></thead><tbody>${groups.map((g, i) => `<tr><td>${i + 1}</td><td>${label(g)}</td><td>${dollars(cost(g.list))}${mark(g.list, 'usd')}</td><td>${share(g.v)}</td><td>${g.t == null ? '—' : tokens(g.t)}${mark(g.list, 'total')}</td></tr>`).join('')}</tbody></table>`;

  // What the figures cover.
  const counted = sum(rows, (row) => row.known?.total), priced = sum(rows, (row) => row.priced), estimated = sum(rows, (row) => row.estimated);
  const variants = sum(rows, (row) => (row.variant ? row.turns : 0));
  const notes = [counted < turns && `${counted.toLocaleString()} of ${plural(turns, 'turn')} reported a token total.`,
    isCost && `${priced.toLocaleString()} of ${plural(turns, 'turn')} have a price. Turns on a model with no price, in a profile chat not on OpenRouter, or missing a count are left out.`,
    (partOf(rows, 'total') || partOf(rows, 'usd') || TYPES.some(([type]) => partOf(rows, type))) && `A figure with "k/N" or "k of N turns" beside it counts only k of its N turns; — means none reported it. Shares are of the ${isCost ? 'priced cost' : 'reported tokens'}.`,
    isCost && estimated && `${plural(estimated, 'priced turn')} include work outside the main reply (compactions, subagents), priced at the chat's model.`,
    isCost && variants && `${plural(variants, 'turn')} on an OpenRouter routing variant (such as :nitro or :floor) ${variants === 1 ? 'has' : 'have'} no price: OpenRouter lists a price only for the model itself.`]
    .filter(Boolean).map((line) => `<p class="sm muted">${line}</p>`).join('');
  return range + head + chart + totals + bar + by + notes + spend;
}
