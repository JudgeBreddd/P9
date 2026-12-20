// /next's startup JS (shell-bundle's budget, for the page that replaces the old shell): the raw bytes of the /_astro/ scripts
// the page parses before NextApp's "p9-next-usable" mark (its first draw, buttons answering), and, where P9_TIMED is set,
// the warm median ms from navigation start to that mark. Logs "P9_NEXT_STARTUP <json>" and "P9_NEXT_AT <json>".
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { readFileSync } from 'node:fs';
import { readFile, stat } from 'node:fs/promises';
import path from 'node:path';
import { chromium } from '@playwright/test';
import { MIME, distDir } from './next-live-shared.mjs';

// ponytail: one fixed budget, raw bytes parsed before the mark. It only goes down; a raise only during the /next build,
// never to pass CI. Set to the first measured value with no margin (dev space; the run is in the commit message).
const BUDGET = 1153449;
// ponytail: warm median of four loads, checked only where P9_TIMED is set. CI does not set it for this file (running it
// beside shell-bundle's timed call breaks shard.test's one-timed-file contract), so today this times nothing in CI.
// 220 is a guess: dev space warm median 92 ms (loads 175 158 92 91 86), times shell-bundle's CI-to-dev-space ratio
// (221/123, about 1.8) is about 166, plus a third for runner noise. Lower it, never raise it to fit a change.
const USABLE_BUDGET = 220;
const USABLE = 'p9-next-usable';

test('/next bundle: the JS /next parses before it is usable stays under its budget', { timeout: 120000 }, async (t) => {
  const server = http.createServer(async (req, res) => {
    let f = path.join(distDir, new URL(req.url, 'http://x').pathname);
    try { if ((await stat(f)).isDirectory()) f = path.join(f, 'index.html'); res.writeHead(200, { 'Content-Type': MIME[path.extname(f)] || 'application/octet-stream' }); res.end(await readFile(f)); } catch { res.writeHead(404); res.end(); }
  });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  t.after(() => server.close());
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  const errors = []; page.on('pageerror', e => errors.push(e.message));
  await page.addInitScript(() => {
    window.p9 = { version: '0.1.9', setSettings: async s => s, mission: async () => new Promise(() => {}),
      getSettings: async () => ({ zoom: 1, closeOnSend: false, focus: { chat: true, dev: true, mission: true }, pet: {}, name: '', xfer: { fileMiB: 512, files: 20000, sendGiB: 4 } }),
      chat: async (action, body) => {
        if (action === 'list') return { status: 200, body: { conversations: [], lists: {} } };
        if (action === 'projects') return { status: 200, body: { projects: [] } };
        if (action === 'agents') return { status: 200, body: { agents: [{ id: 'claude', name: 'Claude', short: 'Claude', first: 'Manual', modes: [] }] } };
        if (action === 'events' && body.only?.length === 0) return { status: 200, body: { events: [], cursor: 0 } };
        return new Promise(() => {});
      } };
  });
  const url = `http://127.0.0.1:${server.address().port}/next/`;
  const usableAt = () => page.waitForFunction((name) => performance.getEntriesByName(name).length > 0, USABLE, { timeout: 20000 })
    .then(() => page.evaluate((name) => Math.round(performance.getEntriesByName(name)[0].startTime), USABLE))
    .catch(() => assert.fail(`/next never set its "${USABLE}" mark`));

  // The scripts parsed before the mark: the mark calls a binding the moment it is set, and the debugger's script events and
  // the binding's call come in order on one session, so every script before the call is startup JS (shell-bundle's way).
  const cdp = await page.context().newCDPSession(page), order = [];
  cdp.on('Debugger.scriptParsed', (e) => { const m = /\/_astro\/([^/?#]+\.js)$/.exec(e.url || ''); if (m) order.push(m[1]); });
  cdp.on('Runtime.bindingCalled', (e) => { if (e.name === '__p9usable') order.push(null); });
  await cdp.send('Runtime.enable'); await cdp.send('Runtime.addBinding', { name: '__p9usable' }); await cdp.send('Page.enable');
  await cdp.send('Page.addScriptToEvaluateOnNewDocument', { source: `{ const mark = performance.mark.bind(performance);
    performance.mark = (name, o) => { const r = mark(name, o); if (name === ${JSON.stringify(USABLE)}) __p9usable(''); return r; }; }` });
  await cdp.send('Debugger.enable');
  const times = [];
  await page.goto(url); times.push(await usableAt());
  await page.waitForTimeout(1500); // the idle loads after the mark come in, to be listed as after
  await cdp.detach();
  const cut = order.indexOf(null);
  assert.ok(cut > 0, `the usable mark came ${cut < 0 ? 'never' : 'before any script'}: ${JSON.stringify(order)}`);
  const sizes = (list) => list.map((file) => ({ file, raw: readFileSync(path.join(distDir, '_astro', file)).length })).sort((a, b) => b.raw - a.raw);
  const startup = sizes([...new Set(order.slice(0, cut))]), raw = startup.reduce((n, f) => n + f.raw, 0);
  console.log('P9_NEXT_STARTUP ' + JSON.stringify({ raw, files: startup.length, after: [...new Set(order.slice(cut + 1))], scripts: startup }));
  assert.ok(raw <= BUDGET, `/next parsed ${raw} bytes of JS before it was usable, over the budget of ${BUDGET} by ${raw - BUDGET}. The budget only goes down: cut what grew, never raise BUDGET to pass.`);

  for (let i = 0; i < 4; i++) { await page.reload(); times.push(await usableAt()); } // warm: the browser's cache has the files
  const warm = [...times.slice(1)].sort((a, b) => a - b), median = warm[Math.floor(warm.length / 2)];
  console.log('P9_NEXT_AT ' + JSON.stringify({ first: times[0], warm: median, times }));
  if (process.env.P9_TIMED) assert.ok(median <= USABLE_BUDGET, `/next was usable at a warm median of ${median} ms from navigation start, over the budget of ${USABLE_BUDGET} ms: ${JSON.stringify(times)}`);
  assert.deepEqual(errors, []);
});
