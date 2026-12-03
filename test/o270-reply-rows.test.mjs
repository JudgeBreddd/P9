// O270: a background Agent's command rows (tool calls marked with the parentToolUseId that started them) can land between
// the pieces of one reply. They cut the reply in two, so a fenced artifact lost its closing fence and its HTML printed as
// text. The pieces of one message (messageId) now stay one reply, with the other agent's rows after it. A new message,
// or the reply's own row, still starts a new block. The test writes the events into the ledger itself, a few per poll,
// as chat-finished-held.test.mjs does, then reloads so the same turn is checked from history too.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { _electron } from '@playwright/test';
import { daemon, http, authenticated, root } from './helpers.mjs';

const call = (instance, route, method = 'GET', body) => http({ socketPath: path.join(instance.state, 'daemon.sock'), route, method,
  headers: { ...authenticated(instance.credentials), ...(body === undefined ? {} : { 'content-type': 'application/json' }) },
  body: body === undefined ? undefined : JSON.stringify(body) }).then((result) => JSON.parse(result.text));

// The daemon's events as chat.mjs writes them from the adapter.
const say = (text, messageId) => ['update', { sessionUpdate: 'agent_message_chunk', messageId, content: { type: 'text', text } }];
const row = (toolCallId, title, sub) => ['update', { sessionUpdate: 'tool_call', toolCallId, title, kind: 'execute', status: 'pending', ...(sub && { _meta: { claudeCode: { toolName: 'Bash', parentToolUseId: 'toolu_helper' } } }) }];
const done = (toolCallId) => ['update', { sessionUpdate: 'tool_call_update', toolCallId, status: 'completed' }];

test('O270: another agent\'s rows inside one reply leave its fenced artifact whole, live and from history', { timeout: 180000 }, async (t) => {
  const instance = await daemon(t, undefined, false, async () => ({ args: ['--acp-override', path.join(root, 'test/fake-acp-agent.mjs')] }));
  const profile = path.join(await mkdtemp(path.join(os.tmpdir(), 'p9-o270-')), 'profile');
  const env = { ...process.env }; delete env.ELECTRON_RUN_AS_NODE;
  const app = await _electron.launch({ args: [path.join(root, 'apps/desktop/start.cjs'), '--state', instance.state, '--user-data-dir=' + profile], env, chromiumSandbox: true, timeout: 20000 });
  const proc = app.process();
  t.after(async () => { await Promise.race([app.close(), new Promise((resolve) => setTimeout(resolve, 15000))]); proc.kill(); });
  const page = await app.firstWindow();
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.locator('#dataNote', { hasText: 'Chat live' }).waitFor({ timeout: 20000 });
  const id = (await call(instance, '/chat', 'POST', { provider: 'claude' })).conversation;
  const waker = (await call(instance, '/chat', 'POST', { provider: 'claude' })).conversation;
  await page.locator('#nav .row[data-chat="' + id + '"]').click();
  const pane = page.locator('#chats .pane[data-id="' + id + '"]');
  await pane.waitFor({ timeout: 15000 });
  const db = new DatabaseSync(path.join(instance.directory, '.local', 'state', 'p9-foundation', 'p9.db'), { timeout: 5000 });
  t.after(() => db.close());
  const add = db.prepare('INSERT INTO events (conversation, type, data, at) VALUES (?, ?, ?, ?)');
  let wakes = 0;
  const poll = async (drawn, ...events) => {
    db.exec('BEGIN');
    for (const [type, data] of events) add.run(id, type, JSON.stringify(data), Date.now());
    db.exec('COMMIT');
    await call(instance, '/chat/' + waker + '/rename', 'POST', { title: 'wake ' + ++wakes });
    await pane.locator(drawn).first().waitFor({ timeout: 20000 });
  };
  // One reply streams a fenced html artifact in pieces; the other agent's rows come between them, cutting a tag in two.
  await poll('text=Phase checklist', ['user', { text: 'post the checklist' }],
    say('Here is the checklist.\n```html artifact pinned Phase checklist\n<!doctype html><details class=x><summ', 'msg_a'), row('sub-1', 'cd /work/one && make', true));
  await poll('details.tool >> text=cd /work/two', say('ary><span>One</span></summary><div class=body>done</div></details>\n<details class=x><summary', 'msg_a'),
    done('sub-1'), row('sub-2', 'cd /work/two && make', true), done('sub-2'));
  await poll('text=That is the list.', say('><span>Two</span></summary></details>\n```\nThat is the list.', 'msg_a'));
  // A new message after the other agent's row is a new reply; the reply's own row splits it as before.
  await poll('text=Own row after.', row('sub-3', 'cd /work/three && make', true), say('A new message.', 'msg_b'),
    row('own-1', 'git status', false), say('Own row after.', 'msg_b'), ['turn-end', { stopReason: 'end_turn' }]);

  const check = async (where) => {
    await pane.locator('.msg.agent', { hasText: 'Own row after.' }).waitFor({ timeout: 20000 });
    const replies = await pane.locator('.hist .msg.agent').evaluateAll((els) => els.map((el) => el.innerText));
    assert.equal(replies.filter((r) => r.includes('<details') || r.includes('<span>') || r.includes('```')).length, 0, where + ': no reply shows the artifact\'s HTML as text: ' + JSON.stringify(replies));
    assert.equal(await pane.locator('.hist [data-artifact]').count(), 1, where + ': the artifact is one chip');
    assert.equal(replies.length, 3, where + ': three replies (the artifact reply, the new message, its piece after its own row): ' + JSON.stringify(replies));
    assert.ok(replies[0].includes('Here is the checklist.') && replies[0].includes('That is the list.'), where + ': the artifact reply is one block');
    // The other agent's rows sit after the reply they came inside, the own row between the two pieces of msg_b.
    const order = await pane.locator('.hist .msg.agent, .hist details.tool').evaluateAll((els) => els.map((el) => el.matches('.msg.agent') ? 'reply' : el.querySelector('.ttl').textContent));
    assert.deepEqual(order, ['reply', 'cd /work/one && make', 'cd /work/two && make', 'cd /work/three && make', 'reply', 'git status', 'reply'], where + ': rows in order');
  };
  await check('live');
  await page.reload();
  await page.locator('#nav .row[data-chat="' + id + '"]').click();
  await check('history');
  assert.deepEqual(errors, []);
  console.log('PASS O270: one artifact chip, no raw HTML, 3 replies, rows after the reply (live and from history)');
});

// The pane as a PNG in the log, so the stamped rows can be looked at beside the assertions.
const shot = async (target, name) => { const png = await target.screenshot({ type: 'png' }); if (!process.env.GITHUB_ACTIONS) console.log('P9_SHOT ' + name + ' ' + png.toString('base64')); };

test('every message shows its time: exact labels live and on replay, worker reports, chunk merge, and midnight rollover', { timeout: 180000 }, async (t) => {
  const instance = await daemon(t, undefined, false, async () => ({ args: ['--acp-override', path.join(root, 'test/fake-acp-agent.mjs')] }));
  const profile = path.join(await mkdtemp(path.join(os.tmpdir(), 'p9-rows-')), 'profile');
  const env = { ...process.env }; delete env.ELECTRON_RUN_AS_NODE;
  const app = await _electron.launch({ args: [path.join(root, 'apps/desktop/start.cjs'), '--state', instance.state, '--user-data-dir=' + profile], env, chromiumSandbox: true, timeout: 20000 });
  const proc = app.process();
  t.after(async () => { await Promise.race([app.close(), new Promise((resolve) => setTimeout(resolve, 15000))]); proc.kill(); });
  const page = await app.firstWindow();
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));

  const frozenNow = new Date(2026, 11, 2, 23, 59, 50).getTime();
  const afterMidnight = new Date(2026, 11, 3, 0, 0, 10).getTime();
  const yesterday = new Date(2026, 11, 1, 14, 5, 12).getTime();
  const reportAt = new Date(2026, 11, 1, 15, 20, 30).getTime();
  const toolAt = new Date(2026, 11, 2, 23, 57, 40).getTime();
  const chunk1At = new Date(2026, 11, 2, 23, 58, 5).getTime();
  const chunk2At = new Date(2026, 11, 2, 23, 59, 10).getTime();

  // Freeze Date.now() / new Date() (0 args) to a fixed pre-midnight instant and capture the 15 s tick for midnight testing.
  await page.addInitScript((startMs) => {
    const RealDate = Date;
    window.__now = startMs;
    window.__ticks = [];
    const realSetInterval = window.setInterval.bind(window);
    window.setInterval = (fn, ms, ...rest) => {
      if (ms === 15000) window.__ticks.push(fn);
      return realSetInterval(fn, ms, ...rest);
    };
    class FakeDate extends RealDate {
      constructor(...args) { super(...(args.length === 0 ? [window.__now] : args)); }
      static now() { return window.__now; }
    }
    window.Date = FakeDate;
  }, frozenNow);
  await page.reload();
  await page.locator('#dataNote', { hasText: 'Chat live' }).waitFor({ timeout: 20000 });

  const id = (await call(instance, '/chat', 'POST', { provider: 'claude' })).conversation;
  const waker = (await call(instance, '/chat', 'POST', { provider: 'claude' })).conversation;
  await page.locator('#nav .row[data-chat="' + id + '"]').click();
  const pane = page.locator('#chats .pane[data-id="' + id + '"]');
  await pane.waitFor({ timeout: 15000 });

  const db = new DatabaseSync(path.join(instance.directory, '.local', 'state', 'p9-foundation', 'p9.db'), { timeout: 5000 });
  t.after(() => db.close());
  const add = db.prepare('INSERT INTO events (conversation, type, data, at) VALUES (?, ?, ?, ?)');
  db.exec('BEGIN');
  add.run(id, 'user', JSON.stringify({ text: 'What happened yesterday?' }), yesterday);
  add.run(id, 'update', JSON.stringify({ sessionUpdate: 'agent_message_chunk', messageId: 'old', content: { type: 'text', text: 'The reply from the day before.' } }), yesterday);
  add.run(id, 'turn-end', JSON.stringify({ stopReason: 'end_turn' }), yesterday);
  add.run(id, 'card', JSON.stringify({ id: 'ready-11111111-1111-4111-8111-111111111111', kind: 'markdown', text: 'Worker summary body.' }), reportAt);
  add.run(id, 'unpin', JSON.stringify({ id: 'ready-11111111-1111-4111-8111-111111111111' }), reportAt + 1000);
  add.run(id, 'update', JSON.stringify({ sessionUpdate: 'tool_call', toolCallId: 'clock', title: 'check the clock', kind: 'execute', status: 'pending' }), toolAt);
  add.run(id, 'update', JSON.stringify({ sessionUpdate: 'tool_call_update', toolCallId: 'clock', status: 'completed' }), toolAt + 1000);
  add.run(id, 'update', JSON.stringify({ sessionUpdate: 'agent_message_chunk', messageId: 'now', content: { type: 'text', text: 'The reply ' } }), chunk1At);
  add.run(id, 'update', JSON.stringify({ sessionUpdate: 'agent_message_chunk', messageId: 'now', content: { type: 'text', text: 'from today.' } }), chunk2At);
  add.run(id, 'turn-end', JSON.stringify({ stopReason: 'end_turn' }), chunk2At);
  db.exec('COMMIT');
  await call(instance, '/chat/' + waker + '/rename', 'POST', { title: 'wake' });
  await pane.locator('.msg.agent', { hasText: 'The reply from today.' }).waitFor({ timeout: 20000 });

  const expected = (nowMs) => page.evaluate(([stamps, now]) => {
    const fd = new Intl.DateTimeFormat([], { month: 'short', day: 'numeric' });
    const ff = new Intl.DateTimeFormat([], { year: 'numeric', month: 'short', day: 'numeric' });
    const todayStr = new Date(now).toDateString();
    return stamps.map((at) => {
      const d = new Date(at);
      const t = d.toTimeString().slice(0, 5);
      return [d.toDateString() === todayStr ? t : fd.format(d) + ' ' + t, ff.format(d) + ' ' + d.toTimeString().slice(0, 8)];
    });
  }, [[yesterday, yesterday, reportAt, toolAt, chunk1At], nowMs]);

  const readShown = () => pane.locator('[data-time]').evaluateAll((nodes) => nodes.map((n) => [n.textContent, n.getAttribute('title')]));

  // Live path: user, old reply, transcript worker report, tool row, and multi-chunk reply (keeping first chunk's time).
  const wantBefore = await expected(frozenNow);
  assert.deepEqual(await readShown(), wantBefore, 'live path matches exact labels and full hover titles');
  await shot(pane, 'o333-every-message-time');

  // Replay path: reload the window, re-open the chat, and assert the exact same labels and titles.
  await page.reload();
  await page.locator('#dataNote', { hasText: 'Chat live' }).waitFor({ timeout: 20000 });
  await page.locator('#nav .row[data-chat="' + id + '"]').click();
  await pane.locator('.msg.agent', { hasText: 'The reply from today.' }).waitFor({ timeout: 20000 });
  assert.deepEqual(await readShown(), wantBefore, 'replay path matches exact labels and full hover titles');

  // Midnight rollover: advance the renderer clock past local midnight with no new chat events and run the 15 s tick.
  await page.evaluate((nextMs) => { window.__now = nextMs; for (const fn of window.__ticks) fn(); }, afterMidnight);
  const wantAfter = await expected(afterMidnight);
  assert.deepEqual(await readShown(), wantAfter, 'midnight tick adds the date to previously today-only rows');

  assert.deepEqual(errors, []);
  console.log('PASS message times: live, replay, worker report, chunk merge, and midnight rollover');
});

test('sample chat rows carry raw timestamps with full date and time on hover', { timeout: 60000 }, async (t) => {
  const profile = path.join(await mkdtemp(path.join(os.tmpdir(), 'p9-sample-time-')), 'profile');
  const env = { ...process.env, P9_SAMPLE_DATA: '1' }; delete env.ELECTRON_RUN_AS_NODE;
  const app = await _electron.launch({ args: [path.join(root, 'apps/desktop/start.cjs'), '--state', path.join(profile, 'no-daemon'), '--user-data-dir=' + profile], env, chromiumSandbox: true, timeout: 20000 });
  const proc = app.process();
  t.after(async () => { await Promise.race([app.close(), new Promise((resolve) => setTimeout(resolve, 15000))]); proc.kill(); });
  const page = await app.firstWindow();
  await page.locator('#chats .pane .composer textarea').first().waitFor({ timeout: 20000 });
  const pane = page.locator('#chats .pane').first();
  // Seeded sample rows (user, tool, and agent reply) already show timestamps with full date and time on hover.
  const seededUserTitle = await pane.locator('.msg.user [data-time]').first().getAttribute('title');
  const seededToolTitle = await pane.locator('details.tool [data-time]').first().getAttribute('title');
  const seededReplyTitle = await pane.locator('.msg.agent [data-time]').first().getAttribute('title');
  assert.match(seededUserTitle ?? '', /\b\d{4}\b.*\d\d:\d\d:\d\d/, 'seeded sample user row has full date and time: ' + seededUserTitle);
  assert.match(seededToolTitle ?? '', /\b\d{4}\b.*\d\d:\d\d:\d\d/, 'seeded sample tool row has full date and time: ' + seededToolTitle);
  assert.match(seededReplyTitle ?? '', /\b\d{4}\b.*\d\d:\d\d:\d\d/, 'seeded sample reply row has full date and time: ' + seededReplyTitle);
  await pane.locator('.composer textarea').fill('Check sample time');
  await pane.locator('[data-send]').click();
  // Simulated tool row appears immediately while thinking, then demo reply streams in.
  await pane.locator('details.tool', { hasText: 'Thinking about: Check sample time' }).locator('[data-time]').waitFor({ timeout: 10000 });
  const toolTitle = await pane.locator('details.tool', { hasText: 'Thinking about: Check sample time' }).locator('[data-time]').getAttribute('title');
  assert.match(toolTitle ?? '', /\b\d{4}\b.*\d\d:\d\d:\d\d/, 'sample tool row has full date and time in title: ' + toolTitle);
  await pane.locator('.msg.agent', { hasText: /check the record|first write/i }).waitFor({ timeout: 15000 });
  const userTitle = await pane.locator('.msg.user [data-time]').last().getAttribute('title');
  const replyTitle = await pane.locator('.msg.agent [data-time]').last().getAttribute('title');
  assert.match(userTitle ?? '', /\b\d{4}\b.*\d\d:\d\d:\d\d/, 'sample user bubble has full date and time in title: ' + userTitle);
  assert.match(replyTitle ?? '', /\b\d{4}\b.*\d\d:\d\d:\d\d/, 'sample reply has full date and time in title: ' + replyTitle);
});
