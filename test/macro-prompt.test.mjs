// U11 prompt macros on the real daemon and the fake agent (#645 B2-B5): a send goes only as the entry is now, gets a turn of
// its own, and is the last-run one only once its message is recorded; a malformed id is refused without holding Stop All.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { daemon, http, authenticated, restart } from './helpers.mjs';
import { fake, until, pause } from './delegate-helpers.mjs';

const call = (instance, route, method = 'GET', body) => http({ socketPath: instance.credentials.socketPath, route, method,
  headers: { ...authenticated(instance.credentials), ...(body === undefined ? {} : { 'content-type': 'application/json', 'x-p9-op': randomUUID() }) },
  body: body === undefined ? undefined : JSON.stringify(body) }).then((r) => ({ status: r.status, body: r.text ? JSON.parse(r.text) : {} }));

test('#645 prompt macros on the real daemon: revision checks, a turn of their own, the last-run mark, malformed ids', { timeout: 240000 }, async (t) => {
  let instance = await daemon(t, undefined, false, async () => ({ args: ['--acp-override', fake] }));
  const project = (await call(instance, '/projects', 'POST', { name: 'Shop', work: { kind: 'p9' } })).body.project.id;
  const chat = (await call(instance, '/chat', 'POST', { provider: 'claude', project })).body.conversation;
  const ids = { a: randomUUID(), b: randomUUID(), c: randomUUID(), d: randomUUID() };
  const save = (k, text = 'Macro ' + k.toUpperCase()) => call(instance, `/projects/${project}/macros/${ids[k]}`, 'PUT', { name: k.toUpperCase(), kind: 'prompt', text });
  for (const k of Object.keys(ids)) assert.equal((await save(k)).status, 200);
  const list = async () => (await call(instance, `/projects/${project}/macros`)).body;
  const revOf = async (k) => (await list()).macros.find((m) => m.id === ids[k]).rev;
  const say = (text, more = {}) => call(instance, `/chat/${chat}/prompt`, 'POST', { text, ...more });
  const send = async (k, more = {}) => say((await list()).macros.find((m) => m.id === ids[k]).text, { macro: ids[k], rev: await revOf(k), ...more });
  const now = async () => (await call(instance, '/chat/events?after=0&wait=0')).body.cursor;
  const ended = (from) => until(instance, (e) => e.conversation === chat && e.type === 'turn-end', from);
  let dirs;
  const gate = async () => { for (const dir of dirs ?? []) fs.rmSync(path.join(dir, 'go'), { force: true });
    const from = await now(); assert.ok((await say('gate')).status < 300);
    await until(instance, (e) => e.conversation === chat && e.data?.content?.text === 'gating', from);
    // The agent's process folder, and an In P9 chat's own: its project's files/, beside macros.json.
    dirs = [instance.workspace, ...fs.readdirSync(instance.directory, { recursive: true }).filter((f) => f.endsWith(path.join('projects', project, 'files'))).map((f) => path.join(instance.directory, f))];
    return from; };
  const go = () => { for (const dir of dirs) fs.writeFileSync(path.join(dir, 'go'), ''); };
  // The user events after from (the gate's own left out), once n are in and every turn has ended, as [text, macro].
  const users = async (from, n) => { let got = [];
    for (const end = Date.now() + 15000; Date.now() < end; await pause(200)) {
      const all = (await call(instance, `/chat/events?after=${from}&wait=0&only=${chat}`)).body.events;
      got = all.filter((e) => e.type === 'user' && e.data.text !== 'gate');
      if (got.length >= n && all.filter((e) => e.type === 'turn-end').length > got.length) break;
    }
    return got.map((e) => [e.data.text, e.data.macro]); };

  await t.test('#645 B5: a prompt macro goes only with its revision and as the entry is now; a removed one is refused', async () => {
    assert.equal((await say('Macro D', { macro: ids.d })).status, 400, 'a send with no revision was taken');
    assert.equal((await say('Macro D, edited in the box', { macro: ids.d, rev: await revOf('d') })).body.error, 'macro-changed', 'other text went as the macro');
    const old = await revOf('d');
    assert.equal((await save('d', 'Macro D v2')).status, 200);
    assert.equal((await say('Macro D', { macro: ids.d, rev: old })).body.error, 'macro-changed', 'the entry as it was before an edit went');
    const from = await now();
    assert.ok((await send('d')).status < 300, 'the entry as it is now was refused');
    await ended(from);
    assert.equal((await call(instance, `/projects/${project}/macros/${ids.d}`, 'DELETE')).status, 200);
    assert.equal((await say('Macro D v2', { macro: ids.d, rev: old })).body.error, 'unknown-macro', 'a removed macro was sent');
  });

  await t.test('#645 B3: a queued prompt macro gets a turn of its own, before or after an ordinary message', async () => {
    let from = await gate();
    assert.equal((await send('a', { when: 'queue' })).status, 202);
    assert.equal((await say('plain after A', { when: 'queue' })).status, 202);
    go();
    assert.deepEqual(await users(from, 2), [['Macro A', ids.a], ['plain after A', undefined]]);
    from = await gate();
    assert.equal((await say('plain before B', { when: 'queue' })).status, 202);
    assert.equal((await send('b')).status, 202, 'a prompt macro sent mid-turn was steered in'); // no when: what the card sends
    go();
    assert.deepEqual(await users(from, 2), [['plain before B', undefined], ['Macro B', ids.b]]);
  });

  await t.test('#645 B4: the last-run mark moves only when a macro\'s message is recorded, never on a refused or a taken-back send', async () => {
    let from = await now();
    assert.ok((await send('a')).status < 300);
    await ended(from);
    assert.equal((await list()).last, ids.a);
    const stale = await revOf('b');
    assert.equal((await save('b', 'Macro B v2')).status, 200);
    assert.equal((await say('Macro B', { macro: ids.b, rev: stale })).status, 409);
    assert.equal((await list()).last, ids.a, 'a refused send became the last run');
    from = await gate();
    const held = await send('c', { when: 'queue' });
    assert.equal(held.status, 202);
    assert.equal((await call(instance, `/chat/${chat}/unhold`, 'POST', { held: held.body.held })).status, 200);
    go();
    await ended(from);
    assert.equal((await list()).last, ids.a, 'a held send taken back became the last run');
  });

  // The chat's user and unheld events after from (the gate's left out), as [type, macro or why].
  const trail = async (from) => (await call(instance, `/chat/events?after=${from}&wait=0&only=${chat}`)).body.events.filter((e) => ['user', 'unheld'].includes(e.type) && e.data.text !== 'gate').map((e) => [e.type, e.data.macro ?? e.data.why]);

  await t.test('#645 R2-1: a queued prompt macro is checked where it gets its turn: its chat moved project meanwhile, it is refused there and no Last run moves', async () => {
    const other = (await call(instance, '/projects', 'POST', { name: 'Garden', work: { kind: 'p9' } })).body.project.id;
    const from = await gate(), before = (await list()).last;
    assert.equal((await send('a', { when: 'queue' })).status, 202);
    assert.equal((await call(instance, `/chat/${chat}/project`, 'POST', { project: other })).status, 200);
    go();
    let got = [];
    try {
      for (const end = Date.now() + 15000; Date.now() < end && !got.some(([type]) => type === 'unheld'); await pause(200)) got = await trail(from);
      await pause(1000); got = await trail(from);
      assert.deepEqual([got.filter(([, m]) => m !== undefined), (await call(instance, `/projects/${other}/macros`)).body.last ?? null, (await list()).last],
        [[['unheld', 'macro-changed']], null, before], 'the macro ran under the project it moved to, or marked a Last run');
    } finally { assert.equal((await call(instance, `/chat/${chat}/project`, 'POST', { project })).status, 200); } // back, so R2-6 runs in Shop either way
  });

  await t.test('#645 R2-6: a queued prompt macro keeps its id across a restart: it runs as that macro after it and is the Last run', async () => {
    const from = await gate();
    assert.equal((await send('c', { when: 'queue' })).status, 202);
    instance.child.kill('SIGTERM'); await once(instance.child, 'exit'); instance = await restart(t, instance, 'state-2');
    let got = [];
    for (const end = Date.now() + 30000; Date.now() < end && !got.some(([type]) => type === 'user'); await pause(200)) got = await trail(from);
    assert.deepEqual([got.filter(([type]) => type === 'user'), (await list()).last], [[['user', ids.c]], ids.c], 'after the restart it went as plain text, or not as the Last run');
  });

  await t.test('#645 B2: a macro id that is not a string is refused, and Stop All still answers', async () => {
    const got = [];
    for (const macro of [{ toString: 1 }, [ids.a], 7]) got.push((await say('Macro A', { macro, rev: await revOf('a') })).status);
    const stop = await Promise.race([call(instance, '/stop-all', 'POST', {}), pause(15000).then(() => 'hung')]);
    assert.deepEqual([got, stop === 'hung' ? 'hung' : 'answered'], [[400, 400, 400], 'answered'], 'a malformed id was taken, or held Stop All');
  });
});
