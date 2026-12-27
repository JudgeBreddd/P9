// A chat's Stop ends everything it runs, background work past the turn included, and the stopped event says what it
// ended (the header's Stop all in /next). Claude's side runs in next-phone-2.test.mjs; this is Codex's, whose process is
// shared between chats, so its Stop closes the session and the agent ends that session's background work.
import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { readFile } from 'node:fs/promises';
import { call, pause, events, rows } from './delegate-helpers.mjs';
import { daemon, root } from './helpers.mjs';
import { applyEvent } from '../apps/web/src/chat-events.mjs';

const running = async (pid) => {
  try { if (process.platform !== 'linux') return process.kill(pid, 0); return !/\) Z /.test(await readFile('/proc/' + pid + '/stat', 'utf8')); } catch { return false; }
};

test('Codex: Stop ends a background command the turn left running, the stopped event names it, and a message resumes the chat', { timeout: 120000 }, async (t) => {
  const instance = await daemon(t, undefined, false, async () => ({ args: ['--acp-override', path.join(root, 'test/fake-acp-v2-agent.mjs')] }));
  const id = (await call(instance, '/chat', 'POST', { provider: 'codex' })).body.conversation;
  const until = async (fn, what) => { for (let i = 0; i < 300; i += 1) { const e = await events(instance, id), x = fn(e); if (x) return x; await pause(100); } assert.fail(what); };
  await call(instance, `/chat/${id}/prompt`, 'POST', { text: 'bgsleep' });
  const pid = Number(await until((e) => e.map((x) => /bgsleep:(\d+)/.exec(JSON.stringify(x.data))?.[1]).find(Boolean), 'no pid'));
  await until((e) => e.some((x) => x.type === 'turn-end'), 'no turn-end');
  assert.ok(await running(pid), 'the background command runs');
  // Every window hears the count, and the list carries it for one that loads later.
  // L87: and what each task is, for the Workspace card's Background tasks list.
  const told = (await until((e) => e.find((x) => x.type === 'tasks'), 'no tasks event')).data;
  assert.equal(told.n, 1);
  assert.deepEqual(told.list.map(({ title, kind }) => ({ title, kind })), [{ title: 'Command running', kind: 'Command' }]);
  assert.equal(typeof told.list[0].at, 'number', 'it says when the task started');
  assert.equal((await rows(instance)).find((c) => c.id === id).tasks, 1);

  assert.equal((await call(instance, `/chat/${id}/stop`, 'POST', {})).status, 200);
  const stopped = await until((e) => e.find((x) => x.type === 'stopped'), 'no stopped event');
  assert.deepEqual(stopped.data, { result: 'stopped', ended: { turn: false, tasks: 1 } });
  for (let i = 0; i < 50 && await running(pid); i += 1) await pause(100);
  assert.equal(await running(pid), false, 'the background command ended');
  const s = { events: [] };
  applyEvent(s, stopped);
  assert.deepEqual([s.state, s.tasks, s.events.at(-1).text], ['stopped', 0, 'Stopped 1 background task. Everything this session started has ended.']);
  assert.equal((await rows(instance)).find((c) => c.id === id).tasks, undefined, 'a stopped chat runs nothing');

  const before = (await events(instance, id)).length;
  await call(instance, `/chat/${id}/prompt`, 'POST', { text: 'echo' });
  await until((e) => e.slice(before).some((x) => x.type === 'turn-end'), 'the resumed chat did not answer');
});

test('the stopped notice names the turn and the background tasks it ended', () => {
  const said = (ended, result = 'stopped') => { const s = { events: [], tasks: ended?.tasks }; applyEvent(s, { type: 'stopped', at: 1, data: { result, ...(ended && { ended }) } }); return s.events.at(-1).text; };
  assert.equal(said(undefined), 'Stopped. Everything this session started has ended.');
  assert.equal(said({ turn: true, tasks: 0 }), 'Stopped the turn. Everything this session started has ended.');
  assert.equal(said({ turn: true, tasks: 2 }), 'Stopped the turn and 2 background tasks. Everything this session started has ended.');
  assert.equal(said({ turn: true, tasks: 2 }, 'cleanup-failed'), 'Stop could not confirm that everything ended.');
});
