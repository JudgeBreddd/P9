// O140: prompts the daemon sends at a time (schedule_prompt, list_schedules, remove_schedule). Split from
// delegate.test.mjs by O195, so neither file nears CI's per-file limit; the setup is delegate-helpers.mjs.
import { projectRoutes } from '../apps/desktop/project-routes.mjs';
import test, { describe } from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import path from 'node:path';
import { writeFileSync } from 'node:fs';
import { mkdir, realpath } from 'node:fs/promises';
import { DatabaseSync } from 'node:sqlite';
import { ledgerPath, restart } from './helpers.mjs';
import { start, call, pause, until, events, agent, connect, rows, watchSprint } from './delegate-helpers.mjs';

// The ledger's own times, moved instead of waited out. The daemon arms its timer at a start and at every change, so a move
// while it runs needs a change after it.
const move = (instance, times) => { const db = new DatabaseSync(ledgerPath(instance), { timeout: 5000 }); try { for (const [id, at] of times) db.prepare('UPDATE schedules SET next = ? WHERE id = ?').run(at, id); } finally { db.close(); } };

// Each test has its own daemon and mostly waits on it, so they run side by side. (Not indented: the suite is the whole file.)
describe('scheduled prompts', { concurrency: 4 }, () => {
// The repeat's second run and the once prompt's only one come from what the restarted daemon read back, the once prompt from
// the timer set after the repeat went.
test('O140: a scheduled prompt fires at its time and every minute, across a daemon restart; a once prompt fires once and is gone; paused, it stops', { timeout: 120000 }, async (t) => {
  let instance = await start(t);
  await call(instance, '/file-protection', 'POST', { on: false });
  let a = await agent(t, instance);
  const soon = (s) => new Date(Date.now() + s * 1000).toISOString();
  const sent = async (word) => (await events(instance, a.conversation)).filter((e) => e.type === 'user' && e.data.text?.endsWith('\n\n' + word)).length;
  const reach = async (word, n, seconds) => { for (let i = 0; (await sent(word)) < n && i < seconds * 10; i += 1) await pause(100); return sent(word); };
  const tick = await a.tool('schedule_prompt', { text: 'tick', at: soon(2), every: 1 });
  assert.equal(tick.action, 'scheduled', JSON.stringify(tick));
  const single = await a.tool('schedule_prompt', { text: 'single', at: soon(3600) });
  assert.equal(single.once, true, JSON.stringify(single));
  assert.equal((await a.tool('schedule_prompt', { text: 'x' })).error, 'request-refused', 'a schedule with no time was taken');
  assert.equal(await reach('tick', 1, 30), 1, 'the first run did not go');
  const first = (await events(instance, a.conversation)).find((e) => e.type === 'user' && e.data.text?.endsWith('\n\ntick'));
  assert.match(first.data.text, /^\[P9: your scheduled prompt .* not a message from the user\.\]/);
  const listed = (await a.tool('list_schedules')).schedules.find((s) => s.id === tick.id);
  assert.equal(Date.parse(listed.nextRun), Date.parse(tick.nextRun) + 60000, 'the next run is not a minute after the first');
  instance.child.kill('SIGTERM');
  await once(instance.child, 'exit');
  const second = Date.now() + 4000;
  move(instance, [[tick.id, second], [single.id, second + 3000]]);
  instance = await restart(t, instance, 'state-2');
  assert.equal(await sent('tick'), 1, 'the restart itself sent the recurring prompt');
  assert.equal(await reach('tick', 2, 30), 2, 'after the restart the recurring prompt did not go');
  assert.equal(await reach('single', 1, 30), 1, 'the once prompt did not go after it');
  // Its old MCP client went with the restart: a new one from a fresh 'mcp' message.
  const fresh = (await call(instance, '/chat/events?after=0')).body.cursor;
  // The prompt's user event is seen before its turn ends; a plain 'mcp' that met that turn was steered in and
  // never answered 'mcp:'. Queued, it waits for the turn's end; a 409 (still starting or stopping) is tried again.
  let asked;
  for (let i = 0; i < 100 && (asked = await call(instance, `/chat/${a.conversation}/prompt`, 'POST', { text: 'mcp', when: 'queue' })).status === 409; i += 1) await pause(100);
  assert.ok([200, 202].includes(asked.status), JSON.stringify([asked.status, asked.body]));
  a = await connect(t, instance, a.conversation, fresh);
  const kept = (await a.tool('list_schedules')).schedules;
  assert.deepEqual(kept.map((s) => [s.id, s.everyMinutes, s.paused, Date.parse(s.nextRun)]), [[tick.id, 1, false, second + 60000]], 'the once prompt is still listed, or the recurring one is gone or not a minute on');
  assert.match(kept[0].last, / sent$/);
  // Paused, its time comes and goes.
  const paused = await a.tool('schedule_prompt', { id: tick.id, paused: true, at: soon(1) });
  assert.equal(paused.paused, true, JSON.stringify(paused));
  await pause(Math.max(0, Date.parse(paused.nextRun) + 3000 - Date.now()));
  assert.deepEqual([await sent('tick'), await sent('single')], [2, 1], 'a paused prompt went, or the once prompt went again');
  assert.equal((await a.tool('remove_schedule', { id: tick.id })).action, 'removed');
  assert.deepEqual((await a.tool('list_schedules')).schedules, []);
  console.log('PASS O140: tick went at its time and again after a SIGTERM restart, a minute between its runs, the once prompt once and then off the list, nothing while paused');
});

// #266 FIX1: a worker's own scheduled prompt is P9's, so a paused sprint keeps it for Resume (S13); and a stopped worker
// woken by one takes a place under the worker cap, so at the limit it starts nothing.
test('O140 FIX1: a worker\'s scheduled prompt waits while its sprint is paused and goes on Resume; a stopped worker\'s at the worker cap starts nothing', { timeout: 200000 }, async (t) => {
  const instance = await start(t, { P9_MAX_CHILDREN: '1' }); // the runaway guard at 1
  const a = await agent(t, instance, { mode: 'Auto' });
  const made = await a.tool('open_chat', { text: 'mcp', key: 'w' }), w = await connect(t, instance, made.chat);
  await a.done(made.chat);
  const soon = (s) => new Date(Date.now() + s * 1000).toISOString();
  const turns = async (word) => (await events(instance, made.chat)).filter((e) => e.type === 'user' && e.data.text?.endsWith('\n\n' + word));
  assert.deepEqual(await a.tool('pause_sprint'), { paused: true });
  const wake = await w.tool('schedule_prompt', { text: 'wake', at: soon(2) });
  const cap = await w.tool('schedule_prompt', { text: 'cap', at: soon(3600) }); // moved to after the stop below; its client goes with it
  assert.deepEqual([wake.action, cap.action], ['scheduled', 'scheduled'], JSON.stringify([wake, cap]));
  await until(instance, (e) => e.conversation === made.chat && e.type === 'held' && e.data.text.endsWith('\n\nwake'));
  await pause(1000);
  assert.deepEqual(await turns('wake'), [], 'a paused sprint\'s worker started a turn for its scheduled prompt');
  assert.ok((await events(instance, made.chat)).some((e) => e.type === 'held' && e.data.when === 'pause' && e.data.text.endsWith('\n\nwake')), 'it was not kept for Resume');
  assert.equal((await a.tool('resume_sprint')).sent, 1);
  await until(instance, (e) => e.conversation === made.chat && e.type === 'user' && e.data.text?.endsWith('\n\nwake'));
  await a.done(made.chat);
  // The worker is closed (stopped) and brought back from the archive; another takes the one place the cap leaves.
  assert.deepEqual((await a.tool('stop_chat', { chat: made.chat, close: true })).archived, [made.chat]);
  assert.equal((await a.tool('archive_chat', { chat: made.chat, archived: false })).action, 'unarchived'); // O132: closed is archived; back first
  const other = await a.tool('open_chat', { text: 'hello', key: 'other' });
  await a.done(other.chat);
  assert.equal((await rows(instance)).find((c) => c.id === made.chat).state, 'stopped');
  move(instance, [[cap.id, Date.now() + 500]]);
  const card = `/chat/${made.chat}/schedules`, capped = async () => (await call(instance, card)).body.schedules.find((x) => x.id === cap.id);
  assert.equal((await call(instance, card, 'POST', { id: cap.id, by: 'agent', paused: false })).status, 200); // a change, so the timer is set again
  for (let i = 0; !(await capped()).last && i < 300; i += 1) await pause(100);
  assert.match((await capped()).last, / not sent: too-many-chats/, 'its time did not come, or it was not the cap that refused it');
  await pause(1000);
  assert.deepEqual(await turns('cap'), [], 'a stopped worker\'s scheduled prompt started it past the cap');
  assert.equal((await rows(instance)).find((c) => c.id === made.chat).state, 'stopped');
  console.log('PASS O140 FIX1: wake kept while paused and sent on Resume; cap at a guard of 1 started nothing');
});

// O140, the other-chat path: a schedule aimed at another chat goes as the owner's send_chat with when: queue. A busy
// target keeps it until its turn ends; a once prompt goes once and leaves the owner's list.
test('O140 other chat: a once prompt scheduled to a busy chat waits for its turn to end, arrives once from its owner, and is gone', { timeout: 120000 }, async (t) => {
  const instance = await start(t);
  const a = await agent(t, instance, { mode: 'Auto' });
  const made = await a.tool('open_chat', { text: 'tools 3', title: 'Busy' }); // three 3 s tool calls: a turn of about 9 s
  const busy = await until(instance, (e) => e.conversation === made.chat && e.type === 'update' && e.data.sessionUpdate === 'tool_call');
  const later = await a.tool('schedule_prompt', { chat: made.chat, text: 'later', at: new Date(Date.now() + 2000).toISOString() });
  assert.deepEqual([later.action, later.chat, later.once], ['scheduled', made.chat, true], JSON.stringify(later));
  const held = await until(instance, (e) => e.conversation === made.chat && e.type === 'held' && e.data.text?.endsWith('later'), busy.cursor);
  assert.equal(held.hit.data.when, 'queue', JSON.stringify(held.hit.data));
  await until(instance, (e) => e.conversation === made.chat && e.type === 'user' && e.data.text?.endsWith('later'), held.cursor);
  await a.done(made.chat);
  await pause(3000); // nothing more comes for a once prompt
  const all = await events(instance, made.chat);
  const got = all.filter((e) => e.type === 'user' && e.data.text?.endsWith('later'));
  assert.equal(got.length, 1, 'the once prompt did not arrive exactly once');
  const at = all.indexOf(got[0]), heldAt = all.findIndex((e) => e.type === 'held' && e.data.text?.endsWith('later'));
  const ends = (from, to) => all.slice(from, to).filter((e) => e.type === 'turn-end').length;
  assert.equal(ends(0, heldAt), 0, 'it was held after the busy turn had already ended, so the test did not show the wait');
  assert.equal(ends(heldAt, at), 1, 'it did not wait for the running turn to end');
  assert.equal(got[0].data.from, a.conversation, 'it did not come from the chat that scheduled it');
  assert.deepEqual((await a.tool('list_schedules')).schedules, [], 'the once prompt is still listed');
  console.log('PASS O140 other chat: held while busy (when ' + held.hit.data.when + '), sent after its turn end, once, from its owner; list empty');
});


// O141: the lead's usage watch is its own scheduled prompt (sprint-files.mjs LEAD). Closing the sprint pauses every schedule
// its chats own, so a closed sprint's lead or worker is never woken by one; the schedules stay listed, paused.
// Review 2: a schedule due while Close is under way (here a blocking before-close script holds it 4 s), the worker's own or
// one a chat elsewhere in the project set for it, is not sent; nor can that chat set or turn one back on for it afterwards.
test('O141: closing a sprint pauses its chats\' scheduled prompts, so a closed lead and worker are not woken', { timeout: 180000 }, async (t) => {
  const { instance, project, sprint, made, L, w } = await watchSprint(t, 'setTimeout(() => {}, 4000);');
  const soon = (s) => new Date(Date.now() + s * 1000).toISOString();
  const o = await agent(t, instance, { project }); // a chat elsewhere in the same project
  const watch = await L.tool('schedule_prompt', { text: 'watch', at: soon(3600), every: 10 });
  const wake = await w.tool('schedule_prompt', { text: 'wake', at: soon(3600) });
  const later = await o.tool('schedule_prompt', { chat: made.chat, text: 'later', at: soon(3600), paused: true });
  const began = Date.now();
  const early = await w.tool('schedule_prompt', { text: 'early', at: soon(2) }), nudge = await o.tool('schedule_prompt', { chat: made.chat, text: 'nudge', at: soon(2), every: 1 });
  assert.deepEqual([watch, wake, later, early, nudge].map((x) => x.action), Array(5).fill('scheduled'), JSON.stringify([watch, wake, later, early, nudge]));
  const closed = await call(instance, `/sprints/${sprint}/close`, 'POST', {});
  assert.equal(closed.status, 200, JSON.stringify(closed));
  assert.ok(Date.now() - began > 3500, 'Close did not span the early schedules\' time');
  // The closed chats' own times come. The timer takes the earliest due first, so once the open chat's prompt went, theirs had their turn.
  move(instance, [[watch.id, Date.now()], [wake.id, Date.now()], [early.id, Date.now()], [nudge.id, Date.now()]]); // early and nudge were put off by the Close: their next try
  assert.equal((await o.tool('schedule_prompt', { text: 'after', at: soon(1) })).action, 'scheduled');
  await until(instance, (e) => e.conversation === o.conversation && e.type === 'user' && e.data.text?.endsWith('\n\nafter'));
  await pause(1000);
  const got = async (id, word) => (await events(instance, id)).filter((e) => e.type === 'user' && e.data.text?.endsWith('\n\n' + word));
  assert.deepEqual(await got(sprint, 'watch'), [], 'a closed sprint\'s lead was woken by its schedule');
  assert.deepEqual(await got(made.chat, 'wake'), [], 'a closed sprint\'s worker was woken by its schedule');
  assert.deepEqual(await got(made.chat, 'early'), [], 'a schedule due during Close woke the worker');
  assert.deepEqual(await got(made.chat, 'nudge'), [], 'another chat\'s schedule woke a closed sprint\'s worker');
  assert.equal((await o.tool('schedule_prompt', { chat: made.chat, text: 'again', at: soon(60) })).error, 'sprint-closed', 'a new schedule for a closed sprint\'s worker was taken');
  assert.equal((await o.tool('schedule_prompt', { id: later.id, paused: false })).error, 'sprint-closed', 'a schedule for a closed sprint\'s worker was turned back on');
  assert.match((await o.tool('list_schedules')).schedules.find((x) => x.id === nudge.id).last, /not sent: sprint-closed/);
  // Kept, paused (read from the store: a closed chat's own tools are refused).
  const db = new DatabaseSync(ledgerPath(instance), { timeout: 5000 }); t.after(() => db.close());
  assert.deepEqual(db.prepare("SELECT owner, paused FROM schedules WHERE text IN ('watch', 'wake') ORDER BY owner = ? DESC").all(sprint).map((r) => [r.owner, r.paused]), [[sprint, 1], [made.chat, 1]]);
  console.log('PASS O141: close paused the lead\'s and the worker\'s schedules; neither woke');
});

// O141 review 4: a once prompt due while Close is under way is not sent then; a Close that fails (its blocking before-close
// script exits 1 once the test has seen the prompt waiting, review 6: not after a fixed time) keeps it, and it goes shortly after.
test('O141: a once prompt due during a Close that fails is kept and goes after', { timeout: 120000 }, async (t) => {
  const { instance, sprint, made, w } = await watchSprint(t, "import { existsSync } from 'node:fs'; setInterval(() => existsSync(new URL('./go', import.meta.url)) && process.exit(1), 100); setTimeout(() => process.exit(1), 9000);");
  const early = await w.tool('schedule_prompt', { text: 'early', at: new Date(Date.now() + 3000).toISOString() });
  assert.equal(early.action, 'scheduled', JSON.stringify(early));
  const closing = call(instance, `/sprints/${sprint}/close`, 'POST', {});
  // Review 5: due while Close runs, it stays listed (waiting), so a crash or a Close that succeeds cannot lose it unpaused.
  let listed;
  for (let i = 0; i < 16 && !/waiting/.test(listed?.last ?? ''); i++) { await pause(500); listed = (await w.tool('list_schedules')).schedules.find((x) => x.id === early.id); }
  assert.match(listed?.last ?? '', /waiting/, 'still listed and waiting while Close runs: ' + JSON.stringify(listed));
  writeFileSync(path.join(instance.workspace, 'go'), ''); // now the before-close script refuses Close
  const closed = await closing;
  assert.notEqual(closed.status, 200, 'the failing before-close script refused Close: ' + JSON.stringify(closed));
  const got = async () => (await events(instance, made.chat)).filter((e) => e.type === 'user' && e.data.text?.endsWith('\n\nearly'));
  assert.deepEqual(await got(), [], 'not sent while Close was under way');
  for (let i = 0; i < 40 && !(await got()).length; i++) await pause(500);
  assert.equal((await got()).length, 1, 'sent once after the Close failed');
  console.log('PASS O141 review 4: a once prompt due during a failed Close was kept and sent after');
});

// O141 review 3: Close stops every chat of its sprint, but a prompt already on its way (a schedule sent just before Close)
// reads the project note before it connects an agent. A Stop during that read wins: nothing starts. The read is slowed
// (P9_NOTE_MS) so the Stop lands inside it every time.
test('O141: a Stop while a prompt reads its project note wins, so a prompt already on its way does not start after Close', { timeout: 120000 }, async (t) => {
  const instance = await start(t, { P9_NOTE_MS: '2500' });
  const chat = (await call(instance, '/chat', 'POST', { provider: 'codex', title: 'Stopped while starting' })).body.conversation;
  const prompting = call(instance, `/chat/${chat}/prompt`, 'POST', { text: 'hello' });
  await pause(800);
  const stopped = await call(instance, `/chat/${chat}/stop`, 'POST', {});
  assert.equal(stopped.status, 200, JSON.stringify(stopped));
  const sent = await prompting;
  assert.equal(sent.body?.error ?? sent.body?.reason, 'stopping', 'a prompt starting through a Stop was taken: ' + JSON.stringify(sent));
  await pause(1500);
  const types = (await events(instance, chat)).map((e) => e.type);
  assert.ok(!types.includes('user') && !types.includes('turn-end'), 'the prompt ran after Stop: ' + JSON.stringify(types));
});

// O246: the user's message and a P9 notice that both waited behind a running turn are never one prompt: each gets a
// turn of its own, in its own sender's mode. The notice (a scheduled prompt, sent by P9 with no mode) runs in the chat's
// mode (Plan); the user's message, sent for Auto, runs in Auto after it. Joined, the notice ran in the user's Auto.
test('O246: a P9 notice and the user\'s message waiting behind a turn go as two prompts, each in its own sender\'s mode', { timeout: 120000 }, async (t) => {
  const instance = await start(t);
  await call(instance, '/file-protection', 'POST', { on: false });
  const a = await agent(t, instance);
  const chat = a.conversation;
  const mark = (await call(instance, '/chat/events?after=0')).body.cursor;
  const notice = await a.tool('schedule_prompt', { text: 'notice', at: new Date(Date.now() + 3000).toISOString() });
  assert.equal(notice.action, 'scheduled', JSON.stringify(notice));
  assert.equal((await call(instance, `/chat/${chat}/prompt`, 'POST', { text: 'gate', mode: 'Plan' })).status, 202);
  const { cursor: gate } = await until(instance, (e) => e.conversation === chat && e.data?.content?.text === 'gating');
  const held = async (text) => (await events(instance, chat)).some((e) => e.cursor > mark && e.type === 'held' && String(e.data?.text).endsWith(text));
  for (let i = 0; !(await held('\n\nnotice')) && i < 300; i += 1) await pause(100);
  assert.ok(await held('\n\nnotice'), 'the P9 notice did not wait behind the turn');
  const mine = await call(instance, `/chat/${chat}/prompt`, 'POST', { text: 'mode', mode: 'Auto', when: 'queue' });
  assert.ok(mine.body.held, JSON.stringify(mine.body));
  writeFileSync(path.join(instance.workspace, 'go'), ''); // a chat with no project works in the workspace
  const after = async () => (await events(instance, chat)).filter((e) => e.cursor > gate);
  for (let i = 0; !(await after()).some((e) => e.data?.content?.text === 'mode:auto') && i < 300; i += 1) await pause(100);
  await pause(1500); // nothing more comes after the two prompts
  const trail = (await after()).filter((e) => e.type === 'user' || e.type === 'mode').map((e) => e.type === 'mode' ? 'mode:' + e.data.name : e.data.from === 'p9' && e.data.text.endsWith('\n\nnotice') ? 'p9 notice' : e.data.from === undefined && e.data.text === 'mode' ? 'user mode' : JSON.stringify(e.data));
  // The notice's turn sets no mode (it stays in Plan); the user's sets Auto, and the agent answers in Auto.
  assert.deepEqual(trail, ['p9 notice', 'user mode', 'mode:Auto'], 'not two prompts each in its own sender\'s mode');
  assert.ok((await after()).some((e) => e.data?.content?.text === 'mode:auto'), 'the user\'s message did not run in Auto');
  console.log('PASS O246: a P9 notice and the user\'s message that waited went as two prompts, the notice in Plan, the user\'s in Auto');
});

// O140 UI: the Macro card's routes. The person schedules a prompt for the chat; it goes as their own queued message (no
// P9 mark). The agent's own schedule is listed beside it marked by: agent; the card may pause and remove it, never edit it.
test('O140: the card schedules the person\'s own prompt, which reaches the chat unmarked; it lists, pauses and removes the agent\'s', { timeout: 120000 }, async (t) => {
  const instance = await start(t);
  await call(instance, '/file-protection', 'POST', { on: false });
  const a = await agent(t, instance);
  const id = a.conversation, url = `/chat/${id}/schedules`;
  const soon = (s) => new Date(Date.now() + s * 1000).toISOString();
  const theirs = await a.tool('schedule_prompt', { text: 'theirs', at: soon(3600) });
  assert.equal(theirs.action, 'scheduled', JSON.stringify(theirs));
  const mine = await call(instance, url, 'POST', { text: 'mine', at: soon(2) });
  assert.equal(mine.status, 200, JSON.stringify(mine.body));
  const listed = (await call(instance, url)).body.schedules;
  assert.deepEqual(listed.map((x) => [x.text, x.by]).sort(), [['mine', 'you'], ['theirs', 'agent']], JSON.stringify(listed));
  // The agent's: text or time from the card is refused; pausing and removing are not.
  assert.equal((await call(instance, url, 'POST', { id: theirs.id, by: 'agent', text: 'changed' })).status, 400, 'the card changed the agent\'s text');
  const held = await call(instance, url, 'POST', { id: theirs.id, by: 'agent', paused: true });
  assert.equal(held.body.paused, true, JSON.stringify(held.body));
  assert.equal((await call(instance, '/chat/nope/schedules')).status, 404);
  // The person's goes as their own words: exactly the text, not from P9.
  const got = async () => (await events(instance, id)).filter((e) => e.type === 'user' && e.data.text === 'mine');
  for (let i = 0; (await got()).length < 1 && i < 300; i += 1) await pause(100);
  const [sent] = await got();
  assert.ok(sent, 'the person\'s scheduled prompt did not reach the chat');
  assert.notEqual(sent.data.from, 'p9', 'the person\'s prompt was marked as P9\'s');
  assert.equal((await call(instance, `${url}/${theirs.id}?by=agent`, 'DELETE')).body.action, 'removed');
  assert.deepEqual((await call(instance, url)).body.schedules, [], 'a sent once prompt or a removed one is still listed');
  console.log('PASS O140 UI: the person\'s prompt went as their own message; the agent\'s was listed, paused and removed, not edited');
});

test('the person\'s scheduled prompt declines an approval the chat is waiting on, as their typed message does', { timeout: 120000 }, async (t) => {
  const instance = await start(t);
  await call(instance, '/file-protection', 'POST', { on: false });
  const a = await agent(t, instance);
  const id = a.conversation;
  await call(instance, `/chat/${id}/prompt`, 'POST', { text: 'permission' });
  const { cursor } = await until(instance, (e) => e.type === 'approval' && e.conversation === id);
  const mine = await call(instance, `/chat/${id}/schedules`, 'POST', { text: 'still there?', at: new Date(Date.now() + 2000).toISOString() });
  assert.equal(mine.status, 200, JSON.stringify(mine.body));
  const done = await until(instance, (e) => e.conversation === id && e.type === 'update' && e.data.content?.text?.startsWith('permission:cancelled'), cursor)
    .catch(() => null);
  assert.ok(done, 'the scheduled prompt left the approval waiting');
  const went = await until(instance, (e) => e.conversation === id && e.type === 'update' && /(got|echo):still there\?/.test(e.data.content?.text ?? ''), cursor)
    .catch(() => null);
  assert.ok(went, 'the scheduled prompt declined the approval but never reached the agent');
  console.log('PASS: the scheduled prompt declined the open approval and reached the agent');
});

// The agent sees the person's schedules on its chat and may pause them when asked to stop one; resuming, changing and
// removing them stay the person's.
test('pause_schedule: the agent lists the person\'s schedule on its chat and pauses it, never removes it', { timeout: 120000 }, async (t) => {
  const instance = await start(t);
  await call(instance, '/file-protection', 'POST', { on: false });
  const a = await agent(t, instance);
  const url = `/chat/${a.conversation}/schedules`;
  const nudge = await call(instance, url, 'POST', { text: 'continue with the plan', every: 45 });
  assert.equal(nudge.status, 200, JSON.stringify(nudge.body));
  const own = await a.tool('schedule_prompt', { text: 'wake', every: 60 });
  const listed = (await a.tool('list_schedules')).schedules;
  assert.deepEqual(listed.map((x) => [x.text, x.by, x.paused]), [['wake', 'agent', false], ['continue with the plan', 'you', false]], JSON.stringify(listed));
  assert.equal((await a.tool('remove_schedule', { id: nudge.body.id })).error, 'schedule-not-found', 'the agent removed the person\'s schedule');
  assert.equal((await a.tool('schedule_prompt', { id: nudge.body.id, text: 'x' })).error, 'schedule-not-found', 'the agent changed the person\'s schedule');
  const held = await a.tool('pause_schedule', { id: nudge.body.id });
  assert.equal(held.paused, true, JSON.stringify(held));
  assert.equal((await a.tool('pause_schedule', { id: own.id })).paused, true);
  assert.equal((await a.tool('pause_schedule', { id: 'nope' })).error, 'schedule-not-found');
  const card = (await call(instance, url)).body.schedules;
  assert.deepEqual(card.map((x) => [x.text, x.by, x.paused]).sort(), [['continue with the plan', 'you', true], ['wake', 'agent', true]], JSON.stringify(card));
  console.log('PASS pause_schedule: the person\'s schedule was listed and paused by the agent, not removed or changed');
});

// A schedule set with start makes a new, ordinary chat at each run and sends the prompt there as the person's own,
// in the mode picked for it, or with none picked in Settings > New chats start in. A start the agent cannot run is refused.
test('O487: a scheduled prompt with start runs in a new chat, in the mode picked, else New chats start in', { timeout: 120000 }, async (t) => {
  const instance = await start(t);
  await call(instance, '/file-protection', 'POST', { on: false });
  const a = await agent(t, instance);
  const url = `/chat/${a.conversation}/schedules`, soon = (s) => new Date(Date.now() + s * 1000).toISOString();
  assert.equal((await call(instance, url, 'POST', { text: 'mode', at: soon(60), start: { provider: 'claude', mode: 'Nope' } })).status, 400, 'a mode the agent does not list was taken');
  assert.equal((await call(instance, url, 'POST', { text: 'mode', at: soon(60), start: { provider: 'nope' } })).status, 400, 'an unknown agent was taken');
  const own = await a.tool('schedule_prompt', { text: 'wake', at: soon(3600) });
  assert.equal((await call(instance, url, 'POST', { id: own.id, by: 'agent', start: { provider: 'claude' } })).status, 400, 'the card gave the agent\'s schedule a start');
  assert.equal((await a.tool('schedule_prompt', { text: 'x', at: soon(3600), start: { provider: 'claude' } })).error, 'request-refused', 'the agent set a start');
  const later = await call(instance, url, 'POST', { text: 'later', at: soon(3600), start: { provider: 'claude' } });
  assert.equal((await call(instance, url, 'POST', { id: later.body.id, start: null })).body.start ?? null, null, 'start: null did not go back to This chat');
  await call(instance, url + '/' + later.body.id, 'DELETE');
  assert.equal((await call(instance, '/start-defaults', 'POST', { set: { claude: { mode: 'Auto' } } })).status, 200);
  const picked = await call(instance, url, 'POST', { text: 'mode', at: soon(2), start: { provider: 'claude', mode: 'Plan' } });
  assert.deepEqual(picked.body.start, { provider: 'claude', mode: 'Plan' }, JSON.stringify(picked.body));
  await call(instance, url, 'POST', { text: 'mode', at: soon(3), start: { provider: 'claude' } });
  // Each run's own chat: not the chat it was set in, made with the prompt's first line as its title, the text unmarked.
  const runs = async () => (await call(instance, '/chat/events?after=0')).body.events.filter((e) => e.conversation !== a.conversation && e.type === 'update' && /^mode:/.test(e.data.content?.text ?? ''));
  for (let i = 0; (await runs()).length < 2 && i < 300; i += 1) await pause(100);
  const got = await runs();
  assert.deepEqual(got.map((e) => e.data.content.text).sort(), ['mode:auto', 'mode:plan'], JSON.stringify(got.map((e) => e.data)));
  assert.equal(new Set(got.map((e) => e.conversation)).size, 2, 'the two runs did not each get a chat of their own');
  const made = (await call(instance, '/chat')).body;
  const rows = made.conversations.filter((c) => got.some((e) => e.conversation === c.id));
  assert.deepEqual(rows.map((c) => [c.title, c.parent ?? null]), [['mode', null], ['mode', null]], JSON.stringify(rows));
  const typed = (await events(instance, got[0].conversation)).find((e) => e.type === 'user');
  assert.equal(typed.data.text, 'mode'); assert.notEqual(typed.data.from, 'p9');
  assert.deepEqual((await call(instance, url)).body.schedules.map((x) => x.text), ['wake'], 'a sent once prompt is still listed');
  console.log('PASS O487: each run made its own chat, titled "mode", in Plan (picked) and Auto (New chats start in)');
});

// A scheduled job is set in no chat: each run starts a new chat in its project, on the agent
// and mode it was set up with; a model the agent does not offer falls back to Settings' default, as New chat does.
test('O494: a scheduled job starts a new chat in its project, in its mode, at each run', { timeout: 120000 }, async (t) => {
  const instance = await start(t);
  await call(instance, '/file-protection', 'POST', { on: false });
  const project = (await call(instance, '/projects', 'POST', { name: 'Jobs', work: { kind: 'new', parent: '', name: 'jobs' } })).body.project.id;
  const soon = (s) => new Date(Date.now() + s * 1000).toISOString();
  for (const bad of [{ text: 'job', at: soon(60) }, { text: 'job', at: soon(60), start: { provider: 'claude', mode: 'Nope' } },
    { text: 'job', at: soon(60), start: { provider: 'claude', colour: 'red' } }, { text: 'job', at: soon(60), start: { provider: 'claude', model: 7 } }, { text: 'job', at: soon(60), chat: 'x', start: { provider: 'claude' } }])
    assert.equal((await call(instance, '/jobs', 'POST', bad)).status, 400, JSON.stringify(bad));
  const made = await call(instance, '/jobs', 'POST', { text: 'job run\nmore', at: soon(2), start: { provider: 'claude', mode: 'Plan', model: 'not-offered', effort: 'max', project } });
  assert.equal(made.status, 200, JSON.stringify(made.body));
  assert.deepEqual(made.body.start, { provider: 'claude', mode: 'Plan', model: 'not-offered', effort: 'max', project });
  const later = (await call(instance, '/jobs', 'POST', { text: 'later', at: soon(3600), every: 1440, start: { provider: 'claude', project } })).body;
  assert.equal((await call(instance, '/jobs', 'POST', { id: later.id, paused: true })).body.paused, true, 'a job was not paused by id alone');
  const runs = async () => (await call(instance, '/chat/events?after=0')).body.events.filter((e) => e.type === 'user' && e.data.text === 'job run\nmore');
  for (let i = 0; !(await runs()).length && i < 300; i += 1) await pause(100);
  const [run] = await runs();
  assert.ok(run, 'the job did not run');
  const row = (await call(instance, '/chat')).body.conversations.find((c) => c.id === run.conversation);
  assert.deepEqual([row.title, row.project, row.parent ?? null], ['job run', project, null], JSON.stringify(row));
  assert.notEqual(run.data.from, 'p9');
  const mode = async () => (await call(instance, '/chat/events?after=0')).body.events.find((e) => e.conversation === run.conversation && e.type === 'mode');
  for (let i = 0; !(await mode()) && i < 300; i += 1) await pause(100);
  assert.equal((await mode())?.data.name, 'Plan');
  const left = (await call(instance, '/jobs')).body.jobs;
  assert.deepEqual(left.map((x) => [x.text, x.paused, x.everyMinutes]), [['later', true, 1440]], 'a once job is still listed');
  assert.equal((await call(instance, '/jobs/' + later.id, 'DELETE')).status, 200);
  assert.deepEqual((await call(instance, '/jobs')).body.jobs, []);
  // A once job that cannot run (its project is gone) stays listed, paused, with why, instead of leaving as if it ran.
  const lost = (await call(instance, '/jobs', 'POST', { text: 'lost', at: soon(1), start: { provider: 'claude', project: '00000000-0000-4000-8000-000000000000' } })).body;
  const kept = async () => (await call(instance, '/jobs')).body.jobs.find((x) => x.id === lost.id);
  for (let i = 0; !/not sent/.test((await kept())?.last ?? '') && i < 300; i += 1) await pause(100);
  const gone = await kept();
  assert.deepEqual([gone?.paused, /^\S+ not sent: /.test(gone?.last ?? '')], [true, true], 'a once job that could not run left the list or is not paused: ' + JSON.stringify(gone));
  assert.equal((await call(instance, '/jobs/' + lost.id, 'DELETE')).status, 200);
  // The cap names jobs, not a chat or an agent tool.
  for (let i = 0; i < 20; i++) assert.equal((await call(instance, '/jobs', 'POST', { text: 'n' + i, at: soon(3600), start: { provider: 'claude', project } })).status, 200);
  const full = await call(instance, '/jobs', 'POST', { text: 'one more', at: soon(3600), start: { provider: 'claude', project } });
  assert.match(full.body.detail, /^At most 20 jobs: remove one first\.$/, JSON.stringify(full.body));
  // The desktop window's routes for the form's one store call: what the store sends each reaches only its route.
  const routes = projectRoutes((v) => /^[0-9a-f-]{36}$/.test(v ?? ''));
  assert.deepEqual([routes.jobs({ job: undefined }), routes.jobs({ job: { text: 'x' } }), routes.jobs({ job: later.id })],
    [['GET', '/jobs'], ['POST', '/jobs', { text: 'x' }], ['DELETE', '/jobs/' + later.id]]);
  assert.deepEqual([routes.jobs({ job: 'x' }), routes.jobs({ job: '../x' }), routes.jobs({ job: [] }), routes.jobs({ job: {}, id: 'x' })], [false, false, false, false]);
  console.log('PASS O494: the job ran once in a new chat in its project, titled "job run", in Plan');
});

// The Library page's two routes: every chat's prompts in one list, each with its chat and whose it is, and Run now on the
// person's own and on a job, never on an agent's own.
test('the Library lists every chat\'s scheduled prompts and runs the person\'s own now, never an agent\'s', { timeout: 120000 }, async (t) => {
  const instance = await start(t);
  await call(instance, '/file-protection', 'POST', { on: false });
  const project = (await call(instance, '/projects', 'POST', { name: 'Lib', work: { kind: 'new', parent: '', name: 'lib' } })).body.project.id;
  const a = (await call(instance, '/chat', 'POST', { provider: 'claude', title: 'Alpha', project })).body, b = (await call(instance, '/chat', 'POST', { provider: 'claude', title: 'Beta' })).body;
  const at = new Date(Date.now() + 3600_000).toISOString(), url = (c) => '/chat/' + c.conversation + '/schedules';
  const mine = (await call(instance, url(a), 'POST', { text: 'mine', at, every: 60 })).body;
  await call(instance, url(b), 'POST', { text: 'beta', at });
  const job = (await call(instance, '/jobs', 'POST', { text: 'a job', at, start: { provider: 'claude', project } })).body;
  const list = async () => (await call(instance, '/schedules')).body.schedules;
  assert.deepEqual((await list()).map((x) => [x.text, x.by, x.home, x.title, x.project]).sort(),
    [['beta', 'you', b.conversation, 'Beta', null], ['mine', 'you', a.conversation, 'Alpha', project]], 'a job is in GET /jobs, not here');
  const said = async (text) => (await call(instance, '/chat/events?after=0')).body.events.filter((e) => e.type === 'user' && e.data.text === text);
  assert.equal((await call(instance, '/schedules/' + mine.id + '/run', 'POST', {})).status, 200);
  for (let i = 0; !(await said('mine')).length && i < 300; i += 1) await pause(100);
  assert.deepEqual((await said('mine')).map((e) => [e.conversation, e.data.from ?? null]), [[a.conversation, null]], 'it did not reach its own chat as the person\'s');
  assert.equal((await list()).find((x) => x.id === mine.id).nextRun, mine.nextRun, 'Run now moved its next run');
  assert.equal((await call(instance, '/schedules/' + job.id + '/run', 'POST', {})).status, 200);
  for (let i = 0; !(await said('a job')).length && i < 300; i += 1) await pause(100);
  assert.equal((await said('a job')).length, 1);
  assert.deepEqual((await call(instance, '/jobs')).body.jobs, [], 'a once job run now is still listed');
  assert.equal((await call(instance, '/schedules/' + job.id + '/run', 'POST', {})).status, 404);
  const g = await agent(t, instance), own = await g.tool('schedule_prompt', { text: 'agents own', at });
  assert.equal((await list()).find((x) => x.id === own.id)?.by, 'agent');
  assert.equal((await call(instance, '/schedules/' + own.id + '/run', 'POST', {})).status, 400, 'an agent\'s own was run');
  assert.deepEqual(await said('agents own'), []);
  const routes = projectRoutes((v) => /^[0-9a-f-]{36}$/.test(v ?? ''));
  assert.deepEqual([routes.allSchedules({}), routes.runSchedule({ schedule: job.id })], [['GET', '/schedules'], ['POST', '/schedules/' + job.id + '/run']]);
  assert.deepEqual([routes.runSchedule({ schedule: '../x' }), routes.runSchedule({}), routes.runSchedule({ schedule: job.id, id: 'x' }), routes.allSchedules({ id: 'x' })], [false, false, false, false]);
});

test('review: a scheduled chat uses its project’s exact saved outside folder in Plan', { timeout: 45000 }, async (t) => {
  const instance = await start(t);
  const folder = path.join(instance.directory, 'outside-work');
  await mkdir(folder);
  const made = await call(instance, '/projects', 'POST', { name: 'Example', work: { kind: 'linked', folder: await realpath(folder) } });
  assert.equal(made.status, 201, JSON.stringify(made.body));
  const project = made.body.project.id;
  const job = await call(instance, '/jobs', 'POST', { text: 'Check the example', at: new Date(Date.now() + 60000).toISOString(), start: { provider: 'claude', project, mode: 'Plan' } });
  assert.equal(job.status, 200, JSON.stringify(job.body));
  const ran = await call(instance, '/schedules/' + job.body.id + '/run', 'POST', {});
  assert.equal(ran.status, 200, JSON.stringify(ran.body));
  const { hit } = await until(instance, (event) => event.type === 'user' && event.data.text === 'Check the example');
  const row = (await rows(instance)).find((chat) => chat.id === hit.conversation);
  assert.deepEqual([row.project, row.folder], [project, await realpath(folder)]);
  const mode = await until(instance, (event) => event.conversation === row.id && event.type === 'mode' && event.data.name === 'Plan');
  assert.ok(mode.hit);
});
// Deleting and archiving, through the daemon: what goes with a deleted chat, and what Remove all on the Library page may take.
test('a deleted chat takes its schedules; Remove all takes only the ones an archived chat keeps for itself, and none of a chat brought back', { timeout: 120000 }, async (t) => {
  const instance = await start(t), at = new Date(Date.now() + 3600_000).toISOString();
  const make = async (title) => (await call(instance, '/chat', 'POST', { provider: 'claude', title })).body.conversation;
  const set = async (id, text) => (await call(instance, `/chat/${id}/schedules`, 'POST', { text, at })).body.id;
  const texts = async () => (await call(instance, '/schedules')).body.schedules.map((x) => x.text).sort();
  const archive = (id, archived) => call(instance, `/chat/${id}/archive`, 'POST', { archived });
  const clear = (ids) => call(instance, '/schedules/remove', 'POST', { ids });
  const [open, shut, back, gone] = [await make('Open'), await make('Shut'), await make('Back'), await make('Gone')];
  const ids = [await set(open, 'open'), await set(shut, 'shut'), await set(back, 'back'), await set(gone, 'gone')];
  // An empty chat with a schedule is not dropped without a question, as a switch of agent would.
  assert.deepEqual(await call(instance, `/chat/${gone}/delete`, 'POST', { empty: true }).then((r) => [r.status, r.body.error]), [409, 'has-schedules']);
  assert.deepEqual(await texts(), ['back', 'gone', 'open', 'shut']);
  assert.equal((await call(instance, `/chat/${gone}/delete`, 'POST', {})).status, 200);
  assert.deepEqual(await texts(), ['back', 'open', 'shut']);
  // Archived, nothing goes; brought back before Remove all, its schedule stays.
  await archive(shut, true); await archive(back, true);
  assert.deepEqual(await texts(), ['back', 'open', 'shut'], 'archiving took schedules');
  await archive(back, false);
  assert.deepEqual((await clear(ids)).body, { action: 'removed', removed: [ids[1]] });
  assert.deepEqual(await texts(), ['back', 'open']);
  assert.deepEqual((await clear(ids)).body.removed, []);
  for (const bad of [undefined, [], 'x', [1]]) assert.equal((await clear(bad)).status, 400, JSON.stringify(bad));
  // One an archived chat's agent set to an open chat still goes there, so it stays.
  const g = await agent(t, instance), own = await g.tool('schedule_prompt', { text: 'to itself', at });
  assert.ok(own.id, JSON.stringify(own));
  const home = (await call(instance, '/schedules')).body.schedules.find((x) => x.id === own.id).home;
  const db = new DatabaseSync(path.join(instance.directory, '.local', 'state', 'p9-foundation', 'p9.db'), { timeout: 5000 }); t.after(() => db.close());
  db.prepare("INSERT INTO schedules (id, owner, chat, text, every, next) VALUES ('across', ?, ?, 'to the open chat', 60, ?)").run(home, open, Date.now() + 3600_000);
  await archive(home, true);
  assert.deepEqual((await clear([own.id, 'across'])).body.removed, [own.id]);
  assert.deepEqual(await texts(), ['back', 'open', 'to the open chat']);
  const routes = projectRoutes((v) => /^[0-9a-f-]{36}$/.test(v ?? ''));
  assert.deepEqual(routes.clearSchedules({ ids: [ids[0]] }), ['POST', '/schedules/remove', { ids: [ids[0]] }]);
  assert.deepEqual([routes.clearSchedules({}), routes.clearSchedules({ ids: [] }), routes.clearSchedules({ ids: ['../x'] }), routes.clearSchedules({ ids: [ids[0]], x: 1 })], [false, false, false, false]);
});
});
