import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { chromium } from '@playwright/test';
import { enrollDevice, passkeyDevice } from './helpers.mjs';

// A phone's /next, signed in with a passkey, at a phone's size; the dev space has no network, so it says online.
export async function phoneNext(t, server) {
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const device = await passkeyDevice(browser, server, 'next-' + Math.random().toString(36).slice(2, 7), { serviceWorkers: 'block' }); // so page.route sees every request
  const session = await enrollDevice(server, device);
  await device.context.addCookies([{ name: 'p9s', value: session.token, url: server.origin, httpOnly: true, secure: true, sameSite: 'Strict' }]);
  await device.context.addInitScript(() => { Object.defineProperty(navigator, 'onLine', { get: () => true, configurable: true }); });
  const { page } = device;
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(server.origin + '/next/');
  await page.evaluate((csrf) => sessionStorage.setItem('p9-csrf', csrf), session.csrf);
  await page.reload();
  return { page, session };
}

// A chat the daemon never ran: a finished turn (Send goes straight out), or one with no end yet (the phone reads it as running).
export const CHAT = '00000000-0000-4000-8000-0000000000c1';
export function seedChat(server, { running = false } = {}) {
  const db = new DatabaseSync(path.join(server.directory, '.local', 'state', 'p9-foundation', 'p9.db'), { timeout: 5000 });
  db.prepare('INSERT INTO conversations (id, provider, title, state, created) VALUES (?, ?, ?, ?, ?)').run(CHAT, 'claude', 'Draft chat', 'idle', Date.now());
  const event = db.prepare('INSERT INTO events (conversation, type, data, at) VALUES (?, ?, ?, ?)');
  event.run(CHAT, 'user', JSON.stringify({ text: 'hello' }), Date.now());
  if (!running) event.run(CHAT, 'turn-end', JSON.stringify({ stopReason: 'end_turn' }), Date.now());
  db.close();
}
