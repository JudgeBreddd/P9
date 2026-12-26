// Fork: a new chat that holds another one up to and including a reply. The stand-in agent keeps each session's prompts
// in forks/ and says them back on 'recall', so a test sees what the forked session really holds.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { openLedger } from '../apps/server/ledger.mjs';
import { NOT_COPIED } from '../apps/server/checkpoint.mjs';
import { boot, call, events, until } from './delegate-helpers.mjs';
import { ledgerPath } from './helpers.mjs';

const text = (event) => event.data?.content?.text;
// Sends one message and waits for its turn to end; answers the reply's last event.
async function turn(instance, id, message, mode) {
  const after = (await events(instance, id)).at(-1)?.cursor ?? 0;
  assert.equal((await call(instance, `/chat/${id}/prompt`, 'POST', { text: message, ...(mode && { mode }) })).status, 202);
  await until(instance, (event) => event.conversation === id && event.type === 'turn-end', after);
  return (await events(instance, id)).findLast((event) => event.data?.sessionUpdate === 'agent_message_chunk');
}
async function chat(t, extra) {
  const instance = await boot(t);
  fs.mkdirSync(path.join(instance.workspace, 'forks'));
  for (const flag of extra ?? []) fs.writeFileSync(path.join(instance.workspace, 'forks', flag), '');
  const id = (await call(instance, '/chat', 'POST', { provider: 'claude', title: 'Plans' })).body.conversation;
  return { instance, id, first: await turn(instance, id, 'plum'), second: await turn(instance, id, 'kite') };
}
const spent = async (instance) => { const { totals, samples } = (await call(instance, '/usage')).body; return { totals, samples }; };

test('fork at an earlier reply: the new chat shows the history up to it, its agent holds only that, and the original is untouched', { timeout: 180000 }, async (t) => {
  const { instance, id, first } = await chat(t);
  fs.mkdirSync(path.join(instance.workspace, 'side'));
  assert.equal((await call(instance, `/chat/${id}/repo`, 'POST', { folder: 'side' })).status, 200);
  const before = await events(instance, id), usage = await spent(instance);
  assert.equal((await call(instance, '/chat')).body.conversations.find((c) => c.id === id).forks, true, 'the list says the chat can be forked: a long chat\'s page no longer holds the event that did');
  const made = await call(instance, `/chat/${id}/fork`, 'POST', { at: first.cursor });
  assert.equal(made.status, 201, JSON.stringify(made.body));
  assert.match(made.body.title, /^Fork of /, 'the answer names the new chat, for a window that cannot open it');
  const fork = made.body.conversation, copied = await events(instance, fork);
  assert.deepEqual(copied.filter((e) => e.type === 'user').map((e) => e.data.text), ['plum'], 'the message after the reply is not there');
  assert.deepEqual(copied.map(text).filter(Boolean), ['echo:plum']);
  assert.deepEqual(copied.find((e) => e.type === 'forked')?.data, { from: id, title: 'Plans' });
  const listed = (await call(instance, '/chat')).body.conversations.find((c) => c.id === fork);
  assert.equal(listed.repo, 'side', 'the git repository set on the original');
  assert.ok(listed.used >= listed.created, 'listed as new, not by the copied events\' times');
  assert.equal(copied.at(-1).type, 'forked', 'the line that names the original comes after the copied history, where the new chat begins');
  assert.ok(!copied.some((e) => e.data?.sessionUpdate === 'cursor_update' || e.data?.usage), 'no fork point and no usage is copied');
  const row = (await call(instance, '/chat')).body.conversations.find((c) => c.id === fork);
  assert.equal(row.title, 'Fork of Plans');
  assert.deepEqual(await spent(instance), usage, 'the copy spent nothing');

  assert.equal(text(await turn(instance, fork, 'recall')), 'recall:plum', 'the agent was forked at the first reply');
  assert.equal(text(await turn(instance, fork, 'recall')), 'recall:plum,recall', 'and later starts are its own session');
  assert.deepEqual((await events(instance, id)).map((e) => e.cursor), before.map((e) => e.cursor), 'the original has no new event');
  assert.equal(text(await turn(instance, id, 'recall')), 'recall:plum,kite', 'and its agent still holds everything');
});

test('fork at the newest reply, and a fork of a fork', { timeout: 180000 }, async (t) => {
  const { instance, id, first, second } = await chat(t);
  const fork = (await call(instance, `/chat/${id}/fork`, 'POST', { at: second.cursor })).body.conversation;
  assert.equal(text(await turn(instance, fork, 'recall')), 'recall:plum,kite');
  await turn(instance, id, 'in two');
  const pieces = (await events(instance, id)).filter((e) => ['one ', 'two'].includes(text(e)));
  assert.equal(pieces.length, 2, 'the reply is stored in two events');
  const long = (await call(instance, `/chat/${id}/fork`, 'POST', { at: pieces[0].cursor })).body.conversation;
  assert.deepEqual((await events(instance, long)).map(text).filter(Boolean).slice(-2), ['one ', 'two'], 'a fork at a long reply\'s first piece holds all of it');
  assert.equal(text(await turn(instance, long, 'recall')), 'recall:plum,kite,in two');
  // A reply the agent sends by itself after its turn is a later reply: a fork at the one before does not hold it.
  const started = await turn(instance, id, 'later');
  await until(instance, (event) => event.conversation === id && text(event) === 'done', started.cursor);
  const early = (await call(instance, `/chat/${id}/fork`, 'POST', { at: started.cursor })).body.conversation;
  assert.deepEqual((await events(instance, early)).map(text).filter(Boolean).slice(-2), ['two', 'started'], 'not the later reply, which the fork\'s agent does not have');
  assert.equal(text(await turn(instance, early, 'recall')), 'recall:plum,kite,in two,later');
  const again = (await call(instance, `/chat/${fork}/fork`, 'POST', { at: (await events(instance, fork)).findLast((e) => text(e)).cursor })).body.conversation;
  assert.equal(text(await turn(instance, again, 'recall')), 'recall:plum,kite,recall', 'a fork is forked like any chat');
  // The screen is told the chat can be forked, and a fork made while the original works says so in its line.
  assert.equal((await events(instance, id)).find((e) => e.type === 'connected').data.fork, true);
  const after = (await events(instance, id)).at(-1).cursor;
  assert.equal((await call(instance, `/chat/${id}/prompt`, 'POST', { text: 'slow' })).status, 202);
  await until(instance, (event) => event.conversation === id && event.type === 'user', after);
  const busy = (await call(instance, `/chat/${id}/fork`, 'POST', { at: first.cursor })).body.conversation;
  assert.deepEqual((await events(instance, busy)).find((e) => e.type === 'forked').data, { from: id, title: 'Plans', working: true });
  await call(instance, `/chat/${id}/cancel`, 'POST', {});
  await until(instance, (event) => event.conversation === id && event.type === 'turn-end', after);
});

test('fork where it cannot be: refused with no new chat; an agent that refuses says so in the new chat', { timeout: 180000 }, async (t) => {
  const { instance, id, first, second } = await chat(t, ['no-points']);
  const count = async () => (await call(instance, '/chat')).body.conversations.length;
  const chats = await count();
  assert.equal((await call(instance, `/chat/${id}/fork`, 'POST', { at: first.cursor })).body.error, 'fork-unavailable', 'an earlier reply with no fork point');
  assert.equal((await call(instance, `/chat/${id}/fork`, 'POST', { at: first.cursor - 1 })).body.error, 'fork-unavailable', 'not a reply');
  assert.equal((await call(instance, `/chat/${id}/fork`, 'POST', { at: 'x' })).status, 400);
  assert.equal(await count(), chats);
  const made = await call(instance, `/chat/${id}/fork`, 'POST', { at: second.cursor });
  assert.equal(made.status, 201, 'the newest reply forks with no point: ' + JSON.stringify(made.body));
  fs.writeFileSync(path.join(instance.workspace, 'forks', 'refuse'), '');
  const fork = made.body.conversation, after = (await events(instance, fork)).at(-1).cursor;
  await call(instance, `/chat/${fork}/prompt`, 'POST', { text: 'recall' });
  const { hit } = await until(instance, (event) => event.conversation === fork && event.type === 'error', after);
  assert.match(hit.data.message, /^The fork was not made/);
  fs.rmSync(path.join(instance.workspace, 'forks', 'refuse'));
  assert.equal(text(await turn(instance, fork, 'recall')), 'recall:plum,kite', 'the next message forks: nothing was faked meanwhile');
  // The agent's own title does not replace the fork's name.
  await turn(instance, fork, 'title Plans');
  assert.equal((await call(instance, '/chat')).body.conversations.find((c) => c.id === fork).title, 'Fork of Plans');
  // With no point the agent cuts at the end of the original's session. Once the original has gone on that is no longer
  // what the fork shows, so the fork does not start, however often it is tried.
  const late = (await call(instance, `/chat/${id}/fork`, 'POST', { at: second.cursor })).body.conversation;
  await turn(instance, id, 'pear');
  for (const again of [1, 2]) {
    const from = (await events(instance, late)).at(-1).cursor;
    await call(instance, `/chat/${late}/prompt`, 'POST', { text: 'recall' });
    const refused = await until(instance, (event) => event.conversation === late && event.type === 'error', from);
    assert.match(refused.hit.data.message, /^The fork was not made.*The original chat has gone on since/, 'try ' + again);
  }
  assert.ok(!(await events(instance, late)).some((e) => text(e)?.startsWith('recall:')), 'nothing was answered from a session that holds more than the fork shows');
});

test('fork and switch: a reply from before a switch does not fork, one after it does, and a fork switched before its first message starts on the new agent with the history', { timeout: 180000 }, async (t) => {
  const { instance, id, first, second } = await chat(t);
  const early = (await call(instance, `/chat/${id}/fork`, 'POST', { at: first.cursor })).body.conversation;
  assert.equal((await call(instance, `/chat/${early}/switch`, 'POST', { provider: 'codex' })).status, 200);
  fs.writeFileSync(path.join(instance.workspace, 'log-prompts'), '');
  assert.equal(text(await turn(instance, early, 'recall')), 'recall:', 'a session of its own, not one cut from the other agent\'s');
  const prompt = fs.readFileSync(path.join(instance.workspace, 'prompts.log'), 'utf8').trim().split('\n').at(-1);
  assert.match(prompt, /this chat was switched/);
  assert.match(prompt, /plum/, 'the copied history is in the handover');
  assert.ok(!prompt.includes('kite'), 'and nothing from after the cut');

  assert.equal((await call(instance, `/chat/${id}/switch`, 'POST', { provider: 'codex' })).status, 200);
  const third = await turn(instance, id, 'pear');
  assert.equal((await call(instance, `/chat/${id}/fork`, 'POST', { at: second.cursor })).body.error, 'fork-unavailable', 'the reply is the first agent\'s');
  const made = await call(instance, `/chat/${id}/fork`, 'POST', { at: third.cursor });
  assert.equal(made.status, 201, JSON.stringify(made.body));
  assert.match(text(await turn(instance, made.body.conversation, 'recall')), /pear$/, 'the new agent\'s session is the one forked');
});

test('a fork starts in the original\'s mode, also when the agent refused that mode at the first try', { timeout: 180000 }, async (t) => {
  const instance = await boot(t), refuse = path.join(instance.workspace, 'fail-mode');
  fs.mkdirSync(path.join(instance.workspace, 'forks'));
  const id = (await call(instance, '/chat', 'POST', { provider: 'codex', title: 'Plans' })).body.conversation;
  const reply = await turn(instance, id, 'mode', 'Read-only');
  assert.equal(text(reply), 'mode:read-only');
  const fork = (await call(instance, `/chat/${id}/fork`, 'POST', { at: reply.cursor })).body.conversation, after = (await events(instance, fork)).at(-1).cursor;
  fs.writeFileSync(refuse, 'read-only');
  await call(instance, `/chat/${fork}/prompt`, 'POST', { text: 'mode' });
  const { hit } = await until(instance, (event) => event.conversation === fork && event.type === 'error', after);
  assert.match(hit.data.message, /could not restore Read-only mode/);
  fs.rmSync(refuse);
  assert.equal(text(await turn(instance, fork, 'mode')), 'mode:read-only', 'the next message does not run in a wider mode');
});

test('a fork\'s copied events: marked, with nothing spent, and passed by where turns are counted and learned from', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'p9-fork-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const ledger = openLedger(path.join(dir, 'ledger.db'));
  ledger.append('a', 'user', { text: 'the "p9/fork":true marker, typed by a person' });
  ledger.append('a', 'update', { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'hi' }, _meta: { kept: 1 } });
  ledger.append('a', 'update', { sessionUpdate: 'usage_update', used: 5, size: 10 });
  ledger.append('a', 'update', { sessionUpdate: 'cursor_update', cursorId: 'after:1', capabilities: { fork: {} } });
  ledger.append('a', 'usage', { usage: { inputTokens: 1 } });
  ledger.append('a', 'held', { id: 'h1', text: 'queued' });
  const end = ledger.append('a', 'turn-end', { stopReason: 'end_turn', usage: { inputTokens: 9 }, counted: { inputTokens: 9 } });
  ledger.append('a', 'user', { text: 'later' });
  assert.equal(ledger.copy('a', 'b', end), 3);
  const of = (id, where = '1') => ledger.db.prepare(`SELECT type, data FROM events WHERE conversation = ? AND ${where} ORDER BY cursor`).all(id).map((row) => [row.type, JSON.parse(row.data)]);
  assert.deepEqual(of('b'), [['user', { text: 'the "p9/fork":true marker, typed by a person', _meta: { 'p9/fork': true } }],
    ['update', { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'hi' }, _meta: { kept: 1, 'p9/fork': true } }],
    ['turn-end', { stopReason: 'end_turn', _meta: { 'p9/fork': true } }]]);
  assert.equal(of('b', NOT_COPIED).length, 0, 'no copy is counted');
  assert.equal(of('a', NOT_COPIED).length, 8, 'and every event of the original still is, a typed marker included');
});

test('fork in a chat last started by an older P9, which kept no word on Fork: offered on its newest reply before the agent starts again, for an agent known to fork', { timeout: 180000 }, async (t) => {
  const { instance, id, second } = await chat(t, ['no-points']);
  const row = async (of) => (await call(instance, '/chat')).body.conversations.find((c) => c.id === of);
  const db = new DatabaseSync(ledgerPath(instance), { timeout: 5000 });
  t.after(() => db.close());
  const older = (of) => {
    db.prepare('DELETE FROM prefs WHERE key = ?').run('forks:' + of);
    db.prepare("UPDATE events SET data = json_remove(data, '$.fork') WHERE conversation = ? AND type IN ('connected', 'resumed')").run(of);
  };
  older(id);
  assert.equal((await row(id)).forks, true, 'offered with no start since');
  assert.equal((await row(id)).started, undefined, 'the list says no more than it did');
  const made = await call(instance, `/chat/${id}/fork`, 'POST', { at: second.cursor });
  assert.equal(made.status, 201, JSON.stringify(made.body));
  assert.equal(text(await turn(instance, made.body.conversation, 'recall')), 'recall:plum,kite');
  const unsent = (await call(instance, '/chat', 'POST', { provider: 'claude', title: 'New' })).body.conversation;
  assert.equal((await row(unsent)).forks, undefined, 'a chat with no session yet has nothing to fork');
  db.prepare("UPDATE conversations SET provider = 'agy' WHERE id = ?").run(id);
  assert.equal((await row(id)).forks, undefined, 'an agent not known to fork waits for its own word');
  // The agent's own word wins once it has started: this one says it cannot.
  fs.rmSync(path.join(instance.workspace, 'forks'), { recursive: true });
  const plain = (await call(instance, '/chat', 'POST', { provider: 'claude', title: 'Plain' })).body.conversation;
  await turn(instance, plain, 'plum');
  assert.equal((await row(plain)).forks, undefined, 'a kept no is not taken for no word');
  assert.equal((await events(instance, plain)).find((e) => e.type === 'connected').data.fork, false, 'and the window is told');
});
