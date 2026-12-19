// A call whose update is over the daemon's 64 KB keeps its input in the ledger and drops its raw output. Real daemon,
// fake v1 agent. How /next draws a long call (the whole command, the output's ends, the cut said) is tested in next-live.
import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { daemon, http, authenticated, root } from './helpers.mjs';

const fake = path.join(root, 'test/fake-acp-agent.mjs');
const call = (instance, route, method = 'GET', body) => http({ socketPath: path.join(instance.state, 'daemon.sock'), route, method,
  headers: { ...authenticated(instance.credentials), ...(body === undefined ? {} : { 'content-type': 'application/json' }) },
  body: body === undefined ? undefined : JSON.stringify(body) }).then((result) => JSON.parse(result.text));
const until = async (check, what, ms = 15000) => {
  for (const end = Date.now() + ms; Date.now() < end; await new Promise((resolve) => setTimeout(resolve, 200))) if (await check()) return;
  assert.fail('timed out: ' + what);
};

test('A tool call update over 64 KB is cut in the ledger: its input kept, its raw output dropped', { timeout: 120000 }, async (t) => {
  const instance = await daemon(t, undefined, false, async () => ({ args: ['--acp-override', fake] }));
  const id = (await call(instance, '/chat', 'POST', { provider: 'claude' })).conversation;
  await call(instance, '/chat/' + id + '/prompt', 'POST', { text: 'long call' });
  let events = [];
  await until(async () => (events = (await call(instance, '/chat/events?after=0&only=' + id)).events).some((e) => e.type === 'turn-end'), 'the turn ends');
  const huge = events.find((e) => e.data?.toolCallId === 'huge');
  assert.ok(huge.data.truncated > 64 * 1024, 'the oversized update was cut');
  assert.deepEqual([huge.data.rawInput, huge.data.rawOutput], [{ command: 'cat big.log' }, undefined], 'its input is kept, its raw output dropped');
});
