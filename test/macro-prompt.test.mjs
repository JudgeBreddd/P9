// U11 prompt macros on the real daemon and the fake agent (#645 B2-B5): a send goes only as the entry is now, gets a turn of
// its own, and is the last-run one only once its message is recorded; a malformed id is refused without holding Stop All.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { DatabaseSync } from 'node:sqlite';
import { daemon, http, authenticated, restart } from './helpers.mjs';
import { fake, until, pause } from './delegate-helpers.mjs';

const call = (instance, route, method = 'GET', body) => http({ socketPath: instance.credentials.socketPath, route, method,
  headers: { ...authenticated(instance.credentials), ...(body === undefined ? {} : { 'content-type': 'application/json', 'x-p9-op': randomUUID() }) },
  body: body === undefined ? undefined : JSON.stringify(body) }).then((r) => ({ status: r.status, body: r.text ? JSON.parse(r.text) : {} }));

test('#645 prompt macros on the real daemon: revision checks, a turn of their own, the last-run mark, malformed ids', { timeout: 240000 }, async (t) => {
  let instance = await daemon(t, undefined, false, async () => ({ args: ['--acp-override', fake] }));
  const project = (await call(instance, '/projects', 'POST', { name: 'Shop', work: { kind: 'p9' } })).body.project.id;
  const chat = (await call(instance, '/chat', 'POST', { provider: 'claude', project })).body.conversation;
  const ids = { a: randomUUID(), b: randomUUID(), c: randomUUID(), d: randomUUID(), e: randomUUID() };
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
  // The user events after from (the gate's own and P9's own turns left out), once n are in and every turn has ended, as
  // [text, macro]. P9's own: the context turn a /goal gets first when P9 has something due (the gates' go file is in the
  // project's files, so its note is due after a gate).
  const users = async (from, n) => { let got = [];
    for (const end = Date.now() + 15000; Date.now() < end; await pause(200)) {
      const all = (await call(instance, `/chat/events?after=${from}&wait=0&only=${chat}`)).body.events;
      got = all.filter((e) => e.type === 'user' && e.data.text !== 'gate' && e.data.from !== 'p9');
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

  await t.test('#645 fresh 3: a "/goal status" prompt macro runs: it asks for the current goal (a bare /goal) and is the Last run', async () => {
    assert.equal((await save('e', '/goal status')).status, 200);
    const from = await now(), sent = await send('e');
    assert.ok(sent.status < 300, 'the macro was refused: ' + JSON.stringify(sent.body));
    assert.deepEqual([(await users(from, 1)), (await list()).last], [[['/goal', ids.e]], ids.e]);
    // Anything else sent then is P9's context turn ahead of the /goal, never a second copy of the macro.
    const own = (await call(instance, `/chat/events?after=${from}&wait=0&only=${chat}`)).body.events.filter((e) => e.type === 'user' && e.data.from === 'p9');
    assert.deepEqual(own.map((e) => [e.data.text.startsWith('[P9: context for the user'), e.data.macro]), own.length ? [[true, undefined]] : [], JSON.stringify(own.map((e) => e.data)));
  });

  // #645 Redesign B: checked once, when it arrives; from then on it goes as the text that was clicked, like a typed queued message.
  await t.test('#645 R2-1 (Redesign B): a queued prompt macro whose chat moved project before it ran still sends, and marks the Last run of the project it was sent from', async () => {
    const other = (await call(instance, '/projects', 'POST', { name: 'Garden', work: { kind: 'p9' } })).body.project.id;
    const from = await gate();
    assert.equal((await send('b', { when: 'queue' })).status, 202);
    assert.equal((await call(instance, `/chat/${chat}/project`, 'POST', { project: other })).status, 200);
    go();
    try {
      await users(from, 1); const got = await trail(from); // users: once its turn has ended too, so the move back is not refused
      assert.deepEqual([got, (await list()).last, (await call(instance, `/projects/${other}/macros`)).body.last ?? null],
        [[['user', ids.b]], ids.b, null], 'it was refused, or the Last run went to the project it moved to');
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

// The Last run mark is written with its message in one transaction; when that joint write fails, the message is still
// recorded once on its own (the message matters, the mark is a label), and the mark is left as it was.
test('a prompt macro whose Last run write fails is still recorded once, without the mark', { timeout: 120000 }, async (t) => {
  const instance = await daemon(t, undefined, false, async () => ({ args: ['--acp-override', fake] }));
  const project = (await call(instance, '/projects', 'POST', { name: 'Shop', work: { kind: 'p9' } })).body.project.id;
  const chat = (await call(instance, '/chat', 'POST', { provider: 'claude', project })).body.conversation;
  const id = randomUUID();
  assert.equal((await call(instance, `/projects/${project}/macros/${id}`, 'PUT', { name: 'A', kind: 'prompt', text: 'Macro A' })).status, 200);
  const list = async () => (await call(instance, `/projects/${project}/macros`)).body;
  const db = new DatabaseSync(path.join(instance.directory, '.local', 'state', 'p9-foundation', 'p9.db'), { timeout: 5000 }); t.after(() => db.close());
  db.exec("CREATE TRIGGER no_mark BEFORE INSERT ON prefs WHEN NEW.key LIKE 'macro-last:%' BEGIN SELECT RAISE(ABORT, 'mark refused'); END");
  const send = async () => { const from = (await call(instance, '/chat/events?after=0&wait=0')).body.cursor;
    assert.ok((await call(instance, `/chat/${chat}/prompt`, 'POST', { text: 'Macro A', macro: id, rev: (await list()).macros[0].rev })).status < 300);
    await until(instance, (e) => e.conversation === chat && e.type === 'turn-end', from);
    return (await call(instance, `/chat/events?after=${from}&wait=0&only=${chat}`)).body.events.filter((e) => e.type === 'user').map((e) => [e.data.text, e.data.macro]); };
  assert.deepEqual(await send(), [['Macro A', id]], 'the message is recorded once, with its macro');
  assert.equal((await list()).last ?? null, null, 'the failed mark left no Last run');
  db.exec('DROP TRIGGER no_mark');
  assert.deepEqual(await send(), [['Macro A', id]]);
  assert.equal((await list()).last, id, 'with the write working again, the mark lands with the message');
});
