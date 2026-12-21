// The heartbeat: every 30 s one black box line (events.cjs) per P9 process with its memory, CPU and the machine's free
// memory, so a crash after a slow climb shows the climb, and a pressure line the first time a limit is crossed (cleared
// once back under). The daemon passes serviceSample; the desktop passes its own from app.getAppMetrics(). Reads cgroup
// files only; writes through the record it is given.
import { readFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

export const HEAVY = 3 * 1024 ** 3, HOT = 90, HOT_BEATS = 4, LOW_FREE = 0.1, NEAR_CAP = 0.9, UNDER_CAP = 0.8;
// ACP's tool kinds: an agent's own string never reaches the file, so a kind cannot carry a prompt's words.
const KINDS = new Set(['read', 'edit', 'delete', 'move', 'search', 'execute', 'think', 'fetch', 'switch_mode', 'other']);
export const toolKind = (kind) => (kind == null ? null : KINDS.has(kind) ? kind : 'other');

// sample() gives { lines: [{ proc, mem, cpu, ...context }], chats: [{ chat, turn, tool }] }: one heartbeat per line, and
// a pressure line carries each running chat's context (or none). mem in bytes, cpu in % of one core. An agent line with
// cap (its tree's memory cap) and tree (its scope or job) writes agent-mem pressure once its mem reaches 90% of cap,
// again only after it has been back under 80%.
export function startHeartbeat({ record, sample, everyMs = Number(process.env.P9_HEARTBEAT_MS) || 30000,
  heavy = Number(process.env.P9_PRESSURE_PROC_BYTES) || HEAVY }) {
  const over = new Set(), near = new Set(); // near: agent trees (chat and tree) at their cap
  let hot = 0, busy = false;
  async function beat() {
    const { lines, chats = [] } = await sample(), freeMem = os.freemem();
    for (const line of lines) record({ ...line, kind: 'heartbeat', freeMem });
    const heavyOne = lines.find((line) => line.mem > heavy), hotOne = lines.reduce((top, line) => (line.cpu > (top?.cpu ?? -1) ? line : top), null);
    hot = hotOne?.cpu > HOT ? hot + 1 : 0;
    const now = [['low-mem', freeMem / os.totalmem() < LOW_FREE && lines[0]], ['proc-mem', heavyOne], ['cpu', hot >= HOT_BEATS && hotOne]];
    for (const [reason, line] of now) {
      if (!line) { over.delete(reason); continue; }
      if (over.has(reason)) continue;
      over.add(reason);
      for (const context of chats.length ? chats : [{}]) record({ proc: line.proc, kind: 'pressure', reason, mem: line.mem, cpu: line.cpu, freeMem, ...context });
    }
    for (const { proc, chat, turn, tool, mem, cpu, cap, tree } of lines) {
      if (proc !== 'agent' || !(cap > 0) || mem == null) continue;
      const key = chat + ' ' + tree;
      if (mem < cap * UNDER_CAP) near.delete(key);
      else if (mem >= cap * NEAR_CAP && !near.has(key)) {
        near.add(key);
        record({ proc, kind: 'pressure', reason: 'agent-mem', chat, turn, tool, mem, cpu, freeMem });
      }
    }
    // ponytail: an ended tree's key is dropped only by age; a few hundred short strings at most.
    for (const key of [...near].slice(0, Math.max(0, near.size - 200))) near.delete(key);
  }
  const timer = setInterval(() => {
    if (busy) return;
    busy = true;
    beat().catch(() => {}).finally(() => { busy = false; });
  }, everyMs);
  timer.unref();
  return () => clearInterval(timer);
}

// A cgroup's memory less the page cache the kernel drops first (inactive_file), as Kubernetes counts a container's working
// set: a chat that only read and wrote many files is not near its cap. Plus its swap (memory.swap.current, '' when not
// accounted): a chat held at its MemoryHigh is held there by swapping out, so its RAM alone dips under the cap between
// reclaims while the memory it owns does not, and a dip would read as having left the cap and crossing it again.
export function workingSet(current, stat, swap = '') {
  const used = Number(String(current).trim()), cache = Number(/^inactive_file (\d+)$/m.exec(stat)?.[1] ?? 0);
  return Number.isFinite(used) ? Math.max(0, used - cache) + (Number(String(swap).trim()) || 0) : null;
}

// The daemon itself, then one agent line per chat with a running turn: on Linux its systemd scope's working set, cap and
// the CPU since the last beat; on Windows its job's memory now, cap and CPU from the status file the host writes
// (process-tree.mjs launchTree watch). Without either, mem null with the reason.
export function serviceSample({ running, slice = null }) {
  let cpu = process.cpuUsage(), at = performance.now();
  const scopes = new Map(); // unit or status file -> [usage_usec, at]
  return async () => {
    const now = performance.now(), used = process.cpuUsage(cpu), percent = (usec, ms) => (ms > 0 ? Math.round(usec / ms) / 10 : 0); // usec per ms / 10 = % of one core, one decimal
    const lines = [{ proc: 'daemon', mem: process.memoryUsage.rss(), cpu: percent(used.user + used.system, now - at) }];
    cpu = process.cpuUsage(); at = now;
    let chats = [];
    try { chats = running(); } catch {}
    const seen = new Set();
    const cpuSince = (tree, usec) => {
      const last = scopes.get(tree);
      scopes.set(tree, [usec, now]); seen.add(tree);
      return last && usec >= last[0] ? percent(usec - last[0], now - last[1]) : null;
    };
    for (const { chat, turn, tool, unit, status } of chats) {
      const line = { proc: 'agent', chat, turn, tool, mem: null, cpu: null };
      if (status) {
        try {
          const job = JSON.parse(await readFile(status, 'utf8'));
          Object.assign(line, { mem: job.mem ?? job.peak, cap: job.limit, tree: status, cpu: cpuSince(status, job.cpu100ns / 10) });
        } catch { line.reason = 'no-status'; }
      } else if (!slice || !unit) line.reason = process.platform === 'win32' ? 'no-status' : 'no-scope';
      else {
        try {
          const dir = path.join(slice, unit + '.scope');
          // cap: the lower of memory.high and memory.max ("max" or missing = none), as memory-guard reads its slice. A
          // chat's MemoryHigh (process-tree.mjs, 3/4 of its MemoryMax) slows it and, with swap, holds it there, so 90% of
          // memory.max alone is never reached and no agent-mem pressure is written. Neither set: no cap, no pressure.
          const [memory, max, high, stat, memoryStat, swap] = await Promise.all(['memory.current', 'memory.max', 'memory.high', 'cpu.stat', 'memory.stat', 'memory.swap.current'].map((name) => readFile(path.join(dir, name), 'utf8')
            .catch((error) => { if (name !== 'memory.current' && name !== 'cpu.stat') return ''; throw error; })));
          const caps = [max, high].map((text) => Number(text.trim())).filter((n) => n > 0);
          Object.assign(line, { mem: workingSet(memory, memoryStat, swap), cap: caps.length ? Math.min(...caps) : null, tree: unit,
            cpu: cpuSince(unit, Number(/^usage_usec (\d+)$/m.exec(stat)?.[1])) });
        } catch { line.reason = 'no-scope'; }
      }
      lines.push(line);
    }
    for (const unit of scopes.keys()) if (!seen.has(unit)) scopes.delete(unit);
    return { lines, chats: chats.map(({ chat, turn, tool }) => ({ chat, turn, tool })) };
  };
}
