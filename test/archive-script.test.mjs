// A sprint script's note or prompt never reaches the agent of a chat archived after it was sent: it is checked again, with
// no await before the agent, at every place a message goes in (a start's note read, its dispatch, a steer), so a queued
// turn, a pause and Resume, a parked note and a restart's kept records all meet it. The owner's own messages still go.
// And Archive writes its flag and its ledger event in one transaction.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { once } from 'node:events';
import { execFileSync } from 'node:child_process';
import { DatabaseSync } from 'node:sqlite';
import { daemon, http, authenticated, root, ledgerPath, restart } from './helpers.mjs';
import { start, until, events as eventsOf, pause } from './delegate-helpers.mjs';
import { CATALOG } from '../apps/server/agents.mjs';

const call = (instance, route, method = 'GET', body) => http({ socketPath: instance.credentials.socketPath, route, method,
  headers: { ...authenticated(instance.credentials), ...(body === undefined ? {} : { 'content-type': 'application/json' }) }, body: body === undefined ? undefined : JSON.stringify(body) })
  .then((result) => ({ ...result, body: result.text ? JSON.parse(result.text) : null }));
const say = (socketPath, token, body) => http({ socketPath, route: '/script', method: 'POST',
  headers: { 'content-type': 'application/json', 'x-p9-script': token }, body: JSON.stringify(body) })
  .then((result) => ({ status: result.status, body: result.text ? JSON.parse(result.text) : null }));
const wait = async (check, what, tries = 150) => { for (let i = 0; i < tries; i += 1) { const v = await check(); if (v) return v; await new Promise((r) => setTimeout(r, 200)); } assert.fail('timed out: ' + what); };
async function attach(t, events, conversation) {
  const hit = await wait(async () => (await events(conversation)).find((e) => e.data?.content?.text?.startsWith('mcp:')), 'the mcp reply of ' + conversation);
  const { Client } = await import('../node_modules/.pnpm/node_modules/@modelcontextprotocol/sdk/dist/esm/client/index.js');
  const { StdioClientTransport } = await import('../node_modules/.pnpm/node_modules/@modelcontextprotocol/sdk/dist/esm/client/stdio.js');
  const [one] = JSON.parse(hit.data.content.text.slice(4));
  const client = new Client({ name: 'p9-test', version: '1' });
  await client.connect(new StdioClientTransport({ command: one.command, args: one.args, env: Object.fromEntries(one.env.map(({ name, value }) => [name, value])) }));
  t.after(() => client.close());
  return { tool: async (name, args = {}) => JSON.parse((await client.callTool({ name, arguments: args })).content[0].text) };
}
const SCRIPT = (name) => `[P9: from sprint script ${name}, not from the user.]\n\n`;

test('archive: a sprint script\'s message to a chat archived after it was sent never reaches the agent, on every path; the owner\'s still go', { timeout: 300000 }, async (t) => {
  // P9_NOTE_MS: a start's project-note read takes 1.5 s. P9_SHELL_START_MS: its start snapshot, which a steer waits for, takes
  // 3 s, so the archive in part 5 comes before its end on a slow machine too.
  const instance = await daemon(t, undefined, false, async () => ({ args: ['--acp-override', path.join(root, 'test/fake-acp-agent.mjs')], env: { P9_NOTE_MS: '1500', P9_SHELL_START_MS: '3000' } }));
  await call(instance, '/delegation', 'POST', { start: 'agent' });
  await call(instance, '/file-protection', 'POST', { on: false });
  const events = async (id) => (await call(instance, '/chat/events?after=0&only=' + id)).body.events;
  const repo = path.join(instance.workspace, 'repo');
  fs.mkdirSync(repo);
  execFileSync('git', ['-C', repo, 'init', '-q', '-b', 'main']);
  fs.writeFileSync(path.join(repo, 'a.txt'), 'a\n');
  execFileSync('git', ['-C', repo, 'add', '-A']);
  execFileSync('git', ['-C', repo, '-c', 'user.name=t', '-c', 'user.email=t@example.invalid', 'commit', '-qm', 'a']);
  const project = (await call(instance, '/projects', 'POST', { name: 'Kept', work: { kind: 'new', parent: '', name: 'kept' } })).body.project.id;
  const s = (await call(instance, '/projects/' + project + '/sprints', 'POST', { title: 'Archive' })).body, sprint = s.sprint;
  fs.writeFileSync(path.join(s.folder, 'sprint.md'), '# Plan\n\n- [ ] a1: a piece. Role: w1.\n');
  const roles = (keys) => fs.writeFileSync(path.join(s.folder, 'roles.json'), JSON.stringify({ folder: 'repo', roles: keys.map((key) => ({ key, provider: 'claude', model: CATALOG[0].ladder[0], effort: 'low' })) }));
  roles(['lead']);
  fs.writeFileSync(path.join(s.folder, 'roles/lead.work.md'), 'mcp');
  fs.copyFileSync(path.join(root, 'test/fixtures/script-say-hook.mjs'), path.join(s.folder, 'say-hook.mjs'));
  fs.writeFileSync(path.join(s.folder, 'hooks.json'), JSON.stringify({ scripts: [{ name: 'say', command: process.execPath + ' say-hook.mjs', point: 'sprint-start' }] }));
  const starter = (await call(instance, '/chat', 'POST', { provider: 'claude', project })).body.conversation;
  await call(instance, `/chat/${starter}/prompt`, 'POST', { text: 'mcp', mode: 'Auto' });
  const S = await attach(t, events, starter);
  const going = S.tool('start_sprint', { sprint });
  const ask = await wait(async () => (await events(starter)).find((e) => e.type === 'approval'), 'the start question');
  await call(instance, `/chat/${starter}/answer`, 'POST', { request: ask.data.request, answer: { optionId: 'allow' } });
  assert.equal((await going).error, undefined);
  roles(['lead', 'w1']);
  const L = await attach(t, events, sprint);
  const worker = (await L.tool('open_chat', { text: 'cwd', key: 'w1' })).chat;
  assert.ok(worker);
  const env = await wait(() => { const f = path.join(s.folder, 'script-env.json'); return fs.existsSync(f) && JSON.parse(fs.readFileSync(f, 'utf8')); }, 'the script\'s environment');
  const send = (action, text) => say(env.socket, env.token, { action, chat: worker, text });
  const archive = async (archived) => assert.equal((await call(instance, `/chat/${worker}/archive`, 'POST', { archived })).status, 200);

  const state = async () => (await call(instance, '/chat')).body.conversations.find((c) => c.id === worker)?.state;
  const settle = () => wait(async () => ['idle', 'running', 'stopped'].includes(await state()), 'the worker idle'); // archived and quiet, it is stopped (the idle stop)
  const echoed = async (text) => (await events(worker)).some((e) => e.data?.content?.text?.startsWith('echo:') && e.data.content.text.includes(text));
  const userEvent = async (text) => (await events(worker)).some((e) => e.type === 'user' && JSON.stringify(e.data).includes(text));
  const refusedLater = (text) => wait(async () => (await events(worker)).some((e) => e.type === 'unheld' && e.data.why === 'chat-archived' && e.data.text?.includes(text)), 'handed back as chat-archived: ' + text);
  const cwd = (await wait(async () => (await events(worker)).findLast((e) => e.data?.content?.text?.startsWith('cwd:')), 'the worker\'s folder')).data.content.text.slice(4).replace(/^[a-z]+:/, '');
  const dirs = [...new Set([cwd, instance.workspace])];
  const put = (name, value = '') => { for (const dir of dirs) fs.writeFileSync(path.join(dir, name), value); };
  const drop = (name) => { for (const dir of dirs) fs.rmSync(path.join(dir, name), { force: true }); };
  const logged = (...files) => dirs.flatMap((dir) => files.map((f) => { try { return fs.readFileSync(path.join(dir, f), 'utf8'); } catch { return ''; } })).join('');
  put('log-prompts');
  await settle();

  // 1. Archived while the start reads the project note: refused before its user event, and the chat is left idle.
  const racing = send('prompt', 'archived during the note read');
  await wait(async () => (await state()) === 'turn', 'the prompt in its note read', 20);
  await archive(true);
  const raced = await racing;
  assert.deepEqual([raced.status, raced.body.error], [409, 'chat-archived'], JSON.stringify(raced.body));
  await settle();
  assert.equal(await userEvent('archived during the note read'), false, 'a user event for a prompt that never went');
  assert.equal(logged('prompts.log').includes('archived during the note read'), false, 'it reached the agent');

  // 2. Queued behind a running turn, then archived: handed back at the turn's end; the owner's queued message behind it goes.
  await archive(false);
  await call(instance, `/chat/${worker}/prompt`, 'POST', { text: 'gate' });
  await wait(async () => (await events(worker)).some((e) => e.data?.content?.text === 'gating'), 'the held turn');
  const behind = await send('prompt', 'queued behind a turn');
  assert.deepEqual([behind.status, behind.body.sent], [200, 'queued'], JSON.stringify(behind.body));
  assert.ok((await call(instance, `/chat/${worker}/prompt`, 'POST', { text: 'owner queued behind', when: 'queue' })).status < 300);
  await archive(true);
  put('go');
  await wait(() => echoed('owner queued behind'), 'the owner\'s queued message');
  await refusedLater('queued behind a turn');
  await settle();
  assert.equal(logged('prompts.log').includes('queued behind a turn'), false, 'the queued script prompt reached the agent');
  drop('go');

  // 3. Kept by the lead's pause, archived, then resumed: Resume hands it back instead of sending it.
  await archive(false);
  assert.equal((await L.tool('pause_sprint', {})).error, undefined);
  assert.equal((await send('prompt', 'kept by a pause')).status, 200);
  await archive(true);
  assert.equal((await L.tool('resume_sprint', {})).error, undefined);
  await refusedLater('kept by a pause');
  await pause(1500);
  assert.equal(logged('prompts.log').includes('kept by a pause'), false, 'Resume sent the kept script prompt to an archived chat');

  // 4. A script note parked for the next prompt, then archived: the owner's next prompt goes without it, and it is not kept.
  await archive(false);
  await settle();
  assert.equal((await send('note', 'a parked script note')).status, 200);
  await archive(true);
  assert.equal((await call(instance, `/chat/${worker}/prompt`, 'POST', { text: 'the owner after the parked note' })).status, 202);
  await wait(() => logged('prompts.log').includes('the owner after the parked note'), 'the owner\'s prompt at the agent');
  assert.equal(logged('prompts.log').includes('a parked script note'), false, 'the parked script note went with the owner\'s prompt');
  await refusedLater('a parked script note');
  const db = new DatabaseSync(ledgerPath(instance), { readOnly: true, timeout: 5000 });
  t.after(() => db.close());
  assert.equal(db.prepare('SELECT value FROM prefs WHERE key = ?').get('parked:' + worker)?.value?.includes('a parked script note') ?? false, false, 'its saved copy is still kept');
  await settle();

  // 5. A script note steered into a turn whose start snapshot still runs, archived in that wait: refused, not sent or parked.
  await archive(false);
  await settle();
  // The archived chat's agent was stopped. A turn first, so it is up: a note that comes while it starts is parked, not steered.
  await call(instance, `/chat/${worker}/prompt`, 'POST', { text: 'start the agent' });
  await wait(async () => await echoed('start the agent') && ['idle', 'running'].includes(await state()), 'the agent up, its turn over');
  const turn = call(instance, `/chat/${worker}/prompt`, 'POST', { text: 'a turn to steer into' });
  await wait(() => userEvent('a turn to steer into'), 'its user event');
  await pause(300);
  const steered = send('note', 'a steered script note');
  await pause(300);
  await archive(true);
  const result = await steered;
  assert.deepEqual([result.status, result.body.error], [409, 'chat-archived'], JSON.stringify(result.body));
  await turn;
  await wait(() => echoed('a turn to steer into'), 'the owner\'s turn');
  await settle();
  assert.equal(logged('prompts.log', 'steers.log').includes('a steered script note'), false, 'the steered script note reached the agent');
  assert.equal(db.prepare('SELECT value FROM prefs WHERE key = ?').get('parked:' + worker)?.value?.includes('a steered script note') ?? false, false, 'the steered note was parked');

  // Unarchived, a script reaches the chat again (the rule is the flag now, not a record of past archives).
  await archive(false);
  assert.equal((await send('prompt', 'after unarchive')).status, 200);
  await wait(() => echoed('after unarchive'), 'the prompt after Unarchive');
  fs.writeFileSync(path.join(s.folder, 'script-go'), '');
  console.log('PASS archive: refused in the note read, at a queued turn\'s end, on Resume, as a parked note and as a steer; the owner\'s messages went; after Unarchive a script reaches it again');
});

// A restart's kept records: a script prompt queued behind a turn, P9 stopped, the chat archived before the restart sends it.
// The record is written as a script's prompt queues it (P9 as sender, the script's first line); sending a real one needs a
// sprint's script token (the test above). Archiving needs P9 up, so the flag is set while it is down.
test('archive: a script prompt kept over a restart is handed back when its chat is archived; the owner\'s kept one still goes', { timeout: 240000 }, async (t) => {
  let instance = await start(t);
  await call(instance, '/file-protection', 'POST', { on: false });
  const chat = (await call(instance, '/chat', 'POST', { provider: 'claude' })).body.conversation;
  assert.equal((await call(instance, `/chat/${chat}/prompt`, 'POST', { text: 'gate' })).status, 202);
  await until(instance, (e) => e.conversation === chat && e.data?.content?.text?.includes('gating'));
  for (const text of ['a script prompt kept', 'the owner kept behind it']) assert.ok((await call(instance, `/chat/${chat}/prompt`, 'POST', { text, when: 'queue' })).body.held);
  instance.child.kill('SIGTERM'); await once(instance.child, 'exit');
  const db = new DatabaseSync(ledgerPath(instance), { timeout: 5000 });
  try {
    const key = 'resuming:' + chat, list = JSON.parse(db.prepare('SELECT value FROM prefs WHERE key = ?').get(key).value);
    const item = list.find((i) => i.body?.text === 'a script prompt kept');
    assert.ok(item, 'the kept record: ' + JSON.stringify(list));
    Object.assign(item, { from: 'p9', fromTitle: null }); item.body.text = SCRIPT('watch') + item.body.text;
    db.prepare('UPDATE prefs SET value = ? WHERE key = ?').run(JSON.stringify(list), key);
    db.prepare('UPDATE conversations SET archived = 1 WHERE id = ?').run(chat);
  } finally { db.close(); }
  fs.writeFileSync(path.join(instance.workspace, 'log-prompts'), '');
  instance = await restart(t, instance, 'state-2');
  const sent = () => { try { return fs.readFileSync(path.join(instance.workspace, 'prompts.log'), 'utf8'); } catch { return ''; } };
  for (let i = 0; i < 300 && !sent().includes('the owner kept behind it'); i += 1) await pause(100);
  assert.ok(sent().includes('the owner kept behind it'), 'the owner\'s kept message did not go');
  const why = (await eventsOf(instance, chat)).filter((e) => e.type === 'unheld' && e.data?.text?.includes('a script prompt kept')).map((e) => e.data.why);
  assert.ok(why.length && why.every((w) => w === 'chat-archived'), 'not handed back as chat-archived: ' + JSON.stringify(why));
  assert.equal(sent().includes('a script prompt kept'), false, 'the kept script prompt reached the agent of an archived chat');
  console.log('PASS archive restart: the kept script prompt was handed back as chat-archived; the owner\'s kept message went');
});

// Archive's flag and its ledger event are one write: P9 killed between them leaves neither, never a flag with no history.
test('archive: killed inside Archive, the flag and its event are both there or both not', { timeout: 120000 }, async (t) => {
  let instance = await start(t);
  const chat = (await call(instance, '/chat', 'POST', { provider: 'claude' })).body.conversation;
  fs.writeFileSync(path.join(instance.directory, 'crash-archive-flag'), '');
  await call(instance, `/chat/${chat}/archive`, 'POST', { archived: true }).catch(() => null); // P9 dies before it answers
  if (instance.child.exitCode === null && instance.child.signalCode === null) await once(instance.child, 'exit');
  assert.equal(fs.existsSync(path.join(instance.directory, 'crash-archive-flag')), false, 'the crash point did not fire');
  const read = () => { const db = new DatabaseSync(ledgerPath(instance), { readOnly: true, timeout: 5000 }); try {
    return [db.prepare('SELECT archived FROM conversations WHERE id = ?').get(chat).archived, db.prepare("SELECT count(*) AS n FROM events WHERE conversation = ? AND type = 'archived'").get(chat).n];
  } finally { db.close(); } };
  assert.deepEqual(read(), [0, 0], 'a flag with no event, or an event with no flag');
  instance = await restart(t, instance, 'state-2');
  assert.equal((await call(instance, `/chat/${chat}/archive`, 'POST', { archived: true })).status, 200);
  assert.deepEqual(read(), [1, 1], 'Archive after the restart');
  console.log('PASS archive one write: killed inside Archive left no flag and no event; Archive after the restart wrote both');
});

// A script prompt queued behind one of P9's own lines (same sender, 'p9'): never joined to it, so its first line still leads
// its batch and the archive check sees it. Kept over a restart, as above: the first record runs a held turn, the others queue
// behind it, and the chat is archived while they wait.
test('archive: a script prompt queued behind a P9 line is not joined to it, so an archived chat never gets it', { timeout: 240000 }, async (t) => {
  let instance = await start(t);
  await call(instance, '/file-protection', 'POST', { on: false });
  const chat = (await call(instance, '/chat', 'POST', { provider: 'claude' })).body.conversation;
  assert.equal((await call(instance, `/chat/${chat}/prompt`, 'POST', { text: 'gate' })).status, 202);
  await until(instance, (e) => e.conversation === chat && e.data?.content?.text?.includes('gating'));
  for (const text of ['gate', 'a p9 line', 'a joined script prompt', 'the owner after them']) assert.ok((await call(instance, `/chat/${chat}/prompt`, 'POST', { text, when: 'queue' })).body.held);
  instance.child.kill('SIGTERM'); await once(instance.child, 'exit');
  const db = new DatabaseSync(ledgerPath(instance), { timeout: 5000 });
  try {
    const key = 'resuming:' + chat, list = JSON.parse(db.prepare('SELECT value FROM prefs WHERE key = ?').get(key).value);
    const as = (text) => { const item = list.find((i) => i.body?.text === text); assert.ok(item, text + ': ' + JSON.stringify(list)); return Object.assign(item, { from: 'p9', fromTitle: null }); };
    as('a p9 line').body.text = '[p9] a p9 line';
    as('a joined script prompt').body.text = SCRIPT('watch') + 'a joined script prompt';
    db.prepare('UPDATE prefs SET value = ? WHERE key = ?').run(JSON.stringify(list), key);
  } finally { db.close(); }
  fs.writeFileSync(path.join(instance.workspace, 'log-prompts'), '');
  instance = await restart(t, instance, 'state-2');
  const sent = () => { try { return fs.readFileSync(path.join(instance.workspace, 'prompts.log'), 'utf8'); } catch { return ''; } };
  const gatings = async () => (await eventsOf(instance, chat)).filter((e) => e.data?.content?.text === 'gating').length;
  for (let i = 0; i < 300 && (await gatings()) < 2; i += 1) await pause(100);
  assert.equal(await gatings(), 2, 'the kept gate did not start a turn');
  await pause(1500); // the three behind it are in the turn's queue by now
  assert.equal((await call(instance, `/chat/${chat}/archive`, 'POST', { archived: true })).status, 200);
  fs.writeFileSync(path.join(instance.workspace, 'go'), '');
  for (let i = 0; i < 300 && !sent().includes('the owner after them'); i += 1) await pause(100);
  assert.ok(sent().includes('[p9] a p9 line'), 'P9\'s own line did not go');
  assert.ok(sent().includes('the owner after them'), 'the owner\'s message did not go');
  assert.equal(sent().includes('a joined script prompt'), false, 'the script prompt went to an archived chat, joined behind P9\'s line');
  const why = (await eventsOf(instance, chat)).filter((e) => e.type === 'unheld' && e.data?.text?.includes('a joined script prompt')).map((e) => e.data.why);
  assert.ok(why.length && why.every((w) => w === 'chat-archived'), 'not handed back as chat-archived: ' + JSON.stringify(why));
  console.log('PASS archive join: the script prompt behind P9\'s line went alone and was handed back; P9\'s line and the owner\'s message went');
});

// Archive's write failing (here a trigger refuses the flag) answers 500 and leaves neither the flag nor the event.
test('archive: when the flag cannot be written, Archive fails and writes no event', { timeout: 120000 }, async (t) => {
  const instance = await start(t);
  const chat = (await call(instance, '/chat', 'POST', { provider: 'claude' })).body.conversation;
  const db = new DatabaseSync(ledgerPath(instance), { timeout: 5000 });
  t.after(() => db.close());
  db.exec("CREATE TRIGGER no_archive BEFORE UPDATE OF archived ON conversations BEGIN SELECT RAISE(ABORT, 'refused'); END");
  const read = () => [db.prepare('SELECT archived FROM conversations WHERE id = ?').get(chat).archived, db.prepare("SELECT count(*) AS n FROM events WHERE conversation = ? AND type = 'archived'").get(chat).n];
  assert.equal((await call(instance, `/chat/${chat}/archive`, 'POST', { archived: true })).status, 500);
  assert.deepEqual(read(), [0, 0], 'a failed Archive left a flag or an event');
  db.exec('DROP TRIGGER no_archive');
  assert.equal((await call(instance, `/chat/${chat}/archive`, 'POST', { archived: true })).status, 200);
  assert.deepEqual(read(), [1, 1], 'Archive once the write works');
  console.log('PASS archive failed write: 500, no flag, no event; then Archive wrote both');
});
