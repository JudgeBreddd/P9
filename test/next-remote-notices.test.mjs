// /next tells a remote's update steps, its dropped connection and its missing setup in the bell, with the old screen's
// words (helpers.mjs serverUpdateNotice): a kept step waits in the bell, a too-old remote opens its steps at once, and a
// setup item is told once per command and stays dismissed across a reload. The unused-chats check's line is here too.
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { readFile, stat } from 'node:fs/promises';
import path from 'node:path';
import { chromium } from '@playwright/test';
import { LIST, MIME, distDir } from './next-live-shared.mjs';
import { serverUpdateNotice } from '../apps/web/src/helpers.mjs';

// A remote that did not start on the new version: went back, or could not, with both journal commands (the same hint
// install.sh prints, release-install.test.mjs).
test('the bell\'s words for a remote that did not start on its new version: went back, or could not and where to look', () => {
  const rolled = (rolledBack) => serverUpdateNotice({ phase: 'rolled-back', host: 'box', version: '0.1.9-beta.23', reason: 'start-failed', rolledBack }).a.txt;
  assert.equal(rolled(true), 'P9 on box did not start on 0.1.9-beta.23 and went back to its old copy (start-failed).');
  assert.match(rolled(false), /^P9 on box did not start on 0\.1\.9-beta\.23 and could not go back by itself \(start-failed\): see journalctl --user -u p9-foundation on the remote \(or journalctl _SYSTEMD_USER_UNIT=p9-foundation\.service/);
});

test('/next: remote update steps, a dropped connection and a missing setup item reach the bell; a dismissed setup item stays dismissed', { timeout: 60000 }, async (t) => {
  const server = http.createServer(async (req, res) => {
    let f = path.join(distDir, new URL(req.url, 'http://x').pathname);
    try { if ((await stat(f)).isDirectory()) f = path.join(f, 'index.html'); res.writeHead(200, { 'Content-Type': MIME[path.extname(f)] || 'application/octet-stream' }); res.end(await readFile(f)); } catch { res.writeHead(404); res.end(); }
  });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  t.after(() => server.close());
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  const errors = []; page.on('pageerror', e => errors.push(e.message)); page.on('console', m => m.type() === 'error' && errors.push('console: ' + m.text()));
  await page.addInitScript((LIST) => {
    window.p9 = {
      chat: async (action, body) => action === 'list' ? { status: 200, body: { conversations: LIST, lists: {} } } : action === 'events' && body.only?.length === 0 ? { status: 200, body: { events: [], cursor: 9 } } : new Promise(() => {}),
      onServerUpdate: fn => { window.__update = fn; },
      // The last event, as main keeps it for a window that loads after it.
      serverUpdate: async () => ({ phase: 'app-older', host: 'newbox', server: '0.3.0', app: '0.2.0' }),
    };
  }, LIST);
  const url = `http://127.0.0.1:${server.address().port}/next/`;
  await page.goto(url);
  await page.waitForFunction(() => typeof window.__update === 'function', null, { timeout: 15000 });
  const send = u => page.evaluate(u => window.__update(u), u);
  const bell = page.locator('[data-slot="bell"]');
  const rows = async () => { await bell.click(); const c = page.locator('[data-slot="notification-center"]'); await c.waitFor(); const r = await c.locator('[data-slot="center-notice"]').allInnerTexts(); await page.keyboard.press('Escape'); await c.waitFor({ state: 'detached' }); return r; };

  // The last event, read on load: a server newer than this app waits in the bell.
  assert.ok((await rows()).some(x => x.includes('The remote runs P9 0.3.0; this app is 0.2.0.')), 'the last event is read on load');

  // A step on the way only shows; the end and a dropped connection wait in the bell.
  await send({ phase: 'building', host: 'buildbox', version: '0.2.0' });
  await send({ phase: 'done', host: 'buildbox', version: '0.2.0' });
  await send({ phase: 'dropped', host: 'buildbox' });
  let r = await rows();
  assert.ok(r.some(x => x.includes('P9 on buildbox is now 0.2.0.')), JSON.stringify(r));
  assert.ok(r.some(x => x.includes('Lost the connection to buildbox for 30 seconds.')), JSON.stringify(r));
  assert.ok(!r.some(x => x.includes('is building')), 'a step on the way is not kept: ' + JSON.stringify(r));

  // A remote too old to update itself: its steps open at once, and Dismiss there takes its row away.
  await send({ phase: 'too-old', host: 'oldbox', server: '0.1.5', fix: 'the folder P9 was cloned into' });
  const win = page.locator('[data-slot="alert-window"]');
  await win.waitFor({ timeout: 5000 });
  assert.deepEqual(await win.locator('[data-slot="alert-steps"] li').allInnerTexts(), ['git pull', 'pnpm install --frozen-lockfile', 'pnpm build', 'bash scripts/install.sh', 'systemctl --user restart p9-foundation']);
  assert.ok((await win.innerText()).includes('Where to start: the folder P9 was cloned into'));
  await win.evaluate(el => Promise.all(el.getAnimations({ subtree: true }).map(a => a.finished)));
  if (!process.env.GITHUB_ACTIONS) console.log('P9_SHOT next-remote-too-old ' + (await page.screenshot()).toString('base64'));
  await win.getByRole('button', { name: 'Dismiss' }).click();
  await win.waitFor({ state: 'detached' });
  assert.ok(!(await rows()).some(x => x.includes('oldbox')), 'dismissed in its window, gone from the bell');

  // A missing setup item: its own notice, told once for the same command, with its why and command in the window.
  const missing = [{ id: 'sandbox', why: 'Electron windows need it.', command: 'sudo tee /etc/apparmor.d/p9' }];
  for (const phase of ['waiting-turns', 'restarting', 'done']) await send({ phase, host: 'buildbox', version: '0.2.0', missing });
  r = await rows();
  assert.equal(r.filter(x => x.includes('Optional setup on the remote: 1 item')).length, 1, JSON.stringify(r));
  await bell.click();
  await page.locator('[data-slot="center-notice-open"]', { hasText: 'Optional setup' }).click();
  const setup = win.locator('[data-slot="alert-setup"]');
  await setup.waitFor({ timeout: 5000 });
  const text = await setup.innerText();
  for (const want of ['Window sandbox rule', 'Electron windows need it.', 'Nothing is broken on this connection without it.', 'sudo tee /etc/apparmor.d/p9', 'on buildbox']) assert.ok(text.includes(want), want + ' in: ' + text);
  if (!process.env.GITHUB_ACTIONS) console.log('P9_SHOT next-remote-setup ' + (await page.screenshot()).toString('base64'));

  // Kept across a reload (the record), then dismissed: gone, and the same command after a reload tells nothing.
  await page.keyboard.press('Escape');
  await page.reload();
  await page.waitForFunction(() => typeof window.__update === 'function', null, { timeout: 15000 });
  assert.equal((await rows()).filter(x => x.includes('Optional setup')).length, 1, 'drawn again from the record after a reload');
  await bell.click();
  await page.locator('[data-slot="center-notice"]', { hasText: 'Optional setup' }).getByRole('button', { name: 'Dismiss' }).click();
  await page.keyboard.press('Escape');
  await page.reload();
  await page.waitForFunction(() => typeof window.__update === 'function', null, { timeout: 15000 });
  await send({ phase: 'done', host: 'buildbox', version: '0.2.1', missing });
  assert.equal((await rows()).filter(x => x.includes('Optional setup')).length, 0, 'dismissed stays dismissed for the same command');
  await send({ phase: 'done', host: 'buildbox', version: '0.2.2', missing: [{ ...missing[0], command: 'sudo new-command' }] });
  assert.equal((await rows()).filter(x => x.includes('Optional setup')).length, 1, 'a new command tells again');
  assert.deepEqual(errors, []);
});

// The unused-chats check (controller.mjs autoArchived on the old screen): one quiet line in the bell per check, never a
// toast, from the daemon's read on load and from live 'archived' events; each chat counted once, a closed line stays
// closed while its check's events come in, and a reload says no check again.
test('/next: the unused-chats check is one quiet line per check in the bell, closed stays closed, and a reload says it once', { timeout: 60000 }, async (t) => {
  const server = http.createServer(async (req, res) => {
    let f = path.join(distDir, new URL(req.url, 'http://x').pathname);
    try { if ((await stat(f)).isDirectory()) f = path.join(f, 'index.html'); res.writeHead(200, { 'Content-Type': MIME[path.extname(f)] || 'application/octet-stream' }); res.end(await readFile(f)); } catch { res.writeHead(404); res.end(); }
  });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  t.after(() => server.close());
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  const errors = []; page.on('pageerror', e => errors.push(e.message)); page.on('console', m => m.type() === 'error' && errors.push('console: ' + m.text()));
  await page.addInitScript((LIST) => {
    // Live events are handed out by the test (window.__push); the read on load answers one earlier check with a count only.
    const q = []; let cursor = 9;
    window.__push = (...evs) => q.push(...evs.map(e => ({ cursor: ++cursor, at: Date.now(), type: 'archived', ...e })));
    window.__reads = 0; window.__at = +(localStorage.testAt ||= Date.now() - 6e4); // the same checks after a reload
    window.p9 = {
      chat: async (action, body) => action === 'list' ? { status: 200, body: { conversations: LIST, lists: {} } }
        : action === 'events' && body.only?.length === 0 ? { status: 200, body: { events: [], cursor } }
        : action === 'events' && !body.only ? new Promise(r => setTimeout(() => r({ status: 200, body: { events: q.splice(0), cursor } }), 150))
        : action === 'autoArchive' ? (window.__reads++, Object.keys(body).length && (window.__wrote = body), { status: 200, body: { checks: [{ hours: 720, at: window.__at - 6e5, count: 3 }] } })
        : new Promise(() => {}),
    };
  }, LIST);
  await page.goto(`http://127.0.0.1:${server.address().port}/next/`);
  const bell = page.locator('[data-slot="bell"]');
  const rows = async () => { await bell.click(); const c = page.locator('[data-slot="notification-center"]'); await c.waitFor(); const r = await c.locator('[data-slot="center-notice"]').allInnerTexts(); await page.keyboard.press('Escape'); return r.filter(x => x.includes('Archived')); };
  const toasts = () => page.locator('[data-slot="toast"]', { hasText: 'Archived' }).count();
  await page.waitForFunction(() => window.__reads > 0, null, { timeout: 15000 });
  let r = [];
  for (let i = 0; i < 20 && !r.length; i++) { r = await rows(); if (!r.length) await page.waitForTimeout(250); }
  assert.equal(await page.evaluate(() => window.__wrote), undefined, 'a read with an empty body, which the bridge sends as GET, never a save');
  assert.equal(r.length, 1, JSON.stringify(r));
  assert.ok(r[0].includes('Archived 3 chats unused for 30 days. Nothing was deleted: the Archived page brings them back.'), r[0]);

  // A live check: its chats each counted once (one chat's event twice), one line, no toast.
  const ids = LIST.map(c => c.id);
  await page.evaluate(([a, b]) => window.__push(
    { conversation: a, data: { archived: true, auto: { hours: 48, at: window.__at } } },
    { conversation: b, data: { archived: true, auto: { hours: 48, at: window.__at } } },
    { conversation: b, data: { archived: true, auto: { hours: 48, at: window.__at } } },
    { conversation: a, data: { archived: true } }), ids);
  for (let i = 0; i < 20 && !(r = await rows()).some(x => x.includes('48 hours')); i++) await page.waitForTimeout(250);
  assert.equal(r.filter(x => x.includes('Archived 2 chats unused for 48 hours.')).length, 1, JSON.stringify(r));
  assert.equal(await toasts(), 0, 'never a toast');
  if (!process.env.GITHUB_ACTIONS) { await bell.click(); const c = page.locator('[data-slot="notification-center"]'); await c.waitFor(); await c.evaluate(el => Promise.all(el.getAnimations({ subtree: true }).map(a => a.finished))); console.log('P9_SHOT next-auto-archived ' + (await page.screenshot()).toString('base64')); await page.keyboard.press('Escape'); }

  // Closed, it stays closed while its check's last events come in.
  await bell.click();
  await page.locator('[data-slot="center-notice"]', { hasText: '48 hours' }).getByRole('button', { name: 'Dismiss' }).click();
  await page.keyboard.press('Escape');
  await page.evaluate(([, , c]) => window.__push({ conversation: c, data: { archived: true, auto: { hours: 48, at: window.__at } } }), ids);
  await page.waitForTimeout(600);
  r = await rows();
  assert.deepEqual(r.filter(x => x.includes('48 hours')), [], 'closed stays closed');

  // A reload says neither check again (both are kept as said on this machine).
  await page.reload();
  await page.waitForFunction(() => window.__reads > 0, null, { timeout: 15000 });
  await page.waitForTimeout(800);
  assert.deepEqual(await rows(), [], 'said once');
  assert.deepEqual(errors, []);
});
