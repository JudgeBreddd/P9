// Capcom's two lanes (CAPCOM-PLAN.md phase 4): a Capcom chat's worker events go to its back lane, a hidden chat whose tools
// act as that Capcom, and never into the chat the user talks in; the lane's turns are rows on Capcom; the ledger keeps
// each worker's line and the choices made for the user. A plain parent keeps today's note.
import test, { describe } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { chromium } from '@playwright/test';
import { remoteDaemon, passkeyDevice, enrollDevice, ledgerPath } from './helpers.mjs';
import { sticksOut } from './next-live-shared.mjs';
import { start, call, agent, connect, rows, until, events, pause, fake } from './delegate-helpers.mjs';
import { PROVIDER_RULE } from '../apps/server/agents.mjs';
import { createDelegate, oneByOne } from '../apps/server/delegate.mjs';

const said = (instance, chat, words, after) => until(instance, (e) => e.conversation === chat && e.data?.content?.text?.includes(words), after);
const laneRow = (instance, front, after) => until(instance, (e) => e.conversation === front && e.type === 'lane', after);
// What reached the chat the user talks in: a message or note from P9, or an agent line the stand-in says for a note it was given.
const leaked = async (instance, front, after) => (await events(instance, front)).filter((e) => e.cursor > after
  && ((['user', 'note', 'held'].includes(e.type) && /\[p9\]/.test(e.data?.text ?? '')) || /^note:/.test(e.data?.content?.text ?? '')));

// Each test has its own daemon and mostly waits on it, so they run side by side. (Not indented: the suite is the whole file.)
describe('Capcom lanes', { concurrency: 4 }, () => {
test('Capcom lanes: a worker that ends during Capcom\'s turn reaches only the back lane, which runs once; the ledger has its line', { timeout: 180000 }, async (t) => {
  const instance = await start(t);
  const p = await agent(t, instance, { front: true });
  await call(instance, `/chat/${p.conversation}/prompt`, 'POST', { text: 'cwd' });
  const reply = (await said(instance, p.conversation, 'cwd:')).hit.data.content.text, where = reply.slice(reply.indexOf('/'));
  await call(instance, `/chat/${p.conversation}/prompt`, 'POST', { text: 'gate' });
  const gating = await said(instance, p.conversation, 'gating');
  const made = await p.tool('open_chat', { text: 'hello', title: 'W1' });
  assert.ok(made.chat, JSON.stringify(made));
  assert.deepEqual((await p.tool('ledger')).workers[made.chat], { ...(await p.tool('ledger')).workers[made.chat], title: 'W1', open: true });
  const row = await laneRow(instance, p.conversation, gating.cursor);
  const lane = row.hit.data.lane;
  assert.deepEqual(row.hit.data.events, ['[p9] W1 ended its turn: goal sent'], 'the lane took the end line');
  assert.match(row.hit.data.reply, /echo:\[p9\] W1 ended its turn: goal sent/, 'the row carries what the lane said');
  // Capcom's turn is still running and gained nothing; its next turn gets nothing either.
  assert.equal((await rows(instance)).find((c) => c.id === p.conversation).state, 'turn');
  assert.deepEqual(await leaked(instance, p.conversation, gating.cursor), []);
  fs.writeFileSync(path.join(where, 'go'), '');
  await said(instance, p.conversation, 'gate', gating.cursor);
  await call(instance, `/chat/${p.conversation}/prompt`, 'POST', { text: 'next' });
  await said(instance, p.conversation, 'echo:next', gating.cursor);
  assert.deepEqual(await leaked(instance, p.conversation, gating.cursor), [], 'the end reached Capcom\'s next turn');
  // The lane ran once, is in no list, and the ledger has the worker's new line.
  const taken = (await events(instance, lane)).filter((e) => e.type === 'user');
  assert.equal(taken.length, 1, 'the lane ran ' + taken.length + ' times');
  assert.ok(!(await rows(instance)).some((c) => c.id === lane), 'the lane is in the chat list');
  const line = (await p.tool('ledger')).workers[made.chat];
  assert.equal(line.status, 'ended: goal sent');
  console.log('PASS Capcom lanes: end line went to lane ' + lane + ' once; Capcom got nothing; ledger: ' + JSON.stringify(line));
});

test('Capcom lanes: the back lane answers a worker\'s question as Capcom and logs "Capcom chose X (rule c)"; a merge question becomes Capcom\'s Ask', { timeout: 180000 }, async (t) => {
  const instance = await start(t);
  await call(instance, '/asks/setting', 'POST', { on: true });
  const p = await agent(t, instance, { front: true });
  const made = await p.tool('open_chat', { text: 'mcp', title: 'W2' });
  const first = await laneRow(instance, p.conversation, p.cursor);
  const lane = first.hit.data.lane;
  // The lane's agent: its MCP client, which P9 treats as Capcom.
  await call(instance, `/chat/${lane}/prompt`, 'POST', { text: 'mcp' });
  const l = await connect(t, instance, lane, first.cursor);
  const mine = await laneRow(instance, p.conversation, first.cursor); // the lane's own 'mcp' turn
  assert.ok((await l.list()).includes('ledger'), 'the lane does not have Capcom\'s tools');
  await call(instance, `/chat/${made.chat}/prompt`, 'POST', { text: 'ask' });
  const asked = await laneRow(instance, p.conversation, mine.cursor);
  assert.match(asked.hit.data.events[0], /^\[p9\] The worker chat named "W2" is waiting on a question\. .*: "Pick a colour"\. answer_chat request /);
  assert.equal((await p.tool('ledger')).workers[made.chat].status, 'waiting on a question');
  const request = JSON.parse(asked.hit.data.events[0].match(/answer_chat request ("[^"]+")/)[1]);
  assert.deepEqual(await l.tool('answer_chat', { chat: made.chat, request, answer: { action: 'accept', content: { colour: 'red' } } }), { chat: made.chat, action: 'answered' });
  await said(instance, made.chat, 'ask:{"action":"accept","content":{"colour":"red"}}');
  const kept = await l.tool('ledger', { choice: 'red for W2\'s colour' });
  assert.equal(kept.choices.at(-1).text, 'Capcom chose red for W2\'s colour (rule c)');
  // A merge question is the user's: the lane asks it as Capcom, so the Ask is on Capcom's chat.
  const ask = await l.tool('ask_user', { question: 'W2 asks: merge PR #1 into main?', ifNoAnswer: 'wait' });
  assert.ok(ask.askId, JSON.stringify(ask));
  const open = await until(instance, (e) => e.type === 'ask' && e.data?.id === ask.askId);
  assert.equal(open.hit.conversation, p.conversation, 'the Ask is not Capcom\'s');
  // Every worker event went to the lane; Capcom's own chat gained none.
  assert.deepEqual(await leaked(instance, p.conversation, p.cursor), []);
  // Nobody sees the lane, so an approval it asks is refused at once instead of waiting forever.
  const at = (await call(instance, '/chat/events?after=0')).body.cursor;
  await call(instance, `/chat/${lane}/prompt`, 'POST', { text: 'permission' });
  await until(instance, (e) => e.conversation === lane && e.type === 'lock-rejected', at);
  assert.match((await said(instance, lane, 'permission:', at)).hit.data.content.text, /^permission:(reject|cancelled)/);
  // A plain chat has no ledger tool and is refused it.
  const n = await agent(t, instance);
  assert.ok(!(await n.list()).includes('ledger'));
  await assert.rejects(() => n.tool('ledger'), /Unknown tool/);
  console.log('PASS Capcom lanes: lane answered W2 red as Capcom, logged "' + kept.choices.at(-1).text + '"; merge Ask ' + ask.askId + ' is on Capcom; the lane\'s own approval was refused');
});

test('Capcom lanes: a plain parent still gets today\'s note when its worker ends', { timeout: 180000 }, async (t) => {
  const instance = await start(t);
  const a = await agent(t, instance, { mode: 'Auto' });
  const made = await a.tool('open_chat', { text: 'hello', title: 'Kid' });
  assert.ok(made.chat, JSON.stringify(made));
  const note = await until(instance, (e) => e.conversation === a.conversation && e.type === 'note' && e.data.from === 'p9', a.cursor);
  assert.equal(note.hit.data.text, '[p9] Kid ended its turn: echo:hello');
  assert.ok(!(await events(instance, a.conversation)).some((e) => e.type === 'lane'), 'a plain chat got a lane row');
  console.log('PASS Capcom lanes: plain parent got "' + note.hit.data.text + '" as a note');
});

// The back lane's line (lane-line.tsx): its button, and where it and the newest reply are drawn.
const laneLine = (page, label) => page.locator('[data-slot="lane-line"]').getByRole('button', { name: label, exact: true });
const top = async (locator) => (await locator.boundingBox()).y;
// Both places read in one frame: a chat just opened still settles by a few lines, and two reads can fall either side of it.
const above = async (upper, lower) => upper.evaluate((a, b) => a.getBoundingClientRect().top < b.getBoundingClientRect().top, await lower.elementHandle());
const frames = (page) => page.evaluate(() => new Promise((ok) => requestAnimationFrame(() => requestAnimationFrame(ok))));
const shotOf = (page) => async (name) => { await page.waitForTimeout(300); const png = await page.screenshot({ type: 'png' }); if (!process.env.GITHUB_ACTIONS) console.log('P9_SHOT ' + name + ' ' + png.toString('base64')); };
// Ordinary talk first, so the screenshots are of a chat and not of the helper's setup turn.
const PLAN = 'Plan for today:\n\n' + Array.from({ length: 9 }, (_, i) => `- step ${i + 1} of the plan`).join('\n');
// One more worker ends, so the back lane takes one more turn.
const worker = async (instance, p, title) => {
  const after = (await call(instance, '/chat/events?after=0')).body.cursor;
  assert.ok((await p.tool('open_chat', { text: 'hello', title })).chat);
  await laneRow(instance, p.conversation, after);
};
const turn = async (instance, chat, text) => {
  const after = (await call(instance, '/chat/events?after=0')).body.cursor;
  await call(instance, `/chat/${chat}/prompt`, 'POST', { text });
  await until(instance, (e) => e.conversation === chat && e.type === 'turn-end', after);
};

test('Capcom lanes: the back lane\'s turns are one line above the newest reply; it opens to them, moves with a new reply and never moves what is read', { timeout: 240000 }, async (t) => {
  const { setupNext } = await import('./composer-setup.mjs');
  const { page, instance, errors } = await setupNext(t, 'lanes');
  const shot = shotOf(page);
  const p = await agent(t, instance, { front: true, title: 'Capcom' });
  await turn(instance, p.conversation, PLAN);
  await turn(instance, p.conversation, 'how are the workers');
  for (const title of ['W1', 'W2']) await worker(instance, p, title);
  await page.getByText('Capcom', { exact: true }).first().click();
  const reply = (text) => page.locator('[data-msg]').filter({ hasText: 'echo:' + text }).first();
  await reply('how are the workers').waitFor({ timeout: 20000 });
  const line = laneLine(page, 'Back lane · 2 events');
  await line.waitFor({ timeout: 20000 });
  assert.equal(await page.locator('[data-slot="lane-line"]').count(), 1);
  assert.ok(await above(line, reply('how are the workers')), 'the line is above the newest reply');
  const w1 = page.getByText(/^W1 ended its turn/), w2 = page.getByText(/^W2 ended its turn/);
  assert.equal(await w1.count() + await w2.count(), 0, 'closed: no event is drawn');
  await shot('lanes-closed');

  await line.focus();
  await page.keyboard.press('Enter');
  await w1.waitFor(); await w2.waitFor();
  assert.equal(await line.getAttribute('aria-expanded'), 'true');
  await page.keyboard.press('Space');
  await w1.waitFor({ state: 'detached' });
  const before = await top(line);
  await line.click();
  await w1.waitFor();
  await frames(page);
  assert.ok(Math.abs(await top(line) - before) < 2, 'opening it does not move it');
  await w1.click();
  await page.getByText(/echo:\[p9\] W1 ended its turn: goal sent/).first().waitFor({ timeout: 10000 });
  await shot('lanes-opened');
  await w1.click();
  // /next has dark looks only, so the second look is a second colour theme.
  await page.evaluate(() => { document.documentElement.dataset.theme = 'olympus'; });
  await shot('lanes-opened-olympus');
  await line.click();
  await shot('lanes-closed-olympus');
  await line.click();
  await page.evaluate(() => { delete document.documentElement.dataset.theme; });

  // A new reply: the line moves down to it, still open, and the keyboard stays on it.
  await line.focus();
  await turn(instance, p.conversation, 'and now');
  await reply('and now').waitFor({ timeout: 20000 });
  await frames(page);
  assert.ok(await above(reply('how are the workers'), line), 'below the older reply');
  assert.ok(await above(line, reply('and now')), 'above the newest reply');
  assert.equal(await line.getAttribute('aria-expanded'), 'true', 'it stays open as it moves');
  assert.equal(await line.evaluate((n) => n === document.activeElement), true, 'focus stays on it');

  // Reading down a long newest reply, the open line above the view: an event joins the line and a reply moves it away,
  // with the browser's own scroll anchoring off (a phone's may have none) and then on.
  const scroller = page.locator('[data-slot="thread-scroll"]');
  let count = 2;
  for (const [anchor, title] of [['none', 'W3'], ['auto', 'W4']]) {
    const word = 'part ' + title;
    await turn(instance, p.conversation, Array.from({ length: 60 }, (_, i) => `${word} line ${i}`).join('\n\n'));
    const read = page.locator('[data-msg] p').filter({ hasText: new RegExp(`^${word} line 30$`) }).last();
    await read.waitFor({ state: 'attached', timeout: 20000 });
    await scroller.evaluate((el, a) => { el.style.overflowAnchor = a; }, anchor);
    await read.evaluate((n) => n.scrollIntoView({ block: 'start' }));
    await frames(page);
    const held = await top(read);
    await worker(instance, p, title);
    await laneLine(page, `Back lane · ${++count} events`).waitFor({ state: 'attached', timeout: 20000 });
    await frames(page);
    assert.ok(Math.abs(await top(read) - held) < 2, `an event moved the text read (anchoring ${anchor}): ${held} to ${await top(read)}`);
    await turn(instance, p.conversation, 'short ' + title);
    await reply('short ' + title).waitFor({ state: 'attached', timeout: 20000 });
    await frames(page);
    assert.ok(Math.abs(await top(read) - held) < 2, `a reply moved the text read (anchoring ${anchor}): ${held} to ${await top(read)}`);
  }

  const lines = (word) => Array.from({ length: 60 }, (_, i) => `${word} line ${i}`).join('\n\n');
  const last = (word) => page.locator('[data-msg] p').filter({ hasText: new RegExp(`^${word} line 59$`) }).last();
  // Following at the end: the line moving above the view does not stop the follow.
  await turn(instance, p.conversation, lines('older'));
  await last('older').waitFor({ state: 'attached', timeout: 20000 });
  const short = () => scroller.evaluate((el) => el.scrollHeight - el.clientHeight - el.scrollTop);
  await scroller.evaluate((el) => { el.scrollTop = el.scrollHeight; });
  await frames(page);
  await turn(instance, p.conversation, lines('newer'));
  await last('newer').waitFor({ state: 'attached', timeout: 20000 });
  await frames(page);
  assert.ok(await short() <= 2, `the follow stopped ${await short()} px short of the end`);

  // Reading the open line, a little of the reply above it in view: a new reply does not take the events away.
  const event = page.locator('[data-slot="lane-line"] [data-slot="step-list"] > div').first();
  await scroller.evaluate((el) => { const l = el.querySelector('[data-slot="lane-line"]'); el.scrollTop += l.getBoundingClientRect().top - el.getBoundingClientRect().top - 40; });
  await frames(page);
  const at = await top(event);
  await turn(instance, p.conversation, lines('newest'));
  await last('newest').waitFor({ state: 'attached', timeout: 20000 });
  await frames(page);
  assert.ok(Math.abs(await top(event) - at) < 2, `the events read moved: ${at} to ${await top(event)}`);

  await page.getByRole('button', { name: 'Hide steps' }).click();
  await page.locator('[data-slot="lane-line"]').waitFor({ state: 'detached' });
  assert.deepEqual(errors, []);
  console.log('PASS Capcom lane line: one line above the newest reply, opened by keys and click, moved with a reply, the text read stayed put');
});

test('Capcom lanes: on a phone the line\'s label is a full-size touch target and the opened events fit the width', { timeout: 240000 }, async (t) => {
  const server = await remoteDaemon(t, { setup: async () => ({ args: ['--acp-override', fake] }) });
  await call(server, '/delegation', 'POST', { start: 'agent' });
  const p = await agent(t, server, { front: true, title: 'Capcom' });
  await turn(server, p.conversation, PLAN);
  await turn(server, p.conversation, 'how are the workers');
  for (const title of ['W1', 'W2']) await worker(server, p, title);
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const device = await passkeyDevice(browser, server, 'lane-line');
  const session = await enrollDevice(server, device);
  await device.context.addCookies([{ name: 'p9s', value: session.token, url: server.origin, httpOnly: true, secure: true, sameSite: 'Strict' }]);
  // No network in the dev space, so Chromium reports navigator.onLine false: the page is told it is online.
  await device.context.addInitScript(() => { Object.defineProperty(navigator, 'onLine', { get: () => true, configurable: true }); });
  const { page } = device, errors = [], shot = shotOf(page);
  page.on('pageerror', (e) => errors.push(e.message));
  await page.setViewportSize({ width: 390, height: 844 });
  // The token goes in on the sign-in page, so the link opens once and is not reloaded: /next takes a #chat= link out of the
  // address as it opens the chat, and a reload after that opens the chat last spoken to (a worker here).
  await page.evaluate((csrf) => sessionStorage.setItem('p9-csrf', csrf), session.csrf);
  await page.goto(server.origin + '/next/#chat=' + p.conversation);
  const line = laneLine(page, 'Back lane · 2 events');
  await line.waitFor({ timeout: 30000 });
  const { height } = await line.boundingBox();
  assert.ok(height >= 44, 'a full-size touch target');
  await shot('lanes-phone-closed');
  await line.click();
  await page.getByText(/^W2 ended its turn/).waitFor();
  assert.deepEqual(await sticksOut(page, '[data-slot="lane-line"]'), []);
  await shot('lanes-phone-opened');
  await page.evaluate(() => { document.documentElement.dataset.theme = 'olympus'; });
  await shot('lanes-phone-opened-olympus');
  await line.click();
  await shot('lanes-phone-closed-olympus');

  // Show earlier brings older events into the line, below the reader: what is in view stays put.
  await turn(server, p.conversation, 'tool flood 40');
  await worker(server, p, 'W3');
  // Long enough to scroll: a chat that fits its view is at its end already.
  await turn(server, p.conversation, Array.from({ length: 30 }, (_, i) => `last words ${i}`).join('\n\n'));
  await page.reload();
  await laneLine(page, 'Back lane · 1 event').click({ timeout: 30000 });
  const done = page.locator('[data-msg] p').filter({ hasText: /tools done$/ }).first();
  await page.locator('[data-slot="thread-scroll"]').evaluate((el) => { el.scrollTop = 0; });
  await frames(page);
  const held = await top(done);
  await page.getByRole('button', { name: 'Show earlier' }).click();
  await laneLine(page, 'Back lane · 3 events').waitFor({ state: 'attached', timeout: 20000 });
  await frames(page);
  assert.ok(Math.abs(await top(done) - held) < 2, `Show earlier moved the text read: ${held} to ${await top(done)}`);
  assert.deepEqual(errors, []);
  console.log('PASS Capcom lane line on a phone: a ' + Math.round(height) + ' px target, events inside the width');
});

test('Capcom lanes: Capcom stopped, its lane still sends workers their next step; no late second lane turn; a worker cannot ask_chat its Capcom; Capcom\'s delete takes its lane', { timeout: 180000 }, async (t) => {
  const instance = await start(t, { P9_WAKE_AFTER_MS: '1500' });
  const p = await agent(t, instance, { front: true, mode: 'Auto' });
  // On Codex, which keeps no goal, its task is the bare word 'mcp' (a Claude worker's comes after its brief label).
  await call(instance, '/delegation', 'POST', { start: 'agent' });
  const made = await p.tool('open_chat', { text: 'mcp', title: 'W3', provider: 'codex' });
  const w = await connect(t, instance, made.chat);
  const first = await laneRow(instance, p.conversation, p.cursor);
  const lane = first.hit.data.lane;
  // The late wake (here 1.5 s) never gives the lane a second turn for the same end, nor rewrites the worker's line.
  await new Promise((resolve) => setTimeout(resolve, 4000));
  assert.equal((await events(instance, lane)).filter((e) => e.type === 'user').length, 1, 'the late wake ran the lane again');
  // Each event the lane gets carries the provider rule after it, so the lane picks a provider as Capcom would.
  const told = (await events(instance, lane)).find((e) => e.type === 'user')?.data;
  const toldText = told?.text ?? told?.content?.text ?? '';
  assert.ok(toldText.endsWith('\n' + PROVIDER_RULE), 'the lane\'s event did not end with the provider rule: ' + JSON.stringify(told).slice(-300));
  assert.match((await p.tool('ledger')).workers[made.chat].status, /^ended: mcp:/);
  // A worker asks its Capcom nothing with ask_chat (only send_chat, which its lane takes).
  assert.match((await w.tool('ask_chat', { chat: p.conversation, text: 'which colour?' })).error, /^(not-a-peer|chat-not-found)$/);
  assert.equal((await w.tool('send_chat', { chat: lane, text: 'hi lane' })).error, 'chat-not-found', 'a worker reached the hidden lane');
  // Capcom stops; its lane acts as it all the same.
  await call(instance, `/chat/${lane}/prompt`, 'POST', { text: 'mcp' });
  const l = await connect(t, instance, lane, first.cursor);
  await call(instance, `/chat/${p.conversation}/stop`, 'POST', {});
  await until(instance, (e) => e.conversation === p.conversation && ['stopped', 'closed', 'exited'].includes(e.type), first.cursor);
  const sent = await l.tool('send_chat', { chat: made.chat, text: 'hello again' });
  assert.ok(!sent.error, 'the lane of a stopped Capcom could not send: ' + JSON.stringify(sent));
  await said(instance, made.chat, 'echo:hello again');
  // The worker waits on an approval: the lane answers it as Capcom, in Capcom's own Auto, once it has read it whole.
  const at = (await call(instance, '/chat/events?after=0')).body.cursor;
  assert.ok(!(await l.tool('send_chat', { chat: made.chat, text: 'perm-json {"title":"ls","rawInput":{"command":"ls"}}' })).error);
  const waits = await laneRow(instance, p.conversation, at);
  const line = waits.hit.data.events.find((x) => /waiting on an approval/.test(x));
  assert.ok(line, JSON.stringify(waits.hit.data.events));
  const request = JSON.parse(line.match(/answer_chat request ("[^"]+")/)[1]);
  const yes = { chat: made.chat, request, answer: { optionId: 'allow-once' }, why: 'in the task' };
  assert.equal((await l.tool('answer_chat', yes)).error, 'read-it-first');
  const asked = await l.tool('answer_chat', yes);
  assert.equal(asked.action, 'answered', JSON.stringify(asked));
  assert.equal((await events(instance, made.chat)).findLast((e) => e.type === 'answered').data.from, p.conversation, 'the answer is Capcom\'s, not its hidden lane\'s');
  // Deleting Capcom deletes its lane.
  assert.equal((await call(instance, `/chat/${p.conversation}/delete`, 'POST', {})).status, 200);
  await until(instance, (e) => e.conversation === lane && e.type === 'deleted', first.cursor);
  console.log('PASS Capcom lanes stopped: one lane turn per end; ask_chat to Capcom ' + 'refused; stopped Capcom\'s lane sent "hello again"; answer_chat ' + asked.action + '; lane ' + lane + ' deleted with Capcom');
});

// A front chat in a project, with its back lane made by a first worker's end; ends(title) ends one more worker.
async function laned(t, instance, project, mode, provider = 'claude') {
  const front = await agent(t, instance, { front: true, title: 'Capcom', project, mode, provider });
  const ends = async (title) => { const made = await front.tool('open_chat', { text: 'hello', title, folder: '' }); assert.ok(made.chat, JSON.stringify(made)); return made.chat; };
  const w1 = await ends('W1');
  const first = await laneRow(instance, front.conversation, front.cursor), lane = first.hit.data.lane;
  const record = () => { const db = new DatabaseSync(ledgerPath(instance), { readOnly: true }); try { return { ...db.prepare('SELECT folder, project FROM conversations WHERE id = ?').get(lane) }; } finally { db.close(); } };
  // Where the lane's agent works now, as it says itself.
  const where = async () => { const after = (await call(instance, '/chat/events?after=0')).body.cursor; await call(instance, `/chat/${lane}/prompt`, 'POST', { text: 'cwd' });
    const { hit } = await said(instance, lane, 'cwd:', after); await laneRow(instance, front.conversation, after); return hit.data.content.text.slice(4).replace(/^\w+:/, ''); };
  const move = async (to) => assert.equal((await call(instance, `/chat/${front.conversation}/project`, 'POST', { project: to })).status, 200);
  // How often the lane was sent this worker's end.
  const heard = async (title) => (await events(instance, lane)).filter((e) => e.type === 'user' && e.data.text.includes(`[p9] ${title} ended its turn`)).length;
  const starts = async () => (await events(instance, lane)).filter((e) => ['connected', 'resumed'].includes(e.type)).length;
  // A worker that sends Capcom messages itself, once its own end was handled.
  const talker = async () => { const at = (await call(instance, '/chat/events?after=0')).body.cursor, made = await front.tool('open_chat', { text: 'mcp', title: 'T', provider: 'codex' }); assert.ok(made.chat, JSON.stringify(made));
    const worker = await connect(t, instance, made.chat, at); await laneRow(instance, front.conversation, at); return (text) => worker.tool('send_chat', { chat: front.conversation, text }); };
  // W1 ends once more: the row of the lane, or the note on Capcom, that comes of it.
  const endsAgain = async () => { for (let i = 0; ; i += 1) { // 409: P9 may still be stopping W1, whose mode Capcom's new one narrowed
    const at = (await call(instance, '/chat/events?after=0')).body.cursor, sent = await call(instance, `/chat/${w1}/prompt`, 'POST', { text: 'hello', mode: 'Plan' }); // Plan: never above Capcom's
    if (sent.status === 202) return at;
    assert.ok(sent.status === 409 && i < 200, sent.text); await pause(50); } };
  const outcome = async (at) => (await until(instance, (e) => e.conversation === front.conversation && ((e.type === 'lane' && e.data.events.some((x) => x.includes('[p9] W1 ended'))) || (e.type === 'note' && e.data.text.includes('[p9] W1 ended'))), at)).hit;
  const laneMode = async () => (await events(instance, lane)).findLast((e) => e.type === 'mode').data.mode;
  return { front, lane, first, ends, record, where, move, heard, starts, talker, w1, endsAgain, outcome, laneMode };
}
const newProject = async (instance, name, work, instructions) => { const made = await call(instance, '/projects', 'POST', { name, work, ...(instructions && { instructions }) }); assert.equal(made.status, 201, made.text); return made.body.project.id; };

test('Capcom lanes: after Capcom goes to another project, its back lane works in that project\'s files, and one at work goes at its next event; none is lost or sent twice', { timeout: 180000 }, async (t) => {
  const instance = await start(t);
  const a = await newProject(instance, 'A', { kind: 'p9' }), b = await newProject(instance, 'B', { kind: 'p9' }), c = await newProject(instance, 'C', { kind: 'p9' });
  const files = (id) => path.join(path.dirname(instance.workspace), '.local/state/p9-foundation/projects', id, 'files');
  const l = await laned(t, instance, a);
  assert.equal(await l.where(), files(a));

  await l.move(b);
  const starts = await l.starts(), at = (await call(instance, '/chat/events?after=0')).body.cursor;
  await l.ends('W2');
  const row = await laneRow(instance, l.front.conversation, at);
  assert.deepEqual(row.hit.data.events, ['[p9] W2 ended its turn: goal sent']);
  assert.equal(l.record().project, b, 'the lane is still in the old project');
  assert.equal(await l.starts(), starts + 1, 'the lane\'s agent started again for that event');
  assert.equal(await l.where(), files(b));
  assert.equal(await l.starts(), starts + 1, 'and only once');

  // The lane is at work when Capcom goes on to C: what comes meanwhile is handled in B, project and files; the next in C.
  const busy = (await call(instance, '/chat/events?after=0')).body.cursor;
  await call(instance, `/chat/${l.lane}/prompt`, 'POST', { text: 'gate' });
  await said(instance, l.lane, 'gating', busy);
  await l.move(c);
  await l.ends('W3');
  await until(instance, (e) => e.conversation === l.lane && e.type === 'user' && e.data.text.includes('[p9] W3 ended'), busy);
  assert.equal(l.record().project, b, 'the lane changed project while its agent was at work in the old one');
  for (const dir of [instance.workspace, files(a), files(b), files(c)]) fs.writeFileSync(path.join(dir, 'go'), ''); // the stand-in's process may run in any
  const ended = await laneRow(instance, l.front.conversation, busy);
  assert.equal(await l.starts(), starts + 1, 'the lane was stopped at work');
  await l.ends('W4');
  await laneRow(instance, l.front.conversation, ended.cursor);
  assert.equal(l.record().project, c);
  assert.equal(await l.starts(), starts + 2);
  assert.equal(await l.where(), files(c));
  for (const title of ['W1', 'W2', 'W3', 'W4']) assert.equal(await l.heard(title), 1, title);
  assert.deepEqual(await leaked(instance, l.front.conversation, l.front.cursor), [], 'an event came to Capcom itself');
});

test('Capcom lanes: the same in linked projects: the lane gets the new project\'s instructions, and outside the workspace goes by Capcom\'s own yes for the folder', { timeout: 180000 }, async (t) => {
  const instance = await start(t);
  assert.equal((await call(instance, '/file-protection', 'POST', { on: false })).status, 200);
  const outside = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'p9-lane-')));
  t.after(() => fs.rmSync(outside, { recursive: true, force: true }));
  fs.mkdirSync(path.join(instance.workspace, 'site'));
  const a = await newProject(instance, 'A', { kind: 'linked', folder: outside }, 'Use tabs.'), b = await newProject(instance, 'B', { kind: 'linked', folder: 'site' }, 'Use spaces.');
  const l = await laned(t, instance, a);
  assert.equal(await l.where(), outside);

  await l.move(b);
  // Capcom keeps its folder, and has no yes of its own for it yet: the lane could not start in B, so it stays in A and works.
  const id = l.front.conversation, chosen = { path: outside, chat: id };
  const took = async (title) => { const at = (await call(instance, '/chat/events?after=0')).body.cursor; await l.ends(title);
    const { hit } = await until(instance, (e) => e.conversation === id && ['lane', 'note'].includes(e.type), at); assert.equal(hit.type, 'lane', title + ' was not handled: ' + JSON.stringify(hit.data)); return hit.data.reply; };
  await took('W2');
  assert.deepEqual(l.record(), { folder: outside, project: a });
  // Confirmed for Capcom: its next event is handled in B.
  const checked = await call(instance, '/chat-folder', 'POST', { ...chosen, check: true });
  assert.equal(checked.status, 200, checked.text);
  assert.equal((await call(instance, '/chat-folder', 'POST', { ...chosen, token: checked.body.token })).status, 200);
  const reply = await took('W3');
  assert.deepEqual(l.record(), { folder: outside, project: b });
  assert.match(reply, /Use spaces\./, 'the lane was not given the new project\'s instructions');
  assert.equal(await l.where(), outside);
  for (const title of ['W2', 'W3']) assert.equal(await l.heard(title), 1, title);
});

test('Capcom lanes: three workers that end at once are all handled, right after Capcom went to another project and with a stopped lane', { timeout: 180000 }, async (t) => {
  const instance = await start(t);
  const a = await newProject(instance, 'A', { kind: 'p9' }), b = await newProject(instance, 'B', { kind: 'p9' });
  const l = await laned(t, instance, a), id = l.front.conversation;
  const atOnce = async (titles) => {
    const at = (await call(instance, '/chat/events?after=0')).body.cursor;
    await Promise.all(titles.map(l.ends));
    // Each comes to a row of the lane, or as a note on Capcom.
    const got = new Set();
    for (let after = at; got.size < titles.length;) {
      const { hit, cursor } = await until(instance, (e) => e.conversation === id && ['lane', 'note'].includes(e.type), after);
      after = cursor;
      assert.equal(hit.type, 'lane', 'not handled: ' + JSON.stringify(hit.data));
      for (const title of titles) if (hit.data.events.some((x) => x.includes(`[p9] ${title} ended`))) got.add(title);
    }
    for (const title of titles) assert.equal(await l.heard(title), 1, title);
  };
  await l.move(b);
  await atOnce(['M1', 'M2', 'M3']);
  assert.equal(l.record().project, b);
  await call(instance, `/chat/${l.lane}/stop`, 'POST', {});
  await atOnce(['S1', 'S2', 'S3']);
  assert.deepEqual(await leaked(instance, id, l.front.cursor), []);
});

test('Capcom lanes: a back lane with a command running in the background keeps its project and files together until that ends', { timeout: 180000 }, async (t) => {
  const instance = await start(t);
  const a = await newProject(instance, 'A', { kind: 'p9' }), b = await newProject(instance, 'B', { kind: 'p9' });
  const files = (id) => path.join(path.dirname(instance.workspace), '.local/state/p9-foundation/projects', id, 'files');
  const l = await laned(t, instance, a);
  const next = async (run) => { const at = (await call(instance, '/chat/events?after=0')).body.cursor; await run(); await laneRow(instance, l.front.conversation, at); };
  await next(() => call(instance, `/chat/${l.lane}/prompt`, 'POST', { text: 'bg-hold' }));
  await l.move(b);
  await next(() => l.ends('W2'));
  assert.equal(l.record().project, a, 'the lane has the new project and the old files');
  assert.equal(await l.where(), files(a));
  await next(() => call(instance, `/chat/${l.lane}/prompt`, 'POST', { text: 'bg-release' }));
  await next(() => l.ends('W3'));
  assert.equal(l.record().project, b);
  assert.equal(await l.where(), files(b));
  for (const title of ['W2', 'W3']) assert.equal(await l.heard(title), 1, title);
});

test('Capcom lanes: a lane\'s events go in order, each after the one before was taken; one refused or without an answer does not hold up the rest', async (t) => {
  const alive = setInterval(() => {}, 1000); t.after(() => clearInterval(alive)); // the limit's own timer keeps no process up
  const turn = oneByOne(50), log = [], first = Promise.withResolvers();
  const one = turn('lane', async () => { log.push('1'); await first.promise; log.push('1 taken'); });
  const two = turn('lane', async () => { log.push('2'); throw new Error('refused'); });
  const three = turn('lane', () => { log.push('3'); return new Promise(() => {}); });
  const four = turn('lane', async () => { log.push('4'); return 'taken'; });
  await turn('other', async () => log.push('other'));
  assert.deepEqual(log, ['1', 'other'], 'another lane waited, or an event did not');
  first.resolve();
  await one;
  await assert.rejects(two, /refused/);
  assert.equal(await four, 'taken');
  assert.deepEqual(log, ['1', 'other', '1 taken', '2', '3', '4']);
  void three;
});

test('Capcom lanes: a try that fails late does not refuse what waits behind a later event the lane took', async (t) => {
  const alive = setInterval(() => {}, 1000); t.after(() => clearInterval(alive));
  const turn = oneByOne(50), slow = Promise.withResolvers(), busy = Promise.withResolvers(), failed = Object.assign(new Error('no start'), { behind: true });
  const one = turn('lane', () => slow.promise);
  const two = turn('lane', async () => 'taken'), three = turn('lane', () => busy.promise), four = turn('lane', async () => 'taken');
  assert.equal(await two, 'taken'); // the first had no answer within the limit
  slow.reject(failed);
  await assert.rejects(one, /no start/);
  busy.reject(new Error('refused'));
  await assert.rejects(three, /refused/);
  assert.equal(await four, 'taken');
  // The other way round: it fails while a later event is on its way, and the lane then takes that one.
  const late = Promise.withResolvers(), going = Promise.withResolvers(), begun = Promise.withResolvers();
  const five = turn('lane', () => late.promise), six = turn('lane', () => { begun.resolve(); return going.promise; }), seven = turn('lane', async () => 'taken');
  await begun.promise;
  late.reject(failed);
  await assert.rejects(five, /no start/);
  going.resolve('taken');
  assert.equal(await six, 'taken');
  assert.equal(await seven, 'taken');
});

// The next agent to start in one of these folders waits in its start until release().
function holdStarts(dirs) {
  for (const dir of dirs) fs.writeFileSync(path.join(dir, 'hold-init'), '');
  return { release: () => { for (const dir of dirs) fs.rmSync(path.join(dir, 'hold-init')); },
    begun: async () => { for (let i = 0; !dirs.some((dir) => fs.existsSync(path.join(dir, 'in-init'))); i += 1) { assert.ok(i < 400, 'the lane did not start'); await pause(25); } } };
}
// Stops the lane, so that its next message starts it, held.
async function heldStart(instance, l) {
  await call(instance, `/chat/${l.lane}/stop`, 'POST', {});
  return holdStarts([instance.workspace]);
}

test('Capcom lanes: a Capcom set to Plan while its lane starts in the new project gets no lane turn in the wider mode it had', { timeout: 180000 }, async (t) => {
  const instance = await start(t), a = await newProject(instance, 'A', { kind: 'p9' }), b = await newProject(instance, 'B', { kind: 'p9' });
  const l = await laned(t, instance, a, 'Bypass permissions'), id = l.front.conversation;
  await l.move(b);
  let at = (await call(instance, '/chat/events?after=0')).body.cursor;
  await call(instance, `/chat/${id}/prompt`, 'POST', { text: 'mode' }); // Capcom's own agent is in B before starts are held
  await said(instance, id, 'mode:bypassPermissions', at);
  const held = holdStarts([instance.workspace, ...[a, b].map((x) => path.join(path.dirname(instance.workspace), '.local/state/p9-foundation/projects', x, 'files'))]);
  at = (await call(instance, '/chat/events?after=0')).body.cursor;
  await call(instance, `/chat/${l.w1}/prompt`, 'POST', { text: 'hello' });
  await held.begun();
  await call(instance, `/chat/${id}/prompt`, 'POST', { text: 'hello', mode: 'Plan' });
  await until(instance, (e) => e.conversation === id && e.type === 'mode' && e.data.mode === 'plan', at);
  held.release();
  const { hit } = await until(instance, (e) => e.conversation === id && e.type === 'lane' && e.data.events.some((x) => x.includes('[p9] W1 ended')), at);
  assert.equal(l.record().project, b);
  assert.equal((await events(instance, l.lane)).findLast((e) => e.type === 'mode' && e.cursor < hit.cursor).data.mode, 'plan', 'the lane\'s turn ran in the wider mode');
});

test('Capcom lanes: an event tried again while the lane starts goes in the mode Capcom has then, not the wider one it had before', { timeout: 180000 }, async (t) => {
  const instance = await start(t), l = await laned(t, instance, undefined, 'Bypass permissions'), id = l.front.conversation;
  const held = await heldStart(instance, l);
  const at = (await call(instance, '/chat/events?after=0')).body.cursor;
  const own = call(instance, `/chat/${l.lane}/prompt`, 'POST', { text: 'hello' });
  await held.begun();
  const told = async () => (await l.front.tool('ledger')).workers[l.w1].at, before = await told();
  await call(instance, `/chat/${l.w1}/prompt`, 'POST', { text: 'hello' });
  // The ledger has the worker's new end right before the lane is sent it: refused, as the lane is starting, and tried again.
  for (let i = 0; await told() === before; i += 1) { assert.ok(i < 600, 'the end was not sent to the lane'); await pause(50); }
  await call(instance, `/chat/${id}/prompt`, 'POST', { text: 'mode', mode: 'Plan' });
  await said(instance, id, 'mode:plan', at);
  held.release();
  assert.equal((await own).status, 202);
  await until(instance, (e) => e.conversation === id && e.type === 'lane' && e.data.events.some((x) => x.includes('[p9] W1 ended')), at);
  const after = (await call(instance, '/chat/events?after=0')).body.cursor;
  await call(instance, `/chat/${l.lane}/prompt`, 'POST', { text: 'mode' });
  assert.equal((await said(instance, l.lane, 'mode:', after)).hit.data.content.text, 'mode:plan');
});

test('Capcom lanes: after Capcom is switched to another agent and back, its back lane still handles its events, in its own agent\'s mode no wider than Capcom\'s', { timeout: 180000 }, async (t) => {
  const instance = await start(t), l = await laned(t, instance, undefined, 'Bypass permissions'), id = l.front.conversation;
  for (const [provider, mode, wants] of [['codex', 'Accept edits', 'acceptEdits'], ['claude', 'Plan', 'plan']]) {
    const switched = await call(instance, `/chat/${id}/switch`, 'POST', { provider, mode });
    assert.equal(switched.status, 200, switched.text);
    const hit = await l.outcome(await l.endsAgain());
    assert.equal(hit.type, 'lane', `with Capcom on ${provider} the end was not handled: ` + JSON.stringify(hit.data));
    assert.equal(await l.laneMode(), wants);
  }
});

test('Capcom lanes: when the lane\'s agent offers no mode as narrow as Capcom\'s, the event starts no lane turn', { timeout: 180000 }, async (t) => {
  const instance = await start(t), signIn = path.join(path.dirname(instance.workspace), '.gemini/antigravity-cli');
  fs.mkdirSync(signIn, { recursive: true });
  fs.writeFileSync(path.join(signIn, 'antigravity-oauth-token'), '{}');
  const l = await laned(t, instance, undefined, 'Accept edits', 'agy'), id = l.front.conversation;
  assert.equal((await call(instance, `/chat/${id}/switch`, 'POST', { provider: 'claude' })).status, 200);
  const capcom = async (mode) => { const at = (await call(instance, '/chat/events?after=0')).body.cursor; await call(instance, `/chat/${id}/prompt`, 'POST', { text: 'hello', mode }); await until(instance, (e) => e.conversation === id && e.type === 'turn-end', at); };
  await capcom('Accept edits');
  fs.writeFileSync(path.join(instance.workspace, 'no-plan'), '');
  const held = await heldStart(instance, l), at = await l.endsAgain();
  await held.begun();
  await capcom('Plan');
  held.release();
  assert.equal((await l.outcome(at)).type, 'note', 'the lane ran in ' + await l.laneMode());
  assert.deepEqual((await events(instance, l.lane)).filter((e) => e.cursor > at && e.data?.content), [], 'the lane\'s agent was given the event');
});

test('Capcom lanes: a refused or failed try takes only its own line off the lane\'s row, not an equal one the lane was given', async () => {
  // A stand-in chat, so the test decides which prompt is refused; answers holds what each one says, in order.
  const id = (n) => String(n).repeat(8) + '-0000-4000-8000-000000000000', front = id(1), lane = id(2), worker = id(3), ends = [], rowsOf = [];
  const chats = { [front]: { provider: 'claude', title: 'Capcom', mode: 'Auto', state: 'running' }, [lane]: { provider: 'claude', state: 'turn' }, [worker]: { provider: 'claude', title: 'T', parent: front, state: 'turn', mode: 'Auto' } }, answers = [];
  const known = { info: (x) => chats[x] ?? null, front: (x) => x === front, backLane: () => lane, laneOf: (x) => (x === lane ? front : null), lock: () => ({ on: false }), db: undefined, links: undefined,
    projects: { closed: () => false }, sprintFiles: { exists: () => false }, settled: (told) => { ends.push(told); }, reply: () => '', laneRow: (x, row) => { rowsOf.push(row.events); }, restarted: async () => ({ chats: [] }),
    prompt: async () => { const answer = answers.shift(); if (answer instanceof Error) throw answer; return answer; } };
  const tools = createDelegate({ chat: new Proxy(known, { get: (o, k) => (k in o ? o[k] : () => undefined) }) }), send = () => tools.send_chat({ chat: front, text: 'again' }, worker);
  const taken = { status: 202 }, busy = { status: 409, error: 'turn-running' };
  answers.push(taken, busy, taken, new Error('gone'));
  assert.equal((await send()).sent, 'to its back lane');
  assert.equal((await send()).sent, 'to its back lane');
  const turnEnds = async () => { for (const told of ends) await told(lane, true); };
  await turnEnds();
  assert.deepEqual(rowsOf, [['[p9] T says: again', '[p9] T says: again']], 'refused');
  await send().catch(() => {});
  assert.equal(answers.length, 0);
  await turnEnds();
  assert.deepEqual(rowsOf[1], [], 'failed');
});

test('Capcom lanes: when the lane cannot start, the events that waited behind that start are refused with it, not one start after another', { timeout: 180000 }, async (t) => {
  const instance = await start(t), l = await laned(t, instance, undefined, 'Auto'), send = await l.talker(), held = await heldStart(instance, l);
  const at = (await call(instance, '/chat/events?after=0')).body.cursor;
  const sent = ['one', 'two', 'three'].map((text) => send(text).then((x) => x, (error) => ({ error: String(error) })));
  await held.begun();
  await pause(1000); // the other two wait behind it
  fs.writeFileSync(path.join(instance.workspace, 'claude-home'), ''); // the stand-in no longer knows its session
  held.release();
  for (const x of await Promise.all(sent)) assert.notEqual(x.sent, 'to its back lane', JSON.stringify(x));
  assert.equal((await events(instance, l.lane)).filter((e) => e.cursor > at && e.type === 'stopped' && e.data.failed).length, 1, 'the lane was started for each of them');
});

test('Capcom lanes: a message too long for the lane is refused alone, not with the ones that wait behind it', { timeout: 180000 }, async (t) => {
  const instance = await start(t), l = await laned(t, instance, undefined, 'Auto'), send = await l.talker(), held = await heldStart(instance, l);
  const sent = [send('one')];
  await held.begun();
  sent.push(send('x'.repeat(99_990))); // under the limit until P9 adds its own lines
  await pause(500); // each has to be waiting in this order
  sent.push(send('three'), send('four'));
  await pause(500);
  held.release();
  const [one, long, three, four] = await Promise.all(sent);
  assert.equal(long.error, 'request-refused', JSON.stringify(long));
  for (const x of [one, three, four]) assert.equal(x.sent, 'to its back lane', JSON.stringify(x));
});

// A front chat whose worker works on after the front chat's own turn. during(): the front chat takes a turn, work() starts the
// worker's in it (the stand-in's 'late gate'), and the front chat's turn ends first; letGo() then ends the worker's.
async function outlived(t, mode = 'Auto', env = undefined) {
  const instance = await start(t, env), front = await agent(t, instance, { front: true, title: 'Capcom', mode }), id = front.conversation;
  await call(instance, `/chat/${id}/prompt`, 'POST', { text: 'cwd' });
  const reply = (await said(instance, id, 'cwd:', front.cursor)).hit.data.content.text, file = (name) => path.join(reply.slice(reply.indexOf('/')), name);
  const cursor = async () => (await call(instance, '/chat/events?after=0')).body.cursor;
  const prompt = async (chat, body) => { for (let i = 0; ; i += 1) { const sent = await call(instance, `/chat/${chat}/prompt`, 'POST', body); if (sent.status === 202) return; assert.ok(sent.status === 409 && i < 200, sent.text); await pause(50); } };
  const ended = (chat, after) => until(instance, (e) => e.conversation === chat && e.type === 'turn-end', after);
  const during = async (work, end = async () => {}) => {
    for (const name of ['go', 'late-go', 'late-waiting']) fs.rmSync(file(name), { force: true });
    const at = await cursor();
    await prompt(id, { text: 'gate', mode });
    await said(instance, id, 'gating', at);
    const made = await work();
    for (let i = 0; !fs.existsSync(file('late-waiting')); i += 1) { assert.ok(i < 600, 'the worker did not start'); await pause(50); }
    await end();
    fs.writeFileSync(file('go'), '');
    await ended(id, at);
    return { at, made };
  };
  const letGo = async () => { const at = await cursor(); fs.writeFileSync(file('late-go'), ''); return at; };
  const open = async (args) => { const made = await front.tool('open_chat', { folder: '', ...args }); assert.ok(made.chat, JSON.stringify(made)); return made.chat; };
  // Every row or note on the front chat that has these words.
  const got = async (words, after = 0) => (await events(instance, id)).filter((e) => e.cursor > after && ((e.type === 'lane' && e.data.events.some((x) => x.includes(words))) || (e.type === 'note' && e.data.text.includes(words))));
  const arrives = (words, after) => until(instance, (e) => e.conversation === id && ((e.type === 'lane' && e.data.events.some((x) => x.includes(words))) || (e.type === 'note' && e.data.text.includes(words))), after);
  const goals = async (chat) => (await events(instance, chat)).filter((e) => e.type === 'user' && e.data.text.startsWith('/goal ')).map((e) => e.data.text);
  return { instance, front, id, file, cursor, prompt, ended, during, letGo, open, got, arrives, goals };
}
const linesOf = (e) => (e.type === 'lane' ? e.data.events : [e.data.text]);

test('Capcom lanes: a worker whose brief ends after Capcom\'s turn gets its /goal once, and its end reaches the lane once', { timeout: 180000 }, async (t) => {
  const o = await outlived(t);
  const { made } = await o.during(() => o.open({ text: 'late gate', goal: 'ship it', title: 'W' }));
  const at = await o.letGo(), { hit } = await o.arrives('[p9] W ', at);
  assert.equal(hit.type, 'lane', JSON.stringify(hit.data));
  assert.deepEqual(linesOf(hit), ['[p9] W ended its turn: goal sent']);
  await pause(4000); // past the hold of an end line: a second one would be here
  assert.deepEqual(await o.goals(made), ['/goal ship it']);
  assert.equal((await o.got('[p9] W ')).length, 1, 'the end came more than once');
});

for (const [what, change, why] of [
  ['the user stopped Capcom\'s turn', 'cancel', /you were stopped/],
  ['the user stopped Capcom\'s turn just before it opened the worker', 'cancel first', /you were stopped/],
  ['the user cut Capcom\'s turn off with a message sent now', 'now', /you were stopped/],
  ['the user archived Capcom', (o) => call(o.instance, `/chat/${o.id}/archive`, 'POST', { archived: true }), /archived or gone/],
  ['Capcom was set to a narrower mode', (o) => o.prompt(o.id, { text: 'hello', mode: 'Plan' }), /mode is narrower/],
  ['the agent lock is on', (o) => call(o.instance, '/agent-lock', 'POST', { on: true }), /agent lock is on/],
]) test(`Capcom lanes: no /goal after the brief when ${what}, and Capcom is told why and what gives the worker one`, { timeout: 180000 }, async (t) => {
  const o = await outlived(t);
  // In Plan, so a Capcom set to Plan does not stop the worker itself.
  const stop = async () => assert.equal((await call(o.instance, `/chat/${o.id}/cancel`, 'POST', { reason: 'stop-button' })).status, 200), cut = typeof change === 'string', gone = what.includes('archived');
  const { made } = await o.during(async () => { if (change === 'cancel first') await stop(); return o.open({ text: 'late gate', goal: 'ship it', title: 'W', mode: 'Plan' }); },
    change === 'cancel' ? stop : change === 'now' ? () => o.prompt(o.id, { text: 'hello', when: 'now' }) : undefined);
  if (!cut) { const at = await o.cursor(); await change(o); if (what.includes('mode')) await o.ended(o.id, at); }
  const at = await o.letGo(), { hit } = await o.arrives('its /goal was not sent', at), line = linesOf(hit).find((x) => x.includes('its /goal was not sent'));
  assert.match(line, why);
  assert.match(line, /worker_goal \{ chat, goal \}/);
  if (cut || gone) assert.equal(hit.type, 'note', 'a stopped Capcom\'s lane was started for it');
  await pause(4000);
  assert.deepEqual(await o.goals(made), []);
  assert.equal((await o.got('[p9] W ', at)).length, 1, 'told more than once');
  if (!gone) assert.match((await o.front.tool('ledger')).workers[made].status, /its \/goal was not sent/); // an archived chat has no tools
});

// P9 takes the /goal, and the check stops holding before the agent gets it (the start waits 3 s here).
for (const [what, change, why] of [
  ['the user stops Capcom\'s turn', (o) => call(o.instance, `/chat/${o.id}/cancel`, 'POST', { reason: 'stop-button' }), /you were stopped/],
  ['the agent lock comes on', (o) => call(o.instance, '/agent-lock', 'POST', { on: true }), /agent lock is on/],
]) test(`Capcom lanes: a /goal handed back because ${what} as it starts is told as one not sent, not as a failed worker`, { timeout: 180000 }, async (t) => {
  const o = await outlived(t, 'Auto', { P9_SHELL_START_MS: '3000' });
  const { made } = await o.during(() => o.open({ text: 'late gate', goal: 'ship it', title: 'W', mode: 'Plan' })), at = await o.cursor();
  await o.prompt(o.id, { text: 'slow', mode: 'Auto' });
  await said(o.instance, o.id, 'working', at);
  await o.letGo();
  await until(o.instance, (e) => e.conversation === made && e.type === 'user' && e.data.text.startsWith('/goal '), at);
  assert.equal((await change(o)).status, 200);
  const { hit } = await o.arrives('[p9] W ', at), line = linesOf(hit).find((x) => x.includes('[p9] W '));
  assert.match(line, /its \/goal was not sent/);
  assert.match(line, why);
  if (what.includes('stops')) assert.equal(hit.type, 'note', 'a stopped Capcom\'s lane was started for it');
  await pause(5000); // past the hold of a failed worker's line
  assert.equal((await o.got('[p9] W ', at)).length, 1, 'told more than once');
  const mine = (await events(o.instance, made)).filter((e) => e.cursor > at);
  assert.equal(mine.filter((e) => e.type === 'unheld' && e.data.text === '/goal ship it').length, 1, 'the /goal was not handed back');
  if (what.includes('stops')) assert.ok(mine.some((e) => e.type === 'error' && e.data.message === 'The parent chat can no longer send this goal.'));
  assert.match((await o.front.tool('ledger')).workers[made].status, /its \/goal was not sent/);
});

for (const [what, stopped, busy] of [['gets its /goal once they are'], ['gets none after a Stop in that time', true], ['gets none when the user prompts it in that time, and the note names that, not Capcom\'s mode', false, true]]) test(`Capcom lanes: a worker whose brief ends while settings of Capcom are being applied ${what}`, { timeout: 180000 }, async (t) => {
  const o = await outlived(t);
  const { made } = await o.during(() => o.open({ text: 'late gate', goal: 'ship it', title: 'W', mode: 'Plan' })), at = await o.cursor();
  // Two settings, one after the other, each 1.5 s.
  fs.writeFileSync(o.file('slow-config'), '1500');
  const wide = call(o.instance, `/chat/${o.id}/prompt`, 'POST', { text: 'hello', mode: busy ? 'Plan' : 'Bypass permissions', config: { effort: 'high' } });
  for (let i = 0; !fs.existsSync(o.file('config-started')); i += 1) { assert.ok(i < 600, 'no setting was started'); await pause(20); }
  await o.letGo();
  await o.ended(made, at);
  // There is no turn to end yet, so the Stop itself is refused; that it was pressed counts.
  if (stopped) assert.equal((await call(o.instance, `/chat/${o.id}/cancel`, 'POST', { reason: 'stop-button' })).body.error, 'no-turn');
  if (busy) await o.prompt(made, { text: 'slow' });
  assert.equal((await wide).status, 202, (await wide).text);
  fs.rmSync(o.file('slow-config'), { force: true });
  const { hit } = await o.arrives('[p9] W ', at);
  if (stopped || busy) assert.match(linesOf(hit)[0], stopped ? /its \/goal was not sent \(you were stopped/ : /its \/goal was not sent \(turn-running\)/); else assert.deepEqual(linesOf(hit), ['[p9] W ended its turn: goal sent']);
  assert.deepEqual(await o.goals(made), stopped || busy ? [] : ['/goal ship it']);
});

// What becomes of a worker's end is the same whoever started its turn: the user, or Capcom in a turn that is over by then.
for (const [what, mode, change] of [
  ['nothing else changed', 'Auto', async () => {}],
  ['Capcom set to a narrower mode', 'Auto', async (o) => { const at = await o.cursor(); await o.prompt(o.id, { text: 'hello', mode: 'Plan' }); await o.ended(o.id, at); }],
  ['the agent lock on', 'Auto', (o) => call(o.instance, '/agent-lock', 'POST', { on: true })],
  ['Capcom\'s turn stopped by the user', 'Auto', 'cancel'],
]) test(`Capcom lanes: with ${what}, a worker's end after Capcom's turn goes as it does for a worker the user prompted`, { timeout: 180000 }, async (t) => {
  const o = await outlived(t, mode), first = await o.cursor(), w = await o.open({ text: 'hello', title: 'W', mode: 'Plan' });
  const lane = (await laneRow(o.instance, o.id, first)).hit.data.lane, seen = {};
  for (const who of ['user', 'capcom']) {
    const { at } = await o.during(async () => { if (who === 'user') await o.prompt(w, { text: 'late gate' }); else { const sent = await o.front.tool('send_chat', { chat: w, text: 'late gate' }); assert.ok(!sent.error, JSON.stringify(sent)); } },
      change === 'cancel' ? async () => assert.equal((await call(o.instance, `/chat/${o.id}/cancel`, 'POST', {})).status, 200) : undefined);
    if (change !== 'cancel') await change(o);
    await o.letGo();
    const { hit } = await o.arrives('[p9] W ended its turn: late reply', at);
    await pause(4000);
    const mine = (await events(o.instance, lane)).filter((e) => e.cursor > at);
    seen[who] = { type: hit.type, lines: linesOf(hit), times: (await o.got('[p9] W ended', at)).length, laneTurns: mine.filter((e) => e.type === 'user').length, dropped: mine.filter((e) => e.type === 'unheld').length,
      laneMode: (await events(o.instance, lane)).findLast((e) => e.type === 'mode')?.data.mode };
    await call(o.instance, '/agent-lock', 'POST', { on: false });
  }
  console.log('SEEN ' + what + ' ' + JSON.stringify(seen));
  assert.deepEqual(seen.capcom, seen.user);
  assert.equal(seen.capcom.times, 1);
});

test('Capcom lanes: with Capcom itself stopped, a worker its lane prompted ends as one the user prompted', { timeout: 180000 }, async (t) => {
  const o = await outlived(t), first = await o.cursor(), w = await o.open({ text: 'hello', title: 'W', mode: 'Plan' });
  const row = await laneRow(o.instance, o.id, first), lane = row.hit.data.lane, seen = {};
  await o.prompt(lane, { text: 'mcp' });
  const l = await connect(t, o.instance, lane, row.cursor);
  await call(o.instance, `/chat/${o.id}/stop`, 'POST', {});
  for (const who of ['user', 'lane']) {
    for (const name of ['go', 'late-go', 'late-waiting']) fs.rmSync(o.file(name), { force: true });
    const at = await o.cursor();
    await o.prompt(lane, { text: 'gate' });
    await said(o.instance, lane, 'gating', at);
    if (who === 'user') await o.prompt(w, { text: 'late gate' }); else { const sent = await l.tool('send_chat', { chat: w, text: 'late gate' }); assert.ok(!sent.error, JSON.stringify(sent)); }
    for (let i = 0; !fs.existsSync(o.file('late-waiting')); i += 1) { assert.ok(i < 600, 'the worker did not start'); await pause(50); }
    fs.writeFileSync(o.file('go'), '');
    await o.ended(lane, at);
    await o.letGo();
    const { hit } = await o.arrives('[p9] W ended its turn: late reply', at);
    await pause(4000);
    seen[who] = { type: hit.type, lines: linesOf(hit), times: (await o.got('[p9] W ended', at)).length };
  }
  console.log('SEEN Capcom stopped ' + JSON.stringify(seen));
  assert.deepEqual(seen.lane, seen.user);
  assert.equal(seen.lane.times, 1);
});

test('Capcom lanes: a worker the back lane opens gets its /goal once after the lane\'s turn, unless Capcom\'s turn is stopped meanwhile', { timeout: 180000 }, async (t) => {
  const o = await outlived(t), first = await o.cursor();
  await o.open({ text: 'hello', title: 'W0' });
  const row = await laneRow(o.instance, o.id, first), lane = row.hit.data.lane;
  await o.prompt(lane, { text: 'mcp' });
  const l = await connect(t, o.instance, lane, row.cursor);
  for (const stopped of [false, true]) {
    for (const name of ['go', 'late-go', 'late-waiting']) fs.rmSync(o.file(name), { force: true });
    const title = stopped ? 'W2' : 'W1', at = await o.cursor();
    await o.prompt(lane, { text: 'gate' });
    await said(o.instance, lane, 'gating', at);
    const made = await l.tool('open_chat', { text: 'late gate', goal: 'ship it', title, folder: '' }); assert.ok(made.chat, JSON.stringify(made));
    for (let i = 0; !fs.existsSync(o.file('late-waiting')); i += 1) { assert.ok(i < 600, 'the worker did not start'); await pause(50); }
    fs.writeFileSync(o.file('go'), '');
    await o.ended(lane, at);
    if (stopped) {
      await o.prompt(o.id, { text: 'slow' });
      assert.equal((await call(o.instance, `/chat/${o.id}/cancel`, 'POST', { reason: 'stop-button' })).status, 200);
    }
    const from = await o.letGo(), { hit } = await o.arrives(`[p9] ${title} `, from);
    await pause(4000);
    assert.deepEqual(await o.goals(made.chat), stopped ? [] : ['/goal ship it']);
    assert.equal((await o.got(`[p9] ${title} `, from)).length, 1);
    if (stopped) assert.match(linesOf(hit)[0], /its \/goal was not sent \(you were stopped/);
    else assert.deepEqual([hit.type, linesOf(hit)], ['lane', [`[p9] ${title} ended its turn: goal sent`]]);
  }
});

test('Capcom lanes: a worker\'s end that waits behind a lane turn is not lost when Capcom\'s turn ends first; a worker\'s own message there keeps its own check', { timeout: 180000 }, async (t) => {
  const o = await outlived(t), first = await o.cursor(), w = await o.open({ text: 'mcp', title: 'W', provider: 'codex' });
  const row = await laneRow(o.instance, o.id, first), lane = row.hit.data.lane, worker = await connect(t, o.instance, w, first);
  // The lane runs a tool call that lasts until free(), so what comes to it meanwhile waits.
  const free = () => fs.rmSync(o.file('hold-tools'), { force: true });
  const busy = async () => { fs.writeFileSync(o.file('hold-tools'), ''); const from = await o.cursor(); await o.prompt(lane, { text: 'tools 1' }); await until(o.instance, (e) => e.conversation === lane && e.data?.sessionUpdate === 'tool_call', from); return from; };
  const waits = (words, after) => until(o.instance, (e) => e.conversation === lane && e.type === 'held' && e.data.text.includes(words), after);
  const { at } = await o.during(async () => {
    const from = await busy();
    await o.open({ text: 'hello', title: 'W2', provider: 'codex' });
    await waits('[p9] W2 ended its turn: echo:hello', from);
    fs.writeFileSync(o.file('late-waiting'), '');
  });
  free();
  await o.ended(lane, at);
  assert.equal((await o.arrives('[p9] W2 ended its turn: echo:hello', at)).hit.type, 'lane');
  await pause(1000);
  const mine = (await events(o.instance, lane)).filter((e) => e.cursor > at);
  assert.equal(mine.filter((e) => e.type === 'user' && e.data.text.includes('[p9] W2 ended its turn: echo:hello')).length, 1);
  assert.deepEqual(mine.filter((e) => e.type === 'unheld' && e.data.why === 'session-ended'), []);
  // The worker's own words, waiting there when the agent lock comes on, are not sent: as before.
  const next = await busy();
  assert.equal((await worker.tool('send_chat', { chat: o.id, text: 'my own words' })).sent, 'to its back lane');
  await waits('my own words', next);
  await call(o.instance, '/agent-lock', 'POST', { on: true });
  free();
  await until(o.instance, (e) => e.conversation === lane && e.type === 'unheld' && e.data.why === 'session-ended', next);
  assert.ok(!(await events(o.instance, lane)).some((e) => e.type === 'user' && e.data.text.includes('my own words')));
});
});
