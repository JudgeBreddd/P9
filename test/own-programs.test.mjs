// P9's own programs where there is no shared slice (apps/server/own-programs.mjs): what counts as P9's and as a chat's, the
// command a notice names, and the memory guard on those sums. Stand-in lists on every system; real programs on Windows and macOS.
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import os from 'node:os';
import { firstArgument, ownMachine, ownPrograms, parsePs, parseVmStat } from '../apps/server/own-programs.mjs';
import { startMemoryGuard } from '../apps/server/memory-guard.mjs';
import { reserveOf, shareOf } from '../apps/server/memory-limit.mjs';
import { launchTree, endTree } from '../apps/server/process-tree.mjs';

const MB = 2 ** 20, G = 2 ** 30, NOWHERE = !['win32', 'darwin'].includes(process.platform) && 'Linux reads its slice';
// [pid, parent, name, MB, start, session]
const table = (rows) => rows.map(([pid, ppid, name, mb, start = pid, session = 0]) => ({ pid, ppid, name, start: String(start), session, anon: mb * MB, swap: 0 }));
function machine(rows, options) {
  const m = { rows, lines: {} };
  m.own = ownPrograms({ programs: async () => table(m.rows), line: async (pid) => m.lines[pid] ?? '', daemon: 100, hosted: true, ...options });
  return m;
}
// The daemon, a chat on Windows (host, console, adapter, agent, MCP server) and another program.
const CHAT = [[1, 0, 'explorer.exe', 900], [100, 1, 'node.exe', 200], [200, 100, 'powershell.exe', 50], [201, 200, 'conhost.exe', 5], [202, 200, 'node.exe', 60], [203, 202, 'claude.exe', 400], [204, 203, 'node.exe', 70]];

test('all of P9 is the daemon and what it started; a chat is its own tree; other programs are neither', async () => {
  const m = machine([...CHAT, [300, 100, 'bash.exe', 10]]);
  assert.equal((await m.own.read(['200'])).anon, 795 * MB);
  assert.equal(m.own.size('200').anon, 585 * MB);
  assert.equal(m.own.size('999'), null, 'a chat whose programs ended');
  const failing = ownPrograms({ programs: async () => { throw new Error('no list'); } });
  assert.equal(await failing.read([]), null);
});

test('a parent younger than its child is another program with a used pid; a job seen in a chat stays its own after its parent ends', async () => {
  const m = machine([...CHAT, [50, 203, 'old.exe', 1000, 50], [210, 203, 'bash.exe', 5], [211, 210, 'python.exe', 800]]);
  assert.equal((await m.own.read(['200'])).anon, 1590 * MB, 'the program older than its "parent" is not counted');
  assert.equal(m.own.job('200'), false);
  m.rows = m.rows.filter(([pid]) => pid !== 210);
  assert.equal((await m.own.read(['200'])).anon, 1585 * MB);
  assert.equal(m.own.size('200').anon, 1385 * MB);
  assert.equal(m.own.job('200'), true, 'its agent no longer owns it');
  // macOS hands it to launchd, which is alive.
  m.rows = m.rows.map((row) => (row[0] === 211 ? [211, 1, ...row.slice(2)] : row));
  await m.own.read(['200']);
  assert.deepEqual([m.own.size('200').anon, m.own.job('200')], [1385 * MB, true]);
  // The pid used again by a program of nobody's.
  m.rows = m.rows.map((row) => (row[0] === 211 ? [211, 1, 'game.exe', 800, 900] : row));
  await m.own.read(['200']);
  assert.deepEqual([m.own.size('200').anon, m.own.job('200')], [585 * MB, false]);
});

test('the biggest command is named by its program and script; the job host, a cmd.exe around the adapter and the console never are', async () => {
  const m = machine([...CHAT, [210, 203, 'cmd.exe', 5], [211, 210, 'Python.exe', 3000]]);
  m.lines[211] = '"C:\\Program Files\\Python\\python.exe" "C:\\my work\\load.py" --key=sk-1';
  await m.own.read(['200']);
  const top = await m.own.biggest('200');
  assert.deepEqual([top.pid, top.start, top.text, top.bytes], [210, '210', 'python load.py', 3005 * MB]);
  assert.equal(await m.own.biggest('999'), null);
  // An agent P9 does not know by name, behind a .cmd: its own memory is no command, and a shell it starts is.
  const wrapped = [[1, 0, 'explorer.exe', 900], [100, 1, 'node.exe', 200], [200, 100, 'powershell.exe', 50], [201, 200, 'conhost.exe', 5], [202, 200, 'cmd.exe', 4], [203, 202, 'other-agent.exe', 2000]];
  const w = machine(wrapped);
  await w.own.read(['200']);
  assert.equal(await w.own.biggest('200'), null);
  w.rows = [...wrapped, [210, 203, 'pwsh.exe', 50], [211, 210, 'rg.exe', 4000]];
  w.lines[211] = 'rg.exe sk-secret';
  await w.own.read(['200']);
  assert.deepEqual([(await w.own.biggest('200')).pid, (await w.own.biggest('200')).text], [210, 'rg']);
  // macOS: no host. The first program runs the agent; the program of a group of its own below the agent is a command.
  const mac = machine([[1, 0, 'launchd', 9], [100, 1, 'node', 200], [200, 100, 'node', 60], [203, 200, 'claude', 400, 203, 200], [204, 203, 'node', 2500, 204, 200], [210, 203, 'python3', 3000, 210, 210]], { hosted: false });
  await mac.own.read(['200']);
  assert.equal((await mac.own.biggest('200')).pid, 210);
});

test('the script is the first argument, quoted or not', () => {
  assert.equal(firstArgument('python3 /w/load.py --key=1'), '/w/load.py');
  assert.equal(firstArgument('"C:\\a b\\node.exe" "C:\\c d\\x.mjs"'), 'C:\\c d\\x.mjs');
  assert.equal(firstArgument('node'), '');
});

test('macOS: ps and vm_stat are read; a program that ended and names with spaces', () => {
  const programs = parsePs(`    1     0     1 Ss    12000 Thu Dec 24 08:00:00 2026     /sbin/launchd
  501     1   501 S+   204800 Thu Dec  3 09:05:07 2026     /Applications/My App.app/Contents/MacOS/My App
  502   501   501 Z         0 Thu Dec 24 09:05:08 2026     (node)
`);
  assert.deepEqual(programs.map((p) => [p.pid, p.ppid, p.session, p.anon, p.name]), [[1, 0, 1, 12000 * 1024, 'launchd'], [501, 1, 501, 200 * MB, 'My App']]);
  assert.equal(programs[1].start, String(Date.UTC(2026, 11, 3, 9, 5, 7)));
  assert.equal(parseVmStat(`Mach Virtual Memory Statistics: (page size of 16384 bytes)
Pages free:                               10000.
Pages active:                            300000.
Pages purgeable:                           5000.
File-backed pages:                        85000.
`), 100000 * 16384);
  assert.ok(Number.isNaN(parseVmStat('')));
});

// A 32 GB machine with no slice; chats in GB, idle ones first.
function guarded(t, { other, chats, command = null }) {
  const did = [], told = [], w = { other: other * G, clock: 1e6, told, chats: chats.map((c) => ({ ...c, title: 'Chat ' + c.id, unit: c.id })) };
  const total = 32 * G, all = () => w.chats.reduce((n, c) => n + c.gb * G, 0);
  const reading = (anon) => ({ working: anon, anon, swap: 0, file: 0, inactive: 0, current: anon, held: anon, cap: null, pressure: 0 });
  w.available = () => Math.max(0, total - w.other - all());
  const never = async () => assert.fail('nothing to reclaim or push without a slice');
  w.guard = startMemoryGuard({ whole: async () => reading(all()), part: async (unit) => reading(w.chats.find((c) => c.unit === unit).gb * G), reclaim: never, push: never,
    everyMs: 0, now: () => w.clock, lag: () => 5, log: () => {}, machine: async () => ({ total, available: w.available(), swapFree: 0, pressure: 0 }),
    scopes: () => w.chats, idle: () => w.chats.filter((c) => c.idle).map((c) => c.id), command: async () => command, tell: (id, text) => told.push(id),
    act: () => { const c = w.chats.find((x) => x.idle); if (!c) return {}; did.push(c.id); w.chats = w.chats.filter((x) => x !== c); return { stopped: [c], live: [] }; } });
  t.after(() => w.guard.close());
  w.check = async () => { w.clock += 5000; await w.guard.check(); return did.splice(0); };
  return w;
}

test('with no slice: idle chats stop, oldest first, only while the machine is short and P9 is over its share; a working chat never', async (t) => {
  const w = guarded(t, { other: 5, chats: [{ id: 'a', gb: 1, idle: true }, { id: 'b', gb: 1, idle: true }, { id: 'c', gb: 1, idle: true }, { id: 'busy', gb: 9.7 }] });
  assert.deepEqual(await w.check(), [], 'over its share, but the machine has room');
  w.other += w.available() - reserveOf(32 * G) + 5 * G;
  assert.deepEqual([await w.check(), await w.check()], [['a'], ['b']]);
  assert.ok(12 * G > shareOf(32 * G) && w.available() < reserveOf(32 * G));
  assert.deepEqual([await w.check(), await w.check()], [['c'], []], 'the last one brings it under its share; the working chat stays');
  assert.match(w.guard.health().machine.txt, /This computer is low on memory/);
  assert.equal(w.guard.state(), null, 'no notice about a limit P9 does not have');
});

test('with no slice: the chat that grew is named with its command, and idle chats that could not cover it stay', async (t) => {
  const w = guarded(t, { other: 14, chats: [{ id: 'idle', gb: 1, idle: true }, { id: 'busy', gb: 8 }], command: { pid: 7, start: '9', text: 'python load.py', bytes: 4 * G } });
  assert.deepEqual(await w.check(), []);
  w.chats[1].gb = 13;
  assert.deepEqual(await w.check(), []);
  const { machine: notice } = w.guard.health();
  assert.match(notice.txt, /"Chat busy" grew by 5\.0 GB; its command python load\.py uses the most, 4\.0 GB\./);
  assert.deepEqual([notice.chat, notice.command, w.told], ['busy', { pid: 7, start: '9', text: 'python load.py' }, ['busy']]);
});

test('real programs: the sums follow a program that fills memory, and Stop command ends it and nothing else', { skip: NOWHERE, timeout: 120000 }, async (t) => {
  // An adapter that starts a shell, which starts a program that takes 300 MB.
  const hog = "const b = Buffer.alloc(300 * 2 ** 20, 1); setInterval(() => b.length, 1000)";
  const script = `const { spawn } = require('node:child_process');
    const c = process.platform === 'win32' ? spawn('powershell.exe', ['-NoProfile', '-Command', '& $env:P9_NODE -e $env:P9_HOG; exit 1'], { stdio: 'ignore' }) : spawn('/bin/sh', ['-c', '"$P9_NODE" -e "$P9_HOG"; exit 1'], { stdio: 'ignore', detached: true });
    process.stdout.write('up\\n'); setInterval(() => c.pid, 1000);`;
  const tree = launchTree([process.execPath, '-e', script], os.tmpdir(), { env: { P9_NODE: process.execPath, P9_HOG: hog } });
  t.after(() => endTree(tree));
  await once(tree.child.stdout, 'data');
  const other = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore' });
  t.after(() => other.kill());
  const own = ownPrograms(), key = String(tree.child.pid);
  let top = null, whole;
  // Windows counts memory as promised before the program has filled it, so the test waits for what is in RAM too.
  for (let i = 0; i < 100 && !(top?.bytes > 300 * MB && own.size(key).anon >= 290 * MB); i += 1) { await new Promise((resolve) => setTimeout(resolve, 200)); whole = await own.read([key]); top = await own.biggest(key); }
  assert.ok(top?.bytes > 300 * MB && top.bytes < 900 * MB, `the command holds its 300 MB: ${JSON.stringify(top)}`);
  assert.equal(top.text, 'node');
  assert.ok(own.size(key).anon >= 290 * MB, `the chat holds it in RAM: ${own.size(key).anon}`);
  assert.ok(whole.anon > own.size(key).anon, 'the daemon and its other program are counted too');
  const started = performance.now(), runs = 20;
  for (let i = 0; i < runs; i += 1) await own.read([key]);
  t.diagnostic(`one reading: ${((performance.now() - started) / runs).toFixed(1)} ms`);
  assert.deepEqual(await own.stop([key], key, { pid: top.pid, start: '1' }), { status: 409, error: 'command-gone' });
  assert.deepEqual(await own.stop([key], key, { pid: other.pid, start: top.start }), { status: 409, error: 'command-gone' });
  assert.deepEqual(await own.stop([key], key, { pid: top.pid, start: top.start }), { status: 200, stopped: true });
  assert.deepEqual([tree.child.exitCode, other.exitCode, other.signalCode], [null, null, null], 'the chat and the other program go on');
  const m = await ownMachine();
  assert.ok(m.total === os.totalmem() && m.available > 0 && m.available <= m.total, JSON.stringify(m));
});

test('real programs: the script is named by its file, never its other arguments', { skip: NOWHERE, timeout: 60000 }, async (t) => {
  const { mkdtemp, rm, writeFile } = await import('node:fs/promises'), path = await import('node:path');
  const dir = await mkdtemp(path.join(os.tmpdir(), 'p9 own-')); t.after(() => rm(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'load.mjs');
  await writeFile(file, 'const b = Buffer.alloc(200 * 2 ** 20, 1); console.log("up"); setInterval(() => b.length, 1000);');
  // A job left running by an adapter that is gone from its place above it: started here, it is the chat's first program's child.
  const adapter = spawn(process.execPath, ['-e', `const c = require('node:child_process').spawn(process.platform === 'win32' ? 'cmd.exe' : '/bin/sh', process.platform === 'win32' ? ['/d', '/s', '/c', '""' + process.execPath + '" "' + process.argv[1] + '" --key=sk-1"'] : ['-c', '"$0" "$1" --key=sk-1; exit 1', process.execPath, process.argv[1]], { stdio: ['ignore', 'inherit', 'ignore'], windowsVerbatimArguments: true });`, file], { stdio: ['ignore', 'pipe', 'inherit'] });
  const own = ownPrograms({ hosted: false }), key = String(adapter.pid);
  t.after(async () => { const c = await own.biggest(key); if (c) await own.stop([key], key, c); adapter.kill(); });
  await once(adapter.stdout, 'data');
  await own.read([key]);
  const text = (await own.biggest(key))?.text;
  assert.equal(text, process.platform === 'win32' ? 'node load.mjs' : 'node', 'a path with a space is left out where the line has no quotes');
});
