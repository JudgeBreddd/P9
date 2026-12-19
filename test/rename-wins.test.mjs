// A resumed session must not change the chat name the user set: the daemon keeps the user's name over the agent's later
// session_info_update title, and its list says which name is the user's. The real daemon and the fake agent ("title <text>"
// sends a session_info_update title). How /next draws a named chat's title: next-live:568.
import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { daemon, http, authenticated, root } from './helpers.mjs';

const fake = path.join(root, 'test/fake-acp-agent.mjs');
const call = (instance, route, method = 'GET', body) => http({ socketPath: path.join(instance.state, 'daemon.sock'), route, method,
  headers: { ...authenticated(instance.credentials), ...(body === undefined ? {} : { 'content-type': 'application/json' }) },
  body: body === undefined ? undefined : JSON.stringify(body) }).then((result) => JSON.parse(result.text));
const until = async (check, what, ms = 15000) => {
  for (const end = Date.now() + ms; Date.now() < end; await new Promise((r) => setTimeout(r, 200))) if (await check()) return;
  assert.fail('timed out: ' + what);
};
const turns = async (instance, id) => (await call(instance, '/chat/events?after=0&only=' + id)).events.filter((e) => e.type === 'turn-end').length;
const say = async (instance, id, text) => { const n = await turns(instance, id); await call(instance, `/chat/${id}/prompt`, 'POST', { text }); await until(async () => (await turns(instance, id)) > n, id + ' answered ' + text); };
const listed = async (instance, id) => (await call(instance, '/chat')).conversations.find((c) => c.id === id);

test('Rename wins: a name the user gave stays over the agent\'s later titles; an unnamed chat takes them', { timeout: 120000 }, async (t) => {
  const instance = await daemon(t, undefined, false, async () => ({ args: ['--acp-override', fake] }));
  const open = async () => (await call(instance, '/chat', 'POST', { provider: 'claude' })).conversation;
  const named = await open(), plain = await open();
  await say(instance, named, 'hello');
  assert.equal((await call(instance, `/chat/${named}/rename`, 'POST', { title: 'My own name' })).title, 'My own name');
  // The agent's title after the rename: the replay order that took the name away.
  await say(instance, named, 'title Agent title');
  await say(instance, plain, 'title Agent plain title');
  assert.equal((await listed(instance, named)).title, 'My own name');
  assert.equal((await listed(instance, plain)).title, 'Agent plain title');

  // Another agent title later leaves the name; an unnamed chat still follows its agent.
  await say(instance, named, 'title Agent title again');
  await say(instance, plain, 'title Agent plain title two');
  assert.equal((await listed(instance, named)).title, 'My own name');
  assert.equal((await listed(instance, plain)).title, 'Agent plain title two');
  // The list says which name is the user's (a tailed replay can leave the renamed event out).
  assert.equal((await listed(instance, named)).named, true);
  assert.equal((await listed(instance, plain)).named, false);
});
