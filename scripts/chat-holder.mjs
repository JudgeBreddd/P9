// The chat holder: runs inside a chat's systemd scope (process-tree.mjs launchTree), starts the agent and owns its pipes,
// so the agent can outlive the daemon during an update and only then (apps/server/holders.mjs).
// The daemon that started it talks through this process's stdin and stdout. When that daemon goes away (its pipes close),
// the holder reads the update pass: none, or one past its deadline, and it stops its own scope at once, the agent and
// everything it started with it, as P9 does today. A valid pass (written only by the update, just before the swap) and it
// keeps the agent, buffers what it says, and lets a new daemon reattach on its socket until the deadline; nobody back by
// then, and it stops the scope. Reattach with the agent's own messages, the questions it is still waiting on asked again.
// Node builtins only: it runs from whatever checkout started it, which the swap renames.
// usage: node chat-holder.mjs --socket <path> --pass <path> --unit <scope unit> -- <command> [args...]
import net from 'node:net';
import { readFileSync, unlinkSync } from 'node:fs';
import { spawn, execFileSync } from 'node:child_process';

const at = process.argv.indexOf('--');
const opt = (name) => { const i = process.argv.indexOf('--' + name); return i > 0 && i < at ? process.argv[i + 1] : undefined; };
const sock = opt('socket'), passFile = opt('pass'), unit = opt('unit'), [cmd, ...args] = process.argv.slice(at + 1);
// ponytail: 32 MiB of agent output held while no daemon is attached; past it the agent stops, as without a pass.
const CAP = Number(process.env.P9_HOLDER_CAP) > 0 ? Number(process.env.P9_HOLDER_CAP) : 32 * 2 ** 20;
const say = (line) => { try { process.stderr.write('P9_HOLDER ' + line + '\n'); } catch {} };
process.stderr.on('error', () => {}); // the daemon's stderr pipe goes with it
process.stdout.on('error', () => gone(home));
// Stopped itself (its scope stopping, a kill): the agent goes with it, never left running alone.
for (const signal of ['SIGTERM', 'SIGINT', 'SIGHUP']) process.on(signal, () => stop('holder got ' + signal));

// detached: its own process group, the fallback stop when the scope cannot be stopped.
const agent = spawn(cmd, args, { stdio: ['pipe', 'pipe', 'pipe'], detached: true });
agent.stdin.on('error', () => {});
agent.stderr.on('data', (chunk) => { try { process.stderr.write(chunk); } catch {} });
agent.on('error', (error) => { say('agent did not start: ' + error.message); end(127); });
agent.on('exit', (code, signal) => end(code ?? (signal === 'SIGKILL' ? 137 : signal ? 128 : 1)));

// home: the daemon that started this holder (its stdio); later ones reattach on the socket.
const home = { write: (line) => process.stdout.write(line) };
let client = home, timer = null, held = [], size = 0, stopping = false;
const open = new Map(); // the agent's requests still unanswered: id -> line, asked again on reattach
// Only a line that can be a request (from the agent) or an answer to one still open (from P9) is parsed: the agent's
// session/update stream is most of its output and is passed on as text (one with a nested "id" key is parsed, harmlessly).
// A request or answer has these keys unescaped: ACP writes compact JSON, one message a line.
// The holder's heap is left at Node's default: it holds up to CAP of output while no P9 is attached.
const parse = (line, key) => { if (!line.includes(key)) return null; try { return JSON.parse(line); } catch { return null; } };
const lines = (stream, on) => {
  let rest = '';
  stream.setEncoding('utf8');
  stream.on('data', (chunk) => { rest += chunk; for (let i; (i = rest.indexOf('\n')) >= 0;) { const line = rest.slice(0, i); rest = rest.slice(i + 1); if (line) on(line); } });
};

lines(agent.stdout, (line) => {
  const m = line.includes('"method"') ? parse(line, '"id"') : null;
  if (m?.method && m.id !== undefined) open.set(JSON.stringify(m.id), line);
  if (client) return client.write(line + '\n');
  held.push(line); size += line.length;
  if (size > CAP) stop('too much output with no P9 attached');
});
const fromClient = (from) => (line) => {
  if (from !== client) return;
  const m = open.size ? parse(line, '"id"') : null;
  if (m && !m.method && m.id !== undefined) open.delete(JSON.stringify(m.id));
  agent.stdin.write(line + '\n');
};
lines(process.stdin, fromClient(home));
process.stdin.on('end', () => gone(home));
process.stdin.on('close', () => gone(home));

const pass = () => { try { const { deadline } = JSON.parse(readFileSync(passFile, 'utf8')); return Number.isFinite(deadline) ? deadline : 0; } catch { return 0; } };
function gone(from) {
  if (from !== client || stopping) return;
  client = null;
  const left = pass() - Date.now();
  if (!(left > 0)) return stop('P9 went away with no update pass');
  say(`P9 went away during an update; waiting up to ${Math.round(left / 1000)} s for it to come back`);
  timer = setTimeout(() => stop('no P9 came back before the update pass ran out'), left);
}

const server = net.createServer((s) => {
  s.on('error', () => {});
  // Only inside the pass window, and one P9 at a time.
  if (client || !timer || stopping) return s.destroy();
  clearTimeout(timer); timer = null;
  client = { write: (line) => s.write(line) };
  const me = client;
  say('P9 reattached');
  const queued = new Set(held);
  for (const line of open.values()) if (!queued.has(line)) s.write(line + '\n'); // seen by the old P9, still unanswered
  for (const line of held) s.write(line + '\n');
  held = []; size = 0;
  lines(s, fromClient(me));
  s.on('close', () => gone(me));
});
server.on('error', (error) => say('socket: ' + error.message)); // no reattach then; everything else works as before
try { unlinkSync(sock); } catch {}
server.listen(sock);

// The agent's own end: the holder ends with the same code, so the daemon sees what it saw before holders
// (137 for a SIGKILL, how the kernel ends an agent out of memory: process-tree.mjs). With no daemon
// attached (stopping, or waiting on a pass) nobody else stops the scope, so what the agent started goes with it here.
function end(code) {
  try { unlinkSync(sock); } catch {}
  if (stopping || !client) killScope();
  process.exit(code);
}
function killScope() {
  // --no-block: the stop job signals this holder too; a blocking call would hold its exit until the stop timeout's SIGKILL.
  if (unit) { try { execFileSync('systemctl', ['--user', 'stop', '--no-block', unit + '.scope'], { stdio: 'ignore', timeout: 5000 }); } catch {} }
  try { process.kill(-agent.pid, 'SIGKILL'); } catch {}
}
// Stops the whole scope: the agent, this holder and everything they started. Its stdin closed first, so an agent that
// ends on its own gets a second; the process group is the fallback when systemd cannot be asked.
function stop(why) {
  if (stopping) return;
  stopping = true;
  clearTimeout(timer); timer = null;
  say('stopping the agent: ' + why);
  try { unlinkSync(sock); } catch {}
  agent.stdin.end();
  setTimeout(() => { killScope(); process.exit(1); }, 1000);
}
