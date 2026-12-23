// Chats the user links with @ (links.mjs): who makes a link, what it reaches, where its messages land, the loop guard.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { once } from 'node:events';
import { restart } from './helpers.mjs';
import { start, call, pause, until, events, agent, connect, rows } from './delegate-helpers.mjs';

const say = (instance, id, text, more = {}) => call(instance, `/chat/${id}/prompt`, 'POST', { text, ...more });
const linksOf = async (instance, id) => (await rows(instance)).find((c) => c.id === id)?.links ?? [];
const now = async (instance) => (await call(instance, '/chat/events?after=0&wait=0')).body.cursor;
const users = async (instance, id) => (await events(instance, id)).filter((e) => e.type === 'user');
const settled = async (instance, id) => { for (let i = 0; i < 200; i++) { const c = (await rows(instance)).find((x) => x.id === id); if (c.state !== 'turn') return c; await pause(50); } throw new Error('still in a turn'); };
const asks = async (instance) => (await call(instance, '/asks')).body.asks;
// Two chats in two projects, neither able to reach the other.
async function two(t) {
  const instance = await start(t);
  await call(instance, '/file-protection', 'POST', { on: false });
  const project = async (name) => (await call(instance, '/projects', 'POST', { name, work: { kind: 'new', parent: '', name: name.toLowerCase() } })).body.project.id;
  const a = await agent(t, instance, { project: await project('One'), title: 'Alpha' }), b = await agent(t, instance, { project: await project('Two'), title: 'Beta' });
  await settled(instance, a.conversation); await settled(instance, b.conversation);
  const link = async (text = 'see the other chat') => { const sent = await say(instance, a.conversation, text, { links: [b.conversation] }); assert.equal(sent.status, 202, JSON.stringify(sent.body)); await settled(instance, a.conversation); };
  return { instance, a, b, A: a.conversation, B: b.conversation, link };
}

test('links: only the user\'s own message makes one; it reaches across projects for reading, asking and messaging, and nothing else', { timeout: 180000 }, async (t) => {
  const { instance, a, b, A, B, link } = await two(t);
  assert.equal((await a.tool('read_chat', { chat: B })).error, 'chat-not-found');
  assert.equal((await a.tool('send_chat', { chat: B, text: 'hello' })).error, 'chat-not-found');

  // An agent's @name, in a reply or in a message to its own worker, links nothing.
  const kid = (await a.tool('open_chat', { text: `@Beta (${B}) take a look`, title: 'Kid' })).chat;
  await a.done(kid);
  await a.tool('send_chat', { chat: kid, text: '@Beta', links: [B] }).catch(() => {});
  await a.done(kid);
  assert.deepEqual([await linksOf(instance, A), await linksOf(instance, B), await linksOf(instance, kid)], [[], [], []]);

  // Malformed is refused; the chat itself and one that is not there are left out, and the message still goes.
  assert.equal((await say(instance, A, 'x', { links: 'b' })).status, 400);
  assert.equal((await say(instance, A, 'x', { links: ['nope'] })).status, 400);
  assert.equal((await say(instance, A, 'x', { links: [A, '00000000-0000-4000-8000-000000000000'] })).status, 202);
  await settled(instance, A);
  assert.deepEqual(await linksOf(instance, A), []);

  await link();
  assert.deepEqual([await linksOf(instance, A), await linksOf(instance, B)], [[B], [A]]);
  // Told once, with the title and ID.
  const told = async () => (await events(instance, A)).filter((e) => JSON.stringify(e.data).includes(`the user linked this chat and \\"Beta\\" (chat ${B})`)).length;
  const once = await told();
  assert.ok(once > 0, 'its agent was not told');
  await link('again');
  assert.equal(await told(), once, 'told again for a link that was there');

  // A command stays first in its message, as an agent reads one only there; what P9 has to say waits for the next.
  await call(instance, `/chat/${A}/unlink`, 'POST', { chat: B });
  let at = await now(instance);
  await link('/look at @Beta');
  const heard = async () => (await events(instance, A)).filter((e) => e.cursor > at && JSON.stringify(e.data).includes('echo:')).map((e) => JSON.stringify(e.data)).join('');
  assert.deepEqual(await linksOf(instance, A), [B]);
  assert.match(await heard(), /echo:\/look at @Beta/);
  assert.doesNotMatch(await heard(), /the user linked this chat/);
  await say(instance, A, 'go on'); await settled(instance, A);
  assert.match(await heard(), /the user linked this chat/);

  const row = (await a.tool('list_chats')).chats.find((c) => c.id === B);
  assert.equal(row.linked, true); assert.equal(row.askable, true); assert.equal(row.yours, false);
  assert.equal((await b.tool('list_chats')).chats.find((c) => c.id === A).linked, true);
  assert.ok((await b.tool('read_chat', { chat: A, after: 0 })).messages.length, 'not both ways');
  assert.equal((await a.tool('ask_chat', { chat: B, text: 'mode' })).reply, 'mode:plan', 'a question is answered read-only, with no Open to questions');
  assert.equal((await a.tool('send_chat', { chat: B, text: 'hello' })).sent, 'started a turn');
  await settled(instance, B);
  for (const [name, args] of [['stop_chat', {}], ['archive_chat', {}], ['rename_chat', { title: 'Mine' }]]) {
    const got = await a.tool(name, { chat: B, ...args });
    assert.ok(got.error, `${name} reached a linked chat: ${JSON.stringify(got)}`);
  }
  assert.equal((await rows(instance)).find((c) => c.id === B).title, 'Beta');
  // The worker of a linked chat is not reached through it.
  assert.equal((await b.tool('read_chat', { chat: kid })).error, 'chat-not-found');

  // Removed from either end.
  assert.equal((await call(instance, `/chat/${B}/unlink`, 'POST', { chat: A })).status, 200);
  assert.equal((await call(instance, `/chat/${B}/unlink`, 'POST', { chat: A })).status, 404);
  assert.deepEqual(await linksOf(instance, A), []);
  assert.equal((await a.tool('read_chat', { chat: B })).error, 'chat-not-found');
  // An archived end takes it away, and coming back does not bring it back.
  await link('once more');
  await call(instance, `/chat/${B}/archive`, 'POST', { archived: true });
  assert.deepEqual(await linksOf(instance, A), []);
  await call(instance, `/chat/${B}/archive`, 'POST', { archived: false });
  assert.deepEqual(await linksOf(instance, A), []);
});

test('links: a linked chat\'s message never joins the running turn, and lands after what the user queued', { timeout: 180000 }, async (t) => {
  const { instance, a, A, B, link } = await two(t);
  await link();
  const at = await now(instance);
  await say(instance, B, 'late');
  await until(instance, (e) => e.conversation === B && e.type === 'user' && e.data.text === 'late', at);
  const sent = await a.tool('send_chat', { chat: B, text: 'from alpha', when: 'steer' });
  assert.equal(sent.sent, 'waiting for the turn to end');
  await say(instance, B, 'from the user', { when: 'queue' });
  await until(instance, (e) => e.conversation === B && e.type === 'user' && e.data.text?.includes('from alpha'), at);
  const got = (await users(instance, B)).filter((e) => e.cursor > at);
  assert.deepEqual(got.map((e) => [e.data.text, e.data.from ?? null, Boolean(e.data.steered)]), [['late', null, false], ['from the user', null, false], ['from alpha', A, false]]);
});

test('links: after 6 with no word from the user the next is held; Continue sends it, Stop here stops them until the user writes', { timeout: 240000 }, async (t) => {
  const { instance, a, b, A, B, link } = await two(t);
  await link();
  const six = async () => { for (let i = 0; i < 6; i++) { const [from, to] = i % 2 ? [b, A] : [a, B]; const got = await from.tool('send_chat', { chat: to, text: 'round ' + i }); assert.ok(!got.error && !got.sent.startsWith('not yet'), JSON.stringify(got)); await settled(instance, to); } };
  await six();
  assert.match((await a.tool('send_chat', { chat: B, text: 'the seventh' })).sent, /^not yet/);
  let [ask] = await asks(instance);
  assert.equal(ask.question, 'These chats have gone back and forth 6 times. Let them continue?');
  assert.match(ask.why, /"Alpha" and "Beta"\. Next: the seventh/);
  assert.equal((await b.tool('send_chat', { chat: A, text: 'other way' })).error, 'waiting-for-user');
  assert.equal((await b.tool('ask_chat', { chat: A, text: 'mode' })).error, 'waiting-for-user');
  assert.equal((await asks(instance)).length, 1, 'asked twice');
  assert.match((await a.tool('send_chat', { chat: B, text: 'a note', when: 'note' })).sent, /^as a note/);
  // No agent answers it for the user.
  assert.equal((await a.tool('withdraw_ask', { askId: ask.id })).error, 'not-your-ask');
  assert.equal((await a.tool('chose_ask', { askId: ask.id, choice: 'Continue' })).error, 'not-your-ask');
  assert.ok(!(await users(instance, B)).some((e) => e.data.text === 'the seventh'));

  assert.equal((await call(instance, `/asks/${ask.id}/answer`, 'POST', { text: 'Continue', via: 'list' })).status, 200);
  await until(instance, (e) => e.conversation === B && e.type === 'user' && e.data.text === 'the seventh' && e.data.from === A);
  await settled(instance, B);
  // It counts as the first of the next six.
  for (let i = 0; i < 5; i++) { assert.equal((await a.tool('send_chat', { chat: B, text: 'more ' + i })).error, undefined); await settled(instance, B); }
  // A question is not kept: it is refused, and asked again on Continue.
  assert.equal((await a.tool('ask_chat', { chat: B, text: 'mode' })).error, 'waiting-for-user');
  [ask] = await asks(instance);
  assert.equal((await call(instance, `/asks/${ask.id}/answer`, 'POST', { text: 'Stop here', via: 'list' })).status, 200);
  assert.equal((await a.tool('send_chat', { chat: B, text: 'x' })).error, 'stopped-by-user');
  assert.equal((await b.tool('send_chat', { chat: A, text: 'x' })).error, 'stopped-by-user');
  // The user's word in either chat opens it again.
  await say(instance, B, 'go on'); await settled(instance, B);
  assert.equal((await a.tool('send_chat', { chat: B, text: 'after' })).sent, 'started a turn');
  await settled(instance, B);

  // The link going takes the open question with it.
  await say(instance, A, 'a word'); await settled(instance, A);
  await six();
  await a.tool('send_chat', { chat: B, text: 'never sent' });
  assert.equal((await asks(instance)).length, 1);
  await call(instance, `/chat/${A}/unlink`, 'POST', { chat: B });
  assert.equal((await asks(instance)).length, 0);
  assert.ok(!(await users(instance, B)).some((e) => e.data.text === 'never sent'));
});

test('links: while the loop question is open, and after Stop here, a waiting message cannot be given new text', { timeout: 240000 }, async (t) => {
  const { instance, a, A, B, link } = await two(t);
  await link();
  const at = await now(instance);
  await say(instance, B, 'slow');
  await until(instance, (e) => e.conversation === B && e.data?.content?.text === 'working', at);
  let last;
  for (let i = 0; i < 6; i++) last = await a.tool('send_chat', { chat: B, text: 'wait ' + i });
  assert.ok(last.held, JSON.stringify(last));
  assert.match((await a.tool('send_chat', { chat: B, text: 'over' })).sent, /^not yet/);
  const swap = () => a.tool('send_chat', { chat: B, text: 'new words', replaces: last.held });
  assert.equal((await swap()).error, 'waiting-for-user');
  const [ask] = await asks(instance);
  assert.equal((await call(instance, `/asks/${ask.id}/answer`, 'POST', { text: 'Stop here', via: 'list' })).status, 200);
  assert.equal((await swap()).error, 'stopped-by-user');
  await call(instance, `/chat/${B}/cancel`, 'POST', {});
  // A cancelled turn hands what waited back unsent, still in its first words.
  const { hit } = await until(instance, (e) => e.conversation === B && e.type === 'unheld' && e.data.id === last.held, at);
  assert.equal(hit.data.text, 'wait 5'); assert.equal(hit.data.why, 'cancelled');
});

test('links: the user\'s own words on the loop guard go to the sender; dismissing it stops them', { timeout: 240000 }, async (t) => {
  const { instance, a, A, B, link } = await two(t);
  await link();
  const full = async () => { for (let i = 0; i < 6; i++) { await a.tool('send_chat', { chat: B, text: 'n ' + i }); await settled(instance, B); } await a.tool('send_chat', { chat: B, text: 'held' }); return (await asks(instance))[0]; };
  let ask = await full();
  assert.equal((await call(instance, `/asks/${ask.id}/answer`, 'POST', { text: 'Only about the API', via: 'list' })).status, 200);
  const { hit } = await until(instance, (e) => e.conversation === A && e.type === 'user' && e.data.text?.includes('Only about the API'));
  assert.equal(hit.data.from, undefined); assert.match(hit.data.text, /your last message was not sent/);
  await settled(instance, A);
  ask = await full(); // the user's words counted as a word: six more went
  assert.equal((await call(instance, `/asks/${ask.id}/withdraw`, 'POST', {})).status, 200);
  assert.equal((await a.tool('send_chat', { chat: B, text: 'x' })).error, 'stopped-by-user');
});

test('links: a link and an open loop question survive a restart; Continue then still sends the held message', { timeout: 240000 }, async (t) => {
  let { instance, a, A, B, link } = await two(t);
  await link();
  for (let i = 0; i < 6; i++) { await a.tool('send_chat', { chat: B, text: 'n ' + i }); await settled(instance, B); }
  await a.tool('send_chat', { chat: B, text: 'held over' });
  instance.child.kill('SIGTERM');
  await once(instance.child, 'exit');
  instance = await restart(t, instance, 'state-2');
  assert.deepEqual([await linksOf(instance, A), await linksOf(instance, B)], [[B], [A]]);
  const [ask] = await asks(instance);
  const got = await call(instance, `/asks/${ask.id}/answer`, 'POST', { text: 'Continue', via: 'list' });
  assert.equal(got.status, 200, JSON.stringify(got.body));
  await until(instance, (e) => e.conversation === B && e.type === 'user' && e.data.text === 'held over' && e.data.from === A);
});

test('links: one made in a message steered into the running turn is told to the agent in that turn', { timeout: 120000 }, async (t) => {
  const { instance, A, B } = await two(t);
  const at = await now(instance);
  await say(instance, A, 'slow');
  await until(instance, (e) => e.conversation === A && e.data?.content?.text === 'working', at);
  assert.equal((await say(instance, A, 'look at @Beta', { links: [B] })).status, 202);
  const log = () => fs.globSync('**/steers.log', { cwd: path.dirname(instance.workspace) }).map((f) => fs.readFileSync(path.join(path.dirname(instance.workspace), f), 'utf8')).join('');
  for (let i = 0; i < 100 && !log().includes('look at @Beta'); i++) await pause(50);
  assert.ok(log().includes(`the user linked this chat and "Beta" (chat ${B})`), log());
  assert.deepEqual(await linksOf(instance, A), [B]);
});

test('links: the user\'s scheduled prompt is not a word from the user; a lead and its own worker keep their rules when linked', { timeout: 240000 }, async (t) => {
  const { instance, a, A, B, link } = await two(t);
  await link();
  for (let i = 0; i < 6; i++) { await a.tool('send_chat', { chat: B, text: 'n ' + i }); await settled(instance, B); }
  const made = await call(instance, `/chat/${A}/schedules`, 'POST', { text: 'mine', at: new Date(Date.now() + 1500).toISOString() });
  assert.equal(made.status, 200, JSON.stringify(made.body));
  await until(instance, (e) => e.conversation === A && e.type === 'user' && e.data.text === 'mine');
  await settled(instance, A);
  assert.match((await a.tool('send_chat', { chat: B, text: 'after the schedule' })).sent, /^not yet/);

  const kid = (await a.tool('open_chat', { text: 'hi', title: 'Kid' })).chat;
  await a.done(kid);
  assert.equal((await say(instance, A, 'use @Kid', { links: [kid] })).status, 202);
  await settled(instance, A);
  for (let i = 0; i < 8; i++) { const got = await a.tool('send_chat', { chat: kid, text: 'go ' + i }); assert.ok(!got.error && !got.sent.startsWith('not yet'), JSON.stringify(got)); await settled(instance, kid); }
  const at = await now(instance);
  await a.tool('send_chat', { chat: kid, text: 'slow' });
  await until(instance, (e) => e.conversation === kid && e.data?.content?.text === 'working', at);
  await a.tool('send_chat', { chat: kid, text: 'change of plan', when: 'steer' });
  const { hit } = await until(instance, (e) => e.conversation === kid && e.type === 'user' && e.data.text?.includes('change of plan'), at);
  assert.ok(hit.data.steered, 'its lead could no longer steer it');
  assert.equal((await a.tool('stop_chat', { chat: kid })).error, undefined);
});

test('links: the user writing instead of answering the loop question takes it back, and the sender may send again', { timeout: 240000 }, async (t) => {
  const { instance, a, A, B, link } = await two(t);
  await link();
  const full = async () => { for (let i = 0; i < 6; i++) { assert.equal((await a.tool('send_chat', { chat: B, text: 'n ' + i })).error, undefined); await settled(instance, B); } assert.match((await a.tool('send_chat', { chat: B, text: 'held' })).sent, /^not yet/); assert.equal((await asks(instance)).length, 1); };
  await full();
  // In the other chat: the sender gets a turn that says so.
  await say(instance, B, 'yes, keep going');
  await until(instance, (e) => e.conversation === A && e.type === 'user' && e.data.text?.includes(`The user wrote in chat ${B}`) && e.data.text.includes('was not sent'));
  assert.deepEqual(await asks(instance), []);
  await settled(instance, A); await settled(instance, B);
  // In the sender's own chat: told with the user's message, in the one turn.
  await full();
  const at = await now(instance);
  await say(instance, A, 'carry on'); await settled(instance, A);
  assert.deepEqual(await asks(instance), []);
  const got = (await events(instance, A)).filter((e) => e.cursor > at);
  assert.ok(JSON.stringify(got).includes('The user wrote in this chat, so you and chat ' + B), JSON.stringify(got));
  assert.equal(got.filter((e) => e.type === 'user').length, 1);
  assert.equal((await a.tool('send_chat', { chat: B, text: 'again' })).sent, 'started a turn');
  assert.ok(!(await users(instance, B)).some((e) => e.data.text === 'held'));
});

test('links: a worker reaches its lead no more than before when the user links the two', { timeout: 180000 }, async (t) => {
  const instance = await start(t);
  await call(instance, '/file-protection', 'POST', { on: false });
  const lead = await agent(t, instance, { title: 'Lead' });
  await settled(instance, lead.conversation);
  const made = await lead.tool('open_chat', { text: 'mcp', title: 'Kid' }); assert.ok(made.chat, JSON.stringify(made));
  const kid = await connect(t, instance, made.chat);
  await settled(instance, kid.conversation);
  const tries = async () => [(await kid.tool('read_chat', { chat: lead.conversation })).error, (await kid.tool('wait_chat', { chat: lead.conversation })).error, (await kid.tool('send_chat', { chat: lead.conversation, text: 'x', when: 'steer' })).error, (await kid.tool('list_chats')).chats.some((c) => c.id === lead.conversation)];
  const before = await tries();
  assert.deepEqual(before, ['chat-not-found', 'chat-not-found', 'chat-not-found', false]);
  assert.equal((await say(instance, lead.conversation, 'use @it', { links: [kid.conversation] })).status, 202);
  await settled(instance, lead.conversation);
  assert.deepEqual(await linksOf(instance, lead.conversation), [kid.conversation]);
  assert.deepEqual(await tries(), before);
  assert.ok(!JSON.stringify(await events(instance, lead.conversation)).includes('the user linked this chat'), 'told of a right it does not have');
});

test('links: a refused message links nothing; a correction of a waiting message is not one more; a restart keeps the user first', { timeout: 240000 }, async (t) => {
  let { instance, a, A, B, link } = await two(t);
  let at = await now(instance);
  await say(instance, A, 'late');
  await until(instance, (e) => e.conversation === A && e.type === 'user' && e.data.text === 'late', at);
  assert.equal((await say(instance, A, 'x', { links: [B], when: 'idle' })).status, 409);
  assert.deepEqual(await linksOf(instance, A), []);
  await settled(instance, A);
  await link();
  for (let i = 0; i < 5; i++) { await a.tool('send_chat', { chat: B, text: 'n ' + i }); await settled(instance, B); }
  at = await now(instance);
  await say(instance, B, 'slow');
  await until(instance, (e) => e.conversation === B && e.data?.content?.text === 'working', at);
  // The user's word above set the count to 0: six wait, the last corrected.
  let last;
  for (let i = 0; i < 6; i++) last = await a.tool('send_chat', { chat: B, text: 'wait ' + i });
  const fixed = await a.tool('send_chat', { chat: B, text: 'corrected', replaces: last.held });
  assert.equal(fixed.replaced, last.held, JSON.stringify(fixed));
  await say(instance, B, 'mine first', { when: 'queue' });
  instance.child.kill('SIGTERM');
  await once(instance.child, 'exit');
  instance = await restart(t, instance, 'state-2');
  await until(instance, (e) => e.conversation === B && e.type === 'user' && e.data.text?.includes('corrected'));
  const texts = (await users(instance, B)).filter((e) => e.cursor > at).map((e) => e.data.text);
  assert.ok(texts.findIndex((x) => x.includes('mine first')) < texts.findIndex((x) => x.includes('wait 0')), JSON.stringify(texts));
  assert.ok(!texts.some((x) => x.includes('wait 5')), 'the old wording went too');
});
