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
  for (let i = 0; i < 9; i++) { await page.clock.runFor(5000); assert.equal(await page.getByText(/Reconnecting|isn't answering/).count(), 0, `${(i + 1) * 5} s in`); }
  assert.equal(await page.evaluate(() => window.polls), 1, 'the open poll was taken up again, not asked anew');
  await page.evaluate(e => window.push([e]), ev(9, A, 'update', { ...HISTORY.find(e => e.cursor === 7).data, content: { type: 'text', text: ' Late words.' } }));
  await page.clock.runFor(2000);
  await page.getByText('Late words.').waitFor({ timeout: 15000 });
});

test('the same for a stand-in that replaces fetch, as a phone\'s page is tested', async t => {
  const { server, browser } = await openDist(t);
  const page = await browser.newPage({ viewport: { width: 390, height: 800 }, hasTouch: true });
  await page.addInitScript(() => { try { sessionStorage.setItem('p9-csrf', 'token'); } catch {} });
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
  for (let i = 0; i < 9; i++) { await page.clock.runFor(5000); assert.equal(await page.getByText(/Reconnecting|isn't answering/).count(), 0, `${(i + 1) * 5} s in`); }
  assert.equal(await page.evaluate(() => window.polls), 1, 'the open poll was taken up again, not asked anew');
  await page.evaluate(e => window.push([e]), ev(9, A, 'update', { ...HISTORY.find(e => e.cursor === 7).data, content: { type: 'text', text: ' Late words.' } }));
  await page.clock.runFor(2000);
  await page.getByText('Late words.').waitFor({ timeout: 15000 });
});

test('polls to two machines through fetch are kept apart: each open one is taken up again by its own machine', async t => {
  const { server, browser } = await openDist(t);
  const page = await browser.newPage();
  await page.clock.install();
  await page.addInitScript(() => {
    window.push = {}; window.asked = []; window.got = [];
    window.fetch = url => {
      const { host, pathname } = new URL(url, location.href);
      if (pathname !== '/chat/events' || host === location.host) return new Promise(() => {});
      window.asked.push(host); return new Promise(r => { window.push[host] = () => r(Response.json({ events: [host], cursor: 1 })); });
    };
  });
  await page.goto(`http://127.0.0.1:${server.address().port}/next/`);
  await page.evaluate(() => {
    for (const host of ['a.test', 'b.test']) (async () => {
      for (;;) { const { events } = await (await fetch(`https://${host}/chat/events?after=0&wait=8000`)).json(); if (events.length) return window.got.push([host, events[0]]); }
    })();
  });
  await page.clock.runFor(11000);
  await page.evaluate(() => { window.push['b.test'](); window.push['a.test'](); });
  await page.waitForFunction(() => window.got.length === 2, null, { timeout: 15000 });
  assert.deepEqual(await page.evaluate(() => [window.asked, window.got.toSorted()]), [['a.test', 'b.test'], [['a.test', 'a.test'], ['b.test', 'b.test']]]);
});
