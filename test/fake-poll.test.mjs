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

test('the same for a stand-in that replaces fetch, as a phone\'s page is tested', async t => {
  const { server, browser } = await openDist(t);
  const page = await browser.newPage({ viewport: { width: 390, height: 800 }, hasTouch: true });
  await page.route('**/next/', async route => {
    const response = await route.fetch();
    await route.fulfill({ response, body: (await response.text()).replace('</head>', '<meta name="p9-remote"></head>') });
  });
  await page.clock.install();
  await page.addInitScript(({ LIST, HISTORY }) => {
    window.polls = 0;
    const real = window.fetch.bind(window);
    window.fetch = (url, init) => {
      const { pathname, searchParams } = new URL(url, location.href);
      if (pathname.startsWith('/_astro/')) return real(url, init);
      if (pathname === '/chat') return Promise.resolve(Response.json({ conversations: LIST, lists: {} }));
      if (pathname !== '/chat/events') return Promise.resolve(Response.json(pathname === '/projects' ? { projects: [] } : {}));
      const only = searchParams.get('only')?.split(',');
      if (only) return Promise.resolve(Response.json({ events: HISTORY.filter(e => only.includes(e.conversation)), cursor: 8 }));
      window.polls++; return new Promise(r => { window.push = events => r(Response.json({ events, cursor: 9 })); });
    };
  }, { LIST, HISTORY });
  await page.goto(`http://127.0.0.1:${server.address().port}/next/#chat=${A}`);
  await page.getByText('Live commit is 4b33af2a.').waitFor({ timeout: 15000 });
  await page.waitForFunction(() => window.polls === 1);
  for (let i = 0; i < 9; i++) { await page.clock.runFor(5000); assert.equal(await page.getByText('Cannot reach P9').count(), 0, `${(i + 1) * 5} s in`); }
  assert.equal(await page.evaluate(() => window.polls), 1, 'the open poll was taken up again, not asked anew');
  await page.evaluate(e => window.push([e]), ev(9, A, 'update', { ...HISTORY.find(e => e.cursor === 7).data, content: { type: 'text', text: ' Late words.' } }));
  await page.clock.runFor(2000);
  await page.getByText('Late words.').waitFor({ timeout: 15000 });
});
