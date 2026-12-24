import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { agent, call, connect, start, until } from './delegate-helpers.mjs';
import { ledgerPath } from './helpers.mjs';

async function openReviewer(instance, caller, text) {
  const pending = caller.tool('open_chat', { text, title: 'Reviewer' });
  const { hit } = await until(instance, (e) => e.conversation === caller.conversation && e.type === 'approval', caller.cursor);
  const answer = await call(instance, `/chat/${caller.conversation}/answer`, 'POST', { request: hit.data.request, answer: { optionId: 'allow' } });
  assert.equal(answer.status, 200);
  const reviewer = await pending;
  assert.ok(reviewer.chat, JSON.stringify(reviewer));
  return reviewer.chat;
}

test('save_reply copies the newest finished reply to a new file in the caller’s folders', { timeout: 120000 }, async (t) => {
  const instance = await start(t);
  const folder = path.join(instance.workspace, 'builder');
  fs.mkdirSync(folder);
  const caller = await agent(t, instance, { folder: 'builder' });
  const outsider = await agent(t, instance);
  assert.ok((await caller.list()).includes('save_reply'));

  const chat = await openReviewer(instance, caller, 'first reply');
  await caller.done(chat);
  const text = '  Café 🐈\n\n```json\n{"findings":[]}\n```\n  ';
  await caller.tool('send_chat', { chat, text });
  await caller.done(chat);
  const bytes = Buffer.from('echo:' + text);
  const save = (file) => caller.tool('save_reply', { chat, file });

  const access = await outsider.tool('read_chat', { chat });
  assert.deepEqual(access, { error: 'chat-not-found' });
  assert.deepEqual(await outsider.tool('save_reply', { chat, file: 'outside.md' }), access);
  assert.equal(fs.existsSync(path.join(instance.workspace, 'outside.md')), false);

  assert.equal((await caller.tool('send_chat', { chat, text: 'slow' })).sent, 'started a turn');
  await until(instance, (e) => e.conversation === chat && e.data?.content?.text === 'working');
  const file = path.join(folder, 'reply.md');
  assert.deepEqual(await save('reply.md'), { path: file, size: bytes.length });
  assert.deepEqual(fs.readFileSync(file), bytes);
  assert.ok((await save(file)).error, 'an existing file is refused');
  assert.deepEqual(fs.readFileSync(file), bytes);
  assert.equal((await caller.tool('stop_chat', { chat })).action, 'interrupted');
  await caller.done(chat);

  await call(instance, `/chat/${caller.conversation}/prompt`, 'POST', { text: 'tmp' });
  const { hit } = await until(instance, (e) => e.conversation === caller.conversation && e.data?.content?.text?.startsWith('tmp:'));
  const { tmpdir } = JSON.parse(hit.data.content.text.slice(4));
  const tempFile = path.join(tmpdir, 'reply.md');
  assert.deepEqual(await save(tempFile), { path: tempFile, size: bytes.length });
  assert.deepEqual(fs.readFileSync(tempFile), bytes);

  const outside = path.join(instance.workspace, 'escape.md');
  for (const escape of ['../escape.md', outside, path.join(tmpdir, '..', 'escape.md')]) {
    assert.ok((await save(escape)).error, escape);
    assert.equal(fs.existsSync(path.resolve(folder, escape)), false);
  }
  fs.symlinkSync(instance.workspace, path.join(folder, 'link'), 'junction');
  assert.ok((await save('link/escape.md')).error);
  assert.equal(fs.existsSync(outside), false);

  await caller.tool('send_chat', { chat, text: 'split warning and long' });
  await caller.done(chat);
  const longReply = Buffer.from('a'.repeat(12_000) + 'b'.repeat(12_000));
  assert.ok(longReply.length > 20_000);
  const longFile = path.join(folder, 'long.md');
  assert.deepEqual(await save(longFile), { path: longFile, size: longReply.length });
  assert.deepEqual(fs.readFileSync(longFile), longReply);

  await caller.tool('send_chat', { chat, text: 'codex warning' });
  await caller.done(chat);
  const warningFile = path.join(folder, 'warning.md');
  const afterWarning = 'Glad she turned out just how you wanted!';
  assert.deepEqual(await save(warningFile), { path: warningFile, size: afterWarning.length });
  assert.equal(fs.readFileSync(warningFile, 'utf8'), afterWarning);
});

test('save_reply writes to a worker worktree and a back lane’s own temp folder', { timeout: 120000 }, async (t) => {
  const instance = await start(t);
  await call(instance, '/file-protection', 'POST', { on: false });
  const repo = path.join(instance.workspace, 'repo');
  fs.mkdirSync(repo);
  const git = (...args) => execFileSync('git', ['-c', 'user.name=test', '-c', 'user.email=test@example.com', ...args], { cwd: repo });
  git('init', '-q', '-b', 'main');
  git('commit', '-qm', 'Initial commit', '--allow-empty');

  const front = await agent(t, instance, { front: true });
  const worker = await front.tool('open_chat', { text: 'prepare', folder: 'repo', worktree: true, key: 'builder' });
  assert.ok(worker.chat, JSON.stringify(worker));
  await front.done(worker.chat);
  assert.equal((await call(instance, `/chat/${worker.chat}/prompt`, 'POST', { text: 'mcp' })).status, 202);
  const builder = await connect(t, instance, worker.chat);
  const reviewer = await builder.tool('open_chat', { text: 'prepare' });
  assert.ok(reviewer.chat, JSON.stringify(reviewer));
  await builder.done(reviewer.chat);
  await builder.tool('send_chat', { chat: reviewer.chat, text: 'ready' });
  await builder.done(reviewer.chat);
  const workerFile = path.join(worker.folder, 'reply.md');
  assert.deepEqual(await builder.tool('save_reply', { chat: reviewer.chat, file: 'reply.md' }), { path: workerFile, size: 10 });
  assert.equal(fs.readFileSync(workerFile, 'utf8'), 'echo:ready');

  const first = await until(instance, (e) => e.conversation === front.conversation && e.type === 'lane', front.cursor);
  const lane = first.hit.data.lane;
  await call(instance, `/chat/${lane}/prompt`, 'POST', { text: 'mcp' });
  const back = await connect(t, instance, lane, first.cursor);
  await call(instance, `/chat/${lane}/prompt`, 'POST', { text: 'tmp' });
  const { hit } = await until(instance, (e) => e.conversation === lane && e.data?.content?.text?.startsWith('tmp:'), back.cursor);
  const tempFile = path.join(JSON.parse(hit.data.content.text.slice(4)).tmpdir, 'reply.md');
  assert.deepEqual(await back.tool('save_reply', { chat: reviewer.chat, file: tempFile }), { path: tempFile, size: 10 });
  assert.equal(fs.readFileSync(tempFile, 'utf8'), 'echo:ready');
});

test('save_reply works in a project’s own files and waits for a finished reply', { timeout: 120000 }, async (t) => {
  const instance = await start(t);
  const { body } = await call(instance, '/projects', 'POST', { name: 'Review', work: { kind: 'p9' } });
  const project = body.project.id;
  const caller = await agent(t, instance, { project });
  const chat = await openReviewer(instance, caller, 'slow');
  await until(instance, (e) => e.conversation === chat && e.data?.content?.text === 'working');
  const save = () => caller.tool('save_reply', { chat, file: 'reply.md' });
  const file = path.join(path.dirname(ledgerPath(instance)), 'projects', project, 'files', 'reply.md');
  assert.deepEqual(await save(), { error: 'no-finished-reply' });
  assert.equal(fs.existsSync(file), false);
  assert.equal((await caller.tool('stop_chat', { chat })).action, 'interrupted');
  await caller.done(chat);
  await caller.tool('send_chat', { chat, text: 'done' });
  await caller.done(chat);
  assert.deepEqual(await save(), { path: file, size: 9 });
  assert.equal(fs.readFileSync(file, 'utf8'), 'echo:done');
});
