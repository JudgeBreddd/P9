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
import { start, call, until, events, pause, rows, agent } from './delegate-helpers.mjs';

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

test('a goal chat whose last turn the user interrupted is not started again after a restart', { timeout: 240000 }, async (t) => {
  const { box, now, chat, send, ended, said, again, usersAfter } = await setup(t);
  const id = await chat(), other = await chat();
  let mark = await now();
  await send(id, 'goal {"objective":"ship B3","status":"active"}');
  await ended(id, mark);
  await send(other, 'goal {"objective":"ship B4","status":"active"}');
  await ended(other, mark);
  mark = await now();
  await send(id, 'slow');
  await said(id, 'working', mark);
  assert.equal((await call(box.instance, `/chat/${id}/cancel`, 'POST', {})).status, 200);
  await ended(id, mark);
  mark = await now();
  await again('state-2', { clean: true });
  // The goal nobody interrupted comes back; every come-back starts together, so by its turn-end any other was sent too.
  await ended(other, mark);
  assert.deepEqual((await usersAfter(other, mark)).map((u) => u.text), ['/goal ship B4']);
  assert.deepEqual(await usersAfter(id, mark), [], 'a goal the user interrupted was started again');
  console.log('PASS restart come-back: a goal chat the user interrupted stayed stopped');
});

test('a worker whose goal a paused sprint refuses after a restart is named to its lead', { timeout: 240000 }, async (t) => {
  let instance = await start(t);
  await call(instance, '/file-protection', 'POST', { on: false });
  const lead = await agent(t, instance);
  const kid = await lead.tool('open_chat', { text: 'goal {"objective":"slow","status":"active"}', title: 'Goal kid' });
  await lead.done(kid.chat);
  const now = async () => (await call(instance, '/chat/events?after=0&wait=0')).body.cursor;
  let mark = await now();
  await call(instance, `/chat/${kid.chat}/prompt`, 'POST', { text: 'slow' });
  await until(instance, (e) => e.conversation === kid.chat && e.data?.content?.text === 'working', mark);
  assert.equal((await lead.tool('pause_sprint', {})).paused, true);
  mark = await now();
  instance.child.kill('SIGTERM');
  await once(instance.child, 'exit');
  instance = await restart(t, instance, 'state-2');
  // The lead is paused too, so the line is kept for Resume (held) or sent: either way it names the worker.
  const line = '[p9] P9 restarted. Interrupted mid-turn and not started again: Goal kid.';
  const told = async () => (await events(instance, lead.conversation)).some((e) => e.cursor > mark && ['user', 'held'].includes(e.type) && e.data?.text === line);
  for (let i = 0; i < 100 && !await told(); i += 1) await pause(200);
  assert.ok(await told(), 'the lead was not told its worker was not started again');
  console.log('PASS restart come-back: a worker whose /goal the paused sprint refused was named to its lead');
});

test('a lead outside a sprint whose first turn never ended is still told of a worker not started again', { timeout: 240000 }, async (t) => {
  let instance = await start(t);
  await call(instance, '/file-protection', 'POST', { on: false });
  const lead = await agent(t, instance);
  const kid = await lead.tool('open_chat', { text: 'slow', title: 'Cut kid' });
  await until(instance, (e) => e.conversation === kid.chat && e.data?.content?.text === 'working');
  instance.child.kill('SIGTERM');
  await once(instance.child, 'exit');
  // The state a second kill leaves: the lead's first turn never ended, and the worker's come-back was already cut once.
  const db = new DatabaseSync(ledgerPath(instance));
  db.prepare("DELETE FROM events WHERE conversation = ? AND type = 'turn-end'").run(lead.conversation);
  const mark = db.prepare('SELECT max(cursor) AS at FROM events').get().at;
  db.prepare('INSERT INTO prefs (key, value) VALUES (?, ?)').run('came-back:' + kid.chat, JSON.stringify(mark));
  db.close();
  instance = await restart(t, instance, 'state-2');
  const line = '[p9] P9 restarted. Interrupted mid-turn and not started again: Cut kid.';
  const told = async () => (await events(instance, lead.conversation)).some((e) => e.cursor > mark && e.type === 'user' && e.data?.text === line);
  for (let i = 0; i < 100 && !await told(); i += 1) await pause(200);
  assert.ok(await told(), 'a lead outside a sprint was not told its worker was not started again');
  console.log('PASS restart come-back: a lead outside a sprint whose first turn never ended was told of its capped worker');
});

test('after a restart a chat cut while it waited on an approval or a question is not asked to go on (Claude and Codex): it stays stopped, with a line naming the request', { timeout: 240000 }, async (t) => {
  const { box, now, chat, send, again, usersAfter } = await setup(t);
  // A secret comes as a question form: P9 has no third kind of ask.
  const waits = [['claude', 'permission', 'approval'], ['claude', 'ask', 'question'], ['claude', 'ask-text', 'question'], ['codex', 'permission', 'approval']];
  const ids = [];
  const from = await now();
  for (const [provider, text, kind] of waits) {
    const id = await chat(provider);
    ids.push(id);
    await send(id, text);
    await until(box.instance, (e) => e.conversation === id && e.type === kind, from).catch((err) => { throw new Error(`${provider} ${text}: no ${kind} (${err.message})`); });
  }
  const mark = await now();
  await again('state-2');
  await pause(3000);
  for (const [n, id] of ids.entries()) {
    assert.deepEqual(await usersAfter(id, mark), [], `${waits[n].join(' ')}: asked to go on`);
    assert.equal((await rows(box.instance)).find((c) => c.id === id).state, 'stopped', `${waits[n].join(' ')}: started again`);
    // The request stays in view: the restart's end clears its card, so one line names what it asked.
    const notes = (await events(box.instance, id)).filter((e) => e.cursor > mark && e.type === 'note');
    assert.equal(notes.length, 1, `${waits[n].join(' ')}: ${JSON.stringify(notes)}`);
    assert.match(notes[0].data.text, /^\[p9\] P9 restarted while this chat waited on you to answer: .+\. Send a message/, notes[0].data.text);
    assert.deepEqual([notes[0].data.fromTitle, notes[0].data.from], ['P9', undefined], 'P9 speaks to the user: its name, no sender id');
  }
  console.log('PASS restart come-back: chats cut while waiting on an approval or a question stayed stopped, with no go-on line');
});

test('an ask the user stops is recorded closed, so a later restart does not read it as still waiting', { timeout: 240000 }, async (t) => {
  const { box, now, chat, send } = await setup(t);
  const id = await chat();
  const from = await now();
  await send(id, 'permission');
  const { hit: asked } = await until(box.instance, (e) => e.conversation === id && e.type === 'approval', from);
  assert.equal((await call(box.instance, '/chat/' + id + '/cancel', 'POST')).status < 300, true, 'Stop refused');
  const { hit: closed } = await until(box.instance, (e) => e.conversation === id && e.type === 'answered' && e.data?.request === asked.data.request, from)
    .catch((err) => { throw new Error(`the stopped approval was not recorded closed (${err.message})`); });
  assert.equal(closed.data.answer.outcome.outcome, 'cancelled');
  console.log('PASS restart come-back: an approval the user stopped is recorded closed');
});
