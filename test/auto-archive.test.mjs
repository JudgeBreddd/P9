// O302: Settings > Chats, "Archive unused chats after" (apps/server/auto-archive.mjs). The check runs each hour and on a
// save; here a save runs it. Chats are made old by moving their events back in the store.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { start, call, pause, events, rows, agent, connect, until } from './delegate-helpers.mjs';

// A worker's end line reaches its lead END_HOLD_MS after the worker's turn ends (delegate.mjs), and it counts as use of the
// lead. A lead made old before it lands would be in use again: wait for it first.
const endLine = (instance, lead, after) => until(instance, (e) => e.conversation === lead && ['note', 'user'].includes(e.type) && e.data?.from === 'p9' && /ended its turn/.test(e.data.text ?? ''), after);

test('O302: a save archives the chats unused for the set hours and leaves the ones in use, waiting, with a worker listed, under a chat in use or just brought back', { timeout: 120000 }, async (t) => {
  const instance = await start(t);
  const db = new DatabaseSync(path.join(instance.directory, '.local', 'state', 'p9-foundation', 'p9.db'), { timeout: 5000 }); t.after(() => db.close());
  const make = async (more = {}) => (await call(instance, '/chat', 'POST', { provider: 'claude', ...more })).body.conversation;
  const has = async (id, type) => (await events(instance, id)).some((e) => e.type === type);
  const said = async (id, text, type = 'turn-end') => { await call(instance, `/chat/${id}/prompt`, 'POST', { text }); for (let i = 0; i < 300 && !(await has(id, type)); i += 1) await pause(100); assert.ok(await has(id, type), `${text}: no ${type}`); };
  const age = (id, hours = 100) => { db.prepare('UPDATE events SET at = at - ? WHERE conversation = ?').run(hours * 3600_000, id); db.prepare('UPDATE conversations SET created = created - ? WHERE id = ?').run(hours * 3600_000, id); };
  const archived = async (id) => (await rows(instance)).find((c) => c.id === id).archived;

  // The setting: Never until set, only the listed hours are taken, and Never archives nothing.
  const first = await call(instance, '/auto-archive');
  assert.deepEqual([first.status, first.body.hours, first.body.choices[0]], [200, 0, 0], JSON.stringify(first.body));
  for (const body of [{ hours: 5 }, { hours: '24' }, { hours: 24, all: true }, {}, [24]]) assert.equal((await call(instance, '/auto-archive', 'POST', body)).status, 400, JSON.stringify(body));

  const old = await make(), fresh = await make(), unsent = await make(), back = await make(), waiting = await make();
  for (const id of [old, fresh, back]) await said(id, 'hello');
  // A chat and the worker its agent opened, both old: the worker is archived, then at the next check the chat that
  // listed it. A second pair where only the worker is old: neither goes, the chat above it is in use.
  const a = await agent(t, instance, { mode: 'Auto' }), parent = a.conversation, child = (await a.tool('open_chat', { text: 'hello', key: 'w' })).chat;
  const b = await agent(t, instance, { mode: 'Auto' }), lead = b.conversation, idle = (await b.tool('open_chat', { text: 'hello', key: 'w' })).chat;
  for (const id of [parent, child, lead, idle]) { for (let i = 0; i < 300 && !(await has(id, 'turn-end')); i += 1) await pause(100); assert.ok(await has(id, 'turn-end'), 'no turn-end'); }
  await endLine(instance, parent);
  await said(waiting, 'ask', 'question');
  for (const id of [old, unsent, back, waiting, parent, child, idle]) age(id);
  // Brought back from Archived now: its messages are old, its return is not.
  await call(instance, `/chat/${back}/archive`, 'POST', { archived: true });
  await call(instance, `/chat/${back}/archive`, 'POST', { archived: false });

  assert.equal((await call(instance, '/auto-archive', 'POST', { hours: 0 })).body.archived, 0);
  assert.equal(await archived(old), false, 'Never archived a chat');

  const saved = await call(instance, '/auto-archive', 'POST', { hours: 72 });
  assert.deepEqual([saved.status, saved.body.hours, saved.body.archived], [200, 72, 3], JSON.stringify(saved.body));
  assert.deepEqual(await Promise.all([old, child, fresh, unsent, back, waiting, parent, lead, idle].map(archived)), [true, true, false, true, false, false, false, false, false], 'old, child, fresh, unsent, back, waiting, parent, lead, idle');
  const mark = (await events(instance, old)).findLast((e) => e.type === 'archived').data;
  assert.deepEqual([mark.archived, mark.auto.hours, typeof mark.auto.at], [true, 72, 'number'], JSON.stringify(mark));
  // The user's own archive carries no such mark, and a request cannot add one.
  assert.equal((await call(instance, `/chat/${fresh}/archive`, 'POST', { archived: true, auto: { hours: 1, at: 1 } })).status, 400);
  assert.equal((await call(instance, '/auto-archive')).body.hours, 72, 'the setting was not kept');
  // The next check takes the chat whose worker went in the last one, and nothing else; a longer time takes nothing.
  assert.equal((await call(instance, '/auto-archive', 'POST', { hours: 72 })).body.archived, 1);
  assert.deepEqual(await Promise.all([parent, lead, idle, waiting].map(archived)), [true, false, false, false], 'parent, lead, idle, waiting');
  assert.equal((await call(instance, '/auto-archive', 'POST', { hours: 2160 })).body.archived, 0);
  // #601 r2: a message P9 refuses brings nothing back; the check archived the lead and its worker as one, so writing in
  // the lead brings both back.
  assert.equal((await call(instance, `/chat/${child}/prompt`, 'POST', { nope: 1 })).status, 400);
  assert.deepEqual(await Promise.all([parent, child].map(archived)), [true, true], 'a refused message: parent, child');
  assert.ok([200, 202].includes((await call(instance, `/chat/${parent}/prompt`, 'POST', { text: 'again' })).status));
  assert.deepEqual(await Promise.all([parent, child].map(archived)), [false, false], 'writing in the lead: parent, child');
  console.log('PASS O302: 4 of 9 chats archived over two checks; the 5 in use, waiting, under a chat in use or just back stayed');
});

test('O810: an empty chat archives by its age unless it is newer, pinned or holds a Quick note, a file or an unsent message; what P9 writes at a restart is not use, while a message, the agent\'s own work, a background task and a usage-reset wait are', { timeout: 120000 }, async (t) => {
  const instance = await start(t);
  const db = new DatabaseSync(path.join(instance.directory, '.local', 'state', 'p9-foundation', 'p9.db'), { timeout: 5000 }); t.after(() => db.close());
  const make = async () => (await call(instance, '/chat', 'POST', { provider: 'claude' })).body.conversation;
  const row = async (id) => (await rows(instance)).find((c) => c.id === id);
  const said = async (id, text) => { await call(instance, `/chat/${id}/prompt`, 'POST', { text }); await until(instance, (e) => e.conversation === id && e.type === 'turn-end'); };
  const age = (id, hours = 144) => { db.prepare('UPDATE events SET at = at - ? WHERE conversation = ?').run(hours * 3600_000, id); db.prepare('UPDATE conversations SET created = created - ? WHERE id = ?').run(hours * 3600_000, id); };
  const write = (id, type, data = {}, at = Date.now()) => db.prepare('INSERT INTO events (conversation, type, data, at) VALUES (?, ?, ?, ?)').run(id, type, JSON.stringify(data), at);

  const [empty, emptied, newer, pinned, noted, filed, unsent, unsentFrom] = await Promise.all(Array.from({ length: 8 }, make));
  const [restarted, messaged, worked, tasked, limited] = await Promise.all(Array.from({ length: 5 }, make));
  for (const id of [restarted, messaged, worked, limited]) await said(id, 'hello');
  await said(tasked, 'bg-hold');
  assert.equal((await call(instance, `/chat/${pinned}/pin`, 'POST', { on: true })).status, 200);
  const note = db.prepare('INSERT INTO prefs (key, value) VALUES (?, ?)');
  note.run('quick-note:' + noted, JSON.stringify({ text: 'keep this', rev: 1 }));
  note.run('quick-note:' + emptied, JSON.stringify({ text: '', rev: 2 }));
  const upload = randomUUID();
  assert.equal((await call(instance, `/chat/${filed}/upload`, 'POST', { upload, offset: 0, data: Buffer.from('x').toString('base64') })).status, 200);
  assert.equal((await call(instance, `/chat/${filed}/upload`, 'POST', { upload, name: 'a.txt', bytes: 1 })).status, 200);
  write(unsent, 'held', { id: randomUUID(), text: 'not sent yet' });
  write(unsentFrom, 'held', { id: randomUUID(), text: 'not sent yet', from: messaged }); // queued by another chat
  for (const id of [empty, emptied, pinned, noted, filed, unsent, unsentFrom, restarted, messaged, worked, tasked, limited]) age(id);
  const last = (await row(restarted)).used;
  // What each start, resume and take-back since wrote.
  for (const type of ['config', 'mode', 'resumed', 'connected']) for (const id of [restarted, empty, tasked, limited]) write(id, type);
  write(messaged, 'user', { text: 'again' });
  write(worked, 'update', { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'done' } });
  note.run('limit-wait:' + limited, JSON.stringify({ provider: 'claude', profile: null, window: null, armed: 'user', resetsAt: Date.now() + 3600_000, due: Date.now() + 3600_000, after: db.prepare('SELECT MAX(cursor) AS n FROM events').get().n }));

  assert.equal((await row(restarted)).used, last, 'the list shows the last real use');
  assert.ok(Date.now() - last > 143 * 3600_000, 'six days');
  assert.ok((await row(tasked)).tasks, 'no background task');
  assert.ok((await row(limited)).limit?.waiting, 'no usage-reset wait');
  await call(instance, '/auto-archive', 'POST', { hours: 48 });
  const now = Object.fromEntries((await rows(instance)).map((c) => [c.id, c.archived]));
  const names = { empty, emptied, restarted, newer, pinned, noted, filed, unsent, unsentFrom, messaged, worked, tasked, limited };
  assert.deepEqual(Object.entries(names).filter(([, id]) => now[id]).map(([name]) => name), ['empty', 'emptied', 'restarted']);
  // Nothing is deleted: an archived empty chat comes back, its hours start again, and the list says it was archived, so the page shows it though it is stopped.
  assert.equal((await call(instance, `/chat/${empty}/archive`, 'POST', { archived: false })).status, 200);
  assert.equal((await call(instance, '/auto-archive', 'POST', { hours: 48 })).body.archived, 0, 'archived again at once');
  assert.deepEqual([(await row(empty)).archived, (await row(empty)).wasArchived, (await row(newer)).wasArchived], [false, true, undefined]);
});

// Review round 1 (B2, B3, B4, B5): what the first test did not hold.
test('O302: a paused sprint and a report with no verdict keep their chats; the owner\'s message brings a chat the check archived back; the daemon keeps the last check for a window that was closed', { timeout: 120000 }, async (t) => {
  const instance = await start(t);
  const db = new DatabaseSync(path.join(instance.directory, '.local', 'state', 'p9-foundation', 'p9.db'), { timeout: 5000 }); t.after(() => db.close());
  const has = async (id, type) => (await events(instance, id)).some((e) => e.type === type), names = {}; // names: which chat a failed wait was for
  const ended = async (id) => { for (let i = 0; i < 300 && !(await has(id, 'turn-end')); i += 1) await pause(100); assert.ok(await has(id, 'turn-end'), 'no turn-end in ' + (names[id] ?? id) + ': ' + (await events(instance, id)).map((e) => e.type).join(' ')); };
  const age = (id, hours = 100) => { db.prepare('UPDATE events SET at = at - ? WHERE conversation = ?').run(hours * 3600_000, id); db.prepare('UPDATE conversations SET created = created - ? WHERE id = ?').run(hours * 3600_000, id); };
  const archived = async (id) => (await rows(instance)).find((c) => c.id === id).archived;
  const pref = (key, value) => db.prepare('INSERT INTO prefs (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').run(key, JSON.stringify(value));
  const sprint = (id, patch) => pref('sprint:' + id, { ...JSON.parse(db.prepare('SELECT value FROM prefs WHERE key = ?').get('sprint:' + id)?.value ?? '{}'), ...patch });

  const solo = (await call(instance, '/chat', 'POST', { provider: 'claude' })).body.conversation;
  await call(instance, `/chat/${solo}/prompt`, 'POST', { text: 'hello' });
  // Two leads, each with one worker, all unused for 100 hours. One sprint is paused; the other's worker reported ready
  // and has no verdict yet. Both are as P9 keeps them (prefs paused:<lead>, sprint:<chat>).
  const p = await agent(t, instance, { mode: 'Auto' }), pausedLead = p.conversation, pausedWorker = (await p.tool('open_chat', { text: 'hello', key: 'w' })).chat;
  const r = await agent(t, instance, { mode: 'Auto' }), readyLead = r.conversation, readyWorker = (await r.tool('open_chat', { text: 'hello', key: 'w' })).chat;
  Object.assign(names, { [solo]: 'solo', [pausedLead]: 'pausedLead', [pausedWorker]: 'pausedWorker', [readyLead]: 'readyLead', [readyWorker]: 'readyWorker' });
  for (const id of [solo, pausedLead, pausedWorker, readyLead, readyWorker]) await ended(id);
  for (const id of [pausedLead, readyLead]) await endLine(instance, id);
  for (const id of [solo, pausedLead, pausedWorker, readyLead, readyWorker]) age(id);
  pref('paused:' + pausedLead, []);
  sprint(readyWorker, { ready: { commit: 'abc1234', at: Date.now() }, verdict: null });

  // #601 r2: an older P9's one record of its newest check (no ids) is still said after the upgrade, and kept.
  pref('archive-last', { hours: 24, at: 1000, count: 4 });
  assert.deepEqual((await call(instance, '/auto-archive')).body.last, { hours: 24, at: 1000, count: 4 }, 'the older record');
  const legacy = { hours: 24, at: 1000, ids: [], count: 4 };
  const saved = await call(instance, '/auto-archive', 'POST', { hours: 72 });
  assert.deepEqual(await Promise.all([solo, pausedLead, pausedWorker, readyLead, readyWorker].map(archived)), [true, false, false, false, false], 'solo, pausedLead, pausedWorker, readyLead, readyWorker');
  assert.equal(saved.body.archived, 1);
  // B5: the check's own record, for a window that was not open to see its events.
  const { last } = (await call(instance, '/auto-archive')).body;
  assert.deepEqual([last.hours, last.count, last.at], [72, 1, (await events(instance, solo)).findLast((e) => e.type === 'archived').data.auto.at], JSON.stringify(last));
  // #601 r2: each check, with the chats it took, so a window closed over two says both and counts a chat once.
  const checks = async () => (await call(instance, '/auto-archive')).body.checks;
  assert.deepEqual(await checks(), [legacy, { hours: 72, at: last.at, ids: [solo] }]);
  // B3: the owner writes in a chat the check archived (it can still be open in a tab): it comes back, and stays.
  assert.ok([200, 202].includes((await call(instance, `/chat/${solo}/prompt`, 'POST', { text: 'again' })).status));
  assert.equal(await archived(solo), false, 'the owner\'s message left the chat archived');
  assert.equal((await call(instance, '/auto-archive', 'POST', { hours: 72 })).body.archived, 0, 'the chat just written in was archived again');
  // The owner's own archive is theirs: a message does not undo it.
  const own = (await call(instance, '/chat', 'POST', { provider: 'claude' })).body.conversation;
  await call(instance, `/chat/${own}/prompt`, 'POST', { text: 'hello' }); await ended(own);
  await call(instance, `/chat/${own}/archive`, 'POST', { archived: true });
  await call(instance, `/chat/${own}/prompt`, 'POST', { text: 'again' });
  assert.equal(await archived(own), true, 'a message undid the owner\'s own archive');
  // #601 r2: a report waits on its review for the set hours, as a message would; one never reviewed holds nothing after.
  sprint(readyWorker, { ready: { commit: 'abc1234', at: Date.now() - 100 * 3600_000 }, verdict: null });
  assert.equal((await call(instance, '/auto-archive', 'POST', { hours: 72 })).body.archived, 1);
  assert.deepEqual(await Promise.all([readyWorker, pausedWorker].map(archived)), [true, false], 'an old report with no verdict: readyWorker, pausedWorker');
  // #623 r2: a message to the lead, still open, leaves its worker the check archived as it is. (Then the lead is made old
  // again, for the next check.)
  assert.ok([200, 202].includes((await call(instance, `/chat/${readyLead}/prompt`, 'POST', { text: 'still here' })).status));
  for (let i = 0; i < 300 && (await events(instance, readyLead)).filter((e) => e.type === 'turn-end').length < 2; i += 1) await pause(100);
  assert.equal(await archived(readyWorker), true, 'a message to the open lead brought its worker back');
  age(readyLead);
  // Resumed: the paused sprint's worker goes at the next check, as any unused worker does; so does readyLead, its
  // worker gone in the last one.
  db.prepare('DELETE FROM prefs WHERE key = ?').run('paused:' + pausedLead);
  assert.equal((await call(instance, '/auto-archive', 'POST', { hours: 72 })).body.archived, 2);
  assert.deepEqual(await Promise.all([pausedWorker, readyWorker, pausedLead, readyLead].map(archived)), [true, true, false, true], 'pausedWorker, readyWorker, pausedLead, readyLead');
  assert.deepEqual((await checks()).map((c) => [...c.ids].sort()), [[], [solo], [readyWorker], [pausedWorker, readyLead].sort()], 'the checks kept');
  // #601 r2: the owner's Sprint View note to a worker the check archived brings it back, as a message does.
  assert.ok([200, 202].includes((await call(instance, `/chat/${pausedWorker}/note`, 'POST', { text: 'a note' })).status));
  assert.equal(await archived(pausedWorker), false, 'the owner\'s note left the worker archived');
  console.log('PASS O302 review: paused and awaiting-verdict chats kept; the owner\'s message brought an auto-archived chat back; the last check is kept');
});

// An archive withdraws a worker's Asks, so the check would take a question from the user unseen.
test('O625: a chat with an open Ask, a worker or not, is not archived as unused; once dismissed it is', { timeout: 120000 }, async (t) => {
  const instance = await start(t);
  await call(instance, '/asks/setting', 'POST', { on: true });
  const db = new DatabaseSync(path.join(instance.directory, '.local', 'state', 'p9-foundation', 'p9.db'), { timeout: 5000 }); t.after(() => db.close());
  const age = () => { db.prepare('UPDATE events SET at = at - ?').run(100 * 3600_000); db.prepare('UPDATE conversations SET created = created - ?').run(100 * 3600_000); };
  const archived = async (...ids) => { const all = await rows(instance); return ids.map((id) => all.find((c) => c.id === id).archived); };
  const own = await agent(t, instance), lead = await agent(t, instance, { mode: 'Auto' }), plain = await agent(t, instance);
  const { chat } = await lead.tool('open_chat', { text: 'mcp', key: 'w' });
  const worker = await connect(t, instance, chat, lead.cursor);
  await endLine(instance, lead.conversation);
  const mine = await own.tool('ask_user', { question: 'Mine?', ifNoAnswer: 'wait' }), its = await worker.tool('ask_user', { question: 'Its?', ifNoAnswer: 'wait' });
  assert.ok(mine.askId && its.askId, JSON.stringify([mine, its]));
  const ids = [plain.conversation, own.conversation, chat, lead.conversation];
  age();
  assert.equal((await call(instance, '/auto-archive', 'POST', { hours: 72 })).status, 200);
  assert.deepEqual(await archived(...ids), [true, false, false, false], 'plain, own, worker, lead');
  assert.equal((await call(instance, '/asks')).body.asks.length, 2, 'an open Ask went with the check');
  const at = (await call(instance, '/chat/events?after=0&wait=0')).body.cursor;
  for (const { askId } of [mine, its]) assert.equal((await call(instance, `/asks/${askId}/withdraw`, 'POST', {})).status, 200);
  // Each dismissal starts its chat's turn, which is use: wait for its end, and for the worker's line to its lead, then make them old too.
  for (const id of [own.conversation, chat]) {
    const { cursor } = await until(instance, (e) => e.conversation === id && e.type === 'user' && /dismissed your Ask/.test(e.data.text ?? ''), at);
    await until(instance, (e) => e.conversation === id && e.type === 'turn-end', cursor); }
  await endLine(instance, lead.conversation, at);
  age();
  await call(instance, '/auto-archive', 'POST', { hours: 72 });
  assert.deepEqual(await archived(own.conversation, chat), [true, true], 'own, worker');
});

// O306: the daemon waits out a write lock another connection holds for a moment. CI's slow runner hit it here: the test's
// age() wrote p9.db while a worker started, the daemon's write failed at once ("database is locked"), and the turn never ended.
test('O306: a write lock held elsewhere for a moment is waited out: the message and its turn end are kept', { timeout: 60000 }, async (t) => {
  const instance = await start(t);
  const db = new DatabaseSync(path.join(instance.directory, '.local', 'state', 'p9-foundation', 'p9.db'), { timeout: 5000 }); t.after(() => db.close());
  const id = (await call(instance, '/chat', 'POST', { provider: 'claude' })).body.conversation;
  db.exec('BEGIN IMMEDIATE');
  const held = pause(300).then(() => db.exec('COMMIT'));
  const sent = await call(instance, `/chat/${id}/prompt`, 'POST', { text: 'hello' });
  await held;
  let seen = [];
  for (let i = 0; i < 100 && !seen.some((e) => e.type === 'turn-end'); i += 1) { await pause(100); seen = await events(instance, id); }
  assert.ok([200, 202].includes(sent.status), 'the message was refused: ' + sent.status);
  assert.ok(seen.some((e) => e.type === 'user' && e.data.text === 'hello'), 'the message was lost: ' + seen.map((e) => e.type).join(' '));
  assert.ok(seen.some((e) => e.type === 'turn-end'), 'the turn never ended: ' + seen.map((e) => e.type).join(' '));
  console.log('PASS O306: a 300 ms write lock held elsewhere was waited out; the message and its turn end are in the log');
});

// Only the newest 20 checks that archived something are kept; an older one drops off.
test('O308: the daemon keeps only the newest 20 archive checks', { timeout: 120000 }, async (t) => {
  const instance = await start(t);
  const db = new DatabaseSync(path.join(instance.directory, '.local', 'state', 'p9-foundation', 'p9.db'), { timeout: 5000 }); t.after(() => db.close());
  const make = async (more = {}) => (await call(instance, '/chat', 'POST', { provider: 'claude', ...more })).body.conversation;
  const has = async (id, type) => (await events(instance, id)).some((e) => e.type === type);
  const said = async (id, text, type = 'turn-end') => { await call(instance, `/chat/${id}/prompt`, 'POST', { text }); for (let i = 0; i < 300 && !(await has(id, type)); i += 1) await pause(100); assert.ok(await has(id, type), `${text}: no ${type}`); };
  const age = (id, hours = 100) => { db.prepare('UPDATE events SET at = at - ? WHERE conversation = ?').run(hours * 3600_000, id); db.prepare('UPDATE conversations SET created = created - ? WHERE id = ?').run(hours * 3600_000, id); };
  const pref = (key, value) => db.prepare('INSERT INTO prefs (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').run(key, JSON.stringify(value));

  pref('archive-checks', Array.from({ length: 20 }, (_, i) => ({ hours: 24, at: i + 1, ids: ['seed-' + (i + 1)] })));
  const chat = await make();
  await said(chat, 'hello');
  age(chat, 100);
  assert.equal((await call(instance, '/auto-archive', 'POST', { hours: 24 })).body.archived, 1, 'the aged chat was not archived');
  const checks = JSON.parse(db.prepare("SELECT value FROM prefs WHERE key = 'archive-checks'").get().value);
  assert.equal(checks.length, 20);
  assert.deepEqual(checks.map((c) => c.ids[0]), [...Array.from({ length: 19 }, (_, i) => 'seed-' + (i + 2)), chat]);
  console.log('PASS O308: the 20 seeded checks plus the new one kept the newest 20; the oldest dropped off');
});

// The check run in this process, so a job's age can come from a stand-in /proc and a cancelled message from the chat's own calls.
test('O816: a running chat with a subagent at work or a recent job left running stays, a stopped one or one with only an old leftover process goes, and a chat whose check fails stops no other; an empty chat whose queued message was cancelled goes, one whose message still waits stays', async (t) => {
  const { createChat } = await import('../apps/server/chat.mjs'), { openLedger } = await import('../apps/server/ledger.mjs'), { createLifecycle } = await import('../apps/server/lifecycle.mjs');
  const { autoArchive } = await import('../apps/server/auto-archive.mjs'), { scopeJobOf, JOB_HOLD, SUBAGENT_HOLD } = await import('../apps/server/idle-stop.mjs');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'p9-o816-')), was = process.env.P9_TEST_HOME;
  process.env.P9_TEST_HOME = dir;
  t.after(() => { if (was === undefined) delete process.env.P9_TEST_HOME; else process.env.P9_TEST_HOME = was; fs.rmSync(dir, { recursive: true, force: true }); });
  const ledger = openLedger(path.join(dir, 'ledger.db')), db = ledger.db;
  const chat = createChat({ ledger, workspace: dir, adapterOverride: path.join(import.meta.dirname, 'fake-acp-agent.mjs'), instance: 'o816-' + process.pid, lifecycle: createLifecycle() });
  t.after(() => chat.shutdown());
  const make = async () => (await chat.create({ provider: 'claude' })).conversation;
  const write = (id, type, data) => db.prepare('INSERT INTO events (conversation, type, data, at) VALUES (?, ?, ?, ?)').run(id, type, JSON.stringify(data), Date.now());
  const now = Date.now() + 49 * 3600_000;

  const names = {};
  // The list has one order: a chat whose check fails is made first and last, so one of them comes before all the others.
  for (const name of ['brokenFirst', 'unused', 'subagent', 'subagentDone', 'subagentStopped', 'recentJob', 'oldJob', 'oldAndRecent', 'waiting', 'resumed', 'noted', 'replaced', 'brokenLast']) names[name] = await make();
  // Only a running chat has work of its own; subagentStopped is never started.
  for (const name of ['subagent', 'subagentDone', 'recentJob', 'oldJob', 'oldAndRecent']) {
    assert.equal((await chat.prompt(names[name], { text: 'hello' })).status, 202);
    const ended = db.prepare("SELECT 1 FROM events WHERE conversation = ? AND type = 'turn-end'");
    for (const until = Date.now() + 20_000; !ended.get(names[name]);) { assert.ok(Date.now() < until, name + ' never ended its turn'); await new Promise((r) => setTimeout(r, 50)); }
    assert.equal(chat.isLive(names[name]), true);
  }

  // A subagent mid-tool, written just now, one not written for longer than SUBAGENT_HOLD, and one whose chat is stopped.
  for (const [name, age] of [['subagent', 60_000], ['subagentDone', SUBAGENT_HOLD + 60_000], ['subagentStopped', 60_000]]) {
    const session = randomUUID(), folder = path.join(dir, '.claude', 'projects', '-w', session, 'subagents'), file = path.join(folder, 'agent-a1.jsonl');
    fs.mkdirSync(folder, { recursive: true });
    fs.writeFileSync(file, JSON.stringify({ type: 'assistant', message: { role: 'assistant', content: [{ type: 'tool_use', id: 'tu1', name: 'Bash', input: {} }] } }) + '\n');
    fs.utimesSync(file, (now - age) / 1000, (now - age) / 1000);
    db.prepare('UPDATE conversations SET session = ? WHERE id = ?').run(session, names[name]);
  }

  // Each scope holds the agent and the jobs it left, by their age.
  const proc = path.join(dir, 'proc'), slice = path.join(dir, 'slice'), up = 30 * 24 * 3600, HOUR = 3600_000;
  let pid = 100;
  fs.mkdirSync(proc); fs.writeFileSync(path.join(proc, 'uptime'), `${up}.00 1.00\n`);
  for (const [name, ages] of [['recentJob', [50 * HOUR]], ['oldJob', [JOB_HOLD + HOUR]], ['oldAndRecent', [JOB_HOLD + HOUR, 50 * HOUR]]]) {
    const scope = path.join(slice, name + '.scope'), pids = [];
    for (const age of [20 * 24 * HOUR, ...ages]) {
      const fields = ['S', 7, pid, pid, 0, -1, 0, 0, 0, 0, 0, 0, 0, 0, 0, 20, 0, 1, 0, up * 100 - age / 10];
      fs.mkdirSync(path.join(proc, String(pid))); fs.writeFileSync(path.join(proc, String(pid), 'stat'), `${pid} (node) ${fields.join(' ')} 0 0\n`);
      pids.push(pid++);
    }
    fs.mkdirSync(scope, { recursive: true }); fs.writeFileSync(path.join(scope, 'cgroup.procs'), pids.join('\n') + '\n');
  }
  const scopeOf = (id) => Object.keys(names).find((name) => names[name] === id && /job|recent/i.test(name));

  // Cancelled for real: another chat's message to a worker on hold that was never used, then the worker let go.
  const lead = await make();
  names.cancelled = (await chat.create({ provider: 'claude' }, undefined, { parent: lead })).conversation;
  assert.equal(chat.pause(names.cancelled), true);
  const queued = await chat.prompt(names.cancelled, { text: 'not sent' }, undefined, lead);
  assert.deepEqual([queued.status, queued.when], [202, 'pause'], JSON.stringify(queued));
  assert.equal(chat.release(names.cancelled, lead).length, 1);
  const of = (type) => db.prepare('SELECT data FROM events WHERE conversation = ? AND type = ?').all(names.cancelled, type).map((e) => JSON.parse(e.data).id);
  assert.deepEqual([of('held'), of('unheld'), of('user')], [[queued.held], [queued.held], []], 'one message queued, then handed back, none sent');

  // Still waiting: queued; moved to what Resume sends; kept as a note; replaced by a newer one.
  for (const name of ['waiting', 'resumed', 'noted', 'replaced']) write(names[name], 'held', { id: name, text: 'not sent yet' });
  for (const name of ['resumed', 'noted', 'replaced']) write(names[name], 'unheld', { id: name, text: 'not sent yet', why: name });
  write(names.replaced, 'held', { id: 'newer', text: 'not sent yet', replaces: 'replaced' });

  chat.setArchiveAfter(48);
  const job = scopeJobOf({ scopeOf }, () => slice, proc, JOB_HOLD), broken = [names.brokenFirst, names.brokenLast];
  const failing = Object.assign(Object.create(chat), { info: (id) => { if (broken.includes(id)) throw new Error('cannot be read'); return chat.info(id); } });
  const log = t.mock.method(console, 'error', () => {});
  const done = autoArchive({ chat: failing, db, now, job });
  const failed = log.mock.calls.map((call) => String(call.arguments[0])).filter((line) => line.includes('P9_AUTO_ARCHIVE_FAILED')).map((line) => JSON.parse(line).conversation);
  log.mock.restore();
  assert.deepEqual(failed.sort(), [...broken].sort(), 'each failed chat is logged, and the others still go');
  assert.deepEqual(Object.keys(names).filter((name) => done.includes(names[name])), ['unused', 'subagentDone', 'subagentStopped', 'oldJob', 'cancelled']);
  // A job whose age cannot be read keeps its chat.
  assert.equal(job(names.oldJob), false);
  fs.rmSync(path.join(proc, 'uptime'));
  assert.equal(job(names.oldJob), true);
  // Nothing is deleted: the empty delete still leaves a chat that was once sent a message.
  assert.equal(chat.projects.chats.sentTo(names.cancelled), true);
  console.log('PASS O816: kept a subagent at work, a recent job and a waiting message; archived an old job, a stopped chat and a cancelled message');
});
