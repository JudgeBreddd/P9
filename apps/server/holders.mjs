// Agents survive a server update, and only an update (scripts/chat-holder.mjs). Every chat's agent runs under a holder in
// its scope. The update writes a one-time pass with a deadline just before its swap (update.mjs); the daemon's shutdown
// then leaves the agents running and writes what the next daemon needs to take them back (the manifest); the next daemon
// reattaches to each holder that answers. Any other way P9 goes down finds no pass, and every holder stops its scope.
// Linux with a systemd user manager only: elsewhere there are no scopes and agents stop on an update, as before.
import net from 'node:net';
import { EventEmitter } from 'node:events';
import { PassThrough, Transform } from 'node:stream';
import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { hasUserManager } from './process-tree.mjs';

export const HOLDER = fileURLToPath(new URL('../../scripts/chat-holder.mjs', import.meta.url));
// Measured beside an idle chat: --lite-mode (no optimizing compiler; the holder only passes lines on) keeps about 50 MB
// instead of 55. A smaller heap (--max-old-space-size, --max-semi-space-size) saved nothing.
export const HOLDER_FLAGS = ['--lite-mode'];
// ponytail: 20 minutes, past the swap's longest path (two attempts of about 9 min: restart, active, health; update-swap.mjs).
export const PASS_MS = 20 * 60_000;

// On only where an update can happen (update.mjs: a daemon run as a systemd service) and scopes work: a holder is a
// node process (about 50 MB) beside each agent, of no use where nothing ever writes the pass (a desktop, a container).
export function createHolders(instance, { runtime = process.env.XDG_RUNTIME_DIR,
  enabled = !process.env.P9_NO_HOLDER && !!process.env.INVOCATION_ID && process.platform !== 'win32' && hasUserManager(runtime) } = {}) {
  // Beside the daemon's state folder, never in it: a start refuses a state folder holding anything it does not know (main.mjs).
  const dir = runtime ? path.join(runtime, 'p9-holders', instance) : null;
  const pass = dir && path.join(dir, 'pass.json'), manifest = dir && path.join(dir, 'held.json');
  // The unit's own UUID only: a socket path has room for 107 bytes, and the runtime folder's length is not P9's to pick.
  const socketOf = (unit) => path.join(dir, unit.slice(-36) + '.sock');
  const ready = () => { mkdirSync(dir, { recursive: true, mode: 0o700 }); };
  const write = (file, value) => { ready(); writeFileSync(file + '.tmp', JSON.stringify(value), { mode: 0o600 }); renameSync(file + '.tmp', file); };
  const deadline = () => { try { const d = JSON.parse(readFileSync(pass, 'utf8')).deadline; return Number.isFinite(d) ? d : 0; } catch { return 0; } };
  return {
    enabled,
    pass,
    // The argv a scope runs instead of the agent's own: the holder, then the agent.
    argv: (unit, argv) => { ready(); return [process.execPath, ...HOLDER_FLAGS, HOLDER, '--socket', socketOf(unit), '--pass', pass, '--unit', unit, '--', ...argv]; },
    // Only the update calls this, just before its swap.
    grant: (ms = PASS_MS) => { if (enabled) write(pass, { deadline: Date.now() + ms }); },
    passing: () => enabled && deadline() > Date.now(),
    revoke: () => { if (pass) rmSync(pass, { force: true }); },
    keep: (held) => write(manifest, held),
    // Read once, at start, and removed: a later restart (no update) finds nothing to take back.
    take: () => {
      if (!enabled) return null;
      try { return JSON.parse(readFileSync(manifest, 'utf8')); } catch { return null; } finally { rmSync(manifest, { force: true }); }
    },
    attach: (unit, ms = 2000) => new Promise((resolve, reject) => {
      const s = net.connect(socketOf(unit));
      const timer = setTimeout(() => { s.destroy(); reject(new Error('holder-timeout')); }, ms);
      s.once('connect', () => { clearTimeout(timer); resolve(s); });
      s.once('error', (error) => { clearTimeout(timer); reject(error); });
    }),
  };
}

// One JSON message per line, rewritten by fn (null drops it).
const lineMap = (fn) => {
  let rest = '';
  return new Transform({
    transform(chunk, _, next) {
      rest += chunk;
      let out = '';
      for (let i; (i = rest.indexOf('\n')) >= 0;) {
        const line = rest.slice(0, i); rest = rest.slice(i + 1);
        let m; try { m = JSON.parse(line); } catch { out += line + '\n'; continue; }
        const mapped = fn(m);
        if (mapped) out += JSON.stringify(mapped) + '\n';
      }
      next(null, out);
    },
  });
};

// A child-process stand-in over a reattached holder's socket, for the code that took a spawned child (chat.mjs).
// ACP request ids start at 0 on every connection, so this one's requests go out above offset, where the old daemon's
// never reached, and come back down; an answer below it is to a request of the old daemon (its prompt still running when
// it left): it goes on as a '_p9/old_answer' notification (acp.mjs handlers.oldAnswer), in its place in the stream, so the
// replies the agent sent before it are handled first; the SDK never sees an answer it did not ask for. The agent's own
// requests and the answers to them keep the agent's ids.
export function heldChild(socket, offset = Date.now() * 1000) {
  const child = new EventEmitter();
  Object.assign(child, { pid: undefined, exitCode: null, signalCode: null, stderr: new PassThrough(), kill: () => socket.destroy() });
  child.stdin = lineMap((m) => (m.method && m.id !== undefined && typeof m.id === 'number' ? { ...m, id: m.id + offset } : m));
  child.stdin.pipe(socket);
  child.stdout = socket.pipe(lineMap((m) => {
    if (m.method || typeof m.id !== 'number') return m;
    if (m.id >= offset) return { ...m, id: m.id - offset };
    return { jsonrpc: '2.0', method: '_p9/old_answer', params: m };
  }));
  socket.on('error', () => {});
  socket.on('close', () => {
    child.exitCode = 1;
    child.stdout.end();
    child.stderr.end();
    child.emit('exit', 1, null);
  });
  return child;
}
