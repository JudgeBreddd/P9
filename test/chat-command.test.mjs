// The command a memory notice names and what Stop command ends (apps/server/chat-command.mjs).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { biggestCommand, scopeCommands, stopCommand } from '../apps/server/chat-command.mjs';
import { procStat } from '../apps/server/process-tree.mjs';

const MB = 2 ** 20, temp = (t) => { const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'p9-command-')); t.after(() => fs.rmSync(dir, { recursive: true, force: true })); return dir; };
// A scope of made-up programs: [pid, parent, name, MB, ...arguments]; start is the pid's order. leads: the pids that lead
// their own session.
function scope(t, list, leads = []) {
  const dir = temp(t);
  fs.writeFileSync(path.join(dir, 'cgroup.procs'), list.map(([pid]) => pid).join('\n') + '\n');
  list.forEach(([pid, ppid, name, mb, ...args], i) => {
    const at = path.join(dir, String(pid)); fs.mkdirSync(at);
    fs.writeFileSync(path.join(at, 'stat'), `${pid} (${name}) S ${ppid} ${pid} ${leads.includes(pid) ? pid : 0} ${'0 '.repeat(15)}${100 + i} 0`);
    fs.writeFileSync(path.join(at, 'status'), `Name:\t${name}\nRssAnon:\t${mb * 1024} kB\nVmSwap:\t0 kB\n`);
    fs.writeFileSync(path.join(at, 'cmdline'), [name, ...args].join('\0') + '\0');
  });
  return dir;
}

test('the biggest command is the outermost shell below the agent with all it started, named by its program and script, never an argument', (t) => {
  const dir = scope(t, [[10, 1, 'node', 80], [11, 10, 'claude', 400], [12, 11, 'node', 60, 'mcp.js'], [20, 11, 'bash', 2, '-c', 'x'], [21, 20, 'bash', 2], [22, 21, 'python3', 3000, '/w/load.py', '--key=sk-1'], [30, 11, 'bash', 2], [31, 30, 'rg', 50, 'sk-secret']]);
  const top = biggestCommand(dir, dir);
  assert.deepEqual([top.pid, top.start, top.text, top.bytes, top.members.length], [20, '103', 'python3 load.py', 3004 * MB, 3]);
  assert.deepEqual(scopeCommands(dir, dir).commands.map((c) => c.text), ['python3 load.py', 'rg'], 'an argument that may hold a key is left out');
});

test('the agent, its adapter and its MCP servers are never a command, nor is one that started an agent', (t) => {
  const own = scope(t, [[10, 1, 'node', 80], [11, 10, 'claude', 3000], [12, 11, 'node', 900, 'mcp.js'], [20, 11, 'bash', 5]]);
  assert.equal(biggestCommand(own, own), null, 'the agent itself is the biggest');
  const nested = scope(t, [[10, 1, 'node', 80], [11, 10, 'claude', 300], [20, 11, 'bash', 5], [21, 20, 'codex', 3000]]);
  assert.deepEqual(scopeCommands(nested, nested).commands, []);
  // A job the agent left running, its parent gone.
  const left = scope(t, [[10, 1, 'node', 80], [11, 10, 'claude', 300], [40, 1, 'vite', 2000]]);
  assert.equal(biggestCommand(left, left).pid, 40);
  assert.deepEqual(scopeCommands(path.join(left, 'none'), left), { commands: [], alone: 0 });
});

test('a command whose shell became its program is named and can be stopped; an MCP server beside it is not a command', (t) => {
  const dir = scope(t, [[10, 1, 'node', 80], [11, 10, 'codex', 400], [12, 11, 'node', 2500, 'mcp.js'], [13, 12, 'chrome', 100], [20, 11, 'python3', 3000, '/w/load.py'], [21, 20, 'python3', 50]], [13, 20]);
  assert.deepEqual(scopeCommands(dir, dir).commands.map((c) => [c.pid, c.text, c.members.length]), [[20, 'python3 load.py', 2]]);
  assert.equal(biggestCommand(dir, dir).pid, 20);
});

test('Stop command ends the named command and all it started, SIGKILL for one that ignores it, and nothing else', { skip: process.platform !== 'linux', timeout: 30000 }, async (t) => {
  const dir = temp(t), run = (script) => { const child = spawn('bash', ['-c', script], { stdio: 'ignore' }); t.after(() => child.kill('SIGKILL')); return child; };
  // The oldest program of a scope is the agent's own, and start times count in 10 ms: the second starts clearly later.
  const pause = () => new Promise((resolve) => setTimeout(resolve, 300));
  const first = run('while :; do sleep 0.1; done');
  await pause();
  const hard = run("trap '' TERM; while :; do sleep 0.1; done");
  await pause();
  fs.writeFileSync(path.join(dir, 'cgroup.procs'), [first.pid, hard.pid].join('\n') + '\n');
  const start = (child) => procStat(child.pid).start;
  assert.deepEqual(await stopCommand(dir, { pid: hard.pid, start: '1' }), { status: 409, error: 'command-gone' }, 'the pid is another program now');
  assert.deepEqual(await stopCommand(dir, { pid: process.pid, start: procStat(process.pid).start }), { status: 409, error: 'command-gone' }, 'not in this chat');
  const ended = once(hard, 'exit');
  assert.deepEqual(await stopCommand(dir, { pid: hard.pid, start: start(hard) }), { status: 200, stopped: true });
  assert.equal((await ended)[1], 'SIGKILL');
  assert.equal(first.exitCode ?? first.signalCode, null, 'the other command goes on');
});
