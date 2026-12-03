// O335: a model streaming its thinking a token at a time (thousands of updates a minute) stored each token as its own
// event, so every window fell a page behind, jumped, and drew "Loading this chat…" again and again. The daemon now holds a
// run of text chunks up to 250 ms and stores it as one event; a window does not jump again while a shown chat still loads.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { once } from 'node:events';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { _electron } from '@playwright/test';
import { daemon, http, authenticated, ledgerPath, root } from './helpers.mjs';

const fake = path.join(root, 'test/fake-acp-agent.mjs');
const N = 5000;
const call = (instance, route, method = 'GET', body) => http({ socketPath: instance.credentials.socketPath, route, method,
  headers: { ...authenticated(instance.credentials), ...(body === undefined ? {} : { 'content-type': 'application/json' }) },
  body: body === undefined ? undefined : JSON.stringify(body) }).then((result) => JSON.parse(result.text));
const until = async (check, what, ms = 60000) => {
  for (const end = Date.now() + ms; Date.now() < end; await new Promise((resolve) => setTimeout(resolve, 200))) if (await check()) return;
  assert.fail('timed out: ' + what);
};
const ledger = (t, instance) => { const db = new DatabaseSync(ledgerPath(instance), { timeout: 5000 }); t.after(() => db.close()); return db; };
// A desktop window on the daemon, closed and its profile removed when the test ends.
const desktop = async (t, instance) => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'p9-o335-'));
  const env = { ...process.env }; delete env.ELECTRON_RUN_AS_NODE;
  const app = await _electron.launch({ args: [path.join(root, 'apps/desktop/start.cjs'), '--state', instance.state, '--user-data-dir=' + path.join(dir, 'profile')], env, chromiumSandbox: true, timeout: 20000 });
  const proc = app.process();
  // Electron is closed and gone before its profile is removed: on Windows it holds the profile's files open until it exits.
  t.after(async () => {
    const exited = proc.exitCode !== null || proc.signalCode !== null ? null : once(proc, 'exit');
    await Promise.race([app.close(), new Promise((resolve) => setTimeout(resolve, 15000))]);
    proc.kill(); await exited;
    await rm(dir, { recursive: true, force: true, maxRetries: 5 });
  });
  const page = await app.firstWindow();
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.locator('#dataNote', { hasText: 'Chat live' }).waitFor({ timeout: 20000 });
  return { app, page, errors };
};
// The chat's stored events after its prompt, as [kind, text] (text only for chunks).
const stored = (db, id) => db.prepare('SELECT type, data FROM events WHERE conversation = ? ORDER BY cursor').all(id).map((row) => {
  const data = JSON.parse(row.data);
  return row.type === 'update' ? [data.sessionUpdate, data.content?.text ?? data.toolCallId] : [row.type];
});

test('O335: 5,000 one-token thought chunks are stored as a few events, read back whole, and no window shows Loading', { timeout: 240000 }, async (t) => {
  const instance = await daemon(t, undefined, false, async () => ({ args: ['--acp-override', fake] }));
  const { page, errors } = await desktop(t, instance);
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
  const db = ledger(t, instance);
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
  assert.equal(await pane.locator('details.thought p').evaluateAll((ps) => ps.map((p) => p.textContent).join('')), want, 'the drawn thinking is every token, in order');
  assert.ok(thoughts.length <= 100, 'a few events, not one per token: ' + thoughts.length);
  assert.deepEqual(errors, []);
  console.log('PASS O335 flood');
});

test('O335: text chunks either side of a tool call stay on their side, each run one event', { timeout: 60000 }, async (t) => {
  const instance = await daemon(t, undefined, false, async () => ({ args: ['--acp-override', fake] }));
  const id = (await call(instance, '/chat', 'POST', { provider: 'claude' })).conversation;
  const db = ledger(t, instance);
  await call(instance, '/chat/' + id + '/prompt', 'POST', { text: 'chunks around tool' });
  await until(() => stored(db, id).some(([kind]) => kind === 'turn-end'), 'the turn ends');
  const runs = stored(db, id).filter(([kind]) => kind.startsWith('agent_') || kind === 'tool_call' || kind === 'turn-end');
  assert.deepEqual(runs, [['agent_thought_chunk', 'ab'], ['tool_call', 'between'], ['agent_thought_chunk', 'cd'], ['agent_message_chunk', 'ef'], ['agent_thought_chunk', 'g'], ['turn-end']]);
  // A join never makes a "Warning: " start that no piece had, and no merged reply is longer than read_chat returns of one
  // event (20,000 characters). Compared as text and limits, not exact events, so a slow run (more, shorter runs) passes.
  const other = (await call(instance, '/chat', 'POST', { provider: 'claude' })).conversation;
  await call(instance, '/chat/' + other + '/prompt', 'POST', { text: 'split warning and long' });
  await until(() => stored(db, other).some(([kind]) => kind === 'turn-end'), 'the second turn ends');
  const said = stored(db, other).filter(([kind]) => kind === 'agent_message_chunk' || kind === 'tool_call').map(([kind, text]) => kind === 'tool_call' ? '|' : text);
  assert.equal(said.join(''), 'Warning: disk is low\n\nfine|' + 'a'.repeat(12000) + 'b'.repeat(12000), 'every piece stored, in order');
  assert.ok(said.every((text) => !text.startsWith('Warning: ')), 'a stored reply starts with "Warning: ": ' + JSON.stringify(said.map((text) => text.slice(0, 20))));
  assert.ok(said.every((text) => text.length <= 20000), 'a stored reply is over 20,000 characters: ' + said.map((text) => text.length));
  console.log('PASS O335 order');
});

// The O251 jump (a full page while live) turns every chat back into a stub and loads the shown one again. A second full
// page while that load is still in flight jumped again, which cancelled the load and started it over: a chat streaming fast
// enough kept every window on "Loading this chat…". The shown chat's history read and the window's live reads are held in
// the desktop's main process, so the window falls a page behind on cue, twice, while the first jump's load waits.
test('O335: a window that falls a page behind while a shown chat still loads from the last jump does not jump again', { timeout: 240000 }, async (t) => {
  const instance = await daemon(t, undefined, false, async () => ({ args: ['--acp-override', fake] }));
  const db = ledger(t, instance);
  const { app, page, errors } = await desktop(t, instance);
  const shown = (await call(instance, '/chat', 'POST', { provider: 'claude' })).conversation;
  await call(instance, '/chat/' + shown + '/prompt', 'POST', { text: 'mode' });
  await until(() => stored(db, shown).some(([kind]) => kind === 'turn-end'), 'the shown chat answers');
  const busy = (await call(instance, '/chat', 'POST', { provider: 'claude' })).conversation;
  await page.locator('#nav .row[data-chat="' + shown + '"]').click();
  const pane = page.locator('#chats .pane[data-id="' + shown + '"]');
  await pane.locator('.msg.agent', { hasText: 'mode:' }).waitFor({ timeout: 15000 });
  await app.evaluate(({ ipcMain }, id) => {
    const real = ipcMain._invokeHandlers.get('p9:chat'), hold = globalThis.o335 = { live: true, history: true, waiting: { live: [], history: [] }, held: 0, loads: 0 };
    const gate = (kind) => new Promise((resolve) => hold.waiting[kind].push(resolve));
    ipcMain.removeHandler('p9:chat');
    ipcMain.handle('p9:chat', async (event, action, payload) => {
      if (action === 'events' && payload?.only?.length === 1 && payload.only[0] === id && !payload.after) { hold.loads += 1; if (hold.history) await gate('history'); }
      else if (action === 'events' && payload?.wait && hold.live) { hold.held += 1; await gate('live'); }
      return real(event, action, payload);
    });
  }, shown);
  const read = () => app.evaluate(() => ({ held: globalThis.o335.held, loads: globalThis.o335.loads }));
  const release = (kind) => app.evaluate((_, k) => { for (const resolve of globalThis.o335.waiting[k].splice(0)) resolve(); }, kind);
  const behindBy = async (n, turns) => {
    await until(async () => (await read()).held >= n, 'a live read is held (' + n + ')', 20000);
    await call(instance, '/chat/' + busy + '/prompt', 'POST', { text: 'tool flood 600' });
    await until(() => stored(db, busy).filter(([kind]) => kind === 'turn-end').length >= turns, 'the busy chat\'s turn ends (' + turns + ')');
    await release('live'); // the next read takes the first 500 of them: a full page
  };
  await behindBy(1, 1);
  await until(async () => (await read()).loads >= 1, 'the jump loads the shown chat again', 20000);
  await behindBy(2, 2);
  await until(async () => (await read()).held >= 3, 'the window takes the second full page', 20000);
  const { loads } = await read();
  console.log('O335 jump guard: the shown chat\'s history was started ' + loads + ' time(s) over two full pages');
  await app.evaluate(() => { globalThis.o335.live = globalThis.o335.history = false; });
  await release('history'); await release('live');
  await pane.locator('.msg.agent', { hasText: 'mode:' }).waitFor({ timeout: 20000 });
  assert.equal(loads, 1, 'a second full page started the shown chat\'s load over (a second jump)');
  assert.equal(await page.locator('#chats .welcome', { hasText: 'Loading this chat' }).count(), 0, 'the shown chat is still on "Loading this chat…"');
  assert.deepEqual(errors, []);
  console.log('PASS O335 jump guard');
});

// #686 r2: the guard holds only while a drawn chat's history request is in flight. A tab hidden behind Mission does not
// hold catch-up back; the Dev side pane's chat does; and a retry in flight after a failed read is not cut short by a jump.
test('O335: catch-up waits only for a drawn chat\'s history request in flight (Mission, Dev side pane, a retry)', { timeout: 300000 }, async (t) => {
  const instance = await daemon(t, undefined, false, async () => ({ args: ['--acp-override', fake] }));
  const db = ledger(t, instance);
  const { app, page, errors } = await desktop(t, instance);
  const shown = (await call(instance, '/chat', 'POST', { provider: 'claude' })).conversation;
  await call(instance, '/chat/' + shown + '/prompt', 'POST', { text: 'mode' });
  await until(() => stored(db, shown).some(([kind]) => kind === 'turn-end'), 'the shown chat answers');
  const busy = (await call(instance, '/chat', 'POST', { provider: 'claude' })).conversation;
  await page.locator('#nav .row[data-chat="' + shown + '"]').click();
  await page.locator('#chats .pane[data-id="' + shown + '"] .msg.agent', { hasText: 'mode:' }).waitFor({ timeout: 15000 });
  // history: 'hold' holds the shown chat's reads, 'fail' answers the next one with an error and then holds.
  await app.evaluate(({ ipcMain }, id) => {
    const real = ipcMain._invokeHandlers.get('p9:chat'), hold = globalThis.o335 = { history: 'hold', live: true, waiting: { live: [], history: [] }, held: 0, loads: 0, jumps: 0 };
    const gate = (kind) => new Promise((resolve) => hold.waiting[kind].push(resolve));
    ipcMain.removeHandler('p9:chat');
    ipcMain.handle('p9:chat', async (event, action, payload) => {
      if (action === 'events' && payload?.only?.length === 0 && !payload.after) hold.jumps += 1;
      else if (action === 'events' && payload?.only?.length === 1 && payload.only[0] === id && !payload.after) {
        hold.loads += 1;
        if (hold.history === 'fail') { hold.history = 'hold'; return { status: 503, body: { error: 'o335-test' } }; }
        if (hold.history === 'hold') await gate('history');
      } else if (action === 'events' && payload?.wait && hold.live) { hold.held += 1; await gate('live'); }
      return real(event, action, payload);
    });
  }, shown);
  const read = () => app.evaluate(() => ({ held: globalThis.o335.held, loads: globalThis.o335.loads, jumps: globalThis.o335.jumps }));
  const release = (kind) => app.evaluate((_, k) => { for (const resolve of globalThis.o335.waiting[k].splice(0)) resolve(); }, kind);
  let turns = 0;
  // One full live page reaches the window; resolves once the window has taken it (its next live read is held).
  const fullPage = async () => {
    const { held } = await read();
    await call(instance, '/chat/' + busy + '/prompt', 'POST', { text: 'tool flood 600' });
    turns += 1;
    await until(() => stored(db, busy).filter(([kind]) => kind === 'turn-end').length >= turns, 'the busy chat\'s turn ends (' + turns + ')');
    await release('live');
    await until(async () => (await read()).held > held, 'the window takes the full page', 30000);
    await page.waitForTimeout(500); // a jump the page started has sent its first read
    return read();
  };
  const pass = async (where) => {
    await app.evaluate(() => { globalThis.o335.history = 'pass'; }); await release('history');
    await page.locator(where + ' .msg.agent', { hasText: 'mode:' }).waitFor({ timeout: 20000 });
    await app.evaluate(() => { globalThis.o335.history = 'hold'; });
  };
  await until(async () => (await read()).held >= 1, 'a live read is held', 20000);
  // Chat Focus: a full page jumps, and the tab's history read goes through.
  await fullPage();
  await pass('#chats');
  // (2) The next jump's read of the tab fails; its retry is held, and a full page meanwhile waits for it.
  const base = (await read()).loads;
  await app.evaluate(() => { globalThis.o335.history = 'fail'; });
  const jumped = await fullPage();
  await until(async () => (await read()).loads >= base + 2, 'the failed read is retried', 20000);
  const retrying = await read();
  const after = await fullPage();
  console.log('O335 r2 retry: jumps ' + retrying.jumps + ' -> ' + after.jumps + ', history reads ' + retrying.loads + ' -> ' + after.loads);
  await pass('#chats');
  // (3) Dev side pane: a jump makes its chat load again; while that read is held, the next full page waits.
  await page.click('[data-focus-btn="dev"]');
  if (await page.evaluate(() => window.__side.current()?.slot) !== 'dan-chat') await page.click('#sideToggle');
  await page.waitForFunction(() => window.__side.current()?.slot === 'dan-chat', null, { timeout: 5000 });
  const devJump = await fullPage();
  await until(async () => (await read()).loads > after.loads, 'the side pane loads its chat again', 20000);
  const side = await fullPage();
  console.log('O335 r2 side pane: jumps ' + devJump.jumps + ' -> ' + side.jumps);
  // (1) Mission, with that read still held: no chat is drawn, so the next full page jumps.
  await page.click('[data-focus-btn="mission"]');
  const mission = await fullPage();
  console.log('O335 r2 Mission: jumps ' + side.jumps + ' -> ' + mission.jumps);
  await app.evaluate(() => { globalThis.o335.live = false; globalThis.o335.history = 'pass'; });
  await release('history'); await release('live');
  await page.click('[data-focus-btn="chat"]');
  await page.locator('#chats .pane[data-id="' + shown + '"] .msg.agent', { hasText: 'mode:' }).waitFor({ timeout: 20000 });
  assert.equal(jumped.jumps, retrying.jumps, 'the page before the failed read did not jump');
  assert.deepEqual([after.jumps, after.loads], [retrying.jumps, retrying.loads], 'a full page cut short a history retry in flight');
  assert.equal(side.jumps, devJump.jumps, 'the Dev side pane\'s history read in flight did not hold catch-up back');
  assert.equal(mission.jumps, side.jumps + 1, 'in Mission a hidden tab\'s history read held catch-up back');
  assert.deepEqual(errors, []);
  console.log('PASS O335 r2 guard');
});
