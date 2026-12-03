// O335: a model streaming its thinking a token at a time (thousands of updates a minute) stored each token as its own
// event, so every window fell a page behind, jumped, and drew "Loading this chat…" again and again. The daemon now holds a
// run of text chunks up to 250 ms and stores it as one event; a window does not jump again while a shown chat still loads.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { _electron } from '@playwright/test';
import { daemon, http, authenticated, root } from './helpers.mjs';

const fake = path.join(root, 'test/fake-acp-agent.mjs');
const N = 5000;
const call = (instance, route, method = 'GET', body) => http({ socketPath: path.join(instance.state, 'daemon.sock'), route, method,
  headers: { ...authenticated(instance.credentials), ...(body === undefined ? {} : { 'content-type': 'application/json' }) },
  body: body === undefined ? undefined : JSON.stringify(body) }).then((result) => JSON.parse(result.text));
const until = async (check, what, ms = 60000) => {
  for (const end = Date.now() + ms; Date.now() < end; await new Promise((resolve) => setTimeout(resolve, 200))) if (await check()) return;
  assert.fail('timed out: ' + what);
};
const ledger = (instance) => new DatabaseSync(path.join(instance.directory, '.local', 'state', 'p9-foundation', 'p9.db'), { timeout: 5000 });
// The chat's stored events after its prompt, as [kind, text] (text only for chunks).
const stored = (db, id) => db.prepare('SELECT type, data FROM events WHERE conversation = ? ORDER BY cursor').all(id).map((row) => {
  const data = JSON.parse(row.data);
  return row.type === 'update' ? [data.sessionUpdate, data.content?.text ?? data.toolCallId] : [row.type];
});

test('O335: 5,000 one-token thought chunks are stored as a few events, read back whole, and no window shows Loading', { timeout: 240000 }, async (t) => {
  const instance = await daemon(t, undefined, false, async () => ({ args: ['--acp-override', fake] }));
  const profile = path.join(await mkdtemp(path.join(os.tmpdir(), 'p9-o335-')), 'profile');
  const env = { ...process.env }; delete env.ELECTRON_RUN_AS_NODE;
  const app = await _electron.launch({ args: [path.join(root, 'apps/desktop/start.cjs'), '--state', instance.state, '--user-data-dir=' + profile], env, chromiumSandbox: true, timeout: 20000 });
  const proc = app.process();
  t.after(async () => { await Promise.race([app.close(), new Promise((resolve) => setTimeout(resolve, 15000))]); proc.kill(); });
  const page = await app.firstWindow();
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.locator('#dataNote', { hasText: 'Chat live' }).waitFor({ timeout: 20000 });
  const id = (await call(instance, '/chat', 'POST', { provider: 'claude' })).conversation;
  await page.locator('#nav .row[data-chat="' + id + '"]').click();
  await page.locator('#chats .pane[data-id="' + id + '"] textarea').waitFor({ timeout: 15000 });
  // Every time the shown chat draws "Loading this chat…" from here on.
  await page.evaluate(() => {
    window.__loading = 0;
    let was = false;
    new MutationObserver(() => { const now = !!document.querySelector('#chats .welcome')?.textContent.includes('Loading this chat'); if (now && !was) window.__loading += 1; was = now; })
      .observe(document.querySelector('#chats'), { childList: true, subtree: true, characterData: true });
  });
  const db = ledger(instance);
  const before = db.prepare('SELECT COUNT(*) AS n FROM events WHERE conversation = ?').get(id).n;
  await call(instance, '/chat/' + id + '/prompt', 'POST', { text: 'flood ' + N });
  await until(() => stored(db, id).some(([kind]) => kind === 'turn-end'), 'the turn ends');
  const events = stored(db, id), thoughts = events.filter(([kind]) => kind === 'agent_thought_chunk');
  const want = Array.from({ length: N }, (_, i) => 't' + i + ' ').join('');
  console.log('O335 stored: ' + thoughts.length + ' thought events for ' + N + ' chunks; ' + (db.prepare('SELECT COUNT(*) AS n FROM events WHERE conversation = ?').get(id).n - before) + ' events in all');
  // The open chat draws to the end of the reply, the thinking included, without a reload or a chat switch.
  const pane = page.locator('#chats .pane[data-id="' + id + '"]');
  const drew = await pane.locator('.msg.agent', { hasText: 'flood done' }).waitFor({ timeout: 30000 }).then(() => true, () => false);
  console.log('O335 window: reply drawn ' + drew + ', "Loading this chat…" shown ' + await page.evaluate(() => window.__loading) + ' times');
  assert.ok(drew, 'the open chat draws the reply that follows the thinking');
  assert.equal(await page.evaluate(() => window.__loading), 0, 'the open chat never drew "Loading this chat…" while it streamed');
  assert.equal(thoughts.map(([, text]) => text).join(''), want, 'the stored thinking is every token, in order');
  assert.ok(thoughts.length <= 100, 'a few events, not one per token: ' + thoughts.length);
  assert.deepEqual(errors, []);
  db.close();
  console.log('PASS O335 flood');
});

test('O335: text chunks either side of a tool call stay on their side, each run one event', { timeout: 60000 }, async (t) => {
  const instance = await daemon(t, undefined, false, async () => ({ args: ['--acp-override', fake] }));
  const id = (await call(instance, '/chat', 'POST', { provider: 'claude' })).conversation;
  const db = ledger(instance);
  await call(instance, '/chat/' + id + '/prompt', 'POST', { text: 'chunks around tool' });
  await until(() => stored(db, id).some(([kind]) => kind === 'turn-end'), 'the turn ends');
  const runs = stored(db, id).filter(([kind]) => kind.startsWith('agent_') || kind === 'tool_call' || kind === 'turn-end');
  assert.deepEqual(runs, [['agent_thought_chunk', 'ab'], ['tool_call', 'between'], ['agent_thought_chunk', 'cd'], ['agent_message_chunk', 'ef'], ['agent_thought_chunk', 'g'], ['turn-end']]);
  db.close();
  console.log('PASS O335 order');
});
