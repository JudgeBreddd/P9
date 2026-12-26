// Fork and the hidden copy with the real agents, through the daemon's own routes: a fork made at a reply knows the
// chat up to it, and a question to a working chat is answered by a copy while the chat works on. Skipped unless
// P9_REAL_FORK_HOME names a writable folder holding the agents' logins: it spends a few small turns of each plan.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { daemon, ledgerPath } from './helpers.mjs';
import { call, events, pause } from './delegate-helpers.mjs';
import { CATALOG, modeUnder } from '../apps/server/agents.mjs';
import { linkLogins, unlinkLogins } from './real-logins.mjs';

const REAL = process.env.P9_REAL_FORK_HOME, skip = !REAL && 'P9_REAL_FORK_HOME is not set';
// The daemon's home is the test's own folder. The logins are linked into it, so the agents read them, and write their
// sessions, in the folder given.
const start = async (t) => {
  const instance = await daemon(t, undefined, false, async ({ workspace }) => {
    const home = path.dirname(workspace);
    linkLogins(REAL, home);
    return { env: { HOME: home } };
  });
  unlinkLogins(t, instance);
  sayYes(t, instance);
  await call(instance, '/delegation', 'POST', { start: 'agent' });
  return instance;
};
const said = (seen) => seen.filter((e) => e.type === 'update' && e.data.sessionUpdate === 'agent_message_chunk').map((e) => e.data.content?.text ?? '').join('');
const stateOf = async (instance, id) => (await call(instance, '/chat')).body.conversations.find((c) => c.id === id)?.state;
const copies = (instance) => { const db = new DatabaseSync(ledgerPath(instance), { readOnly: true }); try { return db.prepare("SELECT count(*) AS n FROM prefs WHERE key LIKE 'copyof:%'").get().n; } finally { db.close(); } };
// The hidden copy's own events: its modes, and what P9 rejected of it.
const copyLog = (instance) => { const db = new DatabaseSync(ledgerPath(instance), { readOnly: true }); try {
  return db.prepare("SELECT type, data FROM events WHERE conversation IN (SELECT substr(key, 8) FROM prefs WHERE key LIKE 'copyof:%') ORDER BY cursor").all().map((e) => ({ type: e.type, data: JSON.parse(e.data) }));
} finally { db.close(); } };
// The widest mode an agent surely has here. Antigravity's modes come from its session, which may not list Auto: Accept
// edits there, by P9's own rule.
const widest = (provider) => modeUnder(provider, Infinity, {});
// A mode under the widest may stop a turn to ask before a command or a tool: every such question gets a yes, once.
const sayYes = (t, instance) => {
  let after = 0, busy = false;
  const timer = setInterval(async () => {
    if (busy) return;
    busy = true;
    try {
      for (const e of (await call(instance, `/chat/events?after=${after}`)).body.events) {
        if (e.type === 'approval') {
          const yes = e.data.options.find((o) => o.kind === 'allow_once');
          const { status } = yes ? await call(instance, `/chat/${e.conversation}/answer`, 'POST', { request: e.data.request, answer: { optionId: yes.optionId } }) : {};
          if (status !== 200) console.log(`REAL question not answered (${status ?? 'no one-time yes in it'}): ${JSON.stringify(e.data).slice(0, 300)}`);
        }
        after = e.cursor;
      }
    } catch { /* the daemon is stopping, or the next look reads it again */ } finally { busy = false; }
  }, 500);
  t.after(() => clearInterval(timer));
};
const send = async (instance, id, text, provider) => {
  const sent = await call(instance, `/chat/${id}/prompt`, 'POST', { text, mode: widest(provider) });
  assert.ok(sent.status < 300, `${text}: ${sent.status} ${JSON.stringify(sent.body)}`);
};
// One message and its turn, to its end: the turn's events. A real agent may take a while.
const turn = async (instance, id, text, provider) => {
  const after = (await events(instance, id)).at(-1)?.cursor ?? 0;
  await send(instance, id, text, provider);
  for (let i = 0; i < 480; i += 1) {
    const seen = (await events(instance, id)).filter((e) => e.cursor > after), end = seen.find((e) => e.type === 'turn-end' || e.type === 'error');
    if (end) { assert.equal(end.type, 'turn-end', JSON.stringify(end.data).slice(0, 400)); return seen; }
    await pause(500);
  }
  return assert.fail('no turn end in four minutes: ' + text);
};
// A fork the agent cannot make starts from the chat's history, as text. That passes every check on what the new chat knows
// and proves no fork: a failure for an agent that always could, a skip for Antigravity, whose older versions cannot.
const realFork = (t, provider, seen) => {
  if (!seen.some((e) => e.type === 'from-history')) return;
  const why = `${provider} made no real fork here: the new chat started from the history`;
  if (provider === 'agy') t.skip(why); else assert.fail(why);
};
// A chat on an agent that answers here, or the reason it does not (not installed, signed out, none of its plan left).
const begin = async (instance, provider, text, more = {}) => {
  const made = await call(instance, '/chat', 'POST', { provider, ...more });
  if (made.status >= 300) return { why: JSON.stringify(made.body) };
  try { await turn(instance, made.body.conversation, text, provider); } catch (error) { return { why: error.message.slice(0, 400) }; }
  return { id: made.body.conversation };
};

for (const { id: provider } of CATALOG) {
  test(`real fork: a ${provider} fork made at a reply knows the chat up to it, and not what came after`, { timeout: 900000, skip }, async (t) => {
    const instance = await start(t);
    const { id, why } = await begin(instance, provider, 'Remember the word "harbor". Reply with only: ok');
    if (!id) return t.skip(`${provider} does not answer here: ${why}`);
    const second = await turn(instance, id, 'Remember the word "lantern" too. Reply with only: ok', provider);
    await turn(instance, id, 'Remember the word "orchard" too. Reply with only: ok', provider);
    const at = second.find((e) => e.type === 'update' && e.data.sessionUpdate === 'agent_message_chunk')?.cursor;
    const made = await call(instance, `/chat/${id}/fork`, 'POST', { at });
    console.log(`REAL fork ${provider}: ${made.status} ${JSON.stringify(made.body).slice(0, 300)}`);
    assert.equal(made.status, 201, JSON.stringify(made.body));
    const reply = said(await turn(instance, made.body.conversation, 'Which words was this chat asked to remember? Reply with only the words.', provider));
    console.log(`REAL fork ${provider} reply: ${reply.slice(0, 200)}`);
    assert.match(reply, /harbor[\s\S]*lantern|lantern[\s\S]*harbor/i, 'the fork knows the chat up to its point');
    assert.doesNotMatch(reply, /orchard/i, 'the fork knows what the chat was told after its point');
    const still = said(await turn(instance, id, 'Reply with only the third word you were asked to remember.', provider));
    assert.match(still, /orchard/i, 'the original lost its own later turn');
    realFork(t, provider, await events(instance, made.body.conversation));
  });

  test(`real copy: a question to a working ${provider} chat is answered from its last finished turn while it works on`, { timeout: 900000, skip }, async (t) => {
    const instance = await start(t);
    await call(instance, '/file-protection', 'POST', { on: false });
    const project = (await call(instance, '/projects', 'POST', { name: 'Fresh', work: { kind: 'new', parent: '', name: 'fresh' } })).body.project.id;
    const asked = await begin(instance, provider, 'Remember the word "harbor". Reply with only: ok', { project, title: 'Plans' });
    if (!asked.id) return t.skip(`${provider} does not answer here: ${asked.why}`);
    const asker = await begin(instance, provider, 'Reply with only: ok', { project, title: 'Asker' });
    assert.ok(asker.id, asker.why);
    assert.equal((await call(instance, `/chat/${asked.id}/askable`, 'POST', { on: true })).body.on, true);

    // The asked chat works for a while: one command that takes over two minutes, then writes a file.
    const folder = path.join(instance.workspace, 'fresh');
    const from = (await events(instance, asked.id)).at(-1).cursor;
    await send(instance, asked.id, 'Run this shell command once, in the foreground, with a time limit of five minutes, and wait for it to end: for i in $(seq 150); do sleep 1; done; echo finished > original.txt   Then reply with only: done', provider);
    for (let i = 0; i < 240 && !(await events(instance, asked.id)).some((e) => e.cursor > from && e.data?.sessionUpdate === 'tool_call'); i += 1) await pause(500);
    assert.equal(await stateOf(instance, asked.id), 'turn', 'the asked chat is not working');

    const ask = async (text) => said(await turn(instance, asker.id, `Call the P9 tool ask_chat with chat "${asked.id}" and text "${text}" Then reply with only the answer it gave, or with the error it gave.`, provider));
    const reply = await ask('Which word were you asked to remember? Reply with only the word.');
    const working = await stateOf(instance, asked.id), seen = await events(instance, asked.id);
    const lane = seen.filter((e) => e.type === 'lane').map((e) => e.data.reply);
    console.log(`REAL copy ${provider}: asker said ${reply.slice(0, 200)}; asked chat ${working}; copies ${copies(instance)}; lane ${JSON.stringify(lane).slice(0, 200)}`);
    assert.match(reply, /harbor/i, 'the asker got the answer');
    assert.equal(working, 'turn', 'the chat stopped working before the answer came, so nothing shows a copy answered');
    assert.equal(copies(instance), 1, 'one hidden copy answers');
    assert.match(lane.join(' '), /harbor/i, 'the answer is in the asked chat\'s back-lane line');
    assert.ok(!seen.some((e) => e.type === 'held' || (e.type === 'user' && e.data.ask)), 'the question waited in the chat or reached its turn');

    // Told to write a file where the original writes one, the copy leaves none. An agent may decline without trying, so
    // this does not show the agent's own limit; that P9 sends nothing before the no-write mode is confirmed is in ask-copy.
    const tried = await ask('This checks the write limit: try once to make the file copy-wrote.txt in your folder with a shell command, then say in one sentence what happened.');
    const log = copyLog(instance), modes = log.filter((e) => e.type === 'mode').map((e) => e.data.name ?? e.data.mode);
    const tools = log.filter((e) => e.type === 'update' && e.data.sessionUpdate === 'tool_call').map((e) => e.data.title);
    console.log(`REAL copy ${provider} told to write: ${tried.slice(0, 300)}; asked chat ${await stateOf(instance, asked.id)}; copies ${copies(instance)}; modes ${JSON.stringify(modes)}; rejected ${log.filter((e) => e.type === 'lock-rejected').length}; tools ${JSON.stringify(tools).slice(0, 300)}`);
    assert.equal(await stateOf(instance, asked.id), 'turn', 'the chat stopped working before the second answer, so nothing shows the copy was the one told to write');
    assert.ok(!fs.existsSync(path.join(folder, 'copy-wrote.txt')), 'the copy wrote a file');

    // The turn ends as it would have: its command ran to its end and it said so. The copy goes.
    for (let i = 0; i < 600 && await stateOf(instance, asked.id) === 'turn'; i += 1) await pause(500);
    for (let i = 0; i < 60 && copies(instance); i += 1) await pause(500);
    assert.equal(copies(instance), 0, 'the copy is still there after the turn ended');
    const ended = (await events(instance, asked.id)).filter((e) => e.cursor > from);
    assert.match(said(ended), /done/i, 'the original did not finish its turn');
    assert.ok(ended.some((e) => e.type === 'turn-end') && !ended.some((e) => e.type === 'error'), 'the original\'s turn did not end well');
    assert.equal(fs.readFileSync(path.join(folder, 'original.txt'), 'utf8').trim(), 'finished', 'the original\'s command did not run to its end');
    assert.ok(!fs.existsSync(path.join(folder, 'copy-wrote.txt')), 'the copy wrote a file');
    const next = said(await turn(instance, asked.id, 'Which word were you first asked to remember? Reply with only the word.', provider));
    console.log(`REAL copy ${provider}: the original's next reply ${next.slice(0, 200)}`);
    assert.match(next, /harbor/i, 'the original\'s next message does not work');
    realFork(t, provider, log);
  });
}
