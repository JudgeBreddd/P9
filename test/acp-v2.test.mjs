// 0.1.9 O52: P9 asks an agent for ACP v2 and shows it to the rest of P9 as v1 (apps/server/acp-v2.mjs); an agent that
// answers 1, or refuses the ask, runs on v1. The fake here speaks recorded v2 shapes as raw JSON-RPC.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { daemon, http, authenticated, root } from './helpers.mjs';
import { acpAsk, askReason, askText, helloCapabilities, formSpec } from '../apps/server/chat.mjs';
import { diffs, v1Stream } from '../apps/server/acp-v2.mjs';
import { agentWarning, upKept, cutText } from '../apps/web/src/helpers.mjs';

const fake = path.join(root, 'test/fake-acp-v2-agent.mjs');
const start = (t, env = {}) => daemon(t, undefined, false, async () => ({ args: ['--acp-override', fake], env }));
const call = (instance, route, method = 'GET', body) => http({ socketPath: path.join(instance.state, 'daemon.sock'), route, method,
  headers: { ...authenticated(instance.credentials), ...(body === undefined ? {} : { 'content-type': 'application/json' }) }, body: body === undefined ? undefined : JSON.stringify(body) });
const json = async (promise) => { const result = await promise; return { ...result, body: JSON.parse(result.text) }; };
async function until(instance, match, after = 0) {
  const seen = [];
  for (let i = 0; i < 20; i += 1) {
    const { body } = await json(call(instance, `/chat/events?after=${after}&wait=2000`));
    seen.push(...body.events); after = body.cursor;
    const hit = body.events.find(match);
    if (hit) return { hit, seen, cursor: hit.cursor }; // O278 (d): the hit's cursor, so a later event in the same batch is not skipped
  }
  throw new Error('event-timeout: ' + JSON.stringify(seen.slice(-6)));
}
const create = async (instance, provider) => (await json(call(instance, '/chat', 'POST', { provider }))).body.conversation;
const updates = (seen, kind) => seen.filter((event) => event.type === 'update' && event.data.sessionUpdate === kind).map((event) => event.data);
const says = (seen) => updates(seen, 'agent_message_chunk').map((data) => data.content.text);

test('an agent that answers ACP 2 reaches the ledger in ACP 1 shapes: turn end, tool calls, diff, approval, command output', async (t) => {
  const instance = await start(t);
  const id = await create(instance, 'codex');
  assert.equal((await call(instance, `/chat/${id}/prompt`, 'POST', { text: 'edit' })).status, 202);
  const { hit: approval, cursor } = await until(instance, (event) => event.type === 'approval');
  assert.deepEqual(approval.data.options.map((option) => option.optionId), ['allow_once', 'cancel']);
  assert.equal(approval.data.toolCall?.toolCallId, 'exec-1', 'the approval names its tool call, as on v1');
  // The card says what the call is for and why it asked (the request's description), and holds the whole input.
  assert.equal(approval.data.why, 'Swap line two\nThe agent wants to change notes.md');
  assert.deepEqual(JSON.parse(approval.data.input), { description: 'Swap line two', file_path: '/w/notes.md' });
  assert.equal((await call(instance, `/chat/${id}/answer`, 'POST', { request: approval.data.request, answer: { optionId: 'allow_once' } })).status, 200);
  const done = await until(instance, (event) => event.type === 'turn-end', cursor);
  const seen = (await json(call(instance, '/chat/events?after=0'))).body.events;
  // The v2 turn ends with an idle state, not a prompt reply: P9 still gets one turn-end with the reason and the usage.
  assert.equal(done.hit.data.stopReason, 'end_turn');
  assert.equal(done.hit.data.usage?.totalTokens, 120);
  assert.equal(seen.filter((event) => event.type === 'turn-end').length, 1);
  assert.ok(says(seen).includes('permission:allow_once'));
  // v2 has only tool_call_update: the first per tool call must arrive as tool_call, which every reader keys on.
  assert.deepEqual(updates(seen, 'tool_call').map((data) => data.toolCallId), ['exec-1', 'exec-2']);
  assert.deepEqual(updates(seen, 'tool_call')[0].content, [{ type: 'diff', path: '/w/notes.md', newText: '', _meta: { added: false, hunks: [{ old: 1, new: 1, rows: [['ctx', 'one'], ['del', 'two'], ['add', 'three']] }] } }]);
  const output = updates(seen, 'tool_call_update').filter((data) => data.toolCallId === 'exec-2').flatMap((data) => data.content ?? []);
  assert.deepEqual(output, [{ type: 'content', content: { type: 'text', text: 'one\nthree\n' } }]);
  assert.deepEqual(updates(seen, 'plan')[0]?.entries.map((entry) => entry.content), ['Check the file']);
  assert.ok(says(seen).includes('Warning: A setting was ignored.\n\n'), 'O221: the warning line shape');
  // Nothing v2-only is stored, and the sign-in notices' email reaches neither the ledger nor the event stream.
  const kinds = new Set(seen.filter((event) => event.type === 'update').map((event) => event.data.sessionUpdate));
  for (const kind of ['state_update', 'user_message_chunk', 'terminal_update', 'plan_update', 'notice']) assert.ok(!kinds.has(kind), kind);
  assert.ok(kinds.has('cursor_update'), 'a fork point is kept');
  assert.equal(updates(seen, 'session_info_update').length, 1, 'status-only session_info_update is dropped, the title kept');
  const all = JSON.stringify(seen);
  for (const leak of ['person@example.com', 'configId', 'git_patch']) assert.ok(!all.includes(leak), leak);
  console.log(`PASS acp v2 turn: ${seen.length} events, one turn-end with usage, tool_call x2, v1 diff, command output, plan, warning; no v2-only update, no email`);
});

test('ACP 2 settings, cancel, a failed turn and steering go through the same P9 routes', async (t) => {
  const instance = await start(t);
  const id = await create(instance, 'codex');
  // The mode and model picks are set_config_option calls: v2 refuses them without its `type`, and names options by configId.
  assert.equal((await call(instance, `/chat/${id}/prompt`, 'POST', { text: 'mode', mode: 'Read-only', model: 'opus' })).status, 202);
  const first = await until(instance, (event) => event.type === 'turn-end');
  assert.ok(says(first.seen).includes('mode:read-only model:opus'), JSON.stringify(says(first.seen)));
  assert.equal((await call(instance, `/chat/${id}/prompt`, 'POST', { text: 'slow' })).status, 202);
  await until(instance, (event) => event.type === 'update' && event.data.content?.text === 'working', first.cursor);
  assert.equal((await call(instance, `/chat/${id}/cancel`, 'POST')).status, 200);
  const cancelled = await until(instance, (event) => event.type === 'turn-end', first.cursor);
  assert.equal(cancelled.hit.data.stopReason, 'cancelled');
  assert.equal((await call(instance, `/chat/${id}/prompt`, 'POST', { text: 'fail' })).status, 202);
  const failed = await until(instance, (event) => event.type === 'error', cancelled.cursor);
  assert.match(JSON.stringify(failed.hit.data), /not signed in/, 'a v2 turn that ends in an error is the prompt\'s error, code kept');
  console.log('PASS acp v2 routes: mode and model set with a type, cancel ends the turn cancelled, an error stop is the turn\'s error');
});

test('fallback: an agent that answers ACP 1, or refuses the v2 ask, runs on ACP 1; P9_ACP_VERSION=1 never asks for 2', async (t) => {
  for (const flag of ['v1-only', 'refuse-v2']) {
    const instance = await start(t);
    await writeFile(path.join(instance.workspace, flag), '');
    const id = await create(instance, 'codex');
    assert.equal((await call(instance, `/chat/${id}/prompt`, 'POST', { text: 'hello' })).status, 202);
    const { seen, hit } = await until(instance, (event) => event.type === 'turn-end' || event.type === 'error');
    assert.equal(hit.type, 'turn-end', flag + ': ' + JSON.stringify(hit.data));
    assert.ok(says(seen).includes('v1:hello'), flag);
  }
  assert.deepEqual([acpAsk('codex', {}), acpAsk('claude', {}), acpAsk('codex', { P9_ACP_VERSION: '1' }), acpAsk('claude', { P9_ACP_VERSION: '1' }), acpAsk('codex', { P9_ACP_VERSION: '9' })], [2, 1, 1, 1, 2]);
  console.log('PASS acp v2 fallback: answers-1 and refuses-2 agents both ran a v1 turn; the version ask follows the per-agent setting and the override');
});

test('a git patch becomes one v1 diff per file, its text in the hunks only; a new file is marked added', () => {
  const patch = 'diff --git /a.md /a.md\nnew file mode 100644\n--- /dev/null\n+++ /a.md\n@@ -0,0 +1,2 @@\n+one\n+two\ndiff --git /b.md /b.md\n--- /b.md\n+++ /b.md\n@@ -1,2 +1,2 @@\n one\n-two\n+three\n';
  assert.deepEqual(diffs({ patch: { text: patch } }).map(({ _meta, ...d }) => d), [{ type: 'diff', path: '/a.md', newText: '' }, { type: 'diff', path: '/b.md', newText: '' }]);
  assert.deepEqual(diffs({ patch: { text: patch } }).map((d) => d._meta.added), [true, false]);
  assert.deepEqual(diffs({ patch: {} }), []);
});

// The SDK ignores a notification P9 has no handler for, so the daemon test above cannot show this drop: checked here on
// the translator itself, which is the one place that must never pass the account's email on.
test('the agent\'s sign-in notices stop at the translator', async () => {
  const toAgent = new TransformStream(), fromAgent = new TransformStream();
  const p9 = v1Stream({ readable: fromAgent.readable, writable: toAgent.writable });
  const write = p9.writable.getWriter(), agent = fromAgent.writable.getWriter(), read = p9.readable.getReader();
  await write.write({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: 2, clientCapabilities: {} } });
  await (await toAgent.readable.getReader()).read();
  agent.write({ jsonrpc: '2.0', id: 1, result: { protocolVersion: 2, info: { name: 'x' }, capabilities: {} } });
  assert.equal((await read.read()).value.result.protocolVersion, 2);
  agent.write({ jsonrpc: '2.0', method: 'auth/status_update', params: { status: { type: 'authenticated', email: 'person@example.com' } } });
  agent.write({ jsonrpc: '2.0', method: '_auth/status_update', params: { email: 'person@example.com' } });
  agent.write({ jsonrpc: '2.0', method: 'session/update', params: { sessionId: 's', update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'next' } } } });
  const next = (await read.read()).value;
  assert.equal(next.method, 'session/update', JSON.stringify(next));
  assert.equal(next.params.update.content.text, 'next');
});

// codex-acp 2.18.0 leaves the usage off the idle: it sends each model call's as a token_usage update, whose input counts
// the cached tokens too, and the turn's total in the idle's _meta.quota.
test('a turn whose idle has only a quota still ends with its token counts, and token_usage updates stop at the translator', async () => {
  const toAgent = new TransformStream(), fromAgent = new TransformStream();
  const p9 = v1Stream({ readable: fromAgent.readable, writable: toAgent.writable });
  const write = p9.writable.getWriter(), agent = fromAgent.writable.getWriter(), read = p9.readable.getReader(), sent = toAgent.readable.getReader();
  const update = (body) => agent.write({ jsonrpc: '2.0', method: 'session/update', params: { sessionId: 's', update: body } });
  write.write({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: 2, clientCapabilities: {} } }); await sent.read();
  agent.write({ jsonrpc: '2.0', id: 1, result: { protocolVersion: 2, info: { name: 'x' }, capabilities: {} } }); await read.read();
  write.write({ jsonrpc: '2.0', id: 2, method: 'session/prompt', params: { sessionId: 's', prompt: [] } }); await sent.read();
  agent.write({ jsonrpc: '2.0', id: 2, result: { messageId: 'm' } });
  assert.equal((await read.read()).value.method, '_p9/prompt_taken');
  update({ sessionUpdate: 'token_usage', usage: { totalTokens: 120, inputTokens: 100, cachedReadTokens: 60, cachedWriteTokens: 10, outputTokens: 20, thoughtTokens: 5 } });
  update({ sessionUpdate: 'state_update', state: 'idle', stopReason: 'end_turn', _meta: { quota: { model_usage: [],
    token_count: { totalTokens: 120, inputTokens: 30, cachedInputTokens: 60, cacheWriteInputTokens: 10, outputTokens: 20, reasoningOutputTokens: 5 } } } });
  const end = (await read.read()).value;
  assert.equal(end.id, 2, JSON.stringify(end));
  assert.deepEqual(end.result.usage, { totalTokens: 120, inputTokens: 30, cachedReadTokens: 60, cachedWriteTokens: 10, outputTokens: 20, thoughtTokens: 5 });
});

// O121 part 3, O219: codex-acp 2.6.0 streams a command's output to a v2 client as terminal_output_chunk pieces, and its
// exit (terminal_update with exitStatus) carries no output when the output streamed. P9 sends each new piece once, as a
// tool_call_update marked _meta['p9/append'] that the window and phone add to the tool's text: the first piece at once,
// then at most once a second; a held piece shows a second on, or at the exit, the tool call's end or the turn's end.
// A cut command ends with its whole text instead, as one replacing update.
// A terminal_update that carries output is the whole text (unstreamed output): it replaces, unmarked, as before.
async function v2Pipe(spoken) {
  const toAgent = new TransformStream(), fromAgent = new TransformStream();
  const p9 = v1Stream({ readable: fromAgent.readable, writable: toAgent.writable }, spoken);
  const write = p9.writable.getWriter(), agent = fromAgent.writable.getWriter(), read = p9.readable.getReader(), asked = toAgent.readable.getReader();
  if (!spoken) {
    await write.write({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: 2, clientCapabilities: {} } });
    await asked.read();
    agent.write({ jsonrpc: '2.0', id: 1, result: { protocolVersion: 2, info: { name: 'x' }, capabilities: {} } });
    await read.read();
  }
  const said = [];
  const send = (update) => agent.write({ jsonrpc: '2.0', method: 'session/update', params: { sessionId: 's', update } });
  // A marker message after each step: everything before it has come through.
  let marks = 0;
  const step = async (...updates) => {
    for (const u of updates) send(u);
    const mark = 'mark' + (marks += 1);
    send({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: mark } });
    for (;;) { const m = (await read.read()).value; if (m.params?.update?.content?.text === mark) return; said.push(m); }
  };
  // Each output update for a tool call: [its text, '+' if it is a piece to add, '=' if it replaces].
  const texts = (id) => said.filter((m) => m.params?.update?.sessionUpdate === 'tool_call_update' && m.params.update.toolCallId === id && m.params.update.content)
    .map((m) => [m.params.update.content.filter((c) => c.type === 'content').map((c) => c.content.text).join(''), m.params.update._meta?.['p9/append'] === true ? '+' : '=']);
  const joined = (id) => texts(id).reduce((all, [text, how]) => (how === '+' ? all + text : text), '');
  return { step, said, texts, joined, write, asked, agent };
}
const b64 = (s) => Buffer.from(s).toString('base64');
const run = (id) => [{ sessionUpdate: 'terminal_update', terminalId: id, command: 'make', cwd: '/w' },
  { sessionUpdate: 'tool_call_update', toolCallId: id, kind: 'execute', title: 'make', status: 'in_progress', rawInput: { command: 'make' }, content: [{ type: 'terminal', terminalId: id }] }];
const chunk = (id, s) => ({ sessionUpdate: 'terminal_output_chunk', terminalId: id, data: b64(s) });
const exit = (id) => ({ sessionUpdate: 'terminal_update', terminalId: id, exitStatus: { exitCode: 0, signal: null } });
const later = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

test('O219: a Codex command\'s streamed output goes out piece by piece, each piece once: first at once, then at most once a second', async () => {
  const p = await v2Pipe();
  await p.step(...run('t1'), chunk('t1', 'one\n'));
  assert.deepEqual(p.texts('t1'), [['one\n', '+']], 'the first piece shows at once');
  await p.step(chunk('t1', 'two\n'), chunk('t1', 'three\n'));
  assert.deepEqual(p.texts('t1'), [['one\n', '+']], 'pieces within a second are held, not one ledger row each');
  await p.step(exit('t1'), { sessionUpdate: 'tool_call_update', toolCallId: 't1', status: 'completed' });
  assert.deepEqual(p.texts('t1'), [['one\n', '+'], ['two\nthree\n', '+']], 'the exit sends only what was held, never the whole text again');
  await p.step(...run('t2'), chunk('t2', 'a\n'));
  await later(1100);
  await p.step(chunk('t2', 'b\n'));
  assert.deepEqual(p.texts('t2'), [['a\n', '+'], ['b\n', '+']], 'a piece a second after the last shown one shows at once');
  await p.step(chunk('t2', 'c\n'));
  await later(1200);
  await p.step();
  assert.deepEqual(p.texts('t2'), [['a\n', '+'], ['b\n', '+'], ['c\n', '+']], 'a held piece shows a second on, though no other piece comes (a command gone quiet)');
  await p.step(exit('t2'));
  assert.equal(p.texts('t2').length, 3, 'nothing held: the exit adds no row');
  console.log('PASS O219: pieces once each, live');
});

test('O219: held pieces go out at the tool call\'s end or the turn\'s end when no exit comes; two commands stay apart', async () => {
  const p = await v2Pipe();
  await p.step(...run('t1'), ...run('t2'), chunk('t1', 'x1\n'), chunk('t2', 'y1\n'), chunk('t1', 'x2\n'), chunk('t2', 'y2\n'));
  await p.step({ sessionUpdate: 'tool_call_update', toolCallId: 't1', status: 'failed' });
  assert.deepEqual(p.texts('t1'), [['x1\n', '+'], ['x2\n', '+']], 'the tool call\'s end sends what was held');
  const at = p.said.findIndex((m) => m.params?.update?.status === 'failed');
  assert.equal(p.said[at - 1]?.params?.update?.content?.[0]?.content?.text, 'x2\n', 'before its status');
  await p.write.write({ jsonrpc: '2.0', id: 2, method: 'session/prompt', params: { sessionId: 's', prompt: [] } });
  await p.asked.read();
  await p.step({ sessionUpdate: 'state_update', state: 'running' }, { sessionUpdate: 'state_update', state: 'idle', stopReason: 'cancelled' });
  assert.deepEqual(p.texts('t2'), [['y1\n', '+'], ['y2\n', '+']], 'a cancelled turn\'s idle sends what was held');
  const end = p.said.findIndex((m) => m.id === 2);
  assert.ok(end > p.said.findLastIndex((m) => m.params?.update?.toolCallId === 't2'), 'before the turn\'s end');
  await p.step(chunk('t2', 'late\n'));
  assert.deepEqual(p.texts('t2').at(-1), ['late\n', '+'], 'a later piece goes out at once');
  console.log('PASS O219: held pieces at tool end and turn end; commands apart');
});

test('O219: a character split across pieces stays whole; at most 2,000 characters a second are kept; a whole-text update replaces', async () => {
  const p = await v2Pipe();
  const bytes = Buffer.from('é✓\n');
  await p.step(...run('t1'), { sessionUpdate: 'terminal_output_chunk', terminalId: 't1', data: bytes.subarray(0, 1).toString('base64') });
  await later(1100);
  await p.step({ sessionUpdate: 'terminal_output_chunk', terminalId: 't1', data: bytes.subarray(1, 4).toString('base64') });
  await later(1100);
  await p.step({ sessionUpdate: 'terminal_output_chunk', terminalId: 't1', data: bytes.subarray(4).toString('base64') }, exit('t1'));
  assert.equal(p.joined('t1'), 'é✓\n', 'no piece holds half a character');
  assert.ok(p.texts('t1').every(([text]) => !text.includes('�')));
  await p.step(...run('t2'), chunk('t2', 'z'.repeat(30000)), chunk('t2', '✓'.repeat(25000)), exit('t2'));
  assert.deepEqual(p.texts('t2'), [['…\n' + 'z'.repeat(2000), '+'], ['✓'.repeat(20000), '=']],
    'more than 2,000 characters in a second: live, the last 2,000, marked as cut; at the end, the whole text\'s last 20,000');
  // Held until the tool call is announced, so the cut piece shows at the announcement, with no timer.
  await p.step({ sessionUpdate: 'terminal_update', terminalId: 't5', command: 'make', cwd: '/w' }, chunk('t5', 'z'.repeat(5000)), chunk('t5', '😀'.repeat(1001) + 'x'));
  await p.step(run('t5')[1]);
  assert.deepEqual(p.texts('t5'), [['…\n' + '😀'.repeat(999) + 'x', '+']], 'the cut never leaves half an emoji');
  await p.step({ sessionUpdate: 'terminal_update', terminalId: 't6', command: 'make', cwd: '/w' }, chunk('t6', 'early\n'));
  await p.step({ sessionUpdate: 'tool_call_update', toolCallId: 't6', kind: 'execute', title: 'make', status: 'in_progress', content: [{ type: 'terminal', terminalId: 't6' }] });
  const t6 = p.said.filter((m) => m.params?.update?.toolCallId === 't6');
  assert.deepEqual([t6[0].params.update.sessionUpdate, p.texts('t6')], ['tool_call', [['early\n', '+']]], 'output before its tool call shows right after it');
  await p.step(...run('t3'), chunk('t3', 'old\n'), { sessionUpdate: 'terminal_update', terminalId: 't3', output: { data: b64('whole\n') } }, chunk('t3', 'more\n'), exit('t3'));
  assert.deepEqual(p.texts('t3'), [['old\n', '+'], ['whole\nmore\n', '=']], 'the whole text replaces; a piece after it joins it');
  await p.step(...run('t4'), { sessionUpdate: 'terminal_update', terminalId: 't4', output: { data: b64('all at once\n') }, exitStatus: { exitCode: 1, signal: null } });
  assert.deepEqual(p.texts('t4'), [['all at once\n', '=']], 'output that did not stream: one replacing update, as before');
  await p.step(chunk('t9', 'never announced\n'), exit('t9'));
  assert.deepEqual(p.texts('t9'), [], 'output of a terminal no tool call names is not shown, as before');
  console.log('PASS O219: split character, 2,000 a second, whole-text replace');
});

// The live cut is for the screen only: when the call ends, the chat's record gets the whole output (up to 20,000 characters).
test('O336 v2: a burst of 10,000 characters in under a second reaches the finished tool call whole', async () => {
  const p = await v2Pipe();
  const lines = Array.from({ length: 200 }, (_, i) => 'line ' + String(i).padStart(3, '0') + ' ' + 'x'.repeat(40) + '\n'), all = lines.join('');
  assert.equal(all.length, 10000);
  await p.step(...run('t1'), ...lines.map((line) => chunk('t1', line)));
  assert.ok(p.texts('t1').every(([, how]) => how === '+'), 'live, the screen still gets the throttled pieces');
  await p.step(exit('t1'), { sessionUpdate: 'tool_call_update', toolCallId: 't1', status: 'completed' });
  assert.equal(p.joined('t1'), all, 'the finished call holds every line, the middle too');
  await p.step(...run('t2'), chunk('t2', 'a\n'), chunk('t2', 'b\n'), exit('t2'));
  assert.deepEqual(p.texts('t2'), [['a\n', '+'], ['b\n', '+']], 'nothing cut: the end adds only what was held, as before');
  const whole = (id) => p.texts(id).filter(([, how]) => how === '=');
  await p.step(...run('t3'), chunk('t3', all), { sessionUpdate: 'tool_call_update', toolCallId: 't3', status: 'completed' }, exit('t3'));
  assert.deepEqual(whole('t3'), [[all, '=']], 'the tool call\'s end sends the whole text once; the exit after it adds nothing');
  await p.step(...run('t4'), chunk('t4', all), { sessionUpdate: 'state_update', state: 'idle' });
  assert.deepEqual(whole('t4'), [[all, '=']], 'with no exit, the idle sends the whole text once');
  // A command left running in the background across turns: the idle keeps its text, so a later cut stretch ends with both.
  const bg = (id) => ({ sessionUpdate: 'state_update', state: 'idle', background: [{ type: 'terminal', terminalId: id }] });
  await p.step(...run('t5'), chunk('t5', 'first turn\n'), bg('t5'));
  await p.step(chunk('t5', all), exit('t5'));
  assert.equal(p.joined('t5'), 'first turn\n' + all, 'the earlier turn\'s output is still in the row');
  // Its tool call may end while it keeps running: the end keeps its text too, and the idle after it lists it as running.
  await p.step(...run('t6'), chunk('t6', 'first turn\n'), { sessionUpdate: 'tool_call_update', toolCallId: 't6', status: 'completed' }, bg('t6'));
  await p.step(chunk('t6', all), exit('t6'));
  assert.equal(p.joined('t6'), 'first turn\n' + all, 'a call that ended before its command did lost the earlier output');
  // One already cut when its call ends: the end sends its whole text once, and what it prints after the idle is added to it.
  await p.step(...run('t7'), chunk('t7', all), { sessionUpdate: 'tool_call_update', toolCallId: 't7', status: 'completed' }, bg('t7'));
  await p.step(chunk('t7', 'more\n'), exit('t7'));
  assert.deepEqual(whole('t7'), [[all, '=']], 'the cut text was sent whole more than once');
  assert.equal(p.joined('t7'), all + 'more\n');
  console.log('PASS O336 v2: a fast burst ends whole');
});

test('O336 v2: a cut background command sends its whole text once, not again at an idle with no new output', async () => {
  const p = await v2Pipe();
  const bg = { sessionUpdate: 'state_update', state: 'idle', background: [{ type: 'terminal', terminalId: 't1' }] };
  await p.step(...run('t1'), chunk('t1', 'y'.repeat(10000)), bg);
  await p.step(bg);
  assert.deepEqual(p.texts('t1').filter(([, how]) => how === '=').length, 1, 'one whole-text update for one cut');
});

// O220: codex-acp 2.6.0 ends a command with terminal_update {exitStatus: {exitCode, signal}}. A failed (non-zero) or killed
// (signal) command's exit goes on as a tool_call_update carrying only _meta['p9/exit'] {exitCode, signal}, after the
// output it flushes; one that worked (0) adds nothing. An exit before its tool call is announced waits for the
// announcement; the turn's idle forgets it. What the agent sent is passed on only as a whole number and a short string.
test('O220: a failed or killed Codex command\'s exit goes on as p9/exit; exit 0 adds nothing; an early exit waits for its tool call', async () => {
  const p = await v2Pipe();
  const exits = (id) => p.said.filter((m) => m.params?.update?.toolCallId === id && m.params.update._meta?.['p9/exit']).map((m) => m.params.update);
  const end = (id, exitStatus) => ({ sessionUpdate: 'terminal_update', terminalId: id, exitStatus });
  await p.step(...run('t1'), chunk('t1', 'boom\n'), end('t1', { exitCode: 2, signal: null }), { sessionUpdate: 'tool_call_update', toolCallId: 't1', status: 'failed' });
  assert.deepEqual(exits('t1').map((u) => [u._meta['p9/exit'], u.content, u.status]), [[{ exitCode: 2, signal: null }, undefined, undefined]], 'exit 2: one update, no content, no status');
  const at = p.said.findIndex((m) => m.params?.update?._meta?.['p9/exit']);
  assert.equal(p.said[at - 1]?.params?.update?.content?.[0]?.content?.text, 'boom\n', 'after the output it flushed');
  await p.step(...run('t2'), end('t2', { exitCode: null, signal: 'SIGTERM' }));
  assert.deepEqual(exits('t2').map((u) => u._meta['p9/exit']), [{ exitCode: null, signal: 'SIGTERM' }], 'a killed command with no output');
  await p.step(...run('t3'), chunk('t3', 'fine\n'), end('t3', { exitCode: 0, signal: null }));
  assert.deepEqual(exits('t3'), [], 'exit 0 adds nothing');
  await p.step(...run('t4'), end('t4', { exitCode: '2; rm', signal: { toString: 1 } }), ...run('t5'), end('t5', { exitCode: 1.5, signal: 'X'.repeat(500) }));
  assert.deepEqual(exits('t4'), [], 'no whole number and no string: nothing');
  assert.deepEqual(exits('t5').map((u) => u._meta['p9/exit']), [{ exitCode: null, signal: 'X'.repeat(32) }], 'a long signal is cut to 32 characters; a fraction is no code');
  // Exit before the tool call is announced: it follows the announcement (and the output held with it).
  await p.step({ sessionUpdate: 'terminal_update', terminalId: 't6', command: 'make', cwd: '/w' }, chunk('t6', 'early\n'), end('t6', { exitCode: 127, signal: null }));
  assert.deepEqual(exits('t6'), [], 'not yet: no tool call to put it on');
  await p.step(run('t6')[1]);
  const ann = p.said.findIndex((m) => m.params?.update?.toolCallId === 't6' && m.params.update.sessionUpdate === 'tool_call');
  assert.deepEqual(p.said.slice(ann + 1).filter((m) => m.params?.update?.toolCallId === 't6').map((m) => m.params.update._meta), [{ 'p9/append': true }, { 'p9/exit': { exitCode: 127, signal: null } }], 'the announcement, its output, then its exit');
  // An exit whose tool call is never announced before the idle is forgotten.
  await p.step({ sessionUpdate: 'terminal_update', terminalId: 't7', command: 'make', cwd: '/w' }, end('t7', { exitCode: 3, signal: null }));
  await p.write.write({ jsonrpc: '2.0', id: 2, method: 'session/prompt', params: { sessionId: 's', prompt: [] } });
  await p.asked.read();
  await p.step({ sessionUpdate: 'state_update', state: 'running' }, { sessionUpdate: 'state_update', state: 'idle', stopReason: 'end_turn' }, run('t7')[1]);
  assert.deepEqual(exits('t7'), [], 'forgotten at the idle');
  console.log('PASS O220: p9/exit for exit 2, SIGTERM, early exit; none for 0, junk or after the idle');
});

// O221 (O121 part 4): a v2 notice is the agent program's own line, not words of the reply. The window and phone draw a
// reply chunk that is exactly "Warning: <text>\n\n" as the grey warning line (agentWarning, helpers.mjs) and the chat
// list leaves it out of the preview; any other shape was added to the reply text as if the agent had said it.
test('O221: a Codex notice reaches the window and phone as the warning line, never as reply text', async () => {
  const { step, said } = await v2Pipe();
  const odd = { toString: null };
  await step({ sessionUpdate: 'notice', severity: 'warning', title: 'A setting was ignored.' },
    { sessionUpdate: 'notice', severity: 'warning', title: ' Model changed ', description: 'Using a smaller model.\n' },
    { sessionUpdate: 'notice', severity: 'error', title: 'The sandbox failed.' },
    { sessionUpdate: 'notice', severity: 'warning', title: '', description: '  ' },
    { sessionUpdate: 'notice', severity: 'warning', title: odd, description: odd });
  const texts = said.map((m) => m.params?.update?.content?.text);
  assert.deepEqual(texts.map(agentWarning), ['A setting was ignored.', 'Model changed\nUsing a smaller model.', 'Error: The sandbox failed.'], JSON.stringify(texts));
  assert.ok(said.every((m) => m.params.update.sessionUpdate === 'agent_message_chunk' && m.params.update.messageId === undefined));
});

// A tool row keeps a run of streamed pieces as one update, cut as the row cuts it, so a command that
// streams thousands of pieces keeps one; any other update ends the run and is kept as it came.
test('O266: a tool row keeps a run of streamed output pieces as one update', () => {
  const bit = (text) => ({ sessionUpdate: 'tool_call_update', toolCallId: 't', content: [{ type: 'content', content: { type: 'text', text } }], _meta: { 'p9/append': true } });
  const ups = [], status = { sessionUpdate: 'tool_call_update', toolCallId: 't', status: 'completed' };
  for (let i = 0; i < 3000; i++) upKept(ups, bit(i + ' '));
  upKept(ups, status); upKept(ups, bit('a')); upKept(ups, bit('b'));
  assert.equal(ups.length, 3, 'one update per run, and the update between them');
  const text = (d) => d.content[0].content.text, all = Array.from({ length: 3000 }, (_, i) => i + ' ').join('');
  assert.equal(text(ups[0]), cutText(all), 'the run keeps its first 2,000 and last 4,000 characters, the cut said, as one cut of the whole would');
  assert.deepEqual(ups[0]._meta, { 'p9/append': true }, 'and is still a piece to add');
  assert.equal(ups[1], status);
  assert.equal(text(ups[2]), 'ab');
  // Review 7: a whole snapshot (a terminal_update's output, no p9/append) replaces the content before it: the snapshots and
  // pieces just before it go, an update with a status or an exit stays.
  const whole = (text) => ({ sessionUpdate: 'tool_call_update', toolCallId: 't', content: [{ type: 'content', content: { type: 'text', text } }] });
  const exit = { ...bit('x'), _meta: { 'p9/exit': { exitCode: 1 } } }, snaps = [];
  for (let i = 0; i < 3000; i++) upKept(snaps, whole('out ' + i));
  assert.equal(snaps.length, 1, 'thousands of snapshots kept as the newest');
  upKept(snaps, bit('a')); upKept(snaps, status); upKept(snaps, whole('w1')); upKept(snaps, bit('b')); upKept(snaps, exit); upKept(snaps, bit('c')); upKept(snaps, whole('w2'));
  assert.deepEqual(snaps.map((d) => d.status ?? (d._meta?.['p9/exit'] ? 'exit' : text(d))), ['out 2999', 'a', 'completed', 'w1', 'b', 'exit', 'w2'], 'only content before a snapshot goes, back to the last other update');
  // Review 8: an update whose content carries a diff is not output: a snapshot after it leaves it, so its file stays.
  const edit = { sessionUpdate: 'tool_call_update', toolCallId: 't', content: [{ type: 'diff', path: 'edited.md', oldText: 'a\n', newText: 'b\n' }] }, kept = [];
  upKept(kept, whole('w0')); upKept(kept, edit); upKept(kept, whole('w1'));
  assert.deepEqual(kept.map((d) => d.content[0].path ?? text(d)), ['w0', 'edited.md', 'w1'], 'a diff update stays before a snapshot');
  console.log('PASS O266 review 6/7/8: 3,000 streamed pieces kept as one update; 3,000 snapshots as the newest; a diff update kept');
});

// One Codex process holds many chats for days: a session's closing forgets its tool calls, so the translator's memory
// does not grow with every chat it ever ran. Seen from outside: the same tool call after the close is announced again.
test('a closed session\'s tool calls are forgotten by the translator', async () => {
  const p = await v2Pipe();
  const announced = () => p.said.filter((m) => m.params?.update?.sessionUpdate === 'tool_call' && m.params.update.toolCallId === 'k1').length;
  await p.step({ sessionUpdate: 'tool_call_update', toolCallId: 'k1', title: 'read', status: 'in_progress' });
  await p.step({ sessionUpdate: 'tool_call_update', toolCallId: 'k1', status: 'in_progress' });
  assert.equal(announced(), 1, 'a known tool call was announced twice');
  await p.write.write({ jsonrpc: '2.0', id: 9, method: 'session/close', params: { sessionId: 's' } });
  await p.asked.read();
  await p.step({ sessionUpdate: 'tool_call_update', toolCallId: 'k1', status: 'in_progress' });
  assert.equal(announced(), 2, 'the closed session\'s tool call was still remembered');
});

test('an approval card names what the call wants: a Monitor gets its description and whole command, a shell call whose title is its command gets no copy of it', () => {
  const command = 'while true; do gh pr checks 1; sleep 60; done';
  assert.deepEqual(askText({ title: 'Monitor', rawInput: { description: 'CI done-states', timeout_ms: 1800000, command } }), { why: 'CI done-states', input: command, more: 'timeout_ms: 1800000' });
  const hook = 'Reason: the hook asks before a force push', codexAsk = { toolCall: { title: command, rawInput: { command }, _meta: { description: hook } } };
  assert.deepEqual(askText(codexAsk.toolCall, askReason(codexAsk)), { why: hook, reason: hook });
  const claudeAsk = { _meta: { jetbrains: { air: { permission: { description: hook } } } }, toolCall: { title: command, rawInput: { command } } };
  assert.deepEqual(askText(claudeAsk.toolCall, askReason(claudeAsk)), { why: hook, reason: hook }, "Claude's reason rides on the request, not the tool call");
  assert.deepEqual(askText({ title: 'Tool call' }), {});
  assert.deepEqual(askText({ title: 'Read', rawInput: { file_path: '/w/a.md' } }), { input: '{\n  "file_path": "/w/a.md"\n}' });
});

test('O578: Codex is asked for guesses only with its switch on; no other agent\'s start changes', async () => {
  const declared = async (clientCapabilities) => {
    const toAgent = new TransformStream(), p9 = v1Stream({ readable: new TransformStream().readable, writable: toAgent.writable });
    const got = toAgent.readable.getReader().read();
    await p9.writable.getWriter().write({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: 2, clientCapabilities } });
    return (await got).value.params.capabilities;
  };
  const elicitation = { form: {} }, session = { cursors: {} };
  assert.deepEqual(await declared(helloCapabilities('codex', false, 2)), { elicitation, session });
  assert.deepEqual(await declared(helloCapabilities('codex', true, 2)), { elicitation, session, _meta: { jetbrains: { air: { version: 1, capabilities: [] } } } });
  assert.equal(helloCapabilities('codex', false, 1)._meta, undefined, 'nor on ACP 1');
  assert.equal(helloCapabilities('codex', true, 1)._meta, undefined, 'on ACP 1 nothing puts back what guesses change, so none are asked for');
  for (const id of ['claude', 'agy']) {
    assert.deepEqual(helloCapabilities(id, true, 2), helloCapabilities(id, false, 2));
    assert.deepEqual(await declared(helloCapabilities(id, true, 2)), { elicitation, session }, id + ' on ACP 2 is told nothing more');
  }
});

test('O578: of what Codex then sends beside its guess, only the guess goes on', async () => {
  const p = await v2Pipe(), suggestions = [{ text: 'run the tests' }], air = (more) => ({ jetbrains: { air: { version: 1, ...more } } });
  await p.step({ sessionUpdate: 'session_info_update', _meta: { promptSuggestions: { suggestions }, codex: { threadStatus: { type: 'idle' } }, ...air({ goal: { objective: 'x' } }) } },
    { sessionUpdate: 'session_info_update', _meta: { promptSuggestions: { suggestions: [] } } }, // it clears the last one
    { sessionUpdate: 'session_info_update', _meta: air({ goal: { objective: 'x' } }) },
    { sessionUpdate: 'session_info_update', _meta: { codex: { threadStatus: { type: 'idle' } } } },
    { sessionUpdate: 'session_info_update', title: 'Notes edit', _meta: air({ goal: null }) },
    { sessionUpdate: 'agent_message_chunk', messageId: 'm', content: { type: 'text', text: 'hi' }, _meta: air({ phase: 'final' }) },
    { sessionUpdate: 'available_commands_update', availableCommands: [{ name: 'review', description: 'Review', _meta: { ...air({ skill: { path: '/w/SKILL.md' } }), codex: { a: 1 } } }, { name: 'plan', description: 'Plan' }] });
  assert.deepEqual(p.said.map((m) => m.params.update), [
    { sessionUpdate: 'session_info_update', _meta: { promptSuggestions: { suggestions } } },
    { sessionUpdate: 'session_info_update', _meta: { promptSuggestions: { suggestions: [] } } },
    { sessionUpdate: 'session_info_update', title: 'Notes edit' },
    { sessionUpdate: 'agent_message_chunk', messageId: 'm', content: { type: 'text', text: 'hi' } },
    { sessionUpdate: 'available_commands_update', availableCommands: [{ name: 'review', description: 'Review', _meta: { codex: { a: 1 } } }, { name: 'plan', description: 'Plan' }] },
  ]);
});

// The question as codex-acp 2.6.0 sent it to a client that declares air (recorded, words changed).
test('O578: a Codex question that takes another answer keeps its None of the above choice', async () => {
  const p = await v2Pipe(), choice = (name) => ({ const: name, title: name }), other = { ...choice('None of the above'), description: 'Provide a different answer in the note field.' };
  const asked = async (question) => {
    p.agent.write({ jsonrpc: '2.0', id: 7, method: 'elicitation/create', params: { sessionId: 's', mode: 'form', message: 'Which?', requestedSchema: { type: 'object', properties: { q: question,
      q_note: { type: 'string', title: 'Additional answer or note', _meta: { codex: { questionId: 'q', role: 'user_note', isSecret: false }, jetbrains: { air: { version: 1, customAnswer: true } } } } } } } });
    await p.step();
    return p.said.at(-1).params.requestedSchema;
  };
  const field = (isOther, ...oneOf) => ({ title: 'Which?', _meta: { codex: { isOther, isSecret: false } }, type: 'string', oneOf });
  const schema = await asked(field(true, choice('A'), choice('B')));
  assert.deepEqual(schema.properties.q.oneOf, [choice('A'), choice('B'), other]);
  const form = formSpec(schema);
  assert.deepEqual(form.fields.map((f) => [f.key, f.kind, f.options?.map(([v]) => v)]), [['q', 'choice', ['A', 'B', 'None of the above']], ['q_note', 'text', undefined]], 'P9 draws it');
  assert.deepEqual((await asked(field(true, choice('A'), other))).properties.q.oneOf, [choice('A'), other], 'not twice when Codex adds it');
  assert.deepEqual((await asked(field(false, choice('A')))).properties.q.oneOf, [choice('A')], 'not on a question that takes no other answer');
});

test('fork: an ACP 2 agent is asked for its fork points, its fork capability is passed on, and session/fork names each MCP server\'s transport', async () => {
  const toAgent = new TransformStream(), fromAgent = new TransformStream();
  const p9 = v1Stream({ readable: fromAgent.readable, writable: toAgent.writable });
  const write = p9.writable.getWriter(), agent = fromAgent.writable.getWriter(), read = p9.readable.getReader(), sent = toAgent.readable.getReader();
  await write.write({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: 2, clientCapabilities: helloCapabilities('claude', false, 2) } });
  assert.deepEqual((await sent.read()).value.params.capabilities.session, { cursors: {} });
  agent.write({ jsonrpc: '2.0', id: 1, result: { protocolVersion: 2, info: { name: 'x' }, capabilities: { session: { fork: {} } } } });
  assert.deepEqual((await read.read()).value.result.agentCapabilities.sessionCapabilities.fork, {});
  await write.write({ jsonrpc: '2.0', id: 2, method: 'session/fork', params: { sessionId: 's', cursorId: 'c', cwd: '/w', mcpServers: [{ name: 'p9', command: 'node', args: [], env: [] }] } });
  assert.equal((await sent.read()).value.params.mcpServers[0].type, 'stdio');
});

test('a Codex command reaches P9 without the shell around it: tool row and approval card show it once', async () => {
  const toAgent = new TransformStream(), fromAgent = new TransformStream();
  const p9 = v1Stream({ readable: fromAgent.readable, writable: toAgent.writable });
  const write = p9.writable.getWriter(), agent = fromAgent.writable.getWriter(), read = p9.readable.getReader();
  await write.write({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: 2, clientCapabilities: {} } });
  await (await toAgent.readable.getReader()).read();
  agent.write({ jsonrpc: '2.0', id: 1, result: { protocolVersion: 2, info: { name: 'x' }, capabilities: {} } });
  await read.read();
  const ask = JSON.parse(await readFile(path.join(root, 'test/fixtures/acp/codex.json'), 'utf8'));
  const recorded = (Array.isArray(ask) ? ask : ask.lines ?? ask.messages).map((line) => line.msg).find((msg) => msg?.method === 'session/request_permission');
  assert.match(recorded.params.subject.toolCall.rawInput.command, /^\/bin\/bash -lc '/, 'the recording still has the wrapped command');
  agent.write(recorded);
  const { toolCall } = (await read.read()).value.params;
  assert.equal(toolCall.rawInput.command, 'curl -sI https://example.com');
  assert.equal(askText(toolCall).input, undefined, 'the card does not repeat its title');
  let id = 0;
  for (const [command, want] of [
    ["/bin/bash -lc 'cat a.md'", 'cat a.md'], ['/usr/bin/zsh -lc pwd', 'pwd'], ['bash -c "echo \\"\\$HOME\\" it\'s"', 'echo "$HOME" it\'s'],
    ['bash deploy.sh', 'bash deploy.sh'], ['git status', 'git status'], ["ssh host bash -lc 'ls'", "ssh host bash -lc 'ls'"],
  ]) {
    agent.write({ jsonrpc: '2.0', method: 'session/update', params: { sessionId: 's', update: { sessionUpdate: 'tool_call_update', toolCallId: 't' + (id += 1), title: "Read file 'a.md'", rawInput: { command, cwd: '/w' } } } });
    assert.deepEqual((await read.read()).value.params.update.rawInput, { command: want, cwd: '/w' });
  }
});

test('an agent kept through an update is read as ACP 2 from its first line, and an idle for no prompt of this connection goes on as an old turn\'s end', async () => {
  const p = await v2Pipe(true), idle = (more) => ({ sessionUpdate: 'state_update', state: 'idle', ...more });
  await p.step(idle({ stopReason: 'cancelled' }), idle({ stopReason: 'error', error: { code: 7, message: 'no' } }), { sessionUpdate: 'state_update', state: 'running' });
  assert.deepEqual(p.said.filter((m) => m.method === '_p9/old_answer').map((m) => m.params),
    [{ sessionId: 's', result: { stopReason: 'cancelled' } }, { sessionId: 's', error: { code: 7, message: 'no' } }]);
  // A prompt sent and not yet taken: an idle before that is neither its end nor an old turn's.
  p.said.length = 0;
  p.write.write({ jsonrpc: '2.0', id: 5, method: 'session/prompt', params: { sessionId: 's', prompt: [] } });
  await p.asked.read();
  await p.step(idle());
  assert.ok(!p.said.some((m) => m.method === '_p9/old_answer' || m.id === 5), JSON.stringify(p.said));
});
