// P9 manages its own memory before its soft limit. On Linux the service and every chat's scope share p9.slice and
// its MemoryHigh cap (install-service.mjs); at the cap the kernel throttles every P9 process while it reclaims, and the
// daemon stops answering. Every check reads the slice's files and judges by the working set, anon: the file cache counted
// in memory.current is dropped by the kernel on demand, so a big chat database's cache alone never acts, and swap is not
// counted by memory.high or memory.max, so chats already swapped out never act either (the log still carries swap).
// Past NEAR of the cap it stops the least recently used quiet chat family (idle-stop.mjs, oldest: 1; a stopped chat resumes
// on its next message), says so to every screen through the chat event feed (state(), server.mjs puts it on /chat/events:
// the app, /next and the phone all read it) and writes a P9_MEMORY line to the service log with the pressure, what ran and
// the event loop's delay. It keeps a once-a-minute history of the same figures, the last 24 h (history(),
// GET /memory), so a stall that has passed can still be read. No slice (not under systemd, Windows, macOS): it
// watches only the event loop.
// health(): every reading that is wrong, for the screens to say once when it goes wrong and once when it is back
// (/chat/events carries it as health): the working set past NEAR (the notice above), the total with its cache at AT of
// the cap (the kernel throttles P9 while it reclaims; only the stop rule above counts the working set), and the event
// loop SLOW (the log's slow mark) in two checks in a row, so one long task alone says nothing; plus P9's one-off failures
// (failures.mjs).
// ponytail: one family per check (15 s), so a fill faster than that reaches the cap first; no request timer, only the
// event loop's delay; the cache it can drop (WAL checkpoint, the heaviest helpers) is left to the kernel.
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { monitorEventLoopDelay } from 'node:perf_hooks';
import { failures } from './failures.mjs';

export const NEAR = 0.8, AT = 0.95, RING = 1440, MINUTE = 60_000, SLOW = 1000;
const GB = (n) => (n / 2 ** 30).toFixed(1) + ' GB';

// One reading of the slice folder, or null when it has no memory.stat. cap: memory.high, else memory.max ('max' = none).
export async function readSlice(dir) {
  const read = (name) => readFile(path.join(dir, name), 'utf8').catch(() => null);
  const [stat, current, high, max, swapped, pressure] = await Promise.all(['memory.stat', 'memory.current', 'memory.high', 'memory.max', 'memory.swap.current', 'memory.pressure'].map(read));
  if (stat == null) return null;
  const count = (text) => (/^\d+$/.test(text?.trim() ?? '') ? Number(text.trim()) : null);
  const field = (key) => Number(new RegExp(`^${key} (\\d+)$`, 'm').exec(stat)?.[1] ?? 0);
  const anon = field('anon'), swap = count(swapped) ?? 0;
  return { working: anon, anon, swap, file: field('file'), current: count(current), cap: count(high) ?? count(max),
    pressure: Number(/^some avg10=([\d.]+)/m.exec(pressure ?? '')?.[1] ?? NaN) };
}

// act(): stops the oldest quiet chat family, returns { stopped: [{ id, title }], live: [{ id, state }] }.
// lag(): the event loop's longest delay since the last check, in ms (null: not measured); a test passes its own.
export function startMemoryGuard({ dir, act, everyMs = 15_000, now = Date.now, log = (line) => console.error(JSON.stringify(line)), lag }) {
  const ring = [], health = {};
  let shown = null, level = 'fine', logged = 0, timer = null, loop = null, busy = false, slow = 0, quick = 0;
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
      const r = dir ? await readSlice(dir) : null;
      const at = now(), delay = lag ? lag() : loop ? Math.round(loop.max / 1e6) : null;
      loop?.reset();
      // The event loop, on every install (no slice too): late by SLOW or more in two checks in a row is slow; under it in
      // two in a row is back.
      slow = delay >= SLOW ? slow + 1 : 0; quick = delay != null && delay < SLOW ? quick + 1 : 0;
      const loopWas = health.loop;
      episode('loop', slow >= 2, quick >= 2, () => ({ at, kind: 'P9', level: 'warn',
        txt: `P9 is answering slowly: it fell up to ${(delay / 1000).toFixed(1)} s behind. Screens and chats lag. Stop chats you are not using; if it goes on, restart P9 (p9 doctor).` }),
      () => ({ at, kind: 'P9', level: 'ok', txt: 'P9 is answering at normal speed again.' }));
      // Memory only where P9 has its own slice with a cap. Without one there is no P9_MEMORY line, so the service log gets
      // one P9_SLOW line when the slow notice is made and one when it is back.
      if (!r) { if (health.loop !== loopWas && !health.loop?.quiet) log({ event: 'P9_SLOW', back: !!health.loop?.back, loopDelayMs: delay }); return; }
      const was = level, share = r.cap ? r.working / r.cap : 0;
      level = share >= AT ? 'at' : share >= NEAR ? 'near' : 'fine';
      const { stopped = [], live = [] } = level === 'fine' ? {} : (() => { try { return act(); } catch { return {}; } })();
      if (!ring.length || at - ring.at(-1).at >= MINUTE) { ring.push({ at, ...r, loopDelayMs: delay }); if (ring.length > RING) ring.shift(); }
      // The log: every change of level and every stop at once, else once a minute while near the cap or the loop is slow.
      if (level !== was || stopped.length || ((level !== 'fine' || delay >= SLOW) && at - logged >= MINUTE)) {
        logged = at;
        log({ event: 'P9_MEMORY', level, working: r.working, anon: r.anon, swap: r.swap, file: r.file, current: r.current, cap: r.cap,
          pressure: r.pressure, loopDelayMs: delay, live: live.slice(0, 20), stopped: stopped.map((c) => c.id) });
      }
      if (level === 'fine') shown = null;
      else if (level !== was || stopped.length || !shown) {
        const use = `${GB(r.working)} of its ${GB(r.cap)} memory cap`;
        const did = stopped.length ? ` It stopped ${stopped.length === 1 ? 'an idle chat' : stopped.length + ' idle chats'} to free memory (${stopped.map((c) => c.title || 'untitled').join(', ')}); a message resumes it.`
          : ' Stop chats you are not using, or restart P9 (p9 doctor).';
        // A screen toasts a notice whose at is new: only a change of level is new, a later stop at the same level updates the text.
        shown = { at: level !== was || !shown ? at : shown.at, kind: 'memory', level: level === 'at' ? 'bad' : 'warn', txt: (level === 'at' ? `P9 is at its memory limit and slows down: it uses ${use}.` : `P9 is near its memory limit: it uses ${use}.`) + did };
      }
      if (shown) health.working = shown;
      else if (health.working && !health.working.back) health.working = { at, kind: 'memory', level: 'ok', back: true, txt: `P9's memory in use is back under its limit: ${GB(r.working)} of ${GB(r.cap)}.` };
      // The total, file cache included: at AT the kernel throttles P9 while it frees the cache; back under NEAR is back.
      // While the working set's notice stands it says the same, so a total that goes wrong then is not said (nor its return).
      const total = r.cap && r.current != null ? r.current / r.cap : 0;
      episode('total', total >= AT, total < NEAR, () => level === 'fine' && { at, kind: 'memory', level: 'warn',
        txt: `P9's total memory is at its limit: ${GB(r.current)} of ${GB(r.cap)}, ${GB(r.file)} of it file cache the system can free. P9 slows down while it frees it. If P9 feels slow, stop chats you are not using or restart P9 (p9 doctor).` },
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
