// The plan limits (5 h and 7 d used %) as Claude Code and Codex record them, never estimated. Claude: the newest of the
// daemon's own poll (claude-usage.mjs), a P9 Claude chat's live reading, the last saved status-line input (if a
// status-line script saves one) and .claude.json cachedUsageUtilization (written when /usage or the usage panel runs).
// Codex: the newest rate_limits event in the session logs under CODEX_HOME (written every turn). Also each agent's
// folders (agentDirs) and Claude's auto-compact window (claudeWindow, P5).
import { open, readFile, readdir, stat } from 'node:fs/promises';
import path from 'node:path';
import { CATALOG } from './agents.mjs';
import { paceOf } from '../../packages/protocol/index.mjs';

const TAIL = 512 * 1024; // token_count events come every turn, so the last one is near the end of a rollout file
const seconds = (value) => typeof value === 'string' ? Date.parse(value) / 1000 : value > 1e12 ? value / 1000 : value;
// windowMins: how long the window is, so a reader can tell how far through it the clock is (the pace mark).
function windowOf(used, resets, windowMins) {
  if (!Number.isFinite(used) || used < 0) return null;
  const at = seconds(resets);
  return { usedPercent: used, resetsAt: Number.isFinite(at) ? Math.round(at * 1000) : null, windowMins };
}
// { five_hour: {...}, seven_day: {...} } with used_percentage / used_percent / utilization, as usage.py accepts.
function claudeWindows(limits) {
  const one = (w, mins) => w && typeof w === 'object' ? windowOf(w.used_percentage ?? w.used_percent ?? w.utilization, w.resets_at ?? w.resetsAt, mins) : null;
  const fiveHour = one(limits?.five_hour, 300), sevenDay = one(limits?.seven_day, 10080);
  if (!fiveHour && !sevenDay) return null;
  // The week windows some plans count per model family (only the daemon's own poll carries them): shown when present.
  // A window may carry its own name (AGY's groups, agy-usage.mjs); group names the main 5 h and weekly reading.
  const models = Object.entries(limits).flatMap(([key, w]) => { const m = /^(seven_day|five_hour)_([a-z0-9]{1,20})$/.exec(key), name = m?.[2], found = name && one(w, m[1] === 'five_hour' ? 300 : 10080); return found ? [{ name: typeof w.name === 'string' ? w.name.slice(0, 60) : name, ...found }] : []; });
  return { fiveHour, sevenDay, ...(models.length ? { models } : {}), ...(typeof limits.group === 'string' ? { group: limits.group.slice(0, 60) } : {}) };
}

async function claude(claudeJson, statusLine, live, polled) {
  const found = [];
  // The daemon's own poll (claude-usage.mjs): utilization is already a percent there.
  const asked = polled && claudeWindows(polled.windows);
  if (asked && Number.isFinite(polled.at)) found.push({ ...asked, asOf: polled.at });
  // A P9 Claude chat's own reading (utilization is a fraction there); usage.py's sources are only as fresh as /usage or a status line.
  const scaled = (w) => w && typeof w === 'object' && typeof w.utilization === 'number' ? { ...w, utilization: Math.round(w.utilization * 1000) / 10 } : null;
  const windows = live && claudeWindows({ five_hour: scaled(live.windows.five_hour), seven_day: scaled(live.windows.seven_day) });
  if (windows && Number.isFinite(live.at)) found.push({ ...windows, asOf: live.at });
  try {
    const windows = claudeWindows(JSON.parse(await readFile(statusLine, 'utf8')).rate_limits);
    if (windows) found.push({ ...windows, asOf: (await stat(statusLine)).mtimeMs });
  } catch {}
  try {
    const cached = JSON.parse(await readFile(claudeJson, 'utf8')).cachedUsageUtilization;
    const windows = claudeWindows(cached?.utilization);
    if (windows && Number.isFinite(cached.fetchedAtMs)) found.push({ ...windows, asOf: cached.fetchedAtMs });
  } catch {}
  return found.sort((a, b) => b.asOf - a.asOf)[0] ?? null;
}

// Newest rollout files first (sessions/YYYY/MM/DD/*.jsonl); the first with a rate_limits event wins.
const tails = new Map(); // ponytail: never evicts (one small entry per rollout file read); cap it if the daemon runs for months
async function lastLimits(file) {
  const info = await stat(file), key = info.size + ':' + info.mtimeMs;
  if (tails.get(file)?.key === key) return tails.get(file).found;
  const handle = await open(file, 'r');
  let text;
  try {
    const length = Math.min(info.size, TAIL), buffer = Buffer.alloc(length);
    await handle.read(buffer, 0, length, info.size - length);
    text = buffer.toString('utf8');
  } finally { await handle.close(); }
  let found = null;
  for (const line of text.split('\n').reverse()) {
    if (!line.includes('"rate_limits"')) continue;
    try {
      const event = JSON.parse(line), limits = event.payload?.rate_limits;
      if (!limits) continue;
      const byMinutes = (minutes) => [limits.primary, limits.secondary].find((w) => w?.window_minutes === minutes);
      const five = byMinutes(300), week = byMinutes(10080);
      found = { fiveHour: five ? windowOf(five.used_percent, five.resets_at, 300) : null, sevenDay: week ? windowOf(week.used_percent, week.resets_at, 10080) : null, asOf: Date.parse(event.timestamp) || info.mtimeMs };
      if (found.fiveHour || found.sevenDay) break;
      found = null;
    } catch {} // a line cut by the tail window, or malformed
  }
  tails.set(file, { key, found });
  return found;
}
// The daemon's own read (codex-usage.mjs), in the session files' shape: the window is told by its length, not its slot.
function codexPolledLimits(polled) {
  if (!polled || !Number.isFinite(polled.at)) return null;
  const byMinutes = (minutes) => [polled.windows?.primary, polled.windows?.secondary].find((w) => w && typeof w === 'object' && w.windowDurationMins === minutes);
  const five = byMinutes(300), week = byMinutes(10080);
  const found = { fiveHour: five ? windowOf(five.usedPercent, five.resetsAt, 300) : null, sevenDay: week ? windowOf(week.usedPercent, week.resetsAt, 10080) : null, asOf: polled.at };
  return found.fiveHour || found.sevenDay ? found : null;
}
async function codexFiles(codexHome) {
  const names = async (dir) => (await readdir(dir).catch(() => [])).sort().reverse();
  const root = path.join(codexHome, 'sessions');
  // The last 3 day folders by name, then every rollout in them newest-modified first: a session resumed today keeps its
  // old day's folder, so folder names alone would read a stale file.
  const dirs = [];
  walk: for (const year of await names(root)) for (const month of await names(path.join(root, year))) for (const day of await names(path.join(root, year, month))) {
    dirs.push(path.join(root, year, month, day));
    if (dirs.length === 3) break walk;
  }
  const files = [];
  for (const dir of dirs) for (const name of await names(dir)) if (name.endsWith('.jsonl')) files.push({ file: path.join(dir, name), at: (await stat(path.join(dir, name)).catch(() => ({ mtimeMs: 0 }))).mtimeMs });
  for (const { file } of files.sort((a, b) => b.at - a.at).slice(0, 20)) { // ponytail: gives up after 20 rollouts with no rate_limits event
    const found = await lastLimits(file).catch(() => null);
    if (found) return found;
  }
  return null;
}

// Where each agent keeps its files: CLAUDE_CONFIG_DIR and CODEX_HOME when set, else the defaults under home. Claude
// Code keeps .claude.json inside CLAUDE_CONFIG_DIR when that is set, and beside the folder (in home) when it is not.
export const agentDirs = (home, env = process.env) => ({
  claudeDir: env.CLAUDE_CONFIG_DIR || path.join(home, '.claude'), claudeJson: path.join(env.CLAUDE_CONFIG_DIR || home, '.claude.json'),
  codexHome: env.CODEX_HOME || path.join(home, '.codex'),
  agyDir: env.AGY_CONFIG_DIR || path.join(home, '.gemini', 'antigravity-cli') });

// P5: Claude Code compacts a chat once it holds CLAUDE_CODE_AUTO_COMPACT_WINDOW tokens when that is set (in its own
// environment or its settings.json "env"), so that is the chat's real window; the agent reports the model's full one.
// Only the number leaves this function.
export async function claudeWindow(claudeDir, env = process.env) {
  const tokens = (value) => { const n = Number(value); return Number.isSafeInteger(n) && n > 0 ? n : null; };
  if (tokens(env.CLAUDE_CODE_AUTO_COMPACT_WINDOW)) return tokens(env.CLAUDE_CODE_AUTO_COMPACT_WINDOW);
  try { return tokens(JSON.parse(await readFile(path.join(claudeDir, 'settings.json'), 'utf8'))?.env?.CLAUDE_CODE_AUTO_COMPACT_WINDOW); } catch { return null; }
}

// CAT-1a: one reader per catalog usage id, called as reader({ home, polled, live, ...paths }) with that agent's own poll
// and live reading. The paths (statusLine, claudeJson, codexHome) are overrides for tests; each reader takes its own.
export const READERS = Object.freeze({
  'claude-json': ({ home, polled, live, claudeJson = agentDirs(home).claudeJson, statusLine = path.join(home, '.cache', 'icm-usage', 'last-statusline.json') }) => claude(claudeJson, statusLine, live, polled),
  // Codex: the newest reading wins, the daemon's own read or this computer's session files.
  'codex-files': async ({ home, polled, codexHome = agentDirs(home).codexHome }) => {
    const files = await codexFiles(codexHome), asked = codexPolledLimits(polled);
    return asked && (!files || asked.asOf >= files.asOf) ? asked : files;
  },
  // Antigravity (AGY): no local rate-limit file; the newest of the daemon's /usage poll (agy-usage.mjs) and a chat's own reading.
  'agy-live': ({ live, polled }) => {
    const read = (r) => r && Number.isFinite(r.at) && claudeWindows(r.windows) ? { ...claudeWindows(r.windows), asOf: r.at } : null;
    const a = read(polled), b = read(live);
    return a && (!b || a.asOf >= b.asOf) ? a : b;
  },
});

// One key per catalog agent: polled and live are keyed by agent id. Each reading carries stale (older than its reader's
// staleMs), pool (the plan it counts against) and sharedWith (the other catalog agents on that pool, named whether or not they
// have a reading: a partner signed out still shares the plan). A missing reader or one that throws gives null for that agent only.
export async function planLimits({ home, polled = {}, live = {}, catalog = CATALOG, readers = READERS, now = Date.now(), ...paths }) {
  const one = async (agent) => {
    const read = Object.hasOwn(readers, agent.usage.reader) ? readers[agent.usage.reader] : null;
    const found = read && await Promise.resolve().then(() => read({ ...paths, home, polled: polled[agent.id] ?? null, live: live[agent.id] ?? null })).catch(() => null);
    return found ? { ...found, stale: !(now - found.asOf <= agent.usage.staleMs), pool: agent.usage.pool,
      sharedWith: catalog.filter((b) => b.id !== agent.id && b.usage.pool === agent.usage.pool).map((b) => b.id) } : null;
  };
  return Object.fromEntries(await Promise.all(catalog.map(async (agent) => [agent.id, await one(agent)])));
}

// USE-1: the pace mark of one window, the Usage page's own (packages/protocol paceOf, CAT-2) on the window's own length;
// null with no reset ahead or no length.
export const paceState = (w, now = Date.now()) => paceOf(w, 0, now)?.state ?? null;

// USE-1: the plan_usage tool's answer from /usage's limits: one key per catalog agent (null when nothing is recorded or it
// is signed out), each window with its pace, and ageMs, how old the reading is. Numbers and P9's own words only.
// sizes (plan-size.mjs): each provider's learned size; a reading gets size ({ unitsPerPercent, days } or null: not known yet)
// and workLeft (its 7-day % left times unitsPerPercent; null with no size, no 7-day window or a stale reading).
export function usageReport(limits, now = Date.now(), sizes = {}) {
  const sized = (id, r) => { const size = sizes?.[id] ?? null, week = r.sevenDay?.usedPercent;
    return { size, workLeft: size && !r.stale && Number.isFinite(week) ? Math.round(Math.max(0, 100 - week) * size.unitsPerPercent) : null }; };
  const paced = (w) => w && typeof w === 'object' && Number.isFinite(w.usedPercent) ? { ...w, pace: paceState(w, now) } : w;
  const { signedOut = [], ...agents } = limits ?? {};
  return { providers: Object.fromEntries(Object.entries(agents).map(([id, r]) => [id, r && { ...Object.fromEntries(Object.entries(r)
    .map(([k, v]) => [k, Array.isArray(v) ? v.map(paced) : paced(v)])), ageMs: Math.max(0, now - r.asOf), ...sized(id, r) }])), signedOut };
}

// Room left on a plan_usage reading: 100 less its fuller plan-wide window (not a per-model week), rounded; null for none,
// a stale one, or one with neither window read.
export const roomOf = (r) => { const used = r && !r.stale ? [r.fiveHour, r.sevenDay].filter((w) => Number.isFinite(w?.usedPercent)).map((w) => w.usedPercent) : [];
  return used.length ? Math.round(Math.max(0, 100 - Math.max(...used))) : null; };
// Why a named agent takes no work now (signed out, or a fresh reading at 0% left), or null. limits: GET /usage's.
export const noRoom = (limits, id) => ((limits?.signedOut ?? []).includes(id) ? { why: 'signed-out', detail: `${id} is signed out. Name another provider (plan_usage), or ask the user to sign in.` }
  : roomOf(limits?.[id]) === 0 ? { why: 'no-room', detail: `${id} has 0% of its plan left. Name another provider (plan_usage).` } : null);
