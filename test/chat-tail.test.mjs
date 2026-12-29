import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { mkdir } from 'node:fs/promises';
import { ledgerPath, remoteDaemon } from './helpers.mjs';
import { chatRoutes } from '../apps/desktop/chat-routes.mjs';
import { openLedger } from '../apps/server/ledger.mjs';

const BIG = '00000000-0000-4000-8000-0000000000d1';

// O251: a message still held from early in a long turn comes along when the tail leaves it out; one a later user event
// took, or an unheld named, does not.
test('O251: the tail read keeps a message still held from early in a long turn', () => {
  const ledger = openLedger(':memory:'), add = (type, data) => ledger.append(BIG, type, data);
  add('user', { text: 'go' });
  add('held', { id: 'h1', text: 'still waiting', when: 'auto' }); add('held', { id: 'h2', text: 'taken', when: 'auto' }); add('held', { id: 'h3', text: 'refused', when: 'auto' });
  add('held-text', { id: 'h1', text: 'still waiting, first edit' }); add('held-text', { id: 'h1', text: 'still waiting, second edit' }); add('held-text', { id: 'h2', text: 'taken, edited' });
  add('unheld', { id: 'h3', text: 'refused', why: 'refused' }); add('user', { text: 'taken', held: ['h2'] });
  for (let i = 0; i < 40; i++) add('update', { sessionUpdate: 'tool_call', toolCallId: 't' + i, title: 'step' });
  add('held-text', { id: 'h1', text: 'still waiting, edited' }); add('update', { sessionUpdate: 'tool_call', toolCallId: 'tz', title: 'step' }); // edits on both sides of the cut
  const result = ledger.tail([BIG], undefined, 5);
  assert.deepEqual(result.events.filter((event) => event.type === 'held-text').map((event) => event.data.text), ['still waiting, edited'], 'A2 step 3: a waiting one keeps its newest edit only');
  assert.ok(result.more[BIG] > 0, 'the held events are older than the kept blocks');
  assert.deepEqual(result.events.filter((event) => event.type === 'held').map((event) => event.data.id), ['h1']);
  // A read up to an earlier cursor sees h1 still held though it is taken later, and a message that only mentions the id takes nothing.
  const at = result.cursor; add('user', { text: 'about h1' });
  for (let i = 0; i < 40; i++) add('update', { sessionUpdate: 'tool_call', toolCallId: 'u' + i, title: 'step' });
  assert.deepEqual(ledger.tail([BIG], undefined, 5).events.filter((event) => event.type === 'held').map((event) => event.data.id), ['h1'], 'text naming the id is not a release');
  add('user', { text: 'still waiting', held: ['h1'] });
  for (let i = 0; i < 40; i++) add('update', { sessionUpdate: 'tool_call', toolCallId: 'v' + i, title: 'step' });
  assert.deepEqual(ledger.tail([BIG], undefined, 5).events.filter((event) => event.type === 'held'), [], 'taken now');
  assert.deepEqual(ledger.tail([BIG], at, 5).events.filter((event) => event.type === 'held').map((event) => event.data.id), ['h1'], 'held at the earlier cursor');
});

// An approval or question still open (the chat list's waiting rule: asked since the last turn's end, not answered) comes
// along when the tail leaves it out; one answered, one from an ended turn, and one answered only after the read's cursor do not.
test('the tail read carries an approval still open from before the cut, by the chat list waiting rule', () => {
  const ledger = openLedger(':memory:'), add = (type, data) => ledger.append(BIG, type, data);
  const steps = (n, p) => { for (let i = 0; i < n; i++) add('update', { sessionUpdate: 'tool_call', toolCallId: p + i, title: 'step' }); };
  add('user', { text: 'one' }); add('approval', { request: 'old' }); add('turn-end', { stopReason: 'end_turn' });
  add('user', { text: 'two' }); add('approval', { request: 'open' }); add('question', { request: 'done' }); add('answered', { request: 'done' }); add('question', { request: 'late' });
  steps(40, 't');
  const asks = (result) => result.events.filter((event) => event.type === 'approval' || event.type === 'question').map((event) => event.data.request);
  const result = ledger.tail([BIG], undefined, 5);
  assert.ok(result.more[BIG] > 0, 'the asks are older than the kept blocks');
  assert.deepEqual(asks(result), ['open', 'late']);
  const at = result.cursor; add('answered', { request: 'late' }); steps(40, 'u');
  assert.deepEqual(asks(ledger.tail([BIG], undefined, 5)), ['open'], 'answered now');
  assert.deepEqual(asks(ledger.tail([BIG], at, 5)), ['open', 'late'], 'still open at the earlier cursor');
  add('turn-end', { stopReason: 'end_turn' }); steps(40, 'v');
  assert.deepEqual(asks(ledger.tail([BIG], undefined, 5)), [], 'the turn ended');
});

// O249: the slash-command list from before the cut is found by its top-level kind; a later tool whose output holds the same
// words is not taken for it.
test('O249: the tail read carries the real slash-command list from before the cut, not a tool naming its kind', () => {
  const ledger = openLedger(':memory:'), add = (type, data) => ledger.append(BIG, type, data);
  add('user', { text: 'go' });
  add('update', { sessionUpdate: 'available_commands_update', availableCommands: [{ name: 'a' }, { name: 'b' }] });
  add('update', { sessionUpdate: 'tool_call', toolCallId: 'decoy', title: 'grep', rawOutput: { sessionUpdate: 'available_commands_update' } });
  for (let i = 0; i < 40; i++) add('update', { sessionUpdate: 'tool_call', toolCallId: 't' + i, title: 'step' });
  const result = ledger.tail([BIG], undefined, 5);
  assert.ok(result.more[BIG] > 0, 'both are older than the kept blocks');
  const lists = result.events.filter((event) => event.data?.sessionUpdate === 'available_commands_update');
  assert.equal(lists.length, 1, 'one list');
  assert.equal(lists[0].data.availableCommands?.length, 2, 'the real list');
  assert.ok(!result.events.some((event) => event.data?.toolCallId === 'decoy'), 'the tool is before the cut and stays out');
});

// P20: the tail read counts blocks as the phone draws them: a run of streamed chunks is one block, bookkeeping
// updates are none, and the latest message from the user comes along when the kept blocks hold none (O251).
test('P20: the tail read counts a chunk run as one block and carries the latest message', () => {
  const ledger = openLedger(':memory:'), add = (type, data) => ledger.append(BIG, type, data);
  const chunk = (sessionUpdate, text) => add('update', { sessionUpdate, content: { type: 'text', text } });
  add('card', { id: 'c', kind: 'note', text: 'Pinned early' });
  add('user', { text: 'one' }); chunk('agent_message_chunk', 'a'); chunk('agent_message_chunk', 'a'); add('turn-end', { stopReason: 'end_turn' });
  add('user', { text: 'two' }); chunk('agent_thought_chunk', 't'); add('update', { sessionUpdate: 'usage_update', used: 1, size: 9 });
  chunk('agent_message_chunk', 'b'); chunk('agent_message_chunk', 'b'); chunk('agent_message_chunk', 'b'); add('turn-end', { stopReason: 'end_turn' });
  const texts = (result) => result.events.map((event) => event.data.text ?? event.data.content?.text);
  const three = ledger.tail([BIG], undefined, 3);
  assert.deepEqual(texts(three), ['Pinned early', undefined, 'two', 't', undefined, 'b', 'b', 'b', undefined], 'three blocks: two, the thought, the three b chunks as one; the early card comes along');
  assert.ok(three.more[BIG] > 0, 'older events are left out, so more says where the kept ones start');
  // O251: one block is the last block, and the latest message comes along with the early events, so the turn reads as its own.
  assert.deepEqual(texts(ledger.tail([BIG], undefined, 1)), ['Pinned early', 'two', undefined, 'b', 'b', 'b', undefined], 'one block: the usage update and the b run, with the message it answers');
  const all = ledger.tail([BIG], undefined, 10);
  assert.equal(all.events.length, 12); assert.equal(all.more[BIG], undefined);
  assert.equal(all.cursor, 12);
});

test('the tail read is refused with no chat named or a size out of range', { timeout: 60000 }, async (t) => {
  const server = await remoteDaemon(t, {});
  const status = async (query) => (await server.desk('/chat/events?after=0' + query)).status;
  assert.deepEqual([await status('&tail=5'), await status('&tail=0&only=' + BIG), await status('&tail=201&only=' + BIG), await status('&tail=x&only=' + BIG)], [400, 400, 400, 400]);
  assert.equal(await status('&tail=5&only=' + BIG), 200, 'a good tail read is answered');
});

test('a page that says so is told it is a full page behind, with no events; one that does not gets the page, as an older one expects', { timeout: 60000 }, async (t) => {
  const server = await remoteDaemon(t, { setup: async (paths) => {
    const file = ledgerPath(paths); await mkdir(path.dirname(file), { recursive: true, mode: 0o700 });
    const ledger = openLedger(file); for (let i = 0; i < 600; i++) ledger.append(BIG, 'note', { text: 'n' + i }); ledger.db.close();
    return {};
  } });
  const read = async (query) => { const { body } = await server.desk(chatRoutes([]).events(query)[1]); return [body.events.length, body.far]; };
  assert.deepEqual(await read({ after: 0, far: true }), [0, true], 'the live poll');
  assert.deepEqual(await read({ after: 0, only: [BIG], far: true }), [0, true], 'one chat\'s own read');
  assert.deepEqual(await read({ after: 0 }), [500, undefined], 'an older page');
  const [near, far] = await read({ after: 550, only: [BIG], far: true });
  assert.ok(near >= 50 && far === undefined, 'less than a page behind: the events');
  assert.equal((await read({ after: 0, only: [BIG], tail: 5, far: true }))[1], undefined, 'a tail read is never far');
});
