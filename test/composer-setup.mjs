// The composer tests' shared fixture: a daemon with the fake agent, one chat answered "hello" once, and a real
// Electron window on it, plus the HTTP and event-reading helpers both composer files use.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { _electron } from '@playwright/test';
import { daemon, http, authenticated, root, watchStartup, waitStartup, versionSeen } from './helpers.mjs';

export const fake = path.join(root, 'test/fake-acp-agent.mjs');
export const call = (instance, route, method = 'GET', body) => http({ socketPath: path.join(instance.state, 'daemon.sock'), route, method,
  headers: { ...authenticated(instance.credentials), ...(body === undefined ? {} : { 'content-type': 'application/json' }) },
  body: body === undefined ? undefined : JSON.stringify(body) }).then((result) => ({ status: result.status, ...JSON.parse(result.text) }));
export const events = async (instance, id) => {
  const all = [];
  for (let after = 0, page; (page = await call(instance, '/chat/events?after=' + after + '&only=' + id)).events.length; after = page.cursor) all.push(...page.events);
  return all;
};
export const said = async (instance, id, type) => (await events(instance, id)).filter((e) => e.type === type);
export const until = async (check, what, ms = 15000) => {
  for (const end = Date.now() + ms; Date.now() < end; await new Promise((resolve) => setTimeout(resolve, 200))) if (await check()) return;
  assert.fail('timed out: ' + what);
};

// One chat with the given agent, answered "hello" once, and a /next window on it (/next opens the newest chat by itself).
export async function setupNext(t, name, { provider = 'claude', files = [] } = {}) {
  const instance = await daemon(t, undefined, false, async () => ({ args: ['--acp-override', fake] }));
  for (const file of files) await writeFile(path.join(instance.workspace, file), '');
  const profile = path.join(await mkdtemp(path.join(os.tmpdir(), 'p9-' + name + '-')), 'profile');
  await mkdir(profile, { recursive: true }); await versionSeen(profile);
  const env = { ...process.env, P9_NEXT: '1' }; delete env.ELECTRON_RUN_AS_NODE;
  const id = (await call(instance, '/chat', 'POST', { provider })).conversation;
  await call(instance, '/chat/' + id + '/prompt', 'POST', { text: 'hello' });
  const agentSaid = async (text) => (await said(instance, id, 'update')).some((e) => e.data.content?.text?.includes(text)); // a run of chunks is stored as one event
  await until(() => agentSaid('echo:hello'), 'hello answered');
  const app = await _electron.launch({ args: [path.join(root, 'apps/desktop/start.cjs'), '--state', instance.state, '--user-data-dir=' + profile], env, chromiumSandbox: true, timeout: 20000 });
  const proc = app.process();
  t.after(async () => { await Promise.race([app.close(), new Promise((resolve) => setTimeout(resolve, 15000))]); proc.kill(); });
  const page = await app.firstWindow();
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.getByText('echo:hello', { exact: true }).first().waitFor({ timeout: 30000 });
  const box = page.getByRole('textbox', { name: 'Message composer' });
  const type = async (text) => { await box.click(); await page.keyboard.type(text); };
  const send = async (text) => { await type(text); await page.keyboard.press('Enter'); };
  return { app, instance, id, page, box, type, send, agentSaid, errors };
}

// One chat with the given agent, answered "hello" once, and a window on it.
// settings: the window's p9-settings.json, written before it starts (focus.chat false opens a chat as a dialog).
export async function setup(t, name, { provider = 'claude', files = [], env: extra = {}, settings } = {}) {
  const instance = await daemon(t, undefined, false, async () => ({ args: ['--acp-override', fake] }));
  for (const file of files) await writeFile(path.join(instance.workspace, file), '');
  const profile = path.join(await mkdtemp(path.join(os.tmpdir(), 'p9-' + name + '-')), 'profile');
  if (settings) { await mkdir(profile, { recursive: true }); await writeFile(path.join(profile, 'p9-settings.json'), JSON.stringify(settings)); await versionSeen(profile); }
  const env = { ...process.env, ...extra }; delete env.ELECTRON_RUN_AS_NODE;
  const id = (await call(instance, '/chat', 'POST', { provider })).conversation;
  await call(instance, '/chat/' + id + '/prompt', 'POST', { text: 'hello' });
  const agentSaid = async (text) => (await said(instance, id, 'update')).some((e) => e.data.content?.text?.includes(text)); // a run of chunks is stored as one event
  await until(() => agentSaid('echo:hello'), 'hello answered');
  const app = await _electron.launch({ args: [path.join(root, 'apps/desktop/start.cjs'), '--state', instance.state, '--user-data-dir=' + profile], env, chromiumSandbox: true, timeout: 20000 });
  const proc = app.process();
  t.after(async () => { await Promise.race([app.close(), new Promise((resolve) => setTimeout(resolve, 15000))]); proc.kill(); });
  const page = await app.firstWindow(), watch = watchStartup(page);
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  page.on('console', (message) => message.type() === 'error' && errors.push(message.text()));
  // With Chat Focus off the sidebar is its strip, one button per chat, and a chat opens as a dialog.
  if (settings?.focus?.chat === false) await page.locator('#nav [data-chat="' + id + '"]').first().click({ timeout: 15000 });
  else { await waitStartup(page, watch, page.locator('#navList .rowwrap[data-live] .row[data-chat="' + id + '"]'), { what: name + ' row live', chat: id, timeout: 15000 }); await page.locator('#nav .row[data-chat="' + id + '"]').click(); }
  const pane = page.locator((settings?.focus?.chat === false ? 'dialog[open] ' : '') + '.pane[data-id="' + id + '"]');
  const type = async (text) => { await pane.locator('.composer textarea').click(); await page.keyboard.type(text); };
  const send = async (text) => { await type(text); await page.keyboard.press('Enter'); };
  return { app, instance, id, page, pane, type, send, agentSaid, errors };
}

export const users = async (instance, id) => (await said(instance, id, 'user')).map((e) => e.data.text);
export const height = (l) => l.evaluate((n) => n.getBoundingClientRect().height);
