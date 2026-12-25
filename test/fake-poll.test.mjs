import { test } from 'node:test';
import assert from 'node:assert/strict';
import { A, HISTORY, LIST, ev, openDist } from './next-live-shared.mjs';

test('a stand-in bridge that leaves the live poll open does not say P9 is gone, and still delivers a late event', async t => {
  const { server, browser } = await openDist(t);
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  await page.clock.install();
  await page.addInitScript(({ LIST, HISTORY }) => {
    window.polls = 0;
    window.p9 = { chat: async (action, body) => {
      if (action === 'list') return { status: 200, body: { conversations: LIST, lists: {} } };
      if (action === 'projects') return { status: 200, body: { projects: [] } };
      if (action === 'events' && body.only) return { status: 200, body: { events: HISTORY.filter(e => body.only.includes(e.conversation)), cursor: 8 } };
      if (action === 'events') { window.polls++; return new Promise(r => { window.push = events => r({ status: 200, body: { events, cursor: 9 } }); }); }
      return new Promise(() => {});
    } };
  }, { LIST, HISTORY });
  await page.goto(`http://127.0.0.1:${server.address().port}/next/`);
  await page.getByText('Live commit is 4b33af2a.').waitFor({ timeout: 15000 });
  await page.waitForFunction(() => window.polls === 1);
  for (let i = 0; i < 9; i++) { await page.clock.runFor(5000); assert.equal(await page.getByText('Cannot reach P9').count(), 0, `${(i + 1) * 5} s in`); }
  assert.equal(await page.evaluate(() => window.polls), 1, 'the open poll was taken up again, not asked anew');
  await page.evaluate(e => window.push([e]), ev(9, A, 'update', { ...HISTORY.find(e => e.cursor === 7).data, content: { type: 'text', text: ' Late words.' } }));
  await page.clock.runFor(2000);
  await page.getByText('Late words.').waitFor({ timeout: 15000 });
});
