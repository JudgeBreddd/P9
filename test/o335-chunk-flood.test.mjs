// A model streaming its thinking a token at a time (thousands of updates a minute) stored each token as its own
// event, so every window fell a page behind and drew "Loading this chat…" again and again. The daemon holds a run of
// text chunks up to 250 ms and stores it as one event. The daemon half, on the fake agent: /next catches up from the
// current state (live-store.mjs), tested in next-live.
import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { daemon, http, authenticated, ledgerPath, root } from './helpers.mjs';
const fake = path.join(root, 'test/fake-acp-agent.mjs');
const N = 5000;
const call = (instance, route, method = 'GET', body) => http({ socketPath: instance.credentials.socketPath, route, method,
  headers: { ...authenticated(instance.credentials), ...(body === undefined ? {} : { 'content-type': 'application/json' }) },
  body: body === undefined ? undefined : JSON.stringify(body) }).then((result) => JSON.parse(result.text));
const until = async (check, what, ms = 60000) => {
  for (const end = Date.now() + ms; Date.now() < end; await new Promise((resolve) => setTimeout(resolve, 200))) if (await check()) return;
  assert.fail('timed out: ' + what);
};
const ledger = (t, instance) => { const db = new DatabaseSync(ledgerPath(instance), { timeout: 5000 }); t.after(() => db.close()); return db; };
// The chat's stored events after its prompt, as [kind, text] (text only for chunks).
const stored = (db, id) => db.prepare('SELECT type, data FROM events WHERE conversation = ? ORDER BY cursor').all(id).map((row) => {
  const data = JSON.parse(row.data);
  return row.type === 'update' ? [data.sessionUpdate, data.content?.text ?? data.toolCallId] : [row.type];
});

test('5,000 one-token thought chunks are stored as a few events and read back whole, in order', { timeout: 240000 }, async (t) => {
  const instance = await daemon(t, undefined, false, async () => ({ args: ['--acp-override', fake] }));
  const id = (await call(instance, '/chat', 'POST', { provider: 'claude' })).conversation;
  const db = ledger(t, instance);
  await call(instance, '/chat/' + id + '/prompt', 'POST', { text: 'flood ' + N });
  await until(() => stored(db, id).some(([kind]) => kind === 'turn-end'), 'the turn ends');
  const thoughts = stored(db, id).filter(([kind]) => kind === 'agent_thought_chunk');
  assert.equal(thoughts.map(([, text]) => text).join(''), Array.from({ length: N }, (_, i) => 't' + i + ' ').join(''), 'the stored thinking is every token, in order');
  assert.ok(thoughts.length <= 100, 'a few events, not one per token: ' + thoughts.length);
  // Read back through the API a window uses: the same text, whole.
  const all = [];
  for (let after = 0, page; (page = await call(instance, '/chat/events?after=' + after + '&only=' + id)).events.length; after = page.cursor) all.push(...page.events);
  assert.equal(all.filter((e) => e.data?.sessionUpdate === 'agent_thought_chunk').map((e) => e.data.content.text).join(''), thoughts.map(([, text]) => text).join(''));
  assert.ok(all.some((e) => e.data?.content?.text?.includes('flood done')), 'the reply after the thinking is stored');
});

test('Text chunks either side of a tool call stay on their side, each run one event', { timeout: 60000 }, async (t) => {
  const instance = await daemon(t, undefined, false, async () => ({ args: ['--acp-override', fake] }));
  const id = (await call(instance, '/chat', 'POST', { provider: 'claude' })).conversation;
  const db = ledger(t, instance);
  await call(instance, '/chat/' + id + '/prompt', 'POST', { text: 'chunks around tool' });
  await until(() => stored(db, id).some(([kind]) => kind === 'turn-end'), 'the turn ends');
  // Each run's joined text, not its exact events: a run whose pieces arrive more than 250 ms apart is stored as more events.
  const runs = stored(db, id).filter(([kind]) => kind.startsWith('agent_') || kind === 'tool_call' || kind === 'turn-end')
    .reduce((all, [kind, text]) => { const last = all.at(-1); if (kind.startsWith('agent_') && last?.[0] === kind) last[1] += text; else all.push(text === undefined ? [kind] : [kind, text]); return all; }, []);
  assert.deepEqual(runs, [['agent_thought_chunk', 'ab'], ['tool_call', 'between'], ['agent_thought_chunk', 'cd'], ['agent_message_chunk', 'ef'], ['agent_thought_chunk', 'g'], ['turn-end']]);
  // A join never makes a "Warning: " start that no piece had, and no merged reply is longer than read_chat returns of one
  // event (20,000 characters). Compared as text and limits, not exact events, so a slow run (more, shorter runs) passes.
  const other = (await call(instance, '/chat', 'POST', { provider: 'claude' })).conversation;
  await call(instance, '/chat/' + other + '/prompt', 'POST', { text: 'split warning and long' });
  await until(() => stored(db, other).some(([kind]) => kind === 'turn-end'), 'the second turn ends');
  const said = stored(db, other).filter(([kind]) => kind === 'agent_message_chunk' || kind === 'tool_call').map(([kind, text]) => kind === 'tool_call' ? '|' : text);
  assert.equal(said.join(''), 'Warning: disk is low\n\nfine|' + 'a'.repeat(12000) + 'b'.repeat(12000), 'every piece stored, in order');
  assert.ok(said.every((text) => !text.startsWith('Warning: ')), 'a stored reply starts with "Warning: ": ' + JSON.stringify(said.map((text) => text.slice(0, 20))));
  assert.ok(said.every((text) => text.length <= 20000), 'a stored reply is over 20,000 characters: ' + said.map((text) => text.length));
  // A lowercase "warning: " made by a join is still a warning to the preview's query (its LIKE ignores case): the pieces
  // stay apart, and the chat's preview is the reply.
  const lower = (await call(instance, '/chat', 'POST', { provider: 'claude' })).conversation;
  await call(instance, '/chat/' + lower + '/prompt', 'POST', { text: 'split lowercase warning' });
  await until(() => stored(db, lower).some(([kind]) => kind === 'turn-end'), 'the third turn ends');
  const pieces = stored(db, lower).filter(([kind]) => kind === 'agent_message_chunk').map(([, text]) => text);
  const listed = await call(instance, '/chat'), row = (listed.conversations || listed).find((c) => c.id === lower);
  console.log('lowercase warning: stored ' + JSON.stringify(pieces) + ', preview ' + JSON.stringify(row?.preview));
  assert.equal(pieces.join(''), 'warning: disk is low', 'every piece stored, in order');
  assert.ok(pieces.every((text) => !/^warning: /i.test(text)), 'a join made a stored reply the preview takes for a warning');
  assert.equal(row?.preview, 'warning: disk is low', 'the chat\'s preview is its reply');
  });
