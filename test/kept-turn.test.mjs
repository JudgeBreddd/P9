// A turn an update left running in its agent, taken back by the next P9 (chat.mjs keepTurn, endKept): when it ends, and what
// goes on then. A scripted agent on a socket stands in for the holder (scripts/chat-holder.mjs) and what the last P9 wrote
// down is made here, so no user manager is needed; test/systemd/survive-update.mjs has the real ones.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { restart, ledgerPath, stopChild } from './helpers.mjs';
import { boot, call, events, pause, rows, until } from './delegate-helpers.mjs';

const kept = (name, fn) => test(name, { timeout: 90000, skip: process.platform !== 'linux' && 'an update keeps agents on Linux only' }, fn);
const QUIET = 1000, SILENT = 3000; // the wait after an error, and the one with nothing from the agent and no tool call open
const TURN = randomUUID();

// A chat with an open turn, and the P9 that takes it back. agent: what the scripted agent does; before(db, id): on the ledger
// in between. tools: the turn's open tool calls; pool: an agent of ACP 2 that holds several chats; silent: another silence limit.
async function takenBack(t, { prompts = ['hello'], before, tools = [], pool = false, silent = SILENT } = {}) {
  const first = await boot(t, { P9_ACP_VERSION: pool ? '2' : '1' });
  const id = (await call(first, '/chat', 'POST', { provider: 'claude' })).body.conversation;
  for (const text of prompts) {
    const sent = await call(first, `/chat/${id}/prompt`, 'POST', typeof text === 'string' ? { text } : text);
    assert.equal(sent.status, 202, sent.text);
    if (text === 'gate') await until(first, (e) => e.conversation === id && e.data?.content?.text === 'gating');
    else if (typeof text === 'string') await until(first, (e) => e.conversation === id && e.type === 'turn-end');
  }
  await stopChild(first.child);
  const file = fs.realpathSync(ledgerPath(first)), db = new DatabaseSync(file);
  db.prepare("DELETE FROM prefs WHERE key IN ('cut-by-shutdown', 'live-at-shutdown') OR key LIKE 'cut-by:%'").run();
  const { session } = db.prepare('SELECT session FROM conversations WHERE id = ?').get(id), { last } = db.prepare('SELECT max(cursor) AS last FROM events').get();
  before?.(db, id);
  db.close();

  // The runtime folder of a machine with a user manager, as far as P9 looks; short, as a socket's path has 107 bytes.
  const runtime = fs.mkdtempSync(path.join(process.env.XDG_RUNTIME_DIR && fs.existsSync(process.env.XDG_RUNTIME_DIR) ? process.env.XDG_RUNTIME_DIR : '/tmp', 'p9-k-'));
  t.after(() => fs.rmSync(runtime, { recursive: true, force: true }));
  const instance = createHash('sha256').update(path.dirname(file)).digest('hex').slice(0, 8), dir = path.join(runtime, 'p9-holders', instance);
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 }); fs.mkdirSync(path.join(runtime, 'systemd')); fs.writeFileSync(path.join(runtime, 'systemd', 'private'), '');
  const unit = `p9-chat-${instance}-${randomUUID()}`, asked = [];
  fs.writeFileSync(path.join(dir, 'held.json'), JSON.stringify([{ conversation: id, provider: 'claude', unit, turn: true, acp: pool ? 2 : 1, ...(pool && { pool: true }), sessionId: session,
    prompted: { turn: TURN, actionTier: 3, providerTier: 3, tools, since: last } }]));

  let socket;
  const send = (m) => socket.write(JSON.stringify({ jsonrpc: '2.0', ...m }) + '\n');
  const agent = { asked, send, session, slowClose: false, first: null,
    update: (update) => send({ method: 'session/update', params: { sessionId: session, update } }),
    say: (text) => agent.update({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text } }),
    // The answer to the last P9's prompt: an id below those of this connection.
    ends: (answer = { result: { stopReason: 'end_turn' } }) => (pool ? agent.update({ sessionUpdate: 'state_update', state: 'idle', stopReason: answer.result.stopReason }) : send({ id: 3, ...answer })) };
  const server = net.createServer((s) => {
    socket = s; let rest = '';
    s.on('error', () => {});
    s.on('data', (d) => { rest += d; for (let i; (i = rest.indexOf('\n')) >= 0;) { const m = JSON.parse(rest.slice(0, i)); rest = rest.slice(i + 1); asked.push(m);
      if (m.method === 'session/close' && agent.slowClose) continue; // never answered
      if (m.method === 'initialize') agent.first?.();
      if (m.method === 'initialize') send({ id: m.id, result: pool ? { protocolVersion: 2, info: { name: 'x', title: 'x', version: '0' }, capabilities: { session: { prompt: {} } } } : { protocolVersion: 1, agentCapabilities: {} } });
      else if (m.method && m.id !== undefined) send({ id: m.id, result: {} }); } });
  });
  await new Promise((resolve) => server.listen(path.join(dir, unit.slice(-36) + '.sock'), resolve));
  t.after(() => { socket?.destroy(); server.close(); });
  const start = async () => {
    const extra = { args: [...first.extra.args, ...(pool ? ['--acp-share', 'claude'] : [])], env: { ...first.extra.env, XDG_RUNTIME_DIR: runtime, INVOCATION_ID: 'test', P9_UNPROMPTED_QUIET_MS: String(QUIET), P9_UNPROMPTED_MARK_MS: String(silent / 3) } };
    const p9 = await restart(t, { ...first, extra }, 's2');
    const state = async () => (await rows(p9)).find((c) => c.id === id).state;
    for (let i = 0; !['turn', 'running'].includes(await state()); i += 1) { assert.ok(i < 100, 'not taken back: ' + await state()); await pause(50); }
    const seen = async () => (await events(p9, id)).filter((e) => e.cursor > last);
    return { p9, state, seen, ends: async () => (await seen()).filter((e) => e.type === 'turn-end').map((e) => e.data), over: (after = last) => until(p9, (e) => e.conversation === id && (e.type === 'turn-end' || (e.type === 'error' && e.data.ends)), after) };
  };
  return { id, agent, start };
}
const wordsIn = (seen) => seen.filter((e) => e.data?.sessionUpdate === 'agent_message_chunk').map((e) => e.data.content.text).join('');

kept('a kept turn is working till the agent ends it', async (t) => {
  const { agent, start } = await takenBack(t), { state, over, ends } = await start();
  assert.equal(await state(), 'turn');
  await pause(QUIET * 1.5);
  assert.equal(await state(), 'turn', 'over after the quiet time of a run nobody prompted');
  agent.say('done'); agent.ends();
  await over();
  assert.equal(await state(), 'running');
  assert.deepEqual((await ends()).map((e) => [e.stopReason, e.unprompted]), [['end_turn', undefined]]);
});

kept('a kept turn with nothing from its agent is over after the silence limit, and later with a tool call open', async (t) => {
  for (const [tools, least] of [[[], SILENT], [['open-1'], SILENT * 2]]) {
    const { start } = await takenBack(t, { tools }), { state, over } = await start(), from = Date.now();
    assert.equal(await state(), 'turn');
    await over();
    assert.ok(Date.now() - from > least - 1000, 'over after ' + (Date.now() - from) + ' ms');
    assert.equal(await state(), 'running');
  }
});

kept('an ask that opens in a kept turn, and its answer, start the silence limit again', async (t) => {
  const { id, agent, start } = await takenBack(t), { p9, state, seen } = await start();
  await pause(SILENT * 0.6);
  agent.send({ id: 'ask-1', method: 'session/request_permission', params: { sessionId: agent.session, toolCall: { toolCallId: 'c1', title: 'Look', kind: 'read' }, options: [{ optionId: 'yes', name: 'Yes', kind: 'allow_once' }] } });
  const { hit } = await until(p9, (e) => e.conversation === id && e.type === 'approval');
  await pause(SILENT * 0.8);
  assert.equal((await call(p9, `/chat/${id}/answer`, 'POST', { request: hit.data.request, answer: { optionId: 'yes' } })).status, 200);
  await pause(SILENT * 0.8);
  assert.equal(await state(), 'turn', 'over while the agent worked on the answer: ' + JSON.stringify((await seen()).map((e) => e.type)));
});

kept('an error in a kept turn shows after the quiet time, though a tool call was left open', async (t) => {
  const { agent, start } = await takenBack(t, { tools: ['open-1'] }), { over } = await start(), from = Date.now();
  agent.ends({ error: { code: -32603, message: 'it broke' } });
  const { hit } = await over();
  assert.equal(hit.type, 'error');
  assert.ok(Date.now() - from < SILENT, 'only after ' + (Date.now() - from) + ' ms');
});

kept('an error the agent goes on after is not the end of a kept turn while a tool call is open', async (t) => {
  const { agent, start } = await takenBack(t, { tools: ['open-1'] }), { state, over, seen } = await start();
  agent.send({ id: 2, error: { code: -32603, message: 'no such mode' } }); // another request of the last P9
  agent.say('still going');
  await pause(QUIET * 5);
  assert.equal(await state(), 'turn', JSON.stringify((await seen()).map((e) => e.type)));
  agent.ends();
  const { hit } = await over();
  assert.equal(hit.type, 'turn-end');
  assert.ok(!(await seen()).some((e) => e.type === 'error'), 'the error of another request is shown');
});

kept('Stop on a chat with a kept turn in a shared agent that is slow to close: no end line comes later', async (t) => {
  const { id, agent, start } = await takenBack(t, { pool: true, silent: SILENT * 3 }), { p9, seen } = await start();
  agent.slowClose = true;
  await call(p9, `/chat/${id}/stop`, 'POST'); // its result is about the scope, which this agent has none of
  await pause(SILENT * 3 + 1500);
  const types = (await seen()).map((e) => e.type), at = types.lastIndexOf('stopped');
  assert.ok(at >= 0, JSON.stringify(types));
  assert.deepEqual(types.slice(at + 1).filter((x) => x === 'turn-end' || x === 'error'), []);
});

kept('a message sent now before an update goes out when the kept turn ends cancelled, also when P9 held it twice', async (t) => {
  const { id, agent, start } = await takenBack(t, { prompts: ['gate', { text: 'read this now', when: 'now' }] }), { p9, state, over, seen } = await start();
  assert.equal(await state(), 'turn');
  await until(p9, (e) => e.conversation === id && e.type === 'held' && e.data.again);
  const db = new DatabaseSync(ledgerPath(p9), { readOnly: true }), left = JSON.parse(db.prepare('SELECT value FROM prefs WHERE key = ?').get('resuming:' + id).value);
  db.close();
  assert.equal(left[0].now, true, 'the mark is not kept for a second update');
  agent.ends({ result: { stopReason: 'cancelled' } });
  await over();
  await pause(500);
  assert.ok((await seen()).some((e) => e.type === 'user' && e.data.text === 'read this now'), JSON.stringify((await seen()).map((e) => [e.type, e.data.why])));
  assert.ok(agent.asked.some((m) => m.method === 'session/prompt' && JSON.stringify(m.params).includes('read this now')), 'not sent to the agent');
});

kept('the end of a kept turn in a shared agent is heard after more than it may hold back', async (t) => {
  const { agent, start } = await takenBack(t, { pool: true, silent: SILENT * 3 });
  agent.first = () => { for (let i = 0; i < 700; i += 1) agent.say('x'); agent.ends(); }; // before its first answer
  const { over, seen } = await start(), from = Date.now();
  await over();
  assert.ok(wordsIn(await seen()).length >= 400, 'the replies held back');
  assert.ok(Date.now() - from < SILENT - 1000, 'only at the silence limit');
  assert.equal((await seen()).filter((e) => e.type === 'turn-end').length, 1);
});
