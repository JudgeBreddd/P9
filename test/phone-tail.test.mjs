import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { remoteDaemon } from './helpers.mjs';
import { phone } from './phone-c16-helpers.mjs';
import { openLedger } from '../apps/server/ledger.mjs';

const BIG = '00000000-0000-4000-8000-0000000000d1', TURNS = 450;
// A screenshot goes out in the log (P9_SHOT name base64), as agent-setup.test.mjs does.
const shot = async (page, name) => { const png = await page.screenshot({ type: 'png' }); if (!process.env.GITHUB_ACTIONS) console.log('P9_SHOT ' + name + ' ' + png.toString('base64')); };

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

// A running chat as long as the longest real one: TURNS turns of a message, 40 streamed chunks, a tool call; a card,
// a plan and a mode early on, which the chat screen still shows.
function seedBig(server) {
  const db = new DatabaseSync(path.join(server.directory, '.local', 'state', 'p9-foundation', 'p9.db'), { timeout: 5000 });
  db.prepare('INSERT INTO conversations (id, provider, title, state, created) VALUES (?, ?, ?, ?, ?)').run(BIG, 'claude', 'Long chat', 'idle', Date.now());
  const event = db.prepare('INSERT INTO events (conversation, type, data, at) VALUES (?, ?, ?, ?)'), at = Date.now(), filler = 'x'.repeat(480) + ' ';
  db.exec('BEGIN');
  event.run(BIG, 'card', JSON.stringify({ id: 'k1', kind: 'note', text: 'Pinned at the start' }), at);
  event.run(BIG, 'update', JSON.stringify({ sessionUpdate: 'plan', entries: [{ status: 'completed', content: 'Read' }, { status: 'pending', content: 'Write' }] }), at);
  for (let turn = 0; turn < TURNS; turn++) {
    event.run(BIG, 'user', JSON.stringify({ text: 'Question ' + turn }), at);
    for (let i = 0; i < 40; i++) event.run(BIG, 'update', JSON.stringify({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: (i ? '' : 'Reply ' + turn + ' ') + filler } }), at);
    event.run(BIG, 'update', JSON.stringify({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'end of ' + turn } }), at);
    event.run(BIG, 'update', JSON.stringify({ sessionUpdate: 'tool_call', toolCallId: 't' + turn, title: 'Tool ' + turn, status: 'completed' }), at);
    event.run(BIG, 'turn-end', JSON.stringify({ stopReason: 'end_turn' }), at);
  }
  db.exec('COMMIT');
  db.close();
}

test('P20: a long chat opens on its newest messages; Load earlier adds the next ones above and keeps the place', { timeout: 300000 }, async (t) => {
  const server = await remoteDaemon(t, {});
  seedBig(server);
  const { page } = await phone(t, server);
  await page.evaluate((id) => history.replaceState(null, '', '#chat=' + id), BIG);
  // A phone on a good mobile link: 20 Mbit/s down, 50 ms each way. Every byte of chat events read is counted.
  const cdp = await page.context().newCDPSession(page);
  await cdp.send('Network.enable');
  await cdp.send('Network.emulateNetworkConditions', { offline: false, latency: 50, downloadThroughput: 2.5e6, uploadThroughput: 1e6 });
  let bytes = 0;
  page.on('response', async (response) => { if (response.url().includes('/chat/events')) bytes += (await response.body().catch(() => '')).length; });
  const started = Date.now();
  await page.reload();
  const last = 'end of ' + (TURNS - 1);
  await page.waitForFunction((text) => document.querySelector('#events')?.textContent.includes(text), last, { timeout: 120000 });
  const paint = Date.now() - started;
  console.log('P20 first paint of a ' + (TURNS * 44 + 2) + '-event chat: ' + paint + ' ms, ' + Math.round(bytes / 1024) + ' KB of events');
  const count = () => page.locator('#events > article').count(), first = await count();
  assert.ok(first > 0 && first <= 40, 'about the last 30 blocks are shown, not ' + first);
  await page.waitForSelector('#earlier', { state: 'visible', timeout: 5000 });
  await page.waitForFunction(() => document.querySelector('#chips')?.textContent.includes('Plan 1/2'), null, { timeout: 5000 });
  await shot(page, 'p20-first-paint');
  // The reader goes to the top and taps Load earlier: older blocks come in above, and what was on screen stays put.
  await page.evaluate(() => { document.querySelector('#chatBody').scrollTop = 0; });
  await page.waitForTimeout(300); await shot(page, 'p20-button');
  const oldest = page.locator('#events > article').first(), mark = (await oldest.textContent()).slice(0, 40), before = (await oldest.boundingBox()).y;
  await page.click('#earlier');
  await page.waitForFunction((n) => document.querySelectorAll('#events > article').length > n, first, { timeout: 10000 });
  const kept = page.locator('#events > article', { hasText: mark }).first(), after = (await kept.boundingBox()).y;
  assert.ok(Math.abs(after - before) < 3, 'the block on screen moved from ' + before + ' to ' + after);
  assert.ok(await count() > first + 20, 'the next batch came in: ' + first + ' then ' + await count());
  await page.evaluate(() => { document.querySelector('#chatBody').scrollTop -= 400; });
  await shot(page, 'p20-load-earlier');
  // The route refuses a tail with no chat named, or out of range.
  const status = (query) => page.evaluate((q) => fetch('/chat/events?after=0' + q).then((r) => r.status), query);
  assert.deepEqual([await status('&tail=5'), await status('&tail=0&only=' + BIG), await status('&tail=201&only=' + BIG), await status('&tail=x&only=' + BIG)], [400, 400, 400, 400]);
  console.log('PASS P20: ' + first + ' blocks first, ' + await count() + ' after Load earlier; the place held (' + before + ' then ' + after + ')');
});

test('phone displays a resume restore notice', { timeout: 120000 }, async (t) => {
  const server = await remoteDaemon(t, {});
  const db = new DatabaseSync(path.join(server.directory, '.local', 'state', 'p9-foundation', 'p9.db'), { timeout: 5000 });
  db.prepare('INSERT INTO conversations (id, provider, title, state, created) VALUES (?, ?, ?, ?, ?)').run(BIG, 'claude', 'Resume', 'idle', Date.now());
  const event = db.prepare('INSERT INTO events (conversation, type, data, at) VALUES (?, ?, ?, ?)');
  event.run(BIG, 'user', JSON.stringify({ text: 'hello' }), Date.now());
  event.run(BIG, 'resumed', JSON.stringify({ session: 'fake', restoreNotice: ['Model: Default', 'Mode: Manual'] }), Date.now());
  event.run(BIG, 'turn-end', JSON.stringify({ stopReason: 'end_turn' }), Date.now());
  db.close();
  const { page } = await phone(t, server);
  await page.evaluate((id) => history.replaceState(null, '', '#chat=' + id), BIG);
  await page.reload();
  await page.locator('#events', { hasText: 'Could not restore Model: Default, Mode: Manual' }).waitFor({ timeout: 20000 });
});
