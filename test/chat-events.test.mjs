// chat-events.mjs alone: one daemon event applied to one chat's state, with no window around it, the way /next uses it.
import test from 'node:test';
import assert from 'node:assert/strict';
import { applyEvent, replay } from '../apps/web/src/chat-events.mjs';

const chat = () => ({ id: 'c1', agent: 'claude', state: 'running', events: [], held: [] });
const up = (d, at = 1) => ({ conversation: 'c1', type: 'update', data: d, at });

test('chat-events: a tool call, its streamed pieces and its end make one row', () => {
  const s = chat();
  applyEvent(s, up({ sessionUpdate: 'tool_call', toolCallId: 't1', title: 'Run ls', kind: 'execute', status: 'in_progress' }));
  applyEvent(s, up({ sessionUpdate: 'tool_call_update', toolCallId: 't1', content: [{ type: 'content', content: { type: 'text', text: 'a\n' } }], _meta: { 'p9/append': true } }));
  applyEvent(s, up({ sessionUpdate: 'tool_call_update', toolCallId: 't1', content: [{ type: 'content', content: { type: 'text', text: 'b\n' } }], _meta: { 'p9/append': true } }));
  applyEvent(s, up({ sessionUpdate: 'tool_call_update', toolCallId: 't1', status: 'completed' }));
  const rows = s.events.filter((e) => e.t === 'tool');
  assert.equal(rows.length, 1);
  assert.deepEqual([rows[0].title, rows[0].status, rows[0].output], ['Run ls', 'completed', 'a\nb\n']);
});

test('chat-events: a call sent again after a compaction keeps its one row; an update before its call waits for it', () => {
  const s = chat();
  applyEvent(s, up({ sessionUpdate: 'tool_call_update', toolCallId: 't2', status: 'completed' }));
  assert.equal(s.events.length, 0, 'nothing drawn for a call not loaded yet');
  applyEvent(s, up({ sessionUpdate: 'tool_call', toolCallId: 't2', title: 'Read a.md', status: 'pending' }));
  applyEvent(s, up({ sessionUpdate: 'tool_call', toolCallId: 't2', title: 'Read a.md', status: 'pending' }));
  const rows = s.events.filter((e) => e.t === 'tool');
  assert.equal(rows.length, 1, 'the repeat is not drawn twice');
  assert.equal(rows[0].status, 'completed', 'the early update went on the row when it was drawn');
});

test('chat-events: reply pieces join; a turn end settles the chat, returns it and calls the window hooks', () => {
  const s = chat(), calls = [];
  const on = Object.fromEntries(['turn', 'usage', 'queue', 'deleted', 'lists', 'modes', 'commands', 'macroList'].map((k) => [k, () => calls.push(k)]));
  applyEvent(s, { conversation: 'c1', type: 'user', data: { text: 'hi' }, at: 1 }, undefined, on);
  applyEvent(s, up({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Hel' } }), undefined, on);
  applyEvent(s, up({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'lo' } }), undefined, on);
  assert.equal(applyEvent(s, { conversation: 'c1', type: 'turn-end', data: { stopReason: 'end_turn' }, at: 2 }, undefined, on), s);
  assert.deepEqual(s.events.map((e) => [e.t, e.text]), [['user', 'hi'], ['agent', 'Hello']]);
  assert.equal(s.working, false);
  assert.deepEqual(calls, ['turn', 'usage', 'queue']);
  // Older blocks (into) count no turn, set no shared model list and remove nothing; the other hooks still run.
  const old = chat(); calls.length = 0;
  const ev = (type, data) => applyEvent(old, { conversation: 'c1', type, data, at: 0 }, old, on);
  ev('user', { text: 'before', macro: 'm1' });
  ev('config', { modes: [{ id: 'default' }], model: { options: [{ value: 'a' }] } });
  ev('update', { sessionUpdate: 'available_commands_update', availableCommands: [{ name: 'x' }] });
  ev('turn-end', { stopReason: 'end_turn' });
  ev('deleted', {});
  assert.deepEqual(calls, ['macroList', 'modes', 'commands', 'usage', 'queue']);
  calls.length = 0;
  applyEvent(s, { conversation: 'c1', type: 'deleted', data: {}, at: 3 }, undefined, on);
  assert.deepEqual(calls, ['deleted']);
});

test('chat-events: a history replay keeps a pick an older report did not offer, and checks it once against the last report', () => {
  const o = (...v) => v.map(x => ({ value: x }));
  const cfg = (current, pickers) => ({ conversation: 'c1', type: 'config', data: { model: { current, options: o('a', 'b') }, pickers }, at: 1 });
  const eff = { id: 'effort', current: 'high', options: o('low', 'high') };
  const run = (last) => { const s = { ...chat(), modelPick: 'b', pick: { effort: 'low' } }; replay(s, () => { applyEvent(s, cfg('a', [])); applyEvent(s, last); }); return s; };
  let s = run(cfg('a', [eff]));
  assert.deepEqual([s.modelPick, s.pick], ['b', { effort: 'low' }], 'the last report offers both: both stay');
  s = run(cfg('b', []));
  assert.deepEqual([s.modelPick, s.pick], [null, {}], 'the last report is on b and offers no effort: both end');
});
