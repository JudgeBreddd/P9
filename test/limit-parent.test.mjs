// What a chat that started a worker hears when that worker's plan runs out, on a real daemon: one note in the end line's
// place, the wait in list_chats and wait_chat, a stop that ends it, and a brief that still gets its /goal after the resume.
import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { start, call, agent, pause, until, events } from './delegate-helpers.mjs';
import { ledgerPath } from './helpers.mjs';

const LIMIT = 'limit-error Your usage limit is reached, try again in 2 hours.', TIME = /(at|\w{3}) \d+:\d\d [AP]M/;
const fromP9 = async (instance, id, type) => (await events(instance, id)).filter((e) => e.type === type && e.data.from === 'p9').map((e) => e.data.text.replace(TIME, 'TIME'));
const due = (t, instance, id) => { const db = new DatabaseSync(ledgerPath(instance)); t.after(() => db.close()); db.prepare("UPDATE prefs SET value = json_set(value, '$.due', ?) WHERE key = ?").run(Date.now() - 1000, 'limit-wait:' + id); };
const open = async (instance, a, title) => {
  const { chat } = await a.tool('open_chat', { text: LIMIT, title, provider: 'codex' });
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
  due(t, instance, kid);
  await until(instance, (e) => e.conversation === a.conversation && e.type === 'note' && e.data.text === '[p9] Kid resumed after its Codex limit reset.');
});

test('with the setting off the note says when it resets, and list_chats shows no wait', { timeout: 120000 }, async (t) => {
  const instance = await start(t);
  await call(instance, '/file-protection', 'POST', { on: false });
  const a = await agent(t, instance), kid = await open(instance, a, 'Kid');
  await pause(4000);
  assert.deepEqual(await fromP9(instance, a.conversation, 'note'), ['[p9] Kid hit its Codex limit; it resets TIME. Auto resume is off.']);
  assert.deepEqual(await fromP9(instance, a.conversation, 'user'), [], 'a limit prompted the parent as a failure does');
  const row = (await a.tool('list_chats')).chats.find((c) => c.id === kid);
  assert.deepEqual([row.waiting === 'usage-reset', 'resumesAt' in row], [false, false]);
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
  due(t, instance, chat);
  await until(instance, (e) => e.conversation === chat && e.data?.content?.text === 'goal sent');
  const texts = await said();
  assert.match(texts[1], /^\[p9\] Your Claude usage limit has reset\. The last message got no answer\./);
  assert.deepEqual(texts.slice(2), ['/goal Build the thing']);
});
