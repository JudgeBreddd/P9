// Dependency-free plan-limit state and formatting shared by desktop/phone (helpers.mjs) and Bento (k9/widgets/usage.mjs).
export const WINDOWS = [['fiveHour', 'Session', 300], ['sevenDay', 'Weekly', 10080]];
export const EXTRA_WINDOWS = [['daily', 'Daily', 1440], ['monthly', 'Monthly', 43200], ['budget', 'Budget', 0], ['credits', 'Credits', 0]];

// Shared window state for desktop, phone, and Bento: distinguishes a reset window ("new window") from an active percentage.
export const windowState = (w, now = Date.now()) => {
  if (!w || !Number.isFinite(w.usedPercent)) return null;
  const fresh = !!w.resetsAt && w.resetsAt <= now;
  return { fresh, used: fresh ? 0 : Math.min(100, Math.max(0, w.usedPercent)), label: fresh ? 'new window' : null };
};

export const limitLine = (name, limits, now = Date.now(), signedOut = false, shared = '') => {
  const labelName = limits?.name || name;
  if (signedOut) return { name: labelName, text: labelName + ' not logged in', stale: true };
  if (!limits) return { name: labelName, text: 'no plan limits recorded yet', stale: true };
  const when = at => new Date(at).toLocaleString([], { weekday: 'short', hour: '2-digit', minute: '2-digit' });
  const since = Number.isFinite(limits.asOf) ? limits.asOf : now;
  const clock = new Date(now);
  const lastMonday = Date.UTC(clock.getUTCFullYear(), clock.getUTCMonth(), clock.getUTCDate() - (clock.getUTCDay() + 6) % 7);
  const monthStart = Date.UTC(clock.getUTCFullYear(), clock.getUTCMonth(), 1);
  const spent = limits.spentUsd ? [
    since >= lastMonday && '$' + limits.spentUsd.week.toFixed(2) + ' this week (UTC)',
    since >= monthStart && '$' + limits.spentUsd.month.toFixed(2) + ' this month (UTC)',
  ].filter(Boolean).join(' · ') : '';
  if (limits.notReported) {
    const why = limits.reason && limits.reason !== 'not reported' ? ' (' + limits.reason + ')' : '';
    const hit = Number.isFinite(limits.lastLimitHit) ? 'last limit hit ' + when(limits.lastLimitHit) : 'no limit hit recorded';
    return { name: labelName, text: 'not reported' + why + ' · ' + hit, stale: true, notReported: true, spent };
  }
  const part = (label, w) => !w ? label + ' n/a' : w.resetsAt && w.resetsAt < now ? label + ' new window' : `${label} ${Math.round(w.usedPercent)}%` + (w.resetsAt ? ` (resets ${when(w.resetsAt)})` : '');
  const age = now - limits.asOf, hours = age / 3600000;
  const old = age < 15 * 60000 ? 'just now' : hours < 1 ? Math.round(age / 60000) + ' min old' : hours < 48 ? Math.round(hours) + ' h old' : Math.round(hours / 24) + ' d old';
  const extras = EXTRA_WINDOWS.filter(([key]) => limits[key]).map(([key, label]) => part(label.toLowerCase(), limits[key]));
  const body = limits.fiveHour || limits.sevenDay || !extras.length
    ? [part('5 h', limits.fiveHour), part('week', limits.sevenDay), ...extras].join(' · ')
    : extras.join(' · ');
  return { name: labelName, text: (limits.group ? limits.group + ': ' : '') + body + (shared ? ' · shared plan with ' + shared : '') + ' · ' + old,
    stale: typeof limits.stale === 'boolean' ? limits.stale : hours >= 1, spent };
};

export const limitAgents = (limits) => Object.keys(limits ?? {}).filter((a) => a !== 'signedOut');

export const limitLines = (limits, names, now = Date.now()) => limitAgents(limits).map((a) => {
  const shared = (limits[a]?.sharedWith ?? []).map((b) => names[b] || b).join(', ');
  return { ...limitLine(names[a] || a, limits[a], now, !!limits.signedOut?.includes(a), shared), id: a, shared };
});
