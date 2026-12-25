// A switch with the real agents, not the stand-in: the agent the chat leaves writes the handover in its own session,
// the next agent answers from it, and the way back gives the old agent its own session again. Skipped unless
// P9_REAL_SWITCH_HOME names a writable folder holding the agents' logins: it spends a few small turns of each plan.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { daemon, ledgerPath } from './helpers.mjs';
import { call, pause } from './delegate-helpers.mjs';
import { linkLogins, unlinkLogins } from './real-logins.mjs';

const REAL = process.env.P9_REAL_SWITCH_HOME, skip = !REAL && 'P9_REAL_SWITCH_HOME is not set';
// The daemon's home is the test's own folder. The logins are linked into it, so the agents read them, and write their
// sessions, in the folder given.
const start = async (t) => { const instance = await begun(t); unlinkLogins(t, instance); return instance; };
const begun = (t) => daemon(t, undefined, false, async ({ workspace }) => {
  const home = path.dirname(workspace);
  linkLogins(REAL, home);
  return { env: { HOME: home } };
});
const said = (seen) => seen.filter((e) => e.type === 'update' && e.data.sessionUpdate === 'agent_message_chunk').map((e) => e.data.content?.text ?? '').join('');
const sessionOf = (instance, id) => { const db = new DatabaseSync(ledgerPath(instance), { readOnly: true }); try { return db.prepare('SELECT session FROM conversations WHERE id = ?').get(id).session; } finally { db.close(); } };
const switchTo = (instance, id, provider) => call(instance, `/chat/${id}/switch`, 'POST', { provider });
// This chat's events after a cursor, however many there are: one read returns 500 at most.
const since = async (instance, id, after) => {
  const seen = [];
  for (;;) {
    const { events } = (await call(instance, `/chat/events?after=${after}&only=${id}`)).body;
    seen.push(...events);
    if (events.length < 500) return seen;
    after = events.at(-1).cursor;
  }
};
// One message and its turn, to its end: the turn's events. A real agent may take a while, and so may the handover.
const turn = async (instance, id, text, more = {}) => {
  const after = (await since(instance, id, 0)).at(-1)?.cursor ?? 0;
  const sent = await call(instance, `/chat/${id}/prompt`, 'POST', { text, ...more });
  assert.ok(sent.status < 300, `${text}: ${sent.status} ${JSON.stringify(sent.body)}`);
  for (let i = 0; i < 480; i += 1) {
    const seen = await since(instance, id, after), end = seen.find((e) => e.type === 'turn-end' || e.type === 'error');
    if (end) { assert.equal(end.type, 'turn-end', JSON.stringify(end.data).slice(0, 400)); return seen; }
    await pause(500);
  }
  return assert.fail('no turn end in four minutes: ' + text);
};
// Why an agent cannot be tested here: not installed, signed out, none of its plan left. Anything else is a failure.
const AWAY = /not.installed|not.signed.in|signed.out|no-room|hit your|(usage|session|weekly|rate) limit/i;
// A chat on an agent that answers here, or the reason it does not.
const begin = async (instance, provider, text) => {
  const made = await call(instance, '/chat', 'POST', { provider });
  if (made.status >= 300 && AWAY.test(JSON.stringify(made.body))) return { why: JSON.stringify(made.body) };
  assert.ok(made.status < 300, `${provider}: ${made.status} ${JSON.stringify(made.body)}`);
  try { await turn(instance, made.body.conversation, text); } catch (error) { if (!AWAY.test(error.message)) throw error; return { why: error.message.slice(0, 400) }; }
  return { id: made.body.conversation };
};

for (const [from, to] of [['claude', 'codex'], ['codex', 'claude']]) test(`real switch: ${from} to ${to} and back`, { timeout: 900000, skip }, async (t) => {
  const instance = await start(t);
  const { id, why } = await begin(instance, from, 'Remember the word "harbor". Reply with only: ok');
  if (!id) return t.skip(`${from} does not answer here: ${why}`);
  await turn(instance, id, 'Remember the word "lantern" too. Reply with only: ok');
  const old = sessionOf(instance, id);
  const there = await switchTo(instance, id, to);
  if (there.status === 409 && AWAY.test(JSON.stringify(there.body))) return t.skip(`${to} is refused here: ${JSON.stringify(there.body)}`);
  assert.equal(there.status, 200, JSON.stringify(there.body));
  const first = await turn(instance, id, 'Which two words was this chat asked to remember? Reply with only the two words.');
  const wrote = first.find((e) => e.type === 'handover')?.data;
  console.log(`REAL switch ${from} -> ${to}: mode ${there.body.mode}; handover by ${wrote?.by}${wrote?.why ? ' (' + wrote.why + ')' : ''}, ${wrote?.text?.length ?? 0} characters; reply: ${said(first).slice(0, 200)}`);
  assert.equal(wrote?.by, 'agent', 'the agent the chat left wrote the handover: ' + JSON.stringify(wrote ?? null).slice(0, 300));
  assert.match(said(first), /harbor[\s\S]*lantern|lantern[\s\S]*harbor/i, 'the new agent knows the chat');
  const back = await switchTo(instance, id, from);
  assert.deepEqual([back.status, back.body.resumes], [200, true], JSON.stringify(back.body));
  const again = await turn(instance, id, 'Reply with only the first word you were asked to remember.');
  console.log(`REAL switch ${to} -> ${from}: session ${sessionOf(instance, id) === old ? 'resumed' : 'NEW'}; reply: ${said(again).slice(0, 200)}`);
  assert.equal(sessionOf(instance, id), old, 'the agent the chat came back to has its own session');
  assert.match(said(again), /harbor/i);
});
