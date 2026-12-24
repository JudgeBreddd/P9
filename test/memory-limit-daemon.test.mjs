// The memory limit through a running daemon: brought up to date at its start, read and set over its route, the refusals of
// Stop command, and P9's own line to a chat, which never starts a turn.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { daemon } from './helpers.mjs';
import { call, fake, pause } from './delegate-helpers.mjs';
import { openLedger } from '../apps/server/ledger.mjs';
import { createChat } from '../apps/server/chat.mjs';
import { createLifecycle } from '../apps/server/lifecycle.mjs';
import { sliceFile } from '../apps/server/memory-limit.mjs';

const OLD = '[Unit]\nDescription=P9: daemon, chats, terminals and editor host\n[Slice]\nMemoryHigh=infinity\nMemoryMax=33%\n';
const waitFor = async (what, ok) => { for (let i = 0; i < 200; i += 1) { const got = await ok(); if (got) return got; await pause(50); } assert.fail('never: ' + what); };

test('a daemon\'s start brings an older P9\'s limit up to date, and its route reads it, sets it and refuses a bad one', { skip: process.platform !== 'linux', timeout: 60000 }, async (t) => {
  let file;
  const instance = await daemon(t, undefined, false, ({ directory }) => {
    file = sliceFile(directory); fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, OLD);
    return { args: ['--acp-override', fake] };
  });
  await waitFor('the new limit in the file', () => /# P9 limit: automatic\nMemoryHigh=infinity\nMemoryMax=50%\n/.test(fs.readFileSync(file, 'utf8')));
  const read = await call(instance, '/memory-limit');
  assert.deepEqual([read.status, read.body.kind, read.body.percent, read.body.automatic.percent], [200, 'automatic', 0, 50]);
  assert.deepEqual(read.body.choices.map((c) => c.percent), [25, 30, 35, 40, 45, 50, 55, 60, 65, 70, 75, 80]);
  assert.ok(read.body.choices.every((c) => Math.abs(c.bytes - c.percent / 100 * read.body.total) < 1), 'each choice says what it gives on this machine');
  const set = await call(instance, '/memory-limit', 'POST', { percent: 60 });
  assert.deepEqual([set.status, set.body.kind, set.body.percent], [200, 'percent', 60]);
  assert.match(fs.readFileSync(file, 'utf8'), /# P9 limit: 60%\nMemoryHigh=infinity\nMemoryMax=60%\n/);
  for (const bad of [{ percent: 90 }, { percent: 60, more: 1 }, []]) assert.deepEqual([(await call(instance, '/memory-limit', 'POST', bad)).status], [400], JSON.stringify(bad));
  fs.writeFileSync(file, OLD.replace('33%', '6G'));
  assert.deepEqual([(await call(instance, '/memory-limit')).body.kind, (await call(instance, '/memory-limit')).body.max], ['other', '6G']);
  const refused = await call(instance, '/memory-limit', 'POST', { percent: 60 });
  assert.deepEqual([refused.status, refused.body.error], [409, 'limit-not-ours']);
  assert.match(fs.readFileSync(file, 'utf8'), /MemoryMax=6G/, 'a person\'s own value stays');

  // Stop command: only a whole request is read, and a chat with no program to stop says so.
  const { conversation } = (await call(instance, '/chat', 'POST', { provider: 'claude' })).body, route = `/chat/${conversation}/stop-command`;
  for (const bad of [{}, { pid: 5 }, { pid: '5', start: '1' }, { pid: 5, start: 'x' }, { pid: 5, start: '1', more: 1 }]) assert.equal((await call(instance, route, 'POST', bad)).status, 400, JSON.stringify(bad));
  const gone = await call(instance, route, 'POST', { pid: 5, start: '1' });
  assert.deepEqual([gone.status, gone.body.error], [409, 'command-gone']);
});

test('P9\'s own line to a chat: an idle chat keeps it for its next message and starts no turn; a running turn takes it', { timeout: 60000 }, async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'p9-remark-')), ledger = openLedger(path.join(dir, 'ledger.db'));
  fs.writeFileSync(path.join(dir, 'log-prompts'), ''); // the stand-in keeps every prompt it got
  const chat = createChat({ ledger, workspace: dir, adapterOverride: fake, instance: 'remark-' + process.pid, lifecycle: createLifecycle() });
  t.after(async () => { await chat.shutdown(); fs.rmSync(dir, { recursive: true, force: true }); });
  const made = await chat.create({ provider: 'claude' }), id = made.conversation;
  assert.ok(id, JSON.stringify(made));
  const rows = (type) => ledger.db.prepare('SELECT data FROM events WHERE conversation = ? AND type = ? ORDER BY cursor').all(id, type).map((r) => JSON.parse(r.data));
  const ends = (n) => waitFor(`turn ${n} to end`, () => rows('turn-end').length === n);
  const said = () => rows('update').map((d) => d.content?.text ?? '').join('');
  await chat.prompt(id, { text: 'hello' }); await ends(1);
  assert.equal((await chat.remark(id, 'LINE-ONE')).noted, true);
  await pause(500);
  assert.equal(rows('user').length, 1, 'no turn was started for it');
  assert.equal(rows('turn-end').length, 1);
  assert.deepEqual(rows('note').map((n) => n.text), ['LINE-ONE'], 'the chat shows it at once');
  await chat.prompt(id, { text: 'hello again' }); await ends(2);
  assert.match(fs.readFileSync(path.join(dir, 'prompts.log'), 'utf8'), /LINE-ONE/, 'the agent got it with the next message');
  // A turn that is running takes it, and it is still the same turn.
  await chat.prompt(id, { text: 'slow' });
  await waitFor('the turn to run', () => rows('user').length === 3);
  await chat.remark(id, 'LINE-TWO');
  await waitFor('the running turn to take it', () => said().includes('LINE-TWO'));
  assert.equal(rows('turn-end').length, 2, 'the turn goes on');
});
