// Plan usage for profile-backed accounts (Ollama, OpenRouter). Profiles on one account roll up into a single row; each
// account polls its own exact HTTPS origin on the shared createPoll timer while someone looks at usage, using one
// stored key per poll (never running a command). Errors become fixed categories before logging or storing, and a newer
// failure replaces an older reading.
import { createHash } from 'node:crypto';
import { createPoll } from './claude-usage.mjs';

const STALE_MS = 15 * 60 * 1000;
const TIMEOUT_MS = 10000;
const INTERVAL_KEY = Object.freeze({ daily: 'daily', weekly: 'sevenDay', monthly: 'monthly' });

const round1 = (n) => Math.round(n * 10) / 10;
const clampPct = (n) => round1(Math.min(100, Math.max(0, n)));
const parseReset = (v) => {
  const ms = typeof v === 'string' ? Date.parse(v) : Number.isFinite(v) ? (v > 1e12 ? v : v * 1000) : NaN;
  return Number.isFinite(ms) && ms > 0 ? Math.round(ms) : null;
};
// Documented UTC reset schedule for recurring OpenRouter key caps: midnight UTC (daily), Monday 00:00 UTC (weekly), 1st 00:00 UTC (monthly).
function nextUtcReset(interval, now = Date.now()) {
  const d = new Date(now);
  const y = d.getUTCFullYear(), m = d.getUTCMonth(), day = d.getUTCDate();
  if (interval === 'daily') return Date.UTC(y, m, day + 1, 0, 0, 0);
  if (interval === 'weekly') return Date.UTC(y, m, day + ((8 - d.getUTCDay()) % 7 || 7), 0, 0, 0);
  if (interval === 'monthly') return Date.UTC(y, m + 1, 1, 0, 0, 0);
  return null;
}
function windowMinsFor(interval, now = Date.now()) {
  if (interval === 'daily') return 1440;
  if (interval === 'weekly') return 10080;
  if (interval === 'monthly') {
    const d = new Date(now), y = d.getUTCFullYear(), m = d.getUTCMonth();
    return (Date.UTC(y, m + 1, 1, 0, 0, 0) - Date.UTC(y, m, 1, 0, 0, 0)) / 60000;
  }
  return null;
}
const weekStart = (d) => Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() - (d.getUTCDay() + 6) % 7);
const monthStart = (d) => Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), 1);
const dayStart = (d) => Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate());
export function spentLabel(spentUsd, at = Date.now()) {
  const d = new Date(at);
  const day = (t) => new Date(t).toLocaleDateString('en-US', { timeZone: 'UTC', month: 'short', day: 'numeric' });
  return '$' + spentUsd.week.toFixed(2) + ' week of ' + day(weekStart(d)) + ' (UTC) · $' + spentUsd.month.toFixed(2) + ' month of ' + day(monthStart(d)) + ' (UTC)';
}
// A reading whose request straddled a UTC day, week or month reset cannot say which period its amounts belong to:
// drop them for this one reading, and the next poll fills them in.
const crossedReset = (sentAt, at) => dayStart(new Date(at)) > sentAt;

function parseUrl(raw) {
  try { return new URL(raw); } catch { return null; }
}
// Exact HTTPS origin match (scheme + host + default port): rejects subdomains, plain HTTP, and alternate ports.
const exactOrigin = (raw, origin) => parseUrl(raw)?.origin === origin;
// Any Ollama host (loopback, LAN, or remote) rolls into the Ollama row; its key is still only sent if exactOrigin matches.
const isOllamaProfile = (p) => {
  const u = parseUrl(p?.baseUrl);
  if (!u) return false;
  const hasCloud = Array.isArray(p?.models) && p.models.some((m) => /:cloud$/i.test(String(m)));
  return hasCloud || u.port === '11434' || /ollama/i.test(String(p?.name ?? ''));
};

export function parseOllamaBalance(data) {
  const inc = data?.included;
  if (!inc || typeof inc !== 'object') return null;
  const win = (src, windowMins) => (src && typeof src === 'object' && Number.isFinite(src.remaining_percent)
    ? { usedPercent: clampPct(100 - src.remaining_percent), resetsAt: parseReset(src.resets_at), windowMins }
    : null);
  const fiveHour = win(inc.session, 300);
  const sevenDay = win(inc.weekly, 10080);
  if (!fiveHour && !sevenDay) return null;
  const balanceUsd = Number.isFinite(data?.purchased?.balance_usd) ? data.purchased.balance_usd : null;
  return { fiveHour, sevenDay, ...(balanceUsd !== null && { balanceUsd }) };
}

export function classifyOpenRouterKey(body, now = Date.now()) {
  const d = body?.data;
  if (!d || typeof d !== 'object' || Array.isArray(d)) return { notReported: true, reason: "OpenRouter's reply was not understood" };
  const spend = Number.isFinite(d.usage_weekly) && d.usage_weekly >= 0 && Number.isFinite(d.usage_monthly) && d.usage_monthly >= 0 ? { week: d.usage_weekly, month: d.usage_monthly } : null;
  // The key's spend today (UTC) and since it was made, for the stored daily total (usage-history.mjs recordSpend).
  const keyUsd = Number.isFinite(d.usage_daily) && Number.isFinite(d.usage) && d.usage >= d.usage_daily && d.usage_daily >= 0 ? { day: d.usage_daily, total: d.usage } : null;
  const result = classifyKeyLimit(d, spend, now);
  return keyUsd ? { ...result, keyUsd } : result;
}

function classifyKeyLimit(d, spend, now) {
  const budget = d.effective_budget;
  const hasBudgetCap = Boolean(budget && typeof budget === 'object' && Number.isFinite(budget.limit_usd) && budget.limit_usd > 0);
  if (hasBudgetCap) {
    const spent = Number.isFinite(budget.spend_usd) ? budget.spend_usd
      : Number.isFinite(budget.remaining_usd) ? budget.limit_usd - budget.remaining_usd : NaN;
    if (Number.isFinite(spent)) {
      const interval = String(budget.reset_interval ?? '').toLowerCase();
      const key = INTERVAL_KEY[interval] ?? 'budget';
      return { windows: { [key]: { usedPercent: clampPct((spent / budget.limit_usd) * 100), resetsAt: parseReset(budget.resets_at) ?? nextUtcReset(interval, now), windowMins: windowMinsFor(interval, now) } }, ...(spend && { spentUsd: spend }) };
    }
  }
  if (Number.isFinite(d.limit) && d.limit > 0) {
    if (Number.isFinite(d.limit_remaining)) {
      const interval = String(d.limit_reset ?? '').toLowerCase();
      const key = INTERVAL_KEY[interval] ?? 'budget';
      return { windows: { [key]: { usedPercent: clampPct(((d.limit - d.limit_remaining) / d.limit) * 100), resetsAt: nextUtcReset(interval, now), windowMins: windowMinsFor(interval, now) } }, ...(spend && { spentUsd: spend }) };
    }
    return { notReported: true, reason: "OpenRouter's reply was not understood", ...(spend && { spentUsd: spend }) };
  }
  if (!hasBudgetCap && d.limit === null) return { notReported: true, reason: 'no spending limit set', ...(spend && { spentUsd: spend }) };
  return { notReported: true, reason: "OpenRouter's reply was not understood", ...(spend && { spentUsd: spend }) };
}

export const parseOpenRouterKey = (body, now = Date.now()) => classifyOpenRouterKey(body, now).windows ?? null;

// Translate every provider/network/parse error into a fixed category so raw bodies and credentials never reach logs or rows.
function categorizeError(err) {
  if (Number.isInteger(err?.httpStatus)) return 'http ' + err.httpStatus;
  if (err?.category) return err.category;
  if (err?.name === 'TimeoutError' || err?.name === 'AbortError') return 'timeout';
  if (err instanceof SyntaxError) return 'bad response';
  return 'network';
}

function makeError(category, httpStatus) {
  const err = new Error(category);
  err.category = category;
  if (Number.isInteger(httpStatus)) err.httpStatus = httpStatus;
  return err;
}

async function fetchJson(fetchFn, url, key, signal) {
  const timeout = AbortSignal.timeout(TIMEOUT_MS);
  const combined = signal ? AbortSignal.any([signal, timeout]) : timeout;
  let res;
  try {
    res = await fetchFn(url, {
      headers: { ...(key && { Authorization: 'Bearer ' + key }), Accept: 'application/json' },
      signal: combined,
      redirect: 'error',
    });
  } catch (err) {
    if (signal?.aborted) throw makeError('aborted');
    throw makeError(err?.name === 'TimeoutError' || err?.name === 'AbortError' ? 'timeout' : 'network');
  }
  if (!res.ok) throw makeError('http ' + res.status, res.status);
  try {
    return await res.json();
  } catch {
    throw makeError('bad response');
  }
}

async function readOllama(key, { fetchFn, base, signal }) {
  const data = await fetchJson(fetchFn, (base || 'https://ollama.com') + '/api/balance', key, signal);
  const parsed = parseOllamaBalance(data);
  return parsed ? { windows: parsed } : { notReported: true, reason: 'no included plan window reported' };
}

async function readOpenRouter(key, { fetchFn, base, signal, now }) {
  const keyBody = await fetchJson(fetchFn, (base || 'https://openrouter.ai') + '/api/v1/key', key, signal);
  return classifyOpenRouterKey(keyBody, now ? now() : Date.now());
}

// OpenRouter's public model list (GET /api/v1/models, no key) -> { model id: [input, output, cache read, cache write] } in
// dollars per million tokens, the shape usage-turns.mjs prices with. A model with no cache price is charged its input price
// for those tokens; one with no, a negative or a malformed price (a router that picks the model per call) is left out.
export function parseOpenRouterPrices(body) {
  // Finite after the conversion too: a huge catalog price ("1e300") would otherwise price a turn at Infinity, sent as null.
  const perMillion = (v) => { const n = ((typeof v === 'string' && v.trim()) || typeof v === 'number') ? Math.round(Number(v) * 1e12) / 1e6 : NaN; return Number.isFinite(n) ? n : NaN; };
  const out = {};
  for (const m of Array.isArray(body?.data) ? body.data : []) {
    const p = m?.pricing ?? {}, input = perMillion(p.prompt), output = perMillion(p.completion);
    if (typeof m?.id !== 'string' || !(input >= 0) || !(output >= 0)) continue;
    const read = perMillion(p.input_cache_read), write = perMillion(p.input_cache_write);
    out[m.id] = [input, output, read >= 0 ? read : input, write >= 0 ? write : input];
  }
  return out;
}

// The OpenRouter price list for the Cost view, fetched only when asked (server.mjs asks only when a turn ran on OpenRouter).
// A list is kept a day; an older one still answers at once while a new one is fetched behind it. A failed fetch keeps the
// last list, and the next try waits ten minutes. prices(wait) resolves { asOf: the local date fetched, prices } or null;
// with no list yet it waits up to wait ms for the fetch, so a slow OpenRouter never holds a Usage read longer than that.
export function createOpenRouterPrices({ fetchFn = globalThis.fetch, base, now = Date.now, log = (line) => console.error(line) } = {}) {
  let list = null, at = 0, tried = -Infinity, pending = null;
  return (wait = 0) => {
    const t = now();
    if (!pending && !(list && t - at < 86400000) && t - tried >= 600000) {
      tried = t;
      pending = fetchJson(fetchFn, (base || 'https://openrouter.ai') + '/api/v1/models', null)
        .then((body) => {
          const prices = parseOpenRouterPrices(body);
          if (Object.keys(prices).length) { list = { asOf: new Date(t).toLocaleDateString('sv'), prices }; at = t; }
          else log('openrouter prices: bad response');
          return list;
        }, (err) => { log('openrouter prices: ' + categorizeError(err)); return list; })
        .finally(() => { pending = null; });
    }
    if (list || !pending || !(wait > 0)) return Promise.resolve(list);
    let timer;
    return Promise.race([pending, new Promise((resolve) => { timer = setTimeout(resolve, wait, null); })]).finally(() => clearTimeout(timer));
  };
}

// One list of profile-backed accounts; every rollup and poll reads from here.
export const ACCOUNTS = Object.freeze([
  Object.freeze({
    id: 'ollama',
    name: 'Ollama',
    pool: 'ollama',
    origin: 'https://ollama.com',
    noKeyReason: 'no ollama.com key',
    staleMs: STALE_MS,
    keyOrigin: (p) => exactOrigin(p?.baseUrl, 'https://ollama.com'),
    heuristicMatch: isOllamaProfile,
    read: readOllama,
  }),
  Object.freeze({
    id: 'openrouter',
    name: 'OpenRouter',
    pool: 'openrouter',
    origin: 'https://openrouter.ai',
    noKeyReason: 'no openrouter.ai key',
    staleMs: STALE_MS,
    keyOrigin: (p) => exactOrigin(p?.baseUrl, 'https://openrouter.ai'),
    keySpend: true, // its key reports dollars per UTC day, kept in usage-limits.db
    read: readOpenRouter,
  }),
]);

// One profile belongs to one account: exact HTTPS origin wins first; name/port/:cloud heuristics run only when no origin matched.
export const accountOfProfile = (profile) => {
  if (!profile) return null;
  return ACCOUNTS.find((a) => a.keyOrigin(profile)) ?? ACCOUNTS.find((a) => a.heuristicMatch?.(profile)) ?? null;
};

// Cloud pool a profile spends: exact HTTPS origin only, so local/LAN Ollama workers get null.
export const poolOfProfile = (profile) => (profile ? ACCOUNTS.find((a) => a.keyOrigin(profile))?.pool ?? null : null);

// Credential identity for matching a worker against the single polled key per pool without keeping raw keys in memory.
export const credentialHash = (key) => (typeof key === 'string' && key ? createHash('sha256').update(key).digest('hex') : null);
export const hitKeyOf = (accountId, keyHash) => (keyHash ? `${accountId}:${keyHash}` : accountId);

const COMMAND_KEY = 'key comes from a command; read at chat start only';
// Why the usage poll reads no key for an account: null when a saved key is read or no profile uses the account.
export function unreadKeyReason(account, profiles, savedKey) {
  const own = profiles.filter((p) => account.keyOrigin(p));
  if (!own.length || polledKeyHash(account.id, profiles, savedKey)) return null;
  return own.some((p) => p.secret === 'command') ? COMMAND_KEY : account.noKeyReason;
}

// Hash of the first saved key that polls this pool's Usage row, or null when no saved key is polled.
export function polledKeyHash(poolId, profiles, savedKey) {
  const account = ACCOUNTS.find((a) => a.id === poolId);
  if (!account || typeof savedKey !== 'function') return null;
  for (const p of Array.isArray(profiles) ? profiles : []) {
    if (account.keyOrigin(p) && p.secret === 'key') {
      const k = savedKey(p.id);
      if (k) return credentialHash(k);
    }
  }
  return null;
}

const QUOTA_CODES = /^(?:rate_limit|rate_limit_exceeded|rate_limited|too_many_requests|insufficient_quota|quota_exceeded|resource_exhausted|usage_limit_exceeded|usageLimitExceeded)$/i;
// Adapter quota fields and nested quota codes win before a non-429 status can rule a hit out; narrow text fallback runs only without a structured HTTP status.
export function isRateLimitError(error) {
  if (!error) return false;
  const codes = [
    error.data?.errorKind,
    error.data?.codexErrorInfo,
    error.data?.code,
    error.error?.data?.errorKind,
    error.error?.data?.codexErrorInfo,
    error.error?.data?.code,
    error.error?.code,
    error.code,
  ];
  for (const code of codes) {
    if (code === 429 || (typeof code === 'string' && QUOTA_CODES.test(code))) return true;
  }
  const status = Number.isInteger(error.status) ? error.status
    : Number.isInteger(error.httpStatus) ? error.httpStatus
    : Number.isInteger(error.data?.status) ? error.data.status
    : Number.isInteger(error.data?.httpStatus) ? error.data.httpStatus : null;
  if (status !== null) return status === 429;
  const text = String(error.message ?? error);
  return /rate[\s-]?limit|too many requests|quota exceeded|usage limit|you['’]ve hit your\b.{0,40}\blimit\b|http\s*429/i.test(text);
}

export function groupProfilesByAccount(profiles) {
  const list = Array.isArray(profiles) ? profiles : [];
  const buckets = new Map(ACCOUNTS.map((a) => [a.id, []]));
  for (const p of list) {
    const account = accountOfProfile(p);
    if (account) buckets.get(account.id).push(p);
  }
  return ACCOUNTS.flatMap((account) => {
    const matched = buckets.get(account.id);
    return matched.length ? [{ account, profiles: matched }] : [];
  });
}

export function notReportedRow(account, { reason = 'not reported', lastLimitHit = null, profiles = [], spentUsd = null, now = Date.now() } = {}) {
  return {
    name: account.name,
    notReported: true,
    reason,
    lastLimitHit: Number.isFinite(lastLimitHit) ? lastLimitHit : null,
    asOf: now,
    stale: false,
    pool: account.pool,
    sharedWith: [],
    ...(spentUsd && { spentUsd, spent: spentLabel(spentUsd, now) }),
    profiles,
  };
}

// One poll per active account, reusing createPoll (60 s while looking, 10 min idle stop).
export function createAccountUsage({ profiles, savedKey, liveAccounts = () => [], limitHits = () => ({}), onLimitHit = () => {}, onSpend = () => {}, apiOverrides = {}, fetchFn = globalThis.fetch, now = Date.now, log = (line) => console.error(line), wait }) {
  const active = new Map(); // account id -> { poll, reqAc, stopped }
  const known = new Map(); // account id -> { kind, windows?, reason?, at }
  let closed = false;

  // Credential hash owning an account's single Usage row: the polled saved key, or the lone live session key when unpolled.
  function rowKeyHash(accountId, allProfiles, liveList) {
    const polled = polledKeyHash(accountId, allProfiles, savedKey);
    if (polled) return polled;
    const hashes = new Set(liveList.filter((item) => item?.pool === accountId && item.keyHash).map((item) => item.keyHash));
    return hashes.size === 1 ? [...hashes][0] : null;
  }

  function stopOne(id) {
    const entry = active.get(id);
    if (!entry) return Promise.resolve();
    active.delete(id);
    entry.stopped = true;
    entry.reqAc?.abort();
    return entry.poll.close();
  }

  function ensureEntry(account) {
    if (closed) return null;
    if (active.has(account.id)) return active.get(account.id);
    const entry = { reqAc: null, stopped: false, poll: null };
    entry.poll = createPoll({
      name: account.id,
      now,
      log,
      ...(wait && { wait }),
      close: () => { entry.reqAc?.abort(); },
      async read() {
        if (closed || entry.stopped) throw makeError('aborted');
        // Synchronous pick: check exact origin, read one stored key, and start the fetch with no await in between.
        const group = groupProfilesByAccount(profiles()).find((g) => g.account.id === account.id);
        if (!group) throw makeError('no configured profiles');
        const originProfiles = group.profiles.filter((p) => account.keyOrigin(p));
        let key = null;
        for (const p of originProfiles) {
          if (p.secret === 'key') {
            const k = savedKey ? savedKey(p.id) : null;
            if (k) { key = k; break; }
          }
        }
        if (!key) {
          const reason = originProfiles.some((p) => p.secret === 'command')
            ? COMMAND_KEY
            : account.noKeyReason;
          if (!closed && !entry.stopped) known.set(account.id, { kind: 'notReported', reason, at: now(), keyHash: null });
          return { notReported: true, reason };
        }
        const reqAc = new AbortController();
        entry.reqAc = reqAc;
        const sentAt = now();
        const pending = account.read(key, { fetchFn, base: apiOverrides[account.id], signal: reqAc.signal, now });
        try {
          const result = await pending;
          if (closed || entry.stopped || reqAc.signal.aborted) throw makeError('aborted');
          const at = now(), whole = !crossedReset(sentAt, at), spentUsd = result.spentUsd && whole && result.spentUsd;
          if (result.keyUsd && whole) onSpend({ provider: account.id, keyHash: credentialHash(key), ...result.keyUsd, at });
          known.set(account.id, result.windows
            ? { kind: 'ok', windows: result.windows, ...(spentUsd && { spentUsd }), at, keyHash: credentialHash(key) }
            : { kind: 'notReported', reason: result.reason ?? 'not reported', ...(spentUsd && { spentUsd }), at, keyHash: credentialHash(key) });
          return result;
        } catch (err) {
          if (closed || entry.stopped || reqAc.signal.aborted) throw makeError('aborted');
          if (err?.httpStatus === 429) onLimitHit(hitKeyOf(account.id, credentialHash(key)));
          const cat = categorizeError(err);
          known.set(account.id, { kind: 'notReported', reason: cat, at: now(), keyHash: credentialHash(key) });
          throw makeError(cat);
        } finally {
          if (entry.reqAc === reqAc) entry.reqAc = null;
        }
      },
    });
    active.set(account.id, entry);
    return entry;
  }

  return {
    read(look = true) {
      const allProfiles = profiles();
      const groups = groupProfilesByAccount(allProfiles);
      const activeIds = new Set(groups.map((g) => g.account.id));
      if (!closed) {
        for (const id of [...active.keys()]) {
          if (!activeIds.has(id)) { known.delete(id); void stopOne(id); }
        }
      }
      const liveList = Array.isArray(liveAccounts()) ? liveAccounts() : [];
      const hits = limitHits() ?? {};
      const out = {};
      const t = now();
      for (const { account, profiles: groupProfiles } of groups) {
        const names = groupProfiles.map((p) => p.name);
        if (!closed) {
          const entry = ensureEntry(account);
          if (entry) { if (look) entry.poll.look(); else entry.poll.peek(); }
        }
        // An outcome counts only for the key it was read with: after a key change the row waits for the new key's poll.
        const read = known.get(account.id);
        const latest = read && read.keyHash === polledKeyHash(account.id, allProfiles, savedKey) ? read : null;
        const kHash = rowKeyHash(account.id, allProfiles, liveList);
        const hitKey = kHash ? hitKeyOf(account.id, kHash) : null;
        const hit = hitKey && Number.isFinite(hits[hitKey]) ? hits[hitKey] : null;
        if (latest?.kind === 'ok') {
          out[account.id] = {
            name: account.name,
            ...latest.windows,
            ...(latest.spentUsd && { spentUsd: latest.spentUsd, spent: spentLabel(latest.spentUsd, latest.at) }),
            asOf: latest.at,
            stale: !(t - latest.at <= account.staleMs),
            pool: account.pool,
            sharedWith: [],
            profiles: names,
            lastLimitHit: hit,
          };
        } else {
          const originProfiles = groupProfiles.filter((p) => account.keyOrigin(p));
          const defaultReason = originProfiles.some((p) => p.secret === 'key')
            ? 'not reported yet'
            : originProfiles.some((p) => p.secret === 'command')
              ? COMMAND_KEY
              : account.noKeyReason;
          const reason = latest?.reason ?? defaultReason;
          out[account.id] = notReportedRow(account, { reason, lastLimitHit: hit, profiles: names, spentUsd: latest?.spentUsd, now: latest?.at ?? t });
        }
      }
      // Keep a hit-only row for any pool still spent by a live session after its profile was edited away; start no poll.
      for (const account of ACCOUNTS) {
        if (activeIds.has(account.id)) continue;
        if (!liveList.some((item) => item?.pool === account.id)) continue;
        const kHash = rowKeyHash(account.id, allProfiles, liveList);
        const hitKey = kHash ? hitKeyOf(account.id, kHash) : null;
        const hit = hitKey && Number.isFinite(hits[hitKey]) ? hits[hitKey] : null;
        out[account.id] = notReportedRow(account, { reason: 'profile changed; active chat still running', lastLimitHit: hit, profiles: [], now: hit ?? t });
      }
      return out;
    },
    close() {
      closed = true;
      return Promise.all([...active.keys()].map((id) => stopOne(id)));
    },
  };
}
