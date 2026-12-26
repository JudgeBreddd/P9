// Child chats on a linked machine (SECURITY.md § Child chats on a linked machine), with two real daemons on the stand-in
// agent: the round trip, and one test for each thing the link must never do.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createServer } from 'node:http';
import { randomUUID } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { chromium } from '@playwright/test';
import { startPeer, restartPeer, linkPeers } from './link-peers.mjs';
import { agent, connect, call, until, rows, events, pause } from './delegate-helpers.mjs';
import { ledgerPath, passkeyDevice, enrollDevice, stopChild } from './helpers.mjs';

const FAST = { agents: true };
async function pair(t, options = FAST) {
  const [a, b] = await Promise.all([startPeer(t, 'alpha', null, options), startPeer(t, 'bravo', null, options)]);
  // Unrestricted on both: starting a worker does not stop to ask. The names are the ones the link tells.
  for (const [peer, name] of [[a, 'Alpha'], [b, 'Bravo']]) {
    assert.equal((await peer.desk('/file-protection', 'POST', { on: false })).status, 200);
    assert.equal((await peer.desk('/machine', 'POST', { name })).status, 200);
  }
  const linked = await linkPeers(a, b);
  assert.equal(linked.status, 200, linked.text);
  return { a, b, idA: (await a.desk('/machine')).body.id, idB: (await b.desk('/machine')).body.id };
}
const linkOf = async (peer) => (await peer.desk('/machines/links')).body.links[0];
const level = (peer, id, to) => peer.desk(`/machines/links/${id}/level`, 'POST', { level: to });
const seen = async (peer, id) => JSON.stringify(await events(peer, id));
async function eventually(what, check, ms = 45_000) {
  const end = Date.now() + ms;
  for (;;) {
    const got = await check();
    if (got) return got;
    if (Date.now() > end) throw new Error('never: ' + what);
    await pause(250);
  }
}
// What alpha's daemon could send bravo's, with anything in it: a machine that does not follow the rules itself.
async function forged(a, b, body) {
  const db = new DatabaseSync(ledgerPath(a), { readOnly: true });
  const { token } = db.prepare("SELECT outbound_token AS token FROM machine_links WHERE state = 'active'").get();
  db.close();
  return (await b.remote('/machines/chats', { method: 'POST', omitOrigin: true, headers: { authorization: 'Bearer ' + token }, body })).body;
}
const times = (text, part) => text.split(part).length - 1;

test('a worker on a linked machine: started by name, read, messaged, and its end reaches its parent', async (t) => {
  const { a, b, idA } = await pair(t);
  const p = await agent(t, a);
  const made = await p.tool('open_chat', { machine: 'bravo', text: 'mcp', title: 'Far one', key: 'far' });
  assert.ok(made.chat && !made.error, JSON.stringify(made));
  assert.equal(made.machine, 'Bravo');
  assert.equal((await p.tool('open_chat', { machine: 'Bravo', text: 'again', key: 'far' })).chat, made.chat, 'the same key is the same worker');
  assert.equal((await rows(a)).length, 1, 'nothing was started on this machine');
  const row = (await rows(b)).find((c) => c.id === made.chat);
  assert.deepEqual(row.far, { machine: idA, chat: p.conversation });
  const end = await p.done(made.chat);
  assert.equal(end.ended, true); assert.equal(end.machine, 'Bravo');
  assert.match(JSON.stringify(await p.tool('read_chat', { chat: made.chat })), /mcp:/);
  const listed = (await p.tool('list_chats')).onMachines;
  assert.equal(listed.length, 1); assert.equal(listed[0].machine, 'Bravo'); assert.equal(listed[0].id, made.chat);
  assert.equal((await p.tool('list_chats', { machine: 'Bravo' })).chats.find((c) => c.id === made.chat).yours, true);

  const sent = await p.tool('send_chat', { chat: made.chat, text: 'hello there' });
  assert.ok(!sent.error, JSON.stringify(sent));
  await eventually('the end line in the parent', async () => /\(on Bravo\) ended its turn/.test(await seen(a, p.conversation)));
  assert.match(await seen(b, made.chat), /hello there/);

  // The worker writes to its parent by the parent's id.
  const w = await connect(t, b, made.chat);
  const up = await w.tool('send_chat', { chat: p.conversation, text: 'word from bravo' });
  assert.equal(up.machine, 'Alpha', JSON.stringify(up));
  await eventually('its message in the parent', async () => (await seen(a, p.conversation)).includes('word from bravo'));

  assert.equal((await p.tool('archive_chat', { chat: made.chat })).action, 'archived');
  assert.equal((await rows(b)).find((c) => c.id === made.chat).archived, true);
  assert.equal((await p.tool('list_chats')).onMachines, undefined);
});

test('the worker never runs in a wider mode than its parent', async (t) => {
  const { a, b } = await pair(t);
  const p = await agent(t, a);
  await call(a, `/chat/${p.conversation}/prompt`, 'POST', { text: 'mode', mode: 'Plan' });
  await until(a, (e) => e.conversation === p.conversation && e.data?.content?.text === 'mode:plan');
  assert.equal((await p.tool('open_chat', { machine: 'Bravo', text: 'mode', mode: 'Auto' })).error, 'mode-escalation');
  assert.equal((await rows(b)).length, 0);
  const made = await p.tool('open_chat', { machine: 'Bravo', text: 'mode' });
  assert.ok(made.chat && !made.error, JSON.stringify(made));
  await p.done(made.chat);
  assert.match(await seen(b, made.chat), /mode:plan/);
  // The user widens the worker by hand; a message from its Plan parent brings that turn down to Plan again.
  await call(b, `/chat/${made.chat}/prompt`, 'POST', { text: 'mode', mode: 'Auto' });
  await until(b, (e) => e.conversation === made.chat && e.data?.content?.text === 'mode:auto');
  await p.done(made.chat);
  const before = times(await seen(b, made.chat), 'mode:plan');
  const sent = await p.tool('send_chat', { chat: made.chat, text: 'mode' });
  assert.ok(!sent.error, JSON.stringify(sent));
  await p.done(made.chat);
  assert.ok(times(await seen(b, made.chat), 'mode:plan') > before, 'that turn ran in Plan');

  // Bravo holds the ceiling itself: a mode above it is refused whatever the other machine says it checked.
  const ask = { op: 'open', req: randomUUID(), parent: p.conversation, parentTitle: 'x', ceiling: 0, depth: 1, named: true, me: { provider: 'claude' }, args: { text: 'x', mode: 'Auto' } };
  const count = (await rows(b)).length;
  assert.equal((await forged(a, b, ask)).error, 'mode-escalation');
  assert.equal((await forged(a, b, { ...ask, req: randomUUID(), ceiling: undefined })).error, 'request-refused');
  assert.equal((await forged(a, b, { ...ask, req: randomUUID(), depth: 9 })).error, 'too-many-chats');
  assert.equal((await rows(b)).length, count);
});

test('levels: tasks reaches only its own workers, read starts nothing, full reaches any chat', async (t) => {
  const { a, b, idA, idB } = await pair(t);
  assert.equal((await linkOf(b)).level, 'tasks');
  const p = await agent(t, a), q = await agent(t, a);
  const other = (await call(b, '/chat', 'POST', { provider: 'claude' })).body.conversation;
  await call(b, `/chat/${other}/prompt`, 'POST', { text: 'the owner\'s own' });
  const at = { machine: 'Bravo', chat: other };
  for (const [tool, args] of [['send_chat', { text: 'x' }], ['stop_chat', { close: true }], ['archive_chat', {}]]) {
    const no = await p.tool(tool, { ...at, ...args });
    assert.equal(no.error, 'link-not-yours', tool); assert.match(no.detail, /Settings > Your machines/);
  }
  assert.match(JSON.stringify(await p.tool('read_chat', at)), /owner's own/);
  const made = await p.tool('open_chat', { machine: 'Bravo', text: 'hi' });
  await p.done(made.chat);
  assert.equal((await q.tool('send_chat', { chat: made.chat, text: 'x' })).error, 'chat-not-found', 'another chat\'s worker');
  assert.equal((await q.tool('send_chat', { machine: 'Bravo', chat: made.chat, text: 'x' })).error, 'link-not-yours');

  assert.equal((await level(b, idA, 'read')).status, 200);
  assert.equal((await linkOf(a)).level, 'tasks', 'the other way is its own setting');
  for (const [tool, args] of [['open_chat', { machine: 'Bravo', text: 'x' }], ['send_chat', { chat: made.chat, text: 'x' }], ['stop_chat', { chat: made.chat }]]) assert.equal((await p.tool(tool, args)).error, 'link-read-only', tool);
  assert.equal((await forged(a, b, { op: 'open', req: randomUUID(), parent: p.conversation, ceiling: 3, depth: 1, me: { provider: 'claude' }, args: { text: 'x' } })).error, 'link-read-only');
  assert.ok((await p.tool('read_chat', { chat: made.chat })).messages.length);

  assert.equal((await level(b, idA, 'full')).status, 200);
  const sent = await p.tool('send_chat', { ...at, text: 'from alpha' });
  assert.ok(!sent.error, JSON.stringify(sent));
  await eventually('the message', async () => (await seen(b, other)).includes('from alpha'));
  assert.equal((await level(b, idA, 'everything')).status, 400);
  assert.equal((await level(b, idB, 'full')).status, 404);

  // Linked again, Full is not brought back, and Read is not raised.
  const again = async () => { await b.desk(`/machines/links/${idA}/unlink`, 'POST'); const done = await linkPeers(a, b); assert.equal(done.status, 200, done.text); };
  await again();
  assert.equal((await linkOf(b)).level, 'tasks');
  await level(b, idA, 'read');
  await again();
  assert.equal((await linkOf(b)).level, 'read');
});

test('a phone, a linked machine\'s window and an agent cannot raise a link\'s level', async (t) => {
  const { a, b, idA } = await pair(t);
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const phone = await enrollDevice(b, await passkeyDevice(browser, b, 'Phone'));
  const from = (session, to) => b.remote(`/machines/links/${idA}/level`, { method: 'POST', session, body: { level: to } });
  const up = await from(phone, 'full');
  assert.equal(up.status, 403, up.text); assert.equal(up.body.error, 'desktop-only');
  assert.equal((await linkOf(b)).level, 'tasks');
  assert.equal((await from(phone, 'read')).status, 200, 'a phone may lower it');
  assert.equal((await from(phone, 'tasks')).status, 403, 'and not take that back');
  assert.equal((await linkOf(b)).level, 'read');
  assert.equal((await from(undefined, 'read')).status, 401);
  // The other machine's own token opens its four calls and no route of a window.
  assert.equal((await forged(a, b, { op: 'level', level: 'full' })).error, 'machine-too-old');
  // No tool an agent has names it.
  const p = await agent(t, b);
  assert.deepEqual((await p.list()).filter((name) => /level|link/.test(name)), []);
  assert.equal((await linkOf(b)).level, 'read');
});

test('a worker\'s approval: the user answers it there at tasks, and at full only after their yes here', async (t) => {
  const { a, b, idA } = await pair(t);
  const p = await agent(t, a);
  const made = await p.tool('open_chat', { machine: 'Bravo', text: 'hi', title: 'Asker' });
  await p.done(made.chat);
  for (const peer of [a, b]) assert.equal((await peer.desk('/file-protection', 'POST', { on: true })).status, 200);
  const waiting = async (text) => {
    const sent = await p.tool('send_chat', { chat: made.chat, text });
    assert.ok(!sent.error, JSON.stringify(sent));
    return eventually('it waits', async () => (await p.tool('wait_chat', { chat: made.chat, timeoutMs: 2000 })).waiting);
  };
  // A question is the parent's to answer at tasks.
  const question = await waiting('ask');
  assert.equal(question.kind, 'question');
  assert.deepEqual(await p.tool('answer_chat', { chat: made.chat, request: question.request, answer: { action: 'accept', content: { colour: 'red' } } }), { chat: made.chat, action: 'answered' });
  await p.done(made.chat);

  const { request, kind } = await waiting('permission');
  assert.equal(kind, 'approval');
  const yes = { chat: made.chat, request, answer: { optionId: 'allow' } };
  const still = async () => (await p.tool('wait_chat', { chat: made.chat, timeoutMs: 0 })).waiting?.request;
  const done = new Set();
  // The user here says what this machine's chat may do, by the words it asks with; which = their choice.
  const says = async (which, pending) => {
    const asked = await eventually('the user is asked', async () => (await events(a, p.conversation)).findLast((e) => e.type === 'approval' && /Delegate: answer/.test(e.data.toolCall?.title ?? '') && !done.has(e.data.request)));
    done.add(asked.data.request);
    assert.match(asked.data.toolCall.title, /answer "allow" to the approval "Asker" on "Bravo" waits on: "Write marker"/);
    await call(a, `/chat/${p.conversation}/answer`, 'POST', { request: asked.data.request, answer: { optionId: which } });
    return pending;
  };
  const no = await p.tool('answer_chat', yes); // refused before the user is asked for a yes that would count for nothing
  assert.equal(no.error, 'user-only', JSON.stringify(no)); assert.match(no.detail, /The user answers this one on Bravo/);
  assert.equal(await still(), request);

  assert.equal((await level(b, idA, 'full')).status, 200);
  assert.equal((await says('reject', p.tool('answer_chat', yes))).error, 'not-allowed');
  assert.equal(await still(), request, 'a refused answer still reached the worker');
  // Not the words the user agreed to: refused there.
  assert.equal((await forged(a, b, { op: 'answer', req: randomUUID(), chat: made.chat, parent: p.conversation, parentTitle: 'x', request, answer: { optionId: 'allow' }, saw: 'Something else' })).error, 'request-refused');
  assert.equal(await still(), request);
  assert.deepEqual(await says('allow', p.tool('answer_chat', yes)), { chat: made.chat, action: 'answered' });
  await eventually('the worker goes on', async () => /permission:allow/.test(await seen(b, made.chat)));
});

test('the unused-chats check leaves a worker for its parent\'s machine, and a parent with a worker listed there', async (t) => {
  const { a, b } = await pair(t);
  const p = await agent(t, a);
  const made = await p.tool('open_chat', { machine: 'Bravo', text: 'hi' });
  await p.done(made.chat);
  await pause(5000); // its news is read by now
  const check = async (peer, id) => {
    const db = new DatabaseSync(ledgerPath(peer), { timeout: 5000 });
    db.prepare('UPDATE events SET at = at - ? WHERE conversation = ?').run(100 * 3600_000, id);
    db.prepare('UPDATE conversations SET created = created - ? WHERE id = ?').run(100 * 3600_000, id);
    db.close();
    assert.equal((await peer.desk('/auto-archive', 'POST', { hours: 72 })).status, 200);
    return (await rows(peer)).find((c) => c.id === id).archived;
  };
  assert.equal(await check(b, made.chat), false);
  assert.equal(await check(a, p.conversation), false);
  assert.equal((await p.tool('archive_chat', { chat: made.chat })).action, 'archived');
  assert.equal(await check(a, p.conversation), true, 'with its worker archived it goes as any chat does');
});

test('a chat with a worker here may start one there too; one that starts workers from role rows may not', async (t) => {
  const { a, b } = await pair(t);
  const p = await agent(t, a);
  const near = await p.tool('open_chat', { text: 'hi', title: 'Near one' });
  assert.ok(near.sprint, JSON.stringify(near));
  const far = await p.tool('open_chat', { machine: 'Bravo', text: 'hi', title: 'Far one' });
  assert.equal(far.machine, 'Bravo', JSON.stringify(far));
  fs.writeFileSync(path.join(near.sprint, 'roles.json'), JSON.stringify({ roles: [{ key: 'build', provider: 'claude' }] }));
  const no = await p.tool('open_chat', { machine: 'Bravo', text: 'hi', key: 'build' });
  assert.match(no.detail ?? '', /start on this machine only/, JSON.stringify(no));
  assert.equal((await rows(b)).length, 1);
});

test('a machine that is off, unknown or too old: a plain refusal, and nothing starts anywhere', async (t) => {
  const { a, b } = await pair(t);
  const p = await agent(t, a);
  const kept = () => { const db = new DatabaseSync(ledgerPath(a), { readOnly: true }); const { n } = db.prepare('SELECT count(*) AS n FROM link_workers').get(); db.close(); return n; };
  const none = async (no, error, words) => {
    assert.equal(no.error, error, JSON.stringify(no)); assert.match(no.detail, words);
    assert.equal(no.chat, undefined); assert.equal((await rows(a)).length, 1); assert.equal(kept(), 0);
  };
  await none(await p.tool('open_chat', { machine: 'Charlie', text: 'x' }), 'machine-not-found', /Linked: Bravo.*Nothing was started/);
  await none(await p.tool('open_chat', { machine: 'Bravo', text: 'x', worktree: true, key: 'k' }), 'request-refused', /worktree/);
  await stopChild(b.child);
  await none(await p.tool('open_chat', { machine: 'Bravo', text: 'x' }), 'machine-offline', /Bravo did not answer.*Nothing was started there or anywhere else/);
  // A P9 from before this route asks such a call to log in.
  const old = createServer((req, res) => { req.resume(); res.writeHead(401, { 'content-type': 'application/json' }); res.end('{"error":"login-required"}'); });
  await new Promise((resolve) => old.listen(b.port, '127.0.0.1', resolve));
  t.after(() => { old.closeAllConnections(); old.close(); });
  await none(await p.tool('open_chat', { machine: 'Bravo', text: 'x' }), 'machine-too-old', /too old.*Nothing was started there or anywhere else/);
});

test('a start whose answer was lost: the worker is found again, and asking again makes no second one', async (t) => {
  const { a, b } = await pair(t);
  const p = await agent(t, a);
  const made = await p.tool('open_chat', { machine: 'Bravo', text: 'hi', key: 'k' });
  assert.ok(made.chat && !made.error, JSON.stringify(made));
  await p.done(made.chat);
  // What alpha keeps when the answer never came: the start and its number, and no chat.
  const db = new DatabaseSync(ledgerPath(a), { timeout: 5000 });
  t.after(() => db.close());
  const { req, parent } = db.prepare('SELECT req, parent FROM link_workers').get();
  db.prepare('UPDATE link_workers SET chat = NULL').run();
  const count = (await rows(b)).length;
  const again = await forged(a, b, { op: 'open', req, parent, ceiling: 3, depth: 1, me: { provider: 'claude' }, args: { text: 'hi' } });
  assert.equal(again.chat, made.chat, JSON.stringify(again));
  await eventually('the worker, found again', async () => db.prepare('SELECT chat FROM link_workers').get()?.chat === made.chat);
  const same = await p.tool('open_chat', { machine: 'Bravo', text: 'hi', key: 'k' });
  assert.equal(same.chat, made.chat); assert.equal(same.existing, true);
  assert.equal((await rows(b)).length, count);
});

test('the parent\'s machine is off while the worker ends and writes: each arrives once when it is back', async (t) => {
  const { a, b, idA } = await pair(t);
  const p = await agent(t, a);
  const made = await p.tool('open_chat', { machine: 'Bravo', text: 'mcp', title: 'Late one' });
  assert.ok(made.chat && !made.error, JSON.stringify(made));
  const w = await connect(t, b, made.chat);
  await p.done(made.chat);
  await stopChild(a.child);
  await call(b, `/chat/${made.chat}/prompt`, 'POST', { text: 'title Renamed there' });
  const kept = await w.tool('send_chat', { chat: p.conversation, text: 'said while alpha was off' });
  assert.match(kept.sent, /kept here until Alpha has it/);
  await pause(5000); // past the time an end is held for
  // Bravo stops too: what it keeps is on disk.
  await stopChild(b.child);
  const b2 = await restartPeer(t, b, 'state-b2');
  const a2 = await restartPeer(t, a, 'state-a2');
  await eventually('the message', async () => (await seen(a2, p.conversation)).includes('said while alpha was off'));
  await eventually('the end', async () => /\(on Bravo\) ended its turn/.test(await seen(a2, p.conversation)));
  await eventually('an empty outbox', async () => { const db = new DatabaseSync(ledgerPath(b2), { readOnly: true }); const { n } = db.prepare('SELECT count(*) AS n FROM link_outbox').get(); db.close(); return n === 0; });
  await pause(3000);
  assert.equal(times(await seen(a2, p.conversation), 'said while alpha was off'), 1);

  // Unlinked: the link's rows go on both sides, and the chat stays the owner's.
  const idB = (await b2.desk('/machine')).body.id;
  assert.equal((await a2.desk(`/machines/links/${idB}/unlink`, 'POST')).status, 200);
  await eventually('no rows', async () => [a2, b2].every((peer) => { const db = new DatabaseSync(ledgerPath(peer), { readOnly: true });
    const n = ['link_children', 'link_outbox', 'link_workers', 'link_seen'].reduce((sum, table) => sum + db.prepare(`SELECT count(*) AS n FROM ${table}`).get().n, 0); db.close(); return n === 0; }));
  const row = (await rows(b2)).find((c) => c.id === made.chat);
  assert.ok(row); assert.equal(row.far, undefined);
  assert.ok(idA);
});
