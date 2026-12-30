import test, { describe } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { daemon, http, authenticated, ledgerPath, root } from './helpers.mjs';
import { Client } from '../node_modules/.pnpm/node_modules/@modelcontextprotocol/sdk/dist/esm/client/index.js';
import { StdioClientTransport } from '../node_modules/.pnpm/node_modules/@modelcontextprotocol/sdk/dist/esm/client/stdio.js';

// O139: a worker that compacts just after its turn ends tells its parent it is compacting, not that it ended; the end
// line comes when the unprompted run after the compaction ends (a higher cost), or after 60 s of quiet (a compaction that failed).
const fake = path.join(root, 'test/fake-acp-agent.mjs');
const call = (instance, route, method = 'GET', body) => http({ socketPath: instance.credentials.socketPath, route, method,
  headers: { ...authenticated(instance.credentials), ...(body === undefined ? {} : { 'content-type': 'application/json' }) }, body: body === undefined ? undefined : JSON.stringify(body) })
  .then((result) => ({ ...result, body: result.text ? JSON.parse(result.text) : null }));
const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const events = async (instance, id) => (await call(instance, '/chat/events?after=0&only=' + id)).body.events;
// What P9 told the parent, in order: its notes and the lines it sent as P9.
const told = async (instance, id) => (await events(instance, id)).filter((e) => (e.type === 'note' || e.type === 'user') && e.data.from === 'p9').map((e) => e.data.text);
async function until(check, ms) {
  for (const end = Date.now() + ms; Date.now() < end; await pause(250)) { const got = await check(); if (got) return got; }
  throw new Error('timeout');
}

// A lead chat and its P9 tools.
async function start(t, env, project) {
  const instance = await daemon(t, undefined, false, async ({ workspace }) => { fs.writeFileSync(path.join(workspace, 'profile.log'), ''); return { args: ['--acp-override', fake], env }; });
  await call(instance, '/delegation', 'POST', { start: 'agent' });
  const at = project && { project: (await call(instance, '/projects', 'POST', { name: 'Fresh', work: { kind: 'new', parent: '', name: 'fresh' } })).body.project.id };
  const { id: lead, tool } = await agent(t, instance, at);
  return { instance, lead, tool, at };
}

// A chat and its P9 tools.
async function agent(t, instance, at) {
  const { body: { conversation: id } } = await call(instance, '/chat', 'POST', { provider: 'claude', ...at });
  await call(instance, `/chat/${id}/prompt`, 'POST', { text: 'mcp', mode: 'Auto' });
  const mcp = await until(async () => (await events(instance, id)).find((e) => e.data?.content?.text?.startsWith('mcp:')), 30000);
  const [entry] = JSON.parse(mcp.data.content.text.slice(4));
  const client = new Client({ name: 'p9-test', version: '1' });
  await client.connect(new StdioClientTransport({ command: entry.command, args: entry.args, env: Object.fromEntries(entry.env.map(({ name, value }) => [name, value])) }));
  t.after(() => client.close());
  const tool = async (name, args = {}) => JSON.parse((await client.callTool({ name, arguments: args })).content[0].text);
  return { id, tool };
}

// Each test has its own daemon and mostly waits on it, so several run side by side.
describe('compactions', { concurrency: 4 }, () => {
test('O139: a worker compacting after its turn tells its parent it will continue; the end line comes when it stops', { timeout: 240000 }, async (t) => {
  const { instance, lead, tool } = await start(t);

  // Compacts 0.5 s after its turn, works on for 6 s, then stops.
  const made = await tool('open_chat', { text: 'compactgo', title: 'Kid' });
  const compactingLine = '[p9] Kid is compacting and will continue.';
  await until(async () => (await told(instance, lead)).includes(compactingLine), 20000);
  assert.deepEqual(await told(instance, lead), [compactingLine], 'the end line went before the compaction run ended');
  const listed = (await tool('list_chats')).chats.find((c) => c.id === made.chat);
  assert.deepEqual([listed.state, listed.compacting], ['working', true], 'list_chats: ' + JSON.stringify(listed));
  const waited = await tool('wait_chat', { chat: made.chat, timeoutMs: 0 });
  assert.deepEqual([waited.state, waited.ended, waited.compacting], ['working', false, true], 'wait_chat: ' + JSON.stringify(waited));
  const ended = await until(async () => (await told(instance, lead)).find((text) => text.startsWith('[p9] Kid ended its turn')), 30000);
  assert.equal(ended, '[p9] Kid ended its turn: working after the compaction, then done');
  assert.deepEqual(await told(instance, lead), [compactingLine, ended], 'one compacting note, then one end line');
  assert.equal((await tool('wait_chat', { chat: made.chat, timeoutMs: 0 })).state, 'idle');
  assert.equal((await tool('list_chats')).chats.find((c) => c.id === made.chat).compacting, undefined);

  // No compaction: one end line after the hold, no compacting note.
  await tool('send_chat', { chat: made.chat, text: 'late' });
  await until(async () => (await told(instance, lead)).includes('[p9] Kid ended its turn: late reply'), 30000);
  assert.equal((await told(instance, lead)).filter((text) => text === compactingLine).length, 1);
  // FIX1: two ends inside the 3 s hold leave one end line, the later one's. A compaction run that ends inside it: no
  // compacting note, one end line. A second turn prompted and ended inside it: only its own line.
  const ends = async () => (await told(instance, lead)).filter((text) => text.startsWith('[p9] Kid ended its turn'));
  let had = (await ends()).length;
  await tool('send_chat', { chat: made.chat, text: 'compactquick' });
  await until(async () => (await ends()).length > had, 20000);
  await pause(5000);
  assert.deepEqual((await ends()).slice(had), ['[p9] Kid ended its turn: working after the compaction, then done'], 'a quick compaction run: one end line');
  assert.equal((await told(instance, lead)).filter((text) => text === compactingLine).length, 1, 'a quick compaction run sent a compacting note');
  had = (await ends()).length;
  await tool('send_chat', { chat: made.chat, text: 'first' });
  await until(async () => (await tool('list_chats')).chats.find((c) => c.id === made.chat).state === 'idle' && (await events(instance, made.chat)).some((e) => e.data?.content?.text === 'echo:first'), 10000);
  const sentAt = Date.now();
  await tool('send_chat', { chat: made.chat, text: 'second' });
  await until(async () => (await ends()).length > had, 20000);
  await pause(5000);
  assert.ok(Date.now() - sentAt < 30000);
  assert.deepEqual((await ends()).slice(had), ['[p9] Kid ended its turn: echo:second'], 'two turns ended inside the hold: one line, the second\'s');
  console.log('PASS O139: compacting note, then the end line at the run\'s end; plain end unchanged; two ends inside the hold sent one line');
});

test('O139: a compaction that failed: the end line comes after 60 s of quiet, and the next turn ends as usual', { timeout: 240000 }, async (t) => {
  const { instance, lead, tool } = await start(t);
  const made = await tool('open_chat', { text: 'compactgo', title: 'Kid' });
  const compactingLine = '[p9] Kid is compacting and will continue.';
  await until(async () => (await told(instance, lead)).some((text) => text.startsWith('[p9] Kid ended its turn')), 50000);

  // A compaction that failed: no more updates come, so after 60 s of quiet the end line goes.
  await tool('send_chat', { chat: made.chat, text: 'compactstop' });
  await until(async () => (await told(instance, lead)).filter((text) => text === compactingLine).length === 2, 20000);
  const before = Date.now();
  await pause(20000);
  assert.equal((await told(instance, lead)).filter((text) => text.startsWith('[p9] Kid ended its turn')).length, 1, 'the end line went while it was still compacting');
  await until(async () => (await told(instance, lead)).filter((text) => text.startsWith('[p9] Kid ended its turn')).length === 2, 70000);
  assert.ok(Date.now() - before >= 30000, 'the quiet end came too soon');
  assert.equal((await tool('wait_chat', { chat: made.chat, timeoutMs: 0 })).state, 'idle');

  // No compaction: one end line after the hold, no compacting note.
  await tool('send_chat', { chat: made.chat, text: 'late' });
  await until(async () => (await told(instance, lead)).includes('[p9] Kid ended its turn: late reply'), 30000);
  assert.equal((await told(instance, lead)).filter((text) => text === compactingLine).length, 2);
});

test('a message that arrives during a compaction: no empty end line, the work after it gives the one end line', { timeout: 120000 }, async (t) => {
  const { instance, lead, tool } = await start(t, { P9_UNPROMPTED_QUIET_MS: '4000' });
  const { chat } = await tool('open_chat', { text: 'compactheld', title: 'Kid' });
  const turnEnds = async () => (await events(instance, chat)).filter((e) => e.type === 'turn-end').length;
  const compacts = async () => (await events(instance, chat)).filter((e) => e.data?.title === 'Compact conversation' && e.data.sessionUpdate === 'tool_call').length;
  await until(compacts, 20000);
  await tool('send_chat', { chat, text: 'go on' });
  await until(async () => await turnEnds() === 2, 20000);
  const waited = await tool('wait_chat', { chat, timeoutMs: 0 });
  assert.deepEqual([waited.state, waited.ended], ['working', false], 'wait_chat ended on the empty turn: ' + JSON.stringify(waited));
  await until(async () => (await told(instance, lead)).length, 30000);
  await pause(4000);
  assert.deepEqual(await told(instance, lead), ['[p9] Kid ended its turn: did what came during the compaction']);
  assert.equal((await tool('wait_chat', { chat, timeoutMs: 0 })).state, 'idle');

  // No work comes after it: the chat still ends, once it has been quiet.
  const had = await turnEnds();
  await tool('send_chat', { chat, text: 'compactheld' });
  await until(async () => await compacts() === 2, 20000);
  await tool('send_chat', { chat, text: 'nothing after' });
  await until(async () => await turnEnds() === had + 3, 30000).catch(async () => assert.fail('no end after the quiet time: ' + JSON.stringify((await events(instance, chat)).slice(-14).map((e) => [e.at, e.type, e.data?.sessionUpdate ?? e.data?.stopReason ?? e.data?.text, e.data?.status, e.data?.unprompted]))));
  assert.equal((await tool('wait_chat', { chat, timeoutMs: 0 })).state, 'idle');
  await until(async () => (await told(instance, lead)).length > 1, 20000);
});

// A worker whose message came during its compaction, once that message's own empty end has passed.
async function resuming(t, text) {
  const { instance, lead, tool, at } = await start(t, { P9_UNPROMPTED_QUIET_MS: '4000' }, true);
  const beside = await agent(t, instance, at);
  const { chat } = await tool('open_chat', { text: 'compactheld', title: 'Kid' });
  assert.equal((await call(instance, `/chat/${chat}/askable`, 'POST', { on: true })).status, 200);
  await until(async () => (await events(instance, chat)).some((e) => e.data?.title === 'Compact conversation'), 20000);
  await tool('send_chat', { chat, text });
  await until(async () => (await events(instance, chat)).filter((e) => e.type === 'turn-end').length === 2, 20000);
  return { instance, lead, beside, chat };
}

test('a question during the work after a compaction: it is answered, and the work still gives its one end line', { timeout: 120000 }, async (t) => {
  const { instance, lead, beside, chat } = await resuming(t, 'go on');
  const got = await beside.tool('ask_chat', { chat, text: 'which one' });
  assert.match(String(got.reply), /which one/, JSON.stringify(got));
  assert.ok(!(await events(instance, chat)).some((e) => e.type === 'user' && e.data.ask), 'the question cut into the work');
  await until(async () => (await told(instance, lead)).length, 30000);
  await pause(4000);
  assert.deepEqual(await told(instance, lead), ['[p9] Kid ended its turn: did what came during the compaction']);
});

test('an agent that dies in the work after a compaction: its lead is told', { timeout: 120000 }, async (t) => {
  const { instance, lead } = await resuming(t, 'dies after');
  await until(async () => (await told(instance, lead)).length, 20000);
  const lines = await told(instance, lead);
  assert.equal(lines.length, 1, JSON.stringify(lines));
  assert.match(lines[0], /^\[p9\] Kid (failed|stopped)/);
});

test('a Stop in the work after a compaction: the hidden copy that answered a question goes with it', { timeout: 120000 }, async (t) => {
  const { instance, beside, chat } = await resuming(t, 'go on');
  const copies = () => { const db = new DatabaseSync(ledgerPath(instance), { readOnly: true }); try { return db.prepare("SELECT count(*) AS n FROM prefs WHERE key LIKE 'copyof:%'").get().n; } finally { db.close(); } };
  assert.match(String((await beside.tool('ask_chat', { chat, text: 'which one' })).reply), /which one/);
  assert.equal(copies(), 1, 'no copy answered');
  assert.equal((await call(instance, `/chat/${chat}/cancel`, 'POST', {})).status, 200);
  await until(() => copies() === 0, 3000).catch(() => assert.fail('the copy is still there after the Stop'));
});
});
