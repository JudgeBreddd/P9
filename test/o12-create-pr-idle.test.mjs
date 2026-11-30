import test from 'node:test';
import assert from 'node:assert/strict';
import { start, call, until, events } from './delegate-helpers.mjs';

// #638 (O12 Create PR): a when 'idle' prompt goes only into an idle chat. The agent's own unprompted work would take it in
// at its next step, so it is refused there as during a turn, with nothing held; an idle chat takes it.
test('O12 Create PR: when idle is refused during unprompted work and taken by an idle chat', { timeout: 120000 }, async (t) => {
  const instance = await start(t);
  const chat = (await call(instance, '/chat', 'POST', { provider: 'claude', title: 'Idle only' })).body.conversation;
  assert.equal((await call(instance, `/chat/${chat}/prompt`, 'POST', { text: 'background quiet' })).status, 202);
  await until(instance, (e) => e.conversation === chat && e.type === 'update' && e.data.toolCallId === 'bg-2');
  const r = await call(instance, `/chat/${chat}/prompt`, 'POST', { text: 'idle probe', when: 'idle' });
  assert.deepEqual([r.status, r.body.error, r.body.held], [409, 'turn-running', undefined], 'taken during unprompted work');
  assert.equal((await events(instance, chat)).filter((e) => e.type === 'held' || (e.type === 'user' && /idle probe/.test(JSON.stringify(e.data)))).length, 0, 'held or sent');
  assert.equal((await call(instance, `/chat/${chat}/cancel`, 'POST', {})).status, 200);
  await until(instance, (e) => e.conversation === chat && e.type === 'turn-end' && e.data.unprompted);
  const ok = await call(instance, `/chat/${chat}/prompt`, 'POST', { text: 'idle probe', when: 'idle' });
  assert.equal(ok.status, 202, 'an idle chat refused it: ' + JSON.stringify(ok.body));
});
