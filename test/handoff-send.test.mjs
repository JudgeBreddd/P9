// Row 171 (#1255 review): a chat handed off to Remote Control refuses every sender but its owner's take-back. An agent's
// send_chat is refused and starts nothing; a malformed take-back (a bad mode) is refused before it marks the chat back.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { start, call, events, agent } from './delegate-helpers.mjs';

test('hand-off: an agent\'s send_chat to a handed-off chat is refused; a take-back that fails a check leaves it handed off', { timeout: 180000 }, async (t) => {
  const instance = await start(t);
  fs.writeFileSync(path.join(instance.workspace, 'uuid-sessions'), ''); // Hand off takes only Claude-shaped session IDs
  await call(instance, '/file-protection', 'POST', { on: false });
  const a = await agent(t, instance);
  const made = await a.tool('open_chat', { text: 'hello' }); // an agent sends only to its own workers
  const id = made.chat;
  assert.ok(id, JSON.stringify(made));
  await a.done(id);
  assert.equal((await call(instance, `/chat/${id}/handoff`, 'POST')).status, 200);
  const users = async () => (await events(instance, id)).filter((e) => e.type === 'user').length;
  const before = await users();

  const sent = await a.tool('send_chat', { chat: id, text: 'from an agent' });
  assert.match(JSON.stringify(sent), /handed-off|Remote Control/, JSON.stringify(sent));
  const bad = await call(instance, `/chat/${id}/prompt`, 'POST', { text: 'x', takeBack: true, mode: 'no-such-mode' });
  assert.equal(bad.status, 400, 'a bad mode is refused');
  assert.ok(!(await events(instance, id)).some((e) => e.type === 'taken-back'), 'a refused take-back did not mark it back');
  assert.equal((await call(instance, `/chat/${id}/prompt`, 'POST', { text: 'plain' })).body.error, 'handed-off', 'still handed off');
  assert.equal(await users(), before, 'nothing started');
  console.log('PASS row 171 r1: send_chat refused on a handed-off chat; a bad take-back leaves it handed off');
});
