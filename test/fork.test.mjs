// Fork: a new chat that holds another one up to and including a reply. The stand-in agent keeps each session's prompts
// in forks/ and says them back on 'recall', so a test sees what the forked session really holds.
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { openLedger } from '../apps/server/ledger.mjs';
import { NOT_COPIED } from '../apps/server/checkpoint.mjs';
import { agent, boot, call, events, pause, start, until } from './delegate-helpers.mjs';
import { ledgerPath } from './helpers.mjs';

const text = (event) => event.data?.content?.text;
// Sends one message and waits for its turn to end; answers the reply's last event.
async function turn(instance, id, message, mode) {
  const after = (await events(instance, id)).at(-1)?.cursor ?? 0;
  assert.equal((await call(instance, `/chat/${id}/prompt`, 'POST', { text: message, ...(mode && { mode }) })).status, 202);
  await until(instance, (event) => event.conversation === id && event.type === 'turn-end', after);
  return (await events(instance, id)).findLast((event) => event.data?.sessionUpdate === 'agent_message_chunk');
}
async function chat(t, extra, agy) { // agy: the version of an Antigravity stand-in, which forks at a reply's step
  const instance = await boot(t);
  fs.mkdirSync(path.join(instance.workspace, 'forks'));
  for (const flag of extra ?? []) fs.writeFileSync(path.join(instance.workspace, 'forks', flag), '');
  if (agy) fs.writeFileSync(path.join(instance.workspace, 'forks/steps'), agy);
  const id = (await call(instance, '/chat', 'POST', { provider: agy ? 'agy' : 'claude', title: 'Plans' })).body.conversation;
  return { instance, id, first: await turn(instance, id, 'plum'), second: await turn(instance, id, 'kite') };
}
// Every prompt the stand-in got from here on, as one string each.
const prompts = (instance) => {
  const file = path.join(instance.workspace, 'prompts.log');
  fs.writeFileSync(path.join(instance.workspace, 'log-prompts'), '');
  return () => (fs.existsSync(file) ? fs.readFileSync(file, 'utf8').trim().split('\n') : []);
};
// The fork's first message reaches an agent with no session of the original: its prompt holds the history up to the picked
// reply, nothing after it, and P9's words for what it is; the chat says so too (late: only once the agent had refused).
async function fromHistory(instance, fork, sent, { has, not, late }) {
  assert.equal((await events(instance, fork)).find((e) => e.type === 'forked').data.history, late ? undefined : true, 'the line where the fork begins');
  assert.equal(text(await turn(instance, fork, 'recall')), 'recall:', 'a session of its own');
  const prompt = sent().at(-1), all = await events(instance, fork);
  assert.match(prompt, /this chat is a fork of another chat, and you start it with no memory of that one/);
  for (const word of has) assert.ok(prompt.includes(word), word + ' is not in what the agent got: ' + prompt);
  for (const word of not) assert.ok(!prompt.includes(word), word + ' is from after the picked reply: ' + prompt);
  assert.deepEqual(all.filter((e) => e.type === 'from-history').map((e) => !!e.data.late), [!!late]);
  assert.ok(!all.some((e) => e.type === 'error'), 'an error in the new chat');
  assert.equal(text(await turn(instance, fork, 'recall')), 'recall:recall', 'the next message goes on in that session');
  assert.ok(!sent().at(-1).includes('with no memory'), 'the history was sent twice');
}
const spent = async (instance) => { const { totals, samples } = (await call(instance, '/usage')).body; return { totals, samples }; };

test('fork at an earlier reply: the new chat shows the history up to it, its agent holds only that, and the original is untouched', { timeout: 180000 }, async (t) => {
  const { instance, id, first } = await chat(t);
  fs.mkdirSync(path.join(instance.workspace, 'side'));
  assert.equal((await call(instance, `/chat/${id}/repo`, 'POST', { folder: 'side' })).status, 200);
  const before = await events(instance, id), usage = await spent(instance);
  assert.equal((await call(instance, '/chat')).body.conversations.find((c) => c.id === id).forks, 'any', 'the list says the chat can be forked: a long chat\'s page no longer holds the event that did');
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

test('a fork keeps the outside repository identity and refuses a replacement folder', { timeout: 120000 }, async (t) => {
  const { instance, id, first } = await chat(t);
  const repo = fs.realpathSync.native(fs.mkdtempSync(path.join(instance.directory, 'outside-repo-')));
  const init = () => execFileSync('git', ['init', '-q', '-b', 'main', repo]);
  init();
  const chosen = { path: repo, chat: id, use: 'repo' };
  const checked = await call(instance, '/chat-folder', 'POST', { ...chosen, check: true });
  assert.equal(checked.status, 200, checked.text);
  const approved = await call(instance, '/chat-folder', 'POST', { ...chosen, token: checked.body.token });
  assert.equal(approved.status, 200, approved.text);
  assert.equal((await call(instance, `/chat/${id}/repo`, 'POST', { folder: repo })).status, 200);
  const fork = await call(instance, `/chat/${id}/fork`, 'POST', { at: first.cursor });
  assert.equal(fork.status, 201, fork.text);
  const git = `/chat/${fork.body.conversation}/git`;
  assert.equal((await call(instance, git)).status, 200);
  fs.renameSync(repo, repo + '-previous');
  init();
  const replaced = await call(instance, git);
  assert.deepEqual([replaced.status, replaced.body.error], [409, 'folder-unavailable']);
  const db = new DatabaseSync(ledgerPath(instance), { readOnly: true });
  try {
    const approval = (chat) => db.prepare('SELECT value FROM prefs WHERE key = ?').get('outside-repo:' + chat)?.value;
    const original = approval(id);
    assert.ok(original);
    assert.equal(approval(fork.body.conversation), original);
    assert.equal((await call(instance, `/chat/${fork.body.conversation}/delete`, 'POST', {})).status, 200);
    assert.equal(approval(fork.body.conversation), undefined);
    assert.equal(approval(id), original);
  } finally { db.close(); }
});

// Three chats are made from a chat: its fork, the hidden copy that answers for it while it works, and a front chat's back lane.
test('a chat in a project whose files P9 keeps: its fork, its hidden copy and a front chat\'s back lane start in that project\'s files', { timeout: 180000 }, async (t) => {
  const instance = await start(t);
  const project = (await call(instance, '/projects', 'POST', { name: 'Notes', work: { kind: 'p9' } })).body.project.id;
  const files = path.join(path.dirname(instance.workspace), '.local/state/p9-foundation/projects', project, 'files');
  const both = [instance.workspace, files]; // the stand-in's process may run in either
  for (const dir of both) fs.mkdirSync(path.join(dir, 'forks')); // it can fork a session
  const front = await agent(t, instance, { project, front: true, title: 'Front' });
  const id = (await call(instance, '/chat', 'POST', { provider: 'claude', project, title: 'Plans' })).body.conversation;
  const reply = await turn(instance, id, 'cwd');
  assert.equal(text(reply), 'cwd:new:' + files);

  const made = await call(instance, `/chat/${id}/fork`, 'POST', { at: reply.cursor });
  assert.equal(made.status, 201, JSON.stringify(made.body));
  const fork = made.body.conversation, row = (await call(instance, '/chat')).body.conversations.find((c) => c.id === fork);
  assert.deepEqual([row.project, row.folder], [project, ':project-files']);
  assert.equal(text(await turn(instance, fork, 'cwd')).replace(/^cwd:\w+:/, ''), files, 'the fork starts in the same files');
  assert.equal(text(await turn(instance, fork, 'recall')), 'recall:cwd,cwd', 'and its agent has the original\'s session');

  // Only P9 itself hands that folder on: not a window, also when it names the chat it goes on from.
  assert.equal((await call(instance, '/chat', 'POST', { provider: 'claude', project, folder: ':project-files', replaces: id })).status, 400);

  // The front chat asks the chat while it works: only a copy can answer before the turn ends.
  assert.equal((await call(instance, `/chat/${id}/askable`, 'POST', { on: true })).body.on, true);
  const after = reply.cursor;
  assert.equal((await call(instance, `/chat/${id}/prompt`, 'POST', { text: 'gate' })).status, 202);
  await until(instance, (e) => e.conversation === id && text(e) === 'gating', after);
  const asked = front.tool('ask_chat', { chat: id, text: 'cwd' });
  const got = await Promise.race([asked, pause(20000).then(() => 'no answer while the chat works')]);
  for (const dir of both) fs.writeFileSync(path.join(dir, 'go'), '');
  await asked;
  assert.match(got.reply ?? JSON.stringify(got), /^cwd:/);
  assert.equal(got.reply.replace(/^cwd:\w+:/, ''), files, 'the copy works in the same files');

  // A worker's end goes to the front chat's back lane.
  const worker = await front.tool('open_chat', { text: 'hello', title: 'W1' });
  assert.ok(worker.chat, JSON.stringify(worker));
  const told = (await until(instance, (e) => e.conversation === front.conversation && ['lane', 'note'].includes(e.type), front.cursor)).hit;
  assert.equal(told.type, 'lane', 'the back lane could not be made: ' + JSON.stringify(told.data));
  const db = new DatabaseSync(ledgerPath(instance), { readOnly: true });
  try { assert.deepEqual({ ...db.prepare('SELECT folder, project FROM conversations WHERE id = ?').get(told.data.lane) }, { folder: ':project-files', project }); } finally { db.close(); }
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
  assert.equal((await events(instance, id)).find((e) => e.type === 'connected').data.fork, 'any');
  const after = (await events(instance, id)).at(-1).cursor;
  assert.equal((await call(instance, `/chat/${id}/prompt`, 'POST', { text: 'slow' })).status, 202);
  await until(instance, (event) => event.conversation === id && event.type === 'user', after);
  const busy = (await call(instance, `/chat/${id}/fork`, 'POST', { at: first.cursor })).body.conversation;
  assert.deepEqual((await events(instance, busy)).find((e) => e.type === 'forked').data, { from: id, title: 'Plans', working: true });
  await call(instance, `/chat/${id}/cancel`, 'POST', {});
  await until(instance, (event) => event.conversation === id && event.type === 'turn-end', after);
});

test('fork where the agent cannot: it does not fork, or gave no point there: the new chat starts from the history up to the reply, and its line says so', { timeout: 180000 }, async (t) => {
  for (const flag of ['none', 'no-points']) {
    const { instance, id, first, second } = await chat(t, [flag]), sent = prompts(instance);
    const made = await call(instance, `/chat/${id}/fork`, 'POST', { at: first.cursor });
    assert.equal(made.status, 201, flag + ': ' + JSON.stringify(made.body));
    await fromHistory(instance, made.body.conversation, sent, { has: ['plum'], not: ['kite'] });
    const newest = (await call(instance, `/chat/${id}/fork`, 'POST', { at: second.cursor })).body.conversation;
    if (flag === 'none') await fromHistory(instance, newest, sent, { has: ['plum', 'kite'], not: [] });
    else assert.equal(text(await turn(instance, newest, 'recall')), 'recall:plum,kite', 'the newest reply is still a real fork');
    assert.equal(text(await turn(instance, id, 'recall')), 'recall:plum,kite', 'the original goes on in its own session');
  }
});

test('fork the agent refuses at its first message: the new chat starts from the history, and says so there; signed out, it tries the real fork again', { timeout: 180000 }, async (t) => {
  const { instance, id, first, second } = await chat(t), sent = prompts(instance), flag = (name) => path.join(instance.workspace, name);
  const fork = async (at) => (await call(instance, `/chat/${id}/fork`, 'POST', { at })).body.conversation;
  const signedOut = await fork(first.cursor), after = (await events(instance, signedOut)).at(-1).cursor;
  fs.writeFileSync(flag('signed-out'), '');
  await call(instance, `/chat/${signedOut}/prompt`, 'POST', { text: 'recall' });
  const { hit } = await until(instance, (event) => event.conversation === signedOut && event.type === 'error', after);
  assert.match(hit.data.message, /^The fork was not made/);
  fs.rmSync(flag('signed-out'));
  assert.equal(text(await turn(instance, signedOut, 'recall')), 'recall:plum', 'nothing was faked meanwhile');
  assert.ok(!(await events(instance, signedOut)).some((e) => e.type === 'from-history'));

  const refused = await fork(first.cursor);
  fs.writeFileSync(flag('forks/refuse'), '');
  await fromHistory(instance, refused, sent, { has: ['plum'], not: ['kite'], late: true });
  fs.rmSync(flag('forks/refuse'));
  // The agent's own title does not replace the fork's name.
  await turn(instance, refused, 'title Plans');
  assert.equal((await call(instance, '/chat')).body.conversations.find((c) => c.id === refused).title, 'Fork of Plans');
  // Not a reply, or no request at all: refused with no new chat.
  const count = async () => (await call(instance, '/chat')).body.conversations.length, chats = await count();
  assert.equal((await call(instance, `/chat/${id}/fork`, 'POST', { at: second.cursor + 1000 })).body.error, 'fork-unavailable', 'not a reply');
  assert.equal((await call(instance, `/chat/${id}/fork`, 'POST', { at: 'x' })).status, 400);
  assert.equal(await count(), chats);
});

test('fork at the newest reply with no point, and the original went on before the fork started: not cut at its new end, but started from the history', { timeout: 180000 }, async (t) => {
  const { instance, id, second } = await chat(t, ['no-points']), sent = prompts(instance);
  const late = (await call(instance, `/chat/${id}/fork`, 'POST', { at: second.cursor })).body.conversation;
  // As an older P9 left one: nothing kept but where to cut.
  const older = (await call(instance, `/chat/${id}/fork`, 'POST', { at: second.cursor })).body.conversation;
  const db = new DatabaseSync(ledgerPath(instance), { timeout: 5000 });
  t.after(() => db.close());
  db.prepare("UPDATE prefs SET value = json_remove(value, '$.text', '$.since') WHERE key = ?").run('fork:' + older);
  await turn(instance, id, 'pear');
  for (const fork of [late, older]) await fromHistory(instance, fork, sent, { has: ['plum', 'kite'], not: ['pear'], late: true });
});

test('fork and switch: a reply from before a switch starts from the history on the agent the chat has now, one after it forks, and a fork switched before its first message starts on the new agent with the history', { timeout: 180000 }, async (t) => {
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
  // Before the new agent's first start: the fork keeps nothing of the old agent's model.
  const early2 = (await call(instance, `/chat/${id}/fork`, 'POST', { at: first.cursor })).body.conversation;
  assert.equal((await events(instance, early2)).filter((e) => e.type === 'config').length, 0, 'no model of the agent the chat left');
  const third = await turn(instance, id, 'pear');
  for (const [reply, has, not] of [[first, ['plum'], ['kite', 'pear']], [second, ['plum', 'kite'], ['pear']]]) {
    const old = (await call(instance, `/chat/${id}/fork`, 'POST', { at: reply.cursor })).body.conversation;
    assert.equal((await events(instance, old)).find((e) => e.data.sessionUpdate === 'agent_message_chunk').data._meta['p9/by'], 'claude', 'the copied replies are the first agent\'s');
    await fromHistory(instance, old, prompts(instance), { has: [...has, 'Historical Claude'], not });
    assert.equal((await call(instance, '/chat')).body.conversations.find((c) => c.id === old).provider, 'codex');
  }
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
  assert.equal(ledger.copy('a', 'b', end, 'claude'), 3);
  const of = (id, where = '1') => ledger.db.prepare(`SELECT type, data FROM events WHERE conversation = ? AND ${where} ORDER BY cursor`).all(id).map((row) => [row.type, JSON.parse(row.data)]);
  assert.deepEqual(of('b'), [['user', { text: 'the "p9/fork":true marker, typed by a person', _meta: { 'p9/fork': true } }],
    ['update', { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'hi' }, _meta: { kept: 1, 'p9/by': 'claude', 'p9/fork': true } }],
    ['turn-end', { stopReason: 'end_turn', _meta: { 'p9/fork': true } }]]);
  // Each copied reply names the agent that wrote it, across two switches and in a fork of a fork.
  const says = (text) => ledger.append('m', 'update', { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text } });
  says('one'); ledger.append('m', 'switched', { from: 'claude', to: 'codex' }); says('two'); ledger.append('m', 'switched', { from: 'codex', to: 'agy' });
  ledger.copy('m', 'n', says('three'), 'agy'); ledger.copy('n', 'o', Number.MAX_SAFE_INTEGER, 'claude');
  for (const id of ['n', 'o']) assert.deepEqual(of(id).map(([, d]) => [d.content.text, d._meta['p9/by']]), [['one', 'claude'], ['two', 'codex'], ['three', 'agy']]);
  assert.equal(of('b', NOT_COPIED).length, 0, 'no copy is counted');
  assert.equal(of('a', NOT_COPIED).length, 8, 'and every event of the original still is, a typed marker included');
});

test('fork in a chat last started by an older P9, which kept no word on Fork: offered before the agent starts again', { timeout: 180000 }, async (t) => {
  const { instance, id, second } = await chat(t, ['no-points']);
  const row = async (of) => (await call(instance, '/chat')).body.conversations.find((c) => c.id === of);
  const db = new DatabaseSync(ledgerPath(instance), { timeout: 5000 });
  t.after(() => db.close());
  const older = (of) => {
    db.prepare('DELETE FROM prefs WHERE key = ?').run('forks:' + of);
    db.prepare("UPDATE events SET data = json_remove(data, '$.fork') WHERE conversation = ? AND type IN ('connected', 'resumed')").run(of);
  };
  older(id);
  assert.equal((await row(id)).forks, 'any', 'offered with no start since');
  assert.equal((await row(id)).started, undefined, 'the list says no more than it did');
  const made = await call(instance, `/chat/${id}/fork`, 'POST', { at: second.cursor });
  assert.equal(made.status, 201, JSON.stringify(made.body));
  assert.equal(text(await turn(instance, made.body.conversation, 'recall')), 'recall:plum,kite');
});

// Every fork the stand-in was asked for from here on: the step it was to cut at, or null for the whole session.
const asked = (instance) => { const file = path.join(instance.workspace, 'forks/asked');
  return () => (fs.existsSync(file) ? fs.readFileSync(file, 'utf8').trim().split('\n').map((line) => JSON.parse(line)._meta?.jetbrains?.air?.fork?.messageId ?? null) : []); };
const forkAt = async (instance, id, at) => { const made = await call(instance, `/chat/${id}/fork`, 'POST', { at }); assert.equal(made.status, 201, JSON.stringify(made.body)); return made.body.conversation; };

test('Antigravity forks at the step of an older reply; a step it refuses, a copied reply and a reply its turn went on from with a tool call start from the history', { timeout: 180000 }, async (t) => {
  const { instance, id, first } = await chat(t, [], '1.6.4'), sent = prompts(instance), forks = asked(instance);
  const fork = await forkAt(instance, id, first.cursor);
  assert.equal(text(await turn(instance, fork, 'recall')), 'recall:plum', 'its agent holds the turn of the reply and nothing after it');
  assert.deepEqual(forks(), ['step-1']);
  assert.ok(!(await events(instance, fork)).some((e) => e.type === 'from-history' || e.type === 'error'));
  assert.equal(text(await turn(instance, id, 'recall')), 'recall:plum,kite', 'the original goes on in its own session');

  // The fork's own session numbers its steps itself: the ids copied with the history are not its own.
  const copied = (await events(instance, fork)).find((e) => e.data?.sessionUpdate === 'agent_message_chunk');
  assert.equal(copied.data.messageId, 'step-1');
  await fromHistory(instance, await forkAt(instance, fork, copied.cursor), sent, { has: ['plum'], not: ['recall:plum'] });

  // The words before a tool call: the agent would keep the tool call and all after it.
  await turn(instance, id, 'stream 2');
  const before = (await events(instance, id)).find((e, i, all) => e.data?.sessionUpdate === 'agent_message_chunk' && all.slice(i + 1).find((x) => x.type !== 'update' || x.data.sessionUpdate !== 'tool_call_update')?.data?.sessionUpdate === 'tool_call');
  assert.ok(before, 'no reply with a tool call after it');
  await fromHistory(instance, await forkAt(instance, id, before.cursor), sent, { has: ['plum', 'kite', 'stream 2'], not: [] });
  assert.deepEqual(forks(), ['step-1'], 'neither was asked of the agent');

  const refused = await forkAt(instance, id, first.cursor), db = new DatabaseSync(ledgerPath(instance), { timeout: 5000 });
  t.after(() => db.close());
  db.prepare("UPDATE prefs SET value = json_set(value, '$.step', 'step-99') WHERE key = ?").run('fork:' + refused);
  await fromHistory(instance, refused, sent, { has: ['plum'], not: ['kite'], late: true });
  assert.deepEqual(forks(), ['step-1', 'step-99']);
});

test('Antigravity, a steered turn: the fork is cut at the step of the reply to the steer', { timeout: 180000 }, async (t) => {
  const { instance, id } = await chat(t, [], '1.6.4'), forks = asked(instance), after = (await events(instance, id)).at(-1).cursor;
  assert.equal((await call(instance, `/chat/${id}/prompt`, 'POST', { text: 'tools 1' })).status, 202);
  const { cursor } = await until(instance, (event) => event.conversation === id && event.data?.sessionUpdate === 'tool_call', after);
  assert.equal((await call(instance, `/chat/${id}/prompt`, 'POST', { text: 'pear', when: 'steer' })).status, 202);
  await until(instance, (event) => event.conversation === id && event.type === 'turn-end', cursor);
  const reply = (await events(instance, id)).findLast((e) => e.data?.sessionUpdate === 'agent_message_chunk');
  assert.match(text(reply), /got:pear/);
  await turn(instance, id, 'fig');
  assert.equal(text(await turn(instance, await forkAt(instance, id, reply.cursor), 'recall')), 'recall:plum,kite,tools 1,pear');
  assert.deepEqual(forks(), ['step-7']);
});

test('Antigravity, the original at work or waiting for an answer: its session is not forked, the new chat starts from the history; at rest again it forks', { timeout: 180000 }, async (t) => {
  const { instance, id, first } = await chat(t, [], '1.6.4'), sent = prompts(instance), forks = asked(instance), after = (await events(instance, id)).at(-1).cursor;
  assert.equal((await call(instance, `/chat/${id}/prompt`, 'POST', { text: 'ask' })).status, 202);
  const { hit, cursor } = await until(instance, (event) => event.conversation === id && event.type === 'question', after);
  const early = await forkAt(instance, id, first.cursor), later = await forkAt(instance, id, first.cursor);
  await fromHistory(instance, early, sent, { has: ['plum'], not: ['kite'], late: true });
  assert.deepEqual(forks(), [], 'a fork now would cancel the running step of the original');
  assert.equal((await call(instance, `/chat/${id}/answer`, 'POST', { request: hit.data.request, answer: { action: 'accept', content: { colour: 'red' } } })).status, 200);
  await until(instance, (event) => event.conversation === id && event.type === 'turn-end', cursor);
  assert.match(text((await events(instance, id)).findLast((e) => e.data?.sessionUpdate === 'agent_message_chunk')), /^ask:.*red/, 'the original went on');
  assert.equal(text(await turn(instance, later, 'recall')), 'recall:plum');
  assert.deepEqual(forks(), ['step-1']);
});

test('an Antigravity that forks only whole sessions, or names no version: an older reply starts from the history, the newest one forks', { timeout: 180000 }, async (t) => {
  for (const version of ['1.5.23', 'next']) {
    const { instance, id, first, second } = await chat(t, [], version), sent = prompts(instance), forks = asked(instance);
    await fromHistory(instance, await forkAt(instance, id, first.cursor), sent, { has: ['plum'], not: ['kite'], late: true });
    assert.deepEqual(forks(), [], version);
    assert.equal(text(await turn(instance, await forkAt(instance, id, second.cursor), 'recall')), 'recall:plum,kite', version);
    assert.deepEqual(forks(), [null], 'the whole session, with no step named');
  }
});

test('Antigravity, a reply that its turn or the agent by itself went on from, and an original with a background task: no fork is asked for, the new chat starts from the history', { timeout: 180000 }, async (t) => {
  const { instance, id, first } = await chat(t, [], '1.6.4'), sent = prompts(instance), forks = asked(instance);
  const said = async (words, after) => (await until(instance, (event) => event.conversation === id && event.data?.sessionUpdate === 'agent_message_chunk' && text(event) === words, after)).hit;
  const send = async (words, more) => assert.equal((await call(instance, `/chat/${id}/prompt`, 'POST', { text: words, ...more })).status, 202);
  let after = (await events(instance, id)).at(-1).cursor;
  // The agent answers again by itself after its turn.
  await turn(instance, id, 'later');
  const woke = await said('started', after);
  await said('done', after);
  await fromHistory(instance, await forkAt(instance, id, woke.cursor), sent, { has: ['kite', 'started'], not: ['done'] });

  // Words before a steer: the agent keeps the whole turn, the steer too.
  after = (await events(instance, id)).at(-1).cursor;
  await send('slow');
  const before = await said('working', after);
  await send('pear', { when: 'steer' });
  const { cursor } = await until(instance, (event) => event.conversation === id && event.type === 'user' && event.data.steered, after);
  assert.equal((await call(instance, `/chat/${id}/cancel`, 'POST')).status, 200);
  await until(instance, (event) => event.conversation === id && event.type === 'turn-end', cursor);
  await fromHistory(instance, await forkAt(instance, id, before.cursor), sent, { has: ['started', 'working'], not: ['pear'] });

  // The turn has ended, its background task runs on.
  await turn(instance, id, 'bg-hold');
  const early = await forkAt(instance, id, first.cursor), later = await forkAt(instance, id, first.cursor);
  await fromHistory(instance, early, sent, { has: ['plum'], not: ['kite'], late: true });
  assert.deepEqual(forks(), [], 'none was asked of the agent');
  await turn(instance, id, 'bg-release');
  assert.equal(text(await turn(instance, later, 'recall')), 'recall:plum');
  assert.deepEqual(forks(), ['step-1']);
});
