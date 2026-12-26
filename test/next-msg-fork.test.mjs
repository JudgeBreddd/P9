import test from 'node:test';
import assert from 'node:assert/strict';
import { A, C, LIST, chunk, ev, openDist } from './next-live-shared.mjs';

// Fork under a reply: on each reply the agent gave a fork point for and on the newest reply of a chat at rest, and
// only where the daemon says the chat can be forked. It opens the new chat; the line after its copied history leads back.
const F = '44444444-4444-4444-8444-444444444444', G = '55555555-5555-4555-8555-555555555555', H = '88888888-8888-4888-8888-888888888888';
const tool = (cursor, status) => ev(cursor, A, 'update', { sessionUpdate: status === 'pending' ? 'tool_call' : 'tool_call_update', toolCallId: 't1', title: 'Read deploy.log', kind: 'read', status });
const history = (fork) => [
  ev(1, A, 'connected', { session: 's1', ...(fork && { fork: true }) }),
  ev(2, A, 'user', { text: 'Which commit is live?' }),
  chunk(3, A, 'It is 4b33af2a.'),
  ev(4, A, 'update', { sessionUpdate: 'cursor_update', cursorId: 'after:1', capabilities: { fork: {} } }),
  ev(5, A, 'turn-end', { stopReason: 'end_turn' }),
  ev(6, A, 'user', { text: 'And the one before?' }),
  chunk(7, A, 'Let me look.'), tool(8, 'pending'), tool(9, 'completed'),
  chunk(10, A, 'Before it: 91c0de17.'),
  ev(11, A, 'turn-end', { stopReason: 'end_turn' }),
];

test('/next Fork: under the replies a fork can be cut at, opens the new chat with the line where it begins, and says why when it cannot', { timeout: 90000 }, async (t) => {
  const { server, browser } = await openDist(t);
  const open = async (touch, list, events) => {
    const ctx = await browser.newContext(touch ? { viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true } : { viewport: { width: 1440, height: 900 } });
    const page = await ctx.newPage();
    const errors = []; page.on('pageerror', e => errors.push(e.message)); page.on('console', m => m.type() === 'error' && errors.push('console: ' + m.text()));
    await page.addInitScript(({ list, events }) => {
      let queue = [], wake = null;
      window.push = (...e) => { queue.push(...e); wake?.(); };
      window.__forks = []; window.__answers = [];
      window.p9 = { chat: async (action, body) => {
        if (action === 'list') return { status: 200, body: { conversations: [...list, ...(window.__listed ?? [])], lists: {} } };
        if (action === 'projects') return { status: 200, body: { projects: [{ id: 'p1', name: 'P9 · Event Horizon', folder: '/w' }] } };
        if (action === 'fork') { window.__forks.push(body); const a = window.__answers.shift(); if (a.held) await new Promise(r => { window.__letGo = r; }); window.push(...(a.events ?? [])); return a.r; }
        if (action === 'events' && body.only?.length === 0) return { status: 200, body: { events: [], cursor: 19 } };
        if (action === 'events' && body.only) return { status: 200, body: { events: [...events, ...(window.__stored ?? [])].filter(e => body.only.includes(e.conversation)), cursor: 19 } };
        if (action === 'events') {
          if (!queue.length) await new Promise(r => { wake = r; });
          const sent = queue.splice(0);
          return { status: 200, body: { events: sent, cursor: Math.max(body.after, ...sent.map(e => e.cursor)) } };
        }
        return new Promise(() => {});
      } };
    }, { list, events });
    await page.goto(`http://127.0.0.1:${server.address().port}/next/`);
    await page.getByText('It is 4b33af2a.', { exact: true }).waitFor({ timeout: 15000 });
    return { page, errors };
  };
  const shot = async (page, name) => { if (!process.env.GITHUB_ACTIONS) console.log(`P9_SHOT ${name} ` + (await page.screenshot({ animations: 'disabled' })).toString('base64')); };
  const reply = (page, words) => page.locator('[data-msg]').filter({ hasText: words });
  const forkIn = (page, words) => reply(page, words).getByRole('button', { name: 'Fork from this reply' });
  // What the daemon sends for a made fork: the copied history, then the line that says where the new chat begins.
  const made = (id, cursor, working, from = A, turns = 1) => ({ r: { status: 201, body: { conversation: id, title: 'Fork of Deploy check' } }, events: [
    ev(cursor, id, 'created', { provider: 'claude', title: 'Fork of Deploy check', folder: '/w', project: 'p1' }),
    ...Array.from({ length: turns }, (_, i) => [
      ev(cursor + 1 + i * 2, id, 'user', { text: i ? `And step ${i + 1} of the deploy?` : 'Which commit is live?', _meta: { 'p9/fork': true } }),
      chunk(cursor + 2 + i * 2, id, i ? `Step ${i + 1} is done.\n\nIts log has no warning, and the check after it passed on the first try.` : 'It is 4b33af2a.')]).flat(),
    ev(cursor + 1 + turns * 2, id, 'forked', { from, title: 'Deploy check', ...(working && { working: true }) })] });
  // The line is on screen, between the copied history and the box, without scrolling.
  const inView = (page) => page.locator('[data-slot="chat-notice"]').filter({ hasText: 'Forked from' }).evaluate((e) => { const r = e.getBoundingClientRect(), box = document.querySelector('textarea').getBoundingClientRect(); return r.top >= 0 && r.bottom <= box.top && r.right <= innerWidth; });
  const shown = (page, words) => reply(page, words).locator('[data-slot="msg-controls"]').evaluate(async e => { await Promise.all(e.getAnimations().map(a => a.finished)); return getComputedStyle(e).opacity; });

  const { page, errors } = await open(false, LIST, history(true));
  // The reply with a point and the newest reply have Fork, between Copy and Quote; the reply a tool call follows has none.
  await forkIn(page, 'It is 4b33af2a.').waitFor();
  assert.deepEqual(await reply(page, 'It is 4b33af2a.').locator('[data-slot="msg-controls"]').getByRole('button').evaluateAll(a => a.map(b => [b.getAttribute('aria-label'), b.title])),
    [['Copy this message', 'Copy'], ['Fork from this reply', 'Fork: a new chat up to this reply'], ['Quote this reply', 'Quote']]);
  assert.deepEqual([await forkIn(page, 'Let me look.').count(), await forkIn(page, 'Before it: 91c0de17.').count()], [0, 1]);
  await reply(page, 'It is 4b33af2a.').hover();
  await shot(page, 'msg-fork-desktop');
  // A refused fork. While it is being made the row stays shown with a spinner, though the pointer has gone elsewhere;
  // then a cross and the reason beside it (read out too), still shown. The chat stays.
  await page.evaluate(() => window.__answers.push({ held: true, r: { status: 409, body: { error: 'fork-unavailable' } } }));
  await forkIn(page, 'It is 4b33af2a.').click();
  await page.mouse.move(2, 2);
  await reply(page, 'It is 4b33af2a.').locator('[data-slot="msg-fork"] [data-slot="spinner"]').waitFor();
  assert.equal(await shown(page, 'It is 4b33af2a.'), '1', 'shown while the fork is being made');
  assert.equal(await shown(page, 'Before it: 91c0de17.'), '0', 'the other rows stay hidden');
  await shot(page, 'msg-fork-making');
  await page.evaluate(() => window.__letGo());
  await reply(page, 'It is 4b33af2a.').locator('[data-slot="fork-failed"]').waitFor();
  assert.equal(await forkIn(page, 'It is 4b33af2a.').getAttribute('title'), 'This reply cannot be forked now.');
  const said = reply(page, 'It is 4b33af2a.').locator('[data-slot="fork-said"][aria-live]');
  assert.equal(await said.textContent(), 'This reply cannot be forked now.');
  assert.equal(await shown(page, 'It is 4b33af2a.'), '1', 'in words on the page with the pointer elsewhere: a touch screen has no tooltip');
  await shot(page, 'msg-fork-refused');
  // A fork that was made but never reaches this window: said in plain words, not as a failure, so it is not made twice.
  await page.evaluate(() => window.__answers.push({ r: { status: 201, body: { conversation: '66666666-6666-4666-8666-666666666666', title: 'Fork of Deploy check' } } }));
  await forkIn(page, 'It is 4b33af2a.').click();
  await page.mouse.move(2, 2);
  await said.filter({ hasText: 'The fork was made. Look for "Fork of Deploy check" in the chat list.' }).waitFor({ timeout: 15000 });
  assert.equal(await reply(page, 'It is 4b33af2a.').locator('[data-slot="fork-failed"]').count(), 0, 'no cross');
  assert.ok(!(await said.getAttribute('class')).includes('destructive'), 'not in the failure colour');
  assert.equal(await shown(page, 'It is 4b33af2a.'), '1');
  await shot(page, 'msg-fork-made-elsewhere');
  // Someone who opened another chat while the fork was being made stays there when it arrives.
  await page.evaluate((r) => window.__answers.push({ r }), made(H, 20).r);
  await forkIn(page, 'It is 4b33af2a.').click();
  await page.getByText('Old chat', { exact: true }).first().click();
  await page.getByText('It is 4b33af2a.', { exact: true }).waitFor({ state: 'detached' });
  await page.evaluate((events) => window.push(...events), made(H, 20).events);
  await page.getByText('Fork of Deploy check', { exact: true }).first().waitFor();
  await page.waitForTimeout(700);
  assert.equal(await page.locator('[data-slot="chat-notice"]').filter({ hasText: 'Forked from' }).count(), 0, 'the fork is listed, not opened over the chat they chose');
  await page.getByText('Deploy check', { exact: true }).first().click();
  await forkIn(page, 'It is 4b33af2a.').waitFor();
  // A fork that works names the reply by its first event, opens the new chat, and its line says the files are shared.
  await page.evaluate((a) => window.__answers.push(a), made(F, 30, false));
  await forkIn(page, 'It is 4b33af2a.').click();
  const line = page.locator('[data-slot="chat-notice"]').filter({ hasText: 'Forked from' });
  await line.waitFor();
  assert.deepEqual(await page.evaluate(() => (({ id, at }) => ({ id, at }))(window.__forks.at(-1))), { id: A, at: 3 });
  assert.equal((await line.textContent()).replace('Open the original', ''), 'Forked from "Deploy check". The files are not copied: both chats work in the same folder.');
  assert.equal(await page.getByText('Before it: 91c0de17.').count(), 0, 'the new chat is the one shown, cut at that reply');
  assert.equal(await page.getByRole('button', { name: 'Stop', exact: true }).count(), 0, 'a new fork is at rest: nothing to stop');
  assert.ok(await line.evaluate((e) => [...document.querySelectorAll('[data-msg]')].every((m) => m.compareDocumentPosition(e) & Node.DOCUMENT_POSITION_FOLLOWING)), 'the line sits after the copied history');
  await shot(page, 'msg-fork-line');
  // The line leads back to the original.
  await line.getByRole('button', { name: 'Open the original' }).click();
  await page.getByText('Before it: 91c0de17.', { exact: true }).waitFor();
  // A fork made while the original works says so, in words that stay true later.
  await page.evaluate((a) => window.__answers.push(a), made(G, 40, true));
  await forkIn(page, 'Before it: 91c0de17.').click();
  await page.locator('[data-slot="chat-notice"]').filter({ hasText: 'The original chat was working in this folder when this fork was made, so both may change the same files.' }).waitFor();
  assert.deepEqual(await page.evaluate(() => (({ id, at }) => ({ id, at }))(window.__forks.at(-1))), { id: A, at: 10 });
  await shot(page, 'msg-fork-line-working');
  await page.locator('[data-slot="chat-notice"]').getByRole('button', { name: 'Open the original' }).click();
  await page.getByText('Before it: 91c0de17.', { exact: true }).waitFor();
  // An archived original still opens.
  await page.evaluate((a) => window.__answers.push(a), made('77777777-7777-4777-8777-777777777777', 50, false, C));
  await forkIn(page, 'It is 4b33af2a.').click();
  const third = page.locator('[data-slot="chat-notice"]').filter({ hasText: 'Forked from' });
  await third.getByRole('button', { name: 'Open the original' }).click();
  await third.waitFor({ state: 'detached' });
  assert.equal(await page.getByText('That chat is gone.').count(), 0);
  assert.deepEqual(errors, []);

  // While the chat works its newest reply has no Fork (the agent could still add to the turn); a reply with a point keeps it.
  const turn = await open(false, LIST.map(c => (c.id === A ? { ...c, state: 'turn' } : c)), history(true).slice(0, 10));
  await forkIn(turn.page, 'It is 4b33af2a.').waitFor();
  assert.equal(await turn.page.getByRole('button', { name: 'Fork from this reply' }).count(), 1);
  assert.deepEqual(turn.errors, []);

  // A fork whose copied history reaches this window as one full read: the window reads every chat again, which redraws the
  // replies under the pressed button. The fork still opens.
  const full = await open(false, LIST, history(true));
  await forkIn(full.page, 'It is 4b33af2a.').waitFor();
  await full.page.evaluate(({ r, events, row }) => {
    window.__listed = [row]; window.__stored = events;
    window.__answers.push({ r, events: Array.from({ length: 500 }, () => events[0]) });
  }, { ...made(F, 600, false), row: { ...LIST[0], id: F, title: 'Fork of Deploy check' } });
  await forkIn(full.page, 'It is 4b33af2a.').click();
  await full.page.locator('[data-slot="chat-notice"]').filter({ hasText: 'Forked from' }).waitFor({ timeout: 8000 });
  assert.equal(await full.page.getByText('Before it: 91c0de17.').count(), 0, 'the new chat is the one shown');
  assert.deepEqual(full.errors, []);

  // A long chat: the page read no longer holds the event that said the chat can be forked. The list's row says it.
  const long = await open(false, LIST.map(c => (c.id === A ? { ...c, forks: true } : c)), history(true).slice(1));
  await forkIn(long.page, 'It is 4b33af2a.').waitFor();
  assert.equal(await long.page.getByRole('button', { name: 'Fork from this reply' }).count(), 2);
  // A fork with a long history opens at its end, with the line in view above the box.
  await long.page.evaluate((a) => window.__answers.push(a), made(F, 20, true, A, 14));
  await forkIn(long.page, 'Before it: 91c0de17.').click();
  await long.page.getByText('And step 14 of the deploy?', { exact: true }).waitFor();
  await long.page.waitForTimeout(500);
  assert.ok(await inView(long.page), 'the line is in view when a long fork opens');
  await shot(long.page, 'msg-fork-long');
  assert.deepEqual(long.errors, []);

  // An agent that cannot fork, or a chat not started since P9 could tell: no Fork anywhere.
  const none = await open(false, LIST, history(false));
  await none.page.getByRole('button', { name: 'Quote this reply' }).first().waitFor();
  assert.equal(await none.page.getByRole('button', { name: 'Fork from this reply' }).count(), 0);
  assert.deepEqual(none.errors, []);

  // A daemon that starts a fork from the history where the agent cannot cut: on every turn's last reply, and the new
  // chat's line says plainly what its agent got.
  const any = await open(false, LIST.map(c => (c.id === A ? { ...c, forks: 'any' } : c)), history(false).filter(e => e.data?.sessionUpdate !== 'cursor_update'));
  await forkIn(any.page, 'It is 4b33af2a.').waitFor();
  assert.deepEqual([await forkIn(any.page, 'Let me look.').count(), await forkIn(any.page, 'Before it: 91c0de17.').count()], [0, 1]);
  const text = made(F, 30, false);
  text.events.at(-1).data.history = true;
  await any.page.evaluate((a) => window.__answers.push(a), text);
  await forkIn(any.page, 'It is 4b33af2a.').click();
  const label = any.page.locator('[data-slot="chat-notice"]').filter({ hasText: 'Forked from' });
  await label.waitFor();
  assert.equal((await label.textContent()).replace('Open the original', ''), 'Forked from "Deploy check". The agent could not fork its own session here, so it gets the history above as text, shortened if it is long, not its full memory. The files are not copied: both chats work in the same folder.');
  assert.ok(await inView(any.page));
  await shot(any.page, 'msg-fork-history');
  assert.deepEqual(any.errors, []);
  // An agent that refused only at the first message: the fork's line made no such promise, so a line under the message says it.
  const late = await open(false, LIST, history(true));
  await late.page.evaluate((a) => window.__answers.push(a), made(F, 30, false));
  await forkIn(late.page, 'It is 4b33af2a.').click();
  await late.page.getByText('Forked from "Deploy check".', { exact: false }).waitFor();
  await late.page.evaluate((e) => window.push(...e), [ev(40, F, 'user', { text: 'And who made it?' }), ev(41, F, 'from-history', { handover: 'x', late: true }), chunk(42, F, 'The release run did.'), ev(43, F, 'turn-end', { stopReason: 'end_turn' })]);
  await late.page.getByText('The release run did.').waitFor();
  assert.equal(await late.page.getByText('The agent could not fork its own session', { exact: false }).count(), 1);
  await shot(late.page, 'msg-fork-history-late');
  assert.deepEqual(late.errors, []);

  // Phone width: the button is big enough for a finger, and the line wraps inside the screen.
  const phone = await open(true, LIST, history(true));
  await forkIn(phone.page, 'Before it: 91c0de17.').waitFor();
  assert.ok(await forkIn(phone.page, 'Before it: 91c0de17.').evaluate(b => b.getBoundingClientRect().width >= 36), 'big enough for a finger');
  await shot(phone.page, 'msg-fork-phone');
  await phone.page.evaluate((a) => window.__answers.push(a), made(F, 20, true));
  await forkIn(phone.page, 'Before it: 91c0de17.').click();
  const wide = phone.page.locator('[data-slot="chat-notice"]').filter({ hasText: 'Forked from' });
  await wide.waitFor();
  assert.ok(await wide.evaluate(e => e.getBoundingClientRect().right <= innerWidth && e.scrollWidth <= e.clientWidth + 1), 'the line stays inside the screen');
  await shot(phone.page, 'msg-fork-phone-line');
  await wide.getByRole('button', { name: 'Open the original' }).click();
  await forkIn(phone.page, 'Before it: 91c0de17.').waitFor();
  await phone.page.evaluate((a) => window.__answers.push(a), made(G, 60, true, A, 14));
  await forkIn(phone.page, 'Before it: 91c0de17.').click();
  await phone.page.getByText('And step 14 of the deploy?', { exact: true }).waitFor();
  await phone.page.waitForTimeout(500);
  assert.ok(await inView(phone.page), 'the line is in view when a long fork opens on a phone');
  await shot(phone.page, 'msg-fork-phone-long');
  assert.deepEqual(phone.errors, []);
});
