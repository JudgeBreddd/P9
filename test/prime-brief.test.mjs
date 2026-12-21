// Prime's briefing (PRIME-PLAN.md phase 6): a worker's first message is its /goal and archive_chat sends /goal clear
// first; Prime asks what a worker needs to be hands-off once per worker (hands_off, a tick-all-or-some Ask), and the
// answer is that project's one permissions list, a new answer replacing the old.
import test from 'node:test';
import assert from 'node:assert/strict';
import { start, call, agent, until, events, rows } from './delegate-helpers.mjs';

const said = async (instance, id) => (await events(instance, id)).filter((e) => e.type === 'user').map((e) => e.data.text);
const open = async (instance, p, args) => {
  const after = (await call(instance, '/chat/events?after=0')).body.cursor;
  const made = await p.tool('open_chat', args);
  assert.ok(made.chat, JSON.stringify(made));
  await until(instance, (e) => e.conversation === p.conversation && e.type === 'lane', after); // its brief's turn ended
  return made.chat;
};

test('Prime brief: a worker starts with /goal, then its brief; archive sends /goal clear first', { timeout: 180000 }, async (t) => {
  const instance = await start(t);
  const p = await agent(t, instance, { prime: true });
  const w1 = await open(instance, p, { text: 'hello', title: 'W1', goal: 'Build the thing' });
  assert.deepEqual((await said(instance, w1)).slice(0, 2), ['/goal Build the thing', 'hello'], 'the /goal goes alone, first');
  assert.equal((await rows(instance)).find((c) => c.id === w1).goal?.status, 'active', 'the worker keeps the goal');
  // No goal given: the brief's first line is the goal.
  const w2 = await open(instance, p, { text: '\nShip the docs\nmore detail', title: 'W2' });
  assert.equal((await said(instance, w2))[0], '/goal Ship the docs');
  const done = await p.tool('archive_chat', { chat: w1 });
  assert.deepEqual(done, { chat: w1, action: 'archived' });
  const w1Said = await said(instance, w1);
  assert.equal(w1Said.at(-1), '/goal clear', 'the goal is cleared before the archive');
  assert.ok((await events(instance, w1)).some((e) => e.data?.content?.text === 'goal sent'), 'the agent took the clear');
  // A plain parent's worker gets no /goal.
  await call(instance, '/file-protection', 'POST', { on: false });
  const plain = await agent(t, instance);
  const kid = await plain.tool('open_chat', { text: 'hello', title: 'Kid' });
  await until(instance, (e) => e.conversation === kid.chat && e.data?.content?.text === 'echo:hello');
  assert.deepEqual(await said(instance, kid.chat), ['hello']);
  console.log('PASS Prime brief: W1 said ' + JSON.stringify(w1Said) + '; W2 goal from its first line; a plain worker gets none');
});

test('Prime brief: the hands-off Ask goes once per worker, and a second answer replaces the project\'s list', { timeout: 180000 }, async (t) => {
  const instance = await start(t);
  await call(instance, '/asks/setting', 'POST', { on: true });
  const p = await agent(t, instance, { prime: true });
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
  // Not Prime: refused, and not listed to a plain chat.
  const plain = await agent(t, instance);
  await assert.rejects(() => plain.tool('hands_off', { chat: w1 }), /Unknown tool/);
  // The answer (the ticked ones, one a line) is the project's list.
  assert.ok((await call(instance, `/asks/${first.askId}/answer`, 'POST', { text: 'Run tests\nPush branches', via: 'list' })).status < 300);
  assert.deepEqual((await p.tool('hands_off', { chat: w1 })).perms, ['Run tests', 'Push branches']);
  // W2 is in the same project: its answer replaces the list, for W1 too.
  const second = await p.tool('hands_off', { chat: w2, options: ['Run tests', 'Edit files'], ticked: ['Run tests'] });
  assert.ok(second.askId, JSON.stringify(second));
  assert.deepEqual(second.perms, ['Run tests', 'Push branches'], 'the list so far comes back with the Ask');
  assert.ok((await call(instance, `/asks/${second.askId}/answer`, 'POST', { text: 'Edit files', via: 'list' })).status < 300);
  assert.deepEqual((await p.tool('hands_off', { chat: w2 })).perms, ['Edit files']);
  assert.deepEqual((await p.tool('hands_off', { chat: w1 })).perms, ['Edit files'], 'one list per project');
  // ticked must be some of options.
  const w3 = await open(instance, p, { text: 'hello', title: 'W3' });
  assert.equal((await p.tool('hands_off', { chat: w3, options: ['A'], ticked: ['B'] })).error, 'request-refused');
  console.log('PASS Prime brief: one hands-off Ask per worker; list ' + JSON.stringify(['Run tests', 'Push branches']) + ' replaced by ' + JSON.stringify(['Edit files']));
});

test('Prime brief: the hands-off Ask shows tick boxes, the list\'s options ticked, and sends the ticked ones', { timeout: 240000 }, async (t) => {
  const { setupNext } = await import('./composer-setup.mjs');
  const { page, instance, errors } = await setupNext(t, 'handsoff');
  const shot = async (name) => { if (!process.env.GITHUB_ACTIONS) console.log('P9_SHOT ' + name + ' ' + (await page.screenshot({ type: 'png' })).toString('base64')); };
  await call(instance, '/asks/setting', 'POST', { on: true });
  const p = await agent(t, instance, { prime: true, title: 'Prime' });
  const w1 = await open(instance, p, { text: 'hello', title: 'W1' });
  const asked = await p.tool('hands_off', { chat: w1, options: ['Run tests', 'Push branches', 'Edit files'], ticked: ['Run tests'] });
  assert.ok(asked.askId, JSON.stringify(asked));
  await page.getByText('Prime', { exact: true }).first().click();
  const send = page.getByRole('button', { name: 'Send 1 ticked' });
  await send.waitFor({ timeout: 20000 });
  assert.equal(await page.getByRole('checkbox', { name: 'Run tests' }).getAttribute('aria-checked'), 'true');
  await page.getByRole('checkbox', { name: 'Edit files' }).click();
  await page.getByRole('button', { name: 'Send 2 ticked' }).waitFor({ timeout: 5000 });
  await shot('handsoff-ask');
  await page.getByRole('button', { name: 'Send 2 ticked' }).click();
  await page.getByText(/You answered: Run tests/).first().waitFor({ timeout: 20000 });
  assert.deepEqual((await p.tool('hands_off', { chat: w1 })).perms, ['Run tests', 'Edit files']);
  assert.deepEqual(errors, []);
  console.log('PASS Prime brief shot: tick boxes, Run tests pre-ticked, Edit files ticked, list saved');
});
