// Capcom's briefing (CAPCOM-PLAN.md phase 6): a Claude worker gets its brief, then its /goal alone; archive_chat sends /goal clear
// first; Capcom asks what a worker needs to be hands-off once per worker (hands_off, a tick-all-or-some Ask), and the
// answer is that project's one permissions list, a new answer replacing the old.
import test from 'node:test';
import assert from 'node:assert/strict';
import { start, call, agent, until, events, rows, pause } from './delegate-helpers.mjs';

const BRIEF = 'Your brief. Read it and reply only "ok": your goal follows at once as /goal, and you start work then.\n\n';
// The worker's /goal turn ended: its agent answered the goal.
const aimed = (instance, id) => until(instance, (e) => e.conversation === id && e.data?.content?.text === 'goal sent');

const said = async (instance, id) => (await events(instance, id)).filter((e) => e.type === 'user').map((e) => e.data.text);
const open = async (instance, p, args) => {
  const after = (await call(instance, '/chat/events?after=0')).body.cursor;
  const made = await p.tool('open_chat', args);
  assert.ok(made.chat, JSON.stringify(made));
  await until(instance, (e) => e.conversation === p.conversation && e.type === 'lane', after); // its brief's turn ended
  return made.chat;
};

test('Capcom brief: a Claude worker gets its brief, then its /goal alone; archive sends /goal clear first', { timeout: 180000 }, async (t) => {
  const instance = await start(t);
  const p = await agent(t, instance, { front: true });
  const w1 = await open(instance, p, { text: 'hello', title: 'W1', goal: 'Build the thing' });
  await aimed(instance, w1);
  assert.deepEqual((await said(instance, w1)).slice(0, 2), [BRIEF + 'hello', '/goal Build the thing'], 'the brief first, then the /goal alone');
  assert.equal((await rows(instance)).find((c) => c.id === w1).goal?.status, 'active', 'the worker keeps the goal');
  // No goal given: the item is the goal, else the brief's first line.
  const w2 = await open(instance, p, { text: '\nShip the docs\nmore detail', title: 'W2' });
  await aimed(instance, w2);
  assert.equal((await said(instance, w2))[1], '/goal Ship the docs');
  const w4 = await open(instance, p, { text: '# Task\nwrite it', title: 'W4', item: 'Fix the login', done_means: 'it logs in', checks: ['log in'] });
  await aimed(instance, w4);
  assert.equal((await said(instance, w4))[1], '/goal Fix the login');
  // A Codex worker keeps no goal: it gets the brief alone.
  await call(instance, '/delegation', 'POST', { start: 'agent' }); // W1, W2 and W4 hold the first three
  const cx = await open(instance, p, { text: 'hello', title: 'CX', provider: 'codex' });
  assert.deepEqual(await said(instance, cx), ['hello'], 'no /goal for an agent that keeps none');
  await pause(4000); // past the end hold, so W1's last end has reached the back lane
  const before = (await p.tool('ledger')).workers[w1].status;
  const done = await p.tool('archive_chat', { chat: w1 });
  assert.deepEqual(done, { chat: w1, action: 'archived' });
  const w1Said = await said(instance, w1);
  assert.equal(w1Said.at(-1), '/goal clear', 'the goal is cleared before the archive');
  assert.ok((await events(instance, w1)).filter((e) => e.data?.content?.text === 'goal sent').length === 2, 'the agent took the clear');
  // The /goal clear turn's end is not sent on to the back lane of a worker already archived.
  const after = (await call(instance, '/chat/events?after=0')).body.cursor;
  await pause(5000);
  const later = (await call(instance, `/chat/events?after=${after}`)).body.events;
  assert.ok(!later.some((e) => e.conversation === p.conversation && e.type === 'lane'), JSON.stringify(later.map((e) => [e.conversation, e.type])));
  assert.equal((await p.tool('ledger')).workers[w1].status, before, 'W1\'s line keeps its status');
  // A plain parent's worker gets no /goal.
  const plain = await agent(t, instance, { mode: 'Auto' });
  const kid = await plain.tool('open_chat', { text: 'hello', title: 'Kid' });
  await until(instance, (e) => e.conversation === kid.chat && e.data?.content?.text === 'echo:hello');
  assert.deepEqual(await said(instance, kid.chat), ['hello']);
  console.log('PASS Capcom brief: W1 said ' + JSON.stringify(w1Said) + '; W2 goal from its first line; a plain worker gets none');
});

test('Capcom brief: wait_chat keeps a briefed worker working until its /goal turn ends; a brief stopped gets no /goal', { timeout: 180000 }, async (t) => {
  const instance = await start(t);
  const p = await agent(t, instance, { front: true });
  const made = await p.tool('open_chat', { text: 'hello', title: 'W6' });
  const waited = await p.tool('wait_chat', { chat: made.chat });
  assert.deepEqual([waited.ended, waited.last], [true, 'goal sent'], 'the brief\'s "ok" is not the worker\'s end');
  // Stopped during its brief: no /goal follows, and its next turn's end is reported as usual.
  const slow = await p.tool('open_chat', { text: 'slow', title: 'W7' });
  await until(instance, (e) => e.conversation === slow.chat && e.data?.content?.text === 'working');
  await p.tool('stop_chat', { chat: slow.chat });
  await until(instance, (e) => e.conversation === slow.chat && e.type === 'turn-end');
  const after = (await call(instance, '/chat/events?after=0')).body.cursor;
  await p.tool('send_chat', { chat: slow.chat, text: 'hello' });
  await until(instance, (e) => e.conversation === p.conversation && e.type === 'lane', after); // its end reached the back lane
  await pause(2000);
  assert.ok(!(await said(instance, slow.chat)).some((t) => t.startsWith('/goal')), JSON.stringify(await said(instance, slow.chat)));
  console.log('PASS Capcom brief: wait_chat ended on ' + JSON.stringify(waited.last) + '; a stopped brief got no /goal');
});

test('Capcom brief: the hands-off Ask goes once per worker, and a second answer replaces the project\'s list', { timeout: 180000 }, async (t) => {
  const instance = await start(t);
  await call(instance, '/asks/setting', 'POST', { on: true });
  const p = await agent(t, instance, { front: true });
  const w1 = await open(instance, p, { text: 'hello', title: 'W1' });
  const w2 = await open(instance, p, { text: 'hello', title: 'W2' });
  const first = await p.tool('hands_off', { chat: w1, options: ['Run tests', 'Push branches', 'Edit files'], ticked: ['Run tests'] });
  assert.ok(first.askId, JSON.stringify(first));
  assert.deepEqual(first.perms, []);
  const again = await p.tool('hands_off', { chat: w1, options: ['Run tests'] });
  assert.equal(again.error, 'already-asked', JSON.stringify(again));
  const asks = (await call(instance, '/asks?chat=' + p.conversation)).body.asks;
  assert.equal(asks.length, 1, 'one Ask, not two');
  assert.deepEqual([asks[0].pick, asks[0].ticked], ['some', ['Run tests']]);
  // Not Capcom: refused, and not listed to a plain chat.
  const plain = await agent(t, instance);
  await assert.rejects(() => plain.tool('hands_off', { chat: w1 }), /Unknown tool/);
  const answer = async (askId, text) => {
    const after = (await call(instance, '/chat/events?after=0')).body.cursor;
    assert.ok((await call(instance, `/asks/${askId}/answer`, 'POST', { text, via: 'list' })).status < 300);
    // The fixture makes its next SDK call after the agent has processed the delivered answer.
    const { cursor } = await until(instance, (e) => e.conversation === p.conversation && e.type === 'user'
      && e.data.text.startsWith('Answer to your Ask: ') && e.data.text.endsWith('\n\n' + text), after);
    await until(instance, (e) => e.conversation === p.conversation && e.type === 'turn-end', cursor);
  };
  // The answer (the ticked ones, one a line) is the project's list.
  await answer(first.askId, 'Run tests\nPush branches');
  assert.deepEqual((await p.tool('hands_off', { chat: w1 })).perms, ['Run tests', 'Push branches']);
  // W2 is in the same project: its answer replaces the list, for W1 too.
  const second = await p.tool('hands_off', { chat: w2, options: ['Run tests', 'Edit files'], ticked: ['Run tests'] });
  assert.ok(second.askId, JSON.stringify(second));
  assert.deepEqual(second.perms, ['Run tests', 'Push branches'], 'the list so far comes back with the Ask');
  const shown = (await call(instance, '/asks?chat=' + p.conversation)).body.asks.find((a) => a.id === second.askId);
  assert.deepEqual([shown.options, shown.ticked], [['Run tests', 'Push branches', 'Edit files'], ['Run tests', 'Push branches']], 'the list so far is offered again, ticked');
  await answer(second.askId, 'Edit files');
  assert.deepEqual((await p.tool('hands_off', { chat: w2 })).perms, ['Edit files']);
  assert.deepEqual((await p.tool('hands_off', { chat: w1 })).perms, ['Edit files'], 'one list per project');
  // ticked must be some of options.
  const w3 = await open(instance, p, { text: 'hello', title: 'W3' });
  assert.equal((await p.tool('hands_off', { chat: w3, options: ['A'], ticked: ['B'] })).error, 'request-refused');
  // A typed answer too long for an option, and a list past the option cap, never lock the project out: the Ask offers
  // what fits beside Capcom's options, and the answer keeps what it could not offer.
  const long = 'Run any command in the repo and push to any branch, '.repeat(4).trim();
  const third = await p.tool('hands_off', { chat: w3, options: ['A1'] });
  await answer(third.askId, [long, 'A1', 'A2', 'A3', 'A4', 'A5', 'A6'].join('\n'));
  const w5 = await open(instance, p, { text: 'hello', title: 'W5' });
  const fourth = await p.tool('hands_off', { chat: w5, options: ['New'] });
  assert.ok(fourth.askId, JSON.stringify(fourth));
  assert.deepEqual((await call(instance, '/asks?chat=' + p.conversation)).body.asks.find((a) => a.id === fourth.askId).options, ['A1', 'A2', 'A3', 'A4', 'A5', 'New']);
  await answer(fourth.askId, 'New');
  assert.deepEqual((await p.tool('hands_off', { chat: w5 })).perms, ['New', long, 'A6'], 'what the Ask could not offer is kept');
  console.log('PASS Capcom brief: one hands-off Ask per worker; list ' + JSON.stringify(['Run tests', 'Push branches']) + ' replaced by ' + JSON.stringify(['Edit files']));
});

test('Capcom brief: the hands-off Ask shows tick boxes, the list\'s options ticked, and sends the ticked ones', { timeout: 240000 }, async (t) => {
  const { setupNext } = await import('./composer-setup.mjs');
  const { page, instance, errors } = await setupNext(t, 'handsoff');
  const shot = async (name) => { if (!process.env.GITHUB_ACTIONS) console.log('P9_SHOT ' + name + ' ' + (await page.screenshot({ type: 'png' })).toString('base64')); };
  await call(instance, '/asks/setting', 'POST', { on: true });
  const p = await agent(t, instance, { front: true, title: 'Capcom' });
  const w1 = await open(instance, p, { text: 'hello', title: 'W1' });
  const asked = await p.tool('hands_off', { chat: w1, options: ['Run tests', 'Push branches', 'Edit files'], ticked: ['Run tests'] });
  assert.ok(asked.askId, JSON.stringify(asked));
  await page.getByText('Capcom', { exact: true }).first().click();
  const send = page.getByRole('button', { name: 'Send 1 ticked' });
  await send.waitFor({ timeout: 20000 });
  assert.equal(await page.getByRole('checkbox', { name: 'Run tests' }).getAttribute('aria-checked'), 'true');
  await page.getByRole('checkbox', { name: 'Edit files' }).click();
  await page.getByRole('button', { name: 'Send 2 ticked' }).waitFor({ timeout: 5000 });
  await shot('handsoff-ask');
  await page.getByRole('button', { name: 'Send 2 ticked' }).click();
  await page.getByText(/You answered: Run tests/).first().waitFor({ timeout: 20000 });
  assert.deepEqual((await p.tool('hands_off', { chat: w1 })).perms, ['Run tests', 'Edit files']);
  // A line typed in the answer box goes with the ticks, not instead of them.
  const w2 = await open(instance, p, { text: 'hello', title: 'W2' });
  assert.ok((await p.tool('hands_off', { chat: w2, options: ['Deploy'] })).askId);
  await page.getByRole('button', { name: 'Send 2 ticked' }).waitFor({ timeout: 20000 });
  const box = page.getByRole('textbox', { name: 'Your answer' });
  await box.fill('Read logs');
  await box.press('Enter');
  await page.getByText(/You answered: Run tests/).nth(1).waitFor({ timeout: 20000 });
  assert.deepEqual((await p.tool('hands_off', { chat: w2 })).perms, ['Run tests', 'Edit files', 'Read logs']);
  assert.deepEqual(errors, []);
  console.log('PASS Capcom brief shot: tick boxes, Run tests pre-ticked, Edit files ticked, list saved');
});
