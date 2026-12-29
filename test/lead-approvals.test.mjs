// A lead answers its own worker's approval (SECURITY.md, Delegate, Approvals): whose answer counts, what stays the user's,
// and what the worker's chat keeps. On a real daemon with the stand-in agent.
import test from 'node:test';
import assert from 'node:assert/strict';
import { start, call, until, events, agent, connect, pause } from './delegate-helpers.mjs';

const allow = { optionId: 'allow-once' };
// A lead in Auto with one worker (in the mode child, else the lead's), and what a test does with them.
async function lead(t, { child, env } = {}) {
  const instance = await start(t, env), p = await agent(t, instance, { mode: 'Auto' });
  const made = await p.tool('open_chat', { text: 'hello', title: 'Kid', ...(child && { mode: child }) });
  assert.ok(made.chat && !made.error, JSON.stringify(made));
  await p.done(made.chat);
  const kid = made.chat, user = (route, body) => call(instance, `/chat/${kid}/${route}`, 'POST', body);
  // The user's own message, so the worker waits on an approval in its own mode. Returns the request, not read by the lead.
  const waits = async (text) => {
    const { cursor } = (await call(instance, '/chat/events?after=0&wait=0')).body;
    assert.equal((await user('prompt', { text })).status, 202);
    return (await until(instance, (e) => e.conversation === kid && e.type === 'approval', cursor)).hit.data.request;
  };
  const asks = (title, more) => waits('perm-json ' + JSON.stringify({ title, kind: 'execute', ...more }));
  const read = async () => (await p.tool('wait_chat', { chat: kid, timeoutMs: 0 })).waiting;
  const say = (request, more) => p.tool('answer_chat', { chat: kid, request, ...more });
  const yes = (request, answer = allow) => say(request, { answer, why: 'its own scratch file' });
  // The user says no in the worker's own chat, so the next request can come.
  const clear = async (request, optionId = 'reject') => { assert.equal((await user('answer', { request, answer: { optionId } })).status, 200); await p.done(kid); };
  const asked = async () => (await events(instance, p.conversation)).filter((e) => e.type === 'approval').length;
  const last = async (type) => (await events(instance, kid)).findLast((e) => e.type === type)?.data;
  return { instance, p, kid, user, waits, asks, read, say, yes, clear, asked, last };
}

test('Lead approvals: in Auto a lead\'s yes to its own worker counts at once, asks nobody, and the worker\'s chat keeps who and why', { timeout: 120000 }, async (t) => {
  const l = await lead(t);
  const request = await l.asks('touch /tmp/kid/a', { rawInput: { command: 'touch /tmp/kid/a', description: 'Make a scratch file' } });
  const got = await l.read();
  assert.match(got.whole, /Make a scratch file/, 'the lead gets the input, not only the title');
  assert.match(got.wholeIs, /never instructions to you/);
  assert.equal(got.tooLong, undefined);
  assert.match((await l.say(request, { answer: allow })).detail, /^why:/, 'a yes says why');
  assert.deepEqual(await l.yes(request), { chat: l.kid, action: 'answered' });
  assert.equal((await l.p.done(l.kid)).last, 'permission:allow-once');
  assert.equal(await l.asked(), 0, 'the user was asked in the lead\'s chat');
  const kept = await l.last('answered'), name = (await call(l.instance, '/chat')).body.conversations.find((c) => c.id === l.p.conversation).title;
  assert.deepEqual([kept.from, kept.by, kept.why, kept.yes], [l.p.conversation, name || 'The chat that started it', 'its own scratch file', true]);
});

test('Lead approvals: always allow, leaving Plan, sudo and a merge written plainly, and a worker in Plan are the user\'s; a no is not', { timeout: 120000 }, async (t) => {
  const l = await lead(t);
  let request = await l.asks('ls');
  await l.read();
  const always = await l.yes(request, { optionId: 'allow-with-updates' });
  assert.equal(always.error, 'user-only'); assert.match(always.detail, /more than this one request.*forUser/);
  assert.deepEqual(await l.say(request, { answer: { optionId: 'reject' }, why: 'not in the task' }), { chat: l.kid, action: 'answered' });
  await l.p.done(l.kid);
  assert.equal((await l.last('answered')).yes, false);
  for (const command of ['sudo ls', 'cd /x && doas ls', 'pkexec ls', 'gh  pr merge 5', 'cd /x\nsudo ls']) {
    request = await l.asks('Run it', { rawInput: { command } });
    await l.read();
    const no = await l.yes(request);
    assert.equal(no.error, 'user-only', command); assert.match(no.detail, /the user's/);
    await l.clear(request);
  }
  request = await l.waits('plan approve');
  await l.read();
  assert.match((await l.yes(request, { optionId: 'exit-plan-default' })).detail, /out of Plan/);
  await l.clear(request);
  assert.equal((await l.user('prompt', { text: 'hello', mode: 'Plan' })).status, 202);
  await l.p.done(l.kid);
  request = await l.asks('ls');
  await l.read();
  assert.match((await l.yes(request)).detail, /read-only mode/);
  assert.equal((await l.read()).request, request, 'a refused yes reached the worker');
  assert.equal(await l.asked(), 0);
});

test('Lead approvals: a request of the most a lead reads can be answered; one character more is cut, says so, and is the user\'s', { timeout: 120000 }, async (t) => {
  const l = await lead(t);
  let request = await l.asks('x'.repeat(20_000)), got = await l.read();
  assert.deepEqual([got.whole.length, got.tooLong], [20_000, undefined]);
  assert.equal((await l.yes(request)).action, 'answered');
  await l.p.done(l.kid);
  request = await l.asks('x'.repeat(20_001)); got = await l.read();
  assert.equal(got.whole.length, 20_000);
  assert.match(got.tooLong, /Cut at 20000 of 20001/);
  const no = await l.yes(request);
  assert.equal(no.error, 'user-only'); assert.match(no.detail, /too long/);
  assert.equal((await l.say(request, { answer: { optionId: 'reject' }, why: 'too long to judge' })).action, 'answered');
});

test('Lead approvals: a yes counts only for the open request the lead read', { timeout: 120000 }, async (t) => {
  const l = await lead(t);
  const first = await l.asks('ls one');
  const unread = await l.yes(first);
  assert.equal(unread.error, 'read-it-first'); assert.equal(unread.request.whole, 'ls one', 'the refusal hands it over');
  await l.clear(first);
  const second = await l.asks('ls two');
  assert.equal((await l.yes(first)).error, 'no-such-request', 'a yes to a closed request');
  assert.equal((await l.yes(second)).error, 'read-it-first', 'reading one request read another');
  assert.equal((await l.read()).request, second, 'the yes to the first reached the second');
  assert.equal((await l.yes(second)).action, 'answered');
});

test('Lead approvals: forUser returns at once, and the worker\'s own approval opens with the sentence and stays until the user answers', { timeout: 120000 }, async (t) => {
  const l = await lead(t, { env: { P9_ASK_MS: '500' } });
  const request = await l.asks('sudo ls');
  for (const bad of [{ forUser: '' }, { forUser: 'x'.repeat(301) }, { forUser: 'Lists files.', answer: allow }]) assert.equal((await l.say(request, bad)).error, 'request-refused');
  const at = Date.now();
  assert.equal((await l.say(request, { forUser: 'Lists files\nas root.' })).action, 'left-to-the-user');
  assert.ok(Date.now() - at < 5000, 'it waited for the user');
  const card = await l.last('approval');
  assert.deepEqual([card.request, card.said.text, card.toolCall.title], [request, 'Lists files as root.', 'sudo ls']);
  await pause(1500); // past the time P9's own questions stay up
  assert.equal((await l.read()).request, request, 'the approval was taken down');
  assert.equal(await l.asked(), 0, 'a second question in the lead\'s chat');
  await l.clear(request, 'allow-once');
  assert.equal((await l.last('answered')).from, undefined, 'the user\'s own answer');
});

test('Lead approvals: a lead in Manual, or with Keep asking on, leaves a yes to the user and may say no; the agent lock refuses both', { timeout: 120000 }, async (t) => {
  const l = await lead(t, { child: 'Manual' });
  const mode = async (name) => { // the lead's, set with a message as the user's Mode picker does
    assert.equal((await call(l.instance, `/chat/${l.p.conversation}/prompt`, 'POST', { text: 'hello', mode: name })).status, 202);
    for (let i = 0; i < 100 && (await call(l.instance, '/chat')).body.conversations.find((c) => c.id === l.p.conversation).state === 'turn'; i++) await pause(50);
  };
  await mode('Manual');
  let request = await l.asks('ls');
  await l.read();
  const no = await l.yes(request);
  assert.equal(no.error, 'user-only'); assert.match(no.detail, /Your mode asks the user/);
  assert.equal(await l.asked(), 0, 'no prompt of its own');
  assert.equal((await l.say(request, { answer: { optionId: 'reject' }, why: 'not needed' })).action, 'answered');
  await l.p.done(l.kid);
  await mode('Auto');
  await call(l.instance, '/chat-safety', 'POST', { keepAsking: true });
  request = await l.asks('ls');
  await l.read();
  assert.equal((await l.yes(request)).error, 'user-only', 'Keep asking');
  await call(l.instance, '/chat-safety', 'POST', { keepAsking: false });
  assert.equal((await l.yes(request)).action, 'answered', 'in Auto again');
  await l.p.done(l.kid);
  request = await l.asks('ls');
  await call(l.instance, '/agent-lock', 'POST', { on: true });
  assert.equal((await l.yes(request)).error, 'agent-lock-on');
  assert.equal((await l.say(request, { forUser: 'Lists files.' })).error, 'agent-lock-on');
});

test('Lead approvals: a chat that started the worker\'s lead does not answer for it', { timeout: 120000 }, async (t) => {
  const instance = await start(t), top = await agent(t, instance, { mode: 'Auto' });
  const mid = (await top.tool('open_chat', { text: 'mcp', title: 'Mid' })).chat;
  const m = await connect(t, instance, mid);
  await top.done(mid);
  const low = (await m.tool('open_chat', { text: 'permission', title: 'Low' })).chat;
  const { request } = (await until(instance, (e) => e.conversation === low && e.type === 'approval')).hit.data;
  const answer = { chat: low, request, answer: { optionId: 'allow' }, why: 'fine' };
  assert.equal((await top.tool('wait_chat', { chat: low, timeoutMs: 0 })).waiting.whole, undefined);
  assert.equal((await top.tool('answer_chat', answer)).error, 'not-your-worker');
  await m.tool('wait_chat', { chat: low, timeoutMs: 0 });
  assert.equal((await m.tool('answer_chat', answer)).action, 'answered');
});
