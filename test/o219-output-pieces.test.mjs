// A Codex (ACP v2) command's streamed output reaches the ledger as pieces, each once, marked _meta['p9/append']
// (apps/server/acp-v2.mjs). How a chat adds them up is chat-events' test; this is the daemon half, on the fake v2 agent.
import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { daemon, http, authenticated, root } from './helpers.mjs';

const fake = path.join(root, 'test/fake-acp-v2-agent.mjs');
const call = (instance, route, method = 'GET', body) => http({ socketPath: path.join(instance.state, 'daemon.sock'), route, method,
  headers: { ...authenticated(instance.credentials), ...(body === undefined ? {} : { 'content-type': 'application/json' }) },
  body: body === undefined ? undefined : JSON.stringify(body) }).then((result) => JSON.parse(result.text));
const until = async (check, what, ms = 15000) => {
  for (const end = Date.now() + ms; Date.now() < end; await new Promise((resolve) => setTimeout(resolve, 200))) if (await check()) return;
  assert.fail('timed out: ' + what);
};

test('a streamed command\'s pieces are stored once each, in order, marked as pieces', { timeout: 120000 }, async (t) => {
  const instance = await daemon(t, undefined, false, async () => ({ args: ['--acp-override', fake] }));
  const id = (await call(instance, '/chat', 'POST', { provider: 'codex' })).conversation;
  await call(instance, '/chat/' + id + '/prompt', 'POST', { text: 'stream' });
  let events = [];
  await until(async () => (events = (await call(instance, '/chat/events?after=0&only=' + id)).events).some((e) => e.type === 'turn-end'), 'the turn ends');
  const rows = events.filter((e) => e.data?.toolCallId === 'exec-3' && e.data.content?.some((c) => c.type === 'content'));
  assert.deepEqual(rows.map((e) => [e.data.content[0].content.text, e.data._meta?.['p9/append']]), [['one\n', true], ['two\nthree\n', true]], 'the ledger has each piece once');
});
