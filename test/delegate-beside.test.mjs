// A chat that neither started the target nor was started by it never reaches into the target's running turn: its message
// waits for the turn's end, behind the user's, and its note is one entry in the target's back-lane line, read next turn.
import test from 'node:test';
import assert from 'node:assert/strict';
import { start, call, pause, until, events, agent, connect } from './delegate-helpers.mjs';

test('a chat beside a working chat: its message waits behind the user\'s, its note is a back-lane entry read with the next message; lead and worker are as before', { timeout: 180000 }, async (t) => {
  const instance = await start(t);
  await call(instance, '/file-protection', 'POST', { on: false });
  const project = (await call(instance, '/projects', 'POST', { name: 'Fresh', work: { kind: 'new', parent: '', name: 'fresh' } })).body.project.id;
  const a = await agent(t, instance, { project, title: 'Asker' }), b = await agent(t, instance, { project });
  const B = b.conversation;
  const of = async (id, type) => (await events(instance, id)).filter((e) => e.type === type);
  const replies = async (id) => (await events(instance, id)).map((e) => e.data?.content?.text).filter((x) => typeof x === 'string').join('');
  const state = async (id) => (await call(instance, '/chat')).body.conversations.find((c) => c.id === id).state;
  const quiet = async (id) => { for (let i = 0; i < 100 && await state(id) === 'turn'; i += 1) await pause(100); assert.notEqual(await state(id), 'turn'); };
  await quiet(B); await quiet(a.conversation);
  // Both in Auto: a sender narrower than a working chat is refused before any of this.
  const start0 = (await call(instance, '/chat/events?after=0&wait=0')).body.cursor;
  await call(instance, `/chat/${a.conversation}/prompt`, 'POST', { text: 'mode', mode: 'Auto' });
  await until(instance, (e) => e.conversation === a.conversation && String(e.data?.content?.text ?? '').startsWith('mode:'), start0);
  await quiet(a.conversation);

  const fresh = (await call(instance, '/chat/events?after=0&wait=0')).body.cursor;
  await call(instance, `/chat/${B}/prompt`, 'POST', { text: 'slow', mode: 'Auto' });
  await until(instance, (e) => e.conversation === B && e.data?.content?.text === 'working', fresh);

  // A message: whatever when says, it waits for the turn's end.
  for (const when of ['steer', 'auto']) {
    const got = await a.tool('send_chat', { chat: B, text: 'from beside ' + when, when });
    assert.equal(got.sent, 'waiting for the turn to end', when + ': ' + JSON.stringify(got));
  }
  // A note: not into the turn, not a row of its own; one back-lane entry naming the sender.
  const news = 'the branch is pushed ' + 'x'.repeat(3000) + ' end';
  const noted = await a.tool('send_chat', { chat: B, text: news, when: 'note' });
  assert.deepEqual(noted, { chat: B, sent: 'as a note: it reads it with its next message' });
  await pause(800); // a steer would be answered within the slow turn's next step
  assert.doesNotMatch(await replies(B), /got:/, 'something from the chat beside it reached the running turn');
  assert.equal((await of(B, 'note')).filter((e) => e.data.from === a.conversation).length, 0, 'the note is a row of its own');
  const lane = (await of(B, 'lane')).map((e) => e.data);
  assert.equal(lane.length, 1, JSON.stringify(lane));
  assert.equal(lane[0].events.length, 1);
  assert.match(lane[0].events[0], /Asker/);
  assert.ok(lane[0].events[0].endsWith(news), 'the entry holds less than the agent will read');

  // A cancelled turn hands waiting messages back; the note stays for the next message.
  await call(instance, `/chat/${B}/cancel`, 'POST', {});
  await quiet(B);
  // The user's message, queued after the other chat's, still goes first when the turn ends by itself.
  const before = (await call(instance, '/chat/events?after=0&wait=0')).body.cursor;
  await call(instance, `/chat/${B}/prompt`, 'POST', { text: 'late', mode: 'Auto' });
  assert.equal((await a.tool('send_chat', { chat: B, text: 'model' })).sent, 'waiting for the turn to end');
  assert.equal((await call(instance, `/chat/${B}/prompt`, 'POST', { text: 'mode', mode: 'Auto', when: 'queue' })).status, 202);
  await until(instance, (e) => e.conversation === B && e.type === 'user' && e.data.text === 'model', before);
  await quiet(B);
  const sent = (await of(B, 'user')).filter((e) => e.cursor > before).map((e) => [e.data.text, e.data.from ?? 'user']);
  assert.deepEqual(sent, [['late', 'user'], ['mode', 'user'], ['model', a.conversation]], JSON.stringify(sent));
  // The note was read with the next message, once.
  assert.equal((await replies(B)).split('note:the branch is pushed').length - 1, 1, await replies(B));

  // A lead still steers its own worker, and a worker's note still enters its lead's running turn.
  const made = await a.tool('open_chat', { text: 'mcp', title: 'Kid' }), kid = await connect(t, instance, made.chat);
  await quiet(made.chat);
  const mark = (await call(instance, '/chat/events?after=0&wait=0')).body.cursor;
  assert.equal((await a.tool('send_chat', { chat: made.chat, text: 'slow' })).sent, 'started a turn');
  await until(instance, (e) => e.conversation === made.chat && e.data?.content?.text === 'working', mark);
  assert.equal((await a.tool('send_chat', { chat: made.chat, text: 'nudge', when: 'steer' })).sent, 'into its running turn');
  await quiet(a.conversation);
  const again = (await call(instance, '/chat/events?after=0&wait=0')).body.cursor;
  await call(instance, `/chat/${a.conversation}/prompt`, 'POST', { text: 'slow', mode: 'Auto' });
  await until(instance, (e) => e.conversation === a.conversation && e.data?.content?.text === 'working', again);
  assert.equal((await kid.tool('send_chat', { chat: a.conversation, text: 'done here', when: 'note' })).sent, 'as a note: into its running turn');
  assert.equal((await of(a.conversation, 'lane')).length, 0, 'a worker\'s note became a back-lane entry');
});

test('a chat beside one that works on with no prompt: its message waits for that run to end', { timeout: 120000 }, async (t) => {
  const instance = await start(t, { P9_UNPROMPTED_QUIET_MS: '5000' });
  await call(instance, '/file-protection', 'POST', { on: false });
  const project = (await call(instance, '/projects', 'POST', { name: 'Fresh', work: { kind: 'new', parent: '', name: 'fresh' } })).body.project.id;
  const a = await agent(t, instance, { project }), b = await agent(t, instance, { project });
  const B = b.conversation;
  const state = async (id) => (await call(instance, '/chat')).body.conversations.find((c) => c.id === id).state;
  for (const id of [a.conversation, B]) for (let i = 0; i < 100 && await state(id) === 'turn'; i += 1) await pause(100);
  const mark = (await call(instance, '/chat/events?after=0&wait=0')).body.cursor;
  await call(instance, `/chat/${a.conversation}/prompt`, 'POST', { text: 'mode', mode: 'Auto' });
  await until(instance, (e) => e.conversation === a.conversation && String(e.data?.content?.text ?? '').startsWith('mode:'), mark);
  // The agent ends its turn and, four seconds on, works again by itself.
  await call(instance, `/chat/${B}/prompt`, 'POST', { text: 'bg-run', mode: 'Auto' });
  await until(instance, (e) => e.conversation === B && e.data?.content?.text === 'bg-run done', mark);
  assert.equal((await a.tool('send_chat', { chat: B, text: 'model' })).sent, 'waiting for the turn to end');
  const went = await until(instance, (e) => e.conversation === B && e.type === 'user' && e.data.text === 'model', mark);
  const ends = (await events(instance, B)).filter((e) => e.type === 'turn-end' && e.data.unprompted && e.cursor < went.hit.cursor);
  assert.equal(ends.length, 1, 'the message went into the run the agent started itself');
});
