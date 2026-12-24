import test from 'node:test';
import assert from 'node:assert/strict';
import { A, HISTORY, LIST, ev, openDist } from './next-live-shared.mjs';

// The controls under a message: Copy and Quote under a reply, Copy under a sent message. They wait for the pointer or the
// keyboard, keep their room, and are left off a reply still being written.
test('/next shows Copy and Quote under a reply when the pointer or keyboard is on it, always on a touch screen, and not on a reply still being written', { timeout: 60000 }, async (t) => {
  const { server, browser } = await openDist(t);
  const open = async (touch, list, events) => {
    const ctx = await browser.newContext(touch ? { viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true } : { viewport: { width: 1440, height: 900 } });
    const page = await ctx.newPage();
    const errors = []; page.on('pageerror', e => errors.push(e.message)); page.on('console', m => m.type() === 'error' && errors.push('console: ' + m.text()));
    await page.addInitScript(({ list, events }) => {
      Object.defineProperty(navigator, 'clipboard', { get: () => window.__noClipboard ? undefined : { writeText: async (text) => { if (window.__noCopy) throw new Error('denied'); window.__copied = text; } } });
      let queue = [], wake = null;
      window.push = (...e) => { queue.push(...e); wake?.(); };
      window.p9 = { chat: async (action, body) => {
        if (action === 'list') return { status: 200, body: { conversations: list, lists: {} } };
        if (action === 'projects') return { status: 200, body: { projects: [{ id: 'p1', name: 'P9 · Event Horizon', folder: '/w' }] } };
        if (action === 'events' && body.only?.length === 0) return { status: 200, body: { events: [], cursor: 9 } };
        if (action === 'events' && body.only) return { status: 200, body: { events: events.filter(e => body.only.includes(e.conversation)), cursor: 9 } };
        if (action === 'events') {
          if (!queue.length) await new Promise(r => { wake = r; });
          const sent = queue.splice(0);
          return { status: 200, body: { events: sent, cursor: Math.max(body.after, ...sent.map(e => e.cursor)) } };
        }
        return new Promise(() => {});
      } };
    }, { list, events });
    await page.goto(`http://127.0.0.1:${server.address().port}/next/`);
    await page.getByText('Reading it now.', { exact: true }).waitFor({ timeout: 15000 });
    return { page, errors };
  };
  const shot = async (page, name) => { if (!process.env.GITHUB_ACTIONS) console.log(`P9_SHOT ${name} ` + (await page.screenshot({ animations: 'disabled' })).toString('base64')); };
  const MD = '**Live** commit is `4b33af2a`.';
  const DONE = [...HISTORY.slice(0, 6), ev(7, A, 'update', { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: MD }, messageId: 'm2' }), HISTORY[7],
    ev(9, A, 'approval', { request: 'r1', toolCall: { title: 'Edit a.ts', content: [{ type: 'diff', path: 'a.ts', oldText: 'old', newText: 'new' }] }, options: [{ optionId: 'y', name: 'Allow', kind: 'allow_once' }] })];
  const { page, errors } = await open(false, LIST, DONE);
  await page.getByText('+ new').first().waitFor();
  const rows = page.locator('[data-slot="msg-controls"]');
  const reply = page.locator('[data-msg]').filter({ hasText: 'Live commit' }), row = reply.locator('[data-slot="msg-controls"]');
  const seen = (r) => r.evaluate(e => new Promise(done => setTimeout(() => done(getComputedStyle(e).opacity), 300)));
  // One row under each reply and under the sent message; none on the approval. Copy's code loads with the first message.
  await row.getByRole('button', { name: 'Copy this message' }).waitFor();
  assert.equal(await rows.count(), 3, 'the two replies and the sent message');
  assert.deepEqual(await row.getByRole('button').evaluateAll(a => a.map(b => [b.getAttribute('aria-label'), b.title, b.textContent])), [['Copy this message', 'Copy', ''], ['Quote this reply', 'Quote', '']], 'icons with tooltips, Copy then Quote');
  assert.equal(await row.evaluate(e => e.getBoundingClientRect().top >= e.closest('[data-msg]').querySelector('[data-reply]').getBoundingClientRect().bottom), true, 'under the reply');
  // Hidden with its room kept, shown while the pointer is over the message, hidden again once it leaves.
  await page.mouse.move(5, 5);
  assert.equal(await seen(row), '0', 'hidden until the pointer is over the message');
  const tall = await reply.evaluate(e => e.getBoundingClientRect().height);
  await reply.hover();
  assert.equal(await seen(row), '1', 'shown under the pointer');
  assert.equal(await reply.evaluate(e => e.getBoundingClientRect().height), tall, 'nothing moves');
  await shot(page, 'msg-controls-hover');
  // Copy takes the reply as it was written, and shows a tick.
  await row.getByRole('button', { name: 'Copy this message' }).click();
  await row.locator('[data-slot="copied"]').waitFor();
  assert.equal(await page.evaluate(() => window.__copied), MD, 'the markdown, not the drawn text');
  await shot(page, 'msg-controls-copied');
  // A second Copy keeps its tick for its own two seconds, whatever the first one's timer does.
  await page.waitForTimeout(1500);
  await row.getByRole('button', { name: 'Copy this message' }).click();
  await page.waitForTimeout(1000);
  assert.equal(await row.locator('[data-slot="copied"]').count(), 1, 'the second tick outlives the first timer');
  // The clicked button still has focus, but not the keyboard's: the row hides once the pointer leaves.
  await page.mouse.move(5, 5);
  assert.equal(await seen(row), '0', 'a mouse click does not keep the row shown');
  // A control with the keyboard on it shows its row.
  await page.keyboard.press('Tab');
  assert.equal(await page.evaluate(() => document.activeElement.getAttribute('aria-label')), 'Quote this reply');
  assert.equal(await seen(row), '1', 'shown while a control has the keyboard');
  await shot(page, 'msg-controls-focus');
  // A copy that fails says so: a cross, and the reason in the tooltip and for a screen reader.
  await page.evaluate(() => { window.__noCopy = true; });
  await row.getByRole('button', { name: 'Copy this message' }).click();
  await row.locator('[data-slot="copy-failed"]').waitFor();
  assert.deepEqual([await row.getByRole('button', { name: 'Copy this message' }).getAttribute('title'), await row.locator(':scope > [aria-live]').textContent()], ['Copy failed: denied', 'Copy failed: denied'], 'said beside the button, where a screen reader hears it');
  // A browser with no clipboard (a page opened over plain http) is a failed copy too, said the same way.
  await page.evaluate(() => { window.__noCopy = false; window.__noClipboard = true; });
  await row.getByRole('button', { name: 'Copy this message' }).click();
  await row.locator('button[title^="Copy failed: Cannot read"]').waitFor();
  await page.evaluate(() => { window.__noClipboard = false; });
  // The sent message has Copy.
  const mine = rows.first();
  await mine.getByRole('button', { name: 'Copy this message' }).click();
  assert.equal(await page.evaluate(() => window.__copied), 'Read the deploy log');
  assert.deepEqual(errors, []);

  // A reply still being written has no controls; its row keeps its room, so the reply does not move when it ends.
  const turn = await open(false, LIST.map(c => (c.id === A ? { ...c, state: 'turn' } : c)), DONE.slice(0, 7));
  const last = turn.page.locator('[data-msg]').filter({ hasText: 'Live commit' });
  assert.equal(await last.locator('[data-slot="msg-controls"]').evaluate(e => [getComputedStyle(e).visibility, e.getBoundingClientRect().height > 0].join()), 'hidden,true');
  assert.equal(await turn.page.getByRole('button', { name: 'Quote this reply' }).count(), 1, 'the finished reply only');
  // More of the reply keeps them off; the turn's end brings them.
  await turn.page.evaluate(([e]) => window.push(e), [ev(10, A, 'update', { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: ' Done.' }, messageId: 'm2' })]);
  await last.getByText('Done.').waitFor();
  assert.equal(await last.locator('[data-slot="msg-controls"]').evaluate(e => getComputedStyle(e).visibility), 'hidden');
  await turn.page.evaluate(([e]) => window.push(e), [ev(11, A, 'turn-end', { stopReason: 'end_turn' })]);
  await turn.page.getByRole('button', { name: 'Quote this reply' }).nth(1).waitFor();
  assert.equal(await last.locator('[data-slot="msg-controls"]').evaluate(e => getComputedStyle(e).visibility), 'visible', 'the turn ended: the reply has its controls');
  assert.deepEqual(turn.errors, []);

  // No pointer to hover with: always shown, faint.
  const phone = await open(true, LIST, DONE);
  const faint = Number(await seen(phone.page.locator('[data-slot="msg-controls"]').last()));
  assert.ok(faint > 0.3 && faint < 1, 'faint on a touch screen: ' + faint);
  assert.ok(await phone.page.getByRole('button', { name: 'Quote this reply' }).last().evaluate(b => b.getBoundingClientRect().width >= 36), 'big enough for a finger');
  await shot(phone.page, 'msg-controls-touch');
  assert.deepEqual(phone.errors, []);
});
