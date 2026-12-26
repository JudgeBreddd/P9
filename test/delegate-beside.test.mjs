// A chat that neither started the target nor was started by it never reaches into the target's running turn: its message
// waits for the turn's end, behind the user's, and its note is kept for the target's next message, as a row of its own.
import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { restart } from './helpers.mjs';
import { start, call, pause, until, events, agent, connect } from './delegate-helpers.mjs';

test('a chat beside a working chat: its message waits behind the user\'s, its note is a row of its own read with the next message; lead and worker are as before', { timeout: 180000 }, async (t) => {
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
  // A note: not into the turn; a lasting row of its own from the sender, whole, and no entry in the back-lane line.
  const news = 'the branch is pushed ' + 'x'.repeat(3000) + ' end';
  const noted = await a.tool('send_chat', { chat: B, text: news, when: 'note' });
  assert.deepEqual(noted, { chat: B, sent: 'as a note: it reads it with its next message' });
  await pause(800); // a steer would be answered within the slow turn's next step
  assert.doesNotMatch(await replies(B), /got:/, 'something from the chat beside it reached the running turn');
  const shown = (await of(B, 'note')).filter((e) => e.data.from === a.conversation).map((e) => e.data.text);
  assert.deepEqual(shown, [news], 'the note is not one whole row of its own');
  assert.equal((await of(B, 'lane')).length, 0, 'the note went to the back-lane line, which keeps few entries and hides with the steps');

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
});

test('a note kept from a chat beside a working chat survives a P9 restart and is read once, with the next message', { timeout: 240000 }, async (t) => {
  let instance = await start(t);
  await call(instance, '/file-protection', 'POST', { on: false });
  const project = (await call(instance, '/projects', 'POST', { name: 'Fresh', work: { kind: 'new', parent: '', name: 'fresh' } })).body.project.id;
  const a = await agent(t, instance, { project, title: 'Asker' }), b = await agent(t, instance, { project });
  const B = b.conversation;
  const state = async (id) => (await call(instance, '/chat')).body.conversations.find((c) => c.id === id).state;
  const quiet = async (id) => { for (let i = 0; i < 100 && await state(id) === 'turn'; i += 1) await pause(100); assert.notEqual(await state(id), 'turn'); };
  const replies = async () => (await events(instance, B)).map((e) => e.data?.content?.text).filter((x) => typeof x === 'string').join('');
  await quiet(B); await quiet(a.conversation);
  const start0 = (await call(instance, '/chat/events?after=0&wait=0')).body.cursor;
  await call(instance, `/chat/${a.conversation}/prompt`, 'POST', { text: 'mode', mode: 'Auto' });
  await until(instance, (e) => e.conversation === a.conversation && String(e.data?.content?.text ?? '').startsWith('mode:'), start0);
  await quiet(a.conversation);
  const fresh = (await call(instance, '/chat/events?after=0&wait=0')).body.cursor;
  await call(instance, `/chat/${B}/prompt`, 'POST', { text: 'slow', mode: 'Auto' });
  await until(instance, (e) => e.conversation === B && e.data?.content?.text === 'working', fresh);
  assert.equal((await a.tool('send_chat', { chat: B, text: 'kept over the restart', when: 'note' })).sent, 'as a note: it reads it with its next message');
  instance.child.kill('SIGTERM');
  await once(instance.child, 'exit');
  instance = await restart(t, instance, 'beside-2');
  assert.doesNotMatch(await replies(), /kept over the restart/, 'the note was read before any message');
  for (const text of ['hello again', 'and again']) {
    const mark = (await call(instance, '/chat/events?after=0')).body.cursor;
    await call(instance, `/chat/${B}/prompt`, 'POST', { text, mode: 'Auto' });
    await until(instance, (e) => e.conversation === B && e.type === 'turn-end', mark);
  }
  assert.equal((await replies()).split('note:kept over the restart').length - 1, 1, await replies());
  assert.equal((await events(instance, B)).filter((e) => e.type === 'note' && e.data.from === a.conversation).length, 1, 'the note has more or fewer than one row');
});
