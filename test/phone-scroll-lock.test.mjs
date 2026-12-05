import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { remoteDaemon } from './helpers.mjs';
import { phone } from './phone-c16-helpers.mjs';

// The bottom lock waits for the reader: content that grows while a finger is on the chat does not pull it to the bottom
// under the finger (iOS Safari showed that as the chat jumping back and forth); once the finger is up and the chat is
// still, it goes to the bottom.
const A = '00000000-0000-4000-8000-0000000000a1';
function seed(server, id, events) {
  const ledger = new DatabaseSync(path.join(server.directory, '.local', 'state', 'p9-foundation', 'p9.db'), { timeout: 5000 });
  ledger.prepare('INSERT INTO conversations (id, provider, title, state, created) VALUES (?, ?, ?, ?, ?)').run(id, 'claude', 'Chat A', 'idle', Date.now());
  const event = ledger.prepare('INSERT INTO events (conversation, type, data, at) VALUES (?, ?, ?, ?)');
  ledger.exec('BEGIN'); for (const [type, data] of events) event.run(id, type, JSON.stringify(data), Date.now()); ledger.exec('COMMIT'); ledger.close();
}
const turn = (text) => [['user', { text }], ['update', { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Reply to ' + text } }], ['turn-end', { stopReason: 'end_turn' }]];
const gap = (page) => page.evaluate(() => { const body = document.querySelector('#chatBody'); return Math.round(body.scrollHeight - body.scrollTop - body.clientHeight); });

test('Phone bottom lock does not move the chat under a finger, and goes to the bottom once it lifts', { timeout: 120000 }, async (t) => {
  const server = await remoteDaemon(t, {});
  seed(server, A, Array.from({ length: 12 }, (_, i) => turn('message ' + i + ' ' + 'word '.repeat(40))).flat());
  const { page } = await phone(t, server);
  await page.waitForSelector('h1:text("Chats")');
  await page.goto(server.origin + '/phone/#chat=' + A);
  await page.waitForSelector('#events > *', { timeout: 15000 });
  await page.waitForFunction(() => { const body = document.querySelector('#chatBody'); return body.scrollHeight > body.clientHeight + 200 && body.scrollHeight - body.scrollTop - body.clientHeight < 2; }, null, { timeout: 15000 });
  // The test's block below is not the page's own, so a redraw would drop it: start once the chat has not redrawn for 1 s
  // (the folder line and the first reads come in after the chat opens).
  await page.evaluate(() => new Promise((resolve) => { let timer = setTimeout(done, 1000); function done() { observer.disconnect(); resolve(); }
    const observer = new MutationObserver(() => { clearTimeout(timer); timer = setTimeout(done, 1000); }); observer.observe(document.querySelector('#events'), { childList: true, subtree: true, characterData: true }); }));
  // A finger goes down and drags the chat 40 px up, inside the lock's 80 px.
  await page.evaluate(() => { const body = document.querySelector('#chatBody'); body.dispatchEvent(new Event('touchstart')); body.scrollTop = body.scrollHeight - body.clientHeight - 40; });
  await page.waitForTimeout(100);
  // The agent writes: the chat grows by 300 px while the finger is still down.
  const before = await gap(page);
  const grew = await page.evaluate(() => { const body = document.querySelector('#chatBody'), height = body.scrollHeight, grow = document.createElement('div'); grow.style.height = '300px'; grow.id = 'grown'; document.querySelector('#events').append(grow); return body.scrollHeight - height; });
  await page.waitForTimeout(600);
  assert.ok(await page.locator('#grown').count(), 'a redraw dropped the test block; the hold was not tested');
  const held = await gap(page);
  assert.ok(Math.abs(held - (before + grew)) <= 2, 'the chat moved under the finger: ' + held + ' px from the bottom, expected ' + (before + grew));
  await page.evaluate(() => document.querySelector('#chatBody').dispatchEvent(new Event('touchend')));
  await page.waitForFunction(() => { const body = document.querySelector('#chatBody'); return body.scrollHeight - body.scrollTop - body.clientHeight < 2; }, null, { timeout: 3000 });
  console.log('PASS: ' + held + ' px from the bottom while the finger was down, at the bottom after it lifted');
});
