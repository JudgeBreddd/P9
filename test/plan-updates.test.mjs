// Live plan updates: an agent sends its plan again each time a step moves on (ACP: each plan update replaces the last).
// The ledger keeps every update; the phone's tail read brings the latest plan even when it is older than the window.
// How /next draws the latest plan: next-live:1333 and next-chat-layout:866; chat-events:110 for the folding.
import test from 'node:test';
import assert from 'node:assert/strict';
import { openLedger } from '../apps/server/ledger.mjs';

const STEPS = ['Read the chat ledger', 'Write the plan test', 'Check it on the phone'];
// The strip's lines after "plan step n": done ✓, in progress ▸, pending ○.
const shown = (n) => STEPS.map((step, i) => (i < n - 1 || n === 3 ? '✓' : i === n - 1 ? '▸' : '○') + step);

// The phone's tail read (ledger.tail) leaves older events out but brings the chat's latest plan along: with the three
// plan updates older than the window, only the newest comes back.
test('live plan: the ledger keeps three plan updates in order; the tail read keeps the latest when they are older than the window', () => {
  const CHAT = '00000000-0000-4000-8000-0000000000e1';
  const ledger = openLedger(':memory:'), add = (type, data) => ledger.append(CHAT, type, data);
  add('user', { text: 'plan' });
  for (const n of [1, 2, 3]) add('update', { sessionUpdate: 'plan', entries: STEPS.map((content, i) => ({ content, status: shown(n)[i][0] })) });
  add('turn-end', { stopReason: 'end_turn' });
  for (let i = 0; i < 5; i++) {
    add('user', { text: 'more ' + i });
    add('update', { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'ok ' + i } });
    add('turn-end', { stopReason: 'end_turn' });
  }
  // The ledger keeps all three plan updates, in the order sent.
  const all = ledger.tail([CHAT], undefined, 1000).events.filter((e) => e.type === 'update' && e.data.sessionUpdate === 'plan');
  assert.deepEqual(all.map((e) => e.data.entries.map((entry) => entry.status).join('')), ['▸○○', '✓▸○', '✓✓✓']);
  const tail = ledger.tail([CHAT], undefined, 2);
  assert.ok(tail.more[CHAT] > 0, 'older events are left out');
  const plans = tail.events.filter((e) => e.type === 'update' && e.data.sessionUpdate === 'plan');
  assert.equal(plans.length, 1);
  assert.deepEqual(plans[0].data.entries.map((entry) => entry.status), ['✓', '✓', '✓']);
});
