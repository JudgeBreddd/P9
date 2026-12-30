// Child chats on a linked machine (SECURITY.md § Child chats on a linked machine), with two real daemons on the stand-in
// agent: the round trip, and one test for each thing the link must never do.
import test, { describe } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createServer } from 'node:http';
import { randomUUID } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { chromium } from '@playwright/test';
import { startPeer, restartPeer, linkPeers } from './link-peers.mjs';
import { agent as connectAgent, connect, call, until, rows, events, pause } from './delegate-helpers.mjs';
import { ledgerPath, passkeyDevice, enrollDevice, stopChild } from './helpers.mjs';

const FAST = { agents: true };
const agent = (t, instance, more) => connectAgent(t, instance, { mode: 'Bypass permissions', ...more });
async function pair(t, options = FAST) {
  const [a, b] = await Promise.all([startPeer(t, 'alpha', null, options), startPeer(t, 'bravo', null, options)]);
  // The names are the ones the link tells. Chat modes are chosen when the test starts the agent.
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
const stateOf = async (peer, id) => (await rows(peer)).find((c) => c.id === id)?.state;
const lower = (peer, p, mode) => call(peer, `/chat/${p.conversation}/prompt`, 'POST', { text: 'mode', mode });
// What alpha still owes its linked workers (link_workers.stopping).
const marksOf = (peer) => { const db = new DatabaseSync(ledgerPath(peer), { readOnly: true }); try { return db.prepare('SELECT stopping FROM link_workers WHERE stopping != 0').all().map((r) => r.stopping); } finally { db.close(); } };

// Each test has its own two daemons and mostly waits on them, so several run side by side.
describe('chats on a linked machine', { concurrency: 3 }, () => {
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

test('Auto confirms a wide worker folder on its destination and remembers that folder', async (t) => {
  const { a, b } = await pair(t);
  const parent = await agent(t, a, { mode: 'Auto' });
  const args = { machine: 'Bravo', folder: b.directory, text: 'mcp' };
  const start = parent.tool('open_chat', args);
  const { hit } = await until(a, (event) => event.conversation === parent.conversation
    && event.type === 'approval' && event.data.toolCall?.title.includes('Open all of'));
  assert.ok(hit.data.toolCall.title.includes(b.directory));
  assert.ok(hit.data.toolCall.title.includes('Bravo'));
  assert.equal((await rows(b)).length, 0);
  const answer = await call(a, '/chat/' + parent.conversation + '/answer', 'POST',
    { request: hit.data.request, answer: { optionId: 'allow' } });
  assert.equal(answer.status, 200, JSON.stringify(answer.body));
  const first = await start;
  assert.equal(first.folder, b.directory, JSON.stringify(first));
  await parent.done(first.chat);
  const second = await parent.tool('open_chat', args);
  assert.equal(second.folder, b.directory, JSON.stringify(second));
  await parent.done(second.chat);
});

test('the worker never runs in a wider mode than its parent', async (t) => {
  const { a, b } = await pair(t);
  const p = await agent(t, a, { mode: 'Auto' });
  assert.equal((await p.tool('open_chat', { machine: 'Bravo', text: 'mode', mode: 'Bypass permissions' })).error, 'mode-escalation');
  assert.equal((await rows(b)).length, 0);
  const made = await p.tool('open_chat', { machine: 'Bravo', text: 'mode' });
  assert.ok(made.chat && !made.error, JSON.stringify(made));
  await p.done(made.chat);
  assert.match(await seen(b, made.chat), /mode:auto/);
  const before = times(await seen(b, made.chat), 'mode:bypassPermissions');
  const wider = await call(b, `/chat/${made.chat}/prompt`, 'POST', { text: 'mode', mode: 'Bypass permissions' });
  if (wider.status < 400) await until(b, (e) => e.conversation === made.chat && e.type === 'error');
  assert.equal(times(await seen(b, made.chat), 'mode:bypassPermissions'), before);
  await call(a, `/chat/${p.conversation}/prompt`, 'POST', { text: 'mode', mode: 'Plan' });
  await until(a, (e) => e.conversation === p.conversation && e.data?.content?.text === 'mode:plan');
  assert.equal((await p.tool('open_chat', { machine: 'Bravo', text: 'mode' })).error, 'read-only');

  // Bravo verifies the authenticated parent and request before trusting any claimed tier.
  const ask = { op: 'open', chatSafety: 1, req: randomUUID(), parent: p.conversation, parentTitle: 'x', ceiling: 0, depth: 1, named: true, me: { provider: 'claude' }, args: { text: 'x', mode: 'Auto' } };
  const count = (await rows(b)).length;
  assert.equal((await forged(a, b, ask)).error, 'parent-mode-unknown');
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
  assert.equal((await forged(a, b, { op: 'open', chatSafety: 1, req: randomUUID(), parent: p.conversation, ceiling: 3, depth: 1, me: { provider: 'claude' }, args: { text: 'x' } })).error, 'link-read-only');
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
  const made = await p.tool('open_chat', { machine: 'Bravo', text: 'hi', title: 'Asker', mode: 'Manual' });
  await p.done(made.chat);
  // The Manual worker asks. The Bypass parent still needs its owner's consent to forward a linked approval.
  assert.equal((await b.desk('/file-protection', 'POST', { on: true })).status, 200);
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
  assert.match((await p.tool('answer_chat', { chat: made.chat, request, forUser: 'Writes a file.' })).detail, /on this machine/, 'forUser reached another machine');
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

test('an offline parent suspends worker actions and an owner-started turn still reports its end once', async (t) => {
  const { a, b, idA } = await pair(t);
  const p = await agent(t, a);
  const made = await p.tool('open_chat', { machine: 'Bravo', text: 'mcp', title: 'Late one' });
  assert.ok(made.chat && !made.error, JSON.stringify(made));
  const w = await connect(t, b, made.chat);
  await p.done(made.chat);
  await stopChild(a.child);
  const url = `/chat/${made.chat}/prompt`;
  const wider = await call(b, url, 'POST', { text: 'Must wait', mode: 'Manual' });
  assert.equal(wider.status, 409, JSON.stringify(wider.body));
  assert.match(wider.body.detail ?? wider.body.message ?? '', /parent.*machine is offline/i);
  const owner = await call(b, url, 'POST', { text: 'title Renamed there', mode: 'Plan' });
  assert.equal(owner.status, 202, JSON.stringify(owner.body));
  const blocked = await w.tool('send_chat', { chat: p.conversation, text: 'said while alpha was off' });
  assert.equal(blocked.error, 'read-only');
  await eventually('the worker end is saved while offline', () => {
    const db = new DatabaseSync(ledgerPath(b), { readOnly: true });
    const end = db.prepare("SELECT count(*) AS n FROM link_outbox WHERE chat = ? AND kind = 'ended'").get(made.chat);
    db.close();
    return end.n > 0;
  });
  // Bravo stops too: what it keeps is on disk.
  await stopChild(b.child);
  const b2 = await restartPeer(t, b, 'state-b2');
  const a2 = await restartPeer(t, a, 'state-a2');
  await eventually('the end', async () => (await seen(a2, p.conversation)).includes('(on Bravo) ended its turn'));
  await eventually('an empty outbox', async () => { const db = new DatabaseSync(ledgerPath(b2), { readOnly: true }); const { n } = db.prepare('SELECT count(*) AS n FROM link_outbox').get(); db.close(); return n === 0; });
  await pause(3000);
  const reported = await seen(a2, p.conversation);
  assert.equal(times(reported, 'said while alpha was off'), 0);
  assert.equal(times(reported, '(on Bravo) ended its turn'), 1);

  // Unlinked: the link's rows go on both sides, and the chat stays the owner's.
  const idB = (await b2.desk('/machine')).body.id;
  assert.equal((await a2.desk(`/machines/links/${idB}/unlink`, 'POST')).status, 200);
  await eventually('no rows', async () => [a2, b2].every((peer) => { const db = new DatabaseSync(ledgerPath(peer), { readOnly: true });
    const n = ['link_children', 'link_outbox', 'link_workers', 'link_seen', 'link_kept'].reduce((sum, table) => sum + db.prepare(`SELECT count(*) AS n FROM ${table}`).get().n, 0); db.close(); return n === 0; }));
  const row = (await rows(b2)).find((c) => c.id === made.chat);
  assert.ok(row); assert.equal(row.far, undefined);
  assert.ok(idA);
});

test('what a worker wrote still arrives: archived at once, a long note, and while its parent waits on it', async (t) => {
  const { a, b } = await pair(t);
  const p = await agent(t, a);
  const open = async (title) => { const made = await p.tool('open_chat', { machine: 'Bravo', text: 'mcp', title }); assert.ok(made.chat && !made.error, JSON.stringify(made)); return { id: made.chat, ...await connect(t, b, made.chat) }; };
  const inParent = (part) => eventually(part.slice(0, 40), async () => (await seen(a, p.conversation)).includes(part));

  // A note over the length a note may have is refused with the limit, never cut.
  const one = await open('First');
  await p.done(one.id);
  const long = 'n'.repeat(15_000) + ' the last words';
  for (const [from, to] of [[p, one.id], [one, p.conversation]]) {
    assert.ok(!(await from.tool('send_chat', { chat: to, text: long, when: 'note' })).error);
    const no = await from.tool('send_chat', { chat: to, text: 'n'.repeat(20_001), when: 'note' });
    assert.equal(no.error, 'request-refused'); assert.match(no.detail, /at most 20000 characters/);
  }
  await inParent('the last words');
  await call(b, `/chat/${one.id}/prompt`, 'POST', { text: 'hi' });
  await eventually('the whole note', async () => (await seen(b, one.id)).includes('the last words'));
  await p.done(one.id);

  // The end wait_chat returned is not told twice; the next one is.
  await call(b, `/chat/${one.id}/prompt`, 'POST', { text: 'mcp' });
  await inParent('ended its turn: mcp:');

  // Its last words, and archived before they were fetched.
  assert.ok(!(await one.tool('send_chat', { chat: p.conversation, text: 'last words of the first' })).error);
  assert.equal((await p.tool('archive_chat', { chat: one.id })).action, 'archived');
  await inParent('last words of the first');

  // One worker is waited on and writes; the other ends meanwhile. Neither holds the other up.
  const two = await open('Second'), three = await open('Third');
  for (const it of [two, three]) await p.done(it.id);
  assert.ok(!(await p.tool('send_chat', { chat: two.id, text: 'slow' })).error);
  const waited = p.tool('wait_chat', { chat: two.id, timeoutMs: 45_000 });
  let open_ = true; void waited.then(() => { open_ = false; });
  await pause(500);
  assert.ok(!(await two.tool('send_chat', { chat: p.conversation, text: 'said while waited on' })).error);
  await call(b, `/chat/${three.id}/prompt`, 'POST', { text: 'mcp' });
  await inParent('said while waited on');
  await eventually('the third one\'s end', async () => /Third \(on Bravo\) ended its turn/.test(await seen(a, p.conversation)), 30_000);
  assert.equal(open_, true, 'both arrived with the wait still open');
  await p.tool('stop_chat', { chat: two.id });
  await waited;
});

test('at full, a chat it did not start: never into the user\'s running turn, and only so often', async (t) => {
  const { a, b, idA } = await pair(t);
  const p = await agent(t, a), user = await agent(t, b);
  assert.equal((await level(b, idA, 'full')).status, 200);
  await call(b, `/chat/${user.conversation}/prompt`, 'POST', { text: 'slow' });
  await eventually('its turn', async () => (await rows(b)).find((c) => c.id === user.conversation).state === 'turn');
  const send = (when) => p.tool('send_chat', { machine: 'Bravo', chat: user.conversation, text: 'from alpha', ...(when && { when }) });
  for (const when of [undefined, 'steer', 'now', undefined, 'queue', 'steer']) assert.match((await send(when)).sent ?? '', /^held/, String(when));
  await pause(1500);
  assert.equal((await rows(b)).find((c) => c.id === user.conversation).state, 'turn', 'the user\'s turn went on');
  // The loop guard two linked chats have: then the user's word opens it again.
  assert.equal((await send()).error, 'waiting-for-user');
  await call(b, `/chat/${user.conversation}/cancel`, 'POST', {});
  await eventually('idle', async () => (await rows(b)).find((c) => c.id === user.conversation).state !== 'turn');
  assert.equal((await send()).error, 'waiting-for-user', 'its own turns do not open it');
  await call(b, `/chat/${user.conversation}/prompt`, 'POST', { text: 'the user goes on' });
  assert.ok(!(await send()).error);
});

test('a parent whose mode drops stops only the linked workers in a wider mode', { timeout: 120_000 }, async (t) => {
  const { a, b } = await pair(t);
  const p = await agent(t, a);
  const open = async (mode, text) => { const made = await p.tool('open_chat', { machine: 'Bravo', text, mode }); assert.ok(made.chat && !made.error, JSON.stringify(made)); return made.chat; };
  const state = async (id) => (await rows(b)).find((c) => c.id === id).state;
  const marks = () => { const db = new DatabaseSync(ledgerPath(a), { readOnly: true }); try { return db.prepare('SELECT count(*) AS n FROM link_workers WHERE stopping != 0').get().n; } finally { db.close(); } };
  const auto = await open('Auto', 'mcp'), wide = await open('Bypass permissions', 'slow');
  const w = await connect(t, b, auto);
  await p.done(auto);
  assert.ok(!(await p.tool('send_chat', { chat: auto, text: 'slow' })).error);
  await eventually('both work', async () => await state(auto) === 'turn' && await state(wide) === 'turn');

  // The message runs the parent in the sender's mode, Auto: the worker in Bypass stops, the sender works on.
  assert.ok(!(await w.tool('send_chat', { chat: p.conversation, text: 'word from bravo' })).error);
  await eventually('the wider one is stopped', async () => await state(wide) === 'stopped');
  await eventually('the drop is delivered', () => marks() === 0);
  assert.equal(await state(auto), 'turn', 'the sender keeps its turn');
  assert.ok(!(await events(b, auto)).some((e) => e.type === 'stopped'));

  // The user lowers the parent while that machine does not answer: kept, and only the wider one stops once it does.
  const manual = await open('Manual', 'slow');
  await eventually('it works', async () => await state(manual) === 'turn');
  b.child.kill('SIGSTOP');
  try {
    assert.equal((await call(a, `/chat/${p.conversation}/prompt`, 'POST', { text: 'mode', mode: 'Manual' })).status, 202);
    await until(a, (e) => e.conversation === p.conversation && e.data?.content?.text === 'mode:default');
    await pause(1500);
    assert.equal(marks(), 3, 'kept while that machine is off, for the stopped one too');
  } finally { b.child.kill('SIGCONT'); }
  await eventually('the wider one is stopped', async () => await state(auto) === 'stopped');
  await eventually('the drop is delivered', () => marks() === 0);
  assert.equal(await state(manual), 'turn');
});

test('the user lowering a parent stops a linked worker in a wider mode and leaves one that is not', { timeout: 90_000 }, async (t) => {
  const { a, b } = await pair(t);
  const p = await agent(t, a);
  const open = async (mode) => { const made = await p.tool('open_chat', { machine: 'Bravo', text: 'slow', mode }); assert.ok(made.chat && !made.error, JSON.stringify(made)); return made.chat; };
  const state = async (id) => (await rows(b)).find((c) => c.id === id).state;
  const auto = await open('Auto'), manual = await open('Manual');
  await eventually('both work', async () => await state(auto) === 'turn' && await state(manual) === 'turn');
  assert.equal((await call(a, `/chat/${p.conversation}/prompt`, 'POST', { text: 'mode', mode: 'Manual' })).status, 202);
  await eventually('the wider one is stopped', async () => await state(auto) === 'stopped');
  assert.equal(await state(manual), 'turn');
  assert.equal((await call(a, `/chat/${p.conversation}/stop`, 'POST', { close: true })).status, 200);
  await eventually('a stop still stops every one', async () => await state(manual) === 'stopped');
});

test('a mode drop reaches the workers below a linked worker by the same rule', { timeout: 90_000 }, async (t) => {
  const { a, b } = await pair(t);
  const p = await agent(t, a);
  const made = await p.tool('open_chat', { machine: 'Bravo', text: 'mcp', mode: 'Bypass permissions' });
  assert.ok(made.chat && !made.error, JSON.stringify(made));
  const w = await connect(t, b, made.chat);
  await p.done(made.chat);
  const open = async (mode) => { const below = await w.tool('open_chat', { text: 'slow', mode }); assert.ok(below.chat && !below.error, JSON.stringify(below)); return below.chat; };
  const wide = await open('Bypass permissions'), auto = await open('Auto');
  const state = async (id) => (await rows(b)).find((c) => c.id === id).state;
  await eventually('both work', async () => await state(wide) === 'turn' && await state(auto) === 'turn');
  assert.equal((await call(a, `/chat/${p.conversation}/prompt`, 'POST', { text: 'mode', mode: 'Auto' })).status, 202);
  await eventually('the wider ones are stopped', async () => await state(wide) === 'stopped' && await state(made.chat) === 'stopped');
  assert.equal(await state(auto), 'turn');
});

// The first drop stopped the linked worker, and one below it stayed: what comes next still reaches that one.
for (const next of ['a stop', 'a second drop']) test(`${next} reaches a worker below a linked worker that a mode drop stopped`, { timeout: 90_000 }, async (t) => {
  const { a, b } = await pair(t);
  const p = await agent(t, a);
  const made = await p.tool('open_chat', { machine: 'Bravo', text: 'mcp', mode: 'Bypass permissions' });
  assert.ok(made.chat && !made.error, JSON.stringify(made));
  const w = await connect(t, b, made.chat);
  await p.done(made.chat);
  const auto = await w.tool('open_chat', { text: 'slow', mode: 'Auto' });
  assert.ok(auto.chat && !auto.error, JSON.stringify(auto));
  await eventually('it works', async () => await stateOf(b, auto.chat) === 'turn');
  assert.equal((await lower(a, p, 'Auto')).status, 202);
  await eventually('the linked worker is stopped', async () => await stateOf(b, made.chat) === 'stopped' && !marksOf(a).length);
  assert.equal(await stateOf(b, auto.chat), 'turn');
  const stops = async () => (await events(b, made.chat)).filter((e) => e.type === 'stopped').length, before = await stops();
  assert.equal((await (next === 'a stop' ? call(a, `/chat/${p.conversation}/stop`, 'POST', { close: true }) : lower(a, p, 'Manual'))).status, next === 'a stop' ? 200 : 202);
  await eventually('the one below is stopped', async () => await stateOf(b, auto.chat) === 'stopped' && !marksOf(a).length);
  assert.equal(await stops(), before, 'the stopped one is not stopped again');
});

test('a second mode drop reaches a linked worker below a local worker the first one stopped', { timeout: 90_000 }, async (t) => {
  const { a, b } = await pair(t);
  const p = await agent(t, a), here = await p.tool('open_chat', { text: 'mcp', mode: 'Bypass permissions' });
  assert.ok(here.chat && !here.error, JSON.stringify(here));
  const w = await connect(t, a, here.chat);
  await p.done(here.chat);
  const far = await w.tool('open_chat', { machine: 'Bravo', text: 'slow', mode: 'Auto' });
  assert.ok(far.chat && !far.error, JSON.stringify(far));
  await eventually('it works', async () => await stateOf(b, far.chat) === 'turn');
  assert.equal((await lower(a, p, 'Auto')).status, 202);
  await eventually('the local one is stopped', async () => await stateOf(a, here.chat) === 'stopped' && !marksOf(a).length);
  assert.equal(await stateOf(b, far.chat), 'turn');
  assert.equal((await lower(a, p, 'Manual')).status, 202);
  await eventually('the linked one is stopped', async () => await stateOf(b, far.chat) === 'stopped');
});

// As chat.test.mjs's failed scope query: systemctl says nothing about a unit named by the text in broken, "inactive" about any other.
function stuckScopes() {
  const dir = fs.mkdtempSync(path.join(process.env.TMPDIR ?? '/tmp', 'p9-unit-')), broken = path.join(dir, 'broken'), units = path.join(dir, 'units');
  fs.chmodSync(dir, 0o700); fs.mkdirSync(path.join(dir, 'systemd'));
  for (const file of ['bus', 'systemd/private', 'units']) fs.writeFileSync(path.join(dir, file), '');
  fs.writeFileSync(path.join(dir, 'systemd-run'), `#!/bin/sh\nwhile [ "$1" != "--" ]; do [ "$1" = --unit ] && echo "$2" >> '${units}'; shift; done\nshift\nexec "$@"\n`, { mode: 0o755 });
  fs.writeFileSync(path.join(dir, 'systemctl'), `#!/bin/sh\nif [ -e '${broken}' ]; then case "$*" in *"$(cat '${broken}')"*) exit 1;; esac; fi\n[ "$2" = is-active ] && echo inactive && exit 3\nexit 0\n`, { mode: 0o755 });
  return { options: { ...FAST, path: `${dir}:${process.env.PATH}`, env: { XDG_RUNTIME_DIR: dir } },
    stick: (unit) => fs.writeFileSync(broken, unit), free: () => fs.unlinkSync(broken),
    chats: () => fs.readFileSync(units, 'utf8').split('\n').filter((unit) => unit.startsWith('p9-chat-')) };
}

test('a mode drop is not delivered while the wider worker could not be stopped', { timeout: 90_000, skip: process.platform !== 'linux' }, async (t) => {
  const scopes = stuckScopes();
  scopes.stick('.scope');
  const { a, b } = await pair(t, scopes.options);
  const p = await agent(t, a), made = await p.tool('open_chat', { machine: 'Bravo', text: 'slow', mode: 'Bypass permissions' });
  assert.ok(made.chat && !made.error, JSON.stringify(made));
  await eventually('it works', async () => await stateOf(b, made.chat) === 'turn');
  assert.equal((await lower(a, p, 'Auto')).status, 202);
  const failed = async () => (await events(b, made.chat)).filter((e) => e.type === 'stopped' && e.data.result === 'cleanup-failed').length;
  await eventually('its stop fails more than once', async () => await failed() > 1);
  assert.deepEqual(marksOf(a), [5], 'the drop is still owed');
  scopes.free();
  await eventually('it is stopped', async () => await stateOf(b, made.chat) === 'stopped' && !marksOf(a).length);
});

// The deepest one goes first: when its stop fails, the one above it is still tried, and the failure is what the parent hears.
for (const by of ['a mode drop', 'a stop', 'stop_chat with close']) test(`${by} stops a linked worker above one that cannot be stopped`, { timeout: 120_000, skip: process.platform !== 'linux' }, async (t) => {
  const scopes = stuckScopes();
  const { a, b } = await pair(t, scopes.options);
  const p = await agent(t, a), made = await p.tool('open_chat', { machine: 'Bravo', text: 'mcp', mode: 'Bypass permissions' });
  assert.ok(made.chat && !made.error, JSON.stringify(made));
  const w = await connect(t, b, made.chat);
  await p.done(made.chat);
  const before = scopes.chats(), deep = await w.tool('open_chat', { text: 'slow', mode: 'Bypass permissions' });
  assert.ok(deep.chat && !deep.error, JSON.stringify(deep));
  await eventually('it works', async () => await stateOf(b, deep.chat) === 'turn');
  const own = scopes.chats().slice(before.length);
  assert.equal(own.length, 1, 'one scope started: ' + own);
  scopes.stick(own[0]);
  const close = () => p.tool('stop_chat', { chat: made.chat, machine: 'Bravo', close: true });
  if (by === 'a mode drop') assert.equal((await lower(a, p, 'Auto')).status, 202);
  else if (by === 'a stop') assert.equal((await call(a, `/chat/${p.conversation}/stop`, 'POST', { close: true })).status, 200);
  else { const no = await close(); assert.equal(no.error, 'stop-failed', JSON.stringify(no)); assert.equal(no.chat, deep.chat); }
  await eventually('the linked worker is stopped', async () => await stateOf(b, made.chat) === 'stopped', 15_000);
  assert.notEqual(await stateOf(b, deep.chat), 'stopped');
  assert.ok(!(await rows(b)).some((c) => [made.chat, deep.chat].includes(c.id) && c.archived), 'nothing is archived');
  if (by !== 'stop_chat with close') assert.deepEqual(marksOf(a), [by === 'a stop' ? 1 : 5], 'it is still owed');
  scopes.free();
  if (by === 'stop_chat with close') assert.equal((await close()).action, 'stopped');
  await eventually('both are stopped', async () => await stateOf(b, deep.chat) === 'stopped' && !marksOf(a).length);
});

test('a message refused by a linked worker leaves the Stop that waits for its machine', { timeout: 120_000 }, async (t) => {
  const { a, b } = await pair(t);
  const p = await agent(t, a), made = await p.tool('open_chat', { machine: 'Bravo', text: 'slow', mode: 'Bypass permissions' });
  assert.ok(made.chat && !made.error, JSON.stringify(made));
  await eventually('it works', async () => await stateOf(b, made.chat) === 'turn');
  let sent;
  b.child.kill('SIGSTOP');
  try {
    assert.equal((await lower(a, p, 'Auto')).status, 202);
    await eventually('the drop waits', () => marksOf(a)[0] === 5);
    assert.equal((await call(a, `/chat/${p.conversation}/stop`, 'POST', { close: true })).status, 200);
    assert.deepEqual(marksOf(a), [1]);
    assert.equal((await call(a, `/chat/${p.conversation}/prompt`, 'POST', { text: 'mcp', mode: 'Auto' })).status, 202);
    const again = await connect(t, a, p.conversation, p.cursor);
    sent = again.tool('send_chat', { chat: made.chat, text: 'go on' });
    await pause(1500);
    assert.deepEqual(marksOf(a), [1], 'the Stop is kept while the message is on its way');
  } finally { b.child.kill('SIGCONT'); }
  assert.ok((await sent).error, JSON.stringify(await sent));
  await eventually('the wider one is stopped', async () => await stateOf(b, made.chat) === 'stopped' && !marksOf(a).length);
});

test('lowering a parent takes back the approval a linked start waits for, so a late yes starts nothing', { timeout: 90_000 }, async (t) => {
  const { a, b } = await pair(t);
  assert.equal((await a.desk('/delegation', 'POST', { start: 'ask' })).status, 200);
  const p = await agent(t, a), start = p.tool('open_chat', { machine: 'Bravo', text: 'slow', mode: 'Bypass permissions' });
  const { hit } = await until(a, (e) => e.conversation === p.conversation && e.type === 'approval');
  assert.equal((await lower(a, p, 'Auto')).status, 202);
  await until(a, (e) => e.conversation === p.conversation && e.data?.content?.text === 'mode:auto');
  assert.equal((await call(a, `/chat/${p.conversation}/answer`, 'POST', { request: hit.data.request, answer: { optionId: 'allow' } })).status, 404);
  assert.equal((await start).error, 'not-allowed');
  assert.deepEqual(await rows(b), [], 'nothing was started there');
});

test('a mode drop that waits for a machine is delivered after this P9 restarts', { timeout: 120_000 }, async (t) => {
  const { a, b } = await pair(t);
  const p = await agent(t, a), made = await p.tool('open_chat', { machine: 'Bravo', text: 'slow', mode: 'Bypass permissions' });
  assert.ok(made.chat && !made.error, JSON.stringify(made));
  await eventually('it works', async () => await stateOf(b, made.chat) === 'turn');
  b.child.kill('SIGSTOP');
  try {
    assert.equal((await lower(a, p, 'Auto')).status, 202);
    await eventually('the drop waits', () => marksOf(a)[0] === 5);
    await stopChild(a.child);
    await restartPeer(t, a, 'state-a2');
    assert.deepEqual(marksOf(a), [5]);
  } finally { b.child.kill('SIGCONT'); }
  await eventually('the wider one is stopped', async () => await stateOf(b, made.chat) === 'stopped' && !marksOf(a).length);
});

test('stopping a parent stops its workers there, also one whose machine was off', async (t) => {
  const { a, b } = await pair(t);
  const p = await agent(t, a);
  const made = await p.tool('open_chat', { machine: 'Bravo', text: 'slow' });
  assert.ok(made.chat && !made.error, JSON.stringify(made));
  const state = async (peer) => (await rows(peer)).find((c) => c.id === made.chat);
  assert.equal((await call(a, `/chat/${p.conversation}/stop`, 'POST', { close: true })).status, 200);
  await eventually('it is stopped', async () => (await state(b)).state === 'stopped');
  assert.ok(!(await state(b)).archived, 'as a worker here: stopped, not archived');

  const q = await agent(t, a), other = await q.tool('open_chat', { machine: 'Bravo', text: 'hi' });
  await q.done(other.chat);
  await stopChild(b.child);
  assert.equal((await call(a, `/chat/${q.conversation}/stop`, 'POST', { close: true })).status, 200);
  const marks = () => { const db = new DatabaseSync(ledgerPath(a), { readOnly: true }); const { n } = db.prepare('SELECT count(*) AS n FROM link_workers WHERE stopping = 1').get(); db.close(); return n; };
  await pause(1500);
  assert.equal(marks(), 1, 'kept while that machine is off');
  await restartPeer(t, b, 'state-b2');
  await eventually('the stop arrives', () => marks() === 0);
});
});
