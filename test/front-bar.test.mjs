// Capcom's plan bar (CAPCOM-PLAN.md phase 5): a Capcom chat's goal bar is its ledger, one line per worker with its status,
// ticked once the worker is archived; Capcom archives a finished worker itself, and the bar is sent again after a Capcom
// turn that wrote its own to-do list, so that list cannot replace it.
import test from 'node:test';
import assert from 'node:assert/strict';
import { NOT_USE } from '../packages/protocol/index.mjs';
import { start, call, agent, until, events, rows } from './delegate-helpers.mjs';

const laneRow = (instance, front, after) => until(instance, (e) => e.conversation === front && e.type === 'lane', after);
const bars = async (instance, front) => (await events(instance, front)).filter((e) => e.type === 'update' && e.data?.sessionUpdate === 'plan');
const lines = (bar) => bar.data.entries.map((x) => [x.status, x.content]);

// Capcom opens two workers; both end (their lanes run); Capcom archives W1. Returns W1's and W2's chats.
async function twoWorkers(instance, p) {
  const made = [];
  for (const title of ['W1', 'W2']) {
    const after = (await call(instance, '/chat/events?after=0')).body.cursor;
    const one = await p.tool('open_chat', { text: 'hello', title });
    assert.ok(one.chat, JSON.stringify(one));
    made.push(one.chat);
    await laneRow(instance, p.conversation, after);
  }
  // Capcom archives it without asking the user: the tool returns done, no Ask waits.
  const done = await p.tool('archive_chat', { chat: made[0] });
  assert.ok(!done.error, JSON.stringify(done));
  return made;
}

test('Capcom bar: a worker archived by Capcom is ticked with its status kept, reopens when brought back; the bar is sent only on change, after Capcom\'s own plan, and is not use', { timeout: 180000 }, async (t) => {
  const instance = await start(t);
  const p = await agent(t, instance, { front: true });
  const [w1, w2] = await twoWorkers(instance, p);
  const ledger = (await p.tool('ledger')).workers;
  assert.equal(ledger[w1].open, false);
  assert.equal(ledger[w1].status, 'ended: goal sent', 'the archive replaced what happened');
  assert.equal(ledger[w2].open, true);
  const ticked = await until(instance, (e) => e.conversation === p.conversation && e.data?.sessionUpdate === 'plan' && e.data.entries.some((x) => x.status === 'completed'));
  const last = (await bars(instance, p.conversation)).at(-1);
  assert.deepEqual(lines(last), [['completed', 'W1 — ended: goal sent'], ['in_progress', 'W2 — ended: goal sent']]);
  // A ledger write that changes no line (a choice) sends no bar; the bar is not use (Capcom's row keeps its time).
  const used = (await rows(instance)).find((c) => c.id === p.conversation).used, count = (await bars(instance, p.conversation)).length;
  await p.tool('ledger', { choice: 'blue for W2' });
  assert.equal((await bars(instance, p.conversation)).length, count, 'a choice sent a bar');
  // Capcom's own to-do list replaces the bar; at that turn's end the bar comes back. A turn with no plan of its own sends none.
  await call(instance, `/chat/${p.conversation}/prompt`, 'POST', { text: 'plan' });
  const own = await until(instance, (e) => e.conversation === p.conversation && e.data?.sessionUpdate === 'plan' && !e.data._meta, ticked.cursor);
  const back = await until(instance, (e) => e.conversation === p.conversation && e.data?.sessionUpdate === 'plan' && e.data._meta?.['p9/ledger'], own.cursor);
  assert.deepEqual(lines(back.hit), lines(last));
  await call(instance, `/chat/${p.conversation}/prompt`, 'POST', { text: 'next' });
  await until(instance, (e) => e.conversation === p.conversation && e.data?.content?.text === 'echo:next', back.cursor);
  await new Promise((r) => setTimeout(r, 500));
  assert.equal((await bars(instance, p.conversation)).filter((e) => e.data._meta).length, count + 1, 'a turn with no plan sent the bar again');
  // W1 brought back from archive and run again: its line is open again, with its new status.
  const at = (await call(instance, '/chat/events?after=0')).body.cursor;
  assert.ok((await call(instance, `/chat/${w1}/archive`, 'POST', { archived: false })).status < 300);
  await call(instance, `/chat/${w1}/prompt`, 'POST', { text: 'again' });
  await laneRow(instance, p.conversation, at);
  const reopened = (await p.tool('ledger')).workers[w1];
  assert.equal(reopened.open, true, JSON.stringify(reopened));
  assert.equal(reopened.status, 'ended: echo:again');
  // Worker events after the 'next' turn moved no use time on Capcom: only Capcom's own turns do.
  const usedNow = (await rows(instance)).find((c) => c.id === p.conversation).used;
  const ownLast = (await events(instance, p.conversation)).filter((e) => !NOT_USE.includes(e.type) && !e.data?._meta?.['p9/ledger']).at(-1).at;
  assert.equal(usedNow, ownLast, 'the bar or a lane row counted as use');
  assert.ok(usedNow >= used);
  // A plain parent's chat gets no bar from its worker.
  await call(instance, '/file-protection', 'POST', { on: false });
  const plain = await agent(t, instance);
  const kid = await plain.tool('open_chat', { text: 'hello', title: 'Kid' });
  assert.ok(kid.chat, JSON.stringify(kid));
  await until(instance, (e) => e.conversation === plain.conversation && e.type === 'note' && e.data.from === 'p9', plain.cursor);
  await plain.tool('archive_chat', { chat: kid.chat });
  assert.deepEqual(await bars(instance, plain.conversation), []);
  console.log('PASS Capcom bar: ' + JSON.stringify(lines(last)) + '; back after Capcom\'s own plan only; W1 reopened ' + reopened.status + '; bar is not use; plain parent has no bar');
});

test('Capcom bar: Capcom\'s Status bar shows one open and one ticked worker', { timeout: 240000 }, async (t) => {
  const { setupNext } = await import('./composer-setup.mjs');
  const { page, instance, errors } = await setupNext(t, 'bar');
  const shot = async (name) => { if (!process.env.GITHUB_ACTIONS) console.log('P9_SHOT ' + name + ' ' + (await page.screenshot({ type: 'png' })).toString('base64')); };
  const p = await agent(t, instance, { front: true, title: 'Capcom' });
  await twoWorkers(instance, p);
  await page.getByText('Capcom', { exact: true }).first().click();
  // Capcom's bar is its Status: one open worker is "1 working", no Plan count.
  const bar = page.locator('[data-slot="goal-bar"]').filter({ hasText: 'Status' }).filter({ hasText: '1 working' }).first();
  await bar.waitFor({ timeout: 20000 });
  assert.equal(await bar.getByText(/Plan \d/).count(), 0, 'the Status bar shows a Plan count');
  await bar.locator('button').first().click();
  await page.getByText('W1 — ended: goal sent').first().waitFor({ timeout: 10000 });
  await page.getByText('W2 — ended: goal sent').first().waitFor({ timeout: 10000 });
  await shot('bar-one-ticked');
  assert.deepEqual(errors, []);
  console.log('PASS Capcom bar shot: Status 1 working, W1 ticked, W2 open');
});
