const EFFORT_LEVELS = ['minimal', 'low', 'medium', 'high', 'xhigh', 'max'];
const effortRank = (value) => {
  const name = value.toLowerCase().replace(/[ _-]/g, '');
  return EFFORT_LEVELS.indexOf(name === 'extrahigh' ? 'xhigh' : name);
};

function closestEffort(options, preferred) {
  if (!preferred || options.some((option) => option.value === preferred)) return preferred ?? '';
  const target = effortRank(preferred);
  if (target < 0) return '';
  let closest = '', distance = Infinity, closestRank = Infinity;
  for (const option of options) {
    const valueRank = effortRank(option.value);
    const rank = valueRank < 0 ? effortRank(option.name) : valueRank;
    if (rank < 0) continue;
    const gap = Math.abs(rank - target);
    if (gap < distance || (gap === distance && rank < closestRank)) {
      closest = option.value;
      distance = gap;
      closestRank = rank;
    }
  }
  return closest;
}

export function defaultEffort(options, defaults, agent, fallback) {
  const preferred = defaults?.[agent]?.effort;
  if (fallback) return closestEffort(options, preferred || defaults?.[fallback]?.effort);
  return preferred && options.some((option) => option.value === preferred) ? preferred : '';
}
