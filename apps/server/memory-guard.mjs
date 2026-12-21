// P9 manages its own memory before its soft limit. On Linux the service and every chat's scope share p9.slice and
// its MemoryHigh cap (install-service.mjs); at the cap the kernel throttles every P9 process while it reclaims, and the
// daemon stops answering. Every check reads the slice's files and judges by the working set, anon: the file cache counted
// in memory.current is dropped by the kernel on demand, so a big chat database's cache alone never acts, and swap is not
// counted by memory.high or memory.max, so chats already swapped out never act either (the log still carries swap).
// Past NEAR of the cap it stops the least recently used quiet chat (idle-stop.mjs, oldest: 1; a stopped chat resumes
// on its next message; with the idle stop set to Never, only from AT of the cap: server.mjs), says so to every screen
// through the chat event feed (state(), server.mjs puts it on /chat/events: the app, /next and the phone all read it)
// and writes a P9_MEMORY line to the service log with the pressure, what ran and the event loop's delay.
// It keeps a once-a-minute history of the same figures, the last 24 h (history(),
// GET /memory), so a stall that has passed can still be read. No slice (not under systemd, Windows, macOS): it
// watches only the event loop.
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
// ponytail: one family per check (15 s), so a fill faster than that reaches the cap first; no request timer, only the
// event loop's delay; on a kernel without swappiness= the kernel may still swap a little idle program memory.
import { readFile, open } from 'node:fs/promises';
import { constants } from 'node:fs';
import path from 'node:path';
import { monitorEventLoopDelay } from 'node:perf_hooks';
import { failures } from './failures.mjs';

export const NEAR = 0.8, AT = 0.95, RECLAIM = 0.85, SHED = 0.7, RING = 1440, MINUTE = 60_000, SLOW = 1000;
const GB = (n) => (n / 2 ** 30).toFixed(1) + ' GB';

// One reading of the slice folder, or null when it has no memory.stat. cap: the lower of memory.high and memory.max
// ('max' = none), so a MemoryHigh set above MemoryMax still acts before the kernel's kill.
export async function readSlice(dir) {
  const read = (name) => readFile(path.join(dir, name), 'utf8').catch(() => null);
  const [stat, current, high, max, swapped, pressure] = await Promise.all(['memory.stat', 'memory.current', 'memory.high', 'memory.max', 'memory.swap.current', 'memory.pressure'].map(read));
  if (stat == null) return null;
  const count = (text) => (/^\d+$/.test(text?.trim() ?? '') ? Number(text.trim()) : null);
  const field = (key) => Number(new RegExp(`^${key} (\\d+)$`, 'm').exec(stat)?.[1] ?? 0);
  const anon = field('anon'), swap = count(swapped) ?? 0;
  const caps = [count(high), count(max)].filter((n) => n != null);
  return { working: anon, anon, swap, file: field('file'), inactive: field('inactive_file'), current: count(current), cap: caps.length ? Math.min(...caps) : null,
    pressure: Number(/^some avg10=([\d.]+)/m.exec(pressure ?? '')?.[1] ?? NaN) };
}

// Asks the kernel to drop bytes of the slice's memory: file cache only when keyed (swappiness=0). Throws the write's error
// (EAGAIN: it dropped less than asked).
export async function writeReclaim(dir, bytes, keyed) {
  const file = await open(path.join(dir, 'memory.reclaim'), constants.O_WRONLY);
  try { await file.write(keyed ? `${bytes} swappiness=0` : String(bytes)); } finally { await file.close(); }
}

// act(level): stops the oldest quiet chat, returns { stopped: [{ id, title }], live: [{ id, state }] }. level: 'near' or 'at'
// (server.mjs stops nothing at 'near' when the idle stop is set to Never).
// lag(): the event loop's longest delay since the last check, in ms (null: not measured); a test passes its own.
// reclaim(bytes, keyed): writeReclaim on the slice; a test passes its own.
export function startMemoryGuard({ dir, act, everyMs = 15_000, now = Date.now, log = (line) => console.error(JSON.stringify(line)), lag,
  reclaim = (bytes, keyed) => writeReclaim(dir, bytes, keyed) }) {
  const ring = [], health = {};
  let keyed = true, reclaimOff = false, shown = null, level = 'fine', logged = 0, timer = null, loop = null, busy = false, slow = 0, quick = 0;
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
      let r = dir ? await readSlice(dir) : null, reclaimed = null;
      // The total past RECLAIM of the cap: the cache down to SHED, before the kernel throttles P9 to free it (header).
      if (r?.cap && r.current != null && !reclaimOff && r.current >= RECLAIM * r.cap) {
        const before = r.current, want = before - Math.round(SHED * r.cap);
        let asked = 0, error = null;
        const ask = async () => { asked = Math.min(want, r.inactive); if (asked > 0) await reclaim(asked, keyed); };
        try { await ask(); } catch (e) {
          // A kernel without swappiness= refuses the key: the bare amount from then on.
          if (e.code === 'EINVAL' && keyed) { keyed = false; await ask().catch((e2) => { error = e2.code || 'failed'; }); }
          else error = e.code || 'failed';
        }
        // EAGAIN: it dropped less than asked. ENOENT: no memory.reclaim, off quietly. Anything else: off, logged once.
        if (error && error !== 'EAGAIN') reclaimOff = true;
        if (error !== 'ENOENT' && (asked > 0 || reclaimOff)) {
          r = (await readSlice(dir)) ?? r;
          reclaimed = { reclaimed: before - r.current, reclaimAsked: asked, ...(!keyed && { reclaimKeyed: false }), ...(reclaimOff && { reclaimError: error }) };
        }
      }
      const at = now(), delay = lag ? lag() : loop ? Math.round(loop.max / 1e6) : null;
      loop?.reset();
      // The event loop, on every install (no slice too): late by SLOW or more in two checks in a row is slow; under it in
      // two in a row is back.
      slow = delay >= SLOW ? slow + 1 : 0; quick = delay != null && delay < SLOW ? quick + 1 : 0;
      const loopWas = health.loop;
      episode('loop', slow >= 2, quick >= 2, () => ({ at, kind: 'P9', level: 'warn',
        txt: `P9 is answering slowly: it fell up to ${(delay / 1000).toFixed(1)} s behind. Screens and chats lag. Stop chats you are not using; if it goes on, restart P9 (Settings > Maintenance > Restart daemon).`, restart: true }),
      () => ({ at, kind: 'P9', level: 'ok', txt: 'P9 is answering at normal speed again.' }));
      // Memory only where P9 has its own slice with a cap. Without one there is no P9_MEMORY line, so the service log gets
      // one P9_SLOW line when the slow notice is made and one when it is back.
      if (!r) { if (health.loop !== loopWas && !health.loop?.quiet) log({ event: 'P9_SLOW', back: !!health.loop?.back, loopDelayMs: delay }); return; }
      const was = level, share = r.cap ? r.working / r.cap : 0;
      level = share >= AT ? 'at' : share >= NEAR ? 'near' : 'fine';
      const { stopped = [], live = [] } = level === 'fine' ? {} : (() => { try { return act(level); } catch { return {}; } })();
      if (!ring.length || at - ring.at(-1).at >= MINUTE) { ring.push({ at, ...r, loopDelayMs: delay }); if (ring.length > RING) ring.shift(); }
      // The log: every change of level, every stop and a refused reclaim at once, else once a minute while near the cap,
      // reclaiming or the loop is slow (a cache the kernel cannot drop is asked for on every check).
      if (level !== was || stopped.length || reclaimed?.reclaimError || ((level !== 'fine' || reclaimed || delay >= SLOW) && at - logged >= MINUTE)) {
        logged = at;
        log({ event: 'P9_MEMORY', level, working: r.working, anon: r.anon, swap: r.swap, file: r.file, current: r.current, cap: r.cap,
          pressure: r.pressure, loopDelayMs: delay, live: live.slice(0, 20), stopped: stopped.map((c) => c.id), ...reclaimed });
      }
      if (level === 'fine') shown = null;
      else if (level !== was || stopped.length || !shown) {
        const use = `${GB(r.working)} of its ${GB(r.cap)} memory cap`;
        const did = stopped.length ? ` It stopped ${stopped.length === 1 ? 'an idle chat' : stopped.length + ' idle chats'} to free memory (${stopped.map((c) => c.title || 'untitled').join(', ')}); a message resumes it.`
          : ' Stop chats you are not using, or restart P9 (Settings > Maintenance > Restart daemon).';
        // A screen toasts a notice whose at is new: only a change of level is new, a later stop at the same level updates the text.
        shown = { at: level !== was || !shown ? at : shown.at, kind: 'memory', level: level === 'at' ? 'bad' : 'warn', txt: (level === 'at' ? `P9 is at its memory limit and slows down: it uses ${use}.` : `P9 is near its memory limit: it uses ${use}.`) + did, ...(!stopped.length && { restart: true }) };
      }
      if (shown) health.working = shown;
      else if (health.working && !health.working.back) health.working = { at, kind: 'memory', level: 'ok', back: true, txt: `P9's memory in use is back under its limit: ${GB(r.working)} of ${GB(r.cap)}.` };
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
    timer = setInterval(() => { check().catch(() => {}); }, everyMs);
    timer.unref();
  }
  // A screen says a notice whose at it has not seen, and a back notice only after it said that reading's wrong one.
  // P9's own one-off failures (failures.mjs) ride along, each said once the same way.
  const said = () => { const out = { ...failures(), ...Object.fromEntries(Object.entries(health).filter(([, n]) => !n.quiet)) }; return Object.keys(out).length ? out : null; };
  return { check, state: () => shown, health: said, history: () => ring.slice(), close() { clearInterval(timer); loop?.disable(); } };
}
