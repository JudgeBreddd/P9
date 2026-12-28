// What P9 puts in front of a message (the chat's notes, a cut line, a handover, the project's page and instructions,
// notes from other chats) goes again with the next message when a Stop came before the agent read it, once, and never
// again when the agent had already answered with something.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { agent, call, events, pause, start, until } from './delegate-helpers.mjs';
import { NOTES_FROM } from '../apps/server/chat-notes.mjs';
import { FRAMES } from '../apps/server/project-pages.mjs';

// The stand-in's words: one says nothing until it is stopped, the other starts a tool call first.
const UNREAD = 'long quiet', READ = 'long step';
const wait = async (check, what) => { for (let i = 0; i < 200; i += 1) { const got = await check(); if (got) return got; await pause(100); } assert.fail('timed out: ' + what); };

async function kit(t, env) {
  const instance = await start(t, env), log = path.join(instance.workspace, 'prompts.log');
  fs.writeFileSync(path.join(instance.workspace, 'log-prompts'), '');
  const post = (route, body = {}) => call(instance, route, 'POST', body);
  // Every prompt an agent got, as one text each: only this test's own messages (a switch asks the old agent for a handover).
  const prompts = () => (fs.existsSync(log) ? fs.readFileSync(log, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)) : []).filter((b) => /(long quiet|long step|and now|and then)$/.test(b.at(-1) ?? '')).map((b) => b.join('\n'));
  const last = async (id) => (await events(instance, id)).at(-1)?.cursor ?? 0;
  const ended = async (id, after) => (await until(instance, (e) => e.conversation === id && (e.type === 'turn-end' || e.type === 'error'), after)).hit;
  const say = async (id, text) => { const after = await last(id), sent = await post(`/chat/${id}/prompt`, { text }); assert.equal(sent.status, 202, JSON.stringify(sent.body)); assert.equal((await ended(id, after)).type, 'turn-end'); };
  const open = async (more = {}) => { const made = await post('/chat', { provider: 'claude', ...more }); assert.ok(made.body.conversation, JSON.stringify(made.body)); return made.body.conversation; };
  // One message stopped, once the agent has it: before it said anything (UNREAD), or in its first step (READ).
  const stopped = async (id, text) => {
    const after = await last(id), had = prompts().length;
    assert.equal((await post(`/chat/${id}/prompt`, { text })).status, 202);
    await wait(() => prompts().length > had, 'the agent has the message');
    if (text === READ) await until(instance, (e) => e.conversation === id && e.data?.sessionUpdate === 'tool_call', after);
    assert.equal((await post(`/chat/${id}/cancel`)).status, 200);
    assert.equal((await ended(id, after)).data.stopReason, 'cancelled');
  };
  // Which of these messages carried each text: one stopped, then two more.
  const carried = async (id, text, ...marks) => {
    const from = prompts().length;
    await stopped(id, text); await say(id, 'and now'); await say(id, 'and then');
    const got = prompts().slice(from); assert.equal(got.length, 3);
    return marks.map((mark) => got.map((p) => p.split(mark).length - 1).join(' '));
  };
  return { instance, post, prompts, last, ended, say, open, stopped, carried };
}
const ONCE_MORE = '1 1 0', NOT_AGAIN = '1 0 0';
const both = async (what, run) => { for (const [text, want] of [[UNREAD, ONCE_MORE], [READ, NOT_AGAIN]]) for (const got of await run(text)) assert.equal(got, want, `${what}, ${text}`); };

test('Stopped unread: the temp folder and notes file of a chat whose agent takes no system prompt', { timeout: 120000 }, async (t) => {
  const k = await kit(t); fs.writeFileSync(path.join(k.instance.workspace, 'no-system-prompt'), '');
  await both('notes file', async (text) => k.carried(await k.open(), text, NOTES_FROM, 'its own temporary folder'));
});

test('Stopped unread: the line that another chat cut the last turn', { timeout: 120000 }, async (t) => {
  const k = await kit(t), a = await agent(t, k.instance, { mode: 'Auto' });
  await both('cut line', async (text) => {
    const made = await a.tool('open_chat', { text: READ, title: 'Worker', mode: 'Accept edits' }); assert.ok(made.chat, JSON.stringify(made));
    await until(k.instance, (e) => e.conversation === made.chat && e.data?.sessionUpdate === 'tool_call');
    assert.equal((await a.tool('stop_chat', { chat: made.chat })).action, 'interrupted');
    await until(k.instance, (e) => e.conversation === made.chat && e.type === 'turn-end');
    return k.carried(made.chat, text, 'cut short by stop_chat');
  });
});

test('Stopped unread: the handover of a switched chat', { timeout: 120000 }, async (t) => {
  const k = await kit(t);
  await both('handover', async (text) => {
    const id = await k.open(); await k.say(id, 'keep this');
    const switched = await k.post(`/chat/${id}/switch`, { provider: 'codex' }); assert.equal(switched.status, 200, JSON.stringify(switched.body));
    return k.carried(id, text, '[P9: this chat was switched');
  });
});

test('Stopped unread: the page and the instructions of the project', { timeout: 120000, skip: process.platform === 'win32' && 'reads the notes file by its POSIX path' }, async (t) => {
  const k = await kit(t), project = (await k.post('/projects', { name: 'Shop', instructions: 'Be brief.', work: { kind: 'new', parent: '', name: 'shop' } })).body.project.id;
  const other = await k.open({ project }); await k.say(other, 'hello');
  const file = fs.readdirSync(k.instance.directory, { recursive: true }).map(String).find((f) => f.endsWith(path.join('notes', other, 'notes.md')));
  fs.writeFileSync(path.join(k.instance.directory, file), '## Now\nDoing: the cart\n'); await k.say(other, 'go on');
  await both('page and instructions', async (text) => k.carried(await k.open({ project }), text, FRAMES.page, 'Be brief.'));
});

test('Stopped unread: a note from another chat, however often its message is stopped', { timeout: 120000 }, async (t) => {
  const k = await kit(t), a = await agent(t, k.instance, { mode: 'Auto' });
  const noted = async () => {
    const made = await a.tool('open_chat', { text: 'hello', title: 'Worker' }); await a.done(made.chat);
    assert.match((await a.tool('send_chat', { chat: made.chat, text: 'the branch is pushed', when: 'note' })).sent, /^as a note/);
    return made.chat;
  };
  await both('waiting note', async (text) => k.carried(await noted(), text, 'the branch is pushed'));
  const id = await noted(); await k.stopped(id, UNREAD);
  assert.deepEqual(await k.carried(id, UNREAD, 'the branch is pushed'), [ONCE_MORE]);
});

test('Stopped unread: a Stop before the message leaves P9 keeps all of it for the next one', { timeout: 120000, skip: process.platform === 'win32' && 'the notes file\'s POSIX path' }, async (t) => {
  const k = await kit(t, { P9_SHELL_START_MS: '3000' }), a = await agent(t, k.instance, { mode: 'Auto' });
  await k.post('/work-memory', { text: 'Write plainly.' });
  const made = await a.tool('open_chat', { text: READ, title: 'Worker' });
  await until(k.instance, (e) => e.conversation === made.chat && e.data?.sessionUpdate === 'tool_call');
  await a.tool('stop_chat', { chat: made.chat });
  await until(k.instance, (e) => e.conversation === made.chat && e.type === 'turn-end');
  await a.tool('send_chat', { chat: made.chat, text: 'the branch is pushed', when: 'note' });
  await k.post('/work-memory', { text: 'Write shortly.' });
  const from = k.prompts().length, after = await k.last(made.chat);
  assert.equal((await k.post(`/chat/${made.chat}/prompt`, { text: UNREAD })).status, 202);
  await until(k.instance, (e) => e.conversation === made.chat && e.type === 'user' && e.data.text === UNREAD, after);
  assert.equal((await k.post(`/chat/${made.chat}/cancel`)).status, 200);
  await k.ended(made.chat, after);
  assert.equal(k.prompts().length, from, 'the agent got nothing');
  await k.say(made.chat, 'and now'); await k.say(made.chat, 'and then');
  const got = k.prompts().slice(from);
  for (const mark of ['cut short by stop_chat', 'the branch is pushed', 'Write shortly.']) assert.deepEqual(got.map((p) => p.split(mark).length - 1), [1, 0], mark);
});
