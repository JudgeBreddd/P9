// The heartbeat: every 30 s one black box line (events.cjs) per P9 process with its memory, CPU and the machine's free
// memory, so a crash after a slow climb shows the climb, and a pressure line the first time a limit is crossed (cleared
// once back under). The daemon passes serviceSample; the desktop passes its own from app.getAppMetrics(). Reads cgroup
// files only; writes through the record it is given.
import { readFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

export const HEAVY = 3 * 1024 ** 3, HOT = 90, HOT_BEATS = 4, LOW_FREE = 0.1;
// ACP's tool kinds: an agent's own string never reaches the file, so a kind cannot carry a prompt's words.
const KINDS = new Set(['read', 'edit', 'delete', 'move', 'search', 'execute', 'think', 'fetch', 'switch_mode', 'other']);
export const toolKind = (kind) => (kind == null ? null : KINDS.has(kind) ? kind : 'other');

// sample() gives { lines: [{ proc, mem, cpu, ...context }], chats: [{ chat, turn, tool }] }: one heartbeat per line, and
// a pressure line carries each running chat's context (or none). mem in bytes, cpu in % of one core.
export function startHeartbeat({ record, sample, everyMs = Number(process.env.P9_HEARTBEAT_MS) || 30000,
  heavy = Number(process.env.P9_PRESSURE_PROC_BYTES) || HEAVY }) {
  const over = new Set();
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
  }
  const timer = setInterval(() => {
    if (busy) return;
    busy = true;
    beat().catch(() => {}).finally(() => { busy = false; });
  }, everyMs);
  timer.unref();
  return () => clearInterval(timer);
}

// The daemon itself, then one agent line per chat with a running turn: on Linux its systemd scope's memory and the CPU
// since the last beat; elsewhere mem null with the reason (Windows reads its job's status file once it has one).
export function serviceSample({ running, slice = null }) {
  let cpu = process.cpuUsage(), at = performance.now();
  const scopes = new Map(); // unit -> [usage_usec, at]
  return async () => {
    const now = performance.now(), used = process.cpuUsage(cpu), percent = (usec, ms) => (ms > 0 ? Math.round(usec / ms) / 10 : 0); // usec per ms / 10 = % of one core, one decimal
    const lines = [{ proc: 'daemon', mem: process.memoryUsage.rss(), cpu: percent(used.user + used.system, now - at) }];
    cpu = process.cpuUsage(); at = now;
    let chats = [];
    try { chats = running(); } catch {}
    const seen = new Set();
    for (const { chat, turn, tool, unit } of chats) {
      const line = { proc: 'agent', chat, turn, tool, mem: null, cpu: null };
      if (!slice || !unit) line.reason = process.platform === 'win32' ? 'no-status' : 'no-scope';
      else {
        try {
          const dir = path.join(slice, unit + '.scope');
          const [memory, stat] = await Promise.all([readFile(path.join(dir, 'memory.current'), 'utf8'), readFile(path.join(dir, 'cpu.stat'), 'utf8')]);
          line.mem = Number(memory.trim());
          const usec = Number(/^usage_usec (\d+)$/m.exec(stat)?.[1]), last = scopes.get(unit);
          scopes.set(unit, [usec, now]); seen.add(unit);
          if (last && usec >= last[0]) line.cpu = percent(usec - last[0], now - last[1]);
        } catch { line.reason = 'no-scope'; }
      }
      lines.push(line);
    }
    for (const unit of scopes.keys()) if (!seen.has(unit)) scopes.delete(unit);
    return { lines, chats: chats.map(({ chat, turn, tool }) => ({ chat, turn, tool })) };
  };
}
