// I3 worker window, part B (OPEN-ITEMS 6.5): what the owner can do to one chat from its Sprint View Details, with no lead
// in between: steer, a message after its turn, a note, stop its turn, restart it from its notes, ask it to send for review,
// copy its folder's path. The owner's note route (POST /chat/:id/note) against a real daemon, and the Sprint page's presses
// (sprint-view-rules.mjs actPress, repickPress, as next/sprint-page.tsx ChatRow sends them) against it. The page's buttons,
// one send at a time and the text kept across its 5 s re-read: next-live's Sprint page Details test.
import test from 'node:test';
import assert from 'node:assert/strict';
import { actPress, repickPress, notesOf } from '../apps/web/src/sprint-view-rules.mjs';
import { start, call, events, rows, pause, until } from './delegate-helpers.mjs';

test('I3 buttons: the owner\'s note starts no turn, is drawn as the owner\'s, and reaches the agent with its next message', { timeout: 120000 }, async (t) => {
  const instance = await start(t);
  const { body: { conversation: id } } = await call(instance, '/chat', 'POST', { provider: 'claude' });
  const state = async () => (await rows(instance)).find((c) => c.id === id).state;
  const quiet = async () => { for (let i = 0; i < 100 && await state() === 'turn'; i += 1) await pause(100); assert.notEqual(await state(), 'turn'); };
  await call(instance, `/chat/${id}/prompt`, 'POST', { text: 'mode' });
  await until(instance, (e) => e.conversation === id && e.data?.content?.text?.startsWith('mode:'));
  await quiet();
  const users = async () => (await events(instance, id)).filter((e) => e.type === 'user').length, before = await users();
  const noted = await call(instance, `/chat/${id}/note`, 'POST', { text: 'the plan changed: B1 is yours' });
  assert.deepEqual([noted.status, noted.body.noted], [202, true], JSON.stringify(noted.body));
  await pause(500);
  assert.notEqual(await state(), 'turn', 'the note started a turn');
  assert.equal(await users(), before, 'the note was recorded as a message');
  assert.deepEqual((await events(instance, id)).filter((e) => e.type === 'note').map((e) => [e.data.text, e.data.from, e.data.fromTitle]),
    [['the plan changed: B1 is yours', 'user', 'You, from the Sprint View']], 'drawn as the owner\'s, not as a deleted chat\'s');
  // The next message carries it to the agent (the stand-in echoes what it was given).
  const cursor = (await call(instance, '/chat/events?after=0&wait=0')).body.cursor;
  await call(instance, `/chat/${id}/prompt`, 'POST', { text: 'go on' });
  const { hit } = await until(instance, (e) => e.conversation === id && e.data?.content?.text?.startsWith('echo:'), cursor);
  assert.match(hit.data.content.text, /the plan changed: B1 is yours/);
  // Text only, 1 to 20000 characters, for a chat that exists.
  for (const body of [{ text: 'x'.repeat(20001) }, { text: '   ' }, { text: 'x', when: 'queue' }, { text: 5 }, {}])
    assert.equal((await call(instance, `/chat/${id}/note`, 'POST', body)).status, 400, JSON.stringify(body).slice(0, 40));
  assert.equal((await call(instance, '/chat/00000000-0000-4000-8000-000000000000/note', 'POST', { text: 'x' })).status, 404);
});

// #493 (Reviewer): the page draws from its last read. Held order: W read idle; elsewhere W is stopped and another chat takes
// its place; then, before the next read, the stale Restart, Steer, Send after, Send for review and Model or effort presses on
// W go out against the real daemon. Each is refused (chat-stopped), W stays stopped and gets no message. An idle chat still takes one.
test('I3 buttons: a press from a stale draw after its chat was stopped elsewhere starts nothing (held order, real daemon)', { timeout: 120000 }, async (t) => {
  const instance = await start(t);
  const open = async () => (await call(instance, '/chat', 'POST', { provider: 'claude' })).body.conversation;
  const W = await open();
  const state = async (id) => (await rows(instance)).find((c) => c.id === id).state;
  const users = async (id) => (await events(instance, id)).filter((e) => e.type === 'user').length;
  await call(instance, `/chat/${W}/prompt`, 'POST', { text: 'mode' });
  await until(instance, (e) => e.conversation === W && e.data?.content?.text?.startsWith('mode:'));
  for (let i = 0; i < 100 && await state(W) === 'turn'; i += 1) await pause(100);
  // 1. Elsewhere: W is stopped and a new chat takes its place. The page has not read again.
  assert.equal((await call(instance, `/chat/${W}/stop`, 'POST')).status, 200);
  assert.equal(await state(W), 'stopped');
  const refill = await open();
  await call(instance, `/chat/${refill}/prompt`, 'POST', { text: 'mode' });
  const before = await users(W);
  // 2. The stale presses, as ChatRow sends them (its go: the chat's own call), to the daemon.
  const sent = [];
  const go = async (what, body) => { const r = await call(instance, `/chat/${W}/${what}`, 'POST', body); sent.push([what, body, r.status, r.body?.error]); return r; };
  const press = async (act, text = '') => { sent.length = 0; return (await actPress(act, text, notesOf({ key: W }), go)).said; };
  assert.match(await press('restart'), /it was stopped since this page last read it/);
  assert.deepEqual(sent.map((x) => [x[0], x[2], x[3]]), [['cancel', 409, 'no-turn'], ['prompt', 409, 'chat-stopped']], JSON.stringify(sent));
  assert.equal(sent[1][1].placed, true);
  for (const act of ['steer', 'queue']) {
    await press(act, 'carry on with B1');
    assert.deepEqual(sent.map((x) => [x[0], x[1].placed, x[2], x[3]]), [['prompt', true, 409, 'chat-stopped']], act);
  }
  await press('review');
  assert.deepEqual(sent.map((x) => [x[0], x[2], x[3]]), [['prompt', 409, 'chat-stopped']]);
  // Model or effort (from #483), the same stale draw: pick High, Send with a message.
  sent.length = 0;
  const moved = await repickPress({ effort: 'high', effortId: 'effort', to: 'high' }, go);
  assert.deepEqual(sent.map((x) => [x[0], x[1].placed, x[1].config?.effort, x[2], x[3]]), [['prompt', true, 'high', 409, 'chat-stopped']]);
  assert.match(moved.said, /it was stopped since this page last read it/);
  await pause(300);
  assert.equal(await state(W), 'stopped', 'a stale press started the stopped chat');
  assert.equal(await users(W), before, 'a stale press gave the stopped chat a message');
  // The guard is the chat's state, not the flag alone: placed on a chat that still holds its place starts its turn.
  const ok = await call(instance, `/chat/${refill}/prompt`, 'POST', { text: 'mode', placed: true, when: 'queue' });
  assert.ok([200, 202].includes(ok.status), JSON.stringify(ok.body));
  for (const placed of [false, 'yes', 1, null]) assert.equal((await call(instance, `/chat/${refill}/prompt`, 'POST', { text: 'x', placed })).status, 400, String(placed));
});
