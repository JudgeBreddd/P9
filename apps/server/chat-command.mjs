// The command using the most memory in a chat's scope, and ending it when the user presses Stop command. A command is what
// an agent runs through a shell, or a job it left running; the agent, its adapter and its MCP servers are never one, so a
// chat whose memory sits there has no command to stop. On Linux a chat's programs are its scope's (a cgroup folder); elsewhere
// own-programs.mjs finds them.
import { readFileSync, readlinkSync } from 'node:fs';
import path from 'node:path';
import { BINARY } from './agents.mjs';
import { procStat, stillAlive } from './process-tree.mjs';

const AGENTS = new Set(Object.values(BINARY).filter(Boolean)), SHELLS = new Set(['sh', 'bash', 'zsh', 'dash', 'fish', 'ksh', 'cmd', 'powershell', 'pwsh']);
const KILL_MS = 3000;
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// What a command is called: its program, and a script's file name. Never the whole command line: an argument can hold a key.
export const named = (exe, argument) => (exe + (/\.(?:[cm]?[jt]s|py|sh|rb|pl)$/.test(argument) ? ' ' + argument.split(/[\\/]/).pop() : '')).slice(0, 80);

// The commands running in a scope (commandsOf).
export function scopeCommands(folder, proc = '/proc') {
  const read = (pid, name) => { try { return readFileSync(path.join(proc, String(pid), name), 'utf8'); } catch { return ''; } };
  let pids = [];
  try { pids = readFileSync(path.join(folder, 'cgroup.procs'), 'utf8').split('\n').filter(Boolean).map(Number); } catch { return { commands: [], alone: 0 }; }
  const procs = new Map();
  for (const pid of pids) {
    const stat = procStat(pid, proc);
    if (!stat || stat.state === 'Z') continue;
    let exe = '';
    try { exe = path.basename(readlinkSync(path.join(proc, String(pid), 'exe'))).replace(/ \(deleted\)$/, ''); } catch { /* another user's, or gone */ }
    const status = read(pid, 'status'), kb = (key) => Number(new RegExp(`^${key}:\\s+(\\d+) kB$`, 'm').exec(status)?.[1] ?? 0);
    procs.set(pid, { ...stat, exe: exe || stat.name, bytes: (kb('RssAnon') + kb('VmSwap')) * 1024 });
  }
  const first = Math.min(...[...procs.values()].map((p) => Number(p.start)));
  const found = commandsOf(procs, new Set([...procs.values()].filter((p) => Number(p.start) === first).map((p) => p.pid)));
  for (const c of found.commands) c.text = named(c.text, read(c.main, 'cmdline').split('\0')[1] ?? '');
  return found;
}

// The commands among a chat's programs (by pid: { pid, ppid, name, exe, session, start, bytes }), biggest first:
// [{ pid, start, members, bytes, main, text }], pid the one the rest came from, main the biggest of them. alone: the size of
// the biggest process that belongs to none. base: the pids that run the agent, never a command by themselves.
export function commandsOf(procs, base) {
  const isAgent = (p) => AGENTS.has(p.name) || AGENTS.has(p.exe), isShell = (p) => SHELLS.has(p.exe) || SHELLS.has(p.name);
  // Up from a process to the agent that started it: its command is the outermost shell below that agent. A shell given one
  // program becomes it (bash -c "x"), so with no shell it is the process below the agent when that leads its own session:
  // agents start commands that way, and MCP servers in the agent's own. With no agent above, a job left running is its own
  // top process; under a program P9 does not know, the nearest shell.
  const rootOf = (p) => {
    const chain = [];
    let at = p;
    while (at && !isAgent(at) && chain.length < 64) { chain.push(at); at = procs.get(at.ppid); }
    const top = chain.at(-1);
    if (at && isAgent(at)) return chain.findLast(isShell) ?? (top.session === top.pid ? top : null);
    return !base.has(top.pid) ? top : chain.find((x) => isShell(x) && !base.has(x.pid)) ?? null;
  };
  const groups = new Map();
  let alone = 0;
  for (const p of procs.values()) {
    const root = isAgent(p) ? null : rootOf(p);
    if (!root) { alone = Math.max(alone, p.bytes); continue; }
    groups.set(root.pid, [...(groups.get(root.pid) ?? []), p]);
  }
  // A command that started an agent of its own is that agent's work, so it is not offered.
  for (const p of procs.values()) if (isAgent(p)) for (let at = procs.get(p.ppid), n = 0; at && n < 64; at = procs.get(at.ppid), n += 1) groups.delete(at.pid);
  const commands = [...groups].map(([pid, members]) => {
    const biggest = members.reduce((a, b) => (b.bytes > a.bytes ? b : a));
    return { pid, start: procs.get(pid).start, members: members.map(({ pid: id, start }) => ({ pid: id, start })), bytes: members.reduce((n, p) => n + p.bytes, 0),
      main: biggest.pid, text: biggest.exe ?? biggest.name };
  }).sort((a, b) => b.bytes - a.bytes);
  return { commands, alone };
}

// The biggest command, or null when none runs or something else of the chat's is bigger.
export const biggestOf = ({ commands: [top], alone }) => (top && top.bytes > alone ? top : null);
export const biggestCommand = (folder, proc) => biggestOf(scopeCommands(folder, proc));

// Ends one command named by its pid and start time, and all it started: SIGTERM, then SIGKILL for what is left (Windows
// ends a program at the first). commands: the chat's as they are now, so a pid used again, or a process that is no command
// of this chat, is never signalled. alive(members): those still running.
export async function endCommand(commands, { pid, start }, alive) {
  const found = commands.find((c) => c.pid === pid && c.start === start);
  if (!found) return { status: 409, error: 'command-gone' };
  let left = await alive(found.members);
  for (const signal of ['SIGTERM', 'SIGKILL']) {
    for (const one of left) try { process.kill(one.pid, signal); } catch { /* already gone */ }
    for (let waited = 0; waited < KILL_MS && (left = await alive(found.members)).length; waited += 100) await wait(100);
  }
  return left.length ? { status: 500, error: 'command-still-running' } : { status: 200, stopped: true };
}
export const stopCommand = (folder, body) => endCommand(scopeCommands(folder).commands, body, stillAlive);
