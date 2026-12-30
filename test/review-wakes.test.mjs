// The lines P9 sends on a review (ready, a verdict, a sprint's carry) reach a chat that is busy, once, though the turn that
// called the tool has ended by the time they go.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { start, call, pause, until, events, agent, connect, watchSprint } from './delegate-helpers.mjs';

const git = (folder, ...args) => execFileSync('git', ['-C', folder, '-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', ...args], { encoding: 'utf8' }).trim();
const lines = async (instance, chat, words) => (await events(instance, chat)).filter((e) => e.type === 'user' && e.data.text.includes(words));
const cursor = async (instance) => (await call(instance, '/chat/events?after=0')).body.cursor;
const ended = (instance, chat, after) => until(instance, (e) => e.conversation === chat && e.type === 'turn-end', after);
// A turn of chat, started by the user, that runs until the function this returns is called; that waits for its end. The
// stand-in's two gates open on a file each ('gate' on one in P9's workspace), so two chats in one folder are held apart.
async function turn(instance, chat, folder, gate) {
  const go = gate === 'gate' ? path.join(instance.workspace, 'go') : path.join(folder, 'late-go'), waiting = folder && path.join(folder, 'late-waiting');
  fs.rmSync(go, { force: true }); if (gate === 'late gate') fs.rmSync(waiting, { force: true });
  const at = await cursor(instance);
  assert.equal((await call(instance, `/chat/${chat}/prompt`, 'POST', { text: gate })).status, 202);
  if (gate === 'gate') await until(instance, (e) => e.conversation === chat && e.data?.content?.text?.startsWith('gating'), at);
  else for (let i = 0; !fs.existsSync(waiting); i += 1) { assert.ok(i < 600, 'the turn did not start'); await pause(50); }
  return async () => { fs.writeFileSync(go, ''); await ended(instance, chat, at); };
}
// The folder a chat's agent works in, as it says itself.
async function folderOf(instance, chat) {
  const at = await cursor(instance);
  assert.equal((await call(instance, `/chat/${chat}/prompt`, 'POST', { text: 'cwd' })).status, 202);
  const { hit } = await until(instance, (e) => e.conversation === chat && e.data?.content?.text?.startsWith('cwd:'), at);
  await ended(instance, chat, at);
  return hit.data.content.text.slice(hit.data.content.text.indexOf('/'));
}
// The line is in the chat's transcript as one message, and the chat is not sent it again.
async function once(instance, chat, words) {
  for (let i = 0; i < 60 && !(await lines(instance, chat, words)).length; i += 1) await pause(50);
  await pause(500);
  const seen = (await events(instance, chat)).filter((e) => ['held', 'unheld', 'user'].includes(e.type)).slice(-4).map((e) => [e.type, e.data]);
  assert.equal((await lines(instance, chat, words)).length, 1, words + ': ' + JSON.stringify(seen));
}
const report = (commit) => ({ commit, row: 'd1', results: [{ check: 'unit', result: 'pass' }], weakest: 'none' });
const fine = (got) => assert.ok(!got.error, JSON.stringify(got));
function repository(folder) {
  if (!fs.existsSync(path.join(folder, '.git'))) git(folder, 'init', '-q', '-b', 'main');
  fs.appendFileSync(path.resolve(folder, git(folder, 'rev-parse', '--git-path', 'info/exclude')), '\nlate-*\ngo\n');
  const commit = () => { git(folder, 'commit', '--allow-empty', '-qm', 'work'); return git(folder, 'rev-parse', 'HEAD'); };
  return commit;
}

test('a ready reaches a busy reviewer, and a verdict a busy worker, after the turn that called it', { timeout: 150000 }, async (t) => {
  const instance = await start(t);
  await call(instance, '/file-protection', 'POST', { on: false });
  const project = (await call(instance, '/projects', 'POST', { name: 'Wakes', work: { kind: 'new', parent: '', name: 'wakes' } })).body.project.id;
  const a = await agent(t, instance, { mode: 'Auto', project });
  const w = await a.tool('open_chat', { text: 'mcp', title: 'Daemon', key: 'daemon' }), r = await a.tool('open_chat', { text: 'mcp', title: 'Reviewer', key: 'review' });
  const worker = await connect(t, instance, w.chat), reviewer = await connect(t, instance, r.chat);
  await a.done(w.chat); await a.done(r.chat);
  const wf = await folderOf(instance, w.chat);
  const commit = repository(wf);

  const c1 = commit(), free = await turn(instance, r.chat, null, 'gate'), over = await turn(instance, w.chat, wf, 'late gate');
  fine(await worker.tool('ready', report(c1)));
  await over(); await free();
  await once(instance, r.chat, 'commit ' + c1);

  // The worker works on in the turn that called ready, and the reviewer's turn ends first.
  const c2 = commit(), end = await turn(instance, w.chat, wf, 'late gate');
  fine(await worker.tool('ready', report(c2)));
  await once(instance, r.chat, 'commit ' + c2);
  const read = await turn(instance, r.chat, null, 'gate');
  fine(await reviewer.tool('verdict', { chat: w.chat, commit: c2, result: 'fix', note: 'see the test' }));
  await read(); await end();
  await once(instance, w.chat, 'd1: the reviewer asked for a fix');
});

test('a sprint\'s own line on a ready reaches a busy lead after the worker\'s turn', { timeout: 150000 }, async (t) => {
  const { instance, sprint, made, w } = await watchSprint(t, '');
  const wf = await folderOf(instance, made.chat);
  const c = repository(wf)(), free = await turn(instance, sprint, null, 'gate'), over = await turn(instance, made.chat, wf, 'late gate');
  fine(await w.tool('ready', { ...report(c), row: 'a1' }));
  await over(); await free();
  await once(instance, sprint, 'is ready at ' + c);
});
