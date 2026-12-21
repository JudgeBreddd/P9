// Prime's plan bar (PRIME-PLAN.md phase 5): a Prime chat's goal bar is its ledger, one line per worker with its status,
// ticked once the worker is archived; Prime archives a finished worker itself, and the bar is sent again after each of
// Prime's turns so its own to-do list cannot replace it.
import test from 'node:test';
import assert from 'node:assert/strict';
import { start, call, agent, until, events } from './delegate-helpers.mjs';

const laneRow = (instance, prime, after) => until(instance, (e) => e.conversation === prime && e.type === 'lane', after);
const bars = async (instance, prime) => (await events(instance, prime)).filter((e) => e.type === 'update' && e.data?.sessionUpdate === 'plan');
const lines = (bar) => bar.data.entries.map((x) => [x.status, x.content]);

// Prime opens two workers; both end (their lanes run); Prime archives W1. Returns W1's and W2's chats.
async function twoWorkers(instance, p) {
  const made = [];
  for (const title of ['W1', 'W2']) {
    const after = (await call(instance, '/chat/events?after=0')).body.cursor;
    const one = await p.tool('open_chat', { text: 'hello', title });
    assert.ok(one.chat, JSON.stringify(one));
    made.push(one.chat);
    await laneRow(instance, p.conversation, after);
  }
  // Prime archives it without asking the user: the tool returns done, no Ask waits.
  const done = await p.tool('archive_chat', { chat: made[0] });
  assert.ok(!done.error, JSON.stringify(done));
  return made;
}

test('Prime bar: a worker archived by Prime is ticked on the bar and done in the ledger; the bar comes back after Prime\'s turn', { timeout: 180000 }, async (t) => {
  const instance = await start(t);
  const p = await agent(t, instance, { prime: true });
  const [w1, w2] = await twoWorkers(instance, p);
  const ledger = (await p.tool('ledger')).workers;
  assert.equal(ledger[w1].open, false);
  assert.equal(ledger[w1].status, 'done');
  assert.equal(ledger[w2].open, true);
  await until(instance, (e) => e.conversation === p.conversation && e.data?.sessionUpdate === 'plan' && e.data.entries.some((x) => x.status === 'completed'));
  const last = (await bars(instance, p.conversation)).at(-1);
  assert.deepEqual(lines(last), [['completed', 'W1 — done'], ['in_progress', 'W2 — ended: echo:hello']]);
  // Prime's own turn ends: the bar is sent again (so a to-do list the agent wrote in that turn does not stay on top).
  const before = (await bars(instance, p.conversation)).length;
  await call(instance, `/chat/${p.conversation}/prompt`, 'POST', { text: 'next' });
  await until(instance, (e) => e.conversation === p.conversation && e.data?.sessionUpdate === 'plan', last.cursor);
  const after = await bars(instance, p.conversation);
  assert.ok(after.length > before, 'no bar after Prime\'s turn');
  assert.deepEqual(lines(after.at(-1)), lines(last));
  // A plain parent's chat gets no bar from its worker.
  await call(instance, '/file-protection', 'POST', { on: false });
  const plain = await agent(t, instance);
  const kid = await plain.tool('open_chat', { text: 'hello', title: 'Kid' });
  assert.ok(kid.chat, JSON.stringify(kid));
  await until(instance, (e) => e.conversation === plain.conversation && e.type === 'note' && e.data.from === 'p9', plain.cursor);
  await plain.tool('archive_chat', { chat: kid.chat });
  assert.deepEqual(await bars(instance, plain.conversation), []);
  console.log('PASS Prime bar: ' + JSON.stringify(lines(after.at(-1))) + '; sent again after Prime\'s turn; plain parent has no bar');
});

test('Prime bar: the goal bar on Prime\'s chat shows one open and one ticked worker', { timeout: 240000 }, async (t) => {
  const { setupNext } = await import('./composer-setup.mjs');
  const { page, instance, errors } = await setupNext(t, 'bar');
  const shot = async (name) => { if (!process.env.GITHUB_ACTIONS) console.log('P9_SHOT ' + name + ' ' + (await page.screenshot({ type: 'png' })).toString('base64')); };
  const p = await agent(t, instance, { prime: true, title: 'Prime' });
  await twoWorkers(instance, p);
  await page.getByText('Prime', { exact: true }).first().click();
  const bar = page.getByText('Plan 1/2').first();
  await bar.waitFor({ timeout: 20000 });
  await bar.click();
  await page.getByText('W1 — done').first().waitFor({ timeout: 10000 });
  await page.getByText('W2 — ended: echo:hello').first().waitFor({ timeout: 10000 });
  await shot('bar-one-ticked');
  assert.deepEqual(errors, []);
  console.log('PASS Prime bar shot: Plan 1/2, W1 ticked, W2 open');
});
