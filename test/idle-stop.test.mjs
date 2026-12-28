// #646: Settings > Chats, "Stop idle chats after" (apps/server/idle-stop.mjs). The check runs every 5 minutes and on a
// save; here a save runs it. Chats are made idle by moving their events back in the store.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { readFile } from 'node:fs/promises';
import { DatabaseSync } from 'node:sqlite';
import { start, call, pause, events, rows, agent } from './delegate-helpers.mjs';
import { daemon, ledgerPath, restart, root } from './helpers.mjs';
import { scopeJob } from '../apps/server/process-tree.mjs';
import { idleStop, scopeJobOf } from '../apps/server/idle-stop.mjs';

test('#646: a save stops the running chats idle past the set minutes, quietly, workers on their own clock, and leaves the ones in use, waiting, with a background task or a running sprint worker; a message resumes one', { timeout: 120000 }, async (t) => {
  const instance = await start(t);
  const db = new DatabaseSync(path.join(instance.directory, '.local', 'state', 'p9-foundation', 'p9.db'), { timeout: 5000 }); t.after(() => db.close());
  const make = async () => (await call(instance, '/chat', 'POST', { provider: 'claude' })).body.conversation;
  const has = async (id, type) => (await events(instance, id)).some((e) => e.type === type);
  const said = async (id, text, type = 'turn-end') => { await call(instance, `/chat/${id}/prompt`, 'POST', { text }); for (let i = 0; i < 300 && !(await has(id, type)); i += 1) await pause(100); assert.ok(await has(id, type), `${text}: no ${type}`); };
  const age = (id, hours = 3) => { db.prepare('UPDATE events SET at = at - ? WHERE conversation = ?').run(hours * 3600_000, id); db.prepare('UPDATE conversations SET created = created - ? WHERE id = ?').run(hours * 3600_000, id); };
  const state = async (id) => { const s = (await rows(instance)).find((c) => c.id === id).state; return ['idle', 'running', 'turn'].includes(s) ? 'live' : s; };
  const settled = async (ids) => { for (let i = 0; i < 100 && (await Promise.all(ids.map(state))).includes('stopping'); i += 1) await pause(100); return Promise.all(ids.map(state)); };

  // The setting: 61 minutes until set, only the listed minutes are taken, and Never stops nothing.
  const first = await call(instance, '/idle-stop');
  assert.deepEqual([first.status, first.body.minutes, first.body.choices], [200, 61, [0, 61, 120, 240, 1440]], JSON.stringify(first.body));
  for (const body of [{ minutes: 5 }, { minutes: '61' }, { minutes: 61, all: true }, {}, [61]]) assert.equal((await call(instance, '/idle-stop', 'POST', body)).status, 400, JSON.stringify(body));

  const old = await make(), fresh = await make(), waiting = await make(), bg = await make();
  for (const id of [old, fresh]) await said(id, 'hello');
  await said(waiting, 'ask', 'question');
  await said(bg, 'bg-hold');
  // A Codex chat with no background work: stopped like a Claude one.
  const codex = (await call(instance, '/chat', 'POST', { provider: 'codex' })).body.conversation;
  await said(codex, 'hello');
  // A chat and the worker its agent opened, both idle: both stop.
  const a = await agent(t, instance, { mode: 'Auto' }), parent = a.conversation, child = (await a.tool('open_chat', { text: 'hello', key: 'w' })).chat;
  for (const id of [parent, child]) { for (let i = 0; i < 300 && !(await has(id, 'turn-end')); i += 1) await pause(100); assert.ok(await has(id, 'turn-end'), 'no turn-end'); }
  // A worker idle past the minutes under a lead used just now: the worker stops on its own clock, the lead runs on.
  const b = await agent(t, instance, { mode: 'Auto' }), lead = b.conversation, kept = (await b.tool('open_chat', { text: 'hello', key: 'k' })).chat;
  for (const id of [lead, kept]) { for (let i = 0; i < 300 && !(await has(id, 'turn-end')); i += 1) await pause(100); assert.ok(await has(id, 'turn-end'), 'no turn-end'); }
  // A sprint worker (opened with an item) and its lead, both idle: the worker is kept, so Sprint View keeps its buttons, and holds its lead.
  const sp = await agent(t, instance, { mode: 'Auto' }), sLead = sp.conversation, sWorker = (await sp.tool('open_chat', { text: 'hello', item: 'S1', done_means: 'x', checks: ['Tests pass'] })).chat;
  assert.ok(sWorker, 'no sprint worker');
  for (const id of [sLead, sWorker]) { for (let i = 0; i < 300 && !(await has(id, 'turn-end')); i += 1) await pause(100); assert.ok(await has(id, 'turn-end'), 'no turn-end'); }
  // O810: last used long ago, but its agent was started or taken back just now: that is no use of the chat, and it still gets the minutes from then.
  const started = await make();
  await said(started, 'hello');
  for (const id of [old, waiting, bg, parent, child, kept, codex, sLead, sWorker, started]) age(id);
  const used = (await rows(instance)).find((c) => c.id === started).used;
  db.prepare("INSERT INTO events (conversation, type, data, at) VALUES (?, 'config', '{}', ?)").run(started, Date.now());
  assert.equal((await rows(instance)).find((c) => c.id === started).used, used, 'a start counted as use');

  assert.equal((await call(instance, '/idle-stop', 'POST', { minutes: 0 })).body.stopped, 0);
  assert.equal(await state(old), 'live', 'Never stopped a chat');

  const saved = await call(instance, '/idle-stop', 'POST', { minutes: 61 });
  assert.deepEqual([saved.status, saved.body.minutes, saved.body.stopped], [200, 61, 5], JSON.stringify(saved.body));
  assert.deepEqual(await settled([old, child, parent, fresh, waiting, bg, lead, kept, codex, sLead, sWorker, started]), ['stopped', 'stopped', 'stopped', 'live', 'live', 'live', 'live', 'stopped', 'stopped', 'live', 'live', 'live'], 'old, child, parent, fresh, waiting, bg, lead, kept, codex, sprint lead, sprint worker, started');
  // A stopped worker holds no process: its agent is gone, whatever its lead is doing.
  const running = async (pid) => { try { return !/\) Z /.test(await readFile('/proc/' + pid + '/stat', 'utf8')); } catch { return false; } };
  for (const id of [child, kept]) {
    const pid = Number(/-(\d+)-\d+$/.exec(db.prepare('SELECT session FROM conversations WHERE id = ?').get(id)?.session ?? '')?.[1]);
    assert.ok(pid > 0, 'no agent pid in the session id');
    for (let i = 0; i < 50 && await running(pid); i += 1) await pause(100);
    assert.equal(await running(pid), false, 'a stopped worker left its agent running');
  }
  // Each stopped event says P9 stopped it for idle time, and after how long, so a screen names the chat in a notice.
  for (const id of [old, codex, kept]) assert.deepEqual((({ by, minutes }) => [by, minutes])((await events(instance, id)).findLast((e) => e.type === 'stopped')?.data ?? {}), ['idle', 61]);
  // The next check finds nothing new.
  assert.equal((await call(instance, '/idle-stop', 'POST', { minutes: 61 })).body.stopped, 0);
  assert.equal((await call(instance, '/idle-stop')).body.minutes, 61, 'the setting was not kept');

  // A message into a stopped chat resumes it where it left off.
  const before = (await events(instance, old)).length;
  await said(old, 'again', 'resumed');
  for (let i = 0; i < 300 && !(await events(instance, old)).slice(before).some((e) => e.type === 'turn-end'); i += 1) await pause(100);
  assert.ok((await events(instance, old)).slice(before).some((e) => e.type === 'turn-end'), 'the resumed chat did not answer');
  console.log('PASS #646: 5 of 12 chats stopped (old, a Codex chat, a worker and its lead, and a worker under a lead in use); fresh, waiting, background-task chats, the lead in use, a sprint and a chat just started ran on; a message resumed one');
});

test('#646: archiving a chat stops its agent once it is idle, at once or at its turn\'s end, never mid-turn, with the setting at Never too; a message resumes it', { timeout: 60000 }, async (t) => {
  const instance = await start(t);
  assert.equal((await call(instance, '/idle-stop', 'POST', { minutes: 0 })).status, 200); // archived counts as unused whatever the setting
  const make = async () => (await call(instance, '/chat', 'POST', { provider: 'claude' })).body.conversation;
  const has = async (id, type) => (await events(instance, id)).some((e) => e.type === type);
  const state = async (id) => (await rows(instance)).find((c) => c.id === id).state;
  const until = async (id, want) => { for (let i = 0; i < 100 && (await state(id)) !== want; i += 1) await pause(100); return state(id); };
  const idle = await make(), busy = await make();
  await call(instance, `/chat/${idle}/prompt`, 'POST', { text: 'hello' });
  for (let i = 0; i < 300 && !(await has(idle, 'turn-end')); i += 1) await pause(100);
  await call(instance, `/chat/${busy}/prompt`, 'POST', { text: 'gate' });
  for (let i = 0; i < 300 && !(await has(busy, 'update')); i += 1) await pause(100);
  // Idle: stopped as soon as it is archived.
  assert.equal((await call(instance, `/chat/${idle}/archive`, 'POST', { archived: true })).status, 200);
  assert.equal(await until(idle, 'stopped'), 'stopped', 'an idle archived chat stops');
  // Mid-turn: archived, its turn runs on; at the turn's end it stops.
  assert.equal((await call(instance, `/chat/${busy}/archive`, 'POST', { archived: true })).status, 200);
  await pause(1500);
  assert.equal(await state(busy), 'turn', 'a turn is never cut by an archive');
  assert.equal(await has(busy, 'turn-end'), false);
  fs.writeFileSync(path.join(instance.workspace, 'go'), '');
  assert.equal(await until(busy, 'stopped'), 'stopped', 'stopped at its turn\'s end');
  assert.ok(!(await events(instance, busy)).some((e) => e.type === 'turn-end' && e.data?.stopReason === 'cancelled'), 'the turn ended on its own');
  // Brought back, a message resumes it.
  assert.equal((await call(instance, `/chat/${idle}/archive`, 'POST', { archived: false })).status, 200);
  assert.equal((await call(instance, `/chat/${idle}/prompt`, 'POST', { text: 'again' })).status, 202);
  for (let i = 0; i < 300 && !(await has(idle, 'resumed')); i += 1) await pause(100);
  assert.ok(await has(idle, 'resumed'), 'resumed after unarchive');
  console.log('PASS #646 archive: an idle archived chat stopped at once, a busy one at its turn\'s end with its turn whole, both under Never; a message resumed one');
});

test('Codex in the idle stop: a chat with a command left running in the background is kept, and stopped once it ends', { timeout: 120000 }, async (t) => {
  const instance = await daemon(t, undefined, false, async () => ({ args: ['--acp-override', path.join(root, 'test/fake-acp-v2-agent.mjs')] }));
  const db = new DatabaseSync(path.join(instance.directory, '.local', 'state', 'p9-foundation', 'p9.db'), { timeout: 5000 }); t.after(() => db.close());
  const has = async (id, n) => (await events(instance, id)).filter((e) => e.type === 'turn-end').length >= n;
  const said = async (id, text, n) => { await call(instance, `/chat/${id}/prompt`, 'POST', { text }); for (let i = 0; i < 300 && !(await has(id, n)); i += 1) await pause(100); assert.ok(await has(id, n), text + ': no turn-end'); };
  const age = (id) => { db.prepare('UPDATE events SET at = at - ? WHERE conversation = ?').run(3 * 3600_000, id); db.prepare('UPDATE conversations SET created = created - ? WHERE id = ?').run(3 * 3600_000, id); };
  const state = async (id) => { for (let i = 0; i < 100; i += 1) { const s = (await rows(instance)).find((c) => c.id === id).state; if (s !== 'stopping') return ['idle', 'running', 'turn'].includes(s) ? 'live' : s; await pause(100); } return 'stopping'; };
  const make = async () => (await call(instance, '/chat', 'POST', { provider: 'codex' })).body.conversation;
  const quiet = await make(), busy = await make();
  await said(quiet, 'echo', 1);
  await said(busy, 'bgkeep', 1);
  for (const id of [quiet, busy]) age(id);
  assert.equal((await call(instance, '/idle-stop', 'POST', { minutes: 61 })).body.stopped, 1);
  assert.deepEqual([await state(quiet), await state(busy)], ['stopped', 'live'], 'the chat with a background command keeps running');
  await said(busy, 'bgdone', 2);
  age(busy);
  assert.equal((await call(instance, '/idle-stop', 'POST', { minutes: 61 })).body.stopped, 1);
  assert.equal(await state(busy), 'stopped', 'its command ended: stopped');
});

test('idle stop at Never reads no chat list unless an archived chat is running', async () => {
  const { idleStop } = await import('../apps/server/idle-stop.mjs');
  const db = new DatabaseSync(':memory:');
  db.exec("CREATE TABLE conversations (id TEXT, archived INTEGER); INSERT INTO conversations VALUES ('open', 0), ('done', 1)");
  let lists = 0;
  const chat = (live) => ({ stopAfter: () => 0, idleLive: () => live, list: () => { lists += 1; return []; }, isLive: () => true, info: () => null, stopIdle: () => false });
  assert.deepEqual(idleStop({ chat: chat(['open']), db }), []);
  assert.equal(lists, 0, 'no archived chat running: no list read');
  idleStop({ chat: chat(['open', 'done']), db });
  assert.equal(lists, 1, 'an archived chat running: the list is read');
});

test('archives in one turn share one idle-stop pass, and that pass stops only the archived families named', async () => {
  const { idleStop } = await import(path.join(root, 'apps/server/idle-stop.mjs'));
  const chats = [
    { id: 'a', archived: true }, { id: 'b', archived: true }, { id: 'd', archived: true }, { id: 'c', archived: false },
  ].map((c) => ({ ...c, provider: 'claude', used: 0, state: 'idle' }));
  let lists = 0;
  const stopped = [];
  const chat = {
    stopAfter: () => 0, idleLive: () => chats.map((c) => c.id), list: () => { lists += 1; return chats; },
    isLive: () => true, info: () => ({ state: 'idle' }), stopIdle: (id) => { stopped.push(id); return true; },
  };
  const db = { prepare: () => { throw new Error('no schedules table'); } };
  assert.deepEqual(idleStop({ chat, db, only: ['a', 'b'] }).sort(), ['a', 'b'], 'd was archived but not named, c is open');
  assert.equal(lists, 1, 'one chat list read for both');
  assert.deepEqual(idleStop({ chat, db, only: 'd' }), ['d']);
  assert.deepEqual(idleStop({ chat, db, only: ['gone'] }), [], 'an id no longer listed stops nothing');
  assert.deepEqual(stopped.sort(), ['a', 'b', 'd']);
});

test('a chat used just now is not stopped at its first idle point nor at Never, and is stopped once older than the minutes', async () => {
  const { idleStop } = await import(path.join(root, 'apps/server/idle-stop.mjs'));
  const now = Date.now();
  for (const [minutes, used, want] of [[61, now, []], [0, now, []], [0, 0, []], [61, 0, ['a', 'b']]]) {
    const chats = [{ id: 'a' }, { id: 'b' }].map((c) => ({ ...c, provider: 'claude', used, state: 'idle', archived: false }));
    const stopped = [];
    const chat = {
      stopAfter: () => minutes, idleLive: () => chats.map((c) => c.id), list: () => chats,
      isLive: () => true, info: () => ({ state: 'idle' }), stopIdle: (id) => { stopped.push(id); return true; },
    };
    const db = { prepare: () => ({ get: () => undefined, all: () => [] }) };
    assert.deepEqual(idleStop({ chat, db, now }), want, `minutes ${minutes}, used ${used ? 'just now' : 'long ago'}`);
    assert.deepEqual(stopped, want);
  }
});

// The kept chat end to end: a real update hand-over (holders.mjs) with a stand-in systemd that runs each scope's command
// in place and answers every scope as stopped, so the holders run here with no user manager.
for (const [provider, agentFile, hold, release] of [['claude', 'fake-acp-agent.mjs', 'bg-hold', 'bg-release'], ['codex', 'fake-acp-v2-agent.mjs', 'bgkeep', 'bgdone']]) {
  test(`an update hands over an idle chat and one with a background task open (${provider}) as they were: no resume line, and neither stops at its first idle point`, { skip: process.platform !== 'linux' && 'holders are Linux only', timeout: 120000 }, async (t) => {
    const runtime = fs.mkdtempSync(path.join(os.tmpdir(), 'p9-run-')), bin = path.join(runtime, 'bin');
    fs.mkdirSync(path.join(runtime, 'systemd'));
    fs.writeFileSync(path.join(runtime, 'systemd', 'private'), ''); // what hasUserManager looks for
    fs.mkdirSync(bin);
    for (const [name, text] of [['systemd-run', 'while [ "$1" != -- ]; do shift; done; shift; exec "$@"\n'], ['systemctl', 'case " $* " in *" is-active "*) echo inactive; exit 3;; esac\n']]) {
      fs.writeFileSync(path.join(bin, name), '#!/bin/sh\n' + text); fs.chmodSync(path.join(bin, name), 0o755);
    }
    const first = await daemon(t, undefined, false, async () => ({ args: ['--acp-override', path.join(root, 'test', agentFile)],
      path: bin + path.delimiter + process.env.PATH, env: { INVOCATION_ID: 'test', XDG_RUNTIME_DIR: runtime } }));
    const passes = [];
    t.after(() => { for (const pass of passes) fs.rmSync(pass, { force: true }); }); // each holder stops once no daemon holds it
    t.after(() => fs.rmSync(runtime, { recursive: true, force: true }));
    const count = async (instance, id, type) => (await events(instance, id)).filter((e) => e.type === type).length;
    const said = async (instance, id, text) => {
      const n = await count(instance, id, 'turn-end');
      assert.equal((await call(instance, `/chat/${id}/prompt`, 'POST', { text })).status, 202);
      for (let i = 0; i < 300 && (await count(instance, id, 'turn-end')) <= n; i += 1) await pause(100);
      assert.ok((await count(instance, id, 'turn-end')) > n, text + ': no turn-end');
    };
    const state = async (instance, id) => { for (let i = 0; i < 100; i += 1) { const s = (await rows(instance)).find((c) => c.id === id).state; if (s !== 'stopping') return ['idle', 'running', 'turn'].includes(s) ? 'live' : s; await pause(100); } return 'stopping'; };
    const make = async () => (await call(first, '/chat', 'POST', { provider })).body.conversation;
    const task = await make(), idle = await make(), taken = await make();
    await said(first, task, hold);
    await said(first, taken, 'hello echo');
    await said(first, idle, 'hello echo');
    // O810: last used 3 hours ago when the update comes.
    const db = new DatabaseSync(ledgerPath(first), { timeout: 5000 });
    db.prepare('UPDATE events SET at = at - ? WHERE conversation = ?').run(3 * 3600_000, taken); db.prepare('UPDATE conversations SET created = created - ? WHERE id = ?').run(3 * 3600_000, taken); db.close();
    const used = (await rows(first)).find((c) => c.id === taken).used;
    // The update's pass (update.mjs grant), then the old daemon goes down and leaves the agents to the next one.
    for (const folder of fs.readdirSync(path.join(runtime, 'p9-holders'))) {
      const pass = path.join(runtime, 'p9-holders', folder, 'pass.json');
      passes.push(pass);
      fs.writeFileSync(pass, JSON.stringify({ deadline: Date.now() + 120_000 }));
    }
    const before = Object.fromEntries(await Promise.all([task, idle].map(async (id) => [id, (await events(first, id)).length])));
    const exited = new Promise((r) => (first.child.exitCode !== null ? r() : first.child.once('exit', r)));
    first.child.kill('SIGTERM');
    await exited;
    const second = await restart(t, first, 'state-2');
    // A prompt waits for the restart's recovery, so its answer comes from the agent taken back: a new start would write a resume line.
    await said(second, idle, 'again echo');
    for (const folder of fs.readdirSync(path.join(runtime, 'p9-holders'))) fs.rmSync(path.join(runtime, 'p9-holders', folder, 'pass.json'), { force: true }); // what the swap does when it is done
    assert.equal((await rows(second)).find((c) => c.id === taken).used, used, 'the update counted as use of the chat');
    // Two used just now and one just taken back: the idle check stops none, before or after the task ends.
    assert.equal((await call(second, '/idle-stop', 'POST', { minutes: 61 })).body.stopped, 0, 'a kept chat was stopped at its first idle point');
    await said(second, task, release);
    assert.equal((await call(second, '/idle-stop', 'POST', { minutes: 61 })).body.stopped, 0, 'a kept chat was stopped once its task ended');
    assert.equal(await state(second, taken), 'live', 'just taken back');
    for (const id of [task, idle]) {
      assert.equal(await state(second, id), 'live');
      const since = (await events(second, id)).slice(before[id]).map((e) => e.type);
      assert.ok(!since.some((type) => ['resumed', 'connected', 'stopped'].includes(type)), 'the update showed in the chat: ' + since.join(', '));
    }
  });
}

test('a worker waiting for its usage limit to reset keeps its lead running, stopped itself or not', async () => {
  for (const [limit, live, want] of [[{ waiting: true }, false, []], [{ waiting: true }, true, ['worker']], [{ waiting: false }, false, ['lead']], [null, false, ['lead']]]) {
    const chats = [{ id: 'lead' }, { id: 'worker', parent: 'lead', limit }].map((c) => ({ ...c, provider: 'claude', used: 0, state: 'idle', archived: false }));
    const chat = { stopAfter: () => 61, idleLive: () => (live ? ['lead', 'worker'] : ['lead']), list: () => chats, isLive: (id) => id === 'lead' || live, info: () => ({ state: 'idle' }), stopIdle: () => true };
    const db = { prepare: () => ({ get: () => undefined, all: () => [] }) };
    assert.deepEqual(idleStop({ chat, db, now: Date.now() }), want, JSON.stringify([limit, live]));
  }
});

test('workers stop once quiet on their own clock while their lead is in use, and the lead keeps running', async () => {
  const { idleStop } = await import(path.join(root, 'apps/server/idle-stop.mjs'));
  const now = Date.now();
  const chats = [
    { id: 'lead', used: now }, { id: 'done', parent: 'lead', archived: true, used: now }, { id: 'open', parent: 'lead', used: 0 },
  ].map((c) => ({ ...c, provider: 'claude', state: 'idle' }));
  const stopped = [];
  const chat = {
    stopAfter: () => 61, idleLive: () => chats.map((c) => c.id), list: () => chats,
    isLive: () => true, info: () => ({ state: 'idle' }), stopIdle: (id) => { stopped.push(id); return true; },
  };
  const db = { prepare: () => { throw new Error('no schedules table'); } };
  assert.deepEqual(idleStop({ chat, db, now }), ['done', 'open'], 'the archived worker and the open worker unused for the minutes stop; the lead in use runs on');
  assert.deepEqual(idleStop({ chat, db, now, only: 'done' }), ['done'], 'its own archive stops only it');
  assert.deepEqual(stopped, ['done', 'open', 'done']);
});

test('a worker mid-turn, archived or not, holds every lead above it', async () => {
  const { idleStop } = await import(path.join(root, 'apps/server/idle-stop.mjs'));
  const chats = [{ id: 'lead', used: 0, state: 'idle' }, { id: 'busy', parent: 'lead', archived: true, used: 0, state: 'turn' }].map((c) => ({ ...c, provider: 'claude' }));
  const chat = {
    stopAfter: () => 61, idleLive: () => chats.filter((c) => c.state === 'idle').map((c) => c.id), list: () => chats,
    isLive: () => true, info: () => ({ state: 'idle' }), stopIdle: () => true,
  };
  const db = { prepare: () => { throw new Error('no schedules table'); } };
  assert.deepEqual(idleStop({ chat, db }), [], 'the lead of a worker mid-turn keeps running');
  chats[1].state = 'idle';
  assert.deepEqual(idleStop({ chat, db }), ['lead', 'busy'], 'its turn over, the lead and the archived worker stop at their own idle time');
  // Two levels, nothing archived: a worker's worker mid-turn holds both chats above it; once done, all three stop.
  const tree = [{ id: 'top', used: 0, state: 'idle' }, { id: 'mid', parent: 'top', used: 0, state: 'idle' }, { id: 'leaf', parent: 'mid', used: 0, state: 'turn' }].map((c) => ({ ...c, provider: 'claude' }));
  const live = ['top', 'mid'];
  const nested = { ...chat, idleLive: () => live, list: () => tree };
  assert.deepEqual(idleStop({ chat: nested, db }), [], 'the worker mid-turn holds its lead and its lead\'s lead');
  tree[2].state = 'idle'; live.push('leaf');
  assert.deepEqual(idleStop({ chat: nested, db }), ['top', 'mid', 'leaf']);
});

test('a worker still at work, a background task or a turn within the minutes, holds its lead past the minutes', async () => {
  const { idleStop } = await import(path.join(root, 'apps/server/idle-stop.mjs'));
  const now = Date.now();
  const chats = [{ id: 'lead', used: 0 }, { id: 'build', parent: 'lead', used: 0, task: true }].map((c) => ({ ...c, provider: 'claude', state: 'idle' }));
  const live = ['lead'];
  const chat = {
    stopAfter: () => 61, idleLive: () => live, list: () => chats,
    isLive: () => true, info: () => ({ state: 'idle' }), stopIdle: () => true,
  };
  const db = { prepare: () => { throw new Error('no schedules table'); } };
  assert.deepEqual(idleStop({ chat, db, now }), [], 'a worker with a background task holds its lead, so its end note finds the lead running');
  // Its turn just ended (the end note still on its short hold): used within the minutes, so the lead waits too.
  delete chats[1].task; chats[1].used = now; live.push('build');
  assert.deepEqual(idleStop({ chat, db, now }), [], 'a worker used within the minutes holds its lead');
  chats[1].used = 0;
  assert.deepEqual(idleStop({ chat, db, now }), ['lead', 'build'], 'both quiet past the minutes: both stop');
});

test('a stop that throws for one chat still stops the other chats of the pass', async () => {
  const { idleStop } = await import(path.join(root, 'apps/server/idle-stop.mjs'));
  const chats = [{ id: 'a', archived: true }, { id: 'b', archived: true }].map((c) => ({ ...c, provider: 'claude', used: 0, state: 'idle' }));
  const chat = {
    stopAfter: () => 0, idleLive: () => ['a', 'b'], list: () => chats,
    isLive: () => true, info: () => ({ state: 'idle' }), stopIdle: (id) => { if (id === 'a') throw new Error('stop failed'); return true; },
  };
  const db = { prepare: () => { throw new Error('no schedules table'); } };
  assert.deepEqual(idleStop({ chat, db, only: ['a', 'b'] }), ['b']);
});

test('two unused chats archived by one unused-chats check at Never both stop', { timeout: 120000 }, async (t) => {
  const instance = await start(t, { P9_IDLE_CHECK_MS: '3600000' }); // the 5-minute check never runs here: only the archive's own pass can stop them
  const db = new DatabaseSync(path.join(instance.directory, '.local', 'state', 'p9-foundation', 'p9.db'), { timeout: 5000 }); t.after(() => db.close());
  const has = async (id, type) => (await events(instance, id)).some((e) => e.type === type);
  const state = async (id) => (await rows(instance)).find((c) => c.id === id).state;
  assert.equal((await call(instance, '/idle-stop', 'POST', { minutes: 0 })).status, 200);
  const ids = [];
  for (let k = 0; k < 2; k += 1) {
    const id = (await call(instance, '/chat', 'POST', { provider: 'claude' })).body.conversation;
    await call(instance, `/chat/${id}/prompt`, 'POST', { text: 'hello' });
    for (let i = 0; i < 300 && !(await has(id, 'turn-end')); i += 1) await pause(100);
    assert.ok(await has(id, 'turn-end'), 'no turn-end');
    db.prepare('UPDATE events SET at = at - ? WHERE conversation = ?').run(100 * 3600_000, id);
    db.prepare('UPDATE conversations SET created = created - ? WHERE id = ?').run(100 * 3600_000, id);
    ids.push(id);
  }
  assert.equal((await call(instance, '/auto-archive', 'POST', { hours: 72 })).body.archived, 2);
  for (let i = 0; i < 100 && (await Promise.all(ids.map(state))).some((s) => s !== 'stopped'); i += 1) await pause(100);
  assert.deepEqual(await Promise.all(ids.map(state)), ['stopped', 'stopped']);
});

// A lead whose turn ended while the builder it resumed by SendMessage was mid-Bash: claude-agent-acp reports no
// subagent as a task, so only the subagent's own transcript says it is at work.
test('a Claude chat whose subagent is mid-work is not stopped; a finished, interrupted or 2 h quiet one no longer holds it', async (t) => {
  const { idleStop, SUBAGENT_HOLD } = await import(path.join(root, 'apps/server/idle-stop.mjs'));
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'p9-sub-')), was = process.env.P9_TEST_HOME;
  process.env.P9_TEST_HOME = home;
  t.after(() => { if (was === undefined) delete process.env.P9_TEST_HOME; else process.env.P9_TEST_HOME = was; fs.rmSync(home, { recursive: true, force: true }); });
  const S = '05c15a17-9a54-42e9-a54e-9c96bd8178a4', dir = path.join(home, '.claude', 'projects', '-w', S, 'subagents');
  fs.mkdirSync(dir, { recursive: true });
  const line = (type, content) => JSON.stringify({ type, timestamp: new Date().toISOString(), message: { role: type, content } });
  const write = (lines, age = 0) => {
    const f = path.join(dir, 'agent-a1.jsonl');
    fs.writeFileSync(f, lines.join('\n') + '\n');
    const at = (Date.now() - age) / 1000; fs.utimesSync(f, at, at);
  };
  const now = Date.now();
  const run = () => {
    const stopped = [], chats = [{ id: 'lead', provider: 'claude', used: now - 62 * 60_000, state: 'idle', archived: false }];
    const chat = { stopAfter: () => 61, idleLive: () => ['lead'], list: () => chats, isLive: () => true,
      info: () => ({ state: 'idle' }), stopIdle: (id) => { stopped.push(id); return true; } };
    const db = { prepare: (sql) => ({ get: () => (sql.includes('session') ? { session: S } : undefined), all: () => [] }) };
    return idleStop({ chat, db, now });
  };
  const call = [{ type: 'tool_use', id: 'tu1', name: 'Bash', input: { command: 'pnpm test' } }];
  const result = [{ type: 'tool_result', tool_use_id: 'tu1', content: 'ok' }];
  // Mid-Bash (the incident's last line), then a tool's result waiting on the model, with Claude Code's non-message lines after.
  write([line('user', 'build it'), line('assistant', call)]);
  assert.deepEqual(run(), [], 'a subagent mid-tool holds its chat');
  write([line('user', 'build it'), line('assistant', call), line('user', result), JSON.stringify({ type: 'api-request' })]);
  assert.deepEqual(run(), [], 'a subagent waiting on the model holds its chat');
  // A screenshot's result is one line longer than the tail read, so no whole message line is in it: still at work.
  write([line('assistant', call), line('user', [{ type: 'tool_result', tool_use_id: 'tu1', content: [{ type: 'image', source: { data: 'A'.repeat(300 * 1024) } }] }]), JSON.stringify({ type: 'api-request' })]);
  assert.deepEqual(run(), [], 'a subagent reading a big tool result holds its chat');
  // Done: its last message is a reply (a prompt_snapshot attachment may follow), or the user interrupted it.
  write([line('assistant', call), line('user', result), line('assistant', [{ type: 'text', text: 'Done.' }]), JSON.stringify({ type: 'attachment', attachment: { type: 'prompt_snapshot' } })]);
  assert.deepEqual(run(), ['lead'], 'a finished subagent holds nothing');
  write([line('assistant', call), line('user', [{ type: 'text', text: '[Request interrupted by user]' }])]);
  assert.deepEqual(run(), ['lead'], 'an interrupted subagent holds nothing');
  // Mid-tool on disk but not written for 2 h: its process died, so it no longer holds the chat.
  write([line('assistant', call)], SUBAGENT_HOLD + 60_000);
  assert.deepEqual(run(), ['lead'], 'a 2 h quiet transcript holds nothing');
});

test('idle stop: a job the agent left running in its scope keeps the chat running; the agent, its children and a zombie do not', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'p9-scope-')); t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const proc = path.join(dir, 'proc'), scope = path.join(dir, 'p9-chat-x.scope');
  fs.mkdirSync(scope);
  // pid: [comm, state, ppid, starttime]. 100 is the agent (its parent, P9, is outside the scope), 101 its MCP server.
  const write = (rows) => {
    fs.writeFileSync(path.join(scope, 'cgroup.procs'), Object.keys(rows).join('\n') + '\n');
    for (const [pid, [comm, state, ppid, start]] of Object.entries(rows)) {
      fs.mkdirSync(path.join(proc, pid), { recursive: true });
      const fields = [state, ppid, pid, pid, 0, -1, 0, 0, 0, 0, 0, 0, 0, 0, 0, 20, 0, 1, 0, start];
      fs.writeFileSync(path.join(proc, pid, 'stat'), `${pid} (${comm}) ${fields.join(' ')} 0 0\n`);
    }
  };
  write({ 100: ['claude', 'S', 7, 500], 101: ['node mcp (x)', 'S', 100, 600] });
  assert.equal(scopeJob(scope, proc), null, 'the agent and its child are not a job');
  // A nohup job whose shell exited: handed to the user manager (pid 7), outside the scope.
  write({ 100: ['claude', 'S', 7, 500], 101: ['node mcp (x)', 'S', 100, 600], 205: ['vite', 'S', 7, 900] });
  assert.equal(scopeJob(scope, proc), 205);
  // A zombie with an outside parent is not a job; nor is anything in a scope already gone.
  write({ 100: ['claude', 'S', 7, 500], 101: ['node mcp (x)', 'S', 100, 600], 205: ['vite', 'Z', 7, 900] });
  assert.equal(scopeJob(scope, proc), null);
  assert.equal(scopeJob(path.join(dir, 'gone.scope'), proc), null);

  // scopeJobOf finds the chat's scope folder under the slice: <slice>/<unit>.scope.
  write({ 100: ['claude', 'S', 7, 500], 205: ['vite', 'S', 7, 900] });
  const jobOf = scopeJobOf({ scopeOf: (id) => ({ x: 'p9-chat-x', z: 'p9-chat-z' })[id] }, () => dir, proc);
  assert.equal(jobOf('x'), true, 'the job in <slice>/p9-chat-x.scope');
  assert.equal(jobOf('y'), false, 'a chat with no scope of its own');
  assert.equal(jobOf('z'), false, 'a scope folder that is gone');

  // idleStop skips a chat with a job and stops the other.
  const old = Date.now() - 3 * 3600_000, stopped = [];
  const chat = { stopAfter: () => 61, idleLive: () => ['a', 'b'], list: () => [{ id: 'a', provider: 'codex', used: old }, { id: 'b', provider: 'codex', used: old }],
    info: () => ({ state: 'idle' }), isLive: () => true, stopIdle: (id) => { stopped.push(id); return true; } };
  const db = { prepare: () => ({ get: () => undefined, all: () => [] }) };
  assert.deepEqual(idleStop({ chat, db, job: (id) => id === 'b' }), ['a']);
  assert.deepEqual(stopped, ['a']);
  // The memory guard's path (oldest) skips a held chat too; server.mjs passes job: () => false at the limit.
  assert.deepEqual(idleStop({ chat, db, oldest: 1, job: (id) => id === 'a' }), ['b']);
  assert.deepEqual(idleStop({ chat, db, oldest: 1, job: () => false }), ['a']);
  console.log('PASS idle stop: a nohup job in the scope held its chat; the agent, its MCP server and a zombie did not');
});
