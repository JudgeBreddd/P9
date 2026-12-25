// P9's own programs on Windows and macOS, for the memory guard (memory-guard.mjs) and Stop command: there is no shared
// slice there to read, so P9 lists the machine's programs and adds up those it started. A program is P9's while a line of
// living parents leads to the daemon, and a chat's while one leads to the first program of that chat's tree; one seen
// there once stays the chat's until it ends, since a job left running loses its parent.
// ponytail: a program whose parent ended before any check saw it is not counted; Windows' job objects and macOS' process
// groups would tell, at the cost of a handle or a group kept for every chat.
import { execFile } from 'node:child_process';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { quietFfi } from '../../packages/files/index.mjs';
import { childEnv } from './child-env.mjs';
import { biggestOf, commandsOf, endCommand, named } from './chat-command.mjs';

const run = promisify(execFile);
// Fixed programs by their full path; the English names and UTC keep the format, and a start time stays the same in summer.
const mac = async (file, ...args) => (await run(file, args, { env: { ...childEnv(), LC_ALL: 'C', TZ: 'UTC' }, timeout: 5000, maxBuffer: 16 * 2 ** 20 })).stdout;

// macOS: ps with pid, ppid, pgid, stat, rss, lstart, comm. An agent starts each command in a group of its own, so the group
// stands in for the session. A program that has ended but is not collected yet (Z) is left out.
export const parsePs = (text) => text.split('\n').flatMap((line) => {
  const m = line.match(/^\s*(\d+)\s+(\d+)\s+(\d+)\s+(\S+)\s+(\d+)\s+\w+\s+(\w+\s+\d+\s+[\d:]+\s+\d+)\s+(.+?)\s*$/);
  return m && !m[4].startsWith('Z') ? [{ pid: Number(m[1]), ppid: Number(m[2]), session: Number(m[3]), anon: Number(m[5]) * 1024, swap: 0,
    start: String(Date.parse(m[6] + ' UTC')), name: path.posix.basename(m[7]) }] : [];
});
// What programs can still take on macOS: free pages and those the system drops on demand. os.freemem() leaves the file cache out.
export function parseVmStat(text) {
  const size = Number(text.match(/page size of (\d+) bytes/)?.[1]), pages = (key) => Number(text.match(new RegExp(`^${key}:\\s+(\\d+)\\.`, 'm'))?.[1] ?? NaN);
  return (pages('Pages free') + pages('Pages purgeable') + pages('File-backed pages')) * size;
}

// Windows: every program in one call that starts none (SYSTEM_PROCESS_INFORMATION, 64-bit). anon is what only that program
// holds in RAM; swap the rest of what it was promised, which Windows holds in the page file or compressed.
let windows;
const loadWindows = () => (windows ??= quietFfi(async () => {
  const ffi = process.getBuiltinModule('node:ffi');
  const ntdll = ffi.dlopen('ntdll.dll', {
    NtQuerySystemInformation: { return: 'uint32', arguments: ['int32', 'buffer', 'uint32', 'buffer'] },
    NtQueryInformationProcess: { return: 'uint32', arguments: ['pointer', 'int32', 'buffer', 'uint32', 'buffer'] },
  }).functions;
  const kernel32 = ffi.dlopen('kernel32.dll', {
    OpenProcess: { return: 'pointer', arguments: ['uint32', 'int32', 'uint32'] },
    CloseHandle: { return: 'int32', arguments: ['pointer'] },
  }).functions;
  return { ffi, ntdll, kernel32 };
}));
const TOO_SMALL = 0xC0000004;
let list = Buffer.alloc(2 ** 20);
// A UNICODE_STRING at an offset of a buffer that also holds its text.
const wideAt = (buffer, at, base) => {
  const length = buffer.readUInt16LE(at), from = length ? Number(buffer.readBigUInt64LE(at + 8) - base) : 0;
  return length && from >= 0 && from + length <= buffer.length ? buffer.toString('utf16le', from, from + length) : '';
};
async function windowsPrograms() {
  const { ffi, ntdll } = await loadWindows(), needs = Buffer.alloc(4);
  let status;
  for (let i = 0; i < 5 && (status = ntdll.NtQuerySystemInformation(5, list, list.length, needs)) === TOO_SMALL; i += 1) list = Buffer.alloc(needs.readUInt32LE(0) + 2 ** 18);
  if (status !== 0) throw new Error(`NtQuerySystemInformation failed (0x${status.toString(16)})`);
  const base = ffi.getRawPointer(list), found = [];
  for (let at = 0, next = -1; next !== 0; at += next) {
    next = list.readUInt32LE(at);
    const size = (offset) => Number(list.readBigUInt64LE(at + offset)), anon = size(8);
    found.push({ pid: size(80), ppid: size(88), start: String(list.readBigUInt64LE(at + 32)), name: wideAt(list, at + 56, base), anon, swap: Math.max(0, size(200) - anon) });
  }
  return found;
}
async function windowsLine(pid) {
  const { ffi, ntdll, kernel32 } = await loadWindows();
  const handle = kernel32.OpenProcess(0x1000 /* PROCESS_QUERY_LIMITED_INFORMATION */, 0, pid);
  if (!handle) return '';
  try {
    const buffer = Buffer.alloc(2 ** 17);
    return ntdll.NtQueryInformationProcess(handle, 60 /* ProcessCommandLineInformation */, buffer, buffer.length, Buffer.alloc(4)) === 0 ? wideAt(buffer, 0, ffi.getRawPointer(buffer)) : '';
  } finally { kernel32.CloseHandle(handle); }
}

const machinePrograms = async () => (process.platform === 'win32' ? windowsPrograms() : parsePs(await mac('/bin/ps', '-axo', 'pid=,ppid=,pgid=,stat=,rss=,lstart=,comm=')));
const lineOf = async (pid) => (process.platform === 'win32' ? windowsLine(pid) : mac('/bin/ps', '-o', 'args=', '-p', String(pid)));
// The first argument of a command line, which names a script (chat-command.mjs named()).
export const firstArgument = (line) => { const m = line.match(/^\s*(?:"[^"]*"|\S+)\s+(?:"([^"]*)"|(\S+))/); return m?.[1] ?? m?.[2] ?? ''; };

// The whole machine, as memory-guard.mjs readMachine. Windows' free figure already counts what it can drop. No swap or
// pressure figure: P9 cannot push a chat out there, and waits for the reserve alone.
export async function ownMachine() {
  const available = process.platform === 'win32' ? os.freemem() : parseVmStat(await mac('/usr/bin/vm_stat').catch(() => ''));
  return available >= 0 ? { total: os.totalmem(), available: Math.min(available, os.totalmem()), swapFree: 0, pressure: 0 } : null;
}

// programs(): the machine's programs, [{ pid, ppid, start, name, session, anon, swap }]; line(pid): one's command line;
// a test passes its own. hosted: a chat's first program is P9's job host, not the agent. A chat is known by its key, the pid of its tree's first program as text (chat.mjs scopes()).
export function ownPrograms({ programs = machinePrograms, line = lineOf, daemon = process.pid, hosted = process.platform === 'win32' } = {}) {
  const owner = new Map(); // a program (pid and start) -> the first program of the tree it was seen in
  let groups = new Map(); // a chat's key -> its programs by pid, each with ppid 0 when its parent has ended
  const mark = (p) => `${p.pid}:${p.start}`;
  // A pid is used again after its program ends, so a parent younger than its child is another program.
  const listed = async () => {
    const all = new Map((await programs()).map((p) => [p.pid, { ...p, name: p.name.replace(/\.exe$/i, '').toLowerCase(), bytes: p.anon + p.swap }]));
    for (const p of all.values()) { const up = all.get(p.ppid); if (!up || up === p || Number(up.start) > Number(p.start)) p.ppid = 0; }
    return all;
  };
  const sum = (group) => {
    let anon = 0, swap = 0;
    for (const p of group.values()) { anon += p.anon; swap += p.swap; }
    return { working: anon, anon, swap, file: 0, inactive: 0, current: anon, held: anon, cap: null, pressure: 0 };
  };
  // The programs of a chat's tree that are never a command: the first one and, on Windows, where that is the job's
  // PowerShell host, those it started (the adapter, a cmd.exe that wraps it, the console).
  const base = (key) => new Set([...groups.get(key).values()].filter((p) => p.pid === Number(key) || (hosted && p.ppid === Number(key))).map((p) => p.pid));
  const commands = (key) => (groups.has(key) ? commandsOf(groups.get(key), base(key)) : { commands: [], alone: 0 });
  const own = {
    // One reading of all of P9, shaped as memory-guard.mjs readSlice, or null. keys: the live chats', whose sizes size() then gives.
    async read(keys) {
      const all = await listed().catch(() => null);
      if (!all) return null;
      const below = Map.groupBy(all.values(), (p) => p.ppid);
      const tree = (from) => { const found = new Map(from.map((p) => [p.pid, p])); for (const p of found.values()) for (const child of below.get(p.pid) ?? []) found.set(child.pid, child); return found; };
      groups = new Map();
      for (const key of new Set(keys)) {
        const first = all.get(Number(key));
        if (first) groups.set(key, tree([first, ...[...all.values()].filter((p) => owner.get(mark(p)) === mark(first))]));
      }
      owner.clear();
      for (const [key, group] of groups) for (const p of group.values()) owner.set(mark(p), mark(all.get(Number(key))));
      const self = all.get(daemon);
      return self ? sum(new Map([...tree([self]), ...[...groups.values()].flatMap((group) => [...group])])) : null;
    },
    size: (key) => (groups.has(key) ? sum(groups.get(key)) : null),
    // A job its agent left running, as process-tree.mjs scopeJob: a program of the chat whose parent is not (macOS hands it
    // to launchd, Windows leaves the pid of the one that ended).
    job: (key) => { const group = groups.get(key); return !!group && [...group.values()].some((p) => p.pid !== Number(key) && !group.has(p.ppid)); },
    async biggest(key) {
      const top = biggestOf(commands(key));
      return top && { ...top, text: named(top.text, firstArgument(await line(top.main).catch(() => ''))) };
    },
    async stop(keys, key, body) {
      await own.read(keys);
      return endCommand(commands(key).commands, body, async (members) => { const now = await listed(); return members.filter((m) => now.get(m.pid)?.start === m.start); });
    },
  };
  return own;
}
