// The agent changing its own mode (an approved plan leaves plan mode): the chat's mode event, what the header and the
// phone show, follows it. The real daemon and the fake agent ("own-mode <id>" sends current_mode_update).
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
const events = async (instance, id) => (await call(instance, '/chat/events?after=0&only=' + id)).events;
const say = async (instance, id, text) => {
  const n = (await events(instance, id)).filter((e) => e.type === 'turn-end').length;
  await call(instance, `/chat/${id}/prompt`, 'POST', { text });
  await until(async () => (await events(instance, id)).filter((e) => e.type === 'turn-end').length > n, id + ' answered ' + text);
};
const lastMode = async (instance, id) => (await events(instance, id)).filter((e) => e.type === 'mode').at(-1)?.data?.mode;

test('the agent leaving plan mode on its own: the chat\'s mode follows it; a helper agent\'s and an unknown mode are ignored', { timeout: 60000 }, async (t) => {
  const instance = await daemon(t, undefined, false, async () => ({ args: ['--acp-override', fake] }));
  const id = (await call(instance, '/chat', 'POST', { provider: 'claude' })).conversation;
  await say(instance, id, 'hello');
  await say(instance, id, 'own-mode plan');
  assert.equal(await lastMode(instance, id), 'plan', 'the agent entering plan mode shows Plan');
  await say(instance, id, 'own-mode default');
  assert.equal(await lastMode(instance, id), 'default', 'leaving it shows Default, not Plan');
  await say(instance, id, 'own-mode-helper plan');
  assert.equal(await lastMode(instance, id), 'default', 'a helper agent\'s mode is not the chat\'s');
  await say(instance, id, 'own-mode nonsense');
  assert.equal(await lastMode(instance, id), 'default', 'a mode the agent does not list changes nothing');
});
