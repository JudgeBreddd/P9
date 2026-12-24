// What a chat that started a worker hears when that worker's plan runs out, on a real daemon: one note in the end line's
// place, the wait in list_chats and wait_chat, a stop that ends it, one late wake at most, and a brief that still gets its
// /goal after the resume.
import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { DatabaseSync } from 'node:sqlite';
import { start, call, agent, pause, until, events, watchSprint } from './delegate-helpers.mjs';
import { ledgerPath, restart } from './helpers.mjs';

const LIMIT = 'limit-error Your usage limit is reached, try again in 2 hours.', TIME = /(at|\w{3}) \d+:\d\d [AP]M/;
const fromP9 = async (instance, id, type) => (await events(instance, id)).filter((e) => e.type === type && e.data.from === 'p9').map((e) => e.data.text.replace(TIME, 'TIME'));
// The wait's row, moved: its time to go on is past; at: when the limit came.
const due = (instance, id, at) => { const db = new DatabaseSync(ledgerPath(instance), { timeout: 5000 }); try { db.prepare("UPDATE prefs SET value = json_set(value, '$.due', ?, '$.at', coalesce(?, value ->> '$.at')) WHERE key = ?").run(Date.now() - 1000, at ?? null, 'limit-wait:' + id); } finally { db.close(); } };
const open = async (instance, a, title, text = LIMIT, provider = 'codex') => {
  const { chat } = await a.tool('open_chat', { text, title, provider });
  await until(instance, (e) => e.conversation === chat && e.type === 'limited');
  return chat;
};

test('a parent gets one note at its worker\'s limit, no wake while it waits, and one at the resume', { timeout: 180000 }, async (t) => {
  const WAKE = 5000, instance = await start(t, { P9_WAKE_AFTER_MS: String(WAKE), P9_LIMIT_CHECK_MS: '200' });
  await call(instance, '/file-protection', 'POST', { on: false });
  await call(instance, '/limit-resume', 'POST', { on: true });
  const a = await agent(t, instance), row = async (id) => (await a.tool('list_chats')).chats.find((c) => c.id === id);
  const kid = await open(instance, a, 'Kid'), stopped = await open(instance, a, 'Stopped');
  const listed = await row(kid);
  assert.equal(listed.waiting, 'usage-reset');
  assert.ok(Math.abs(listed.resumesAt - Date.now() - 2 * 3600_000) < 5 * 60_000, 'resumesAt ' + listed.resumesAt);
  assert.equal((await a.tool('wait_chat', { chat: kid })).resumesAt, listed.resumesAt);
  await pause(3500); // past the end hold
  const notes = () => fromP9(instance, a.conversation, 'note');
  const both = ['[p9] Kid hit its Codex limit; it resumes TIME.', '[p9] Stopped hit its Codex limit; it resumes TIME.'];
  assert.deepEqual((await notes()).sort(), both);
  await pause(WAKE + 1000);
  assert.deepEqual(await fromP9(instance, a.conversation, 'user'), [], 'a waiting worker woke its parent');
  // The parent's own stop ends the wait, and tells it nothing it does not know.
  await a.tool('stop_chat', { chat: stopped });
  const after = await row(stopped);
  assert.deepEqual([after.waiting === 'usage-reset', 'resumesAt' in after], [false, false]);
  await pause(1000);
  assert.equal((await notes()).length, 2);
  due(instance, kid);
  await until(instance, (e) => e.conversation === a.conversation && e.type === 'note' && e.data.text === '[p9] Kid resumed after its Codex limit reset.');
});

test("a waiting worker's parent hears each change once, and is started only when P9 gives the wait up", { timeout: 180000 }, async (t) => {
  const WAKE = 7000, instance = await start(t, { P9_WAKE_AFTER_MS: String(WAKE), P9_LIMIT_CHECK_MS: '200' });
  await call(instance, '/file-protection', 'POST', { on: false });
  await call(instance, '/limit-resume', 'POST', { on: true });
  const a = await agent(t, instance);
  const left = await open(instance, a, 'Left'), ended = await open(instance, a, 'Ended'), unknown = await open(instance, a, 'Unknown', 'limit-error Your usage limit is reached.');
  await pause(4000); // past the end hold
  assert.equal((await call(instance, `/chat/${left}/limit`, 'POST', { action: 'cancel' })).status, 200);
  assert.equal((await call(instance, `/chat/${ended}/cancel`, 'POST', {})).status, 200);
  due(instance, unknown, Date.now() - 6 * 60_000); // no reading in 5 minutes
  await pause(WAKE + 3000);
  const of = async (type, title) => (await fromP9(instance, a.conversation, type)).filter((text) => text.startsWith(`[p9] ${title} `));
  const wont = "hit its Codex limit; it resets TIME. It won't resume by itself.";
  for (const title of ['Left', 'Ended']) assert.deepEqual(await of('note', title), [`[p9] ${title} hit its Codex limit; it resumes TIME.`, `[p9] ${title} ${wont}`]);
  assert.deepEqual(await of('note', 'Unknown'), ['[p9] Unknown hit its Codex limit; it resumes when Codex shows room again.']);
  assert.deepEqual(await fromP9(instance, a.conversation, 'user'), ["[p9] Unknown hit its Codex limit; P9 can't tell when it resets, so it won't resume by itself."]);
});

test('a change in the first seconds after a limit is told once, with no late wake', { timeout: 120000 }, async (t) => {
  const WAKE = 5000, instance = await start(t, { P9_WAKE_AFTER_MS: String(WAKE), P9_LIMIT_CHECK_MS: '12000' }); // a check well past the end hold
  await call(instance, '/file-protection', 'POST', { on: false });
  await call(instance, '/limit-resume', 'POST', { on: true });
  const a = await agent(t, instance);
  for (const [title, route, body] of [['Left', 'limit', { action: 'cancel' }], ['Ended', 'cancel', {}]]) {
    const kid = await open(instance, a, title);
    await pause(300); // its turn has ended; the end hold runs
    assert.equal((await call(instance, `/chat/${kid}/${route}`, 'POST', body)).status, 200);
  }
  await pause(3000 + 12_000 + 2000);
  const line = (title) => `[p9] ${title} hit its Codex limit; it resets TIME. It won't resume by itself.`;
  assert.deepEqual((await fromP9(instance, a.conversation, 'note')).sort(), [line('Ended'), line('Left')]);
  assert.deepEqual(await fromP9(instance, a.conversation, 'user'), []);
});

test('with the setting off the note says when it resets, and the late wake says it once more unless the user chose to resume', { timeout: 180000 }, async (t) => {
  const WAKE = 9000, instance = await start(t, { P9_WAKE_AFTER_MS: String(WAKE), P9_LIMIT_CHECK_MS: '200' });
  await call(instance, '/file-protection', 'POST', { on: false });
  const a = await agent(t, instance), kid = await open(instance, a, 'Kid');
  const off = 'hit its Codex limit; it resets TIME. Auto resume is off.';
  await pause(4000);
  assert.deepEqual(await fromP9(instance, a.conversation, 'note'), ['[p9] Kid ' + off]);
  assert.deepEqual(await fromP9(instance, a.conversation, 'user'), [], 'a limit prompted the parent as a failure does');
  const row = (await a.tool('list_chats')).chats.find((c) => c.id === kid), waited = await a.tool('wait_chat', { chat: kid });
  assert.deepEqual([row.waiting === 'usage-reset', 'resumesAt' in row, 'resumesAt' in waited, waited.limit.replace(TIME, 'TIME')], [false, false, false, off]);
  const chosen = await open(instance, a, 'Chosen');
  await pause(4000);
  assert.equal((await call(instance, `/chat/${chosen}/limit`, 'POST', { action: 'at-reset' })).status, 200);
  await pause(WAKE + 1000);
  assert.deepEqual(await fromP9(instance, a.conversation, 'user'), ['[p9] Kid has been stopped 10 min: ' + off]);
  assert.deepEqual((await fromP9(instance, a.conversation, 'note')).at(-1), '[p9] Chosen hit its Codex limit; it resumes TIME.');
});

test('a parent at its own limit is not started by its worker\'s, and a limit met in a run after a compaction is told too', { timeout: 120000 }, async (t) => {
  const WAKE = 6000, instance = await start(t, { P9_WAKE_AFTER_MS: String(WAKE) });
  await call(instance, '/file-protection', 'POST', { on: false });
  const a = await agent(t, instance);
  await open(instance, a, 'Packed', "limit-compact You've hit your 5-hour limit · resets 3:10am (America/Chicago)", 'claude');
  await open(instance, a, 'Kid');
  await call(instance, `/chat/${a.conversation}/prompt`, 'POST', { text: LIMIT });
  await until(instance, (e) => e.conversation === a.conversation && e.type === 'limited');
  await pause(3000 + WAKE + 3000);
  const notes = await fromP9(instance, a.conversation, 'note');
  for (const [title, name] of [['Packed', 'Claude'], ['Kid', 'Codex']]) for (const start of ['', 'has been stopped 10 min: ']) {
    const line = `[p9] ${title} ${start}hit its ${name} limit; it resets TIME. Auto resume is off.`;
    assert.equal(notes.filter((text) => text === line).length, 1, line + '\n' + notes.join('\n'));
  }
  assert.deepEqual(await fromP9(instance, a.conversation, 'user'), []);
});

test('a sprint lead hears of a worker at its limit whatever the worker had sent it, and a closed sprint hears nothing', { timeout: 180000 }, async (t) => {
  const { instance, sprint, made, w } = await watchSprint(t, '', { P9_WAKE_AFTER_MS: '6000', P9_LIMIT_CHECK_MS: '200' });
  const about = async (type) => (await fromP9(instance, sprint, type)).filter((text) => / limit/.test(text));
  assert.ok(!(await w.tool('send_chat', { chat: sprint, text: 'hello' })).error);
  const limited = async (after = 0) => { await call(instance, `/chat/${made.chat}/prompt`, 'POST', { text: LIMIT }); return (await until(instance, (e) => e.conversation === made.chat && e.type === 'limited', after)).cursor; };
  const cursor = await limited();
  await pause(3000 + 6000 + 2000);
  assert.equal((await about('note')).length, 1);
  const woke = await about('user');
  assert.equal(woke.length, 1, 'the lead was not started');
  assert.match(woke[0], / has been stopped 10 min: hit its Claude limit; it resets TIME\. Auto resume is off\.$/);
  await call(instance, '/limit-resume', 'POST', { on: true });
  await limited(cursor);
  await pause(4000);
  const before = [...await about('note'), ...await about('user')];
  assert.equal((await call(instance, `/sprints/${sprint}/close`, 'POST', {})).status, 200);
  await pause(2000);
  assert.deepEqual([...await about('note'), ...await about('user')], before, 'a closed sprint was told');
});

test("a front chat's worker cut short in its brief gets its /goal once it has resumed", { timeout: 120000 }, async (t) => {
  const instance = await start(t, { P9_LIMIT_CHECK_MS: '200' });
  await call(instance, '/limit-resume', 'POST', { on: true });
  const p = await agent(t, instance, { front: true });
  const { chat } = await p.tool('open_chat', { text: LIMIT, title: 'W', goal: 'Build the thing' });
  await until(instance, (e) => e.conversation === chat && e.type === 'limited');
  const waited = await p.tool('wait_chat', { chat });
  assert.deepEqual([waited.ended, waited.timedOut, typeof waited.resumesAt], [true, false, 'number']);
  await until(instance, (e) => e.conversation === p.conversation && e.type === 'lane');
  assert.match((await p.tool('ledger')).workers[chat].status, /^hit its Claude limit; it resumes /);
  const said = async () => (await events(instance, chat)).filter((e) => e.type === 'user').map((e) => e.data.text);
  assert.equal((await said()).length, 1, 'no /goal into a spent plan');
  due(instance, chat);
  await until(instance, (e) => e.conversation === chat && e.data?.content?.text === 'goal sent');
  const texts = await said();
  assert.match(texts[1], /^\[p9\] Your Claude usage limit has reset\. The last message got no answer\./);
  assert.deepEqual(texts.slice(2), ['/goal Build the thing']);
});

test('stopping a front chat does not start its back lane for a worker that waited on a limit', { timeout: 120000 }, async (t) => {
  const instance = await start(t, { P9_LIMIT_CHECK_MS: '200' });
  await call(instance, '/limit-resume', 'POST', { on: true });
  const p = await agent(t, instance, { front: true });
  const { chat } = await p.tool('open_chat', { text: LIMIT, title: 'W' });
  await until(instance, (e) => e.conversation === p.conversation && e.type === 'lane');
  const lanes = async () => (await events(instance, p.conversation)).filter((e) => e.type === 'lane').length, before = await lanes();
  assert.equal((await call(instance, `/chat/${p.conversation}/stop`, 'POST', {})).status, 200);
  await pause(5000);
  assert.equal(await lanes(), before);
  const db = new DatabaseSync(ledgerPath(instance), { readOnly: true, timeout: 5000 });
  try { assert.match(JSON.parse(db.prepare('SELECT value FROM prefs WHERE key = ?').get('ledger:' + p.conversation).value).workers[chat].status, /It won't resume by itself\.$/); } finally { db.close(); }
});

test("a /goal held over a limit is kept over a restart, and is not sent once cleared or once its worker was stopped", { timeout: 180000 }, async (t) => {
  let instance = await start(t, { P9_LIMIT_CHECK_MS: '200' });
  await call(instance, '/limit-resume', 'POST', { on: true });
  const p = await agent(t, instance, { front: true }), ids = {};
  for (const title of ['Kept', 'Cleared', 'Stopped']) {
    ids[title] = (await p.tool('open_chat', { text: LIMIT, title, goal: 'Old goal of ' + title })).chat;
    await until(instance, (e) => e.conversation === ids[title] && e.type === 'limited');
  }
  const goals = async (title) => (await events(instance, ids[title])).filter((e) => e.type === 'user' && e.data.text.startsWith('/goal')).map((e) => e.data.text);
  assert.equal((await p.tool('worker_goal', { chat: ids.Cleared })).goal, 'cleared');
  assert.ok(!(await p.tool('stop_chat', { chat: ids.Stopped })).error);
  for (const title of ['Cleared', 'Stopped']) {
    const sent = await p.tool('send_chat', { chat: ids[title], text: 'hello', when: 'queue' });
    assert.ok(!sent.error, JSON.stringify(sent));
    await until(instance, (e) => e.conversation === ids[title] && e.type === 'user' && e.data.text.endsWith('hello'));
  }
  await pause(3000);
  assert.deepEqual([await goals('Cleared'), await goals('Stopped')], [['/goal clear'], []]);
  instance.child.kill('SIGTERM');
  await once(instance.child, 'exit');
  instance = await restart(t, instance, 'state-2');
  due(instance, ids.Kept);
  await until(instance, (e) => e.conversation === ids.Kept && e.data?.content?.text === 'goal sent');
  assert.deepEqual(await goals('Kept'), ['/goal Old goal of Kept']);
});
