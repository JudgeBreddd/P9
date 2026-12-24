// A chat that starts without a memory cap (Linux with no systemd user manager, or a Mac) tells the user once per daemon run,
// as its own event type, so the agent's notes and the tests that count P9 notes are untouched.
import test from 'node:test';
import assert from 'node:assert/strict';
import { start, call, pause, events } from './delegate-helpers.mjs';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { hasUserManager, memoryDelegated } from '../apps/server/process-tree.mjs';
import { UNCAPPED, UNCAPPED_MAC } from '../apps/server/chat.mjs';

test('#653: a chat with no memory cap says so once, through a stop and a second start', { timeout: 120000, skip: process.platform === 'win32' || hasUserManager() ? 'needs a Mac, or Linux with no user manager (the dev space)' : false }, async (t) => {
  const instance = await start(t);
  const of = async (id, type) => (await events(instance, id)).filter((e) => e.type === type);
  const ended = async (id, n) => { for (let i = 0; i < 300 && (await of(id, 'turn-end')).length < n; i += 1) await pause(100); assert.equal((await of(id, 'turn-end')).length, n, 'turn-end ' + n); };
  const id = (await call(instance, '/chat', 'POST', { provider: 'claude' })).body.conversation;
  await call(instance, `/chat/${id}/prompt`, 'POST', { text: 'hello' });
  await ended(id, 1);
  assert.equal((await call(instance, `/chat/${id}/stop`, 'POST')).status < 300, true, 'stopped');
  await call(instance, `/chat/${id}/prompt`, 'POST', { text: 'hello' });
  await ended(id, 2);
  const told = await of(id, 'uncapped');
  assert.deepEqual(told.map((e) => [e.data.from, e.data.text]), [['p9', process.platform === 'darwin' ? UNCAPPED_MAC : UNCAPPED]], 'one warning across two starts');
  assert.equal((await of(id, 'note')).length, 0, 'not a note');
  console.log('PASS #653: one uncapped warning across two starts');
});

test('#653 option 2: a scope needs only the user manager\'s own socket, not the session bus; the cap needs the memory controller', () => {
  const at = fs.mkdtempSync(path.join(os.tmpdir(), 'p9-653-'));
  fs.writeFileSync(path.join(at, 'bus'), '');
  assert.equal(hasUserManager(at), false, 'a session bus alone is not the user manager');
  fs.mkdirSync(path.join(at, 'systemd'));
  fs.writeFileSync(path.join(at, 'systemd', 'private'), '');
  fs.rmSync(path.join(at, 'bus'));
  assert.equal(hasUserManager(at), process.platform === 'linux', 'no session bus, yet the user manager is there');
  const manager = path.join(at, 'cg', 'user.slice', 'user-7.slice', 'user@7.service');
  assert.equal(memoryDelegated(7, path.join(at, 'cg')), true, 'an unknown layout is assumed capped');
  fs.mkdirSync(manager, { recursive: true });
  fs.writeFileSync(path.join(manager, 'cgroup.controllers'), 'cpu pids\n');
  assert.equal(memoryDelegated(7, path.join(at, 'cg')), false, 'no memory controller, no cap');
  fs.writeFileSync(path.join(manager, 'cgroup.controllers'), 'cpu memory pids\n');
  assert.equal(memoryDelegated(7, path.join(at, 'cg')), true);
  fs.rmSync(at, { recursive: true });
  console.log('PASS #653 option 2: the user manager\'s socket, not the bus, decides the scope; the memory controller decides the cap');
});
