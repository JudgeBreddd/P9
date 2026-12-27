// P9 manages its own memory before its cap. On Linux the service and every chat's scope share p9.slice and
// its cap (memory-limit.mjs); at the cap the kernel holds every P9 process up while it reclaims, and the daemon answers
// slowly or not at all. Every check reads the slice's files and judges by the working set, anon: the file cache counted
// in memory.current is dropped by the kernel on demand, so a big chat database's cache alone never acts, and swap is not
// counted by memory.high or memory.max, so chats already swapped out never act either (the log still carries swap).
// Past NEAR of the cap it stops the least recently used quiet chat (idle-stop.mjs, oldest: 1; a stopped chat resumes
// on its next message; with the idle stop set to Never, only from AT of the cap: server.mjs), says so to every screen
// through the chat event feed (state(), server.mjs puts it on /chat/events: the app, /next and the phone all read it)
// and writes a P9_MEMORY line to the service log with the pressure, what ran and the event loop's delay.
// It keeps a once-a-minute history of the same figures, the last 24 h (history(),
// GET /memory), so a stall that has passed can still be read. Windows and macOS have no slice: the reading is
// the sum of P9's own programs (own-programs.mjs) with no cap, no cache and no swap to push to, so of all below only the
// stop of idle chats for the machine and the named cause act there. No reading (Linux, not under systemd): it watches
// only the event loop.
// health(): every reading that is wrong, for the screens to say once when it goes wrong and once when it is back
// (/chat/events carries it as health): the working set past NEAR (the notice above), the total with its cache at AT of
// the cap (the kernel throttles P9 while it reclaims; only the stop rule above counts the working set), and the event
// loop SLOW (the log's slow mark) in two checks in a row, so one long task alone says nothing; plus P9's one-off failures
// (failures.mjs).
// Before the cap: past RECLAIM of it, the total with its cache, the guard writes the overshoot down to SHED to the slice's
// memory.reclaim, so the kernel drops file cache then and P9 never reaches the cap's throttle. It asks for no more than the
// inactive file cache (not tmpfs, which cannot be dropped, nor the hot cache P9 is using), with swappiness=0: file cache
// only, never program memory; an older kernel without that key gets the bare amount, which its reclaim takes from that
// inactive cache first. Each reclaim is a P9_MEMORY line with reclaimed; a total still at the
// cap after it is the total notice above, said once. No memory.reclaim (a kernel before 5.19): nothing; a write the
// kernel refuses: logged once; either way the kernel is left to it as before.
// It gives memory back to the machine too (readMachine): when the RAM left for every other program falls under the reserve
// (memory-limit.mjs), or programs wait for memory (pressure) while little is left, it drops P9's idle file cache, then
// pushes idle chats' memory to swap, oldest first, and only while P9 is over its normal share stops idle chats, one per
// check. It reads again after every step and stops as soon as the reserve is back. Near P9's own cap the order is the same.
// Pressure alone stops no chat: reclaiming memory raises it by itself.
// A chat that grew by most of what P9 grew by is named with its biggest command (chat-command.mjs), on the screens and once
// to its agent. When the idle chats together could not cover that growth they stay, except in the last step before the
// kernel acts (AT of the cap, or a quarter of the reserve left). A working chat is never stopped, nor is a command.
// Never here: a lower memory.max, which makes the kernel end P9's programs, or a memory.high on the slice, which slows the
// daemon with them.
// ponytail: a fill faster than one check (FAST while P9 or the machine is tight) reaches the cap first; no request timer, only
// the event loop's delay; a process holding many chats has one scope for all, so it is neither swapped nor named.
import { readFile, open } from 'node:fs/promises';
import { constants } from 'node:fs';
import path from 'node:path';
import { monitorEventLoopDelay } from 'node:perf_hooks';
import { failures } from './failures.mjs';
import { AUTOMATIC, reserveOf, shareOf } from './memory-limit.mjs';

export const NEAR = 0.8, AT = 0.95, RECLAIM = 0.85, SHED = 0.7, RING = 1440, MINUTE = 60_000, SLOW = 1000;
// Notices end a little below where they start, so a reading on the line says nothing twice.
const NEAR_END = 0.75, AT_END = 0.9;
// Checks: every FAST ms while P9 is over TIGHT of its cap (with none, of the automatic one) or the machine is within half a reserve of its own.
export const FAST = 2000, TIGHT = 0.6;
export const PRESSED = 10; // percent of the last 10 s some program waited for memory
const MB = 2 ** 20, LEAST_ASK = 64 * MB, CHUNK = 128 * MB, PUSH_MS = 1500, WINDOW = 60_000, GROWTH = 256 * MB;
const GB = (n) => (n / 2 ** 30).toFixed(1) + ' GB';

// One reading of the slice folder, or null when it has no memory.stat. cap: the lower of memory.high and memory.max
// ('max' = none), so a MemoryHigh set above MemoryMax still acts before the kernel's kill. held: all the kernel cannot drop, so
// also what is in tmpfs (counted as file) and the kernel's own memory.
export async function readSlice(dir) {
  const read = (name) => readFile(path.join(dir, name), 'utf8').catch(() => null);
  const [stat, current, high, max, swapped, pressure] = await Promise.all(['memory.stat', 'memory.current', 'memory.high', 'memory.max', 'memory.swap.current', 'memory.pressure'].map(read));
  if (stat == null) return null;
  const count = (text) => (/^\d+$/.test(text?.trim() ?? '') ? Number(text.trim()) : null);
  const field = (key) => Number(new RegExp(`^${key} (\\d+)$`, 'm').exec(stat)?.[1] ?? 0);
  const anon = field('anon'), swap = count(swapped) ?? 0;
  const caps = [count(high), count(max)].filter((n) => n != null);
  const file = field('file'), total = count(current);
  return { working: anon, anon, swap, file, inactive: field('inactive_file'), current: total,
    held: Math.max(anon, (total ?? 0) - Math.max(0, file - field('shmem')) - field('slab_reclaimable')), cap: caps.length ? Math.min(...caps) : null,
    pressure: Number(/^some avg10=([\d.]+)/m.exec(pressure ?? '')?.[1] ?? NaN) };
}

// The whole machine: its RAM, what programs can still take of it, free swap and how much programs wait for memory. In a
// container with its own limit that limit is the machine. null when it cannot be read.
export async function readMachine({ proc = '/proc', cgroup = '/sys/fs/cgroup' } = {}) {
  const read = (file) => readFile(file, 'utf8').catch(() => '');
  const [info, pressure, max, current, stat] = await Promise.all([path.join(proc, 'meminfo'), path.join(proc, 'pressure', 'memory'),
    ...['memory.max', 'memory.current', 'memory.stat'].map((name) => path.join(cgroup, name))].map(read));
  const kb = (key) => Number(new RegExp(`^${key}:\\s+(\\d+) kB$`, 'm').exec(info)?.[1] ?? NaN) * 1024;
  let total = kb('MemTotal'), available = kb('MemAvailable');
  if (!(total > 0) || !(available >= 0)) return null;
  const limit = Number(max.trim() || NaN);
  if (limit < total) { total = limit; available = Math.max(0, Math.min(available, limit - Number(current) + Number(/^inactive_file (\d+)$/m.exec(stat)?.[1] ?? 0))); }
  return { total, available, swapFree: kb('SwapFree') || 0, pressure: Number(/^some avg10=([\d.]+)/m.exec(pressure)?.[1] ?? 0) };
}

// Asks the kernel to drop bytes of the slice's memory: file cache only when keyed (swappiness=0). Throws the write's error
// (EAGAIN: it dropped less than asked).
export async function writeReclaim(dir, bytes, keyed, swappiness = 0) {
  const file = await open(path.join(dir, 'memory.reclaim'), constants.O_WRONLY);
  try { await file.write(keyed ? `${bytes} swappiness=${swappiness}` : String(bytes)); } finally { await file.close(); }
}

// act(level, except): stops the oldest quiet chat that is not except, returns { stopped: [{ id, title }], live: [{ id, state }] }. level: 'near' or 'at'
// (server.mjs stops nothing at 'near' when the idle stop is set to Never).
// lag(): the event loop's longest delay since the last check, in ms (null: not measured); a test passes its own.
// reclaim(bytes, keyed): writeReclaim on the slice; a test passes its own. push(folder, bytes, keyed): the same on one chat's
// scope, its program memory first (swappiness=200).
// machine(): readMachine, or null to watch only P9's own cap. scopes(): the live chats, [{ id, title, unit }]. idle(): the ids
// that may be stopped, oldest first. whole() and part(folder): what P9 and one chat hold, shaped as readSlice; with no slice a
// chat's unit stands for its folder. command(folder): a chat's biggest command, { pid, start, text, bytes } or null.
// tell(id, text): a line for that chat's agent. settleMs: the wait after a stop, for its memory to come back before the next.
export function startMemoryGuard({ dir, whole = async () => (dir ? readSlice(dir) : null), part = readSlice, act, everyMs = 15_000, now = Date.now, log = (line) => console.error(JSON.stringify(line)), lag,
  reclaim = (bytes, keyed) => writeReclaim(dir, bytes, keyed), push = (folder, bytes, keyed) => writeReclaim(folder, bytes, keyed, 200),
  machine = async () => null, scopes = () => [], idle = () => [], command = async () => null, tell = () => {}, settleMs = everyMs > 0 ? 4000 : 0 }) {
  const ring = [], health = {};
  let keyed = true, reclaimOff = false, shown = null, level = 'fine', logged = 0, timer = null, loop = null, busy = false, slow = 0, quick = 0;
  let pushKeyed = true, looped = -Infinity, delay = null, asked = -Infinity, stoppedAt = -Infinity, tight = false, closed = false, held = null;
  const told = new Set(); // the chats named since P9 and the machine last had room
  const seen = new Map(), spent = new Map(); // a scope's (or the slice's, '', or the machine's) sizes over WINDOW; what a push could not move
  const levelOf = (r, was = 'fine') => { const share = r?.cap ? r.working / r.cap : 0;
    return share >= (was === 'at' ? AT_END : AT) ? 'at' : share >= (was === 'fine' ? NEAR : NEAR_END) ? 'near' : 'fine'; };
  // How much a size grew over the last minute, from its lowest there.
  const grew = (key, at, bytes) => {
    const list = (seen.get(key) ?? []).filter((x) => at - x.at < WINDOW);
    list.push({ at, bytes }); seen.set(key, list);
    return bytes - Math.min(...list.map((x) => x.bytes));
  };
  // One episode of a reading: its notice is made once when on() and once more (back) when off(); a reading in between
  // changes nothing. A wrong that bad() leaves unsaid is held quietly and asked again next reading; its return says nothing.
  const episode = (key, on, off, bad, back) => {
    const was = health[key], wrong = was && !was.back;
    if ((!wrong || was.quiet) && on) health[key] = bad() || { quiet: true };
    else if (wrong && off) { if (was.quiet) delete health[key]; else health[key] = { ...back(), back: true }; }
  };
  const check = async () => {
    if (busy) return;
    busy = true;
    try {
      const at = now();
      let [r, m] = await Promise.all([whole(), machine()]), reclaimed = null;
      const free = m ? reserveOf(m.total) : 0;
      const short = () => (m ? Math.max(0, free - m.available) : 0);
      const pressed = !!m && !short() && m.pressure >= PRESSED && m.available < 2 * free && at - asked >= 15_000;
      let pushed = 0;
      const lacking = () => short() || (pressed ? Math.max(0, 2 * CHUNK - pushed) : 0);
      if (pressed) asked = at;
      // 1. The file cache: the total past RECLAIM of the cap goes down to SHED, before the kernel throttles P9 to free it
      // (header); a short machine gets what it lacks.
      const over = r?.cap && r.current >= RECLAIM * r.cap ? r.current - Math.round(SHED * r.cap) : 0;
      const want = Math.max(over, r && Math.min(lacking(), r.inactive) >= LEAST_ASK ? lacking() : 0);
      if (r?.current != null && !reclaimOff && want > 0) {
        const before = r.current;
        let bytes = 0, error = null;
        const ask = async () => { bytes = Math.round(Math.min(want, r.inactive)); if (bytes > 0) await reclaim(bytes, keyed); };
        try { await ask(); } catch (e) {
          // A kernel without swappiness= refuses the key: the bare amount from then on.
          if (e.code === 'EINVAL' && keyed) { keyed = false; await ask().catch((e2) => { error = e2.code || 'failed'; }); }
          else error = e.code || 'failed';
        }
        // EAGAIN: it dropped less than asked. ENOENT: no memory.reclaim, off quietly. Anything else: off, logged once.
        if (error && error !== 'EAGAIN') reclaimOff = true;
        if (error !== 'ENOENT' && (bytes > 0 || reclaimOff)) {
          r = (await whole()) ?? r; m = (m && await machine()) ?? m;
          reclaimed = { reclaimed: before - r.current, reclaimAsked: bytes, ...(!keyed && { reclaimKeyed: false }), ...(reclaimOff && { reclaimError: error }) };
        }
      }
      // The event loop, on every install (no slice too), once per everyMs: late by SLOW or more in two readings in a row is
      // slow; under it in two in a row is back.
      const loopWas = health.loop;
      if (at - looped >= everyMs) {
        looped = at;
        delay = lag ? lag() : loop ? Math.round(loop.max / 1e6) : null;
        loop?.reset();
        slow = delay >= SLOW ? slow + 1 : 0; quick = delay != null && delay < SLOW ? quick + 1 : 0;
      }
      episode('loop', slow >= 2, quick >= 2, () => ({ at, kind: 'P9', level: 'warn',
        txt: `P9 is answering slowly: it fell up to ${(delay / 1000).toFixed(1)} s behind. Screens and chats lag. Stop chats you are not using; if it goes on, restart P9 (Settings > Maintenance > Restart daemon).`, restart: true }),
      () => ({ at, kind: 'P9', level: 'ok', txt: 'P9 is answering at normal speed again.' }));
      // Memory only where P9's own use can be read. Where it cannot there is no P9_MEMORY line, so the service log gets
      // one P9_SLOW line when the slow notice is made and one when it is back.
      if (!r) { if (health.loop !== loopWas && !health.loop?.quiet) log({ event: 'P9_SLOW', back: !!health.loop?.back, loopDelayMs: delay }); return; }
      const chats = (await Promise.all(scopes().map(async (c) => { const folder = dir ? path.join(dir, c.unit + '.scope') : c.unit, size = await part(folder); return size && { ...c, folder, anon: size.anon, bytes: size.anon + size.swap }; }))).filter(Boolean);
      for (const map of [seen, spent]) for (const key of map.keys()) if (key && key !== 'machine' && !chats.some((c) => c.unit === key)) map.delete(key);
      const inNeed = () => levelOf(r) !== 'fine' || lacking() > 0;
      const all = grew('', at, r.working + r.swap), lost = m ? grew('machine', at, m.total - m.available) : 0;
      const grown = chats.map((c) => ({ ...c, growth: grew(c.unit, at, c.bytes) })).sort((a, b) => b.growth - a.growth)[0];
      // The chat that took most of it: of P9's own growth, and of what the machine lost when only the machine is short. It stays
      // the cause while it keeps that memory, also after it stops growing.
      if (inNeed() && grown?.growth >= GROWTH && grown.growth >= Math.max(all, levelOf(r) === 'fine' ? lost : 0) / 2) {
        const now = chats.find((c) => c.unit === held?.unit);
        if (!now || grown.unit === held.unit ? !now : grown.growth > now.bytes - held.base) held = { unit: grown.unit, base: grown.bytes - grown.growth };
      }
      const holder = held && inNeed() ? chats.find((c) => c.unit === held.unit && c.bytes - held.base >= GROWTH) : null;
      const cause = holder ? { ...holder, growth: holder.bytes - held.base, command: await command(holder.folder).catch(() => null) } : null;
      const own = levelOf(r, level) !== 'fine'; // P9 near its own limit, before a push below can bring it back under
      // 2. Idle chats' memory to swap, a piece at a time. A chat whose memory the kernel would not move is left until it grows.
      const quiet = inNeed() ? idle().map((id) => chats.find((c) => c.id === id)).filter(Boolean) : [];
      const movable = (c) => (m?.swapFree ?? 0) >= CHUNK && c.anon >= LEAST_ASK && !(c.anon <= (spent.get(c.unit) ?? 0) + LEAST_ASK);
      const wanted = () => Math.max(levelOf(r) === 'fine' ? 0 : r.working - SHED * r.cap, lacking());
      const until = performance.now() + PUSH_MS;
      for (const c of quiet) while (wanted() > 0 && movable(c) && performance.now() < until) {
        const before = c.anon, bytes = Math.round(Math.min(CHUNK, Math.max(LEAST_ASK, wanted()), c.anon));
        let failed = false;
        try { await push(c.folder, bytes, pushKeyed); }
        catch (e) { if (e.code === 'EINVAL' && pushKeyed) { pushKeyed = false; continue; } failed = true; }
        c.anon = (await part(c.folder))?.anon ?? 0;
        pushed += Math.max(0, before - c.anon);
        if (failed || before - c.anon < bytes / 4) spent.set(c.unit, c.anon);
        [r, m] = [(await whole()) ?? r, (await machine()) ?? m];
      }
      // 3. Stop one idle chat: near P9's own cap, or for the machine while P9 is over its normal share. Not while a push can
      // still free memory, and not when one chat's growth is more than the idle chats hold, except as the last step.
      const near = levelOf(r), hungry = short() > 0 && r.current != null && r.current - r.inactive > shareOf(m.total, r.cap ?? Infinity);
      const last = near === 'at' || (hungry && m.available < free / 4);
      const spare = quiet.some(movable), beyond = !!cause && cause.growth > quiet.reduce((n, c) => n + (c.id === cause.id ? 0 : c.anon), 0);
      const may = (near !== 'fine' || hungry) && (last || (!spare && !beyond)) && at - stoppedAt >= settleMs;
      const { stopped = [], live = [] } = !may ? {} : (() => { try { return act(last ? 'at' : 'near', cause?.command ? cause.id : null); } catch { return {}; } })();
      if (stopped.length) stoppedAt = at;
      const top = r.cap ?? (m ? (AUTOMATIC / 100) * m.total : null);
      tight = (!!top && r.current >= TIGHT * top) || (!!m && m.available < 1.5 * free);
      const was = level;
      level = levelOf(r, was);
      const newCause = !!cause && !told.has(cause.unit);
      if (cause) told.add(cause.unit); else if (level === 'fine' && (!m || m.available >= 1.2 * free)) { told.clear(); held = null; }
      const because = cause ? ` "${cause.title || 'An untitled chat'}" grew by ${GB(cause.growth)}${cause.command ? `; its command ${cause.command.text} uses the most, ${GB(cause.command.bytes)}` : ''}.` : '';
      const causeFields = cause ? { chat: cause.id, ...(cause.command && { command: { pid: cause.command.pid, start: cause.command.start, text: cause.command.text } }) } : {};
      const names = stopped.map((c) => c.title || 'untitled').join(', ');
      const didStop = stopped.length ? ` It stopped ${stopped.length === 1 ? 'an idle chat' : stopped.length + ' idle chats'} to free memory (${names}); a message resumes it.` : '';
      if (newCause) try { tell(cause.id, `${own ? 'P9' : 'This computer'} is low on memory. This chat's programs grew by ${GB(cause.growth)} in the last minute${cause.command ? `; ${cause.command.text} (pid ${cause.command.pid}) uses the most, ${GB(cause.command.bytes)}` : ''}. P9 does not stop it. If you do not need all of that in memory at once, stop it and read the data in smaller pieces.`); } catch { /* the screens still say it */ }
      if (!ring.length || at - ring.at(-1).at >= MINUTE) { ring.push({ at, ...r, loopDelayMs: delay }); if (ring.length > RING) ring.shift(); }
      // The log: every change of level, every stop and a refused reclaim at once, else once a minute while near the cap,
      // reclaiming or the loop is slow (a cache the kernel cannot drop is asked for on every check).
      if (level !== was || stopped.length || newCause || reclaimed?.reclaimError || ((level !== 'fine' || reclaimed || pushed || lacking() || delay >= SLOW) && at - logged >= MINUTE)) {
        logged = at;
        log({ event: 'P9_MEMORY', level, working: r.working, anon: r.anon, swap: r.swap, file: r.file, current: r.current, cap: r.cap,
          pressure: r.pressure, loopDelayMs: delay, live: live.slice(0, 20), stopped: stopped.map((c) => c.id), ...reclaimed,
          ...(m && { available: m.available, reserve: free }), ...(pushed && { swapped: pushed }), ...(cause && { cause: cause.id, growth: cause.growth }) });
      }
      if (level === 'fine') shown = null;
      else if (level !== was || stopped.length || newCause || !shown || (cause && cause.command?.pid !== shown.command?.pid)) {
        const use = `${GB(r.working)} of its ${GB(r.cap)} memory cap`;
        const did = because + (didStop || (cause ? '' : ' Stop chats you are not using, or restart P9 (Settings > Maintenance > Restart daemon).'));
        // A screen toasts a notice whose at is new: only a change of level or a newly named chat is new, a later stop at the same level updates the text.
        shown = { at: level !== was || newCause || !shown ? at : shown.at, kind: 'memory', level: level === 'at' ? 'bad' : 'warn', txt: (level === 'at' ? `P9 is at its memory limit and slows down: it uses ${use}.` : `P9 is near its memory limit: it uses ${use}.`) + did, ...causeFields, ...(!stopped.length && !cause && { restart: true }) };
      }
      if (shown) health.working = shown;
      else if (health.working && !health.working.back) health.working = { at, kind: 'memory', level: 'ok', back: true, txt: `P9's memory in use is back under its limit: ${GB(r.working)} of ${GB(r.cap)}.` };
      // The machine: said when P9 stopped a chat for it, or a chat P9 can name is what fills it; P9's own notice says it first.
      episode('machine', short() > 0 && (stopped.length > 0 || !!cause), !!m && m.available >= 1.2 * free, () => level === 'fine' && { at, kind: 'memory', level: 'warn',
        txt: `This computer is low on memory: ${GB(m.available)} left.${because}${didStop}`, ...causeFields },
      () => ({ at, kind: 'memory', level: 'ok', txt: `This computer has memory to spare again: ${GB(m.available)} left.` }));
      // The total, file cache included: at AT the kernel throttles P9 while it frees the cache; back under NEAR is back.
      // While the working set's notice stands it says the same, so a total that goes wrong then is not said (nor its return).
      const total = r.cap && r.current != null ? r.current / r.cap : 0;
      episode('total', total >= AT, total < NEAR, () => level === 'fine' && { at, kind: 'memory', level: 'warn',
        txt: `P9's total memory is at its limit: ${GB(r.current)} of ${GB(r.cap)}, ${GB(r.file)} of it file cache the system can free. P9 slows down while it frees it. If P9 feels slow, stop chats you are not using or restart P9 (Settings > Maintenance > Restart daemon).`, restart: true },
      () => ({ at, kind: 'memory', level: 'ok', txt: `P9's total memory is back under its limit: ${GB(r.current)} of ${GB(r.cap)}.` }));
    } finally { busy = false; }
  };
  if (everyMs > 0) {
    try { loop = monitorEventLoopDelay({ resolution: 20 }); loop.enable(); } catch { loop = null; }
    const next = () => { if (closed) return; timer = setTimeout(() => check().catch(() => {}).finally(next), tight ? Math.min(FAST, everyMs) : everyMs); timer.unref(); };
    next();
  }
  // A screen says a notice whose at it has not seen, and a back notice only after it said that reading's wrong one.
  // P9's own one-off failures (failures.mjs) ride along, each said once the same way.
  const said = () => { const out = { ...failures(), ...Object.fromEntries(Object.entries(health).filter(([, n]) => !n.quiet)) }; return Object.keys(out).length ? out : null; };
  return { check, state: () => shown, health: said, history: () => ring.slice(), close() { closed = true; clearTimeout(timer); loop?.disable(); } };
}
