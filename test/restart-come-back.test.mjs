// A chat a restart stopped while it was at work starts again on its own: its goal goes back when its last run held one,
// a turn the restart cut is asked to go on (every agent), and an idle chat with neither stays stopped. A chat whose start
// after a restart was cut again is not started a second time. Through real daemons and the stand-in agent.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { once } from 'node:events';
import { DatabaseSync } from 'node:sqlite';
import { restart, ledgerPath } from './helpers.mjs';
import { start, call, until, events, pause, rows } from './delegate-helpers.mjs';

const RESUMED = '[p9] P9 restarted while you were at work. Go on where you left off.';

const setup = async (t) => {
  const box = { instance: await start(t) };
  const now = async () => (await call(box.instance, '/chat/events?after=0&wait=0')).body.cursor;
  const chat = async (provider = 'claude') => (await call(box.instance, '/chat', 'POST', { provider })).body.conversation;
  const send = (id, text) => call(box.instance, `/chat/${id}/prompt`, 'POST', { text });
  const ended = (id, from) => until(box.instance, (e) => e.conversation === id && e.type === 'turn-end', from);
  const said = (id, text, from) => until(box.instance, (e) => e.conversation === id && e.data?.content?.text === text, from);
  // A restart the way a plain stop and start does it (SIGTERM); clean: the starts so far are forgotten, so the third start
  // in 10 minutes (when nothing comes back) is not reached by the test's own restarts.
  const again = async (name, { signal = 'SIGTERM', clean = false } = {}) => {
    box.instance.child.kill(signal);
    await once(box.instance.child, 'exit');
    if (clean) { const db = new DatabaseSync(ledgerPath(box.instance)); db.prepare("DELETE FROM prefs WHERE key = 'starts'").run(); db.close(); }
    box.instance = await restart(t, box.instance, name);
  };
  const usersAfter = async (id, from) => (await events(box.instance, id)).filter((e) => e.cursor > from && e.type === 'user').map((e) => e.data);
  return { box, now, chat, send, ended, said, again, usersAfter };
};

test('after a restart a chat cut mid-turn goes on (Claude and Codex), one whose agent held a goal gets it back, an idle one stays stopped', { timeout: 240000 }, async (t) => {
  const { box, now, chat, send, ended, said, again, usersAfter } = await setup(t);
  const goal = await chat(), busy = await chat(), codex = await chat('codex'), idle = await chat();
  const from = await now();
  await send(goal, 'goal {"objective":"ship B1","status":"active"}');
  await ended(goal, from);
  await send(idle, 'hello');
  await ended(idle, from);
  for (const id of [busy, codex]) { await send(id, 'slow'); await said(id, 'working', from); }
  const mark = await now();
  await again('state-2');
  // The goal goes back alone, as the goal line's Set again sends it, and the agent reports it again.
  await until(box.instance, (e) => e.conversation === goal && e.type === 'update' && e.data?._meta?.jetbrains?.air?.goal?.objective === 'ship B1', mark);
  await ended(goal, mark);
  const [sent, ...more] = await usersAfter(goal, mark);
  assert.deepEqual([sent?.text, sent?.command, more.length], ['/goal ship B1', true, 0], JSON.stringify(sent));
  // A cut turn: one line asking it to go on, after the line naming what cut it; Codex the same (it keeps no goal).
  for (const id of [busy, codex]) {
    await ended(id, mark);
    const users = await usersAfter(id, mark);
    assert.equal(users.length, 1, JSON.stringify(users));
    assert.ok(users[0].text.endsWith(RESUMED), users[0].text);
  }
  // The stand-in agent logs the line naming what cut a turn (cut.log, in the folder both chats run in).
  const cuts = fs.readFileSync(path.join(box.instance.workspace, 'cut.log'), 'utf8').trim().split('\n').map((l) => JSON.parse(l));
  assert.equal(cuts.filter((l) => l.startsWith('[P9: your last turn was cut short by a P9 restart')).length, 2, JSON.stringify(cuts));
  // An idle chat with no goal is not started; its next message resumes it as before.
  await pause(1500);
  assert.deepEqual(await usersAfter(idle, mark), []);
  assert.equal((await events(box.instance, idle)).filter((e) => e.cursor > mark && ['connected', 'resumed'].includes(e.type)).length, 0, 'an idle chat was started');
  assert.equal((await rows(box.instance)).find((c) => c.id === idle).state, 'stopped');
  console.log('PASS restart come-back: the goal chat got /goal ship B1 back, the Claude and Codex chats cut mid-turn were asked to go on, the idle chat stayed stopped');
});

test('a chat whose start after a restart was cut again is not started a second time; a goal from an earlier run is not set again', { timeout: 240000 }, async (t) => {
  const { box, now, chat, send, ended, said, again, usersAfter } = await setup(t);
  const looped = await chat(), old = await chat();
  const from = await now();
  await send(looped, 'goal {"objective":"slow","status":"active"}');
  await ended(looped, from);
  // A goal its agent reported, then a Stop and a plain message: the run that now holds the chat never had the goal.
  await send(old, 'goal {"objective":"ship B2","status":"active"}');
  await ended(old, from);
  await call(box.instance, `/chat/${old}/stop`, 'POST', {});
  await send(old, 'hello');
  await ended(old, await now() - 1);
  let mark = await now();
  await again('state-2', { clean: true });
  await said(looped, 'goal sent', mark); // '/goal slow': a goal run still going at the next restart
  await pause(1500);
  assert.deepEqual(await usersAfter(old, mark), [], 'a goal its agent no longer held was set again');
  // The next restart cuts the goal run P9 started: it is not started again.
  mark = await now();
  await again('state-3', { clean: true, signal: 'SIGKILL' });
  await call(box.instance, '/chat'); // answers once the start-up sweep is done
  await pause(3000);
  assert.equal((await events(box.instance, looped)).filter((e) => e.cursor > mark && e.type === 'interrupted' && e.data.reason === 'daemon-restart').length, 1, 'the kill was not seen as a restart mid-turn');
  assert.deepEqual(await usersAfter(looped, mark), [], 'a chat cut again during its start after a restart was started again');
  console.log('PASS restart come-back cap: a chat cut again during its come-back turn was not started again; a goal the agent no longer held was not set again');
});
