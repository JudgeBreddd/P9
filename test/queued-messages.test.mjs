// A user's messages sent while the agent worked never reached it (a release blocker): a coordinator's background
// tasks kept it working with no turn-end for 8 h, and P9 held them for that end. The daemon half, on the fake agent:
// what /next draws from these events is tested in next-live and next-phone-2.
import test from 'node:test';
import assert from 'node:assert/strict';
import { writeFile } from 'node:fs/promises';
import path from 'node:path';
import { daemon, http, authenticated, root } from './helpers.mjs';

const fake = path.join(root, 'test/fake-acp-agent.mjs');
const raw = (instance, route, method = 'GET', body) => http({ socketPath: path.join(instance.state, 'daemon.sock'), route, method,
  headers: { ...authenticated(instance.credentials), ...(body === undefined ? {} : { 'content-type': 'application/json' }) },
  body: body === undefined ? undefined : JSON.stringify(body) }).then((result) => ({ status: result.status, body: JSON.parse(result.text) }));
const call = async (...a) => (await raw(...a)).body;
const events = async (instance, id) => {
  const all = [];
  for (let after = 0, page; (page = await call(instance, '/chat/events?after=' + after + '&only=' + id)).events.length; after = page.cursor) all.push(...page.events);
  return all;
};
const said = async (instance, id, type) => (await events(instance, id)).filter((e) => e.type === type);
const until = async (check, what, ms = 15000) => {
  for (const end = Date.now() + ms; Date.now() < end; await new Promise((resolve) => setTimeout(resolve, 200))) if (await check()) return;
  assert.fail('timed out: ' + what);
};

async function setup(t, files = []) {
  const instance = await daemon(t, undefined, false, async () => ({ args: ['--acp-override', fake] }));
  for (const file of files) await writeFile(path.join(instance.workspace, file), '');
  const id = (await call(instance, '/chat', 'POST', { provider: 'claude' })).conversation;
  const send = (text, more = {}) => raw(instance, '/chat/' + id + '/prompt', 'POST', { text, ...more });
  await send('hello');
  const users = async () => (await said(instance, id, 'user')).map((e) => e.data.text);
  const agentSaid = async (text) => (await said(instance, id, 'update')).some((e) => e.data.content?.text?.includes(text)); // a run of chunks is stored as one event
  const ends = async () => (await said(instance, id, 'turn-end')).length;
  // What the daemon holds for the turn's end, as a window or phone that opens the chat now reads it: a hold ends when
  // a 'user' event carries its id (it went) or an 'unheld' names it.
  const held = async () => { const all = await events(instance, id);
    const gone = new Set(all.flatMap((e) => e.type === 'unheld' ? [e.data.id] : e.type === 'user' ? e.data.held ?? [] : []));
    return all.filter((e) => e.type === 'held' && !gone.has(e.data.id)).map((e) => e.data.text); };
  await until(async () => await ends() === 1, 'hello answered');
  return { instance, id, send, users, agentSaid, ends, held };
}

test('A message sent while the agent works on unprompted, with no turn-end, reaches it; one sent past its question declines it', { timeout: 120000 }, async (t) => {
  const { instance, id, send, users, agentSaid, ends } = await setup(t);
  // The turn ends, then the agent works on unprompted (each background task's report wakes it) and never reports an end.
  await send('background ask');
  await until(async () => await ends() === 2 && (await said(instance, id, 'update')).some((e) => e.data.toolCallId === 'bg-1'), 'unprompted work started');
  await send('first');
  await until(() => agentSaid('got:first'), 'first reached the unprompted work');
  // It asks meanwhile: a message declines the question and reaches the agent.
  await until(async () => (await said(instance, id, 'question')).length === 1, 'the agent asked');
  await send('second');
  await until(() => agentSaid('got:second'), 'second reached the agent past the question');
  assert.ok(await agentSaid('bg-ask:{"action":"cancel"}'), 'the agent saw the question declined');
  // The question card goes on the answered event: one, for this question.
  const [question] = await said(instance, id, 'question');
  assert.deepEqual((await said(instance, id, 'answered')).map((e) => e.data.request), [question.data.request], 'the declined question is answered');
  assert.deepEqual(await users(), ['hello', 'background ask', 'first', 'second']);
  assert.equal((await said(instance, id, 'held')).length, 0, 'nothing was held for a turn end that never comes');
});

test('An agent slow to answer steering (6 s, past the 5 s wait): the message reaches it once and is not queued; a late refusal is recorded with the text', { timeout: 120000 }, async (t) => {
  const { instance, id, send, users, agentSaid, ends } = await setup(t, ['slow-steering']);
  await send('slow');
  await until(async () => (await users()).length === 2 && await ends() === 1, 'slow turn running');
  const mid = await send('mid');
  assert.ok(mid.status === 200 || mid.status === 202, JSON.stringify(mid));
  assert.ok(!mid.body.held, 'not queued: ' + JSON.stringify(mid.body));
  const got = async () => (await said(instance, id, 'update')).map((e) => e.data.content?.text ?? '').join('').split('got:mid').length - 1;
  await until(async () => await got() === 1, 'mid reached the running turn');
  await call(instance, '/chat/' + id + '/cancel', 'POST');
  await until(async () => await ends() === 2, 'slow cancelled');
  await new Promise((resolve) => setTimeout(resolve, 2000));
  assert.deepEqual([await got(), await users()], [1, ['hello', 'slow', 'mid']], 'it went once, not again at the turn end');
  assert.equal((await said(instance, id, 'user')).at(-1).data.unconfirmed, true, 'recorded as sent, unconfirmed');
  assert.equal((await said(instance, id, 'steer-lost')).length, 0, 'no lost-message record: it landed');
  // The agent refuses the steering request after 6 s: the daemon records it with the text, so it never vanishes silently.
  await writeFile(path.join(instance.workspace, 'steering-refuses'), '');
  await send('slow');
  await until(async () => (await users()).length === 4 && await ends() === 2, 'second slow turn running');
  const late = await send('late');
  assert.ok(!late.body.held, 'late is not queued: ' + JSON.stringify(late.body));
  await until(async () => (await said(instance, id, 'steer-lost')).length === 1, 'the refusal is recorded', 20000);
  assert.deepEqual([(await said(instance, id, 'steer-lost')).map((e) => e.data.text), await agentSaid('got:late')], [['late'], false]);
  assert.equal(await ends(), 2, 'the turn still runs');
});

test('Queued messages wait in the daemon: a reader opening the chat sees them, each goes with its own files, take-back and send-now work', { timeout: 150000 }, async (t) => {
  const { instance, id, send, users, held } = await setup(t, ['no-steering']);
  const file = (name) => ({ files: [{ name, data: Buffer.from(name).toString('base64'), mimeType: 'text/plain' }] });
  await send('tools 8'); // 8 tool calls of 3 s: a turn that ends by itself
  await until(async () => (await users()).length === 2, 'the long turn started');
  const first = await send('first', file('one.txt')), second = await send('second', file('two.txt')), third = await send('third', file('three.txt'));
  for (const r of [first, second, third]) assert.ok(r.status === 202 && r.body.held, 'held: ' + JSON.stringify(r.body));
  assert.deepEqual(await held(), ['first', 'second', 'third']);
  // Take back: it leaves the hold, and the answer gives its text back for the box.
  const back = await raw(instance, '/chat/' + id + '/unhold', 'POST', { held: third.body.held });
  assert.deepEqual([back.status, back.body.text], [200, 'third'], JSON.stringify(back.body));
  assert.deepEqual(await held(), ['first', 'second'], 'a reader opening the chat now sees two');
  // Send now: the turn stops, second goes alone, and first follows at that turn's end.
  await raw(instance, '/chat/' + id + '/unhold', 'POST', { held: second.body.held, now: true });
  await until(async () => (await users()).length === 4, 'second sent now, first after it', 30000);
  const sent = (await said(instance, id, 'user')).slice(2).map((e) => [e.data.text, (e.data.files ?? []).map((f) => f.name)]);
  assert.deepEqual(sent, [['second', ['two.txt']], ['first', ['one.txt']]]);
  assert.deepEqual(await held(), []);
});

test('A message queued behind a turn that fails goes when the failure comes', { timeout: 120000 }, async (t) => {
  const { instance, id, send, users } = await setup(t, ['no-steering']);
  await send('slow fail');
  await until(async () => (await users()).length === 2, 'the failing turn started');
  const first = await send('first');
  assert.ok(first.status === 202 && first.body.held, 'first queued: ' + JSON.stringify(first.body));
  await until(async () => (await said(instance, id, 'error')).length === 1, 'the turn failed');
  await until(async () => (await users()).includes('first'), 'first sent after the failure', 10000);
  assert.deepEqual(await users(), ['hello', 'slow fail', 'first']);
});
