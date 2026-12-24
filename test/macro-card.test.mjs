// Prompt macros and the goal line on the real daemon and the fake agent: a prompt macro sent with its id carries it and becomes
// the project's last run, even when it was queued and its chat moved before it ran; the goal line is kept for the chat and never
// sent. /next's card, its split button and goal box are next-live's and next-live-3's card tests.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync } from 'node:fs';
import { rm, writeFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { daemon, http, authenticated, root } from './helpers.mjs';

const fake = path.join(root, 'test/fake-acp-agent.mjs');
const call = (instance, route, method = 'GET', body) => http({ socketPath: path.join(instance.state, 'daemon.sock'), route, method,
  headers: { ...authenticated(instance.credentials), ...(body === undefined ? {} : { 'content-type': 'application/json', 'x-p9-op': randomUUID() }) },
  body: body === undefined ? undefined : JSON.stringify(body) }).then((r) => ({ status: r.status, body: r.text ? JSON.parse(r.text) : {} }));
const until = async (fn, what, ms = 15000) => { for (const end = Date.now() + ms; !(await fn()); await new Promise(r => setTimeout(r, 200))) assert.ok(Date.now() < end, what); };

test('a prompt macro sent with its id carries it and becomes the last run, also queued and after its chat moved; the goal line is kept, never sent', { timeout: 120000 }, async (t) => {
  const instance = await daemon(t, undefined, false, async () => ({ args: ['--acp-override', fake] }));
  const project = (await call(instance, '/projects', 'POST', { name: 'Shop', work: { kind: 'p9' } })).body.project.id;
  const chat = (await call(instance, '/chat', 'POST', { provider: 'claude', project })).body.conversation;
  const ask = randomUUID(), build = randomUUID();
  assert.equal((await call(instance, `/projects/${project}/macros/${ask}`, 'PUT', { name: 'Review diff', kind: 'prompt', text: 'Review the open diff' })).status, 200);
  assert.equal((await call(instance, `/projects/${project}/macros/${build}`, 'PUT', { name: 'Build', kind: 'command', command: 'true' })).status, 200);
  // The route's own checks: a macro id that is not an id is refused; Output of a macro not running is 409.
  assert.equal((await call(instance, `/chat/${chat}/prompt`, 'POST', { text: 'x', macro: 'not-an-id' })).status, 400);
  assert.equal((await call(instance, `/chat/${chat}/macros/${build}/output`, 'POST', {})).body.error, 'not-running');

  await t.test('the goal line is kept for the chat; a control character is refused and the saved line stays', async () => {
    assert.ok((await call(instance, `/chat/${chat}/goal-line`, 'POST', { text: 'Ship the card' })).status < 300);
    assert.equal((await call(instance, `/chat/${chat}/macro-runs`)).body.goal, 'Ship the card');
    assert.ok((await call(instance, `/chat/${chat}/goal-line`, 'POST', { text: 'Ship\u0007it' })).status >= 400, 'a control character was saved');
    assert.equal((await call(instance, `/chat/${chat}/macro-runs`)).body.goal, 'Ship the card');
  });

  await t.test('a prompt macro sent with its id carries it, not the goal line, and becomes the last run', async () => {
    const rev = (await call(instance, `/projects/${project}/macros`)).body.macros.find(m => m.id === ask).rev;
    assert.ok((await call(instance, `/chat/${chat}/prompt`, 'POST', { text: 'Review the open diff', macro: ask, rev })).status < 300);
    let user;
    await until(async () => (user = (await call(instance, `/chat/events?after=0&wait=0&only=${chat}`)).body.events.find(e => e.type === 'user')), 'the prompt macro sent nothing');
    assert.deepEqual([user.data.text, user.data.macro], ['Review the open diff', ask], 'the send does not carry its macro');
    assert.equal(JSON.stringify(user.data).includes('Ship the card'), false, 'the goal line went to the agent');
    // The last-run mark is written once the prompt route has its answer, just after the user event.
    await until(async () => (await call(instance, `/projects/${project}/macros`)).body.last === ask, 'the prompt macro is not the last-run one');
  });

  await t.test('a queued prompt macro that runs after its chat moved is the last run of the project it was sent from', async () => {
    const note = randomUUID();
    assert.equal((await call(instance, `/projects/${project}/macros/${note}`, 'PUT', { name: 'Note', kind: 'prompt', text: 'Note the plan' })).status, 200);
    await until(async () => (await call(instance, `/chat/events?after=0&wait=0&only=${chat}`)).body.events.some(e => e.type === 'turn-end'), 'the first turn did not end');
    // The chat busy (the fake agent waits for a go file), Note queued behind its turn, then the chat moved to Yard.
    const from = (await call(instance, '/chat/events?after=0&wait=0')).body.cursor;
    assert.ok((await call(instance, `/chat/${chat}/prompt`, 'POST', { text: 'gate' })).status < 300);
    await until(async () => (await call(instance, `/chat/events?after=${from}&wait=0&only=${chat}`)).body.events.some(e => e.data?.content?.text === 'gating'), 'the gate turn did not start');
    const rev = (await call(instance, `/projects/${project}/macros`)).body.macros.find(m => m.id === note).rev;
    assert.equal((await call(instance, `/chat/${chat}/prompt`, 'POST', { text: 'Note the plan', macro: note, rev, when: 'queue' })).status, 202);
    const yard = (await call(instance, '/projects', 'POST', { name: 'Yard', work: { kind: 'p9' } })).body.project.id;
    assert.equal((await call(instance, `/chat/${chat}/project`, 'POST', { project: yard })).status, 200);
    const dirs = [instance.workspace, ...readdirSync(instance.directory, { recursive: true }).filter(f => f.endsWith(path.join('projects', project, 'files'))).map(f => path.join(instance.directory, f))];
    await Promise.all(dirs.map(d => writeFile(path.join(d, 'go'), '')));
    try {
      await until(async () => (await call(instance, `/projects/${project}/macros`)).body.last === note, 'Note did not become Shop\'s last run');
      assert.notEqual((await call(instance, `/projects/${yard}/macros`)).body.last, note, 'Note became the last run of the project the chat moved to');
    } finally {
      for (const end = Date.now() + 15000; Date.now() < end && (await call(instance, `/chat/events?after=${from}&wait=0&only=${chat}`)).body.events.filter(e => e.type === 'turn-end').length < 2; await new Promise(r => setTimeout(r, 200)));
      await Promise.all(dirs.map(d => rm(path.join(d, 'go'), { force: true })));
    }
  });
});
