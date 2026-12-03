// U11 macro hooks (apps/server/macros.mjs hooks; chat.mjs's hook points; design note O282 hooks): the real
// chat.mjs with the stand-in agent, and the real engine against a private tmux server, as macro-runs test 7.
import test from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import fsp from 'node:fs/promises';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { randomUUID } from 'node:crypto';
import { mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { createMacros } from '../apps/server/macros.mjs';
import { createLifecycle } from '../apps/server/lifecycle.mjs';
import { openLedger } from '../apps/server/ledger.mjs';
import { createChat } from '../apps/server/chat.mjs';
import { idleStop } from '../apps/server/idle-stop.mjs';

const exec = promisify(execFile);
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const LIVE = ['starting', 'running', 'ending'];
const unitOf = (socket, tmux) => ({ ensureServer: () => tmux(['start-server', ';', 'set-option', '-g', 'exit-empty', 'off']), serverState: async () => {
  for (const pid of (await fsp.readdir('/proc')).filter((name) => /^\d+$/.test(name))) {
    const [comm, argv] = await Promise.all([`/proc/${pid}/comm`, `/proc/${pid}/cmdline`].map((file) => readFile(file, 'utf8').catch(() => '')));
    if (comm.trim() === 'tmux: server' && argv.split('\0').includes(socket)) return 'active';
  }
  return 'inactive';
} });

// One daemon: a chat, its engine and hooks. holdCwd(): holds the next run's folder check (preflight, before its claim):
// at resolves when a run reaches it, open() lets it go. holdServer(): the same for the next run's tmux start-server (the
// first step of its preflight). env: test-home switches createChat reads once.
let n = 0;
const holdNext = () => { let reached, open; const at = new Promise((r) => { reached = r; }), gate = new Promise((r) => { open = r; }); return { at, open, pass: () => (reached(), gate) }; };
async function daemon(t, { settleMs = 600000, env = {} } = {}) {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'p9-hooks-'));
  const ledger = openLedger(path.join(dir, 'ledger.db'));
  const socket = 'p9h-' + process.pid + '-' + (n += 1), tmp = await mkdtemp(path.join(os.tmpdir(), 'p9-hooks-tmux-'));
  let serverHold = null;
  const tmux = async (args) => { if (serverHold && args[0] === 'start-server') { const h = serverHold; serverHold = null; await h.pass(); } return exec('tmux', ['-L', socket, ...args], { env: { ...process.env, TMUX_TMPDIR: tmp }, timeout: 5000 }); };
  t.after(() => tmux(['kill-server']).catch(() => {}));
  const lifecycle = createLifecycle();
  const keys = Object.keys(env).length ? { P9_TEST_HOME: dir, ...env } : {};
  Object.assign(process.env, keys);
  const chat = createChat({ ledger, workspace: dir, state: dir, adapterOverride: path.join(import.meta.dirname, 'fake-acp-agent.mjs'), instance: 'hooks-' + process.pid + '-' + (n += 1), lifecycle });
  for (const key of Object.keys(keys)) delete process.env[key];
  let closed = false;
  const shutdown = () => { if (closed) return; closed = true; return chat.shutdown(); };
  t.after(shutdown);
  const macros = createMacros({ db: ledger.db, home: path.join(dir, 'projects'), record: chat.projects.record, link: chat.macroLink, lifecycle, tmux, ...unitOf(socket, tmux), settleMs });
  chat.macroHooks(macros.hooks);
  const project = (await chat.projects.create({ name: 'Site', work: { kind: 'p9' } })).project.id;
  const db = ledger.db;
  return { dir, ledger, socket, tmp, tmux, lifecycle, chat, macros, project, db, shutdown,
    holdCwd: () => {
      const link = chat.macroLink, cwd = link.cwd, h = holdNext();
      link.cwd = async (row) => { link.cwd = cwd; await h.pass(); return cwd(row); };
      return h;
    },
    holdServer: () => (serverHold = holdNext()),
    // A new chat, with the stand-in agent's files where it runs. folder: a workspace folder for it (made here), not the project's.
    async open(files = [], folder) {
      if (folder) await fsp.mkdir(path.join(dir, folder));
      const id = (await chat.create({ provider: 'claude', project, ...(folder && { folder }) })).conversation, cwd = await chat.macroLink.cwd(chat.macroLink.row(id));
      for (const f of files) for (const at of [cwd, dir]) await writeFile(path.join(at, f), '');
      return id;
    },
    save: async (body) => { const r = await macros.save(project, randomUUID(), { name: 'Hook', kind: 'command', ...body }); assert.equal(r.status, 200, JSON.stringify(r)); return r.macro; },
    rows: (trigger) => db.prepare('SELECT * FROM macro_runs WHERE trigger = ? ORDER BY started').all(trigger),
    said: (id) => db.prepare("SELECT data ->> '$.text' AS text FROM events WHERE conversation = ? AND type = 'user' ORDER BY cursor").all(id).map((r) => r.text),
    lines: () => readFile(path.join(dir, 'hook.log'), 'utf8').then((text) => text.split('\n').filter(Boolean), () => []),
  };
}
async function until(what, check, ms = 10000, s = null) {
  for (const end = Date.now() + ms; Date.now() < end; await wait(50)) { if (s) await s.macros.tick().catch(() => {}); const v = await check(); if (v) return v; }
  throw new Error('timed out: ' + what);
}
const idle = (s, id) => until('turn end', () => s.chat.macroLink.row(id)?.state !== 'turn');
const ended = (s, trigger, count) => until(trigger + ' runs ended', () => { const r = s.rows(trigger); return r.length >= count && r.every((x) => !LIVE.includes(x.state)) && r; }, 10000, s);
async function turn(s, id, text) { assert.equal((await s.chat.prompt(id, { text })).status, 202); await until('user event', () => s.said(id).includes(text)); await idle(s, id); }
// P9_MACRO_HOOK_REFUSED lines, read from stderr's console.error.
function refusals(t) {
  const seen = [], orig = console.error;
  console.error = (line, ...rest) => { if (String(line).includes('P9_MACRO_HOOK_REFUSED')) seen.push(JSON.parse(line)); else orig(line, ...rest); };
  t.after(() => { console.error = orig; });
  return seen;
}

test('test 1: settle fires once per epoch: Stop, Stop again and archive run it once, with the settle macro changed between (#648 r1c 1); a new message and Stop run it again', async (t) => {
  const s = await daemon(t), log = refusals(t), id = await s.open();
  await s.save({ name: 'A', command: `echo A >> ${s.dir}/hook.log`, settle: true });
  await turn(s, id, 'one');
  await s.chat.stop(id);
  await ended(s, 'settle', 1);
  await s.save({ name: 'B', command: `echo B >> ${s.dir}/hook.log`, settle: true }); // takes the settle role from A
  await s.chat.stop(id);
  assert.equal(s.chat.projects.chats.archive(id, { archived: true }).status, 200);
  // The second Stop's settle meets the archive's newer generation or the first one's claim; the archive's, the claim.
  await until('the second Stop and the archive settled', () => log.filter((l) => ['hook-fired', 'lifecycle-changed'].includes(l.why)).length + s.rows('settle').length === 3, 10000, s);
  assert.deepEqual(s.rows('settle').map((r) => r.name), ['A'], 'one claim per (chat, epoch), whichever macro has the role');
  s.chat.projects.chats.archive(id, { archived: false });
  await turn(s, id, 'two');
  await s.chat.stop(id);
  const rows = await ended(s, 'settle', 2);
  assert.equal(rows.length, 2);
  assert.notEqual(rows[0].epoch, rows[1].epoch);
  assert.deepEqual(await s.lines(), ['A', 'B']);
});

test('test 2: stop then delete settles once; a delete of a chat never stopped settles in its folder, with no event or note', async (t) => {
  const s = await daemon(t), a = await s.open(), b = await s.open();
  await s.save({ command: `echo "$P9_CHAT_FOLDER" >> ${s.dir}/hook.log; exit 3`, settle: true });
  await turn(s, a, 'a');
  await s.chat.stop(a);
  await ended(s, 'settle', 1);
  assert.equal((await s.chat.projects.chats.delete(a)).status, 200);
  await turn(s, b, 'b');
  const cwd = await s.chat.macroLink.cwd(s.chat.macroLink.row(b));
  assert.equal((await s.chat.projects.chats.delete(b)).status, 200);
  const rows = await ended(s, 'settle', 2);
  assert.deepEqual(rows.map((r) => [r.chat, r.state, r.code]), [[a, 'failed', 3], [b, 'failed', 3]], 'one settle each, the deleted one too');
  assert.equal((await s.lines())[1], cwd, 'in the deleted chat\'s folder');
  assert.equal(s.db.prepare("SELECT COUNT(*) AS n FROM events WHERE conversation = ? AND type IN ('macro', 'note')").get(b).n, 0);
});

test('test 3: shutdown fires nothing: no settle, and a running macro lives on', async (t) => {
  const s = await daemon(t), a = await s.open();
  const long = await s.save({ name: 'Serve', command: 'sleep 30' });
  await s.save({ name: 'Clean', command: `echo settle >> ${s.dir}/hook.log`, settle: true });
  await turn(s, a, 'a');
  assert.equal((await s.macros.run(a, long.id, 'click', long.rev)).status, 201);
  await s.shutdown();
  await wait(500);
  await s.macros.tick();
  assert.deepEqual(s.rows('settle'), []);
  assert.equal(s.rows('click')[0].state, 'running');
});

test('test 3b: a settle still in preflight when shutdown begins is refused at its claim and starts no command (#648 r1c 2)', async (t) => {
  const s = await daemon(t), log = refusals(t), a = await s.open();
  await s.save({ command: `echo settle >> ${s.dir}/hook.log`, settle: true });
  await turn(s, a, 'a');
  const held = s.holdCwd();
  await s.chat.stop(a);
  await held.at;
  const down = s.shutdown(); // already stopped, the chat is not on shutdown's stop list
  held.open();
  await down;
  await until('settle refused or run', () => log.some((l) => l.trigger === 'settle') || s.rows('settle').length);
  await wait(500);
  assert.deepEqual(s.rows('settle'), [], 'no claim');
  assert.deepEqual(log.map((l) => l.why), ['shutting-down']);
  assert.deepEqual(await s.lines(), [], 'no command started');
});

test('test 4: untrusted entries run no hook and are logged once each; a click still runs', async (t) => {
  const s = await daemon(t), log = refusals(t), id = await s.open();
  await s.save({ name: 'settle', command: `echo settle >> ${s.dir}/hook.log`, settle: true });
  const file = path.join(s.dir, 'projects', s.project, 'macros.json');
  await writeFile(file, (await readFile(file, 'utf8')).replaceAll('>> ', '>>'));
  await turn(s, id, 'one');
  await s.chat.stop(id);
  await until('settle refused', () => log.some((l) => l.trigger === 'settle'));
  assert.deepEqual(log.map((l) => [l.trigger, l.why]), [['settle', 'untrusted']]);
  assert.equal(s.db.prepare('SELECT COUNT(*) AS n FROM macro_runs').get().n, 0);
  const [m] = (await s.macros.list(s.project)).macros;
  assert.equal((await s.macros.run(id, m.id, 'click', m.rev)).status, 201);
});

test('test 5: a delete stops the chat\'s other runs at the next poll; its settle run lives until its limit', async (t) => {
  const s = await daemon(t, { settleMs: 2500 }), id = await s.open();
  const long = await s.save({ name: 'Serve', command: 'sleep 30' });
  await s.save({ name: 'Clean', command: 'sleep 30', settle: true });
  await turn(s, id, 'a');
  assert.equal((await s.macros.run(id, long.id, 'click', long.rev)).status, 201);
  assert.equal((await s.chat.projects.chats.delete(id)).status, 200);
  await until('settle started', () => s.rows('settle')[0]?.state === 'running');
  await until('click run stopped', () => s.rows('click')[0].state === 'stopped', 5000, s);
  assert.equal(s.rows('settle')[0].state, 'running', 'cleanup goes on');
  await until('settle run stopped at its limit', () => s.rows('settle')[0].state === 'stopped', 8000, s);
});

test('test 6: Stop All and a handoff fire nothing and claim nothing; a plain Stop after them fires', async (t) => {
  const s = await daemon(t), log = refusals(t), id = await s.open(['uuid-sessions']);
  await s.save({ command: `echo settle >> ${s.dir}/hook.log`, settle: true });
  await turn(s, id, 'one');
  await s.lifecycle.stopAll(async () => { const r = await s.chat.stopAll(); await s.macros.stopAll(); return r; });
  await until('refused by Stop All', () => log.some((l) => l.why === 'stop-all-running'));
  assert.equal((await s.chat.handoff(id)).status, 200);
  await wait(500);
  assert.deepEqual(s.rows('settle'), [], 'neither ran nor claimed');
  await s.chat.stop(id);
  await ended(s, 'settle', 1);
  assert.deepEqual(await s.lines(), ['settle']);
});

test('test 7: settle for a chat that still exists refuses when its folder cannot be opened, and never runs in the project folder (#648 r1 9)', async (t) => {
  const s = await daemon(t), log = refusals(t), id = await s.open([], 'site');
  await s.save({ command: `pwd >> ${s.dir}/hook.log`, settle: true });
  await turn(s, id, 'a');
  await fsp.rename(path.join(s.dir, 'site'), path.join(s.dir, 'site-moved'));
  assert.equal(s.chat.projects.chats.archive(id, { archived: true }).status, 200);
  await until('settle refused or run', () => log.some((l) => l.trigger === 'settle') || s.rows('settle').length);
  await wait(500);
  assert.deepEqual(s.rows('settle'), [], 'a settle ran');
  assert.ok(log.length && log.every((l) => l.why === 'folder-unavailable'), JSON.stringify(log));
  assert.deepEqual(await s.lines(), [], 'it ran somewhere');
});

test('test 8: an approval removed while a hook run is in preflight refuses it at its claim (#648 r2 1)', async (t) => {
  const s = await daemon(t), log = refusals(t), id = await s.open();
  const m = await s.save({ command: `echo settle >> ${s.dir}/hook.log`, settle: true });
  await turn(s, id, 'a');
  const held = s.holdCwd();
  await s.chat.stop(id);
  await held.at;
  assert.equal((await s.macros.remove(s.project, m.id, m.rev)).status, 200);
  held.open();
  await until('refused or run', () => log.length || s.rows('settle').length);
  await wait(300);
  assert.deepEqual(s.rows('settle'), [], 'it launched');
  // The claim's reread of macros.json finds the entry gone before the trust check would.
  assert.deepEqual(log.map((l) => l.why), ['macro-changed']);
  assert.deepEqual(await s.lines(), []);
});

test('test 8b: a hook whose trust is dropped while it is in preflight, with the same entry still on disk, is refused untrusted', async (t) => {
  const s = await daemon(t), log = refusals(t), id = await s.open();
  await s.save({ command: `echo settle >> ${s.dir}/hook.log`, settle: true });
  await turn(s, id, 'a');
  const held = s.holdCwd();
  await s.chat.stop(id);
  await held.at;
  s.db.prepare('UPDATE prefs SET value = ? WHERE key = ?').run('{}', 'macros-hash:' + s.project);
  held.open();
  await until('refused or run', () => log.length || s.rows('settle').length);
  await wait(300);
  assert.deepEqual(s.rows('settle'), [], 'it launched');
  assert.deepEqual(log.map((l) => l.why), ['untrusted']);
  assert.deepEqual(await s.lines(), []);
});

test('test 9: a Stop does not refuse the user\'s click still in preflight (#648 r2 2)', async (t) => {
  const s = await daemon(t), id = await s.open();
  const serve = await s.save({ name: 'Serve', command: 'sleep 30' });
  await turn(s, id, 'a');
  const click = s.holdCwd(), r = s.macros.run(id, serve.id, 'click', serve.rev);
  await click.at;
  await s.chat.stop(id);
  click.open();
  assert.equal((await r).status, 201, 'a Stop refused the user\'s click');
});

test('test 10: a settle still in preflight when the next prompt claims the chat never runs, even while that prompt reads its note (#648 r2 3, r1b 2)', async (t) => {
  const s = await daemon(t, { env: { P9_NOTE_MS: '1500' } }), log = refusals(t), id = await s.open();
  await s.save({ command: `echo settle >> ${s.dir}/hook.log`, settle: true });
  await turn(s, id, 'a');
  const held = s.holdCwd();
  await s.chat.stop(id);
  await held.at;
  const next = s.chat.prompt(id, { text: 'b' });
  await until('the prompt holds the chat in its note read', () => s.chat.macroLink.row(id)?.state === 'turn' && !s.said(id).includes('b'));
  held.open();
  await until('refused or run', () => log.length || s.rows('settle').length);
  assert.equal((await next).status, 202); // its agent starts before shutdown, so shutdown ends it
  await wait(300);
  assert.deepEqual(s.rows('settle'), [], 'the old settle ran in the new turn');
  assert.deepEqual(log.map((l) => l.why), ['lifecycle-changed']);
  assert.deepEqual(await s.lines(), []);
});

test('test 11: a chat moved to another project while its settle run is in preflight never runs it there (#648 r1b 4)', async (t) => {
  const s = await daemon(t), log = refusals(t), id = await s.open();
  const body = { name: 'Hook', kind: 'command', command: `echo "$P9_PROJECT_FOLDER" >> ${s.dir}/hook.log`, settle: true };
  const m = await s.save(body);
  const other = (await s.chat.projects.create({ name: 'Other', work: { kind: 'p9' } })).project.id;
  assert.equal((await s.macros.save(other, m.id, body)).macro.rev, m.rev, 'the same entry, approved in both');
  await turn(s, id, 'a');
  const held = s.holdServer();
  await s.chat.stop(id);
  await held.at;
  assert.equal((await s.chat.projects.chats.move(id, { project: other })).status, 200);
  held.open();
  await until('refused or run', () => log.length || s.rows('settle').length);
  await wait(300);
  assert.deepEqual(s.rows('settle'), [], 'it ran in the other project');
  assert.deepEqual(log.map((l) => l.why), ['lifecycle-changed']);
  assert.deepEqual(await s.lines(), []);
});

test('test 12: archiving an idle chat runs its settle macro before the archive stops its agent (#654 r1 1)', async (t) => {
  const s = await daemon(t), log = refusals(t), id = await s.open();
  s.chat.archived((chat) => setImmediate(() => idleStop({ chat: s.chat, db: s.db, only: chat }))); // as server.mjs
  await s.save({ name: 'A', command: `echo A >> ${s.dir}/hook.log`, settle: true });
  await turn(s, id, 'one');
  assert.ok(s.chat.isLive(id));
  assert.equal(s.chat.projects.chats.archive(id, { archived: true }).status, 200);
  await ended(s, 'settle', 1);
  await until('the archive stopped the agent', () => !s.chat.isLive(id), 10000, s);
  assert.deepEqual(log.map((l) => l.why), [], 'the stop cancelled the settle macro');
  assert.deepEqual(await s.lines(), ['A']);
  console.log('PASS #654: an archived idle chat ran its settle macro, then its agent stopped');
});
